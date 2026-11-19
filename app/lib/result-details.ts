/**
 * One result for the portal's details view (T4.2; BR-08, BR-09, BR-17, BR-18, TR-08): the final and
 * AI scores, flags, both coaches' feedback, per-part metrics from both scorers, the words, the
 * transcripts of each part's last attempt, the words with most trouble, and the review history.
 * Null for an unknown, hidden or unfinished result.
 *
 * A part's text comes from the sentences its attempts read (`attempt_step`), so results saved under
 * the old 8-step layout show correctly too. Runtime-neutral: the page and `GET /api/results/:id`
 * pass the Worker binding.
 */
import { type AzureResponse, parseAzureResponse } from "./azure";
import type { D1Like } from "./metrics";
import type { Scores } from "./pass-rule";
import { buildSteps } from "./steps";

export type PartScores = Scores & { completeness?: number | null };

export type PartDetails = {
  stepNumber: number;
  text: string;
  attempts: number;
  passed: boolean;
  flags: string[];
  deepgram: Scores | null;
  azure: (Scores & { completeness: number | null }) | null;
  /** Attempts where this scorer failed after its retry: shown apart from disagreements. */
  providerErrors: { deepgram: number; azure: number };
  words: { highlighted: string[]; skipped: string[]; added: string[] };
  /** What each scorer heard on the part's last attempt; null when it failed then. */
  transcripts: { deepgram: string | null; azure: string | null };
};

export type ReviewEntry = {
  id: number;
  reviewerName: string;
  trusted: boolean;
  oldValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  note: string | null;
  createdAt: number;
  revertedAt: number | null;
};

export type ResultDetails = {
  id: number;
  displayName: string;
  code: string;
  demo: boolean;
  /** The participant's own browser, so it may delete the result (T1.5). */
  browserId: string;
  test: { id: number; cefr: string; title: string; text: string };
  groupCode: string | null;
  reviewStatus: "auto" | "needs_review" | "reviewed";
  ai: Scores;
  final: Scores;
  flagReasons: string[];
  agreementScore: number | null;
  feedback: { deepgram: string | null; azure: string | null };
  finalizedAt: number;
  parts: PartDetails[];
  /** The 3 words highlighted most often across all attempts. */
  troubleWords: string[];
  reviews: ReviewEntry[];
};

const parse = <T>(text: string | null, fallback: T): T => {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};
const strings = (text: string | null): string[] =>
  parse<unknown[]>(text, []).filter((s): s is string => typeof s === "string");
const unique = (words: string[]) => [...new Set(words)];

/**
 * Azure's transcript from the saved chunk responses: each chunk's display text, or else its
 * recognised words without the omissions.
 */
export function azureTranscript(raw: string | null): string | null {
  const chunks = parse<{ response: AzureResponse }[] | null>(raw, null);
  if (!Array.isArray(chunks)) return null;
  return chunks
    .map(
      ({ response }) =>
        response.DisplayText ??
        parseAzureResponse(response)
          .words.filter((w) => w.errorType !== "Omission")
          .map((w) => w.word)
          .join(" "),
    )
    .filter((text) => text !== "")
    .join(" ");
}

type StepMetrics = {
  stepNumber: number;
  passed: boolean;
  flags: string[];
  deepgram: Scores | null;
  azure: (Scores & { completeness: number | null }) | null;
};

