/**
 * AI feedback for one attempt (T3.5; BR-14, TR-13): one Gemini call per scorer, in parallel, with
 * the LangSmith prompt. Output that fails the schema, or a call that still fails after its retry
 * (S-2), falls back to the T3.4 candidate words and a generic encouraging message, so an attempt
 * never fails because of feedback. Every call is traced in LangSmith with ids only, never the
 * participant's name (BR-RULE-12).
 */
import type { KVLike } from "./alerts";
import type { LangSmithConfig } from "./config";
import { GEMINI_MODEL, generateJson } from "./gemini";
import { wordKey } from "./highlight";
import { type CallPolicy, ProviderError } from "./http";
import { postRun } from "./langsmith";
import { log, serialiseError } from "./log";
import { type D1Like, recordProviderCall } from "./metrics";
import type { TextWord } from "./problem-words";
import { getFeedbackPrompt } from "./prompt-cache";
import { type FeedbackInput, feedbackVariables, renderPrompt, type Scorer } from "./prompts";

export const MAX_HIGHLIGHTED_WORDS = 8;
const MAX_FEEDBACK_CHARS = 1_000;

/** The model's answer, as FEEDBACK_OUTPUT_SCHEMA describes it. */
export type ModelFeedback = {
  listOfWordsToHighlight: string[];
  feedback: string;
  wordsSkipped: string[];
  wordsAdded: string[];
};

const FIELDS = ["listOfWordsToHighlight", "feedback", "wordsSkipped", "wordsAdded"] as const;

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The schema check: every field present with the right type, nothing else. Null if invalid. */
export function validateFeedbackOutput(value: unknown): ModelFeedback | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !(FIELDS as readonly string[]).includes(key))) return null;
  const { listOfWordsToHighlight, feedback, wordsSkipped, wordsAdded } = record;
  if (
    !isStringList(listOfWordsToHighlight) ||
    !isStringList(wordsSkipped) ||
    !isStringList(wordsAdded) ||
    typeof feedback !== "string" ||
    feedback.trim() === "" ||
    feedback.length > MAX_FEEDBACK_CHARS
  ) {
    return null;
  }
  return { listOfWordsToHighlight, feedback: feedback.trim(), wordsSkipped, wordsAdded };
}

export function parseFeedbackOutput(text: string): ModelFeedback | null {
  try {
    return validateFeedbackOutput(JSON.parse(text));
  } catch {
    return null;
  }
}

/** "morning." → "morning": candidate words go to the model and the page without punctuation. */
const bare = (word: string) => word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");

