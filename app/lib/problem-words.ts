/**
 * Skipped and added words, and problem-word candidates (T3.4; BR-07, TR-07). Each scorer's words
 * are aligned with the step's text (normalised: lower case, punctuation stripped, contractions
 * kept). A word is a candidate when either scorer flags it: Deepgram confidence below 0.75, or
 * Azure Mispronunciation, Omission or word accuracy below 70. A substitution (a homophone such as
 * "four" for "for") is neither skipped nor added; it is a candidate only if a scorer flags it.
 */
import { alignWords, referenceWords } from "./align";
import type { AzureWord } from "./azure";
import { type SpokenWord, WCPM_MIN_CONFIDENCE } from "./deepgram";

export const AZURE_MIN_WORD_ACCURACY = 70;

/** A word of the step's text: its position among the text's words, and how it is written. */
export type TextWord = { index: number; word: string };

export type WordComparison = {
  skipped: TextWord[];
  /** Words heard that are not in the text, in the order they were said. */
  added: string[];
  /** For each added word, the text position of the word it follows (-1: before the first). */
  addedAfter: number[];
  /** Text words heard as another word: a homophone, a misreading, or two swapped words. */
  misread: (TextWord & { heard: string })[];
  /** For each word of the text, the index of the scorer word aligned to it, or null if skipped. */
  aligned: (number | null)[];
};

/** Aligns `heard` with the text's words. */
export function compareWords(referenceText: string, heard: string[]): WordComparison {
  const reference = referenceWords(referenceText);
  const aligned: (number | null)[] = reference.map(() => null);
  const skipped: TextWord[] = [];
  const added: string[] = [];
  const addedAfter: number[] = [];
  const misread: WordComparison["misread"] = [];
  let lastRef = -1;
  for (const op of alignWords(reference, heard)) {
    if (op.op !== "insertion") lastRef = op.ref;
    if (op.op === "omission") skipped.push({ index: op.ref, word: reference[op.ref] });
    else if (op.op === "insertion") {
      added.push(heard[op.spoken]);
      addedAfter.push(lastRef);
    } else {
      aligned[op.ref] = op.spoken;
      if (op.op === "substitution") {
        misread.push({ index: op.ref, word: reference[op.ref], heard: heard[op.spoken] });
      }
    }
  }
  return { skipped, added, addedAfter, misread, aligned };
}

export function compareDeepgram(referenceText: string, words: SpokenWord[]): WordComparison {
  return compareWords(
    referenceText,
    words.map((w) => w.word),
  );
}

/**
 * Azure has already lined its words up with the text: every word but an Insertion is a text word,
 * in order. Aligning those with the text gives their positions even when Azure returned no words
 * (silence: everything skipped). Added words are Azure's own Insertions.
 */
export function compareAzure(referenceText: string, words: AzureWord[]): WordComparison {
  const reference = referenceWords(referenceText);
  const textPositions = words.flatMap((w, i) => (w.errorType === "Insertion" ? [] : [i]));
  const { aligned: byText, misread } = compareWords(
    referenceText,
    textPositions.map((i) => words[i].word),
  );
  const aligned = byText.map((at) => (at === null ? null : textPositions[at]));
  const skipped = reference.flatMap((word, index) => {
    const at = aligned[index];
    return at === null || words[at].errorType === "Omission" ? [{ index, word }] : [];
  });
  // An Insertion follows the text word aligned to the nearest earlier non-insertion word.
  const refOf = new Map(aligned.flatMap((at, index) => (at === null ? [] : [[at, index]])));
  const addedAfter: number[] = [];
  let lastRef = -1;
  words.forEach((w, i) => {
    if (w.errorType === "Insertion") addedAfter.push(lastRef);
    else lastRef = refOf.get(i) ?? lastRef;
  });
  return {
    skipped,
    added: words.filter((w) => w.errorType === "Insertion").map((w) => w.word),
    addedAfter,
    misread,
    aligned,
  };
}

/**
 * The words to practise: the union of what either scorer flags, deduplicated, in text order.
 * Pass null for a scorer that failed.
 */
export function candidateWords(
  referenceText: string,
  deepgram: SpokenWord[] | null,
  azure: AzureWord[] | null,
): TextWord[] {
  const reference = referenceWords(referenceText);
  const flagged = new Set<number>();

  if (deepgram) {
    const { aligned } = compareDeepgram(referenceText, deepgram);
    aligned.forEach((at, index) => {
      if (at !== null && deepgram[at].confidence < WCPM_MIN_CONFIDENCE) flagged.add(index);
    });
  }
  if (azure) {
    const { aligned, skipped } = compareAzure(referenceText, azure);
    for (const word of skipped) flagged.add(word.index);
    aligned.forEach((at, index) => {
      if (at === null) return;
      const word = azure[at];
      if (word.errorType === "Mispronunciation" || word.accuracy < AZURE_MIN_WORD_ACCURACY) {
        flagged.add(index);
      }
    });
  }
  return [...flagged].sort((a, b) => a - b).map((index) => ({ index, word: reference[index] }));
}
