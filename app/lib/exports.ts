/**
 * The portal's two CSV reports (T4.3; BR-13, TR-12), with the columns of the walkthrough's "CSV
 * Export Structure". Display names and codes only: no names, browser ids or IP data. Hidden
 * participants are left out. Both take the portal's test and group filters.
 *
 * Runtime-neutral: the export routes pass the Worker binding.
 */
import type { D1Like } from "./metrics";
import { normaliseGroupCode } from "./participant";
import { buildSteps } from "./steps";

export const ATTEMPT_HEADERS = [
  "Attempt ID",
  "Participant",
  "Test ID",
  "Group Code",
  "Sentence ID",
  "Step Number",
  "Attempt Number",
  "Deepgram Transcript",
  "Deepgram WCPM",
  "Deepgram Accuracy",
  "Deepgram Fluency",
  "Deepgram Confidence",
  "Azure WCPM",
  "Azure Accuracy",
  "Azure Fluency",
  "Azure Completeness",
  "Deepgram Feedback",
  "Azure Feedback",
  "Highlighted Words",
  "Flags",
  "Provider Error",
  "Passed",
  "Duration (ms)",
  "Created At",
] as const;

export const RESULT_HEADERS = [
  "Participant",
  "Test ID",
  "Group Code",
  "AI WCPM",
  "AI Accuracy",
  "AI Fluency",
  "Final WCPM",
  "Final Accuracy",
  "Final Fluency",
  "Review Status",
  "Flag Reasons",
  "Agreement Score",
  "Last Reviewer",
  "Trusted",
  "Review Note",
  "AI Feedback (Deepgram)",
  "AI Feedback (Azure)",
  "Original Text",
  "Finalized At",
] as const;

export type ExportFilters = { testId?: number; groupCode?: string };

/** `?test=` and `?group=` from an export URL, as on the portal. */
export function parseExportFilters(params: URLSearchParams): ExportFilters {
  const testId = Number(params.get("test"));
  return {
    testId: Number.isInteger(testId) && testId > 0 ? testId : undefined,
    groupCode: params.get("group")?.slice(0, 40) || undefined,
  };
}

type Cell = string | number | boolean | null;

const REVIEW_LABELS: Record<string, string> = {
  auto: "Auto",
  needs_review: "Needs review",
  reviewed: "Reviewed",
};

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const list = (text: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
};

/** The WHERE clause shared by both reports, and its bound values (from ?1). */
function filterClause(filters: ExportFilters): { sql: string; binds: unknown[] } {
  const where = ["p.hidden = 0"];
  const binds: unknown[] = [];
  if (filters.testId !== undefined) {
    binds.push(filters.testId);
    where.push(`r.test_id = ?${binds.length}`);
  }
  if (filters.groupCode) {
    const group = normaliseGroupCode(filters.groupCode);
    if (group.ok && group.groupCode) {
      binds.push(group.groupCode);
      where.push(`r.group_code = ?${binds.length}`);
    } else {
      where.push("0");
    }
  }
  return { sql: where.join(" AND "), binds };
}

