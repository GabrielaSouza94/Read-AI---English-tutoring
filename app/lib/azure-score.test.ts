import { describe, expect, it } from "vitest";

import { referenceWords } from "./align";
import { type AzureResult, azureMetrics } from "./azure";
import { planAzureChunks } from "./azure-score";
import type { SpokenWord } from "./deepgram";

const word = (
  text: string,
  errorType: string,
  offsetSec: number,
  durationSec = 0.4,
): AzureResult["words"][number] => ({
  word: text,
  accuracy: 90,
  errorType,
  offsetSec,
  durationSec,
});

const result = (words: AzureResult["words"]): AzureResult => ({
  accuracy: 80,
  fluency: 70,
  completeness: 75,
  pronunciation: 76,
  prosody: null,
  words,
  recognitionStatus: "Success",
});

describe("azureMetrics (T3.3)", () => {
  it("counts miscues and WCPM from ErrorType None over the spoken span", () => {
    // Spoken span 1.0 s to 5.4 s = 4.4 s; three None words → 3 / 4.4 × 60 = 40.9.
    // The omission has no offset and must not stretch the span back to 0.
    const metrics = azureMetrics(
      result([
        word("one", "None", 1),
        word("two", "Mispronunciation", 2),
        word("three", "Omission", 0, 0),
        word("well", "Insertion", 3),
        word("four", "None", 4),
        word("five", "None", 5),
      ]),
    );
    expect(metrics).toMatchObject({
      wcpm: 41,
      omissions: 1,
      insertions: 1,
      mispronunciations: 1,
      accuracy: 80,
      fluency: 70,
      completeness: 75,
    });
    expect(metrics.speechSec).toBeCloseTo(4.4, 10);
  });

  it("gives WCPM 0 when every word was omitted (silence)", () => {
    const metrics = azureMetrics(result([word("one", "Omission", 0, 0)]));
    expect(metrics).toMatchObject({ wcpm: 0, speechSec: 0, omissions: 1 });
  });
});

const TEN_WORDS = "One two three four five six seven eight nine ten.";

/** A read at 0.6 s per word with a 1.2 s pause after each sentence, starting at 0.5 s. */
function read(sentences: string[]): { spoken: SpokenWord[]; durationSec: number } {
  const spoken: SpokenWord[] = [];
  let at = 0.5;
  for (const sentence of sentences) {
    for (const w of referenceWords(sentence)) {
      spoken.push({
        word: w.toLowerCase().replace(/\W/g, ""),
        start: at,
        end: at + 0.5,
        confidence: 1,
      });
      at += 0.6;
    }
    at += 1.2;
  }
  return { spoken, durationSec: at };
}

describe("planAzureChunks (T3.3)", () => {
  it("sends a step of 25 s or less as one call against the whole text", () => {
    const chunks = planAzureChunks(["Hello there.", "Bye now."], null, 24.9);
    expect(chunks).toEqual([
      { startSec: 0, endSec: 24.9, referenceText: "Hello there. Bye now.", wordCount: 4 },
    ]);
  });

  it("splits a 90-second read into chunks of at most 25 s, cut between sentences", () => {
    const sentences = Array.from({ length: 12 }, () => TEN_WORDS); // 12 × 7.2 s ≈ 87 s
    const { spoken, durationSec } = read(sentences);
    expect(durationSec).toBeGreaterThan(85);
    const chunks = planAzureChunks(sentences, spoken, durationSec);

    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const chunk of chunks) {
      expect(chunk.endSec - chunk.startSec).toBeLessThanOrEqual(25);
      expect(chunk.wordCount % 10).toBe(0); // whole sentences only
    }
    expect(chunks.map((c) => c.referenceText).join(" ")).toBe(sentences.join(" "));
    expect(chunks[0].startSec).toBe(0);
    // Trailing silence is trimmed, but never the last word.
    expect(chunks.at(-1)?.endSec).toBeGreaterThanOrEqual(spoken.at(-1)?.end ?? Infinity);
    expect(chunks.at(-1)?.endSec).toBeLessThanOrEqual(durationSec);
  });

  it("without Deepgram timings, still covers every word in chunks of at most 25 s", () => {
    const sentences = Array.from({ length: 12 }, () => TEN_WORDS);
    const chunks = planAzureChunks(sentences, null, 87);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.endSec - chunk.startSec).toBeLessThanOrEqual(25);
    expect(chunks.reduce((sum, c) => sum + c.wordCount, 0)).toBe(120);
  });
});
