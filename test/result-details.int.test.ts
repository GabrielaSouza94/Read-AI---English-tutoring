/**
 * T4.2: the details of one result against real local D1: per-part metrics match the stored rows,
 * words and transcripts, provider errors, trouble words, review history, and 404 cases.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { azureTranscript, getResultDetails, publicDetails } from "../app/lib/result-details";
import { applyMigrations, createTestDatabase, runStatements, type TestD1 } from "./d1";
import { loadFixtureResponses } from "./fixtures/fixtures";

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

const DG = { wcpm: 150, accuracy: 96, fluency: 90, confidence: 0.96 };
const AZ = { wcpm: 140, accuracy: 92, fluency: 94, completeness: 100, prosody: 88 };
// Azure's saved responses for "t1-clean" (sentences 1-2 of test 1), as attempt_stt stores them.
const RAW_AZURE = JSON.stringify(
  loadFixtureResponses("t1-clean").azure.map((chunk) => ({
    startSec: 0,
    endSec: 8,
    response: chunk.response,
  })),
);

type Attempt = {
  id: string;
  step: number;
  n: number;
  transcript?: string;
  highlighted?: string[];
  providerError?: "deepgram" | "azure";
  words?: { sentence: number; skipped?: string[]; added?: string[]; highlighted?: string[] }[];
};

/** A finished result for test 1 (5 sentences: parts 1-2, 3, 4-5) with the given attempts. */
async function seedResult(options: {
  hidden?: boolean;
  finalized?: boolean;
  status?: string;
  flags?: string[];
  attempts: Attempt[];
}) {
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, hidden, created_at, delete_after)
       VALUES ('ana', 'Ana S.', 'K7Q2', 'browser-ana', 0, 'ip', ?1, 0, 9e15)`,
    )
    .bind(options.hidden ? 1 : 0)
    .run();
  const row = await db
    .prepare(
      `INSERT INTO test_results (participant_id, test_id, session_id, group_code, ai_wcpm, ai_accuracy,
         ai_fluency, final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons,
         agreement_score, ai_feedback_deepgram, ai_feedback_azure, finalized_at)
       VALUES ('ana', 1, 'run-1', 'ENG-1', 150, 96, 94, 150, 96, 94, ?1, ?2, 93.5, 'DG says hi.',
         'AZ says hi.', ?3) RETURNING id`,
    )
    .bind(
      options.status ?? "auto",
      JSON.stringify(options.flags ?? []),
      options.finalized === false ? null : 1_794_000_000_000,
    )
    .first<{ id: number }>();
  if (!row) throw new Error("no result");
  const statements = [];
  for (const a of options.attempts) {
    statements.push(
      db
        .prepare(
          `INSERT INTO attempts (id, participant_id, test_id, session_id, step_number, attempt_number,
             deepgram_transcript, highlighted_words, provider_error, passed, created_at)
           VALUES (?1, 'ana', 1, 'run-1', ?2, ?3, ?4, ?5, ?6, 1, ?3)`,
        )
        .bind(
          a.id,
          a.step,
          a.n,
          a.transcript ?? null,
          JSON.stringify(a.highlighted ?? []),
          a.providerError ?? null,
        ),
      db
        .prepare("INSERT INTO attempt_stt (attempt_id, raw_azure) VALUES (?1, ?2)")
        .bind(a.id, a.providerError === "azure" ? null : RAW_AZURE),
      ...(a.words ?? []).map((w, i) =>
        db
          .prepare(
            `INSERT INTO attempt_step (id, attempt_id, sentence_id, step_type, words_skipped, words_added, words_highlighted)
             VALUES (?1, ?2, ?3, 'part', ?4, ?5, ?6)`,
          )
          .bind(
            `${a.id}:${i}`,
            a.id,
            w.sentence,
            JSON.stringify(w.skipped ?? []),
            JSON.stringify(w.added ?? []),
            JSON.stringify(w.highlighted ?? []),
          ),
      ),
    );
  }
  for (const step of [1, 2, 3]) {
    const own = options.attempts.filter((a) => a.step === step).length;
    statements.push(
      db
        .prepare(
          `INSERT INTO test_step_result (test_results_id, sentence_id, step_type, attempts, metrics_json)
           VALUES (?1, ?2, 'part', ?3, ?4)`,
        )
        .bind(
          row.id,
          [102, 103, 105][step - 1],
          own,
          JSON.stringify({
            stepNumber: step,
            passed: step !== 2,
            flags: step === 2 ? ["wcpm_gap"] : [],
            deepgram: step === 3 ? null : DG,
            azure: AZ,
          }),
        ),
    );
  }
  await db.batch(statements);
  return row.id;
}

const ATTEMPTS: Attempt[] = [
  {
    id: "a1",
    step: 1,
    n: 1,
    transcript: "Maria takes the bus to work.",
    highlighted: ["umbrella", "raining"],
    words: [
      { sentence: 101, skipped: ["every"], highlighted: ["raining"] },
      { sentence: 102, added: ["really"], highlighted: ["umbrella"] },
    ],
  },
  {
    id: "a2",
    step: 1,
    n: 2,
    transcript: "Maria takes the bus to work every morning.",
    highlighted: ["umbrella"],
  },
  {
    id: "a3",
    step: 2,
    n: 1,
    transcript: "x",
    highlighted: ["umbrella", "blue"],
    words: [{ sentence: 103 }],
  },
  { id: "a4", step: 3, n: 1, providerError: "deepgram", highlighted: ["raining"] },
];

describe("getResultDetails (T4.2)", () => {
  it("per-part metrics match the stored rows; words, transcripts and provider errors per part", async () => {
    const id = await seedResult({
      status: "needs_review",
      flags: ["wcpm_gap"],
      attempts: ATTEMPTS,
    });
    const details = await getResultDetails(db, id);
    if (!details) throw new Error("no details");

    expect(details).toMatchObject({
      displayName: "Ana S.",
      code: "K7Q2",
      groupCode: "ENG-1",
      reviewStatus: "needs_review",
      flagReasons: ["wcpm_gap"],
      agreementScore: 93.5,
      feedback: { deepgram: "DG says hi.", azure: "AZ says hi." },
      test: { id: 1, cefr: "A2", title: "The Lost Umbrella" },
    });
    expect(details.parts.map((p) => [p.stepNumber, p.attempts, p.passed, p.flags])).toEqual([
      [1, 2, true, []],
      [2, 1, false, ["wcpm_gap"]],
      [3, 1, true, []],
    ]);
    expect(details.parts[0].deepgram).toEqual(DG);
    expect(details.parts[0].azure).toEqual(AZ);
    expect(details.parts[2].deepgram).toBeNull();

    const [first, second, third] = details.parts;
    expect(first.text).toMatch(/^Maria takes the bus to work every morning\. .+umbrella\.$/);
    expect(second.text).not.toBe("");
    // Part 3 has no word rows: its text comes from the 3-part split (sentences 4-5).
    expect(third.text.split(". ")).toHaveLength(2);
    expect(first.words).toEqual({
      highlighted: ["raining", "umbrella"],
      skipped: ["every"],
      added: ["really"],
    });
    // The last attempt's transcripts; Azure's rebuilt from its saved response.
    expect(first.transcripts.deepgram).toBe("Maria takes the bus to work every morning.");
    expect(first.transcripts.azure).toMatch(/^Maria takes the bus/);
    expect(third.providerErrors).toEqual({ deepgram: 1, azure: 0 });
    expect(third.transcripts.deepgram).toBeNull();

    // umbrella 3 times, raining 2, blue 1.
    expect(details.troubleWords).toEqual(["umbrella", "raining", "blue"]);
    expect(publicDetails(details)).not.toHaveProperty("browserId");
  });

  it("the review history, newest first, with reverted reviews marked", async () => {
    const id = await seedResult({ status: "reviewed", attempts: ATTEMPTS.slice(0, 1) });
    await db.batch([
      db
        .prepare(
          `INSERT INTO review_events (test_results_id, reviewer_name, trusted, old_values, new_values, note, ip_hash, created_at, reverted_at)
           VALUES (?1, 'Prof. Lima', 1, '{"wcpm":150}', '{"wcpm":140}', 'Slower than scored.', 'ip', 100, NULL)`,
        )
        .bind(id),
      db
        .prepare(
          `INSERT INTO review_events (test_results_id, reviewer_name, trusted, old_values, new_values, note, ip_hash, created_at, reverted_at)
           VALUES (?1, 'Spam S.', 0, '{"wcpm":140}', '{"wcpm":0}', NULL, 'ip', 200, 300)`,
        )
        .bind(id),
    ]);
    const details = await getResultDetails(db, id);
    expect(details?.reviews).toEqual([
      expect.objectContaining({ reviewerName: "Spam S.", trusted: false, revertedAt: 300 }),
      expect.objectContaining({
        reviewerName: "Prof. Lima",
        trusted: true,
        oldValues: { wcpm: 150 },
        newValues: { wcpm: 140 },
        note: "Slower than scored.",
        revertedAt: null,
      }),
    ]);
  });

  it("null for an unknown, hidden or unfinished result", async () => {
    expect(await getResultDetails(db, 999)).toBeNull();
    const hidden = await seedResult({ hidden: true, attempts: [] });
    expect(await getResultDetails(db, hidden)).toBeNull();
  });

  it("null for a result that is not finalized", async () => {
    const id = await seedResult({ finalized: false, attempts: [] });
    expect(await getResultDetails(db, id)).toBeNull();
  });
});

describe("azureTranscript", () => {
  it("joins the recognised words and leaves out omissions; null without a response", () => {
    expect(azureTranscript(RAW_AZURE)).toMatch(/umbrella/);
    expect(azureTranscript(null)).toBeNull();
    expect(azureTranscript("not json")).toBeNull();
  });
});
