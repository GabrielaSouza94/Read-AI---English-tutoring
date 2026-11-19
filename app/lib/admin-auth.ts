/**
 * Admin authentication (T5.2; BR-12, TR-03, TRD §8.3). One admin account, seeded by hand
 * (docs/DEPLOYMENT.md), with a PBKDF2 password hash (`~/lib/password`).
 *
 * - Login: email and password. A wrong email and a wrong password get the same message and take
 *   the same time (an unknown email is checked against a dummy hash).
 * - Throttle: 5 failed logins per IP (hashed) in 15 minutes; then every login from that IP gets
 *   429 until the window ends, even with the right password. A successful login clears the count.
 * - Session: a random 256-bit token in an `admin_session` cookie (host-only, HttpOnly, Secure on
 *   https, SameSite=Strict, 12 hours). KV keeps only the token's SHA-256, so a KV read cannot be
 *   turned into a cookie. Logout deletes it.
 * - CSRF: SameSite=Strict, plus `adminGate()`: any admin request that changes something must come
 *   from this origin (`Origin`, or `Sec-Fetch-Site: same-origin` when a browser sends no Origin).
 *
 * Runtime-neutral: the Worker and the routes pass the bindings; integration tests Miniflare ones.
 */
import { recordAdminAction } from "./audit";
import { apiError } from "./errors";
import type { D1Like } from "./metrics";
import { hashPassword, verifyPassword } from "./password";
import type { KVWithDelete } from "./retention";

export const ADMIN_COOKIE = "admin_session";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const LOGIN_THROTTLE = { failures: 5, windowSeconds: 15 * 60 } as const;

/** KV's shortest expiry. */
const MIN_KV_TTL_SECONDS = 60;
const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 200;

export const LOGIN_MESSAGES = {
  wrong: "Wrong email or password.",
  throttled: "Too many failed logins. Please wait 15 minutes and try again.",
  invalid: "Enter your email and password.",
  signedOut: "Please log in as the admin.",
  crossOrigin: "This request must come from the Read AI site.",
} as const;

export type AdminSession = { adminId: number; email: string; createdAt: number };

// --- Tokens and cookies ---

const toHex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(text: string): Promise<string> {
  return toHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  );
}

const TOKEN = /^[0-9a-f]{64}$/;

export const sessionKey = async (token: string) => `admin_session:${await sha256Hex(token)}`;
export const throttleKey = (ipHash: string) => `admin_login_failed:${ipHash}`;

/** The session token from the request's cookie, or null when absent or malformed. */
export function readAdminCookie(request: Request): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === ADMIN_COOKIE) {
      const value = rest.join("=");
      return TOKEN.test(value) ? value : null;
    }
  }
  return null;
}

