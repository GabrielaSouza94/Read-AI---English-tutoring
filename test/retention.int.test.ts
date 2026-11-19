/**
 * T1.5: the daily retention job and "Delete my result", against real local D1 and KV.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { deleteExpiredParticipants, deleteOwnResult } from "../app/lib/retention";
import { testSessionKey } from "../app/lib/test-session";
import {
  applyMigrations,
  count,
  createTestDatabase,
  runStatements,
  type TestD1,
  type TestKV,
} from "./d1";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;

const NOW = new Date("2026-11-12T03:00:00Z");
const DAY = 86_400_000;

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
});

afterEach(async () => {
  await dispose();
});

async function participant(id: string, browserId: string, deleteAfter: number) {
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
       VALUES (?1, ?2, ?3, ?4, 0, 'ip', 0, ?5)`,
    )
    .bind(id, `Ana ${id}.`, id.slice(0, 4).toUpperCase(), browserId, deleteAfter)
    .run();
}

/** A finished result with one attempt and its step rows; returns the result id. */
async function result(participantId: string, testId: number, sessionId: string): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO test_results (participant_id, test_id, session_id, finalized_at)
       VALUES (?1, ?2, ?3, 1) RETURNING id`,
    )
    .bind(participantId, testId, sessionId)
    .first<{ id: number }>();
  if (!row) throw new Error("no result id");
  const attemptId = `${sessionId}-a1`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO attempts (id, participant_id, test_id, session_id, step_number, attempt_number, passed, created_at)
         VALUES (?1, ?2, ?3, ?4, 1, 1, 1, 0)`,
      )
      .bind(attemptId, participantId, testId, sessionId),
    db
      .prepare(
        "INSERT INTO attempt_step (id, attempt_id, sentence_id, step_type) VALUES (?1, ?2, ?3, 'part')",
      )
      .bind(`${attemptId}-s`, attemptId, testId * 100 + 1),
    db
      .prepare(
        "INSERT INTO test_step_result (test_results_id, sentence_id, step_type, attempts) VALUES (?1, ?2, 'part', 1)",
      )
      .bind(row.id, testId * 100 + 1),
  ]);
  return row.id;
}

describe("retention job (T1.5)", () => {
  it("removes a participant past delete_after with all rows; keeps one in the future", async () => {
    await participant("old", "browser-old", NOW.getTime() - DAY);
    await participant("new", "browser-new", NOW.getTime() + DAY);
    await result("old", 1, "run-old");
    await result("new", 1, "run-new");

    expect(await deleteExpiredParticipants(db, NOW)).toBe(1);

    expect(await count(db, "participants")).toBe(1);
    expect(await db.prepare("SELECT id FROM participants").first()).toEqual({ id: "new" });
    for (const table of ["test_results", "attempts", "attempt_step", "test_step_result"]) {
      expect(await count(db, table), table).toBe(1);
    }
  });

  it("deletes nothing when nobody has expired", async () => {
    await participant("new", "browser-new", NOW.getTime() + DAY);
    expect(await deleteExpiredParticipants(db, NOW)).toBe(0);
    expect(await count(db, "participants")).toBe(1);
  });
});

describe("Delete my result (T1.5)", () => {
  beforeEach(async () => {
    await participant("ana", "browser-ana", NOW.getTime() + 90 * DAY);
    await participant("bia", "browser-bia", NOW.getTime() + 90 * DAY);
  });

  it("another browser → forbidden, and nothing is deleted", async () => {
    const id = await result("ana", 1, "run-1");
    for (const browserId of ["browser-bia", null]) {
      expect(await deleteOwnResult({ db, kv, resultId: id, browserId })).toEqual({
        outcome: "forbidden",
      });
    }
    expect(await count(db, "test_results")).toBe(1);
    expect(await count(db, "attempts")).toBe(1);
  });

  it("an unknown result → not found", async () => {
    expect(await deleteOwnResult({ db, kv, resultId: 999, browserId: "browser-ana" })).toEqual({
      outcome: "not_found",
    });
  });

  it("the right browser, one of two results: that result and its rows go, the rest stays", async () => {
    const first = await result("ana", 1, "run-1");
    await result("ana", 2, "run-2");
    await result("bia", 1, "run-3");

    expect(await deleteOwnResult({ db, kv, resultId: first, browserId: "browser-ana" })).toEqual({
      outcome: "deleted",
      participantDeleted: false,
    });

    expect(await db.prepare("SELECT id FROM test_results WHERE id = ?1").bind(first).first()).toBe(
      null,
    );
    expect(await count(db, "test_results")).toBe(2);
    expect(await count(db, "attempts")).toBe(2);
    expect(await count(db, "attempt_step")).toBe(2);
    expect(await count(db, "test_step_result")).toBe(2);
    expect(await count(db, "participants")).toBe(2);
  });

  it("the participant's last result: the participant is deleted too", async () => {
    const id = await result("ana", 1, "run-1");
    expect(await deleteOwnResult({ db, kv, resultId: id, browserId: "browser-ana" })).toEqual({
      outcome: "deleted",
      participantDeleted: true,
    });
    expect(await db.prepare("SELECT id FROM participants").all()).toMatchObject({
      results: [{ id: "bia" }],
    });
    expect(await count(db, "attempts")).toBe(0);
    expect(await count(db, "test_step_result")).toBe(0);
  });

  it("clears the test session that points at the deleted result, and only that one", async () => {
    const id = await result("ana", 1, "run-1");
    await result("ana", 2, "run-2");
    await kv.put(testSessionKey("ana", 1), JSON.stringify({ resultId: id }));
    await kv.put(testSessionKey("ana", 2), JSON.stringify({ resultId: id + 1 }));

    await deleteOwnResult({ db, kv, resultId: id, browserId: "browser-ana" });

    expect(await kv.get(testSessionKey("ana", 1))).toBeNull();
    expect(await kv.get(testSessionKey("ana", 2))).not.toBeNull();
  });
});
