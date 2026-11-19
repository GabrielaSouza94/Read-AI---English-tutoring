import { describe, expect, it } from "vitest";

import { wordSimilarity, referenceWords } from "./align";
import {
  DEEPGRAM_LISTEN_URL,
  deepgramMetrics,
  type DeepgramResult,
  type SpokenWord,
} from "./deepgram";

const REFERENCE = "One two three four five six seven eight nine ten.";

/** Words one second apart, each 0.5 s long, from `start`. */
function heard(text: string, confidences: number[], start = 0): DeepgramResult {
  const words: SpokenWord[] = text.split(" ").map((word, i) => ({
    word,
    start: start + i,
    end: start + i + 0.5,
    confidence: confidences[i],
  }));
  return { transcript: text, words, durationSec: start + words.length };
}

describe("wordSimilarity (T3.2)", () => {
  const ref = referenceWords(REFERENCE);

  it("identical text gives 1, ignoring case and punctuation", () => {
    expect(wordSimilarity(ref, "one two three four five six seven eight nine ten".split(" "))).toBe(
      1,
    );
  });

  it("one skipped word of 10 gives 0.9", () => {
    expect(wordSimilarity(ref, "one two three four six seven eight nine ten".split(" "))).toBe(0.9);
  });

  it("an empty transcript gives 0", () => {
    expect(wordSimilarity(ref, [])).toBe(0);
  });

  it("is floored at 0 when the edit distance exceeds the reference", () => {
    expect(wordSimilarity(["one", "two"], "a b c d e".split(" "))).toBe(0);
    expect(wordSimilarity([], ["one"])).toBe(0);
  });
});

describe("deepgramMetrics (T3.2)", () => {
  it("matches hand-calculated values", () => {
    // 9 words (four skipped), five at 0.9 and four at 0.7: mean 7.3 / 9 = 0.8111.
    // Speech 0 s to 8.5 s; five words ≥ 0.75 → 5 / 8.5 × 60 = 35.3.
    // Similarity 1 − 1/10 = 0.9; fluency 0.8111 × 0.8111 × 0.9 × 100 = 59.2.
    const result = heard(
      "one two three five six seven eight nine ten",
      [0.9, 0.9, 0.9, 0.9, 0.9, 0.7, 0.7, 0.7, 0.7],
    );
    const metrics = deepgramMetrics(result, REFERENCE);
    expect(metrics).toMatchObject({ accuracy: 81, wcpm: 35, fluency: 59, similarity: 0.9 });
    expect(metrics.meanConfidence).toBeCloseTo(0.8111, 4);
    expect(metrics.speechSec).toBe(8.5);
  });

  it("measures speech from the first word, not from the start of the recording", () => {
    const early = deepgramMetrics(heard("one two", [1, 1]), "One two.");
    const late = deepgramMetrics(heard("one two", [1, 1], 5), "One two.");
    expect(late.wcpm).toBe(early.wcpm);
    expect(late.wcpm).toBe(80); // 2 words in 1.5 s
  });

  it("counts a word at exactly 0.75 confidence as correct", () => {
    expect(deepgramMetrics(heard("one two", [0.75, 0.74]), "One two.").wcpm).toBe(40);
  });

  it("gives zeros, not NaN, when nothing was heard", () => {
    const metrics = deepgramMetrics({ transcript: "", words: [], durationSec: 4 }, REFERENCE);
    expect(metrics).toMatchObject({
      accuracy: 0,
      wcpm: 0,
      fluency: 0,
      meanConfidence: 0,
      similarity: 0,
      speechSec: 0,
    });
  });

  it("calls nova-3 in US English with smart formatting, opted out of model training", () => {
    const url = new URL(DEEPGRAM_LISTEN_URL);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      model: "nova-3",
      language: "en-US",
      smart_format: "true",
      mip_opt_out: "true",
    });
  });
});
