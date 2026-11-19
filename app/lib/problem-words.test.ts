import { describe, expect, it } from "vitest";

import type { AzureWord } from "./azure";
import type { SpokenWord } from "./deepgram";
import { candidateWords, compareAzure, compareWords } from "./problem-words";

const TEXT = "The cat sat on the mat.";

describe("compareWords (T3.4)", () => {
  it("finds a skipped word", () => {
    expect(compareWords(TEXT, "the cat on the mat".split(" "))).toMatchObject({
      skipped: [{ index: 2, word: "sat" }],
      added: [],
    });
  });

  it("finds an added word", () => {
    expect(compareWords(TEXT, "the black cat sat on the mat".split(" "))).toMatchObject({
      skipped: [],
      added: ["black"],
    });
  });

  it("a repeated word is one added word, and the text word still counts as read", () => {
    const result = compareWords(TEXT, "the cat sat sat on the mat".split(" "));
    expect(result.skipped).toEqual([]);
    expect(result.added).toEqual(["sat"]);
    expect(result.aligned.every((at) => at !== null)).toBe(true);
  });

  it("reordered words are misread, not counted as read in place", () => {
    expect(compareWords(TEXT, "the cat on sat the mat".split(" "))).toMatchObject({
      skipped: [],
      added: [],
      misread: [
        { index: 2, word: "sat", heard: "on" },
        { index: 3, word: "on", heard: "sat" },
      ],
    });
  });

  it("ignores case and punctuation, keeps contractions", () => {
    expect(compareWords("Don't stop, Ana!", ["don't", "stop", "ana"]).skipped).toEqual([]);
    expect(compareWords("Don't stop.", ["dont", "stop"]).aligned).toEqual([0, 1]); // misread, not skipped
  });

  it("a homophone is a misread word, neither skipped nor added", () => {
    const result = compareWords("For centuries.", ["four", "centuries"]);
    expect(result).toMatchObject({
      skipped: [],
      added: [],
      misread: [{ index: 0, word: "For", heard: "four" }],
      aligned: [0, 1],
    });
  });
});

const azureWord = (word: string, errorType = "None", accuracy = 95): AzureWord => ({
  word,
  errorType,
  accuracy,
  offsetSec: 0,
  durationSec: 0.3,
});

describe("compareAzure (T3.3/T3.4)", () => {
  it("uses Azure's own Omission and Insertion labels", () => {
    const result = compareAzure(TEXT, [
      azureWord("the"),
      azureWord("cat"),
      azureWord("sat", "Omission", 0),
      azureWord("down", "Insertion"),
      azureWord("on"),
      azureWord("the"),
      azureWord("mat"),
    ]);
    expect(result.skipped).toEqual([{ index: 2, word: "sat" }]);
    expect(result.added).toEqual(["down"]);
    expect(result.aligned).toEqual([0, 1, 2, 4, 5, 6]); // positions in Azure's word list
  });

  it("no words (silence) means every word was skipped", () => {
    expect(compareAzure("Hello there.", []).skipped).toEqual([
      { index: 0, word: "Hello" },
      { index: 1, word: "there." },
    ]);
  });
});

const deepgramWord = (word: string, confidence = 0.95): SpokenWord => ({
  word,
  confidence,
  start: 0,
  end: 0.3,
});

describe("candidateWords (T3.4)", () => {
  const deepgram = [
    deepgramWord("the"),
    deepgramWord("cat", 0.6), // low confidence → index 1
    deepgramWord("sat"),
    deepgramWord("on"),
    deepgramWord("the"),
    deepgramWord("mat", 0.74), // just under 0.75 → index 5
  ];
  const azure = [
    azureWord("the"),
    azureWord("cat", "Mispronunciation", 40), // also flagged by Deepgram → once
    azureWord("sat", "None", 69), // accuracy under 70 → index 2
    azureWord("on", "Omission", 0), // → index 3
    azureWord("the", "None", 70), // exactly 70 → not flagged
    azureWord("mat"),
  ];

  it("is the union of both scorers, deduplicated, in text order", () => {
    expect(candidateWords(TEXT, deepgram, azure)).toEqual([
      { index: 1, word: "cat" },
      { index: 2, word: "sat" },
      { index: 3, word: "on" },
      { index: 5, word: "mat." },
    ]);
  });

  it("a word fails if either scorer flags it", () => {
    expect(candidateWords(TEXT, deepgram, null).map((w) => w.index)).toEqual([1, 5]);
    expect(candidateWords(TEXT, null, azure).map((w) => w.index)).toEqual([1, 2, 3]);
  });

  it("marks the right occurrence of a repeated word", () => {
    const second = [
      ...azure.slice(0, 4),
      azureWord("the", "Mispronunciation", 30),
      azureWord("mat"),
    ];
    expect(candidateWords(TEXT, null, second)).toContainEqual({ index: 4, word: "the" });
    expect(candidateWords(TEXT, null, second)).not.toContainEqual({ index: 0, word: "The" });
  });

  it("ignores a low-confidence word that is not in the text", () => {
    const extra = [...deepgram.slice(0, 2), deepgramWord("um", 0.2), ...deepgram.slice(2)];
    expect(candidateWords(TEXT, extra, null).map((w) => w.index)).toEqual([1, 5]);
  });

  it("is empty when both scorers failed", () => {
    expect(candidateWords(TEXT, null, null)).toEqual([]);
  });
});
