/**
 * T3.7: a test run gets its `test_results` row when it starts; finalize fills it in once, from
 * that run's attempts, and returns the stored result on every later call.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { beginTest } from "../app/lib/assessment";
import { getTest, type TestDetail } from "../app/lib/catalog";
import { finalizeResult, type FinalizedResult } from "../app/lib/finalize";
import type { TestSession } from "../app/lib/steps";
import { saveTestSession } from "../app/lib/test-session";
import {
  applyMigrations,
  count,
  createTestDatabase,
  runStatements,
  type TestD1,
  type TestKV,
} from "./d1";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;
let test1: TestDetail;

const PARTICIPANT = "participant-1";
const NOW = new Date("2026-11-08T14:00:00Z");

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  const found = await getTest(db, 1);
  if (!found) throw new Error("test 1 not seeded");
  test1 = found;
  for (const [id, browser, code] of [
    [PARTICIPANT, "browser-1", "K7Q2"],
    ["participant-2", "browser-2", "M3P9"],
  ]) {
    await db
      .prepare(
        `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
         VALUES (?1, 'Ana S.', ?3, ?2, 0, 'ip', 0, 0)`,
      )
      .bind(id, browser, code)
      .run();
  }
});

afterEach(async () => {
  await dispose();
});

async function begin(): Promise<TestSession> {
  const session = await beginTest({
    db,
    kv,
    participantId: PARTICIPANT,
    test: test1,
    ipHash: "ip-a",
    dailySttMinutesCap: 80,
    now: NOW,
  });
  if (session instanceof Response) throw new Error(`begin refused: ${session.status}`);
  return session;
}

/** One saved attempt of this run (only the columns finalize reads, plus the required ones). */
async function attempt(
  session: TestSession,
  stepNumber: number,
  attemptNumber: number,
  scores: { dg: [number, number, number]; az: [number, number, number]; flags?: string[] },
) {
  await db
    .prepare(
      `INSERT INTO attempts (id, participant_id, test_id, session_id, step_number, attempt_number,
         deepgram_wcpm, deepgram_accuracy, deepgram_fluency, deepgram_confidence,
         azure_wcpm, azure_accuracy, azure_fluency, azure_completeness, flags, passed,
         deepgram_feedback, azure_feedback)
       VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?7, ?8, 0.95, ?9, ?10, ?11, 98, ?12, 1, 'DG ok', 'AZ ok')`,
    )
    .bind(
      `${session.sessionId}:${stepNumber}:${attemptNumber}`,
      PARTICIPANT,
      session.sessionId,
      stepNumber,
      attemptNumber,
      ...scores.dg,
      ...scores.az,
      JSON.stringify(scores.flags ?? []),
    )
    .run();
}

const GOOD = {
  dg: [100, 92, 85] as [number, number, number],
  az: [96, 94, 88] as [number, number, number],
};

/** A finished run of test 1 (3 parts), with `flaggedStep` carrying a step flag. */
async function finishedRun(flaggedStep?: number): Promise<TestSession> {
  const session = await begin();
  for (let step = 1; step <= 3; step++) {
    await attempt(session, step, 1, { ...GOOD, flags: step === flaggedStep ? ["wcpm_gap"] : [] });
  }
  await saveTestSession(kv, { ...session, stepNumber: 3, done: true });
  return session;
}

const finalize = (
  session: TestSession,
  participantId = PARTICIPANT,
  groupCode: string | null = "PROF-1",
) => finalizeResult({ db, kv, participantId, resultId: session.resultId, groupCode, now: NOW });

