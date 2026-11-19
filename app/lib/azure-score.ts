/**
 * Scores one attempt with Azure (T3.3): one call for a step of 25 s or less, otherwise chunks at
 * sentence pauses (T0.5) scored in parallel and averaged by word count. Every call is counted
 * with `recordProviderCall()`; a chunk that still fails after its retry (S-2) makes the whole
 * Azure score `provider_error`.
 */
import { referenceWords } from "./align";
import {
  type AzureMetrics,
  azureMetrics,
  type AzureResponse,
  fetchAssessment,
  parseAzureResponse,
} from "./azure";
import { type Chunk, combineChunkResults, DEFAULT_MAX_CHUNK_SEC, planChunks } from "./azure-chunks";
import type { SpokenWord } from "./deepgram";
import type { CallPolicy } from "./http";
import { ProviderError } from "./http";
import { log, serialiseError } from "./log";
import { type D1Like, recordProviderCall } from "./metrics";
import { parseWav, sliceWav } from "./wav";

export type AzureAccount = { key: string; region: string };

/** Reference words spread evenly over the recording: chunk timings when Deepgram failed. */
function evenTimings(sentences: string[], durationSec: number): SpokenWord[] {
  const words = sentences.flatMap(referenceWords);
  const step = durationSec / Math.max(1, words.length);
  return words.map((word, i) => ({
    word,
    start: i * step,
    end: (i + 1) * step,
    confidence: 1,
  }));
}

/**
 * The Azure calls for one step. `spoken` is Deepgram's words; without them (Deepgram failed or
 * heard nothing) a long read is cut as if spoken at an even pace.
 */
export function planAzureChunks(
  sentences: string[],
  spoken: SpokenWord[] | null,
  durationSec: number,
  maxSec = DEFAULT_MAX_CHUNK_SEC,
): Chunk[] {
  if (durationSec <= maxSec) {
    const referenceText = sentences.join(" ");
    return [
      {
        startSec: 0,
        endSec: durationSec,
        referenceText,
        wordCount: referenceWords(referenceText).length,
      },
    ];
  }
  const timings = spoken && spoken.length > 0 ? spoken : evenTimings(sentences, durationSec);
  return planChunks(sentences, timings, durationSec, maxSec);
}

export type AzureScore =
  | {
      ok: true;
      metrics: AzureMetrics;
      chunks: number;
      /** Each chunk's raw response, for `attempt_stt`. */
      raw: { startSec: number; endSec: number; response: AzureResponse }[];
    }
  | { ok: false; error: "provider_error" };

export async function scoreWithAzure(
  {
    db,
    account,
    now = () => new Date(),
    policy = {},
  }: { db: D1Like; account: AzureAccount; now?: () => Date; policy?: Partial<CallPolicy> },
  wav: Uint8Array<ArrayBuffer>,
  sentences: string[],
  spoken: SpokenWord[] | null,
): Promise<AzureScore> {
  const info = parseWav(wav);
  const chunks = planAzureChunks(sentences, spoken, info.durationSec);
  const settled = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const audio = sliceWav(wav, chunk.startSec, chunk.endSec, info);
      let response;
      try {
        response = await fetchAssessment(account, audio, chunk.referenceText, policy);
      } catch (error) {
        await recordProviderCall(db, now(), false);
        throw error;
      }
      await recordProviderCall(db, now(), true);
      return { chunk, response, result: parseAzureResponse(response) };
    }),
  );

  const failed = settled.filter((s) => s.status === "rejected");
  if (failed.length > 0) {
    const error = failed[0].reason as unknown;
    log.error("azure_failed", {
      chunks: chunks.length,
      failedChunks: failed.length,
      error: error instanceof ProviderError ? error.message : serialiseError(error).type,
    });
    return { ok: false, error: "provider_error" };
  }
  const results = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  return {
    ok: true,
    metrics: azureMetrics(combineChunkResults(results)),
    chunks: chunks.length,
    raw: results.map(({ chunk, response }) => ({
      startSec: chunk.startSec,
      endSec: chunk.endSec,
      response,
    })),
  };
}
