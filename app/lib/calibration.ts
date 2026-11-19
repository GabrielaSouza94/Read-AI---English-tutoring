/**
 * Calibration (T6.7; BRD R6, TR-06, TR-09): replays the scores stored for real attempts through
 * the same pass rule and finalize code the app uses, under the current thresholds and under
 * candidates, to compare flag and pass rates per test. Nobody has to read again for each try.
 *
 * Limit: when a candidate fails an attempt that passed when it was taken, the retry that would
 * have followed was never recorded. Such steps end failed here and are counted as
 * `unobservedRetries`, so a stricter candidate's pass rate is a lower bound.
 *
 * Pure; `scripts/calibrate.ts` loads the rows from D1. Rows carry ids and numbers, never names.
 */
import { sentenceId, type SeedTest } from "../db/seed-data";
import { referenceWords, wordSimilarity } from "./align";
import { aggregateSteps, type AttemptRow, summarise } from "./finalize";
import { decideAttempt, type Decision, type Flag, FLAGS, type TestRules } from "./pass-rule";
import { buildSteps } from "./steps";

export type Rules = TestRules & { maxAttemptsPerStep: number };

/** The current values from the seed (BRD Appendix B). */
export function seedRules(test: SeedTest): Rules {
  return {
    fluencyThreshold: test.fluencyThreshold,
    accuracyThreshold: test.accuracyThreshold,
    fluencyScoreThreshold: test.fluencyScoreThreshold,
    mismatchAccuracyGap: test.mismatchAccuracyGap,
    mismatchWcpmPct: test.mismatchWcpmPct,
    maxAttemptsPerStep: test.maxAttemptsPerStep,
  };
}

export const sentenceIdsOf = (test: SeedTest) =>
  test.sentences.map((_, i) => sentenceId(test.id, i + 1));

