import { describe, expect, it } from "vitest";

import {
  accuracyReport,
  buildCases,
  compare,
  flagPrecision,
  isDemoParticipant,
  recommendations,
} from "./accuracy";
import { parseCsv, toCsv } from "./csv";
import { ATTEMPT_HEADERS, RESULT_HEADERS } from "./exports";

/**
 * Fixture CSVs with known values, written by the real CSV writer. Test 1 has 3 parts; each result
 * has one attempt per part with the same scores, so each scorer's result score is that value.
 *
 * - 10 flagged (wcpm_gap), trusted review: Deepgram 130 WCPM, Azure 100, AI best-of 130, final 100.
 * - 10 unflagged, trusted review, unchanged: Deepgram 110, Azure 104, AI and final 110.
 * - 10 unflagged, not reviewed.
 * Accuracy and fluency: Deepgram 95 / 90, Azure 90 / 85, AI and final 95 / 90 everywhere.
 */
type Kind = "flagged" | "clean" | "auto";
const KINDS: Kind[] = [
  ...Array<Kind>(10).fill("flagged"),
  ...Array<Kind>(10).fill("clean"),
  ...Array<Kind>(10).fill("auto"),
];

function fixture() {
  const results: (string | number | boolean | null)[][] = [];
  const attempts: (string | number | boolean | null)[][] = [];
  KINDS.forEach((kind, i) => {
    // Codes from the generated alphabet: a code with 0 or 1 would be a demo result.
    const who = `Reader R. · RR${"ABCDEFGHJKMNPQRSTUVWXYZ23456789"[i]}${"23456789"[i % 8]}`;
    const dgWcpm = kind === "flagged" ? 130 : 110;
    const azWcpm = kind === "flagged" ? 100 : 104;
    const finalWcpm = kind === "flagged" ? 100 : 110;
    results.push([
      who,
      1,
      null,
      dgWcpm,
      95,
      90,
      finalWcpm,
      95,
      90,
      kind === "auto" ? "Auto" : "Reviewed",
      kind === "flagged" ? "wcpm_gap" : "",
      80,
      kind === "auto" ? null : "Prof. L.",
      kind === "auto" ? null : true,
      null,
      "Coach DG",
      "Coach AZ",
      "The story.",
      "2026-11-20T10:00:00.000Z",
    ]);
    for (const step of [1, 2, 3]) {
      attempts.push([
        `a-${i}-${step}`,
        who,
        1,
        null,
        "1 2",
        step,
        1,
        "transcript",
        dgWcpm,
        95,
        90,
        0.95,
        azWcpm,
        90,
        85,
        100,
        null,
        null,
        "[]",
        kind === "flagged" ? "wcpm_gap" : "",
        null,
        true,
        3000,
        "2026-11-20T10:00:00.000Z",
      ]);
    }
  });
  return {
    results: parseCsv(toCsv(RESULT_HEADERS, results)),
    attempts: parseCsv(toCsv(ATTEMPT_HEADERS, attempts)),
  };
}

const { results, attempts } = fixture();
const cases = buildCases(results, attempts);

