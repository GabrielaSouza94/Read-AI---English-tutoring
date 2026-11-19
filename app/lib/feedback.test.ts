import { describe, expect, it } from "vitest";

import {
  cleanHighlights,
  FALLBACK_MESSAGES,
  fallbackFeedback,
  parseFeedbackOutput,
  type ScorerResult,
  validateFeedbackOutput,
} from "./feedback";
import { geminiRequest } from "./gemini";
import { FEEDBACK_OUTPUT_SCHEMA } from "./prompts";

const VALID = {
  listOfWordsToHighlight: ["raining", "umbrella"],
  feedback: "You read at a steady pace. Practise raining and umbrella.",
  wordsSkipped: [],
  wordsAdded: ["umbrellas"],
};

describe("validateFeedbackOutput (T3.5)", () => {
  it("accepts valid output", () => {
    expect(validateFeedbackOutput(VALID)).toEqual(VALID);
  });

  it.each(["listOfWordsToHighlight", "feedback", "wordsSkipped", "wordsAdded"])(
    "rejects output without %s",
    (field) => {
      const rest = Object.fromEntries(Object.entries(VALID).filter(([key]) => key !== field));
      expect(validateFeedbackOutput(rest)).toBeNull();
    },
  );

  it.each([
    ["a number in a word list", { ...VALID, wordsAdded: [3] }],
    ["feedback that is not a string", { ...VALID, feedback: ["Good"] }],
    ["empty feedback", { ...VALID, feedback: "  " }],
    ["very long feedback", { ...VALID, feedback: "a".repeat(1001) }],
    ["an extra field", { ...VALID, score: 90 }],
    ["an array", [VALID]],
    ["null", null],
  ])("rejects %s", (_, value) => {
    expect(validateFeedbackOutput(value)).toBeNull();
  });

  it("parses JSON text, and rejects text that is not JSON", () => {
    expect(parseFeedbackOutput(JSON.stringify(VALID))).toEqual(VALID);
    expect(parseFeedbackOutput("Here is your feedback: ...")).toBeNull();
  });
});

const TEXT = "Today it is raining, so she brings her blue umbrella.";

describe("cleanHighlights (T3.5)", () => {
  it("keeps words of the text only, once each, without punctuation", () => {
    expect(cleanHighlights(["raining,", "Raining", "umbrellas", "umbrella."], TEXT)).toEqual([
      "raining",
      "umbrella",
    ]);
  });

  it("keeps at most 8 words", () => {
    const words = TEXT.split(" ");
    expect(cleanHighlights(words, TEXT)).toHaveLength(8);
  });
});

const RESULT: ScorerResult = {
  scorer: "azure",
  metrics: { wcpm: 50, accuracy: 80, fluency: 60, completeness: 90 },
  transcript: "today it is raining so she brings her umbrella",
  candidates: [
    { index: 3, word: "raining," },
    { index: 9, word: "umbrella." },
  ],
  skipped: [{ index: 8, word: "blue" }],
  added: [],
};

describe("fallbackFeedback (T3.5)", () => {
  it("uses the T3.4 candidates and a generic encouraging message", () => {
    expect(fallbackFeedback(RESULT, TEXT, "abc123")).toEqual({
      scorer: "azure",
      source: "fallback",
      feedback: FALLBACK_MESSAGES.withWords,
      highlightedWords: ["raining", "umbrella"],
      wordsSkipped: ["blue"],
      wordsAdded: [],
      raw: null,
      promptCommit: "abc123",
    });
  });

  it("has a message for a reading with no problem words", () => {
    expect(fallbackFeedback({ ...RESULT, candidates: [] }, TEXT, "x").feedback).toBe(
      FALLBACK_MESSAGES.noWords,
    );
  });
});

describe("geminiRequest (T3.5)", () => {
  it("sends the system message as the instruction and asks for schema JSON", () => {
    const body = geminiRequest(
      [
        { role: "system", content: "Be kind." },
        { role: "user", content: "Text and scores" },
      ],
      FEEDBACK_OUTPUT_SCHEMA,
    );
    expect(body).toMatchObject({
      systemInstruction: { parts: [{ text: "Be kind." }] },
      contents: [{ role: "user", parts: [{ text: "Text and scores" }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: FEEDBACK_OUTPUT_SCHEMA,
      },
    });
  });
});
