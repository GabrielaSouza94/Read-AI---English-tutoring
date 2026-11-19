/**
 * The real scorer for one attempt (T3.1; BR-01, BR-RULE-05, BR-RULE-06, TR-01): speech minutes
 * into `usage_daily`; Deepgram and Azure in parallel (a step over 25 s waits for Deepgram's word
 * timings to cut Azure's chunks); problem words; Gemini feedback; pass rule and flags; one batch
 * to D1. The audio is held in memory for this request only and is never written anywhere.
 */
import type { KVLike } from "./alerts";
import type { ScoreInput, ScoreResult, StepScorer } from "./assessment";
import { highlightPositions, saveAttempt, wordsBySentence } from "./attempt-store";
import { DEFAULT_MAX_CHUNK_SEC } from "./azure-chunks";
import { type AzureAccount, scoreWithAzure } from "./azure-score";
import type { LangSmithConfig } from "./config";
import { scoreWithDeepgram } from "./deepgram";
import {
  type Feedback,
  generateFeedback,
  MAX_HIGHLIGHTED_WORDS,
  type ScorerResult,
} from "./feedback";
import type { CallPolicy } from "./http";
import { recordSpeechMinutes } from "./limits";
import type { D1Like } from "./metrics";
import { decideAttempt } from "./pass-rule";
import { candidateWords, compareAzure, compareDeepgram } from "./problem-words";

export type PipelineDeps = {
  db: D1Like;
  kv: KVLike;
  deepgramApiKey: string;
  azure: AzureAccount;
  geminiApiKey: string;
  langsmith: LangSmithConfig | null;
  /** For tests: timeouts, retry delay and fetch for every provider. */
  policy?: Partial<CallPolicy>;
  waitUntil?: (promise: Promise<unknown>) => void;
  /** Wall clock for `duration_ms`; tests pass a fake. */
  clock?: () => number;
};

/** Both feedback lists' words, by text position, in text order, at most 8 (T2.4). */
function mergeHighlights(
  sentences: { id: number; content: string }[],
  feedback: Feedback[],
): { words: string[]; positions: number[] } {
  const positions = [
    ...new Set(feedback.flatMap((f) => highlightPositions(sentences, f.highlightedWords))),
  ]
    .sort((a, b) => a - b)
    .slice(0, MAX_HIGHLIGHTED_WORDS);
  const words = wordsBySentence(sentences, {
    skipped: [],
    added: [],
    addedAfter: [],
    highlighted: positions,
  }).flatMap((s) => s.wordsHighlighted);
  return { words, positions };
}