describe("accuracy report (T6.9)", () => {
  it("joins the two files: one case per result, with each scorer's own scores", () => {
    expect(cases).toHaveLength(30);
    expect(cases[0]).toMatchObject({
      testId: 1,
      ai: { wcpm: 130, accuracy: 95, fluency: 90 },
      final: { wcpm: 100, accuracy: 95, fluency: 90 },
      deepgram: { wcpm: 130, accuracy: 95, fluency: 90 },
      azure: { wcpm: 100, accuracy: 90, fluency: 85 },
      flagged: true,
      trusted: true,
      changed: true,
    });
    expect(cases[25]).toMatchObject({ trusted: false, changed: false, flagged: false });
  });

  it("mean absolute difference and bias per metric and scorer, on trusted reviews only", () => {
    expect(compare(cases, "wcpm", (c) => c.ai)).toEqual({ n: 20, mae: 15, bias: 15 });
    expect(compare(cases, "wcpm", (c) => c.deepgram)).toEqual({ n: 20, mae: 15, bias: 15 });
    expect(compare(cases, "wcpm", (c) => c.azure)).toEqual({ n: 20, mae: 3, bias: -3 });
    expect(compare(cases, "accuracy", (c) => c.azure)).toEqual({ n: 20, mae: 5, bias: -5 });
    expect(compare(cases, "fluency", (c) => c.deepgram)).toEqual({ n: 20, mae: 0, bias: 0 });
  });

  it("flag precision: flagged results the trusted reviewer changed", () => {
    expect(flagPrecision(cases)).toEqual({
      flaggedTrusted: 10,
      changedWhenFlagged: 10,
      precision: 1,
      unflaggedTrusted: 10,
      changedWhenUnflagged: 0,
      byReason: [{ reason: "wcpm_gap", n: 10, precision: 1 }],
    });
  });

  it("recommends on scorers and thresholds from the numbers", () => {
    expect(recommendations(cases)).toEqual([
      "WCPM: Azure is closer to the trusted reviews than Deepgram (mean difference 3.0 against 15.0). Consider using Azure alone for WCPM instead of the best of both.",
      "WCPM: the best of both runs +15.0 above the reviewers, and a single scorer is closer. Taking the best of two scorers overstates this metric.",
      "Accuracy: Deepgram is closer to the trusted reviews than Azure (mean difference 0.0 against 5.0). Consider using Deepgram alone for Accuracy instead of the best of both.",
      "Fluency: Deepgram is closer to the trusted reviews than Azure (mean difference 0.0 against 5.0). Consider using Deepgram alone for Fluency instead of the best of both.",
      "Test 1 (A2): AI WCPM runs +15.0 above the trusted reviews (20 results). The pass mark of 60 behaves like 45 on the reviewers' scale; consider 75.",
    ]);
  });

  it("flags with low precision get a loosen-the-limits recommendation", () => {
    const unchanged = cases.map((c) => (c.flagged ? { ...c, changed: false } : c));
    expect(recommendations(unchanged)).toContain(
      "Flags: reviewers changed only 0% of the flagged results they checked. Loosen the mismatch limits (the T6.7 sweep shows the effect).",
    );
  });

  it("prints the report, and holds back advice below 25 completed tests", () => {
    const report = accuracyReport(cases);
    expect(report).toContain(
      "30 completed tests (the seeded demo results left out); 20 with a trusted review.",
    );
    expect(report).toContain("| All levels | 20 | 15.0 (+15.0) | 15.0 (+15.0) | 3.0 (-3.0) |");
    expect(report).toContain("| Test 2 (B1) | 0 | -- | -- | -- |");
    expect(report).toContain("the reviewer changed 10 (100%)");
    expect(report).toContain("- Test 1 (A2): AI WCPM runs +15.0");

    const few = accuracyReport(cases.slice(0, 24));
    expect(few).toContain("**Fewer than 25 completed tests:**");
    expect(few).toContain("None yet: 24 of the 25 completed tests needed.");
  });

  it("leaves out the demo results: their codes have 0 or 1", () => {
    const demo = results.map((r, i) => (i === 0 ? { ...r, Participant: "Hugo T. · DM08" } : r));
    expect(buildCases(demo, attempts)).toHaveLength(29);
    expect(isDemoParticipant("Hugo T. · DM08")).toBe(true);
    expect(isDemoParticipant("Ana S. · K7Q2")).toBe(false);
  });

  it("leaves out unfinished results and attempts of other results", () => {
    const unfinished = results.map((r, i) => (i === 0 ? { ...r, "Finalized At": "" } : r));
    expect(buildCases(unfinished, attempts)).toHaveLength(29);
    expect(buildCases(results, []).every((c) => c.deepgram === null && c.azure === null)).toBe(
      true,
    );
  });
});