/** One stored attempt of a finished, non-demo result. */
export type CalAttempt = {
  result_id: number;
  test_id: number;
  step_number: number;
  attempt_number: number;
  deepgram_wcpm: number | null;
  deepgram_accuracy: number | null;
  deepgram_fluency: number | null;
  deepgram_confidence: number | null;
  deepgram_transcript: string | null;
  azure_wcpm: number | null;
  azure_accuracy: number | null;
  azure_fluency: number | null;
  azure_completeness: number | null;
  azure_prosody: number | null;
  /** The text of the attempt's sentences. */
  reference: string | null;
  /** What the app decided when the attempt was taken (1 or 0, and a JSON list). */
  passed?: number;
  flags?: string | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The attempts of finished, non-demo results, optionally only those finished on or after `since`
 * (YYYY-MM-DD, UTC). Each row has its result id and the text of its sentences.
 */
export function calibrationQuery(since?: string): string {
  if (since !== undefined && !DATE.test(since)) throw new Error("since must be YYYY-MM-DD");
  const from = since ? Date.parse(`${since}T00:00:00Z`) : 0;
  return `SELECT tr.id AS result_id, a.test_id, a.step_number, a.attempt_number,
  a.deepgram_wcpm, a.deepgram_accuracy, a.deepgram_fluency, a.deepgram_confidence, a.deepgram_transcript,
  a.azure_wcpm, a.azure_accuracy, a.azure_fluency, a.azure_completeness, a.azure_prosody,
  a.passed, a.flags,
  (SELECT group_concat(content, ' ') FROM (SELECT s.content FROM attempt_step st
    JOIN sentences s ON s.id = st.sentence_id WHERE st.attempt_id = a.id ORDER BY s.sequence_number)) AS reference
FROM attempts a
JOIN test_results tr ON tr.session_id = a.session_id
JOIN participants p ON p.id = tr.participant_id
WHERE tr.finalized_at IS NOT NULL AND tr.finalized_at >= ${from} AND p.seeded = 0
ORDER BY tr.id, a.step_number, a.attempt_number`;
}

/** The pass rule on a stored attempt. Deepgram's similarity is recomputed from its transcript. */
export function decideStored(a: CalAttempt, rules: TestRules): Decision {
  const deepgram =
    a.deepgram_wcpm === null || a.deepgram_accuracy === null || a.deepgram_fluency === null
      ? null
      : {
          wcpm: a.deepgram_wcpm,
          accuracy: a.deepgram_accuracy,
          fluency: a.deepgram_fluency,
          meanConfidence: a.deepgram_confidence ?? 0,
          similarity: wordSimilarity(
            referenceWords(a.reference ?? ""),
            referenceWords(a.deepgram_transcript ?? ""),
          ),
        };
  const azure =
    a.azure_wcpm === null || a.azure_accuracy === null || a.azure_fluency === null
      ? null
      : {
          wcpm: a.azure_wcpm,
          accuracy: a.azure_accuracy,
          fluency: a.azure_fluency,
          completeness: a.azure_completeness ?? 0,
        };
  return decideAttempt(deepgram, azure, rules);
}

export type Replay = {
  resultId: number;
  testId: number;
  flagReasons: Flag[];
  steps: number;
  passedSteps: number;
  firstTrySteps: number;
  attemptsUsed: number;
  unobservedRetries: number;
};

/** One result under `rules`: each step's attempts until the first pass or the retry limit. */
export function replayResult(attempts: CalAttempt[], rules: Rules, sentenceIds: number[]): Replay {
  const rows: AttemptRow[] = [];
  let steps = 0;
  let passedSteps = 0;
  let firstTrySteps = 0;
  let unobservedRetries = 0;
  for (const step of buildSteps(sentenceIds)) {
    const own = attempts
      .filter((a) => a.step_number === step.number)
      .sort((x, y) => x.attempt_number - y.attempt_number);
    if (own.length === 0) continue;
    steps++;
    let passedAt = 0;
    let used = 0;
    for (const attempt of own.slice(0, rules.maxAttemptsPerStep)) {
      const decision = decideStored(attempt, rules);
      used++;
      rows.push({
        step_number: step.number,
        deepgram_wcpm: attempt.deepgram_wcpm,
        deepgram_accuracy: attempt.deepgram_accuracy,
        deepgram_fluency: attempt.deepgram_fluency,
        deepgram_confidence: attempt.deepgram_confidence,
        azure_wcpm: attempt.azure_wcpm,
        azure_accuracy: attempt.azure_accuracy,
        azure_fluency: attempt.azure_fluency,
        azure_completeness: attempt.azure_completeness,
        azure_prosody: attempt.azure_prosody,
        flags: JSON.stringify(decision.flags),
        passed: decision.passed ? 1 : 0,
        deepgram_feedback: null,
        azure_feedback: null,
      });
      if (decision.passed) {
        passedAt = used;
        break;
      }
    }
    if (passedAt > 0) passedSteps++;
    if (passedAt === 1) firstTrySteps++;
    // Failed with tries left, but the reader stopped (they had passed under the old rules).
    if (passedAt === 0 && used < rules.maxAttemptsPerStep && used === own.length) {
      unobservedRetries++;
    }
  }
  const summary = summarise(aggregateSteps(sentenceIds, rows), rules);
  return {
    resultId: attempts[0]?.result_id ?? 0,
    testId: attempts[0]?.test_id ?? 0,
    flagReasons: summary.flagReasons,
    steps,
    passedSteps,
    firstTrySteps,
    attemptsUsed: rows.length,
    unobservedRetries,
  };
}

export type TestReport = {
  testId: number;
  results: number;
  flagRate: number;
  byFlag: Record<Flag, number>;
  stepPassRate: number;
  firstTryRate: number;
  attemptsPerStep: number;
  unobservedRetries: number;
};

const share = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

export function groupByResult(attempts: CalAttempt[]): Map<number, CalAttempt[]> {
  const byResult = new Map<number, CalAttempt[]>();
  for (const a of attempts) byResult.set(a.result_id, [...(byResult.get(a.result_id) ?? []), a]);
  return byResult;
}

/** Flag and pass rates for one test's results under `rules`. */
export function reportTest(test: SeedTest, results: CalAttempt[][], rules: Rules): TestReport {
  const replays = results.map((r) => replayResult(r, rules, sentenceIdsOf(test)));
  const steps = replays.reduce((n, r) => n + r.steps, 0);
  const byFlag = Object.fromEntries(
    FLAGS.map((f) => [
      f,
      share(replays.filter((r) => r.flagReasons.includes(f)).length, replays.length),
    ]),
  ) as Record<Flag, number>;
  return {
    testId: test.id,
    results: replays.length,
    flagRate: share(replays.filter((r) => r.flagReasons.length > 0).length, replays.length),
    byFlag,
    stepPassRate: share(
      replays.reduce((n, r) => n + r.passedSteps, 0),
      steps,
    ),
    firstTryRate: share(
      replays.reduce((n, r) => n + r.firstTrySteps, 0),
      steps,
    ),
    attemptsPerStep: share(
      replays.reduce((n, r) => n + r.attemptsUsed, 0),
      steps,
    ),
    unobservedRetries: replays.reduce((n, r) => n + r.unobservedRetries, 0),
  };
}

export const TARGET_FLAG_RATE = { min: 0.1, max: 0.25 };
export const SWEEP = {
  mismatchAccuracyGap: [10, 12.5, 15, 17.5, 20, 25],
  mismatchWcpmPct: [15, 20, 25, 30, 35, 40],
};

export type SweepCell = { mismatchAccuracyGap: number; mismatchWcpmPct: number; flagRate: number };

/** Flag rate for each pair of mismatch limits, other rules as given. */
export function sweepMismatch(test: SeedTest, results: CalAttempt[][], rules: Rules): SweepCell[] {
  return SWEEP.mismatchAccuracyGap.flatMap((mismatchAccuracyGap) =>
    SWEEP.mismatchWcpmPct.map((mismatchWcpmPct) => ({
      mismatchAccuracyGap,
      mismatchWcpmPct,
      flagRate: reportTest(test, results, { ...rules, mismatchAccuracyGap, mismatchWcpmPct })
        .flagRate,
    })),
  );
}

/**
 * The mismatch limits closest to the current ones whose flag rate is in the 10-25% target; the
 * current ones when they already are; null when no pair in the sweep reaches the target.
 */
export function suggestMismatch(cells: SweepCell[], rules: Rules): SweepCell | null {
  const inRange = cells.filter(
    (c) => c.flagRate >= TARGET_FLAG_RATE.min && c.flagRate <= TARGET_FLAG_RATE.max,
  );
  const distance = (c: SweepCell) =>
    Math.abs(c.mismatchAccuracyGap - rules.mismatchAccuracyGap) / rules.mismatchAccuracyGap +
    Math.abs(c.mismatchWcpmPct - rules.mismatchWcpmPct) / rules.mismatchWcpmPct;
  return inRange.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

/** Percentiles of a metric on first attempts: where readers at this level actually land. */
export function percentiles(values: number[], ps = [10, 25, 50, 75, 90]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return ps.map(() => NaN);
  return ps.map((p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
}

/** Best-of WCPM, accuracy and fluency of each step's first attempt. */
export function firstAttemptScores(results: CalAttempt[][]) {
  const firsts = results.flatMap((r) => r.filter((a) => a.attempt_number === 1));
  const best = (dg: number | null, az: number | null) => Math.max(dg ?? 0, az ?? 0);
  return {
    wcpm: firsts.map((a) => best(a.deepgram_wcpm, a.azure_wcpm)),
    accuracy: firsts.map((a) => best(a.deepgram_accuracy, a.azure_accuracy)),
    fluency: firsts.map((a) => best(a.deepgram_fluency, a.azure_fluency)),
  };
}

export const MIN_RESULTS_PER_TEST = 10;

export type Candidates = Partial<Record<number, Partial<Rules>>>;

const pct = (x: number) => `${Math.round(x * 100)}%`;

function rulesText(r: Rules): string {
  return `WCPM ${r.fluencyThreshold}, accuracy ${r.accuracyThreshold}, fluency ${r.fluencyScoreThreshold}, ${r.maxAttemptsPerStep} tries, gaps ${r.mismatchAccuracyGap} pts / ${r.mismatchWcpmPct}%`;
}

function reportRow(label: string, rules: Rules, r: TestReport): string {
  return (
    `| ${label} | ${rulesText(rules)} | ${pct(r.flagRate)} | ${pct(r.byFlag.accuracy_gap)} | ` +
    `${pct(r.byFlag.wcpm_gap)} | ${pct(r.byFlag.verdict_split)} | ${pct(r.byFlag.unreliable_input)} | ` +
    `${pct(r.stepPassRate)} | ${pct(r.firstTryRate)} | ${r.attemptsPerStep.toFixed(2)} | ${r.unobservedRetries} |`
  );
}

/**
 * The calibration report in Markdown, per test with data: current rules against the candidate
 * (when one is given), where first attempts land, and the mismatch sweep with a suggestion.
 */
export function calibrationReport(
  tests: SeedTest[],
  rows: CalAttempt[],
  candidates: Candidates = {},
): string {
  const byResult = groupByResult(rows);
  const out: string[] = [];
  for (const test of tests) {
    const results = [...byResult.values()].filter((r) => r[0]?.test_id === test.id);
    const n = results.length;
    out.push(
      `## Test ${test.id} (${test.cefr}, ${test.title}): ${n} result${n === 1 ? "" : "s"}`,
      "",
    );
    if (results.length === 0) {
      out.push("No finished results yet.", "");
      continue;
    }
    if (results.length < MIN_RESULTS_PER_TEST) {
      out.push(
        `Fewer than ${MIN_RESULTS_PER_TEST} results: read the rates as a rough guide only.`,
        "",
      );
    }
    const current = seedRules(test);
    const candidate = candidates[test.id] ? { ...current, ...candidates[test.id] } : null;
    out.push(
      "| Rules | Values | Flagged | accuracy_gap | wcpm_gap | verdict_split | unreliable_input | Parts passed | First try | Tries per part | Retries not recorded |",
      "| ----- | ------ | ------- | ------------ | -------- | ------------- | ---------------- | ------------ | --------- | -------------- | -------------------- |",
      reportRow("Current", current, reportTest(test, results, current)),
    );
    if (candidate)
      out.push(reportRow("Candidate", candidate, reportTest(test, results, candidate)));
    out.push("");

    const firsts = firstAttemptScores(results);
    out.push(
      "First attempts, best of the two scorers:",
      "",
      "| Metric | Threshold | P10 | P25 | P50 | P75 | P90 | Below threshold |",
      "| ------ | --------- | --- | --- | --- | --- | --- | --------------- |",
      ...(
        [
          ["WCPM", firsts.wcpm, current.fluencyThreshold],
          ["Accuracy", firsts.accuracy, current.accuracyThreshold],
          ["Fluency", firsts.fluency, current.fluencyScoreThreshold],
        ] as const
      ).map(
        ([name, values, threshold]) =>
          `| ${name} | ${threshold} | ${percentiles([...values])
            .map(Math.round)
            .join(" | ")} | ` +
          `${pct(share(values.filter((v) => v < threshold).length, values.length))} |`,
      ),
      "",
    );

    const base = candidate ?? current;
    const cells = sweepMismatch(test, results, base);
    out.push(
      `Share of results flagged by mismatch limits (other rules: ${candidate ? "candidate" : "current"}; target ${pct(TARGET_FLAG_RATE.min)}-${pct(TARGET_FLAG_RATE.max)}):`,
      "",
      `| Accuracy gap (rows), WCPM gap (columns) | ${SWEEP.mismatchWcpmPct.map((p) => `${p}%`).join(" | ")} |`,
      `| --- | ${SWEEP.mismatchWcpmPct.map(() => "---").join(" | ")} |`,
      ...SWEEP.mismatchAccuracyGap.map(
        (gap) =>
          `| ${gap} pts | ${cells
            .filter((c) => c.mismatchAccuracyGap === gap)
            .map((c) => pct(c.flagRate))
            .join(" | ")} |`,
      ),
      "",
    );
    const suggestion = suggestMismatch(cells, base);
    out.push(
      suggestion
        ? `Suggested mismatch limits: ${suggestion.mismatchAccuracyGap} points and ${suggestion.mismatchWcpmPct}% (${pct(suggestion.flagRate)} flagged).`
        : "No pair of mismatch limits in the sweep gives 10-25% flagged; look at the flag reasons first.",
      "",
    );
  }
  return out.join("\n");
}