export function pipelineScorer(deps: PipelineDeps): StepScorer {
  return async ({ wav, durationSec, step, test, session, now }: ScoreInput) => {
    const clock = deps.clock ?? Date.now;
    const started = clock();
    const at = () => now;
    const policy = deps.policy ?? {};

    await recordSpeechMinutes(deps.db, now, durationSec / 60);

    const sentences = step.sentenceIds.map((id) => {
      const sentence = test.sentences.find((s) => s.id === id);
      if (!sentence) throw new Error(`sentence ${id} is not in test ${test.id}`);
      return sentence;
    });
    const referenceText = sentences.map((s) => s.content).join(" ");
    const texts = sentences.map((s) => s.content);

    const deepgramCall = scoreWithDeepgram(
      { db: deps.db, apiKey: deps.deepgramApiKey, now: at, policy },
      wav,
      referenceText,
    );
    // A short step goes to Azure at once; a long one needs Deepgram's timings for its chunks.
    const azureCall =
      durationSec <= DEFAULT_MAX_CHUNK_SEC
        ? scoreWithAzure({ db: deps.db, account: deps.azure, now: at, policy }, wav, texts, null)
        : deepgramCall.then((dg) =>
            scoreWithAzure(
              { db: deps.db, account: deps.azure, now: at, policy },
              wav,
              texts,
              dg.ok ? dg.metrics.words : null,
            ),
          );
    const [deepgram, azure] = await Promise.all([deepgramCall, azureCall]);
    const dg = deepgram.ok ? deepgram.metrics : null;
    const az = azure.ok ? azure.metrics : null;
    if (!dg && !az) return "unavailable";

    const dgWords = dg ? compareDeepgram(referenceText, dg.words) : null;
    const azWords = az ? compareAzure(referenceText, az.words) : null;
    const candidates = candidateWords(referenceText, dg?.words ?? null, az?.words ?? null);
    const results: ScorerResult[] = [];
    if (dg && dgWords) {
      results.push({
        scorer: "deepgram",
        metrics: { wcpm: dg.wcpm, accuracy: dg.accuracy, fluency: dg.fluency },
        transcript: dg.transcript,
        candidates,
        skipped: dgWords.skipped,
        added: dgWords.added,
      });
    }
    if (az && azWords) {
      results.push({
        scorer: "azure",
        metrics: {
          wcpm: az.wcpm,
          accuracy: az.accuracy,
          fluency: az.fluency,
          completeness: az.completeness,
        },
        transcript: az.words
          .filter((w) => w.errorType !== "Omission")
          .map((w) => w.word)
          .join(" "),
        candidates,
        skipped: azWords.skipped,
        added: azWords.added,
      });
    }

    const attemptId = crypto.randomUUID();
    const feedback = await generateFeedback(
      {
        db: deps.db,
        kv: deps.kv,
        geminiApiKey: deps.geminiApiKey,
        langsmith: deps.langsmith,
        now: at,
        policy,
        waitUntil: deps.waitUntil,
      },
      { attemptId, participantId: session.participantId, testId: test.id, stepNumber: step.number },
      {
        expectedSentences: sentences.map((s, i) => ({
          id: s.id,
          content: s.content,
          sequenceNumber: i + 1,
        })),
        thresholds: {
          wcpm: test.rules.fluencyThreshold,
          accuracy: test.rules.accuracyThreshold,
          fluency: test.rules.fluencyScoreThreshold,
        },
      },
      results,
    );
    const byScorer = (scorer: "deepgram" | "azure") =>
      feedback.find((f) => f.scorer === scorer) ?? null;

    const decision = decideAttempt(dg, az, test.rules);
    const highlights = mergeHighlights(sentences, feedback);
    // Deepgram's lists first: it hears added words as said; Azure names them after nearby words.
    const words = dgWords ?? azWords;
    await saveAttempt(deps.db, {
      id: attemptId,
      participantId: session.participantId,
      testId: test.id,
      sessionId: session.sessionId,
      stepNumber: step.number,
      attemptNumber: session.attempt + 1,
      stepType: step.type,
      paragraphReadNumber: null,
      deepgram: dg,
      azure: az,
      feedback: { deepgram: byScorer("deepgram"), azure: byScorer("azure") },
      decision,
      highlightedWords: highlights.words,
      sentences: wordsBySentence(sentences, {
        skipped: words?.skipped ?? [],
        added: words?.added ?? [],
        addedAfter: words?.addedAfter ?? [],
        highlighted: highlights.positions,
      }),
      raw: {
        deepgram: deepgram.ok ? deepgram.raw : null,
        azure: azure.ok ? azure.raw : null,
      },
      durationMs: Math.round(clock() - started),
      createdAt: now,
    });

    const result: ScoreResult = {
      passed: decision.passed,
      highlightedWords: highlights.words,
      attemptId,
      feedback: {
        deepgram: byScorer("deepgram")?.feedback ?? null,
        azure: byScorer("azure")?.feedback ?? null,
      },
      metrics: {
        deepgram: dg && { wcpm: dg.wcpm, accuracy: dg.accuracy, fluency: dg.fluency },
        azure: az && {
          wcpm: az.wcpm,
          accuracy: az.accuracy,
          fluency: az.fluency,
          completeness: az.completeness,
        },
        best: decision.best,
      },
      ...(decision.providerError === "deepgram" || decision.providerError === "azure"
        ? { providerError: decision.providerError }
        : {}),
    };
    return result;
  };
}
