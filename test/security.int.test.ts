/**
 * T6.4: abuse cases against real local D1 and KV, through the real request handling:
 * - a replayed Turnstile token is refused (Cloudflare's siteverify answers a second use with
 *   `timeout-or-duplicate`; the fake below does the same, and nothing on our side caches a pass);
 * - spoofed forwarding headers do not change the rate-limit key: only `CF-Connecting-IP`, which
 *   Cloudflare sets itself, counts;
 * - SQL-like and HTML-like input is stored and searched as plain text.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { clientIp, hashIp } from "../app/lib/ip";
import { guardTestStart } from "../app/lib/limits";
import { listPortal } from "../app/lib/portal";
import { getResultDetails } from "../app/lib/result-details";
import { submitReview } from "../app/lib/reviews";
import { startSession } from "../app/lib/session-start";
import { verifyTurnstile } from "../app/lib/turnstile";
import { applyMigrations, createTestDatabase, runStatements, type TestD1, type TestKV } from "./d1";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
});

afterEach(async () => {
  await dispose();
});

const NOW = new Date("2026-11-18T12:00:00Z");
const CONFIG = {
  turnstileSecretKey: "secret",
  ipHashSalt: "salt",
  retentionDays: 90,
  dailySttMinutesCap: 80,
};

/** Cloudflare's siteverify as documented: each token passes once. */
function fakeSiteverify() {
  const used = new Set<string>();
  let calls = 0;
  const fetchImpl = async (_url: string, init: RequestInit) => {
    calls += 1;
    const token = String((init.body as FormData).get("response"));
    if (used.has(token)) {
      return Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
    }
    used.add(token);
    return Response.json({ success: true, "error-codes": [] });
  };
  const verify = (token: string, ip: string) =>
    verifyTurnstile(CONFIG.turnstileSecretKey, token, ip, fetchImpl);
  return { verify, calls: () => calls };
}

const request = (headers: Record<string, string>) =>
  new Request("https://read-ai.example/api/session/start", { method: "POST", headers });

const start = (
  body: Record<string, unknown>,
  headers: Record<string, string>,
  verify: (token: string, ip: string) => ReturnType<typeof verifyTurnstile>,
) =>
  startSession(body, {
    db,
    kv,
    request: request(headers),
    config: CONFIG,
    now: NOW,
    verifyCaptcha: verify,
  });

const codeOf = async (response: Response) =>
  ((await response.json()) as { error?: { code: string } }).error?.code;

describe("replayed Turnstile tokens (T6.4)", () => {
  it("session start: the same token works once; the replay gets 403 CAPTCHA_FAILED", async () => {
    const turnstile = fakeSiteverify();
    const ip = { "cf-connecting-ip": "203.0.113.7" };
    const body = { name: "Ana Silva", consent: true, turnstileToken: "one-token" };
    expect((await start(body, ip, turnstile.verify)).status).toBe(201);
    const replay = await start({ ...body, name: "Bea Lima" }, ip, turnstile.verify);
    expect(replay.status).toBe(403);
    expect(await codeOf(replay)).toBe("CAPTCHA_FAILED");
    // Each submit asked Cloudflare: no pass is remembered on our side.
    expect(turnstile.calls()).toBe(2);
  });

  it("review: a token used for one review cannot sign a second one", async () => {
    await db
      .prepare(
        `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
         VALUES ('p', 'Ana S.', 'K7Q2', 'b', 0, 'ip', 0, 9e15)`,
      )
      .run();
    const row = await db
      .prepare(
        `INSERT INTO test_results (participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
           final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
         VALUES ('p', 1, 'run', 120, 95, 90, 120, 95, 90, 'auto', '[]', 1) RETURNING id`,
      )
      .first<{ id: number }>();
    const turnstile = fakeSiteverify();
    const review = (expectedReviewCount: number) =>
      submitReview({
        db,
        kv,
        resultId: row?.id ?? 0,
        body: {
          reviewerName: "Maria Lima",
          finalWcpm: 100,
          finalAccuracy: 90,
          finalFluency: 85,
          expectedReviewCount,
          turnstileToken: "review-token",
        },
        ip: "203.0.113.7",
        ipHash: "ip",
        now: NOW,
        verifyCaptcha: turnstile.verify,
      });
    expect((await review(0)).status).toBe(201);
    const replay = await review(1);
    expect(replay.status).toBe(403);
    expect(await codeOf(replay)).toBe("CAPTCHA_FAILED");
  });
});

