/**
 * T3.6 acceptance: pass/fail and flags on the fixture table, from the saved provider responses
 * and each test's thresholds.
 */
import { describe, expect, it } from "vitest";

import { SEED_TESTS } from "../app/db/seed-data";
import { referenceWords } from "../app/lib/align";
import { azureMetrics, parseAzureResponse } from "../app/lib/azure";
import { combineChunkResults } from "../app/lib/azure-chunks";
import { deepgramMetrics, parseDeepgramResponse } from "../app/lib/deepgram";
import { decideAttempt } from "../app/lib/pass-rule";
import { getFixture, loadFixtureResponses } from "./fixtures/fixtures";

function decide(id: string) {
  const fixture = getFixture(id);
  const saved = loadFixtureResponses(id);
  const deepgram = deepgramMetrics(parseDeepgramResponse(saved.deepgram), fixture.referenceText);
  const azure = azureMetrics(
    combineChunkResults(
      saved.azure.map((chunk) => ({
        chunk: { ...chunk, wordCount: referenceWords(chunk.referenceText).length },
        result: parseAzureResponse(chunk.response),
      })),
    ),
  );
  const test = SEED_TESTS.find((t) => t.id === fixture.testId);
  if (!test) throw new Error(`unknown test ${fixture.testId}`);
  return decideAttempt(deepgram, azure, test);
}

describe("pass rule and flags on fixtures (T3.6 acceptance)", () => {
  it.each([
    // id, passed, flags
    ["t1-clean", true, []],
    ["t2-clean", true, []],
    ["t3-clean", true, []],
    ["t4-clean", true, []],
    ["t1-added-words", true, []],
    ["t1-mispronounced", true, []],
    ["t1-long", true, []],
    ["t1-slow", false, ["accuracy_gap", "wcpm_gap", "unreliable_input"]],
    ["t3-slow", false, ["accuracy_gap", "unreliable_input"]],
    ["t4-slow", false, ["accuracy_gap", "wcpm_gap", "unreliable_input"]],
    ["t1-silence", false, ["unreliable_input"]],
    ["t1-noise", false, ["accuracy_gap", "wcpm_gap", "unreliable_input"]],
    // Skipped sentence: best-of clears the thresholds, but neither scorer saw the whole text
    // (completeness 66 and 62, similarity 0.69 and 0.63), so it fails (decision 2026-11-09).
    ["t1-skipped-sentence", false, ["accuracy_gap", "verdict_split", "unreliable_input"]],
    ["t4-skipped-sentence", false, ["accuracy_gap", "unreliable_input"]],
    // 119 WCPM against a threshold of 120.
    ["t4-long", false, []],
  ] as const)("%s", (id, passed, flags) => {
    const decision = decide(id);
    expect(decision).toMatchObject({ passed, flags, providerError: null });
  });

  it("skipped sentences clear the thresholds on best-of alone; the read-in-full check fails them", () => {
    for (const id of ["t1-skipped-sentence", "t4-skipped-sentence"]) {
      const decision = decide(id);
      expect(decision.readInFull, id).toBe(false);
      expect(decision.passed, id).toBe(false);
    }
  });

  it("slow test 1: Azure completeness is low (62), but Deepgram heard every word, so it counts as read in full", () => {
    expect(decide("t1-slow")).toMatchObject({ readInFull: true, passed: false }); // fails on WCPM
  });

  it("noise: Azure's inflated WCPM wins best-of, but accuracy still fails the attempt", () => {
    const decision = decide("t1-noise");
    expect(decision.best.wcpm).toBe(230);
    expect(decision.passed).toBe(false);
  });
});
