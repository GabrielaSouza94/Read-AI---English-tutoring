/**
 * T3.6: a scored attempt is saved to `attempts`, `attempt_step` (one row per sentence) and
 * `attempt_stt` in one batch: all rows or none.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { SEED_TESTS, sentenceId } from "../app/db/seed-data";
import { referenceWords } from "../app/lib/align";
import {
  type AttemptRecord,
  highlightPositions,
  saveAttempt,
  wordsBySentence,
} from "../app/lib/attempt-store";
import { azureMetrics, parseAzureResponse } from "../app/lib/azure";
import { combineChunkResults } from "../app/lib/azure-chunks";
import { deepgramMetrics, parseDeepgramResponse } from "../app/lib/deepgram";
import { fallbackFeedback } from "../app/lib/feedback";
import { decideAttempt } from "../app/lib/pass-rule";
import { candidateWords, compareDeepgram } from "../app/lib/problem-words";
import { applyMigrations, count, createTestDatabase, runStatements, type TestD1 } from "./d1";
import { getFixture, loadFixtureResponses } from "./fixtures/fixtures";

let db: TestD1;
let dispose: () => Promise<void>;

const PARTICIPANT = "participant-1";
const AT = new Date("2026-11-08T13:00:00Z");

beforeEach(async () => {
  ({ db, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
       VALUES (?1, 'Ana S.', 'K7Q2', 'browser-1', ?2, 'ip-hash', ?2, ?3)`,
    )
    .bind(PARTICIPANT, AT.getTime(), AT.getTime() + 90 * 86_400_000)
    .run();
});

afterEach(async () => {
  await dispose();
});

/** The skipped-sentence fixture (test 1, step 3) as a full attempt record. */
function record(id = "attempt-1"): AttemptRecord {
  const fixture = getFixture("t1-skipped-sentence");
  const test = SEED_TESTS[0];
  const sentences = test.sentences
    .slice(0, 3)
    .map((content, i) => ({ id: sentenceId(test.id, i + 1), content }));
  const saved = loadFixtureResponses(fixture.id);
  const deepgramResult = parseDeepgramResponse(saved.deepgram);
  const deepgram = deepgramMetrics(deepgramResult, fixture.referenceText);
  const azure = azureMetrics(
    combineChunkResults(
      saved.azure.map((chunk) => ({
        chunk: { ...chunk, wordCount: referenceWords(chunk.referenceText).length },
        result: parseAzureResponse(chunk.response),
      })),
    ),
  );
  const comparison = compareDeepgram(fixture.referenceText, deepgramResult.words);
  const candidates = candidateWords(fixture.referenceText, deepgramResult.words, azure.words);
  const scorer = (name: "deepgram" | "azure") => ({
    scorer: name,
    metrics: { wcpm: 0, accuracy: 0, fluency: 0 },
    transcript: "",
    candidates,
    skipped: comparison.skipped,
    added: comparison.added,
  });
  const feedback = {
    deepgram: fallbackFeedback(scorer("deepgram"), fixture.referenceText, "bundled"),
    azure: fallbackFeedback(scorer("azure"), fixture.referenceText, "bundled"),
  };
  const highlightedWords = feedback.azure.highlightedWords;
  return {
    id,
    participantId: PARTICIPANT,
    testId: test.id,
    sessionId: "run-1",
    stepNumber: 3,
    attemptNumber: 1,
    stepType: "progressive",
    paragraphReadNumber: null,
    deepgram,
    azure,
    feedback,
    decision: decideAttempt(deepgram, azure, test),
    highlightedWords,
    sentences: wordsBySentence(sentences, {
      ...comparison,
      highlighted: highlightPositions(sentences, highlightedWords),
    }),
    raw: { deepgram: saved.deepgram, azure: saved.azure.map((c) => c.response) },
    durationMs: 1234,
    createdAt: AT,
  };
}

const parse = (text: unknown) => JSON.parse(String(text)) as unknown;