/** Only words of the text, each once, at most 8; the page matches them to positions (T2.4). */
export function cleanHighlights(words: string[], referenceText: string): string[] {
  const inText = new Set(referenceText.split(/\s+/).map(wordKey));
  const seen = new Set<string>();
  return words
    .map(bare)
    .filter((word) => {
      const key = wordKey(word);
      if (key === "" || !inText.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_HIGHLIGHTED_WORDS);
}

export const FALLBACK_MESSAGES = {
  withWords:
    "Well done for finishing this reading. Practise the highlighted words, then read the text again at a steady pace.",
  noWords: "Well done for finishing this reading. Read the text again at a steady, natural pace.",
};

/** One scorer's result, as T3.2-T3.4 produced it. */
export type ScorerResult = {
  scorer: Scorer;
  metrics: { wcpm: number; accuracy: number; fluency: number; completeness?: number };
  transcript: string;
  candidates: TextWord[];
  skipped: TextWord[];
  added: string[];
};

export type Feedback = {
  scorer: Scorer;
  source: "gemini" | "fallback";
  feedback: string;
  /** Words to practise, in text order. */
  highlightedWords: string[];
  /** From the T3.4 alignment, not the model: it is deterministic and the model's lists vary. */
  wordsSkipped: string[];
  wordsAdded: string[];
  /** The model's text, for `attempt_stt` (null when the call failed). */
  raw: string | null;
  promptCommit: string;
};

export function fallbackFeedback(
  result: ScorerResult,
  referenceText: string,
  promptCommit: string,
  raw: string | null = null,
): Feedback {
  const highlightedWords = cleanHighlights(
    result.candidates.map((w) => w.word),
    referenceText,
  );
  return {
    scorer: result.scorer,
    source: "fallback",
    feedback: highlightedWords.length > 0 ? FALLBACK_MESSAGES.withWords : FALLBACK_MESSAGES.noWords,
    highlightedWords,
    wordsSkipped: result.skipped.map((w) => bare(w.word)),
    wordsAdded: result.added,
    raw,
    promptCommit,
  };
}

/** Ids for the trace. Deliberately no display name: the caller never passes one. */
export type FeedbackContext = {
  attemptId: string;
  participantId: string;
  testId: number;
  stepNumber: number;
};

export type FeedbackDeps = {
  db: D1Like;
  kv: KVLike;
  geminiApiKey: string;
  /** Null: use the prompt bundled in the code and do not trace. */
  langsmith: LangSmithConfig | null;
  now?: () => Date;
  /** For tests: timeouts, retry delay and fetch, for Gemini and LangSmith alike. */
  policy?: Partial<CallPolicy>;
  /** Sends traces in the background (the Worker's `ctx.waitUntil`); otherwise they are awaited. */
  waitUntil?: (promise: Promise<unknown>) => void;
};

/** Feedback for each scorer that produced a result, in the same order. Never throws. */
export async function generateFeedback(
  deps: FeedbackDeps,
  context: FeedbackContext,
  step: Pick<FeedbackInput, "expectedSentences" | "thresholds">,
  results: ScorerResult[],
): Promise<Feedback[]> {
  const now = deps.now ?? (() => new Date());
  const { prompt, commitHash } = await getFeedbackPrompt({
    kv: deps.kv,
    langsmith: deps.langsmith,
    now,
    policy: deps.policy,
  });
  const referenceText = [...step.expectedSentences]
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .map((s) => s.content)
    .join(" ");
  const traces: Promise<unknown>[] = [];

  const one = async (result: ScorerResult): Promise<Feedback> => {
    let messages: { role: "system" | "user" | "assistant"; content: string }[];
    try {
      messages = renderPrompt(
        prompt,
        feedbackVariables({
          scorer: result.scorer,
          result: {
            ...result.metrics,
            transcript: result.transcript,
            problemWords: result.candidates.map((w) => bare(w.word)),
          },
          ...step,
        }),
      );
    } catch (error) {
      // A Hub edit with an unknown variable: fall back, and say why in the logs.
      log.error("feedback_prompt_render_failed", { error: serialiseError(error).message });
      return fallbackFeedback(result, referenceText, commitHash);
    }

    const started = now();
    let raw: string | null = null;
    let feedback: Feedback;
    let error: string | undefined;
    try {
      raw = (await generateJson(deps.geminiApiKey, messages, prompt.outputSchema, deps.policy))
        .text;
      const parsed = parseFeedbackOutput(raw);
      if (parsed) {
        feedback = {
          scorer: result.scorer,
          source: "gemini",
          feedback: parsed.feedback,
          highlightedWords: cleanHighlights(parsed.listOfWordsToHighlight, referenceText),
          wordsSkipped: result.skipped.map((w) => bare(w.word)),
          wordsAdded: result.added,
          raw,
          promptCommit: commitHash,
        };
      } else {
        error = "output does not match the schema";
        feedback = fallbackFeedback(result, referenceText, commitHash, raw);
      }
    } catch (caught) {
      error =
        caught instanceof ProviderError
          ? caught.message
          : caught instanceof Error
            ? caught.name
            : "unknown error";
      feedback = fallbackFeedback(result, referenceText, commitHash);
    }
    const ended = now();
    await recordProviderCall(deps.db, ended, error === undefined);
    if (error) log.warn("feedback_fallback", { scorer: result.scorer, error });

    if (deps.langsmith) {
      const { apiKey, project } = deps.langsmith;
      const trace = postRun(
        apiKey,
        {
          id: crypto.randomUUID(),
          name: `feedback-${result.scorer}`,
          run_type: "llm",
          session_name: project,
          start_time: started.toISOString(),
          end_time: ended.toISOString(),
          inputs: { messages },
          outputs: raw === null ? undefined : { output: raw },
          error,
          extra: {
            metadata: {
              attempt_id: context.attemptId,
              participant_id: context.participantId,
              test_id: context.testId,
              step: context.stepNumber,
              scorer: result.scorer,
              prompt_commit: commitHash,
              ls_provider: "google_genai",
              ls_model_name: GEMINI_MODEL,
              fallback: feedback.source === "fallback",
            },
          },
        },
        deps.policy,
      ).catch((traceError: unknown) => {
        log.warn("trace_failed", { error: serialiseError(traceError).message });
      });
      traces.push(trace);
    }
    return feedback;
  };

  const feedback = await Promise.all(results.map(one));
  if (deps.waitUntil) for (const trace of traces) deps.waitUntil(trace);
  else await Promise.all(traces);
  return feedback;
}
