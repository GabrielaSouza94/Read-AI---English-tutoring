/**
 * T3.3 acceptance: Azure metrics on the saved fixture responses match values worked out by hand
 * (a separate script over the same JSON), long reads combine their chunks, and the same short
 * audio scored whole and in two chunks agrees within 5 points.
 */
import { describe, expect, it } from "vitest";

import { referenceWords } from "../app/lib/align";
import { azureMetrics, parseAzureResponse } from "../app/lib/azure";
import { combineChunkResults } from "../app/lib/azure-chunks";
import { loadFixtureResponses, type SavedAzureChunk } from "./fixtures/fixtures";

const combined = (chunks: SavedAzureChunk[]) =>
  azureMetrics(
    combineChunkResults(
      chunks.map((saved) => ({
        chunk: { ...saved, wordCount: referenceWords(saved.referenceText).length },
        result: parseAzureResponse(saved.response),
      })),
    ),
  );

const metricsOf = (id: string) => combined(loadFixtureResponses(id).azure);

describe("Azure metrics on fixtures (T3.3 acceptance)", () => {
  it.each([
    // id, accuracy, fluency, completeness, wcpm, omissions, insertions, mispronunciations
    ["t1-clean", 96, 96, 100, 182, 0, 0, 0],
    ["t1-slow", 63, 72, 62, 24, 0, 0, 3],
    ["t1-skipped-sentence", 65, 95, 66, 179, 10, 0, 1],
    ["t1-added-words", 94, 85, 100, 160, 0, 3, 0],
    ["t1-mispronounced", 87, 96, 89, 157, 0, 0, 2],
    ["t1-silence", 0, 0, 0, 0, 8, 0, 0],
  ] as const)("%s", (id, accuracy, fluency, completeness, wcpm, omissions, insertions, mis) => {
    expect(metricsOf(id)).toMatchObject({
      accuracy,
      fluency,
      completeness,
      wcpm,
      omissions,
      insertions,
      mispronunciations: mis,
    });
  });

  it.each([
    // id, chunks, accuracy, fluency, completeness, wcpm (weighted by reference word count)
    ["t1-long", 2, 92.25, 92.25, 94.76, 95],
    ["t4-long", 3, 97, 95.75, 99.13, 113],
  ] as const)("%s combines its chunks", (id, chunks, accuracy, fluency, completeness, wcpm) => {
    const saved = loadFixtureResponses(id).azure;
    expect(saved).toHaveLength(chunks);
    const metrics = combined(saved);
    expect(metrics.accuracy).toBeCloseTo(accuracy, 1);
    expect(metrics.fluency).toBeCloseTo(fluency, 1);
    expect(metrics.completeness).toBeCloseTo(completeness, 1);
    expect(metrics.wcpm).toBe(wcpm);
    expect(metrics.recognitionStatus).toBe("Success");
  });

  it.each(["t3-clean", "t4-clean"])("%s: two chunks agree with one call within 5 points", (id) => {
    const saved = loadFixtureResponses(id);
    expect(saved.azure).toHaveLength(1);
    expect(saved.azureSplit).toHaveLength(2);
    const whole = combined(saved.azure);
    const split = combined(saved.azureSplit ?? []);
    for (const key of ["accuracy", "fluency", "completeness"] as const) {
      expect(Math.abs(split[key] - whole[key]), key).toBeLessThanOrEqual(5);
    }
  });

  it("finds the skipped sentence and the mispronounced words that Deepgram missed", () => {
    expect(metricsOf("t1-skipped-sentence").omissions).toBe(10); // sentence 2 has 10 words
    expect(
      metricsOf("t1-mispronounced")
        .words.filter((w) => w.errorType === "Mispronunciation")
        .map((w) => w.word),
    ).toEqual(["morning", "umbrella"]);
  });
});
