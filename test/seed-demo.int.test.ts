/**
 * T4.4: the demo seed against real local D1. It is idempotent, creates the expected statuses (every
 * flag type among them), shows in the portal tagged "Demo", and survives the retention job.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { DEMO_RESULTS, demoParts, demoSeedStatements } from "../app/db/seed-demo";
import { SEED_TESTS } from "../app/db/seed-data";
import { summarise } from "../app/lib/finalize";
import { FLAGS } from "../app/lib/pass-rule";
import { listPortal } from "../app/lib/portal";
import { getResultDetails } from "../app/lib/result-details";
import { deleteExpiredParticipants } from "../app/lib/retention";
import { applyMigrations, createTestDatabase, runStatements, type TestD1 } from "./d1";

let db: TestD1;
let dispose: () => Promise<void>;

beforeEach(async () => {
  ({ db, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
});

afterEach(async () => {
  await dispose();
});

const TABLES = [
  "participants",
  "test_results",
  "attempts",
  "attempt_step",
  "test_step_result",
  "review_events",
];

async function counts() {
  const out: Record<string, number> = {};
  for (const table of TABLES) {
    const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
    out[table] = row?.n ?? 0;
  }
  return out;
}

describe("demo data (T4.4)", () => {
  it("each demo raises exactly the flags it is meant to show, by the real rules", () => {
    for (const demo of DEMO_RESULTS) {
      const test = SEED_TESTS.find((t) => t.id === demo.testId);
      if (!test) throw new Error("no test");
      expect(summarise(demoParts(demo), test).flagReasons, demo.key).toEqual(demo.expectedFlags);
    }
    // Every flag type appears once, and codes can never be generated (they contain 0 or 1).
    expect(DEMO_RESULTS.flatMap((d) => d.expectedFlags).sort()).toEqual([...FLAGS].sort());
    for (const demo of DEMO_RESULTS) expect(demo.code).toMatch(/^[A-Z0-9]{4}$/);
    for (const demo of DEMO_RESULTS) expect(demo.code).toMatch(/[01]/);
  });
});

describe("demoSeedStatements (T4.4)", () => {
  it("is idempotent: a second run changes nothing", async () => {
    await runStatements(db, demoSeedStatements());
    const first = await counts();
    expect(first).toMatchObject({ participants: 8, test_results: 8, review_events: 3 });
    expect(first.test_step_result).toBe(24);

    const before = await db
      .prepare("SELECT * FROM test_results ORDER BY id")
      .all<Record<string, unknown>>();
    await runStatements(db, demoSeedStatements());
    expect(await counts()).toEqual(first);
    const after = await db
      .prepare("SELECT * FROM test_results ORDER BY id")
      .all<Record<string, unknown>>();
    expect(after.results).toEqual(before.results);
  });

  it("creates the expected statuses and fills every finished tab, tagged Demo", async () => {
    await runStatements(db, demoSeedStatements());
    const rows = await db
      .prepare(
        `SELECT p.display_name, r.review_status, r.flag_reasons, r.final_wcpm, r.ai_wcpm
         FROM test_results r JOIN participants p ON p.id = r.participant_id ORDER BY r.finalized_at`,
      )
      .all<{
        display_name: string;
        review_status: string;
        flag_reasons: string;
        final_wcpm: number;
        ai_wcpm: number;
      }>();
    expect(rows.results.map((r) => [r.display_name, r.review_status])).toEqual([
      ["Ana P.", "auto"],
      ["Bruno C.", "auto"],
      ["Chen W.", "needs_review"],
      ["Dina R.", "needs_review"],
      ["Eva M.", "needs_review"],
      ["Felipe A.", "needs_review"],
      ["Grace O.", "reviewed"],
      ["Hugo T.", "reviewed"],
    ]);
    const [, , , , , , grace, hugo] = rows.results;
    expect(grace.final_wcpm).toBe(124);
    expect(grace.ai_wcpm).not.toBe(124);
    // Hugo's later review was reverted: the earlier one stands.
    expect(hugo.final_wcpm).toBe(120);

    const now = new Date();
    const completed = await listPortal(db, { status: "completed" }, now);
    expect(completed.total).toBe(8);
    expect(completed.items.every((i) => i.demo)).toBe(true);
    const needsReview = await listPortal(db, { status: "needs_review" }, now);
    expect(needsReview.items.map((i) => i.flagReasons)).toEqual([
      ["accuracy_gap"],
      ["wcpm_gap"],
      ["verdict_split"],
      ["unreliable_input"],
    ]);
  });

  it("the details view works for a demo result, with its parts, words and history", async () => {
    await runStatements(db, demoSeedStatements());
    const row = await db
      .prepare("SELECT id FROM test_results WHERE session_id = 'demo-reverted-review'")
      .first<{ id: number }>();
    const details = await getResultDetails(db, row?.id ?? 0);
    expect(details).toMatchObject({ demo: true, displayName: "Hugo T.", reviewStatus: "reviewed" });
    expect(details?.parts).toHaveLength(3);
    expect(details?.troubleWords).toContain("consequently");
    expect(details?.parts[1].words.highlighted).toEqual(["consequently"]);
    expect(details?.reviews.map((r) => [r.reviewerName, r.revertedAt === null])).toEqual([
      ["Anon R.", false],
      ["Prof. Souza", true],
    ]);
  });

  it("the retention job never deletes demo participants", async () => {
    await runStatements(db, demoSeedStatements());
    const deleted = await deleteExpiredParticipants(db, new Date(Date.UTC(2030, 0, 1)));
    expect(deleted).toBe(0);
    expect((await counts()).participants).toBe(8);
  });

  it("keeps a review a visitor added to a demo result on the next run", async () => {
    await runStatements(db, demoSeedStatements());
    await db
      .prepare(
        `INSERT INTO review_events (test_results_id, reviewer_name, trusted, old_values, new_values, ip_hash, created_at)
         SELECT id, 'Visitor V.', 0, '{}', '{}', 'ip', 1 FROM test_results WHERE session_id = 'demo-auto-a2'`,
      )
      .run();
    await runStatements(db, demoSeedStatements());
    expect((await counts()).review_events).toBe(4);
  });
});