export async function getResultDetails(db: D1Like, id: number): Promise<ResultDetails | null> {
  const row = await db
    .prepare(
      `SELECT r.id, r.participant_id, r.session_id, r.test_id, r.group_code, r.review_status,
              r.ai_wcpm, r.ai_accuracy, r.ai_fluency, r.final_wcpm, r.final_accuracy, r.final_fluency,
              r.flag_reasons, r.agreement_score, r.ai_feedback_deepgram, r.ai_feedback_azure,
              r.finalized_at, p.display_name, p.code, p.seeded, p.browser_id, t.cefr, t.title
       FROM test_results r
       JOIN participants p ON p.id = r.participant_id
       JOIN tests t ON t.id = r.test_id
       WHERE r.id = ?1 AND p.hidden = 0 AND r.finalized_at IS NOT NULL`,
    )
    .bind(id)
    .first<{
      id: number;
      participant_id: string;
      session_id: string | null;
      test_id: number;
      group_code: string | null;
      review_status: ResultDetails["reviewStatus"] | null;
      ai_wcpm: number;
      ai_accuracy: number;
      ai_fluency: number;
      final_wcpm: number;
      final_accuracy: number;
      final_fluency: number;
      flag_reasons: string | null;
      agreement_score: number | null;
      ai_feedback_deepgram: string | null;
      ai_feedback_azure: string | null;
      finalized_at: number;
      display_name: string;
      code: string;
      seeded: number;
      browser_id: string;
      cefr: string;
      title: string;
    }>();
  if (!row) return null;

  const [sentences, steps, attempts, words, reviews] = await Promise.all([
    db
      .prepare("SELECT id, content FROM sentences WHERE test_id = ?1 ORDER BY sequence_number")
      .bind(row.test_id)
      .all<{ id: number; content: string }>(),
    db
      .prepare(
        "SELECT attempts, metrics_json FROM test_step_result WHERE test_results_id = ?1 ORDER BY id",
      )
      .bind(id)
      .all<{ attempts: number; metrics_json: string }>(),
    db
      .prepare(
        `SELECT a.id, a.step_number, a.deepgram_transcript, a.highlighted_words, a.provider_error,
                s.raw_azure
         FROM attempts a LEFT JOIN attempt_stt s ON s.attempt_id = a.id
         WHERE a.session_id = ?1 AND a.participant_id = ?2
         ORDER BY a.step_number, a.attempt_number`,
      )
      .bind(row.session_id, row.participant_id)
      .all<{
        id: string;
        step_number: number;
        deepgram_transcript: string | null;
        highlighted_words: string | null;
        provider_error: string | null;
        raw_azure: string | null;
      }>(),
    db
      .prepare(
        `SELECT a.step_number, w.sentence_id, w.words_skipped, w.words_added, w.words_highlighted
         FROM attempt_step w JOIN attempts a ON a.id = w.attempt_id
         WHERE a.session_id = ?1 AND a.participant_id = ?2
         ORDER BY a.step_number, a.attempt_number, w.id`,
      )
      .bind(row.session_id, row.participant_id)
      .all<{
        step_number: number;
        sentence_id: number;
        words_skipped: string | null;
        words_added: string | null;
        words_highlighted: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, reviewer_name, trusted, old_values, new_values, note, created_at, reverted_at
         FROM review_events WHERE test_results_id = ?1 ORDER BY created_at DESC, id DESC`,
      )
      .bind(id)
      .all<{
        id: number;
        reviewer_name: string;
        trusted: number;
        old_values: string | null;
        new_values: string | null;
        note: string | null;
        created_at: number;
        reverted_at: number | null;
      }>(),
  ]);

  const content = new Map(sentences.results.map((s) => [s.id, s.content]));
  // Without word rows (the stub scorer saves none), a part's sentences come from the 3-part split.
  const layout = buildSteps(sentences.results.map((s) => s.id));
  const parts = steps.results.map((step): PartDetails => {
    const metrics = parse<StepMetrics>(step.metrics_json, {
      stepNumber: 0,
      passed: false,
      flags: [],
      deepgram: null,
      azure: null,
    });
    const own = attempts.results.filter((a) => a.step_number === metrics.stepNumber);
    const ownWords = words.results.filter((w) => w.step_number === metrics.stepNumber);
    const last = own.at(-1);
    const read = unique(ownWords.map((w) => String(w.sentence_id))).map(Number);
    const sentenceIds =
      read.length > 0 ? read : (layout[metrics.stepNumber - 1]?.sentenceIds ?? []);
    return {
      stepNumber: metrics.stepNumber,
      text: sentenceIds.map((sid) => content.get(sid) ?? "").join(" "),
      attempts: step.attempts,
      passed: metrics.passed,
      flags: metrics.flags ?? [],
      deepgram: metrics.deepgram,
      azure: metrics.azure,
      providerErrors: {
        deepgram: own.filter((a) => a.provider_error === "deepgram").length,
        azure: own.filter((a) => a.provider_error === "azure").length,
      },
      words: {
        highlighted: unique(ownWords.flatMap((w) => strings(w.words_highlighted))),
        skipped: unique(ownWords.flatMap((w) => strings(w.words_skipped))),
        added: unique(ownWords.flatMap((w) => strings(w.words_added))),
      },
      transcripts: {
        deepgram:
          last && last.provider_error !== "deepgram" ? (last.deepgram_transcript ?? null) : null,
        azure: last && last.provider_error !== "azure" ? azureTranscript(last.raw_azure) : null,
      },
    };
  });

  const counts = new Map<string, number>();
  for (const attempt of attempts.results) {
    for (const word of strings(attempt.highlighted_words)) {
      const key = word.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const troubleWords = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([word]) => word);

  return {
    id: row.id,
    displayName: row.display_name,
    code: row.code,
    demo: row.seeded === 1,
    browserId: row.browser_id,
    test: {
      id: row.test_id,
      cefr: row.cefr,
      title: row.title,
      text: sentences.results.map((s) => s.content).join(" "),
    },
    groupCode: row.group_code,
    reviewStatus: row.review_status ?? "auto",
    ai: { wcpm: row.ai_wcpm, accuracy: row.ai_accuracy, fluency: row.ai_fluency },
    final: { wcpm: row.final_wcpm, accuracy: row.final_accuracy, fluency: row.final_fluency },
    flagReasons: strings(row.flag_reasons),
    agreementScore: row.agreement_score,
    feedback: { deepgram: row.ai_feedback_deepgram, azure: row.ai_feedback_azure },
    finalizedAt: row.finalized_at,
    parts,
    troubleWords,
    reviews: reviews.results.map((r) => ({
      id: r.id,
      reviewerName: r.reviewer_name,
      trusted: r.trusted === 1,
      oldValues: parse(r.old_values, {}),
      newValues: parse(r.new_values, {}),
      note: r.note,
      createdAt: r.created_at,
      revertedAt: r.reverted_at,
    })),
  };
}

/** The public form: everything but the browser id. */
export function publicDetails(details: ResultDetails): Omit<ResultDetails, "browserId"> {
  const rest: Partial<ResultDetails> = { ...details };
  delete rest.browserId;
  return rest as Omit<ResultDetails, "browserId">;
}
