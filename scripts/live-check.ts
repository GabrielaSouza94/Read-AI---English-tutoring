/**
 * Nightly live scoring check (T3.1): sends fixture audio to a deployed environment's
 * /api/debug/score and compares the live Deepgram and Azure scores with the saved responses.
 *
 *   npm run live:check -- --origin https://<staging host>
 *
 * Fails (exit 1) when a scorer errors, a score drifts past the tolerance, or a 30-second-class
 * read takes longer than the 12-second target. Two fixtures: a few cents of provider calls.
 */
import { parseArgs } from "node:util";

import { SEED_TESTS } from "../app/db/seed-data";
import { referenceWords } from "../app/lib/align";
import { azureMetrics, parseAzureResponse } from "../app/lib/azure";
import { combineChunkResults } from "../app/lib/azure-chunks";
import { deepgramMetrics, parseDeepgramResponse } from "../app/lib/deepgram";
import { getFixture, loadFixtureAudio, loadFixtureResponses } from "../test/fixtures/fixtures";

const { values } = parseArgs({ options: { origin: { type: "string" } } });
const FIXTURE_IDS = ["t1-clean", "t4-long"];
/** Points for accuracy and fluency, share of the saved value for WCPM. */
const TOLERANCE = { points: 5, wcpmShare: 0.1 };
const TARGET_MS = 12_000;

type Live = {
  ms: number;
  deepgram: { wcpm: number; accuracy: number; fluency: number } | null;
  azure: { wcpm: number; accuracy: number; fluency: number; completeness: number } | null;
  providerError: string | null;
};

function saved(id: string) {
  const fixture = getFixture(id);
  const responses = loadFixtureResponses(id);
  const deepgram = deepgramMetrics(
    parseDeepgramResponse(responses.deepgram),
    fixture.referenceText,
  );
  const azure = azureMetrics(
    combineChunkResults(
      responses.azure.map((chunk) => ({
        chunk: { ...chunk, wordCount: referenceWords(chunk.referenceText).length },
        result: parseAzureResponse(chunk.response),
      })),
    ),
  );
  return { deepgram, azure };
}

function drift(name: string, live: number, expected: number, isWcpm: boolean): string | null {
  const limit = isWcpm ? expected * TOLERANCE.wcpmShare : TOLERANCE.points;
  return Math.abs(live - expected) > limit
    ? `${name} ${live} (saved ${Math.round(expected)}, limit ±${Math.round(limit)})`
    : null;
}

async function main() {
  const origin = values.origin ?? process.env.APP_ORIGIN;
  if (!origin) {
    console.error("Pass --origin or set APP_ORIGIN.");
    process.exitCode = 1;
    return;
  }
  const problems: string[] = [];
  for (const id of FIXTURE_IDS) {
    const fixture = getFixture(id);
    if (!SEED_TESTS.some((t) => t.id === fixture.testId))
      throw new Error(`unknown test ${fixture.testId}`);
    const response = await fetch(
      new URL(`/api/debug/score?test=${fixture.testId}&sentences=${fixture.sentenceCount}`, origin),
      { method: "POST", headers: { "content-type": "audio/wav" }, body: loadFixtureAudio(id) },
    );
    if (!response.ok) {
      problems.push(`${id}: HTTP ${response.status}`);
      continue;
    }
    const live = (await response.json()) as Live;
    const expected = saved(id);
    const found = [
      live.providerError && `provider error: ${live.providerError}`,
      !live.deepgram && "no Deepgram scores",
      !live.azure && "no Azure scores",
      live.deepgram && drift("Deepgram WCPM", live.deepgram.wcpm, expected.deepgram.wcpm, true),
      live.deepgram &&
        drift("Deepgram accuracy", live.deepgram.accuracy, expected.deepgram.accuracy, false),
      live.deepgram &&
        drift("Deepgram fluency", live.deepgram.fluency, expected.deepgram.fluency, false),
      live.azure && drift("Azure WCPM", live.azure.wcpm, expected.azure.wcpm, true),
      live.azure && drift("Azure accuracy", live.azure.accuracy, expected.azure.accuracy, false),
      live.azure && drift("Azure fluency", live.azure.fluency, expected.azure.fluency, false),
      live.ms > TARGET_MS && `took ${live.ms} ms (target ${TARGET_MS})`,
    ].filter((p): p is string => typeof p === "string");
    console.log(
      `${id.padEnd(10)} ${live.ms} ms  DG ${JSON.stringify(live.deepgram)}  AZ ${JSON.stringify(live.azure)}`,
    );
    problems.push(...found.map((p) => `${id}: ${p}`));
  }
  if (problems.length > 0) {
    console.error(`Live check failed:\n- ${problems.join("\n- ")}`);
    process.exitCode = 1;
  } else {
    console.log("Live check passed.");
  }
}

main().catch((error: unknown) => {
  console.error(`Live check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
