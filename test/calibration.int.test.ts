/**
 * T6.7: the calibration replay is only useful if, under the current rules, it decides exactly
 * what the app decided. Each test 1 fixture is read for every part through the real pipeline
 * (providers answered from its saved responses), retried up to the limit and finalized. The
 * replay of the stored rows must then give the same pass and flags for every attempt, and the
 * same flag reasons for every result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { SEED_TESTS } from "../app/db/seed-data";
import { beginTest, submitAttempt } from "../app/lib/assessment";
import {
  type CalAttempt,
  calibrationQuery,
  decideStored,
  groupByResult,
  replayResult,
  seedRules,
  sentenceIdsOf,
} from "../app/lib/calibration";
import { getTest } from "../app/lib/catalog";
import { DEEPGRAM_LISTEN_URL } from "../app/lib/deepgram";
import { finalizeResult } from "../app/lib/finalize";
import { GEMINI_URL } from "../app/lib/gemini";
import { pipelineScorer } from "../app/lib/score-attempt";
import { loadTestSession } from "../app/lib/test-session";
import { applyMigrations, createTestDatabase, runStatements, type TestD1, type TestKV } from "./d1";
import { FIXTURES, loadFixtureAudio, loadFixtureResponses } from "./fixtures/fixtures";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;

const NOW = new Date("2026-11-18T10:00:00Z");
const TEST_1 = FIXTURES.filter((f) => f.testId === 1).map((f) => f.id);

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await dispose();
});

/** One participant reads test 1 with this fixture for every part, then finalizes. */
async function run(fixtureId: string, n: number): Promise<number> {
  const saved = loadFixtureResponses(fixtureId);
  const fetchImpl = async (url: string): Promise<Response> => {
    if (url === DEEPGRAM_LISTEN_URL) return Response.json(saved.deepgram);
    if (url.includes(".stt.speech.microsoft.com/")) return Response.json(saved.azure[0].response);
    if (url === GEMINI_URL) {
      const output = {
        listOfWordsToHighlight: [],
        feedback: "Ok.",
        wordsSkipped: [],
        wordsAdded: [],
      };
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }],
      });
    }
    throw new Error(`unexpected request to ${url}`);
  };
  const participantId = `cal-${n}`;
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
       VALUES (?1, 'Cal C.', ?2, ?1, 0, 'h', 0, 9000000000000)`,
    )
    .bind(participantId, `CA${String(n).padStart(2, "0")}`)
    .run();
  const test = await getTest(db, 1);
  if (!test) throw new Error("no test 1");
  const begun = await beginTest({
    db,
    kv,
    participantId,
    test,
    ipHash: `h${n}`,
    dailySttMinutesCap: 10_000,
    now: NOW,
  });
  if (begun instanceof Response) throw new Error(`begin refused: ${begun.status}`);
  let tick = 0;
  const scorer = pipelineScorer({
    db,
    kv,
    deepgramApiKey: "dg",
    azure: { key: "az", region: "brazilsouth" },
    geminiApiKey: "gm",
    langsmith: null,
    policy: { timeoutMs: 1000, retryDelayMs: 0, fetchImpl },
    clock: () => (tick += 1500),
  });
  const audio = loadFixtureAudio(fixtureId);
  for (let i = 0; i < 12; i++) {
    const session = await loadTestSession(kv, participantId, 1);
    if (!session || session.done) break;
    const response = await submitAttempt({
      kv,
      participantId,
      test,
      stepNumber: session.stepNumber,
      audio,
      scorer,
      now: NOW,
    });
    expect(response.status).toBe(200);
  }
  const finalized = await finalizeResult({
    db,
    kv,
    participantId,
    resultId: begun.resultId,
    groupCode: null,
    now: NOW,
  });
  if (finalized instanceof Response) throw new Error(`finalize refused: ${finalized.status}`);
  return begun.resultId;
}

describe("calibration replay matches the app (T6.7)", { timeout: 60_000 }, () => {
  it("same pass and flags per attempt, same flag reasons per result, for every test 1 fixture", async () => {
    for (const [n, id] of TEST_1.entries()) await run(id, n);

    const { results: rows } = await db.prepare(calibrationQuery()).all<CalAttempt>();
    const stored = new Map(
      (
        await db
          .prepare("SELECT id, flag_reasons FROM test_results WHERE finalized_at IS NOT NULL")
          .all<{ id: number; flag_reasons: string }>()
      ).results.map((r) => [r.id, JSON.parse(r.flag_reasons) as string[]]),
    );
    const test = SEED_TESTS[0];
    const rules = seedRules(test);
    const byResult = groupByResult(rows);
    expect(byResult.size).toBe(TEST_1.length);

    // The fixtures give a mix: passes, retries, and flagged results.
    expect(rows.some((r) => r.passed === 0)).toBe(true);
    expect([...stored.values()].some((reasons) => reasons.length > 0)).toBe(true);

    for (const row of rows) {
      const decision = decideStored(row, rules);
      expect(
        { passed: decision.passed ? 1 : 0, flags: decision.flags },
        `result ${row.result_id} step ${row.step_number} try ${row.attempt_number}`,
      ).toEqual({ passed: row.passed, flags: JSON.parse(row.flags ?? "[]") as string[] });
    }
    for (const [resultId, attempts] of byResult) {
      expect(
        replayResult(attempts, rules, sentenceIdsOf(test)).flagReasons,
        `result ${resultId}`,
      ).toEqual(stored.get(resultId));
    }
  });

  it("leaves out demo results and results finished before `since`", async () => {
    await run("t1-clean", 0);
    expect((await db.prepare(calibrationQuery("2026-11-19")).all()).results).toHaveLength(0);
    expect((await db.prepare(calibrationQuery("2026-11-18")).all()).results.length).toBeGreaterThan(
      0,
    );
    await runStatements(db, ["UPDATE participants SET seeded = 1"]);
    expect((await db.prepare(calibrationQuery()).all()).results).toHaveLength(0);
    expect(() => calibrationQuery("18/11/2026")).toThrow();
  });
});
