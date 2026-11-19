/**
 * Finalize a finished test (T3.7; BR-09, BR-10, BR-RULE-07, TR-02, TR-09, TR-16): average each
 * step's attempts into `test_step_result`, take the AI best-of scores, run the final mismatch
 * check and set `review_status`. Idempotent: the writes apply only while `finalized_at` is null,
 * in one batch, so a repeated or concurrent call returns the stored result unchanged.
 */
import type { KVLike } from "./alerts";
import { getTest } from "./catalog";
import { apiError } from "./errors";
import type { D1Like } from "./metrics";
import { decideAttempt, type Flag, FLAGS, type Scores, type TestRules } from "./pass-rule";
import { buildSteps, type StepType } from "./steps";
import { loadTestSession } from "./test-session";

export type DeepgramAverages = Scores & { confidence: number | null };
export type AzureAverages = Scores & { completeness: number | null; prosody: number | null };

export type StepAggregate = {
  stepNumber: number;
  /** The step's last sentence: step k covers sentences 1..k; a full read covers them all. */
  sentenceId: number;
  stepType: StepType;
  paragraphReadNumber: number | null;
  attempts: number;
  passed: boolean;
  flags: Flag[];
  deepgram: DeepgramAverages | null;
  azure: AzureAverages | null;
};

/** The `attempts` columns finalize reads. */
export type AttemptRow = {
  step_number: number;
  deepgram_wcpm: number | null;
  deepgram_accuracy: number | null;
  deepgram_fluency: number | null;
  deepgram_confidence: number | null;
  azure_wcpm: number | null;
  azure_accuracy: number | null;
  azure_fluency: number | null;
  azure_completeness: number | null;
  azure_prosody: number | null;
  flags: string | null;
  passed: number;
  deepgram_feedback: string | null;
  azure_feedback: string | null;
};

const round1 = (value: number) => Math.round(value * 10) / 10;

/** The mean of the values that are present, to one decimal; null when there are none. */
export function mean(values: (number | null | undefined)[]): number | null {
  const present = values.filter((v): v is number => typeof v === "number");
  return present.length === 0 ? null : round1(present.reduce((a, b) => a + b, 0) / present.length);
}

const parseFlags = (text: string | null): Flag[] => {
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? FLAGS.filter((f) => value.includes(f)) : [];
  } catch {
    return [];
  }
};

/** Scores of a scorer that answered at least once; null otherwise. */
function scorerScores(wcpm: number | null, accuracy: number | null, fluency: number | null) {
  return wcpm === null || accuracy === null || fluency === null
    ? null
    : { wcpm, accuracy, fluency };
}

function averageDeepgram(rows: AttemptRow[]): DeepgramAverages | null {
  const scores = scorerScores(
    mean(rows.map((r) => r.deepgram_wcpm)),
    mean(rows.map((r) => r.deepgram_accuracy)),
    mean(rows.map((r) => r.deepgram_fluency)),
  );
  // Confidence is 0-1, so it keeps more precision than one decimal.
  const confidences = rows.map((r) => r.deepgram_confidence).filter((c) => c !== null);
  const confidence =
    confidences.length === 0
      ? null
      : Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 1000) / 1000;
  return scores && { ...scores, confidence };
}

function averageAzure(rows: AttemptRow[]): AzureAverages | null {
  const scores = scorerScores(
    mean(rows.map((r) => r.azure_wcpm)),
    mean(rows.map((r) => r.azure_accuracy)),
    mean(rows.map((r) => r.azure_fluency)),
  );
  return (
    scores && {
      ...scores,
      completeness: mean(rows.map((r) => r.azure_completeness)),
      prosody: mean(rows.map((r) => r.azure_prosody)),
    }
  );
}

/** One aggregate per step that has attempts, in step order: averages across its attempts. */
export function aggregateSteps(sentenceIds: number[], rows: AttemptRow[]): StepAggregate[] {
  return buildSteps(sentenceIds).flatMap((step): StepAggregate[] => {
    const own = rows.filter((r) => r.step_number === step.number);
    if (own.length === 0) return [];
    return [
      {
        stepNumber: step.number,
        sentenceId: step.sentenceIds[step.sentenceIds.length - 1],
        stepType: step.type,
        // Only the old full-story reads had a number; the 3 parts have none.
        paragraphReadNumber: null,
        attempts: own.length,
        passed: own.some((r) => r.passed === 1),
        flags: FLAGS.filter((f) => own.some((r) => parseFlags(r.flags).includes(f))),
        deepgram: averageDeepgram(own),
        azure: averageAzure(own),
      },
    ];
  });
}

/**
 * 0-100: 100 minus the mean normalised gap across WCPM (share of the larger), accuracy and
 * fluency (points out of 100). Null unless both scorers have scores.
 */
