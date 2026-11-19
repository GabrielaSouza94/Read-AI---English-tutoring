/**
 * Deepgram Nova-3 pre-recorded transcription (TRD §6.1): transcript, word timings and confidence,
 * and the Deepgram metrics (T3.2). S-2: 20 s timeout, one retry after 500 ms.
 */
import { referenceWords, wordSimilarity } from "./align";
import { callWithRetry, type CallPolicy, ProviderError } from "./http";
import { log, serialiseError } from "./log";
import { type D1Like, recordProviderCall } from "./metrics";

/** The call T3.2 specifies; the saved fixture responses (T3.8) are made with the same URL. */
export const DEEPGRAM_LISTEN_URL =
  "https://api.deepgram.com/v1/listen?model=nova-3&language=en-US&smart_format=true&mip_opt_out=true";

export type SpokenWord = { word: string; start: number; end: number; confidence: number };
export type DeepgramResult = { transcript: string; words: SpokenWord[]; durationSec: number };

export type DeepgramResponse = {
  metadata?: { duration?: number };
  results?: {
    channels?: { alternatives?: { transcript?: string; words?: SpokenWord[] }[] }[];
  };
};

/** The raw Deepgram response (saved as a fixture by T3.8; parsed by `parseDeepgramResponse`). */
export async function fetchTranscription(
  apiKey: string,
  wav: Uint8Array<ArrayBuffer>,
  policy: Partial<CallPolicy> = {},
): Promise<DeepgramResponse> {
  const response = await callWithRetry(
    "deepgram",
    DEEPGRAM_LISTEN_URL,
    {
      method: "POST",
      headers: { Authorization: `Token ${apiKey}`, "Content-Type": "audio/wav" },
      body: wav,
    },
    { timeoutMs: 20_000, ...policy },
  );
  try {
    return (await response.json()) as DeepgramResponse;
  } catch {
    throw new ProviderError("deepgram", "response is not valid JSON");
  }
}

export function parseDeepgramResponse(body: DeepgramResponse): DeepgramResult {
  const best = body.results?.channels?.[0]?.alternatives?.[0];
  if (!best) throw new ProviderError("deepgram", "response has no transcript");
  return {
    transcript: best.transcript ?? "",
    words: (best.words ?? []).map(({ word, start, end, confidence }) => ({
      word,
      start,
      end,
      confidence,
    })),
    durationSec: body.metadata?.duration ?? 0,
  };
}

export async function transcribe(
  apiKey: string,
  wav: Uint8Array<ArrayBuffer>,
  policy: Partial<CallPolicy> = {},
): Promise<DeepgramResult> {
  return parseDeepgramResponse(await fetchTranscription(apiKey, wav, policy));
}

/** A word counts as correct for WCPM at this confidence or above. */
export const WCPM_MIN_CONFIDENCE = 0.75;

export type DeepgramMetrics = {
  /** Mean word confidence × 100, rounded. */
  accuracy: number;
  /** Words with confidence ≥ 0.75 per minute of speech (first word start to last word end). */
  wcpm: number;
  /** (accuracy / 100) × mean confidence × similarity × 100, rounded. */
  fluency: number;
  /** Not rounded: the `unreliable_input` flag compares it with 0.6. */
  meanConfidence: number;
  similarity: number;
  speechSec: number;
  transcript: string;
  words: SpokenWord[];
};

/**
 * The Deepgram metrics of TRD §6.1 / T3.2. Fluency uses the unrounded accuracy, so it does not
 * carry a rounding error. With no words heard every score is 0.
 */
export function deepgramMetrics(result: DeepgramResult, referenceText: string): DeepgramMetrics {
  const { words, transcript } = result;
  const meanConfidence =
    words.length === 0 ? 0 : words.reduce((sum, w) => sum + w.confidence, 0) / words.length;
  const speechSec = words.length === 0 ? 0 : words[words.length - 1].end - words[0].start;
  const correct = words.filter((w) => w.confidence >= WCPM_MIN_CONFIDENCE).length;
  const similarity = wordSimilarity(
    referenceWords(referenceText),
    words.map((w) => w.word),
  );
  return {
    accuracy: Math.round(meanConfidence * 100),
    wcpm: speechSec > 0 ? Math.round((correct / speechSec) * 60) : 0,
    fluency: Math.round(meanConfidence * meanConfidence * similarity * 100),
    meanConfidence,
    similarity,
    speechSec,
    transcript,
    words,
  };
}

export type DeepgramScore =
  | { ok: true; metrics: DeepgramMetrics; raw: DeepgramResponse }
  | { ok: false; error: "provider_error" };

/**
 * Transcribes and scores one attempt (T3.2). Every call is counted with `recordProviderCall()`;
 * a call that still fails after its retry (S-2) gives `provider_error`, never an exception.
 */
export async function scoreWithDeepgram(
  {
    db,
    apiKey,
    now = () => new Date(),
    policy = {},
  }: { db: D1Like; apiKey: string; now?: () => Date; policy?: Partial<CallPolicy> },
  wav: Uint8Array<ArrayBuffer>,
  referenceText: string,
): Promise<DeepgramScore> {
  let raw: DeepgramResponse;
  let result: DeepgramResult;
  try {
    raw = await fetchTranscription(apiKey, wav, policy);
    result = parseDeepgramResponse(raw);
  } catch (error) {
    await recordProviderCall(db, now(), false);
    log.error("deepgram_failed", {
      error: error instanceof ProviderError ? error.message : serialiseError(error).type,
    });
    return { ok: false, error: "provider_error" };
  }
  await recordProviderCall(db, now(), true);
  return { ok: true, metrics: deepgramMetrics(result, referenceText), raw };
}
