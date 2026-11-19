/**
 * Saves one scored attempt (T3.6; TR-01, TR-16): the `attempts` row, one `attempt_step` row per
 * sentence of the step, and the raw provider responses in `attempt_stt`, in one D1 batch, so
 * either every row is written or none is. Audio is never part of it.
 */
import { referenceWords } from "./align";
import type { AzureMetrics } from "./azure";
import type { DeepgramMetrics } from "./deepgram";
import type { Feedback } from "./feedback";
import { matchHighlights } from "./highlight";
import type { D1Like } from "./metrics";
import type { Decision } from "./pass-rule";
import type { TextWord } from "./problem-words";
import type { StepType } from "./steps";

export type StepSentence = { id: number; content: string };

export type SentenceWords = {
  sentenceId: number;
  wordsSkipped: string[];
  wordsAdded: string[];
  wordsHighlighted: string[];
};

const bare = (word: string) => word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");

/** Text positions of the words to highlight (T2.4 matching, over the same words as T3.4). */
export function highlightPositions(sentences: StepSentence[], words: string[]): number[] {
  const text = sentences.flatMap((s) => referenceWords(s.content)).join(" ");
  return matchHighlights(text, words);
}

/** Splits skipped, added and highlighted words into the step's sentences. */
export function wordsBySentence(
  sentences: StepSentence[],
  words: { skipped: TextWord[]; added: string[]; addedAfter: number[]; highlighted: number[] },
): SentenceWords[] {
  const reference = sentences.map((s) => referenceWords(s.content));
  const sentenceOf: number[] = reference.flatMap((ws, i) => ws.map(() => i));
  const flat = reference.flat();
  const rows: SentenceWords[] = sentences.map((s) => ({
    sentenceId: s.id,
    wordsSkipped: [],
    wordsAdded: [],
    wordsHighlighted: [],
  }));
  for (const word of words.skipped)
    rows[sentenceOf[word.index]]?.wordsSkipped.push(bare(word.word));
  words.added.forEach((word, i) => {
    const after = words.addedAfter[i] ?? -1;
    rows[after < 0 ? 0 : sentenceOf[after]]?.wordsAdded.push(word);
  });
  for (const index of words.highlighted)
    rows[sentenceOf[index]]?.wordsHighlighted.push(bare(flat[index]));
  return rows;
}

export type AttemptRecord = {
  id: string;
  participantId: string;
  testId: number;
  /** The test run (`TestSession.sessionId`). */
  sessionId: string;
  stepNumber: number;
  attemptNumber: number;
  stepType: StepType;
  /** 1 or 2 for the full-story reads of the old 8-step layout; null for the 3 parts. */
  paragraphReadNumber: number | null;
  deepgram: DeepgramMetrics | null;
  azure: AzureMetrics | null;
  feedback: { deepgram: Feedback | null; azure: Feedback | null };
  decision: Decision;
  /** The words the participant must acknowledge, in text order. */
  highlightedWords: string[];
  sentences: SentenceWords[];
  raw: { deepgram: unknown; azure: unknown };
  durationMs: number;
  createdAt: Date;
};

const json = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(value);

/** Azure's word errors, for the portal: everything but ErrorType None. */
const miscues = (azure: AzureMetrics | null) =>
  azure
    ? azure.words
        .filter((w) => w.errorType !== "None")
        .map((w) => ({ word: w.word, errorType: w.errorType, accuracy: w.accuracy }))
    : null;

export async function saveAttempt(db: D1Like, record: AttemptRecord): Promise<void> {
  const { deepgram: dg, azure: az, decision } = record;
  const statements = [
    db
      .prepare(
        `INSERT INTO attempts (
           id, participant_id, test_id, step_number, attempt_number, paragraph_read_number,
           deepgram_transcript, deepgram_wcpm, deepgram_accuracy, deepgram_confidence, deepgram_fluency,
           azure_wcpm, azure_accuracy, azure_fluency, azure_completeness, azure_prosody, azure_miscues,
           deepgram_feedback, azure_feedback, highlighted_words, flags, passed, provider_error,
           duration_ms, created_at, session_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
                 ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)`,
      )
      .bind(
        record.id,
        record.participantId,
        record.testId,
        record.stepNumber,
        record.attemptNumber,
        record.paragraphReadNumber,
        dg?.transcript ?? null,
        dg?.wcpm ?? null,
        dg?.accuracy ?? null,
        dg?.meanConfidence ?? null,
        dg?.fluency ?? null,
        az?.wcpm ?? null,
        az?.accuracy ?? null,
        az?.fluency ?? null,
        az?.completeness ?? null,
        az?.prosody ?? null,
        json(miscues(az)),
        record.feedback.deepgram?.feedback ?? null,
        record.feedback.azure?.feedback ?? null,
        json(record.highlightedWords),
        json(decision.flags),
        decision.passed ? 1 : 0,
        decision.providerError,
        record.durationMs,
        record.createdAt.getTime(),
        record.sessionId,
      ),
    ...record.sentences.map((sentence, i) =>
      db
        .prepare(
          `INSERT INTO attempt_step (id, attempt_id, sentence_id, step_type, words_skipped,
             words_added, words_highlighted)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
        )
        .bind(
          `${record.id}:${i + 1}`,
          record.id,
          sentence.sentenceId,
          record.stepType,
          json(sentence.wordsSkipped),
          json(sentence.wordsAdded),
          json(sentence.wordsHighlighted),
        ),
    ),
    db
      .prepare(
        `INSERT INTO attempt_stt (attempt_id, raw_deepgram, raw_azure, raw_gemini)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(
        record.id,
        json(record.raw.deepgram),
        json(record.raw.azure),
        json({
          deepgram: record.feedback.deepgram?.raw ?? null,
          azure: record.feedback.azure?.raw ?? null,
        }),
      ),
  ];
  await db.batch(statements);
}
