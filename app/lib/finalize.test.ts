import { describe, expect, it } from "vitest";

import {
  aggregateSteps,
  agreementScore,
  type AttemptRow,
  mean,
  type StepAggregate,
  summarise,
} from "./finalize";
import type { TestRules } from "./pass-rule";

const RULES: TestRules = {
  fluencyThreshold: 60,
  accuracyThreshold: 85,
  fluencyScoreThreshold: 60,
  mismatchAccuracyGap: 15,
  mismatchWcpmPct: 25,
};

const row = (stepNumber: number, overrides: Partial<AttemptRow> = {}): AttemptRow => ({
  step_number: stepNumber,
  deepgram_wcpm: 100,
  deepgram_accuracy: 90,
  deepgram_fluency: 80,
  deepgram_confidence: 0.9,
  azure_wcpm: 100,
  azure_accuracy: 90,
  azure_fluency: 80,
  azure_completeness: 95,
  azure_prosody: 85,
  flags: "[]",
  passed: 1,
  deepgram_feedback: "Good.",
  azure_feedback: "Good.",
  ...overrides,
});

const SENTENCES = [101, 102, 103, 104, 105, 106];

describe("aggregation (T3.7)", () => {
  it("two attempts with fluency 50 and 100 → 75", () => {
    const [step] = aggregateSteps(SENTENCES, [
      row(1, { deepgram_fluency: 50, passed: 0 }),
      row(1, { deepgram_fluency: 100 }),
    ]);
    expect(step.deepgram?.fluency).toBe(75);
    expect(step).toMatchObject({ stepNumber: 1, attempts: 2, passed: true, sentenceId: 102 });
  });

  it("mean skips missing values and gives null when there are none", () => {
    expect(mean([50, null, 100])).toBe(75);
    expect(mean([null, undefined])).toBeNull();
    expect(mean([1, 2, 2])).toBe(1.7);
  });

  it("one aggregate per part with attempts, keyed by the part's last sentence", () => {
    const steps = aggregateSteps(SENTENCES, [row(1), row(2), row(3), row(4)]);
    expect(
      steps.map((s) => [s.stepNumber, s.stepType, s.sentenceId, s.paragraphReadNumber]),
    ).toEqual([
      [1, "part", 102, null],
      [2, "part", 104, null],
      [3, "part", 106, null],
    ]);
  });

  it("a scorer that failed on every attempt of a step has no averages", () => {
    const [step] = aggregateSteps(SENTENCES, [
      row(1, { azure_wcpm: null, azure_accuracy: null, azure_fluency: null }),
    ]);
    expect(step.azure).toBeNull();
    expect(step.deepgram).not.toBeNull();
  });

  it("collects each step's flags once", () => {
    const [step] = aggregateSteps(SENTENCES, [
      row(1, { flags: '["wcpm_gap"]' }),
      row(1, { flags: '["accuracy_gap","wcpm_gap"]' }),
    ]);
    expect(step.flags).toEqual(["accuracy_gap", "wcpm_gap"]);
  });
});

describe("agreementScore (T3.7)", () => {
  it("identical scorers → 100", () => {
    const scores = { wcpm: 120, accuracy: 92, fluency: 81 };
    expect(agreementScore(scores, scores)).toBe(100);
  });

  it("100 minus the mean normalised gap", () => {
    // WCPM 100 vs 80 → 0.2; accuracy 90 vs 60 → 0.3; fluency 80 vs 70 → 0.1. Mean 0.2 → 80.
    expect(
      agreementScore(
        { wcpm: 100, accuracy: 90, fluency: 80 },
        { wcpm: 80, accuracy: 60, fluency: 70 },
      ),
    ).toBe(80);
  });

  it("is null when one scorer has no scores", () => {
    expect(agreementScore({ wcpm: 1, accuracy: 1, fluency: 1 }, null)).toBeNull();
  });
});

describe("summarise (T3.7)", () => {
  const steps = (rows: AttemptRow[]): StepAggregate[] => aggregateSteps(SENTENCES, rows);

  it("no flags → auto, with best-of AI scores", () => {
    const summary = summarise(
      steps([row(1, { azure_accuracy: 95 }), row(2, { deepgram_wcpm: 110, azure_accuracy: 95 })]),
      RULES,
    );
    expect(summary).toMatchObject({
      ai: { wcpm: 105, accuracy: 95, fluency: 80 },
      reviewStatus: "auto",
      flagReasons: [],
    });
  });

  it("any step flag → needs_review, with the reasons", () => {
    const summary = summarise(steps([row(1), row(2, { flags: '["verdict_split"]' })]), RULES);
    expect(summary).toMatchObject({ reviewStatus: "needs_review", flagReasons: ["verdict_split"] });
  });

  it("the final check compares the test-level averages, even with no step flag stored", () => {
    // Accuracy 90 vs 70 across the test: a 20-point gap.
    const summary = summarise(
      steps([row(1, { azure_accuracy: 70 }), row(2, { azure_accuracy: 70 })]),
      RULES,
    );
    expect(summary.flagReasons).toContain("accuracy_gap");
    expect(summary.reviewStatus).toBe("needs_review");
  });
});
