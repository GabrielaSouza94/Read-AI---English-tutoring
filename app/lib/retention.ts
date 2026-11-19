/**
 * Retention and the right to erasure (T1.5; BR-15, BR-RULE-10, BR-RULE-11, TR-14).
 *
 * - The daily job deletes participants past `delete_after` (created + 90 days). Their test
 *   results, attempts and step rows go with them (`ON DELETE CASCADE`). Seeded demo participants
 *   (T4.4) are exempt.
 * - "Delete my result" deletes one result and its attempts, allowed only from the browser that
 *   created it. When it was the participant's last result, the participant (display name and code)
 *   is deleted too: nothing about them is left.
 *
 * Runtime-neutral: the routes and the cron pass the Worker bindings, integration tests Miniflare ones.
 */
import type { KVLike } from "./alerts";
import type { D1Like } from "./metrics";
import { testSessionKey } from "./test-session";

export type KVWithDelete = KVLike & { delete(key: string): Promise<void> };

/** Deletes every participant whose `delete_after` has passed, except demo ones (T4.4); returns how many. */
export async function deleteExpiredParticipants(db: D1Like, now: Date): Promise<number> {
  const { results } = await db
    .prepare("DELETE FROM participants WHERE delete_after < ?1 AND seeded = 0 RETURNING id")
    .bind(now.getTime())
    .all<{ id: string }>();
  return results.length;
}

export type DeleteOutcome = "deleted" | "not_found" | "forbidden";

type ResultOwner = {
  participant_id: string;
  test_id: number;
  session_id: string | null;
  browser_id: string;
  results: number;
};

async function findResult(db: D1Like, resultId: number): Promise<ResultOwner | null> {
  return db
    .prepare(
      `SELECT r.participant_id, r.test_id, r.session_id, p.browser_id,
              (SELECT COUNT(*) FROM test_results o WHERE o.participant_id = r.participant_id) AS results
       FROM test_results r JOIN participants p ON p.id = r.participant_id
       WHERE r.id = ?1`,
    )
    .bind(resultId)
    .first<ResultOwner>();
}

/** Deletes the result, its attempts and, when it was the last one, the participant. */
async function removeResult(
  db: D1Like,
  kv: KVWithDelete,
  resultId: number,
  row: ResultOwner,
): Promise<{ participantDeleted: boolean }> {
  const last = row.results <= 1;
  await db.batch(
    last
      ? // The cascade removes the result, its attempts and every row under them.
        [db.prepare("DELETE FROM participants WHERE id = ?1").bind(row.participant_id)]
      : [
          db
            .prepare("DELETE FROM attempts WHERE session_id = ?1 AND participant_id = ?2")
            .bind(row.session_id, row.participant_id),
          db.prepare("DELETE FROM test_results WHERE id = ?1").bind(resultId),
        ],
  );
  // A test still in progress for this result would otherwise resume against a deleted row.
  const sessionKey = testSessionKey(row.participant_id, row.test_id);
  const session = await kv.get(sessionKey);
  if (session && (JSON.parse(session) as { resultId?: number }).resultId === resultId) {
    await kv.delete(sessionKey);
  }
  return { participantDeleted: last };
}

export async function deleteOwnResult(input: {
  db: D1Like;
  kv: KVWithDelete;
  resultId: number;
  /** From the request's `browser_id` cookie; null without one. */
  browserId: string | null;
}): Promise<{ outcome: DeleteOutcome; participantDeleted?: boolean }> {
  const row = await findResult(input.db, input.resultId);
  if (!row) return { outcome: "not_found" };
  if (!input.browserId || input.browserId !== row.browser_id) return { outcome: "forbidden" };
  const { participantDeleted } = await removeResult(input.db, input.kv, input.resultId, row);
  return { outcome: "deleted", participantDeleted };
}

/** The admin's delete (T5.3): any result, same cascade as "Delete my result". */
export async function deleteAnyResult(input: {
  db: D1Like;
  kv: KVWithDelete;
  resultId: number;
}): Promise<{ outcome: "deleted" | "not_found"; participantDeleted?: boolean }> {
  const row = await findResult(input.db, input.resultId);
  if (!row) return { outcome: "not_found" };
  const { participantDeleted } = await removeResult(input.db, input.kv, input.resultId, row);
  return { outcome: "deleted", participantDeleted };
}