describe("spoofed forwarding headers (T6.4)", () => {
  const SPOOFS = ["x-forwarded-for", "x-real-ip", "true-client-ip", "forwarded", "x-client-ip"];

  it("clientIp reads CF-Connecting-IP only", () => {
    const headers: Record<string, string> = { "cf-connecting-ip": "203.0.113.7" };
    for (const name of SPOOFS) headers[name] = "198.51.100.99";
    expect(clientIp(request(headers))).toBe("203.0.113.7");
    // Without Cloudflare's header (local tools only), every spoof still lands on one key.
    const noCf = Object.fromEntries(SPOOFS.map((name) => [name, "198.51.100.99"]));
    expect(clientIp(request(noCf))).toBe("unknown");
  });

  it("an IP that used its 3 tests stays limited, whatever it puts in the forwarding headers", async () => {
    const ipHash = await hashIp("203.0.113.7", CONFIG.ipHashSalt);
    for (let i = 0; i < 3; i++) {
      expect(await guardTestStart({ db, kv, ipHash, dailySttMinutesCap: 80, now: NOW })).toBeNull();
    }
    const turnstile = fakeSiteverify();
    for (const [i, name] of SPOOFS.entries()) {
      const response = await start(
        { name: `Ana ${"BCDEF"[i]}`, consent: true, turnstileToken: `t-${i}` },
        { "cf-connecting-ip": "203.0.113.7", [name]: `198.51.100.${i + 1}` },
        turnstile.verify,
      );
      expect(response.status, name).toBe(429);
      expect(await codeOf(response)).toBe("RATE_LIMITED");
    }
  });
});

describe("injection-shaped input stays text (T6.4)", () => {
  it("portal search with SQL or LIKE syntax finds nothing and does not fail", async () => {
    await db
      .prepare(
        `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
         VALUES ('p', 'Ana S.', 'K7Q2', 'b', 0, 'ip', 0, 9e15)`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO test_results (participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
           final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
         VALUES ('p', 1, 'run', 120, 95, 90, 120, 95, 90, 'auto', '[]', 1)`,
      )
      .run();
    for (const search of ["' OR '1'='1", "%", "_", "Ana%' --", "1; DROP TABLE participants"]) {
      const page = await listPortal(db, { status: "completed", search }, NOW);
      expect(page.total, search).toBe(0);
    }
    expect((await listPortal(db, { status: "completed", search: "Ana" }, NOW)).total).toBe(1);
  });

  it("an absurd page number gives an empty page, not a SQL error", async () => {
    for (const page of [1e20, Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      const result = await listPortal(db, { status: "completed", page }, NOW);
      expect(result.items, String(page)).toEqual([]);
    }
  });

  it("a review note with SQL and HTML is stored and returned exactly as typed", async () => {
    await db
      .prepare(
        `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
         VALUES ('p', 'Ana S.', 'K7Q2', 'b', 0, 'ip', 0, 9e15)`,
      )
      .run();
    const row = await db
      .prepare(
        `INSERT INTO test_results (participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
           final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
         VALUES ('p', 1, 'run', 120, 95, 90, 120, 95, 90, 'auto', '[]', 1) RETURNING id`,
      )
      .first<{ id: number }>();
    const note = `'); DROP TABLE review_events; -- <script>alert(1)</script>`;
    const response = await submitReview({
      db,
      kv,
      resultId: row?.id ?? 0,
      body: {
        reviewerName: "Maria Lima",
        finalWcpm: 100,
        finalAccuracy: 90,
        finalFluency: 85,
        note,
        expectedReviewCount: 0,
        turnstileToken: "t",
      },
      ip: "x",
      ipHash: "ip",
      now: NOW,
      verifyCaptcha: async () => ({ ok: true }),
    });
    expect(response.status).toBe(201);
    const details = await getResultDetails(db, row?.id ?? 0);
    expect(details?.reviews[0].note).toBe(note);
  });

  it("names with markup are refused at session start", async () => {
    const turnstile = fakeSiteverify();
    for (const [i, name] of [
      "<script>alert(1)</script>",
      'Ana"><img src=x>',
      "Robert'); DROP",
    ].entries()) {
      const response = await start(
        { name, consent: true, turnstileToken: `n-${i}` },
        { "cf-connecting-ip": "203.0.113.8" },
        turnstile.verify,
      );
      expect(response.status, name).toBe(400);
    }
  });
});