export function agreementScore(deepgram: Scores | null, azure: Scores | null): number | null {
  if (!deepgram || !azure) return null;
  const larger = Math.max(deepgram.wcpm, azure.wcpm);
  const gaps = [
    larger > 0 ? Math.abs(deepgram.wcpm - azure.wcpm) / larger : 0,
    Math.abs(deepgram.accuracy - azure.accuracy) / 100,
    Math.abs(deepgram.fluency - azure.fluency) / 100,
  ];
  return round1(Math.max(0, 100 * (1 - gaps.reduce((a, b) => a + b, 0) / gaps.length)));
}

export type Summary = {
  ai: Scores;
  deepgram: Scores | null;
  azure: Scores | null;
  flagReasons: Flag[];
  agreementScore: number | null;
  reviewStatus: "auto" | "needs_review";
};

/** The test-level result: per-scorer means of the step averages, best-of, final flags. */
export function summarise(steps: StepAggregate[], rules: TestRules): Summary {
  const across = <T extends Scores>(pick: (s: StepAggregate) => T | null) => {
    const own = steps.map(pick).filter((s) => s !== null);
    return own.length === 0
      ? null
      : {
          wcpm: mean(own.map((s) => s.wcpm)) ?? 0,
          accuracy: mean(own.map((s) => s.accuracy)) ?? 0,
          fluency: mean(own.map((s) => s.fluency)) ?? 0,
        };
  };
  const deepgram = across((s) => s.deepgram);
  const azure = across((s) => s.azure);
  const confidence = mean(steps.map((s) => s.deepgram?.confidence));
  const completeness = mean(steps.map((s) => s.azure?.completeness));
  const final = decideAttempt(
    // Only the flags and best-of are used here; each step's pass was decided per attempt.
    deepgram && { ...deepgram, meanConfidence: confidence ?? 1, similarity: 1 },
    azure && { ...azure, completeness: completeness ?? 100 },
    rules,
  );
  const flagReasons = FLAGS.filter(
    (f) => final.flags.includes(f) || steps.some((s) => s.flags.includes(f)),
  );
  return {
    ai: final.best,
    deepgram,
    azure,
    flagReasons,
    agreementScore: agreementScore(deepgram, azure),
    reviewStatus: flagReasons.length > 0 ? "needs_review" : "auto",
  };
}

export type FinalizedResult = {
  id: number;
  testId: number;
  groupCode: string | null;
  ai: Scores;
  final: Scores;
  reviewStatus: "auto" | "needs_review" | "reviewed";
  flagReasons: Flag[];
  agreementScore: number | null;
  feedback: { deepgram: string | null; azure: string | null };
  steps: {
    sentenceId: number;
    stepType: StepType;
    paragraphReadNumber: number | null;
    attempts: number;
    metrics: Omit<StepAggregate, "sentenceId" | "stepType" | "paragraphReadNumber" | "attempts">;
  }[];
  finalizedAt: string;
};

type ResultRow = {
  id: number;
  test_id: number;
  session_id: string | null;
  group_code: string | null;
  ai_wcpm: number;
  ai_accuracy: number;
  ai_fluency: number;
  final_wcpm: number;
  final_accuracy: number;
  final_fluency: number;
  review_status: FinalizedResult["reviewStatus"] | null;
  flag_reasons: string | null;
  agreement_score: number | null;
  ai_feedback_deepgram: string | null;
  ai_feedback_azure: string | null;
  finalized_at: number | null;
};

async function readResult(db: D1Like, row: ResultRow): Promise<FinalizedResult> {
  const { results } = await db
    .prepare(
      `SELECT sentence_id, step_type, paragraph_read_number, attempts, metrics_json
       FROM test_step_result WHERE test_results_id = ?1 ORDER BY id`,
    )
    .bind(row.id)
    .all<{
      sentence_id: number;
      step_type: StepType;
      paragraph_read_number: number | null;
      attempts: number;
      metrics_json: string;
    }>();
  return {
    id: row.id,
    testId: row.test_id,
    groupCode: row.group_code,
    ai: { wcpm: row.ai_wcpm, accuracy: row.ai_accuracy, fluency: row.ai_fluency },
    final: { wcpm: row.final_wcpm, accuracy: row.final_accuracy, fluency: row.final_fluency },
    reviewStatus: row.review_status ?? "auto",
    flagReasons: parseFlags(row.flag_reasons),
    agreementScore: row.agreement_score,
    feedback: { deepgram: row.ai_feedback_deepgram, azure: row.ai_feedback_azure },
    steps: results.map((step) => ({
      sentenceId: step.sentence_id,
      stepType: step.step_type,
      paragraphReadNumber: step.paragraph_read_number,
      attempts: step.attempts,
      metrics: JSON.parse(step.metrics_json) as FinalizedResult["steps"][number]["metrics"],
    })),
    finalizedAt: new Date(row.finalized_at ?? 0).toISOString(),
  };
}

