/**
 * T3.4 acceptance: skipped and added words, and the candidate list, on the fixture responses.
 */
import { describe, expect, it } from "vitest";

import { referenceWords } from "../app/lib/align";
import { parseAzureResponse } from "../app/lib/azure";
import { combineChunkResults } from "../app/lib/azure-chunks";
import { parseDeepgramResponse } from "../app/lib/deepgram";
import { candidateWords, compareAzure, compareDeepgram } from "../app/lib/problem-words";
import { getFixture, loadFixtureResponses } from "./fixtures/fixtures";

function scorers(id: string) {
  const saved = loadFixtureResponses(id);
  const azure = combineChunkResults(
    saved.azure.map((chunk) => ({
      chunk: { ...chunk, wordCount: referenceWords(chunk.referenceText).length },
      result: parseAzureResponse(chunk.response),
    })),
  );
  return {
    text: getFixture(id).referenceText,
    deepgram: parseDeepgramResponse(saved.deepgram).words,
    azure: azure.words,
  };
}

// Step 3 of test 1 without sentence 2 ("Today it is raining, so she brings her blue umbrella.").
const SENTENCE_2 = Array.from({ length: 10 }, (_, i) => 8 + i);

describe("skipped and added words on fixtures (T3.4 acceptance)", () => {
  it("t1-clean: nothing skipped, nothing added, no candidates", () => {
    const { text, deepgram, azure } = scorers("t1-clean");
    expect(compareDeepgram(text, deepgram)).toMatchObject({ skipped: [], added: [] });
    expect(compareAzure(text, azure)).toMatchObject({ skipped: [], added: [] });
    expect(candidateWords(text, deepgram, azure)).toEqual([]);
  });

  it("t1-skipped-sentence: both scorers skip exactly sentence 2", () => {
    const { text, deepgram, azure } = scorers("t1-skipped-sentence");
    expect(compareDeepgram(text, deepgram).skipped.map((w) => w.index)).toEqual(SENTENCE_2);
    expect(compareAzure(text, azure).skipped.map((w) => w.index)).toEqual(SENTENCE_2);
    expect(compareDeepgram(text, deepgram).added).toEqual([]);
  });

  it("t1-added-words: Deepgram hears the three added words", () => {
    const { text, deepgram, azure } = scorers("t1-added-words");
    expect(compareDeepgram(text, deepgram)).toMatchObject({
      skipped: [],
      added: ["well", "really", "actually"],
      // Before "Maria"; after "takes"; after "it".
      addedAfter: [-1, 1, 9],
    });
    // Azure marks three insertions too, though it names them after nearby words.
    expect(compareAzure(text, azure)).toMatchObject({ skipped: [], added: ["every", "it", "she"] });
  });

  it("t4-slow: the homophone 'four' for 'For' is neither skipped nor added", () => {
    const { text, deepgram } = scorers("t4-slow");
    expect(compareDeepgram(text, deepgram)).toMatchObject({ skipped: [], added: [] });
  });

  it("t1-silence: Azure skipped every word", () => {
    const { text, azure } = scorers("t1-silence");
    expect(compareAzure(text, azure).skipped).toHaveLength(referenceWords(text).length);
  });
});

describe("candidate words on fixtures (T3.4 acceptance)", () => {
  it("t1-mispronounced: the mangled words, from either scorer, in text order", () => {
    const { text, deepgram, azure } = scorers("t1-mispronounced");
    // Deepgram: raining 0.68, umbrella 0.74. Azure: morning and umbrella mispronounced, raining 65.
    expect(candidateWords(text, deepgram, azure)).toEqual([
      { index: 7, word: "morning." },
      { index: 11, word: "raining," },
      { index: 17, word: "umbrella." },
    ]);
  });

  it("t1-skipped-sentence: the skipped sentence and the one mispronounced word", () => {
    const { text, deepgram, azure } = scorers("t1-skipped-sentence");
    expect(candidateWords(text, deepgram, azure).map((w) => w.index)).toEqual([...SENTENCE_2, 21]);
  });

  it("long reads: candidates come back in text order across chunks", () => {
    for (const id of ["t1-long", "t4-long"]) {
      const { text, deepgram, azure } = scorers(id);
      const indexes = candidateWords(text, deepgram, azure).map((w) => w.index);
      expect(indexes, id).toEqual([...new Set(indexes)].sort((a, b) => a - b));
    }
  });
});