describe("test_results row (T3.7)", () => {
  it("is created, unfinalized, when the test starts", async () => {
    const session = await begin();
    const row = await db
      .prepare(
        "SELECT participant_id, test_id, session_id, review_status, finalized_at FROM test_results WHERE id = ?1",
      )
      .bind(session.resultId)
      .first();
    expect(row).toEqual({
      participant_id: PARTICIPANT,
      test_id: 1,
      session_id: session.sessionId,
      review_status: null,
      finalized_at: null,
    });
  });

  it("is unique per participant, test and run", async () => {
    const session = await begin();
    await expect(
      db
        .prepare(
          "INSERT INTO test_results (participant_id, test_id, session_id) VALUES (?1, 1, ?2)",
        )
        .bind(PARTICIPANT, session.sessionId)
        .run(),
    ).rejects.toThrow(/UNIQUE/);
  });
});

describe("finalizeResult (T3.7)", () => {
  it("no flags → auto: step averages, best-of AI scores, agreement, group code", async () => {
    const session = await finishedRun();
    const result = (await finalize(session)) as FinalizedResult;

    expect(result).toMatchObject({
      id: session.resultId,
      testId: 1,
      groupCode: "PROF-1",
      ai: { wcpm: 100, accuracy: 94, fluency: 88 },
      final: { wcpm: 100, accuracy: 94, fluency: 88 },
      reviewStatus: "auto",
      flagReasons: [],
      feedback: { deepgram: "DG ok", azure: "AZ ok" },
      finalizedAt: NOW.toISOString(),
    });
    // WCPM 4/100, accuracy 2/100, fluency 3/100: mean 3% → 97.
    expect(result.agreementScore).toBe(97);
    expect(result.steps).toHaveLength(3);
    expect(result.steps.map((s) => s.stepType)).toEqual(["part", "part", "part"]);
  });

  it("any step flag → needs_review with its reason", async () => {
    const session = await finishedRun(3);
    expect(await finalize(session)).toMatchObject({
      reviewStatus: "needs_review",
      flagReasons: ["wcpm_gap"],
    });
  });

  it("averages a step's attempts: fluency 50 and 100 → 75", async () => {
    const session = await begin();
    await attempt(session, 1, 1, { dg: [100, 90, 50], az: [100, 90, 50] });
    await attempt(session, 1, 2, { dg: [100, 90, 100], az: [100, 90, 100] });
    await saveTestSession(kv, { ...session, done: true });
    const result = (await finalize(session)) as FinalizedResult;
    expect(result.steps[0]).toMatchObject({ attempts: 2, metrics: { deepgram: { fluency: 75 } } });
  });

  it("finalize twice concurrently → one result row and one set of step rows", async () => {
    const session = await finishedRun();
    const [a, b] = await Promise.all([finalize(session), finalize(session)]);
    expect(a).toEqual(b);
    expect(await count(db, "test_results")).toBe(1);
    expect(await count(db, "test_step_result")).toBe(3);
  });

  it("a repeat call returns the stored result unchanged, even after the session expired", async () => {
    const session = await finishedRun();
    const first = await finalize(session);
    await kv.put(`session:${PARTICIPANT}:1`, "expired", { expirationTtl: 60 });
    const later = await finalizeResult({
      db,
      kv,
      participantId: PARTICIPANT,
      resultId: session.resultId,
      groupCode: "OTHER",
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(later).toEqual(first);
    expect(await count(db, "test_step_result")).toBe(3);
  });

  it("refuses a test that is not finished", async () => {
    const session = await begin();
    const response = (await finalize(session)) as Response;
    expect(response.status).toBe(400);
    expect(await count(db, "test_step_result")).toBe(0);
  });

  it("is not found for another participant's result", async () => {
    const session = await finishedRun();
    expect(((await finalize(session, "participant-2")) as Response).status).toBe(404);
  });

  it("only reads this run's attempts, not an earlier run of the same test", async () => {
    const earlier = await finishedRun();
    await finalize(earlier);
    const second = await finishedRun(); // a new run: begin() starts over once the first is done
    expect(second.sessionId).not.toBe(earlier.sessionId);
    const result = (await finalize(second)) as FinalizedResult;
    expect(result.steps.map((s) => s.attempts)).toEqual([1, 1, 1]);
  });
});