const selectResult = (db: D1Like, id: number, participantId: string) =>
  db
    .prepare(
      `SELECT id, test_id, session_id, group_code, ai_wcpm, ai_accuracy, ai_fluency, final_wcpm,
              final_accuracy, final_fluency, review_status, flag_reasons, agreement_score,
              ai_feedback_deepgram, ai_feedback_azure, finalized_at
       FROM test_results WHERE id = ?1 AND participant_id = ?2`,
    )
    .bind(id, participantId)
    .first<ResultRow>();

export type FinalizeInput = {
  db: D1Like;
  kv: KVLike;
  participantId: string;
  resultId: number;
  /** From the `group_code` cookie (T1.3); null without one. */
  groupCode: string | null;
  now: Date;
};

export async function finalizeResult(input: FinalizeInput): Promise<FinalizedResult | Response> {
  const { db, participantId, resultId } = input;
  const row = await selectResult(db, resultId, participantId);
  if (!row) return apiError("NOT_FOUND", "This result does not exist.");
  if (row.finalized_at !== null) return readResult(db, row);

  const session = await loadTestSession(input.kv, participantId, row.test_id);
  if (!session || session.resultId !== resultId || !row.session_id) {
    return apiError("NOT_FOUND", "This test is not in progress. Please start it again.");
  }
  if (!session.done) {
    return apiError("VALIDATION_FAILED", "This test is not finished yet.");
  }
  const test = await getTest(db, row.test_id);
  const rules = await db
    .prepare(
      `SELECT fluency_threshold AS fluencyThreshold, accuracy_threshold AS accuracyThreshold,
              fluency_score_threshold AS fluencyScoreThreshold,
              mismatch_accuracy_gap AS mismatchAccuracyGap, mismatch_wcpm_pct AS mismatchWcpmPct
       FROM tests WHERE id = ?1`,
    )
    .bind(row.test_id)
    .first<TestRules>();
  if (!test || !rules) return apiError("NOT_FOUND", "This test does not exist.");

  const { results: attempts } = await db
    .prepare(
      `SELECT step_number, deepgram_wcpm, deepgram_accuracy, deepgram_fluency, deepgram_confidence,
              azure_wcpm, azure_accuracy, azure_fluency, azure_completeness, azure_prosody, flags,
              passed, deepgram_feedback, azure_feedback
       FROM attempts WHERE session_id = ?1 AND participant_id = ?2
       ORDER BY step_number, attempt_number`,
    )
    .bind(row.session_id, participantId)
    .all<AttemptRow>();

  const steps = aggregateSteps(
    test.sentences.map((s) => s.id),
    attempts,
  );
  const summary = summarise(steps, rules);
  const lastFeedback = (pick: (r: AttemptRow) => string | null) =>
    [...attempts]
      .reverse()
      .map(pick)
      .find((f) => f !== null) ?? null;

  // Every write checks `finalized_at IS NULL`, and the batch is one transaction: of two
  // concurrent calls, the second finds the row finalized and changes nothing.
  const notFinalized = "EXISTS (SELECT 1 FROM test_results WHERE id = ?1 AND finalized_at IS NULL)";
  await db.batch([
    ...steps.map((step) =>
      db
        .prepare(
          `INSERT INTO test_step_result (test_results_id, sentence_id, paragraph_read_number,
             step_type, attempts, metrics_json)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ${notFinalized}`,
        )
        .bind(
          resultId,
          step.sentenceId,
          step.paragraphReadNumber,
          step.stepType,
          step.attempts,
          JSON.stringify({
            stepNumber: step.stepNumber,
            passed: step.passed,
            flags: step.flags,
            deepgram: step.deepgram,
            azure: step.azure,
          }),
        ),
    ),
    db
      .prepare(
        `UPDATE test_results SET group_code = ?2, ai_wcpm = ?3, ai_accuracy = ?4, ai_fluency = ?5,
           final_wcpm = ?3, final_accuracy = ?4, final_fluency = ?5, review_status = ?6,
           flag_reasons = ?7, agreement_score = ?8, ai_feedback_deepgram = ?9,
           ai_feedback_azure = ?10, finalized_at = ?11
         WHERE id = ?1 AND finalized_at IS NULL`,
      )
      .bind(
        resultId,
        input.groupCode,
        summary.ai.wcpm,
        summary.ai.accuracy,
        summary.ai.fluency,
        summary.reviewStatus,
        JSON.stringify(summary.flagReasons),
        summary.agreementScore,
        lastFeedback((r) => r.deepgram_feedback),
        lastFeedback((r) => r.azure_feedback),
        input.now.getTime(),
      ),
  ]);

  const stored = await selectResult(db, resultId, participantId);
  if (!stored) throw new Error("finalized result disappeared");
  return readResult(db, stored);
}
