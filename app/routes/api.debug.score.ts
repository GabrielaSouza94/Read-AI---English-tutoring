/**
 * Nightly live check (T3.1, moved from T3.2): POST a 16 kHz mono WAV to
 *   /api/debug/score?test=1&sentences=2
 * and get the live Deepgram and Azure scores against the test's first 2 sentences, and how long
 * they took (by sentences, not steps, so the check does not depend on the step layout). Nothing is
 * saved. Not in production, and capped per day with the spike routes (`spikeGuard`).
 */
import { env } from "cloudflare:workers";

import { scoreWithAzure } from "~/lib/azure-score";
import { getTest, parseTestId } from "~/lib/catalog";
import { loadSpeechConfig } from "~/lib/config";
import { DEFAULT_MAX_CHUNK_SEC } from "~/lib/azure-chunks";
import { scoreWithDeepgram } from "~/lib/deepgram";
import { apiError } from "~/lib/errors";
import { decideAttempt } from "~/lib/pass-rule";
import { spikeGuard } from "~/lib/spike";
import { parseWav, WavError } from "~/lib/wav";

const round = (value: number) => Math.round(value * 10) / 10;

export async function action({ request }: { request: Request }) {
  const blocked = await spikeGuard(env.APP_ENV, env.KV);
  if (blocked) return blocked;
  const url = new URL(request.url);
  const testId = parseTestId(url.searchParams.get("test"));
  const test = testId === null ? null : await getTest(env.DB, testId);
  if (!test) return apiError("NOT_FOUND", "Unknown test");
  const count = Number(url.searchParams.get("sentences"));
  if (!Number.isInteger(count) || count < 1 || count > test.sentences.length) {
    return apiError("NOT_FOUND", "Unknown sentence count");
  }

  const wav = new Uint8Array(await request.arrayBuffer());
  let durationSec: number;
  try {
    durationSec = parseWav(wav).durationSec;
  } catch (error) {
    if (!(error instanceof WavError)) throw error;
    return apiError("VALIDATION_FAILED", "Not a WAV file");
  }
  const texts = test.sentences.slice(0, count).map((s) => s.content);
  const config = loadSpeechConfig(env as unknown as Record<string, unknown>);
  const account = { key: config.azureSpeechKey, region: config.azureSpeechRegion };

  const started = Date.now();
  const deepgramCall = scoreWithDeepgram(
    { db: env.DB, apiKey: config.deepgramApiKey },
    wav,
    texts.join(" "),
  );
  const azureCall =
    durationSec <= DEFAULT_MAX_CHUNK_SEC
      ? scoreWithAzure({ db: env.DB, account }, wav, texts, null)
      : deepgramCall.then((dg) =>
          scoreWithAzure({ db: env.DB, account }, wav, texts, dg.ok ? dg.metrics.words : null),
        );
  const [deepgram, azure] = await Promise.all([deepgramCall, azureCall]);
  const ms = Date.now() - started;

  const dg = deepgram.ok ? deepgram.metrics : null;
  const az = azure.ok ? azure.metrics : null;
  const decision = decideAttempt(dg, az, test.rules);
  return Response.json({
    test: test.id,
    sentences: count,
    durationSec: round(durationSec),
    ms,
    deepgram: dg && {
      wcpm: dg.wcpm,
      accuracy: dg.accuracy,
      fluency: dg.fluency,
      confidence: Math.round(dg.meanConfidence * 100) / 100,
    },
    azure: az && {
      wcpm: az.wcpm,
      accuracy: round(az.accuracy),
      fluency: round(az.fluency),
      completeness: round(az.completeness),
      chunks: azure.ok ? azure.chunks : 0,
    },
    passed: decision.passed,
    flags: decision.flags,
    providerError: decision.providerError,
  });
}
