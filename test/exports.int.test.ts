/**
 * T4.3: the CSV reports against real local D1. The headers are read from the walkthrough's "CSV
 * Export Structure" tables, so the two cannot drift apart.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { buildCases } from "../app/lib/accuracy";
import { parseCsv, toCsv } from "../app/lib/csv";
import { ATTEMPT_HEADERS, attemptRows, RESULT_HEADERS, resultRows } from "../app/lib/exports";
import { applyMigrations, createTestDatabase, runStatements, type TestD1 } from "./d1";

let db: TestD1;
let dispose: () => Promise<void>;

beforeEach(async () => {
  ({ db, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
});

afterEach(async () => {
  await dispose();
});

/** The column names in one walkthrough table, in order ("`A` / `B`" rows give both). */
function walkthroughColumns(heading: string): string[] {
  const text = readFileSync(
    join(import.meta.dirname, "..", "Product materials", "app-walkthrough.md"),
    "utf8",
  );
  const section = text.slice(text.indexOf(heading));
  const table = section.slice(0, section.indexOf("\n\n", section.indexOf("| Column")));
  return table
    .split("\n")
    .slice(2)
    .flatMap((line) => [...(line.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]));
}

async function seed() {
  const participant = (id: string, name: string, code: string, hidden = 0) =>
    db
      .prepare(
        `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, hidden, created_at, delete_after)
         VALUES (?1, ?2, ?3, ?1, 0, 'secret-ip-hash', ?4, 0, 9e15)`,
      )
      .bind(id, name, code, hidden);
  const result = (
    id: number,
    participantId: string,
    testId: number,
    group: string | null,
    status: string,
  ) =>
    db
      .prepare(
        `INSERT INTO test_results (id, participant_id, test_id, session_id, group_code, ai_wcpm, ai_accuracy,
           ai_fluency, final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons,
           agreement_score, ai_feedback_deepgram, ai_feedback_azure, finalized_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 120, 95, 90, ?6, 95, 90, ?7, ?8, 88.5, '=1+1 is not a formula', 'Good, "steady" pace.', ?9)`,
      )
      .bind(
        id,
        participantId,
        testId,
        `run-${id}`,
        group,
        status === "reviewed" ? 100 : 120,
        status,
        status === "needs_review" ? '["accuracy_gap","wcpm_gap"]' : "[]",
        1_794_000_000_000 + id,
      );
  const attempt = (id: string, participantId: string, testId: number, run: number, step: number) =>
    db
      .prepare(
        `INSERT INTO attempts (id, participant_id, test_id, session_id, step_number, attempt_number,
           deepgram_transcript, deepgram_wcpm, deepgram_accuracy, deepgram_confidence, azure_wcpm,
           azure_accuracy, azure_fluency, azure_completeness, deepgram_feedback, azure_feedback,
           highlighted_words, flags, provider_error, passed, duration_ms, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 1, 'Maria takes the bus, then rain.', 150, 96, 0.96, 140, 92, 94, 100,
           'DG', 'AZ', '["umbrella"]', '["wcpm_gap"]', NULL, 1, 4200, 1794000000000)`,
      )
      .bind(id, participantId, testId, `run-${run}`, step);
  await db.batch([
    participant("ana", "Ana S.", "K7Q2"),
    participant("bob", "Bob L.", "M3X9"),
    participant("hid", "Hidden H.", "H1D3", 1),
    result(1, "ana", 1, "ENG-1", "reviewed"),
    result(2, "bob", 2, null, "needs_review"),
    result(3, "hid", 1, "ENG-1", "auto"),
    attempt("a1", "ana", 1, 1, 1),
    attempt("a2", "ana", 1, 1, 2),
    attempt("b1", "bob", 2, 2, 1),
    attempt("h1", "hid", 1, 3, 1),
    db
      .prepare(
        "INSERT INTO attempt_step (id, attempt_id, sentence_id, step_type) VALUES ('a1:1', 'a1', 101, 'part'), ('a1:2', 'a1', 102, 'part')",
      )
      .bind(),
    // The latest review was reverted, so the earlier one counts.
    db
      .prepare(
        `INSERT INTO review_events (test_results_id, reviewer_name, trusted, old_values, new_values, note, ip_hash, created_at, reverted_at)
         VALUES (1, 'Prof. Lima', 1, '{}', '{}', 'Slower, really.', 'ip', 10, NULL),
                (1, 'Spam S.', 0, '{}', '{}', 'spam', 'ip', 20, 30)`,
      )
      .bind(),
  ]);
}

