/**
 * Pass rule and step mismatch flags (T3.6; BR-RULE-05, TR-01, TR-09). Pure.
 *
 * Pass: the best of the two scorers' WCPM, accuracy and fluency each meet the test's threshold,
 * and the text was read in full: Azure completeness at least 80, or Deepgram similarity to the
 * text at least 0.8 (decided 2026-11-09, docs/DECISIONS.md). Best-of alone let a skipped sentence
 * pass, because Deepgram's accuracy ignores missing words and Azure's fluency only judges what was
 * read. Either scorer's evidence counts, so a slow reader whom Azure cuts off at long pauses
 * (T3.8) is not failed for it, and the check still works when one scorer is down.
 *
 * Flags compare the scorers, so `accuracy_gap`, `wcpm_gap` and `verdict_split` need both; a
 * provider error never raises a flag. `unreliable_input` judges the input itself, so it uses
 * whichever scorer answered.
 */

export const FLAGS = ["accuracy_gap", "wcpm_gap", "verdict_split", "unreliable_input"] as const;
export type Flag = (typeof FLAGS)[number];

/** Below these, the input itself is unreliable (TRD §4.9). */
export const MIN_AZURE_COMPLETENESS = 80;
export const MIN_DEEPGRAM_CONFIDENCE = 0.6;

/** The text counts as read in full at or above either of these. Starting values; T6.7 calibrates. */
export const READ_IN_FULL_COMPLETENESS = 80;
export const READ_IN_FULL_SIMILARITY = 0.8;

export type Scores = { wcpm: number; accuracy: number; fluency: number };

/** A test's thresholds and mismatch limits, as stored in `tests`. */
export type TestRules = {
  fluencyThreshold: number; // WCPM
  accuracyThreshold: number;
  fluencyScoreThreshold: number;
  mismatchAccuracyGap: number; // points
  mismatchWcpmPct: number; // percent of the larger WCPM
};

export type ProviderError = "deepgram" | "azure" | "both";

export type Decision = {
  best: Scores;
  passed: boolean;
  /** Whether either scorer shows the whole text was read (part of `passed`). */
  readInFull: boolean;
  flags: Flag[];
  providerError: ProviderError | null;
};

export const meetsThresholds = (scores: Scores, rules: TestRules) =>
  scores.wcpm >= rules.fluencyThreshold &&
  scores.accuracy >= rules.accuracyThreshold &&
  scores.fluency >= rules.fluencyScoreThreshold;

export function decideAttempt(
  deepgram: (Scores & { meanConfidence: number; similarity: number }) | null,
  azure: (Scores & { completeness: number }) | null,
  rules: TestRules,
): Decision {
  const scored = [deepgram, azure].filter((s) => s !== null);
  const providerError: ProviderError | null =
    deepgram && azure ? null : deepgram ? "azure" : azure ? "deepgram" : "both";
  const best: Scores = {
    wcpm: Math.max(0, ...scored.map((s) => s.wcpm)),
    accuracy: Math.max(0, ...scored.map((s) => s.accuracy)),
    fluency: Math.max(0, ...scored.map((s) => s.fluency)),
  };

  const flags: Flag[] = [];
  if (deepgram && azure) {
    if (Math.abs(deepgram.accuracy - azure.accuracy) > rules.mismatchAccuracyGap) {
      flags.push("accuracy_gap");
    }
    const larger = Math.max(deepgram.wcpm, azure.wcpm);
    if (
      larger > 0 &&
      (Math.abs(deepgram.wcpm - azure.wcpm) / larger) * 100 > rules.mismatchWcpmPct
    ) {
      flags.push("wcpm_gap");
    }
    if (meetsThresholds(deepgram, rules) !== meetsThresholds(azure, rules)) {
      flags.push("verdict_split");
    }
  }
  if (
    (azure && azure.completeness < MIN_AZURE_COMPLETENESS) ||
    (deepgram && deepgram.meanConfidence < MIN_DEEPGRAM_CONFIDENCE)
  ) {
    flags.push("unreliable_input");
  }

  const readInFull =
    (azure !== null && azure.completeness >= READ_IN_FULL_COMPLETENESS) ||
    (deepgram !== null && deepgram.similarity >= READ_IN_FULL_SIMILARITY);

  return {
    best,
    passed: scored.length > 0 && readInFull && meetsThresholds(best, rules),
    readInFull,
    flags,
    providerError,
  };
}
