/**
 * T5.1: public reviews against real local D1 and KV: saving, validation, captcha, the daily limit,
 * concurrency, trusted names, and the final score after a revert.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { getResultDetails } from "../app/lib/result-details";
import { recomputeFinalStatement, resolveFinalScores, submitReview } from "../app/lib/reviews";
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

const AI = { wcpm: 120, accuracy: 95, fluency: 90 };

async function seedResult(options: { hidden?: boolean; finalized?: boolean } = {}) {
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, hidden, created_at, delete_after)
       VALUES ('ana', 'Ana S.', 'K7Q2', 'b', 0, 'ip', ?1, 0, 9e15) ON CONFLICT DO NOTHING`,
    )
    .bind(options.hidden ? 1 : 0)
    .run();
  const row = await db
    .prepare(
      `INSERT INTO test_results (participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
         final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
       VALUES ('ana', 1, ?1, 120, 95, 90, 120, 95, 90, 'needs_review', '["wcpm_gap"]', ?2) RETURNING id`,
    )
    .bind(`run-${Math.random()}`, options.finalized === false ? null : 1_794_000_000_000)
    .first<{ id: number }>();
  if (!row) throw new Error("no result");
  return row.id;
}

type Overrides = Partial<{
  resultId: number;
  body: Record<string, unknown>;
  ipHash: string;
  captcha: "ok" | "invalid" | "unavailable";
  now: Date;
}>;

let clock = 1_794_100_000_000;
const submit = (resultId: number, o: Overrides = {}) =>
  submitReview({
    db,
    kv,
    resultId,
    body: {
      reviewerName: "Maria Lima",
      finalWcpm: 100,
      finalAccuracy: 94,
      finalFluency: 88,
      note: "Read slower than scored.",
      expectedReviewCount: 0,
      turnstileToken: "token",
      ...o.body,
    },
    ip: "198.51.100.7",
    ipHash: o.ipHash ?? "ip-a",
    now: o.now ?? new Date((clock += 1000)),
    verifyCaptcha: async () =>
      o.captcha === undefined || o.captcha === "ok"
        ? { ok: true }
        : { ok: false, reason: o.captcha },
  });

const result = (id: number) =>
  db
    .prepare(
      "SELECT ai_wcpm, ai_accuracy, ai_fluency, final_wcpm, final_accuracy, final_fluency, review_status FROM test_results WHERE id = ?1",
    )
    .bind(id)
    .first<Record<string, number | string>>();

describe("submitReview (T5.1)", () => {
  it("201: the final scores and status change, the AI scores do not; the event is stored", async () => {
    const id = await seedResult();
    const response = await submit(id);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      review: {
        reviewerName: "Maria L.",
        trusted: false,
        oldValues: AI,
        newValues: { wcpm: 100, accuracy: 94, fluency: 88 },
      },
      result: {
        final: { wcpm: 100, accuracy: 94, fluency: 88 },
        reviewStatus: "reviewed",
        reviewCount: 1,
      },
    });
    expect(await result(id)).toEqual({
      ai_wcpm: 120,
      ai_accuracy: 95,
      ai_fluency: 90,
      final_wcpm: 100,
      final_accuracy: 94,
      final_fluency: 88,
      review_status: "reviewed",
    });
    const event = await db
      .prepare(
        "SELECT reviewer_name, ip_hash, old_values, note FROM review_events WHERE test_results_id = ?1",
      )
      .bind(id)
      .first<Record<string, string>>();
    expect(event).toEqual({
      reviewer_name: "Maria L.",
      ip_hash: "ip-a",
      old_values: JSON.stringify(AI),
      note: "Read slower than scored.",
    });
    const details = await getResultDetails(db, id);
    expect(details?.reviews).toHaveLength(1);
    expect(details?.final).toEqual({ wcpm: 100, accuracy: 94, fluency: 88 });
  });

  it("out-of-range values → 400 with field errors, and nothing saved", async () => {
    const id = await seedResult();
    const response = await submit(id, {
      body: { finalWcpm: 999, finalAccuracy: 101, reviewerName: "1" },
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string; fields: object } };
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(Object.keys(body.error.fields).sort()).toEqual([
      "finalAccuracy",
      "finalWcpm",
      "reviewerName",
    ]);
    expect((await result(id))?.final_wcpm).toBe(120);
  });

  it("bad or missing captcha → 403; captcha service down → 403 retryable", async () => {
    const id = await seedResult();
    expect((await submit(id, { captcha: "invalid" })).status).toBe(403);
    expect((await submit(id, { body: { turnstileToken: "" } })).status).toBe(403);
    const down = await submit(id, { captcha: "unavailable" });
    expect(down.status).toBe(403);
    expect(await down.json()).toMatchObject({ error: { code: "CAPTCHA_FAILED", retryable: true } });
    expect((await result(id))?.review_status).toBe("needs_review");
  });

  it("unknown, hidden or unfinished results → 404", async () => {
    expect((await submit(999)).status).toBe(404);
    expect((await submit(await seedResult({ finalized: false }))).status).toBe(404);
    await db.prepare("UPDATE participants SET hidden = 1").run();
    expect((await submit(await seedResult())).status).toBe(404);
  });

  it("the 21st review from an IP in a day → 429; another IP can still review", async () => {
    const id = await seedResult();
    for (let n = 0; n < 20; n++) {
      const response = await submit(id, { body: { expectedReviewCount: n, finalWcpm: 100 + n } });
      expect(response.status, `review ${n + 1}`).toBe(201);
    }
    const blocked = await submit(id, { body: { expectedReviewCount: 20 } });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: "RATE_LIMITED" } });
    expect((await submit(id, { body: { expectedReviewCount: 20 }, ipHash: "ip-b" })).status).toBe(
      201,
    );
  });

  it("two concurrent reviews from the same loaded state → one 201, one 409 with the latest state", async () => {
    const id = await seedResult();
    const responses = await Promise.all([
      submit(id, { body: { finalWcpm: 101 } }),
      submit(id, { body: { finalWcpm: 102 }, ipHash: "ip-b" }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    const stale = responses.find((r) => r.status === 409);
    const body = (await stale?.json()) as {
      error: { code: string };
      latest: { reviewCount: number };
    };
    expect(body.error.code).toBe("STALE_REVIEW");
    expect(body.latest.reviewCount).toBe(1);
    const count = await db
      .prepare("SELECT COUNT(*) AS n FROM review_events WHERE test_results_id = ?1")
      .bind(id)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("a stale form (count out of date) → 409, and the refused review does not use the daily limit", async () => {
    const id = await seedResult();
    expect((await submit(id)).status).toBe(201);
    for (let n = 0; n < 25; n++) {
      expect((await submit(id, { body: { expectedReviewCount: 0 } })).status).toBe(409);
    }
    expect((await submit(id, { body: { expectedReviewCount: 1 } })).status).toBe(201);
  });

  it("a trusted reviewer name stays trusted on new reviews", async () => {
    const id = await seedResult();
    await submit(id);
    await db.prepare("UPDATE review_events SET trusted = 1 WHERE reviewer_name = 'Maria L.'").run();
    const second = await submit(id, { body: { expectedReviewCount: 1 } });
    expect(await second.json()).toMatchObject({ review: { trusted: true } });
    const other = await submit(id, { body: { expectedReviewCount: 2, reviewerName: "Joao Paz" } });
    expect(await other.json()).toMatchObject({ review: { trusted: false } });
  });

  it("after a revert the final score falls back, as the resolver says; all reverted → AI and needs_review", async () => {
    const id = await seedResult();
    await submit(id, { body: { finalWcpm: 100 } });
    await submit(id, { body: { finalWcpm: 110, expectedReviewCount: 1 } });
    expect((await result(id))?.final_wcpm).toBe(110);

    const revert = async (wcpm: number) => {
      await db
        .prepare(
          "UPDATE review_events SET reverted_at = 1 WHERE test_results_id = ?1 AND json_extract(new_values, '$.wcpm') = ?2",
        )
        .bind(id, wcpm)
        .run();
      await recomputeFinalStatement(db, id).run();
    };
    await revert(110);
    const events = await db
      .prepare(
        "SELECT id, new_values, created_at, reverted_at FROM review_events WHERE test_results_id = ?1",
      )
      .bind(id)
      .all<{ id: number; new_values: string; created_at: number; reverted_at: number | null }>();
    const expected = resolveFinalScores(
      AI,
      events.results.map((e) => ({
        id: e.id,
        newValues: JSON.parse(e.new_values) as object,
        createdAt: e.created_at,
        revertedAt: e.reverted_at,
      })),
    );
    expect(await result(id)).toMatchObject({
      final_wcpm: expected.wcpm,
      final_accuracy: expected.accuracy,
      review_status: "reviewed",
    });
    expect(expected.wcpm).toBe(100);

    await revert(100);
    expect(await result(id)).toMatchObject({ final_wcpm: 120, review_status: "needs_review" });
  });
});
