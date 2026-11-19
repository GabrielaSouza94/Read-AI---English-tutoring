import { describe, expect, it } from "vitest";

import { SEED_TESTS } from "../db/seed-data";
import { decideAttempt, type Scores, type TestRules } from "./pass-rule";

const RULES: TestRules = {
  fluencyThreshold: 60,
  accuracyThreshold: 85,
  fluencyScoreThreshold: 60,
  mismatchAccuracyGap: 15,
  mismatchWcpmPct: 25,
};

const dg = (scores: Scores, meanConfidence = 0.95, similarity = 1) => ({
  ...scores,
  meanConfidence,
  similarity,
});
const az = (scores: Scores, completeness = 95) => ({ ...scores, completeness });

describe("pass rule (T3.6) for all 4 tests", () => {
  describe.each(SEED_TESTS.map((t) => [`test ${t.id} (${t.cefr})`, t] as const))(
    "%s",
    (_, test) => {
      const at: Scores = {
        wcpm: test.fluencyThreshold,
        accuracy: test.accuracyThreshold,
        fluency: test.fluencyScoreThreshold,
      };
      const decide = (scores: Scores) => decideAttempt(dg(scores), az(scores), test).passed;

      it("passes exactly at every threshold", () => expect(decide(at)).toBe(true));
      it("passes above every threshold", () =>
        expect(
          decide({ wcpm: at.wcpm + 1, accuracy: at.accuracy + 1, fluency: at.fluency + 1 }),
        ).toBe(true));
      it.each(["wcpm", "accuracy", "fluency"] as const)(
        "fails just below the %s threshold",
        (key) => {
          expect(decide({ ...at, [key]: at[key] - 0.5 })).toBe(false);
        },
      );
    },
  );

  it("uses the best of the two scorers for each metric", () => {
    const decision = decideAttempt(
      dg({ wcpm: 90, accuracy: 70, fluency: 50 }),
      az({ wcpm: 40, accuracy: 92, fluency: 80 }),
      RULES,
    );
    expect(decision.best).toEqual({ wcpm: 90, accuracy: 92, fluency: 80 });
    expect(decision.passed).toBe(true);
  });

  it("scores with the scorer that answered when the other failed", () => {
    const decision = decideAttempt(null, az({ wcpm: 70, accuracy: 90, fluency: 70 }), RULES);
    expect(decision).toMatchObject({ passed: true, providerError: "deepgram" });
  });

  it("fails, with provider error 'both', when neither scorer answered", () => {
    expect(decideAttempt(null, null, RULES)).toEqual({
      best: { wcpm: 0, accuracy: 0, fluency: 0 },
      passed: false,
      readInFull: false,
      flags: [],
      providerError: "both",
    });
  });
});

describe("read in full (decision 2026-11-09)", () => {
  const good: Scores = { wcpm: 100, accuracy: 95, fluency: 90 };
  const decide = (similarity: number, completeness: number) =>
    decideAttempt(dg(good, 0.95, similarity), az(good, completeness), RULES);

  it("fails a reading that clears every threshold when neither scorer saw the whole text", () => {
    expect(decide(0.79, 79)).toMatchObject({ passed: false, readInFull: false });
  });

  it("Azure completeness of 80 is enough", () => {
    expect(decide(0.5, 80)).toMatchObject({ passed: true, readInFull: true });
  });

  it("Deepgram similarity of 0.8 is enough (Azure cut a slow reader off)", () => {
    expect(decide(0.8, 40)).toMatchObject({ passed: true, readInFull: true });
  });

  it("uses whichever scorer answered", () => {
    expect(decideAttempt(dg(good, 0.95, 0.9), null, RULES).passed).toBe(true);
    expect(decideAttempt(dg(good, 0.95, 0.7), null, RULES).passed).toBe(false);
    expect(decideAttempt(null, az(good, 85), RULES).passed).toBe(true);
    expect(decideAttempt(null, az(good, 75), RULES).passed).toBe(false);
  });

  it("does not change the flags", () => {
    expect(decide(0.5, 85).flags).toEqual([]);
  });
});

describe("mismatch flags (T3.6)", () => {
  const good: Scores = { wcpm: 100, accuracy: 90, fluency: 80 };
  const flags = (
    deepgram: Parameters<typeof decideAttempt>[0],
    azure: Parameters<typeof decideAttempt>[1],
  ) => decideAttempt(deepgram, azure, RULES).flags;

  it("raises none when the scorers agree", () => {
    expect(flags(dg(good), az(good))).toEqual([]);
  });

  it("accuracy_gap: over 15 points, not at 15", () => {
    expect(flags(dg(good), az({ ...good, accuracy: 75 }))).not.toContain("accuracy_gap");
    expect(flags(dg(good), az({ ...good, accuracy: 74.9 }))).toContain("accuracy_gap");
  });

  it("wcpm_gap: over 25% of the larger WCPM, not at 25%", () => {
    expect(flags(dg(good), az({ ...good, wcpm: 75 }))).not.toContain("wcpm_gap");
    expect(flags(dg(good), az({ ...good, wcpm: 74.9 }))).toContain("wcpm_gap");
    expect(flags(dg({ ...good, wcpm: 0 }), az({ ...good, wcpm: 0 }))).not.toContain("wcpm_gap");
  });

  it("verdict_split: one scorer passes on its own, the other does not", () => {
    expect(flags(dg(good), az({ ...good, fluency: 59 }))).toContain("verdict_split");
    expect(flags(dg({ ...good, fluency: 59 }), az({ ...good, fluency: 59 }))).not.toContain(
      "verdict_split",
    );
  });

  it("unreliable_input: Azure completeness under 80, not at 80", () => {
    expect(flags(dg(good), az(good, 80))).not.toContain("unreliable_input");
    expect(flags(dg(good), az(good, 79.9))).toContain("unreliable_input");
  });

  it("unreliable_input: Deepgram mean confidence under 0.6, not at 0.6", () => {
    expect(flags(dg(good, 0.6), az(good))).not.toContain("unreliable_input");
    expect(flags(dg(good, 0.59), az(good))).toContain("unreliable_input");
  });

  it("a provider error raises no flag", () => {
    expect(flags(null, az(good))).toEqual([]);
    expect(flags(dg(good), null)).toEqual([]);
    // Even scores that would disagree with a missing scorer raise nothing.
    expect(flags(dg({ wcpm: 10, accuracy: 10, fluency: 10 }), null)).toEqual([]);
  });

  it("still judges the input from the scorer that answered", () => {
    expect(flags(null, az(good, 50))).toEqual(["unreliable_input"]);
  });
});
