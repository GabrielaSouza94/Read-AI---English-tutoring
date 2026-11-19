/**
 * The browser and microphone matrix (T6.3): after each manual run on staging, the owner looks up
 * the run by participant code and gets one row per attempt with "WAV validity and score sanity".
 * Pure, so the checks are unit-tested; `scripts/matrix-report.ts` runs the query with Wrangler.
 * Rows carry the code, never the name, and no transcript text.
 */
import { referenceWords } from "./align";

/** A careful read aloud of these stories sits well inside this range (BRD Appendix B thresholds). */
export const PLAUSIBLE_WCPM = { min: 40, max: 250 };
export const MIN_CONFIDENCE = 0.75;
/** The transcript has fewer than this share of the text's words: audio cut off or mostly silent. */
export const MIN_TRANSCRIPT_SHARE = 0.5;
/** Scoring time target (T3.1: a 30-second read scores in under 12 s). */
export const MAX_SCORING_MS = 12_000;

const CODE = /^[A-Z0-9]{4}$/;

export type MatrixRow = {
  code: string;
  test_id: number;
  step_number: number;
  attempt_number: number;
  /** How long scoring took (not the recording's length, which is not stored). */
  duration_ms: number | null;
  deepgram_wcpm: number | null;
  azure_wcpm: number | null;
  deepgram_accuracy: number | null;
  azure_accuracy: number | null;
  deepgram_confidence: number | null;
  flags: string | null;
  provider_error: string | null;
  deepgram_transcript: string | null;
  reference: string | null;
};

/** The attempts of these participant codes, oldest first. Codes are checked, then bound. */
export function matrixQuery(codes: string[]): { sql: string; params: string[] } {
  const bad = codes.filter((c) => !CODE.test(c));
  if (codes.length === 0 || bad.length > 0) {
    throw new Error(`Participant codes are 4 capital letters or digits; got: ${bad.join(", ")}`);
  }
  const sql = `SELECT p.code, a.test_id, a.step_number, a.attempt_number, a.duration_ms,
  a.deepgram_wcpm, a.azure_wcpm, a.deepgram_accuracy, a.azure_accuracy, a.deepgram_confidence,
  a.flags, a.provider_error, a.deepgram_transcript,
  (SELECT group_concat(content, ' ') FROM (SELECT s.content FROM attempt_step st
    JOIN sentences s ON s.id = st.sentence_id WHERE st.attempt_id = a.id ORDER BY s.sequence_number)) AS reference
FROM attempts a JOIN participants p ON p.id = a.participant_id
WHERE p.code IN (${codes.map((_, i) => `?${i + 1}`).join(", ")})
ORDER BY p.code, a.created_at, a.test_id, a.step_number, a.attempt_number`;
  return { sql, params: codes };
}

/** What looks wrong with one attempt; empty when the audio and scores are sane. */
export function attemptProblems(row: MatrixRow): string[] {
  const problems: string[] = [];
  if (row.provider_error) problems.push(`provider error: ${row.provider_error.slice(0, 80)}`);
  if (row.duration_ms !== null && row.duration_ms > MAX_SCORING_MS) {
    problems.push(`scoring took ${(row.duration_ms / 1000).toFixed(1)} s (target 12 s)`);
  }
  for (const [name, wcpm] of [
    ["Deepgram", row.deepgram_wcpm],
    ["Azure", row.azure_wcpm],
  ] as const) {
    if (wcpm === null) continue;
    if (wcpm < PLAUSIBLE_WCPM.min || wcpm > PLAUSIBLE_WCPM.max) {
      problems.push(
        `${name} WCPM ${Math.round(wcpm)} is outside ${PLAUSIBLE_WCPM.min}-${PLAUSIBLE_WCPM.max}` +
          (wcpm > PLAUSIBLE_WCPM.max ? " (audio sped up?)" : ""),
      );
    }
  }
  if (row.deepgram_confidence !== null && row.deepgram_confidence < MIN_CONFIDENCE) {
    problems.push(`low transcription confidence ${row.deepgram_confidence.toFixed(2)}`);
  }
  if (row.reference) {
    const expected = referenceWords(row.reference).length;
    const heard = row.deepgram_transcript ? referenceWords(row.deepgram_transcript).length : 0;
    if (heard < expected * MIN_TRANSCRIPT_SHARE) {
      problems.push(`heard ${heard} of ${expected} words (cut off or too quiet?)`);
    }
  }
  const flags = row.flags ? (JSON.parse(row.flags) as string[]) : [];
  if (flags.length > 0) problems.push(`flags: ${flags.join(", ")}`);
  return problems;
}

const cell = (n: number | null, digits = 0) => (n === null ? "--" : n.toFixed(digits));

/** A Markdown table to paste into the results in docs/reviews/T6.3-browser-matrix.md. */
export function matrixTable(rows: MatrixRow[]): string {
  const lines = [
    "| Code | Test | Part | Try | Scoring s | WCPM DG / AZ | Accuracy DG / AZ | Confidence | Check |",
    "| ---- | ---- | ---- | --- | --------- | ------------ | ---------------- | ---------- | ----- |",
  ];
  for (const row of rows) {
    const problems = attemptProblems(row);
    lines.push(
      `| ${row.code} | ${row.test_id} | ${row.step_number} | ${row.attempt_number} | ` +
        `${row.duration_ms === null ? "--" : (row.duration_ms / 1000).toFixed(1)} | ` +
        `${cell(row.deepgram_wcpm)} / ${cell(row.azure_wcpm)} | ` +
        `${cell(row.deepgram_accuracy)} / ${cell(row.azure_accuracy)} | ` +
        `${cell(row.deepgram_confidence, 2)} | ${problems.length ? problems.join("; ") : "OK"} |`,
    );
  }
  return lines.join("\n");
}
