/**
 * Live feedback check (T3.5 acceptance and the manual tone review): runs fixture attempts through
 * the real prompt, Gemini and LangSmith tracing, and writes every sample to
 * docs/reviews/T3.5-feedback-samples.md.
 *
 *   npm run feedback:check
 *   npm run feedback:check -- --pause 9000   # stay under the free tier's 15 requests a minute
 *
 * Keys (GEMINI_API_KEY, LANGSMITH_API_KEY) come from the environment or .dev.vars and are never
 * printed. LANGSMITH_PROJECT and LANGSMITH_FEEDBACK_PROMPT_ID default to the local values. About
 * 22 Gemini calls: well under a cent.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { SEED_TESTS, sentenceId } from "../app/db/seed-data";
import { referenceWords } from "../app/lib/align";
import { azureMetrics, parseAzureResponse } from "../app/lib/azure";
import { combineChunkResults } from "../app/lib/azure-chunks";
import { deepgramMetrics, parseDeepgramResponse } from "../app/lib/deepgram";
import { generateFeedback, type ScorerResult } from "../app/lib/feedback";
import { GEMINI_MODEL } from "../app/lib/gemini";
import type { D1Like } from "../app/lib/metrics";
import { candidateWords, compareAzure, compareDeepgram } from "../app/lib/problem-words";
import { fixtureStepNumber, getFixture, loadFixtureResponses } from "../test/fixtures/fixtures";

const ROOT = join(import.meta.dirname, "..");
const { values } = parseArgs({ options: { pause: { type: "string", default: "0" } } });
const PAUSE_MS = Number(values.pause);
const OUT = join(ROOT, "docs", "reviews", "T3.5-feedback-samples.md");
const FIXTURE_IDS = [
  "t1-clean",
  "t1-slow",
  "t1-skipped-sentence",
  "t1-added-words",
  "t1-mispronounced",
  "t1-silence",
  "t2-clean",
  "t3-slow",
  "t4-clean",
  "t4-mispronounced",
  "t4-long",
];

/** Counters are not kept by this script. */
const noDb: D1Like = {
  prepare: () => ({
    bind: () => ({
      run: async () => undefined,
      first: async () => null,
      all: async () => ({ results: [] }),
    }),
  }),
  batch: async () => undefined,
};
const memoryKv = new Map<string, string>();
const kv = {
  get: async (key: string) => memoryKv.get(key) ?? null,
  put: async (key: string, value: string) => void memoryKv.set(key, value),
};

function scorerResults(id: string): { referenceText: string; results: ScorerResult[] } {
  const fixture = getFixture(id);
  const saved = loadFixtureResponses(id);
  const text = fixture.referenceText;

  const deepgram = parseDeepgramResponse(saved.deepgram);
  const dg = deepgramMetrics(deepgram, text);
  const azure = azureMetrics(
    combineChunkResults(
      saved.azure.map((chunk) => ({
        chunk: { ...chunk, wordCount: referenceWords(chunk.referenceText).length },
        result: parseAzureResponse(chunk.response),
      })),
    ),
  );
  const candidates = candidateWords(text, deepgram.words, azure.words);
  const dgWords = compareDeepgram(text, deepgram.words);
  const azWords = compareAzure(text, azure.words);
  return {
    referenceText: text,
    results: [
      {
        scorer: "deepgram",
        metrics: { wcpm: dg.wcpm, accuracy: dg.accuracy, fluency: dg.fluency },
        transcript: dg.transcript,
        candidates,
        skipped: dgWords.skipped,
        added: dgWords.added,
      },
      {
        scorer: "azure",
        metrics: {
          wcpm: azure.wcpm,
          accuracy: azure.accuracy,
          fluency: azure.fluency,
          completeness: azure.completeness,
        },
        transcript: azure.words
          .filter((w) => w.errorType !== "Omission")
          .map((w) => w.word)
          .join(" "),
        candidates,
        skipped: azWords.skipped,
        added: azWords.added,
      },
    ],
  };
}

async function main() {
  const devVars = join(ROOT, ".dev.vars");
  if (existsSync(devVars)) process.loadEnvFile(devVars);
  const geminiApiKey = process.env.GEMINI_API_KEY;
  const langsmithKey = process.env.LANGSMITH_API_KEY;
  if (!geminiApiKey || !langsmithKey) {
    console.error("GEMINI_API_KEY and LANGSMITH_API_KEY must be set (environment or .dev.vars).");
    process.exitCode = 1;
    return;
  }
  const langsmith = {
    apiKey: langsmithKey,
    project: process.env.LANGSMITH_PROJECT ?? "read-ai-local",
    feedbackPromptId: process.env.LANGSMITH_FEEDBACK_PROMPT_ID ?? "read-ai-feedback",
  };

  const lines = [
    "# T3.5 feedback samples",
    "",
    `Made by \`npm run feedback:check\` on ${new Date().toISOString().slice(0, 10)} with \`${GEMINI_MODEL}\`, prompt \`${langsmith.feedbackPromptId}\`, from the synthetic fixtures (no participant data). For the manual tone review: encouraging, specific, at most 3 sentences.`,
    "",
  ];
  let valid = 0;
  let total = 0;
  for (const [n, id] of FIXTURE_IDS.entries()) {
    if (n > 0 && PAUSE_MS > 0) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    const fixture = getFixture(id);
    const test = SEED_TESTS.find((t) => t.id === fixture.testId);
    if (!test) throw new Error(`unknown test ${fixture.testId}`);
    const count = fixture.sentenceCount;
    const { referenceText, results } = scorerResults(id);
    const started = Date.now();
    const feedback = await generateFeedback(
      { db: noDb, kv, geminiApiKey, langsmith },
      {
        attemptId: `check-${id}`,
        participantId: "fixture",
        testId: test.id,
        stepNumber: fixtureStepNumber(fixture) ?? 0,
      },
      {
        expectedSentences: test.sentences.slice(0, count).map((content, i) => ({
          id: sentenceId(test.id, i + 1),
          content,
          sequenceNumber: i + 1,
        })),
        thresholds: {
          wcpm: test.fluencyThreshold,
          accuracy: test.accuracyThreshold,
          fluency: test.fluencyScoreThreshold,
        },
      },
      results,
    );
    const ms = Date.now() - started;

    lines.push(`## ${id}: ${fixture.purpose}`, "", `> ${referenceText}`, "");
    for (const [i, f] of feedback.entries()) {
      total++;
      if (f.source === "gemini") valid++;
      const m = results[i].metrics;
      lines.push(
        `**${f.scorer}** (${f.source}; WCPM ${m.wcpm}, accuracy ${Math.round(m.accuracy)}, fluency ${Math.round(m.fluency)})`,
        "",
        f.feedback,
        "",
        `Highlight: ${f.highlightedWords.join(", ") || "(none)"}`,
        "",
      );
    }
    console.log(
      `${id.padEnd(22)} ${feedback.map((f) => `${f.scorer} ${f.source}`).join(", ")}  ${ms} ms  prompt ${feedback[0]?.promptCommit.slice(0, 8)}`,
    );
  }
  mkdirSync(join(ROOT, "docs", "reviews"), { recursive: true });
  writeFileSync(OUT, `${lines.join("\n").trimEnd()}\n`);
  console.log(`${valid} of ${total} from Gemini; samples in docs/reviews/T3.5-feedback-samples.md`);
  readFileSync(OUT); // fail loudly if it was not written
}

main().catch((error: unknown) => {
  console.error(`Feedback check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
