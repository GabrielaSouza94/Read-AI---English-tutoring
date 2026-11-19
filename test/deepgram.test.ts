/**
 * T3.2 acceptance: the Deepgram metrics on the saved fixture responses match values worked out
 * by hand (a separate script over the same JSON, outside this code).
 */
import { describe, expect, it } from "vitest";

import { deepgramMetrics, parseDeepgramResponse } from "../app/lib/deepgram";
import { getFixture, loadFixtureResponses } from "./fixtures/fixtures";

const metricsOf = (id: string) =>
  deepgramMetrics(
    parseDeepgramResponse(loadFixtureResponses(id).deepgram),
    getFixture(id).referenceText,
  );

describe("Deepgram metrics on fixtures (T3.2 acceptance)", () => {
  it.each([
    // id, accuracy, wcpm, fluency, similarity
    ["t1-clean", 98, 188, 97, 1],
    ["t1-slow", 99, 41, 99, 1],
    ["t1-skipped-sentence", 100, 192, 69, 0.6875],
    ["t1-added-words", 99, 166, 82, 15 / 18],
    ["t4-slow", 97, 35, 88, 0.9375], // "Four centuries" for "For centuries"
    ["t4-long", 99, 114, 98, 1],
  ] as const)("%s", (id, accuracy, wcpm, fluency, similarity) => {
    const metrics = metricsOf(id);
    expect(metrics).toMatchObject({ accuracy, wcpm, fluency });
    expect(metrics.similarity).toBeCloseTo(similarity, 10);
  });

  it("slow reads fail every test's WCPM threshold; clean reads pass it", () => {
    expect(metricsOf("t1-slow").wcpm).toBeLessThan(60);
    expect(metricsOf("t4-slow").wcpm).toBeLessThan(60);
    expect(metricsOf("t1-clean").wcpm).toBeGreaterThan(100);
  });

  it("silence and loud noise give zeros", () => {
    for (const id of ["t1-silence", "t1-noise", "t4-silence", "t4-noise"]) {
      expect(metricsOf(id), id).toMatchObject({ accuracy: 0, wcpm: 0, fluency: 0 });
    }
  });

  it("Deepgram hears mispronounced words as the right ones (Azure must catch them)", () => {
    expect(metricsOf("t1-mispronounced").similarity).toBe(1);
  });
});
