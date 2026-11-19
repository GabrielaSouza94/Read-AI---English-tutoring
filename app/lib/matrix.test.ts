import { describe, expect, it } from "vitest";

import { attemptProblems, matrixQuery, matrixTable, type MatrixRow } from "./matrix";

const TEXT = "Maria takes the bus to work every morning. She likes to read on the way.";

const good: MatrixRow = {
  code: "K7Q2",
  test_id: 1,
  step_number: 1,
  attempt_number: 1,
  duration_ms: 6200,
  deepgram_wcpm: 112,
  azure_wcpm: 108,
  deepgram_accuracy: 96,
  azure_accuracy: 94,
  deepgram_confidence: 0.93,
  flags: "[]",
  provider_error: null,
  deepgram_transcript: TEXT,
  reference: TEXT,
};

describe("attemptProblems (T6.3)", () => {
  it("passes a sane attempt", () => {
    expect(attemptProblems(good)).toEqual([]);
  });

  it("catches audio played twice as fast (the 8 kHz Bluetooth case before the fix)", () => {
    expect(attemptProblems({ ...good, deepgram_wcpm: 291, azure_wcpm: 281 })).toEqual([
      "Deepgram WCPM 291 is outside 40-250 (audio sped up?)",
      "Azure WCPM 281 is outside 40-250 (audio sped up?)",
    ]);
  });

  it("catches cut-off or silent audio, low confidence, errors and scorer gaps", () => {
    expect(attemptProblems({ ...good, deepgram_transcript: "Maria takes the" })).toEqual([
      "heard 3 of 15 words (cut off or too quiet?)",
    ]);
    expect(attemptProblems({ ...good, deepgram_transcript: null, deepgram_wcpm: 0 })).toEqual([
      "Deepgram WCPM 0 is outside 40-250",
      "heard 0 of 15 words (cut off or too quiet?)",
    ]);
    expect(attemptProblems({ ...good, deepgram_confidence: 0.6 })).toEqual([
      "low transcription confidence 0.60",
    ]);
    expect(
      attemptProblems({ ...good, provider_error: "azure: timeout", azure_wcpm: null }),
    ).toEqual(["provider error: azure: timeout"]);
    expect(attemptProblems({ ...good, duration_ms: 14_200 })).toEqual([
      "scoring took 14.2 s (target 12 s)",
    ]);
    expect(attemptProblems({ ...good, duration_ms: null })).toEqual([]);
    expect(attemptProblems({ ...good, flags: '["wcpm_gap","accuracy_gap"]' })).toEqual([
      "flags: wcpm_gap, accuracy_gap",
    ]);
  });
});

describe("matrixQuery and matrixTable", () => {
  it("binds the codes and refuses anything that is not a code", () => {
    expect(matrixQuery(["K7Q2", "AB12"]).params).toEqual(["K7Q2", "AB12"]);
    expect(matrixQuery(["K7Q2", "AB12"]).sql).toContain("IN (?1, ?2)");
    expect(() => matrixQuery(["K7Q2'; DROP TABLE attempts; --"])).toThrow(/4 capital letters/);
    expect(() => matrixQuery([])).toThrow();
  });

  it("prints one row per attempt, with the code and no transcript", () => {
    const table = matrixTable([good, { ...good, attempt_number: 2, deepgram_confidence: null }]);
    expect(table.split("\n")).toHaveLength(4);
    expect(table).toContain("| K7Q2 | 1 | 1 | 1 | 6.2 | 112 / 108 | 96 / 94 | 0.93 | OK |");
    expect(table).toContain("| K7Q2 | 1 | 1 | 2 | 6.2 | 112 / 108 | 96 / 94 | -- | OK |");
    expect(table).not.toContain("Maria");
  });
});
