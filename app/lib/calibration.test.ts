import { describe, expect, it } from "vitest";

import { SEED_TESTS } from "../db/seed-data";
import {
  type CalAttempt,
  calibrationReport,
  percentiles,
  replayResult,
  reportTest,
  type Rules,
  seedRules,
  sentenceIdsOf,
  suggestMismatch,
  sweepMismatch,
} from "./calibration";
import { buildSteps } from "./steps";

const TEST = SEED_TESTS[0];
const RULES = seedRules(TEST);
const STEPS = buildSteps(sentenceIdsOf(TEST));
/** The text of each step (part), from the seed. */
const stepText = (step: number) =>
  STEPS[step - 1].sentenceIds
    .map((id) => TEST.sentences[sentenceIdsOf(TEST).indexOf(id)])
    .join(" ");

let resultId = 0;
/** A good read of the step by both scorers, with overrides. */
function attempt(step: number, n: number, over: Partial<CalAttempt> = {}): CalAttempt {
  return {
    result_id: resultId,
    test_id: TEST.id,
    step_number: step,
    attempt_number: n,
    deepgram_wcpm: 110,
    deepgram_accuracy: 96,
    deepgram_fluency: 90,
    deepgram_confidence: 0.95,
    deepgram_transcript: stepText(step),
    azure_wcpm: 105,
    azure_accuracy: 94,
    azure_fluency: 88,
    azure_completeness: 100,
    azure_prosody: 85,
    reference: stepText(step),
    ...over,
  };
}
/** A result: one good attempt per step, step 2 replaced by `step2` when given. */
function result(step2?: CalAttempt[]): CalAttempt[] {
  resultId++;
  return [attempt(1, 1), ...(step2 ?? [attempt(2, 1)]), attempt(3, 1)].map((a) => ({
    ...a,
    result_id: resultId,
  }));
}
const ids = sentenceIdsOf(TEST);

describe("replayResult (T6.7)", () => {
  it("a good read under the seed rules: every step passes first time, no flags", () => {
    expect(replayResult(result(), RULES, ids)).toMatchObject({
      flagReasons: [],
      steps: 3,
      passedSteps: 3,
      firstTrySteps: 3,
      attemptsUsed: 3,
      unobservedRetries: 0,
    });
  });

  it("flags a WCPM gap at the current limit (25%) but not at 35%", () => {
    const gap = result([attempt(2, 1, { deepgram_wcpm: 140, azure_wcpm: 100 })]); // 28.6%
    expect(replayResult(gap, RULES, ids).flagReasons).toEqual(["wcpm_gap"]);
    expect(replayResult(gap, { ...RULES, mismatchWcpmPct: 35 }, ids).flagReasons).toEqual([]);
  });

  it("a stricter threshold fails an attempt that passed; the missing retry is counted", () => {
    const strict: Rules = { ...RULES, accuracyThreshold: 97 };
    expect(replayResult(result(), strict, ids)).toMatchObject({
      passedSteps: 0,
      firstTrySteps: 0,
      unobservedRetries: 3,
    });
  });

  it("follows the retry limit: a pass on the 3rd try does not count with a limit of 2", () => {
    const low = { deepgram_accuracy: 70, azure_accuracy: 72 };
    const third = result([attempt(2, 1, low), attempt(2, 2, low), attempt(2, 3)]);
    expect(replayResult(third, RULES, ids)).toMatchObject({ passedSteps: 3, attemptsUsed: 5 });
    expect(replayResult(third, { ...RULES, maxAttemptsPerStep: 2 }, ids)).toMatchObject({
      passedSteps: 2,
      attemptsUsed: 4,
      unobservedRetries: 0,
    });
  });

  it("recomputes Deepgram's similarity: a part not read in full does not pass", () => {
    const half = stepText(2).split(" ").slice(0, 3).join(" ");
    const cut = result([attempt(2, 1, { deepgram_transcript: half, azure_completeness: 40 })]);
    const replay = replayResult(cut, RULES, ids);
    expect(replay.passedSteps).toBe(2);
    expect(replay.flagReasons).toContain("unreliable_input");
  });
});

describe("reportTest, sweep and suggestion", () => {
  // 10 results: 3 with a 28.6% WCPM gap, 1 with a 45% gap, 6 clean.
  const results = [
    ...Array.from({ length: 3 }, () =>
      result([attempt(2, 1, { deepgram_wcpm: 140, azure_wcpm: 100 })]),
    ),
    result([attempt(2, 1, { deepgram_wcpm: 160, azure_wcpm: 88 })]),
    ...Array.from({ length: 6 }, () => result()),
  ];

  it("reports flag and pass rates per test", () => {
    expect(reportTest(TEST, results, RULES)).toMatchObject({
      results: 10,
      flagRate: 0.4,
      byFlag: { wcpm_gap: 0.4, accuracy_gap: 0, verdict_split: 0, unreliable_input: 0 },
      stepPassRate: 1,
      firstTryRate: 1,
      attemptsPerStep: 1,
    });
  });

  it("sweeps the mismatch limits and suggests the nearest pair in the 10-25% target", () => {
    const cells = sweepMismatch(TEST, results, RULES);
    expect(cells).toHaveLength(36);
    const at = (gap: number, pct: number) =>
      cells.find((c) => c.mismatchAccuracyGap === gap && c.mismatchWcpmPct === pct)?.flagRate;
    expect(at(15, 25)).toBe(0.4);
    expect(at(15, 30)).toBe(0.1);
    expect(at(15, 40)).toBe(0.1);
    expect(suggestMismatch(cells, RULES)).toEqual({
      mismatchAccuracyGap: 15,
      mismatchWcpmPct: 30,
      flagRate: 0.1,
    });
    // Nothing in the sweep reaches the target: no suggestion.
    expect(suggestMismatch(sweepMismatch(TEST, [result()], RULES), RULES)).toBeNull();
  });

  it("percentiles", () => {
    expect(percentiles([5, 1, 3, 2, 4], [10, 50, 90])).toEqual([1, 3, 5]);
    expect(percentiles([])).toEqual([NaN, NaN, NaN, NaN, NaN]);
  });
});

describe("calibrationReport", () => {
  const results = [
    ...Array.from({ length: 2 }, () =>
      result([attempt(2, 1, { deepgram_wcpm: 140, azure_wcpm: 100 })]),
    ),
    ...Array.from({ length: 8 }, () => result()),
  ];

  it("compares current and candidate rules per test, with percentiles and the sweep", () => {
    const report = calibrationReport(SEED_TESTS.slice(0, 2), results.flat(), {
      1: { fluencyThreshold: 70 },
    });
    expect(report).toContain("## Test 1 (A2, The Lost Umbrella): 10 results");
    expect(report).toMatch(/\| Current \| WCPM 60, .* \| 20% \| 0% \| 20% \|/);
    expect(report).toMatch(/\| Candidate \| WCPM 70, /);
    expect(report).toMatch(/\| WCPM \| 60 \| 110 \| 110 \| 110 \| 110 \| 110 \| 0% \|/);
    expect(report).toContain("Suggested mismatch limits: 15 points and 25% (20% flagged).");
    expect(report).toContain("## Test 2");
    expect(report).toContain("No finished results yet.");
  });

  it("warns when a test has fewer than 10 results", () => {
    expect(calibrationReport([TEST], results.slice(0, 3).flat())).toContain(
      "Fewer than 10 results",
    );
  });
});
