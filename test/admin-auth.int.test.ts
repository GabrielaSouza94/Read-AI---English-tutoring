/**
 * T5.2: admin login, sessions, the failed-login throttle and the gate in front of every admin
 * request, against real local D1 and KV.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { adminSeedStatement } from "../app/db/seed";
import {
  ADMIN_COOKIE,
  adminGate,
  adminLogin,
  adminLogout,
  LOGIN_THROTTLE,
  readAdminSession,
  sessionKey,
  SESSION_TTL_SECONDS,
} from "../app/lib/admin-auth";
import { hashPassword } from "../app/lib/password";
import { applyMigrations, createTestDatabase, runStatements, type TestD1, type TestKV } from "./d1";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;

const ORIGIN = "https://read-ai.example";
const EMAIL = "admin@example.test";
const PASSWORD = "correct horse battery";

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, [adminSeedStatement(EMAIL, await hashPassword(PASSWORD))]);
});

afterEach(async () => {
  await dispose();
});

const request = (path: string, init: RequestInit = {}) => new Request(`${ORIGIN}${path}`, init);
const login = (body: unknown, ipHash = "ip-a", now = new Date()) =>
  adminLogin({ db, kv, request: request("/api/admin/login"), ipHash, body, now });
const cookieFrom = (response: Response) => (response.headers.get("set-cookie") ?? "").split(";")[0];
const audit = async () =>
  (
    await db
      .prepare("SELECT action, admin_id, details FROM admin_audit ORDER BY id")
      .all<{ action: string; admin_id: number | null; details: string | null }>()
  ).results;

describe("adminLogin (T5.2)", () => {
  it("sets a strict, HttpOnly, 12-hour cookie; KV holds only the token's hash", async () => {
    const response = await login({ email: " Admin@Example.test ", password: PASSWORD });
    expect(response.status).toBe(204);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(
      new RegExp(
        `^${ADMIN_COOKIE}=[0-9a-f]{64}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; SameSite=Strict; Secure$`,
      ),
    );

    const token = cookieFrom(response).split("=")[1];
    expect(await kv.get(`admin_session:${token}`)).toBeNull();
    expect(await kv.get(await sessionKey(token))).not.toBeNull();
    const session = await readAdminSession(
      kv,
      request("/admin", { headers: { cookie: cookieFrom(response) } }),
    );
    expect(session).toMatchObject({ email: EMAIL });
    expect((await audit()).map((a) => a.action)).toEqual(["login"]);
  });

  it("a wrong password and an unknown email get the same 401, audited without details", async () => {
    const wrong = await login({ email: EMAIL, password: "not the password" });
    const unknown = await login({ email: "someone@example.test", password: PASSWORD });
    for (const response of [wrong, unknown]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(await audit()).toEqual([
      { action: "login_failed", admin_id: null, details: null },
      { action: "login_failed", admin_id: null, details: null },
    ]);
  });

  it("rejects a malformed body with 400, not counted as a failure", async () => {
    const bodies = [
      null,
      {},
      { email: EMAIL },
      { email: 1, password: 2 },
      { email: EMAIL, password: "x".repeat(201) },
    ];
    for (const body of bodies) expect((await login(body)).status).toBe(400);
    expect(await audit()).toEqual([]);
  });

  it("the 6th failed login from an IP gets 429, even with the right password; other IPs are fine", async () => {
    for (let i = 0; i < LOGIN_THROTTLE.failures; i++) {
      expect((await login({ email: EMAIL, password: `wrong ${i}` })).status).toBe(401);
    }
    const sixth = await login({ email: EMAIL, password: "wrong again" });
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect((await login({ email: EMAIL, password: PASSWORD })).status).toBe(429);
    expect((await login({ email: EMAIL, password: PASSWORD }, "ip-b")).status).toBe(204);
  });

  // 15 logins, each a 100,000-iteration PBKDF2 hash: over 5 s when the whole suite runs at once.
  it("the window ends after 15 minutes; a successful login clears the count", async () => {
    const start = new Date();
    for (let i = 0; i < LOGIN_THROTTLE.failures; i++) {
      await login({ email: EMAIL, password: "no" }, "ip-a", start);
    }
    expect((await login({ email: EMAIL, password: PASSWORD }, "ip-a", start)).status).toBe(429);
    const later = new Date(start.getTime() + LOGIN_THROTTLE.windowSeconds * 1000 + 1);
    expect((await login({ email: EMAIL, password: PASSWORD }, "ip-a", later)).status).toBe(204);

    for (let i = 0; i < 4; i++) await login({ email: EMAIL, password: "no" }, "ip-c");
    expect((await login({ email: EMAIL, password: PASSWORD }, "ip-c")).status).toBe(204);
    for (let i = 0; i < 4; i++) {
      expect((await login({ email: EMAIL, password: "no" }, "ip-c")).status).toBe(401);
    }
  }, 20_000);
});

describe("adminLogout (T5.2)", () => {
  it("ends the session and clears the cookie", async () => {
    const cookie = cookieFrom(await login({ email: EMAIL, password: PASSWORD }));
    const withCookie = request("/api/admin/logout", { method: "POST", headers: { cookie } });
    const response = await adminLogout({ db, kv, request: withCookie });
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toMatch(/^admin_session=; Path=\/; Max-Age=0;/);
    expect(await readAdminSession(kv, withCookie)).toBeNull();
    expect((await audit()).map((a) => a.action)).toEqual(["login", "logout"]);
  });
});

/** Every `/api/admin/*` route in app/routes.ts, so a route added later is covered too. */
function adminApiRoutes(): string[] {
  const routes = readFileSync(join(import.meta.dirname, "..", "app", "routes.ts"), "utf8");
  return [...routes.matchAll(/route\("(api\/admin\/[^"]+)"/g)].map((m) => `/${m[1]}`);
}

describe("adminGate (T5.2)", () => {
  it("every /api/admin/* route except login → 401 without a session, for any method", async () => {
    const routes = adminApiRoutes().filter((path) => path !== "/api/admin/login");
    expect(routes.length).toBeGreaterThan(0);
    for (const path of [...routes, "/api/admin/anything-new"]) {
      for (const method of ["GET", "POST", "DELETE"]) {
        const headers: Record<string, string> = method === "GET" ? {} : { origin: ORIGIN };
        const url = path.replace(/:\w+/g, "1");
        const response = await adminGate(request(url, { method, headers }), kv);
        expect(response?.status, `${method} ${path}`).toBe(401);
        expect(await response?.json()).toMatchObject({ error: { code: "UNAUTHORIZED" } });
      }
    }
    // A made-up cookie is no session.
    const fake = request("/api/admin/session", {
      headers: { cookie: `admin_session=${"a".repeat(64)}` },
    });
    expect((await adminGate(fake, kv))?.status).toBe(401);
  });

  it("lets a signed-in admin through, and login without a session", async () => {
    const cookie = cookieFrom(await login({ email: EMAIL, password: PASSWORD }));
    expect(await adminGate(request("/api/admin/session", { headers: { cookie } }), kv)).toBeNull();
    const loginRequest = request("/api/admin/login", {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    expect(await adminGate(loginRequest, kv)).toBeNull();
    expect(await adminGate(request("/admin"), kv)).toBeNull();
    expect(await adminGate(request("/portal", { method: "POST" }), kv)).toBeNull();
    expect(await adminGate(request("/administrator", { method: "POST" }), kv)).toBeNull();
  });

  it("rejects a cross-origin POST with 403, even with a valid session", async () => {
    const cookie = cookieFrom(await login({ email: EMAIL, password: PASSWORD }));
    const cases: [string, Record<string, string>][] = [
      ["/api/admin/logout", { cookie, origin: "https://evil.example" }],
      ["/api/admin/login", { origin: "https://evil.example" }],
      ["/admin", { cookie, origin: "http://read-ai.example" }],
      ["/admin.data", { cookie, origin: "https://read-ai.example.evil.example" }],
      // No Origin header, and the browser does not say it is same-origin.
      ["/api/admin/logout", { cookie }],
      ["/api/admin/logout", { cookie, "sec-fetch-site": "cross-site" }],
    ];
    for (const [path, headers] of cases) {
      const response = await adminGate(request(path, { method: "POST", headers }), kv);
      expect(response?.status, `${path} ${JSON.stringify(headers)}`).toBe(403);
    }
    const sameSite = request("/api/admin/logout", {
      method: "POST",
      headers: { cookie, "sec-fetch-site": "same-origin" },
    });
    expect(await adminGate(sameSite, kv)).toBeNull();
  });
});