describe("saveAttempt (T3.6)", () => {
  it("writes the attempt, one step row per sentence, and the raw responses", async () => {
    await saveAttempt(db, record());

    const attempt = await db
      .prepare("SELECT * FROM attempts WHERE id = 'attempt-1'")
      .first<Record<string, unknown>>();
    expect(attempt).toMatchObject({
      participant_id: PARTICIPANT,
      test_id: 1,
      step_number: 3,
      attempt_number: 1,
      deepgram_wcpm: 192,
      deepgram_accuracy: 100,
      azure_completeness: 66,
      passed: 0, // the skipped sentence fails the read-in-full check
      provider_error: null,
      duration_ms: 1234,
      created_at: AT.getTime(),
    });
    expect(parse(attempt?.flags)).toEqual(["accuracy_gap", "verdict_split", "unreliable_input"]);
    expect(parse(attempt?.azure_miscues)).toHaveLength(11); // 10 omissions, 1 mispronunciation

    const steps = await db
      .prepare(
        "SELECT sentence_id, step_type, words_skipped, words_added, words_highlighted FROM attempt_step WHERE attempt_id = 'attempt-1' ORDER BY sentence_id",
      )
      .all<Record<string, unknown>>();
    expect(steps.results.map((r) => [r.sentence_id, r.step_type])).toEqual([
      [101, "progressive"],
      [102, "progressive"],
      [103, "progressive"],
    ]);
    // Sentence 2 was skipped; its words are skipped and highlighted, the others are not.
    expect(steps.results.map((r) => parse(r.words_skipped))).toEqual([
      [],
      ["Today", "it", "is", "raining", "so", "she", "brings", "her", "blue", "umbrella"],
      [],
    ]);
    // Highlights are capped at 8 (T3.5): the first 8 skipped words, all in sentence 2.
    expect(steps.results.map((r) => parse(r.words_highlighted))).toEqual([
      [],
      ["Today", "it", "is", "raining", "so", "she", "brings", "her"],
      [],
    ]);

    const stt = await db
      .prepare("SELECT * FROM attempt_stt WHERE attempt_id = 'attempt-1'")
      .first<Record<string, unknown>>();
    expect(parse(stt?.raw_deepgram)).toEqual(loadFixtureResponses("t1-skipped-sentence").deepgram);
    expect(parse(stt?.raw_gemini)).toEqual({ deepgram: null, azure: null });
  });

  it("a D1 failure mid-write leaves no partial rows", async () => {
    // The last statement (attempt_stt) fails after attempts and attempt_step were sent.
    const failing: TestD1 = {
      prepare: (sql) =>
        db.prepare(
          sql.includes("INSERT INTO attempt_stt")
            ? sql.replace("attempt_stt", "no_such_table")
            : sql,
        ),
      batch: (statements) => db.batch(statements),
    };
    await expect(saveAttempt(failing, record())).rejects.toThrow();
    expect(await count(db, "attempts")).toBe(0);
    expect(await count(db, "attempt_step")).toBe(0);
    expect(await count(db, "attempt_stt")).toBe(0);
  });

  it("stores provider errors with null scores and no flags", async () => {
    const base = record("attempt-2");
    await saveAttempt(db, {
      ...base,
      azure: null,
      feedback: { ...base.feedback, azure: null },
      decision: decideAttempt(base.deepgram, null, SEED_TESTS[0]),
    });
    const attempt = await db
      .prepare(
        "SELECT azure_wcpm, azure_feedback, flags, provider_error FROM attempts WHERE id = 'attempt-2'",
      )
      .first<Record<string, unknown>>();
    expect(attempt).toMatchObject({
      azure_wcpm: null,
      azure_feedback: null,
      provider_error: "azure",
    });
    expect(parse(attempt?.flags)).toEqual([]);
  });
});

describe("wordsBySentence (T3.6)", () => {
  const sentences = [
    { id: 1, content: "One two." },
    { id: 2, content: "Three four." },
  ];

  it("puts each added word in the sentence of the word it follows", () => {
    const rows = wordsBySentence(sentences, {
      skipped: [{ index: 3, word: "four." }],
      added: ["well", "um"],
      addedAfter: [-1, 2],
      highlighted: [1],
    });
    expect(rows).toEqual([
      { sentenceId: 1, wordsSkipped: [], wordsAdded: ["well"], wordsHighlighted: ["two"] },
      { sentenceId: 2, wordsSkipped: ["four"], wordsAdded: ["um"], wordsHighlighted: [] },
    ]);
  });
});
