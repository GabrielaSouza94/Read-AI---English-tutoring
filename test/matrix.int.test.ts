/**
 * T6.3: the matrix report's query runs on the real schema and returns each attempt of the given
 * codes with the text of its sentences, and nothing of other participants.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { SEED_TESTS, sentenceId } from "../app/db/seed-data";
import { attemptProblems, matrixQuery, type MatrixRow } from "../app/lib/matrix";
import { applyMigrations, createTestDatabase, runStatements, type TestD1 } from "./d1";

let db: TestD1;
let dispose: () => Promise<void>;

beforeEach(async () => {
  ({ db, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  const [s1, s2] = SEED_TESTS[0].sentences;
  await runStatements(db, [
    `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
     VALUES ('p1', 'Ana S.', 'K7Q2', 'b1', 0, 'h', 0, 9000000000000),
            ('p2', 'Other O.', 'ZZ99', 'b2', 0, 'h', 0, 9000000000000)`,
    `INSERT INTO attempts (id, participant_id, test_id, step_number, attempt_number, duration_ms,
       deepgram_wcpm, azure_wcpm, deepgram_accuracy, azure_accuracy, deepgram_confidence, flags,
       deepgram_transcript, passed, created_at)
     VALUES ('a1', 'p1', 1, 1, 1, 7000, 110, 104, 97, 95, 0.94, '[]', '${`${s1} ${s2}`.replaceAll("'", "''")}', 1, 1000),
            ('a2', 'p1', 1, 2, 1, 900, 300, 290, 40, 50, 0.5, '["wcpm_gap"]', 'the', 0, 2000),
            ('a3', 'p2', 1, 1, 1, 7000, 110, 104, 97, 95, 0.94, '[]', 'x', 1, 1500)`,
    `INSERT INTO attempt_step (id, attempt_id, sentence_id, step_type) VALUES
       ('s1', 'a1', ${sentenceId(1, 1)}, 'part'), ('s2', 'a1', ${sentenceId(1, 2)}, 'part'),
       ('s3', 'a2', ${sentenceId(1, 3)}, 'part')`,
  ]);
});

afterEach(async () => {
  await dispose();
});

describe("matrix report query (T6.3)", () => {
  it("returns the code's attempts in order, with their sentences, and checks them", async () => {
    const { sql, params } = matrixQuery(["K7Q2"]);
    const { results } = await db
      .prepare(sql)
      .bind(...params)
      .all<MatrixRow>();
    expect(results.map((r) => [r.code, r.step_number])).toEqual([
      ["K7Q2", 1],
      ["K7Q2", 2],
    ]);
    const [s1, s2, s3] = SEED_TESTS[0].sentences;
    expect(results[0].reference).toBe(`${s1} ${s2}`);
    expect(results[1].reference).toBe(s3);
    expect(attemptProblems(results[0])).toEqual([]);
    expect(attemptProblems(results[1]).join("; ")).toMatch(/sped up.*heard 1 of .*flags: wcpm_gap/);
  });
});
