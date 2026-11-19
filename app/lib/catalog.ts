/**
 * The test picker's list (T2.1, TR-06): the 4 tests from easiest to hardest, with their sentence
 * count and an estimated time. Runtime-neutral: the integration test runs it against Miniflare D1.
 */
import type { D1Like } from "./metrics";
import type { TestRules } from "./pass-rule";
import { buildSteps } from "./steps";

export type TestCard = {
  id: number;
  cefr: string;
  title: string;
  sentences: number;
  minutes: number;
};

// Each sentence is read once, in 3 parts (`buildSteps`): about 12 seconds a sentence at a slow
// pace, 30 seconds a part to record, send and read the feedback, and a minute for the microphone check.
const SECONDS_PER_SENTENCE = 12;
const SECONDS_PER_PART = 30;
const MIC_CHECK_SECONDS = 60;

/** Whole minutes, before retries: about 4 for every test (5-7 sentences). */
export function estimatedMinutes(sentences: number): number {
  const parts = buildSteps(Array.from({ length: sentences }, (_, i) => i)).length;
  return Math.round(
    (sentences * SECONDS_PER_SENTENCE + parts * SECONDS_PER_PART + MIC_CHECK_SECONDS) / 60,
  );
}

export type TestDetail = Pick<TestCard, "id" | "cefr" | "title"> & {
  maxAttemptsPerStep: number;
  /** Thresholds and mismatch limits (T3.6). */
  rules: TestRules;
  sentences: { id: number; content: string }[];
};

/** One test with its retry limit and its sentences in reading order, or null for an unknown id. */
export async function getTest(db: D1Like, id: number): Promise<TestDetail | null> {
  const row = await db
    .prepare(
      `SELECT id, cefr, title, max_attempts_per_step AS maxAttemptsPerStep,
              fluency_threshold AS fluencyThreshold, accuracy_threshold AS accuracyThreshold,
              fluency_score_threshold AS fluencyScoreThreshold,
              mismatch_accuracy_gap AS mismatchAccuracyGap, mismatch_wcpm_pct AS mismatchWcpmPct
       FROM tests WHERE id = ?1`,
    )
    .bind(id)
    .first<Pick<TestDetail, "id" | "cefr" | "title" | "maxAttemptsPerStep"> & TestRules>();
  if (!row) return null;
  const { id: testId, cefr, title, maxAttemptsPerStep, ...rules } = row;
  const { results } = await db
    .prepare("SELECT id, content FROM sentences WHERE test_id = ?1 ORDER BY sequence_number")
    .bind(id)
    .all<{ id: number; content: string }>();
  return { id: testId, cefr, title, maxAttemptsPerStep, rules, sentences: results };
}

/** The `testId` query value as a test id, or null when it is not a positive whole number. */
export function parseTestId(value: string | null): number | null {
  return value !== null && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : null;
}

export async function listTests(db: D1Like): Promise<TestCard[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.cefr, t.title, count(s.id) AS sentences
       FROM tests t LEFT JOIN sentences s ON s.test_id = t.id
       GROUP BY t.id ORDER BY t.level, t.id`,
    )
    .bind()
    .all<{ id: number; cefr: string; title: string; sentences: number }>();
  return results.map((row) => ({ ...row, minutes: estimatedMinutes(row.sentences) }));
}