/** Set-Cookie value: host-only, HttpOnly, SameSite=Strict; Secure except on plain-http local dev. */
export function adminCookie(token: string | null, request: Request): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const maxAge = token === null ? 0 : SESSION_TTL_SECONDS;
  return `${ADMIN_COOKIE}=${token ?? ""}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

// --- Sessions ---

export async function readAdminSession(
  kv: KVWithDelete,
  request: Request,
): Promise<AdminSession | null> {
  const token = readAdminCookie(request);
  if (!token) return null;
  const raw = await kv.get(await sessionKey(token));
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as Partial<AdminSession>;
    return typeof session.adminId === "number" && typeof session.email === "string"
      ? (session as AdminSession)
      : null;
  } catch {
    return null;
  }
}

/** The session, or a 401 response to return as is. */
export async function requireAdmin(
  kv: KVWithDelete,
  request: Request,
): Promise<AdminSession | Response> {
  return (
    (await readAdminSession(kv, request)) ?? apiError("UNAUTHORIZED", LOGIN_MESSAGES.signedOut)
  );
}

// --- Throttle ---

type Throttle = { failures: number; resetAt: number };

async function readThrottle(kv: KVWithDelete, ipHash: string, now: Date): Promise<Throttle> {
  const raw = await kv.get(throttleKey(ipHash));
  try {
    const value = raw ? (JSON.parse(raw) as Throttle) : null;
    if (value && Number.isInteger(value.failures) && value.resetAt > now.getTime()) return value;
  } catch {
    // A value we cannot read starts a new window.
  }
  return { failures: 0, resetAt: now.getTime() + LOGIN_THROTTLE.windowSeconds * 1000 };
}

async function countFailure(kv: KVWithDelete, ipHash: string, now: Date, current: Throttle) {
  const next = { failures: current.failures + 1, resetAt: current.resetAt };
  const ttl = Math.ceil((next.resetAt - now.getTime()) / 1000);
  await kv.put(throttleKey(ipHash), JSON.stringify(next), {
    expirationTtl: Math.max(MIN_KV_TTL_SECONDS, ttl),
  });
}

// --- Login and logout ---

let dummyHash: Promise<string> | undefined;
/** Checked when the email is unknown, so both failures take as long. */
const dummy = () => (dummyHash ??= hashPassword("not-the-admin-password-0000"));

export type LoginInput = {
  db: D1Like;
  kv: KVWithDelete;
  request: Request;
  ipHash: string;
  body: unknown;
  now: Date;
  requestId?: string;
};

/**
 * 204 with the session cookie; 400 for a malformed body; 401 for a wrong email or password; 429
 * after 5 failures from the IP in 15 minutes. Failures and logins are audited.
 */
export async function adminLogin(input: LoginInput): Promise<Response> {
  const { db, kv, ipHash, now } = input;
  const throttle = await readThrottle(kv, ipHash, now);
  if (throttle.failures >= LOGIN_THROTTLE.failures) {
    return apiError("RATE_LIMITED", LOGIN_MESSAGES.throttled);
  }

  const body = (input.body ?? {}) as { email?: unknown; password?: unknown };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (
    !email ||
    !password ||
    email.length > MAX_EMAIL_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    return apiError("VALIDATION_FAILED", LOGIN_MESSAGES.invalid);
  }

  const admin = await db
    .prepare("SELECT id, email, password_hash FROM admins WHERE email = ?1")
    .bind(email)
    .first<{ id: number; email: string; password_hash: string }>();
  const ok = await verifyPassword(password, admin?.password_hash ?? (await dummy()));
  if (!admin || !ok) {
    await countFailure(kv, ipHash, now, throttle);
    await recordAdminAction(db, {
      action: "login_failed",
      adminId: null,
      requestId: input.requestId,
    });
    return apiError("UNAUTHORIZED", LOGIN_MESSAGES.wrong);
  }

  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const session: AdminSession = { adminId: admin.id, email: admin.email, createdAt: now.getTime() };
  await kv.put(await sessionKey(token), JSON.stringify(session), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  await kv.delete(throttleKey(ipHash));
  await recordAdminAction(db, { action: "login", adminId: admin.id, requestId: input.requestId });
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": adminCookie(token, input.request), "Cache-Control": "no-store" },
  });
}

/** Ends the session (if any) and clears the cookie; always 204. */
export async function adminLogout(input: {
  db: D1Like;
  kv: KVWithDelete;
  request: Request;
  requestId?: string;
}): Promise<Response> {
  const token = readAdminCookie(input.request);
  if (token) {
    const session = await readAdminSession(input.kv, input.request);
    await input.kv.delete(await sessionKey(token));
    if (session) {
      await recordAdminAction(input.db, {
        action: "logout",
        adminId: session.adminId,
        requestId: input.requestId,
      });
    }
  }
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": adminCookie(null, input.request), "Cache-Control": "no-store" },
  });
}

// --- The gate in front of every admin request ---

const ADMIN_PATH = /^\/(api\/)?admin(\.data|\/|$)/;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Admin API routes that work without a session. */
const PUBLIC_ADMIN_API = new Set(["/api/admin/login"]);

export const isAdminPath = (pathname: string) => ADMIN_PATH.test(pathname);

/** True when the request comes from this origin (the Origin header, else Sec-Fetch-Site). */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin) return origin === new URL(request.url).origin;
  return request.headers.get("sec-fetch-site") === "same-origin";
}

/**
 * Runs in the Worker before routing. For `/admin` and `/api/admin/*`: a request that changes
 * something must be same-origin (403), and an API request needs a session (401), except login.
 * Null means go ahead. The routes still read the session for who the admin is.
 */
export async function adminGate(request: Request, kv: KVWithDelete): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (!isAdminPath(pathname)) return null;
  if (!SAFE_METHODS.has(request.method) && !isSameOrigin(request)) {
    return apiError("FORBIDDEN", LOGIN_MESSAGES.crossOrigin);
  }
  if (pathname.startsWith("/api/admin/") && !PUBLIC_ADMIN_API.has(pathname)) {
    const session = await requireAdmin(kv, request);
    if (session instanceof Response) return session;
  }
  return null;
}
