/**
 * T6.1: the stories follow the TRD §4.6 content rules, and the seed holds the approved texts from
 * TRD §4.6 word for word. Here rather than in app/db, because it reads the TRD from disk.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SEED_TESTS } from "../app/db/seed-data";
import { buildSteps } from "../app/lib/steps";

const NUMBER_WORDS = new Set(
  (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen " +
    "sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety " +
    "hundred thousand million billion first second third fourth fifth sixth seventh eighth ninth " +
    "tenth half dozen once twice"
  ).split(" "),
);
const MAX_WORDS = 140; // under 2 minutes at 70 WCPM (TRD §4.6)

/**
 * The TRD §4.6 content rules a machine can check (T6.1). "Common first names only" is for the
 * owner's approval. Number words are out because Deepgram's smart formatting may write "3" for
 * "three", and the reference text would then not match.
 */
function contentProblems(sentences: string[]): string[] {
  const problems: string[] = [];
  if (sentences.length < 5 || sentences.length > 7) {
    problems.push(`${sentences.length} sentences; use 5 to 7`);
  }
  sentences.forEach((sentence, i) => {
    if (/\d/.test(sentence)) problems.push(`sentence ${i + 1} has a digit: "${sentence}"`);
    for (const word of sentence.toLowerCase().match(/[a-z]+/g) ?? []) {
      if (NUMBER_WORDS.has(word)) problems.push(`sentence ${i + 1} has the number word "${word}"`);
    }
    if (!/[.?!]$/.test(sentence)) {
      problems.push(`sentence ${i + 1} does not end with ".", "?" or "!"`);
    }
  });
  const words = sentences.join(" ").split(/\s+/).length;
  if (words > MAX_WORDS) {
    problems.push(`${words} words; at most ${MAX_WORDS} (under 2 minutes at 70 WCPM)`);
  }
  const parts = buildSteps(sentences.map((_, i) => i + 1));
  if (parts.length !== 3 || parts.some((p) => p.sentenceIds.length > 3)) {
    problems.push("the 3 parts must have 1 to 3 sentences each");
  }
  return problems;
}

/** The sentences of one story as the TRD lists them under "**Test N · Title (Level)**". */
function trdStory(testId: number): string[] {
  const trd = readFileSync(
    join(import.meta.dirname, "..", "Product materials", "technical-requirements.md"),
    "utf8",
  );
  const start = trd.indexOf(`**Test ${testId} · `);
  if (start < 0) return [];
  // The heading, a blank line, then the numbered sentences up to the next blank line.
  const block = trd.slice(start).split(/\r?\n\r?\n/)[1] ?? "";
  return block
    .split(/\r?\n/)
    .map((line) => line.match(/^\d+\. (.+)$/)?.[1])
    .filter((line): line is string => line !== undefined);
}

describe("story content (T6.1)", () => {
  it.each(SEED_TESTS)("test $id follows the content rules (TRD §4.6, T6.1)", (test) => {
    expect(contentProblems(test.sentences)).toEqual([]);
  });

  it("the content check catches each broken rule", () => {
    const ok = ["Ana reads.", "Ben sings.", "Cleo runs.", "Dan hops.", "Eva naps."];
    expect(contentProblems(ok)).toEqual([]);
    expect(contentProblems(ok.slice(0, 4))).toContain("4 sentences; use 5 to 7");
    expect(contentProblems([...ok.slice(0, 4), "Eva has 3 cats."])).toContain(
      'sentence 5 has a digit: "Eva has 3 cats."',
    );
    expect(contentProblems([...ok.slice(0, 4), "Eva has one cat."])).toContain(
      'sentence 5 has the number word "one"',
    );
    expect(contentProblems([...ok.slice(0, 4), "Eva naps"])).toContain(
      'sentence 5 does not end with ".", "?" or "!"',
    );
    expect(contentProblems([...ok.slice(0, 4), `Eva ${"naps ".repeat(140)}now.`])).toContain(
      "150 words; at most 140 (under 2 minutes at 70 WCPM)",
    );
  });

  it("the seeded stories are the approved texts in TRD §4.6, word for word", () => {
    for (const test of SEED_TESTS) {
      expect(trdStory(test.id), `test ${test.id}`).toEqual(test.sentences);
    }
  });
});