export async function attemptRows(db: D1Like, filters: ExportFilters = {}): Promise<Cell[][]> {
  const { sql, binds } = filterClause(filters);
  const [attempts, words, layouts] = await Promise.all([
    db
      .prepare(
        `SELECT a.id, p.display_name, p.code, a.test_id, r.group_code, a.step_number,
                a.attempt_number, a.deepgram_transcript, a.deepgram_wcpm, a.deepgram_accuracy,
                a.deepgram_fluency, a.deepgram_confidence, a.azure_wcpm, a.azure_accuracy, a.azure_fluency,
                a.azure_completeness, a.deepgram_feedback, a.azure_feedback, a.highlighted_words,
                a.flags, a.provider_error, a.passed, a.duration_ms, a.created_at
         FROM attempts a
         JOIN participants p ON p.id = a.participant_id
         JOIN test_results r ON r.session_id = a.session_id AND r.participant_id = a.participant_id
         WHERE ${sql}
         ORDER BY a.created_at, a.id`,
      )
      .bind(...binds)
      .all<{
        id: string;
        display_name: string;
        code: string;
        test_id: number;
        group_code: string | null;
        step_number: number;
        attempt_number: number;
        deepgram_transcript: string | null;
        deepgram_wcpm: number | null;
        deepgram_accuracy: number | null;
        deepgram_fluency: number | null;
        deepgram_confidence: number | null;
        azure_wcpm: number | null;
        azure_accuracy: number | null;
        azure_fluency: number | null;
        azure_completeness: number | null;
        deepgram_feedback: string | null;
        azure_feedback: string | null;
        highlighted_words: string | null;
        flags: string | null;
        provider_error: string | null;
        passed: number;
        duration_ms: number | null;
        created_at: number;
      }>(),
    db
      .prepare(
        `SELECT w.attempt_id, w.sentence_id FROM attempt_step w
         JOIN attempts a ON a.id = w.attempt_id
         JOIN participants p ON p.id = a.participant_id
         JOIN test_results r ON r.session_id = a.session_id AND r.participant_id = a.participant_id
         WHERE ${sql} ORDER BY w.attempt_id, w.sentence_id`,
      )
      .bind(...binds)
      .all<{ attempt_id: string; sentence_id: number }>(),
    db
      .prepare("SELECT test_id, id FROM sentences ORDER BY test_id, sequence_number")
      .bind()
      .all<{ test_id: number; id: number }>(),
  ]);

  const read = new Map<string, number[]>();
  for (const row of words.results) {
    read.set(row.attempt_id, [...(read.get(row.attempt_id) ?? []), row.sentence_id]);
  }
  // Without word rows (the stub scorer), the part's sentences from the 3-part split.
  const byTest = new Map<number, number[]>();
  for (const row of layouts.results)
    byTest.set(row.test_id, [...(byTest.get(row.test_id) ?? []), row.id]);
  const steps = new Map([...byTest].map(([testId, ids]) => [testId, buildSteps(ids)]));

  return attempts.results.map((a) => {
    const sentenceIds =
      read.get(a.id) ?? steps.get(a.test_id)?.[a.step_number - 1]?.sentenceIds ?? [];
    return [
      a.id,
      `${a.display_name} · ${a.code}`,
      a.test_id,
      a.group_code,
      sentenceIds.join(" "),
      a.step_number,
      a.attempt_number,
      a.deepgram_transcript,
      a.deepgram_wcpm,
      a.deepgram_accuracy,
      a.deepgram_fluency,
      a.deepgram_confidence,
      a.azure_wcpm,
      a.azure_accuracy,
      a.azure_fluency,
      a.azure_completeness,
      a.deepgram_feedback,
      a.azure_feedback,
      JSON.stringify(list(a.highlighted_words)),
      list(a.flags).join("; "),
      a.provider_error,
      a.passed === 1,
      a.duration_ms,
      iso(a.created_at),
    ];
  });
}

export async function resultRows(db: D1Like, filters: ExportFilters = {}): Promise<Cell[][]> {
  const { sql, binds } = filterClause(filters);
  const [results, texts] = await Promise.all([
    db
      .prepare(
        `SELECT p.display_name, p.code, r.test_id, r.group_code, r.ai_wcpm, r.ai_accuracy,
                r.ai_fluency, r.final_wcpm, r.final_accuracy, r.final_fluency, r.review_status,
                r.flag_reasons, r.agreement_score, r.ai_feedback_deepgram, r.ai_feedback_azure,
                r.finalized_at, v.reviewer_name, v.trusted, v.note
         FROM test_results r
         JOIN participants p ON p.id = r.participant_id
         LEFT JOIN review_events v ON v.id = (
           SELECT e.id FROM review_events e
           WHERE e.test_results_id = r.id AND e.reverted_at IS NULL
           ORDER BY e.created_at DESC, e.id DESC LIMIT 1)
         WHERE ${sql} AND r.finalized_at IS NOT NULL
         ORDER BY r.finalized_at, r.id`,
      )
      .bind(...binds)
      .all<{
        display_name: string;
        code: string;
        test_id: number;
        group_code: string | null;
        ai_wcpm: number | null;
        ai_accuracy: number | null;
        ai_fluency: number | null;
        final_wcpm: number | null;
        final_accuracy: number | null;
        final_fluency: number | null;
        review_status: string | null;
        flag_reasons: string | null;
        agreement_score: number | null;
        ai_feedback_deepgram: string | null;
        ai_feedback_azure: string | null;
        finalized_at: number;
        reviewer_name: string | null;
        trusted: number | null;
        note: string | null;
      }>(),
    db
      .prepare("SELECT test_id, content FROM sentences ORDER BY test_id, sequence_number")
      .bind()
      .all<{ test_id: number; content: string }>(),
  ]);
  const story = new Map<number, string>();
  for (const s of texts.results) {
    story.set(s.test_id, story.has(s.test_id) ? `${story.get(s.test_id)} ${s.content}` : s.content);
  }
  return results.results.map((r) => [
    `${r.display_name} · ${r.code}`,
    r.test_id,
    r.group_code,
    r.ai_wcpm,
    r.ai_accuracy,
    r.ai_fluency,
    r.final_wcpm,
    r.final_accuracy,
    r.final_fluency,
    REVIEW_LABELS[r.review_status ?? "auto"] ?? r.review_status,
    list(r.flag_reasons).join("; "),
    r.agreement_score,
    r.reviewer_name,
    r.reviewer_name === null ? null : r.trusted === 1,
    r.note,
    r.ai_feedback_deepgram,
    r.ai_feedback_azure,
    story.get(r.test_id) ?? null,
    iso(r.finalized_at),
  ]);
}
