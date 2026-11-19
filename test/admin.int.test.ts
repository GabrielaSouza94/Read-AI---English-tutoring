/**
 * T5.3: the admin console's actions against real local D1 and KV: revert, trust, hide, delete,
 * the kill switch and usage, each audited exactly once.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import {
  adminDeleteResult,
  adminOverview,
  parseAdminCommand,
  revertReview,
  runAdminCommand,
  setKillSwitch,
  setResultHidden,
  setReviewerTrusted,
} from "../app/lib/admin";
import { guardSessionStart, recordSpeechMinutes } from "../app/lib/limits";
import { listPortal } from "../app/lib/portal";
import { getResultDetails } from "../app/lib/result-details";
import { submitReview } from "../app/lib/reviews";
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

const NOW = new Date(Date.UTC(2026, 10, 16, 12));
const ctx = () => ({ db, kv, adminId: 1, requestId: "req-1", now: NOW });

let seq = 0;
async function seedResult(flags: string[] = ["wcpm_gap"], name = "Ana S.") {
  seq += 1;
  const participant = `p-${seq}`;
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
       VALUES (?1, ?2, ?3, 'b', 0, 'ip', 0, 9e15)`,
    )
    .bind(participant, name, `K${seq}Q2`.slice(0, 4).padEnd(4, "Z"))
    .run();
  const row = await db
    .prepare(
      `INSERT INTO test_results (participant_id, test_id, session_id, ai_wcpm, ai_accuracy, ai_fluency,
         final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
       VALUES (?1, 1, 'run', 120, 95, 90, 120, 95, 90, ?2, ?3, ?4) RETURNING id`,
    )
    .bind(
      participant,
      flags.length > 0 ? "needs_review" : "auto",
      JSON.stringify(flags),
      NOW.getTime() - seq * 1000,
    )
    .first<{ id: number }>();
  if (!row) throw new Error("no result");
  return row.id;
}

let clock = NOW.getTime();
async function review(resultId: number, reviewerName: string, wcpm: number, expected: number) {
  const response = await submitReview({
    db,
    kv,
    resultId,
    body: {
      reviewerName,
      finalWcpm: wcpm,
      finalAccuracy: 90,
      finalFluency: 85,
      expectedReviewCount: expected,
      turnstileToken: "t",
    },
    ip: "x",
    ipHash: "ip",
    now: new Date((clock += 1000)),
    verifyCaptcha: async () => ({ ok: true }),
  });
  const body = (await response.json()) as { review: { id: number } };
  return body.review.id;
}

const result = (id: number) =>
  db
    .prepare("SELECT final_wcpm, ai_wcpm, review_status FROM test_results WHERE id = ?1")
    .bind(id)
    .first<{ final_wcpm: number; ai_wcpm: number; review_status: string }>();
const audit = async () =>
  (
    await db
      .prepare(
        "SELECT action, admin_id, target_type, target_id, details, request_id FROM admin_audit ORDER BY id",
      )
      .all<{
        action: string;
        admin_id: number;
        target_type: string;
        target_id: string;
        details: string | null;
        request_id: string;
      }>()
  ).results;

describe("revertReview (T5.3)", () => {
  it("recomputes the final score and status: latest reverted → the one before", async () => {
    const id = await seedResult();
    await review(id, "Maria Lima", 100, 0);
    const second = await review(id, "Joao Paz", 110, 1);
    expect(await result(id)).toMatchObject({ final_wcpm: 110, review_status: "reviewed" });

    expect(await revertReview(ctx(), second)).toBe("done");
    expect(await result(id)).toMatchObject({
      final_wcpm: 100,
      review_status: "reviewed",
      ai_wcpm: 120,
    });
    const details = await getResultDetails(db, id);
    expect(details?.reviews.find((r) => r.id === second)?.revertedAt).toBe(NOW.getTime());
  });

  it("reverting the only review: flagged → Needs review with AI scores; not flagged → Auto", async () => {
    const flagged = await seedResult(["accuracy_gap"]);
    await revertReview(ctx(), await review(flagged, "Maria Lima", 100, 0));
    expect(await result(flagged)).toEqual({
      final_wcpm: 120,
      ai_wcpm: 120,
      review_status: "needs_review",
    });

    const clean = await seedResult([]);
    await revertReview(ctx(), await review(clean, "Maria Lima", 100, 0));
    expect(await result(clean)).toMatchObject({ final_wcpm: 120, review_status: "auto" });
  });

  it("a second revert changes nothing and is not audited again; unknown → not_found", async () => {
    const id = await seedResult();
    const reviewId = await review(id, "Maria Lima", 100, 0);
    expect(await revertReview(ctx(), reviewId)).toBe("done");
    expect(await revertReview(ctx(), reviewId)).toBe("unchanged");
    expect(await revertReview(ctx(), 99_999)).toBe("not_found");
    expect(await audit()).toEqual([
      {
        action: "revert",
        admin_id: 1,
        target_type: "review",
        target_id: String(reviewId),
        details: JSON.stringify({ resultId: id }),
        request_id: "req-1",
      },
    ]);
  });
});

describe("setReviewerTrusted (T5.3)", () => {
  it("trusting a reviewer marks all their reviews, past and future; others stay untrusted", async () => {
    const a = await seedResult();
    const b = await seedResult();
    const first = await review(a, "Maria Lima", 100, 0);
    await review(b, "Maria Lima", 101, 0);
    await review(b, "Joao Paz", 102, 1);

    expect(await setReviewerTrusted(ctx(), first, true)).toBe("done");
    const rows = await db
      .prepare("SELECT reviewer_name, trusted FROM review_events ORDER BY id")
      .all<{ reviewer_name: string; trusted: number }>();
    expect(rows.results.map((r) => [r.reviewer_name, r.trusted])).toEqual([
      ["Maria L.", 1],
      ["Maria L.", 1],
      ["Joao P.", 0],
    ]);
    // A new review by the same name is trusted too (T5.1).
    await review(a, "Maria Lima", 103, 1);
    expect(
      (
        await db
          .prepare("SELECT trusted FROM review_events ORDER BY id DESC")
          .first<{ trusted: number }>()
      )?.trusted,
    ).toBe(1);

    expect(await setReviewerTrusted(ctx(), first, true)).toBe("unchanged");
    expect(await setReviewerTrusted(ctx(), first, false)).toBe("done");
    expect((await audit()).map((e) => e.action)).toEqual(["trust", "untrust"]);
    // The audit names the review, never the reviewer.
    expect(JSON.stringify(await audit())).not.toContain("Maria");
  });
});

describe("setResultHidden (T5.3)", () => {
  it("a hidden participant leaves the portal lists, search, details and exports; unhide restores", async () => {
    const id = await seedResult([], "Rude R.");
    const completed = async (search?: string) =>
      (await listPortal(db, { status: "completed", search }, NOW)).items.map((i) => i.id);
    expect(await completed()).toContain(id);

    expect(await setResultHidden(ctx(), id, true)).toBe("done");
    expect(await completed()).not.toContain(id);
    expect(await completed("Rude")).toEqual([]);
    expect(await getResultDetails(db, id)).toBeNull();

    expect(await setResultHidden(ctx(), id, true)).toBe("unchanged");
    expect(await setResultHidden(ctx(), id, false)).toBe("done");
    expect(await completed("Rude")).toEqual([id]);
    expect(await setResultHidden(ctx(), 99_999, true)).toBe("not_found");
    expect((await audit()).map((e) => [e.action, e.target_id])).toEqual([
      ["hide", String(id)],
      ["unhide", String(id)],
    ]);
  });
});

describe("adminDeleteResult (T5.3)", () => {
  it("deletes the result and its data; the participant too when it was the last one", async () => {
    const id = await seedResult();
    await review(id, "Maria Lima", 100, 0);
    expect(await adminDeleteResult(ctx(), id)).toBe("done");
    expect(await result(id)).toBeNull();
    const left = await db
      .prepare(
        "SELECT (SELECT COUNT(*) FROM review_events) AS reviews, (SELECT COUNT(*) FROM participants) AS people",
      )
      .first<{ reviews: number; people: number }>();
    expect(left).toEqual({ reviews: 0, people: 0 });
    expect(await adminDeleteResult(ctx(), id)).toBe("not_found");
    expect(await audit()).toEqual([
      expect.objectContaining({
        action: "delete",
        target_type: "test_result",
        target_id: String(id),
        details: JSON.stringify({ participantDeleted: true }),
      }),
    ]);
  });
});

describe("kill switch and usage (T5.3)", () => {
  const guard = () => guardSessionStart({ db, kv, ipHash: "ip", dailySttMinutesCap: 80, now: NOW });

  it("on: new starts get Demo paused; off: they work again; each change audited once", async () => {
    expect(await guard()).toBeNull();
    expect(await setKillSwitch(ctx(), true)).toBe("done");
    const paused = await guard();
    expect(paused?.status).toBe(503);
    expect(await paused?.json()).toMatchObject({
      error: { code: "DEMO_PAUSED", message: "Demo paused. Please try again later." },
    });
    expect(await setKillSwitch(ctx(), true)).toBe("unchanged");

    // It carries over to the next day.
    const tomorrow = new Date(NOW.getTime() + 24 * 3600 * 1000);
    expect(
      (await guardSessionStart({ db, kv, ipHash: "ip2", dailySttMinutesCap: 80, now: tomorrow }))
        ?.status,
    ).toBe(503);

    expect(await setKillSwitch(ctx(), false)).toBe("done");
    expect(await guard()).toBeNull();
    expect((await audit()).map((e) => [e.action, e.target_type])).toEqual([
      ["kill_switch_on", "site"],
      ["kill_switch_off", "site"],
    ]);
  });

  it("the overview: today's and this month's minutes and tests, the cap, results and reviews", async () => {
    await recordSpeechMinutes(db, new Date(Date.UTC(2026, 10, 2)), 10.25);
    await recordSpeechMinutes(db, NOW, 2.5);
    await db.prepare("UPDATE usage_daily SET tests_started = 3 WHERE date = '2026-11-16'").run();
    await recordSpeechMinutes(db, new Date(Date.UTC(2026, 9, 31)), 50); // last month
    const id = await seedResult();
    await review(id, "Maria Lima", 100, 0);
    await setResultHidden(ctx(), id, true);

    const overview = await adminOverview(db, NOW, 80);
    expect(overview.usage).toEqual({
      today: { minutes: 2.5, tests: 3 },
      month: { minutes: 12.8, tests: 3, days: 16 },
      dailyCap: 80,
      paused: false,
    });
    // The admin sees hidden results.
    expect(overview.results).toEqual([
      expect.objectContaining({
        id,
        hidden: true,
        status: "reviewed",
        final: { wcpm: 100, accuracy: 90, fluency: 85 },
      }),
    ]);
    expect(overview.reviews).toEqual([
      expect.objectContaining({
        resultId: id,
        reviewerName: "Maria L.",
        trusted: false,
        revertedAt: null,
      }),
    ]);
  });
});

describe("parseAdminCommand and runAdminCommand (T5.3)", () => {
  it("parses form and JSON values; refuses unknown actions and missing ids", () => {
    expect(parseAdminCommand("hide", "12")).toEqual({ action: "hide", id: 12 });
    expect(parseAdminCommand("revert", 7)).toEqual({ action: "revert", id: 7 });
    expect(parseAdminCommand("pause", null)).toEqual({ action: "pause", id: null });
    expect(parseAdminCommand("hide", null)).toBeNull();
    expect(parseAdminCommand("hide", "0")).toBeNull();
    expect(parseAdminCommand("hide", "1; DROP")).toBeNull();
    expect(parseAdminCommand("drop", 1)).toBeNull();
  });

  it("dispatches to the action", async () => {
    const id = await seedResult();
    expect(await runAdminCommand(ctx(), { action: "hide", id })).toBe("done");
    expect(await runAdminCommand(ctx(), { action: "pause", id: null })).toBe("done");
    expect(await runAdminCommand(ctx(), { action: "delete", id })).toBe("done");
    expect((await audit()).map((e) => e.action)).toEqual(["hide", "kill_switch_on", "delete"]);
  });
  // T6.8: production has no debug routes, so the launch's test alert is sent from the console.
  it("test-alert: sends one alert, at most one per 10 minutes, audited each time it is sent", async () => {
    const sent: { subject: string; text: string }[] = [];
    const notify = async (alert: { subject: string; text: string }) => {
      sent.push(alert);
    };
    expect(parseAdminCommand("test-alert", null)).toEqual({ action: "test-alert", id: null });
    expect(await runAdminCommand({ ...ctx(), notify }, { action: "test-alert", id: null })).toBe(
      "done",
    );
    expect(sent).toEqual([{ ...sent[0], subject: "Test alert" }]);
    expect(await runAdminCommand({ ...ctx(), notify }, { action: "test-alert", id: null })).toBe(
      "unchanged",
    );
    expect(sent).toHaveLength(1);
    expect((await audit()).map((e) => e.action)).toEqual(["test_alert"]);

    // Delivery fails (no key set): not sent, not audited, and the next try may send again.
    await kv.delete("alert:test");
    const failing = async () => {
      throw new Error("ALERT_EMAIL or RESEND_API_KEY is not set");
    };
    expect(
      await runAdminCommand({ ...ctx(), notify: failing }, { action: "test-alert", id: null }),
    ).toBe("unchanged");
    expect((await audit()).map((e) => e.action)).toEqual(["test_alert"]);
  });
});