describe("CSV exports (T4.3)", () => {
  it("the headers match the walkthrough exactly, and there is no IP column", () => {
    expect([...ATTEMPT_HEADERS]).toEqual(walkthroughColumns("### 1. Attempts Report"));
    expect([...RESULT_HEADERS]).toEqual(walkthroughColumns("### 2. Final Results Report"));
    for (const header of [...ATTEMPT_HEADERS, ...RESULT_HEADERS]) {
      expect(header.toLowerCase()).not.toMatch(/\bip\b|hash|browser/);
    }
  });

  it("attempts: one row per attempt of visible participants, with display name and code", async () => {
    await seed();
    const rows = await attemptRows(db);
    expect(rows.map((r) => r[0])).toEqual(["a1", "a2", "b1"]);
    const [a1, a2] = rows;
    const column = (row: unknown[], name: (typeof ATTEMPT_HEADERS)[number]) =>
      row[ATTEMPT_HEADERS.indexOf(name)];
    expect(column(a1, "Participant")).toBe("Ana S. · K7Q2");
    expect(column(a1, "Group Code")).toBe("ENG-1");
    expect(column(a1, "Sentence ID")).toBe("101 102");
    // No word rows: the part's sentences from the 3-part split (test 1, part 2 = sentence 3).
    expect(column(a2, "Sentence ID")).toBe("103");
    expect(column(a1, "Highlighted Words")).toBe('["umbrella"]');
    expect(column(a1, "Flags")).toBe("wcpm_gap");
    expect(column(a1, "Passed")).toBe(true);
    expect(column(a1, "Created At")).toBe(new Date(1_794_000_000_000).toISOString());
    expect(JSON.stringify(rows)).not.toContain("secret-ip-hash");
  });

  it("results: finished tests of visible participants, latest non-reverted review", async () => {
    await seed();
    const rows = await resultRows(db);
    const column = (row: unknown[], name: (typeof RESULT_HEADERS)[number]) =>
      row[RESULT_HEADERS.indexOf(name)];
    expect(rows.map((r) => column(r, "Participant"))).toEqual(["Ana S. · K7Q2", "Bob L. · M3X9"]);
    const [ana, bob] = rows;
    expect(column(ana, "Review Status")).toBe("Reviewed");
    expect(column(ana, "Final WCPM")).toBe(100);
    expect(column(ana, "AI WCPM")).toBe(120);
    expect(column(ana, "Last Reviewer")).toBe("Prof. Lima");
    expect(column(ana, "Trusted")).toBe(true);
    expect(column(ana, "Review Note")).toBe("Slower, really.");
    expect(column(ana, "Original Text")).toMatch(/^Maria takes the bus .+\.$/);
    expect(column(bob, "Review Status")).toBe("Needs review");
    expect(column(bob, "Flag Reasons")).toBe("accuracy_gap; wcpm_gap");
    expect(column(bob, "Last Reviewer")).toBeNull();
    expect(column(bob, "Trusted")).toBeNull();
  });

  it("filters by test and group code, like the portal", async () => {
    await seed();
    expect((await resultRows(db, { testId: 2 })).map((r) => r[0])).toEqual(["Bob L. · M3X9"]);
    expect((await attemptRows(db, { groupCode: "eng-1" })).map((r) => r[0])).toEqual(["a1", "a2"]);
    expect(await resultRows(db, { groupCode: "<x>" })).toEqual([]);
  });

  it("the file: BOM, CRLF, quoted commas and quotes, a disarmed formula", async () => {
    await seed();
    const csv = toCsv(RESULT_HEADERS, await resultRows(db));
    expect(csv.startsWith("﻿Participant,Test ID,Group Code,")).toBe(true);
    expect(csv).toContain("'=1+1 is not a formula");
    expect(csv).toContain('"Good, ""steady"" pace."');
    expect(csv.split("\r\n")).toHaveLength(4); // header, 2 rows, final empty
  });

  // T6.9: the accuracy report reads these two files back and joins them per result.
  it("the accuracy report reads both exports back and joins them per result", async () => {
    await seed();
    await runStatements(db, ["UPDATE attempts SET deepgram_fluency = 88"]);
    const results = parseCsv(toCsv(RESULT_HEADERS, await resultRows(db)));
    const attempts = parseCsv(toCsv(ATTEMPT_HEADERS, await attemptRows(db)));
    const cases = buildCases(results, attempts);
    // The hidden participant is not in the exports.
    expect(cases.map((c) => c.key.split(" ")[0])).toEqual(["Ana S. · K7Q2", "Bob L. · M3X9"]);
    expect(cases[0]).toMatchObject({
      testId: 1,
      ai: { wcpm: 120, accuracy: 95, fluency: 90 },
      final: { wcpm: 100, accuracy: 95, fluency: 90 },
      deepgram: { wcpm: 150, accuracy: 96, fluency: 88 },
      azure: { wcpm: 140, accuracy: 92, fluency: 94 },
      // Prof. Lima's trusted review counts; the later one was reverted.
      trusted: true,
      changed: true,
      flagged: false,
    });
    expect(cases[1]).toMatchObject({
      trusted: false,
      flagged: true,
      flagReasons: ["accuracy_gap", "wcpm_gap"],
    });
  });
});
