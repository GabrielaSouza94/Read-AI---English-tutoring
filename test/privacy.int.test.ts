/**
 * T6.6 (LGPD, BR-15, TR-14): one whole journey through the real code, then a sweep of everywhere
 * data can end up: every D1 table, every KV value, the logs, the LangSmith traces and both CSV
 * reports. Ana Silva starts from one IP and reads all 3 parts of test 1 (providers answered from
 * the saved t1-clean responses), the result is finalized, Maria Lima reviews it from another IP,
 * and the admin hides and shows it. Then:
 *
 * - no full name ("Silva", "Lima"), no raw IP and no audio anywhere;
 * - consent, the display name, the hashed IP and the 90-day delete date are stored;
 * - "Delete my result" and the 90-day job each leave nothing about Ana.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { runAdminCommand } from "../app/lib/admin";
import { beginTest, submitAttempt } from "../app/lib/assessment";
import { BROWSER_ID_COOKIE } from "../app/lib/browser-id";
import { getTest } from "../app/lib/catalog";
import { toCsv } from "../app/lib/csv";
import { DEEPGRAM_LISTEN_URL } from "../app/lib/deepgram";
import { ATTEMPT_HEADERS, attemptRows, RESULT_HEADERS, resultRows } from "../app/lib/exports";
import { finalizeResult } from "../app/lib/finalize";
import { GEMINI_URL } from "../app/lib/gemini";
import { hashIp } from "../app/lib/ip";
import { LANGSMITH_API_URL } from "../app/lib/langsmith";
import { feedbackManifest } from "../app/lib/prompts";
import { deleteExpiredParticipants, deleteOwnResult } from "../app/lib/retention";
import { submitReview } from "../app/lib/reviews";
import { pipelineScorer } from "../app/lib/score-attempt";
import { startSession } from "../app/lib/session-start";
import { loadTestSession } from "../app/lib/test-session";
import { applyMigrations, createTestDatabase, runStatements, type TestD1, type TestKV } from "./d1";
import { loadFixtureAudio, loadFixtureResponses } from "./fixtures/fixtures";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;
let logs: string[];

const NOW = new Date("2026-11-18T10:00:00Z");
const DAY = 24 * 3600 * 1000;
const PARTICIPANT_IP = "203.0.113.7";
const REVIEWER_IP = "198.51.100.4";
const CONFIG = {
  turnstileSecretKey: "secret",
  ipHashSalt: "salt",
  retentionDays: 90,
  dailySttMinutesCap: 80,
};

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  logs = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await dispose();
});

/** Deepgram, Azure, Gemini and LangSmith; every part gets the t1-clean answers. */
function services() {
  const saved = loadFixtureResponses("t1-clean");
  const traces: string[] = [];
  const outbound: string[] = [];
  const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
    if (typeof init.body === "string") outbound.push(init.body);
    if (url === DEEPGRAM_LISTEN_URL) return Response.json(saved.deepgram);
    if (url.includes(".stt.speech.microsoft.com/")) return Response.json(saved.azure[0].response);
    if (url === GEMINI_URL) {
      const output = {
        listOfWordsToHighlight: ["umbrella"],
        feedback: "You read clearly. Practise umbrella.",
        wordsSkipped: [],
        wordsAdded: [],
      };
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }],
      });
    }
    if (url.startsWith(`${LANGSMITH_API_URL}/commits/`)) {
      return Response.json({ commit_hash: "hub1", manifest: feedbackManifest() });
    }
    if (url === `${LANGSMITH_API_URL}/runs`) {
      traces.push(init.body as string);
      return new Response("{}");
    }
    throw new Error(`unexpected request to ${url}`);
  };
  return { fetchImpl, traces, outbound };
}

/** The whole journey; returns what the sweep needs. */
async function journey() {
  const { fetchImpl, traces, outbound } = services();

  // 1. Start: full name typed, consent given, from the participant's IP.
  const started = await startSession(
    { name: "Ana Silva", consent: true, turnstileToken: "t" },
    {
      db,
      kv,
      request: new Request("https://read-ai.example/api/session/start", {
        method: "POST",
        headers: { "cf-connecting-ip": PARTICIPANT_IP },
      }),
      config: CONFIG,
      now: NOW,
      verifyCaptcha: async () => ({ ok: true }),
    },
  );
  expect(started.status).toBe(201);
  const { participant } = (await started.json()) as { participant: { id: string } };
  const browserId =
    started.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${BROWSER_ID_COOKIE}=`))
      ?.split(";")[0]
      .split("=")[1] ?? null;

  // 2. The test: all 3 parts through the real pipeline, with LangSmith tracing on.
  const test = await getTest(db, 1);
  if (!test) throw new Error("no test 1");
  const begun = await beginTest({
    db,
    kv,
    participantId: participant.id,
    test,
    ipHash: await hashIp(PARTICIPANT_IP, CONFIG.ipHashSalt),
    dailySttMinutesCap: 80,
    now: NOW,
  });
  if (begun instanceof Response) throw new Error(`begin refused: ${begun.status}`);
  let tick = 0;
  const scorer = pipelineScorer({
    db,
    kv,
    deepgramApiKey: "dg-key",
    azure: { key: "az-key", region: "brazilsouth" },
    geminiApiKey: "gm-key",
    langsmith: { apiKey: "ls-key", project: "read-ai-test", feedbackPromptId: "read-ai-feedback" },
    policy: { timeoutMs: 1000, retryDelayMs: 0, fetchImpl },
    clock: () => (tick += 1500),
  });
  const audio = loadFixtureAudio("t1-clean");
  for (let i = 0; i < 12; i++) {
    const session = await loadTestSession(kv, participant.id, 1);
    if (!session || session.done) break;
    const response = await submitAttempt({
      kv,
      participantId: participant.id,
      test,
      stepNumber: session.stepNumber,
      audio,
      scorer,
      now: NOW,
    });
    expect(response.status).toBe(200);
  }
  const finalized = await finalizeResult({
    db,
    kv,
    participantId: participant.id,
    resultId: begun.resultId,
    groupCode: null,
    now: NOW,
  });
  if (finalized instanceof Response) throw new Error(`finalize refused: ${finalized.status}`);

  // 3. A review from someone else, and admin actions.
  const reviewed = await submitReview({
    db,
    kv,
    resultId: begun.resultId,
    body: {
      reviewerName: "Maria Lima",
      finalWcpm: 100,
      finalAccuracy: 90,
      finalFluency: 85,
      note: "Steady read.",
      expectedReviewCount: 0,
      turnstileToken: "t",
    },
    ip: REVIEWER_IP,
    ipHash: await hashIp(REVIEWER_IP, CONFIG.ipHashSalt),
    now: NOW,
    verifyCaptcha: async () => ({ ok: true }),
  });
  expect(reviewed.status).toBe(201);
  const ctx = { db, kv, adminId: 1, now: NOW };
  await runAdminCommand(ctx, { action: "hide", id: begun.resultId });
  await runAdminCommand(ctx, { action: "unhide", id: begun.resultId });

  // 4. Both CSV reports.
  const csv =
    toCsv(ATTEMPT_HEADERS, await attemptRows(db)) + toCsv(RESULT_HEADERS, await resultRows(db));

  return {
    participantId: participant.id,
    browserId,
    resultId: begun.resultId,
    traces,
    outbound,
    csv,
    audio,
  };
}

type KVWithList = TestKV & { list(): Promise<{ keys: { name: string }[] }> };

/** Every row of every table, and every KV key and value, as text. */
async function everything(): Promise<{ tables: Record<string, string>; kv: string }> {
  const { results } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
    )
    .all<{ name: string }>();
  const tables: Record<string, string> = {};
  for (const { name } of results) {
    const rows = await db.prepare(`SELECT * FROM "${name}"`).all<Record<string, unknown>>();
    tables[name] = JSON.stringify(rows.results);
  }
  const { keys } = await (kv as KVWithList).list();
  const values = await Promise.all(keys.map(async ({ name }) => `${name}=${await kv.get(name)}`));
  return { tables, kv: values.join("\n") };
}

const FORBIDDEN = ["Silva", "Lima", PARTICIPANT_IP, REVIEWER_IP];

describe("privacy sweep after a whole journey (T6.6)", () => {
  it("no full name, raw IP or audio in D1, KV, logs, LangSmith traces or the CSV reports", async () => {
    const { traces, outbound, csv, audio } = await journey();
    const { tables, kv: kvText } = await everything();
    // The sweep looks at real data: traces sent, attempts and transcripts stored. (This path writes
    // no log lines: the routes do the logging; test/log-fields.test.ts checks what they log.)
    expect(traces.length).toBeGreaterThan(0);
    expect(tables.attempts).toContain("Maria takes the bus");
    expect(tables.attempt_stt.length).toBeGreaterThan(1000);
    expect(Object.keys(tables)).toEqual(
      expect.arrayContaining([
        "participants",
        "test_results",
        "attempts",
        "attempt_stt",
        "review_events",
        "admin_audit",
      ]),
    );

    // A slice of the recording's samples, as base64 and as raw bytes, must appear nowhere.
    const samples = audio.slice(44 + 8000, 44 + 8600);
    const audioBase64 = btoa(String.fromCharCode(...samples));
    const audioLatin1 = String.fromCharCode(...samples.slice(0, 64));

    const places: Record<string, string> = {
      ...Object.fromEntries(Object.entries(tables).map(([t, text]) => [`D1 ${t}`, text])),
      KV: kvText,
      logs: logs.join("\n"),
      "LangSmith traces": traces.join("\n"),
      "requests to providers (JSON bodies)": outbound.join("\n"),
      "CSV reports": csv,
    };
    for (const [place, text] of Object.entries(places)) {
      for (const needle of FORBIDDEN) expect(text, `${needle} in ${place}`).not.toContain(needle);
      expect(text, `audio in ${place}`).not.toContain(audioBase64);
      expect(text, `audio in ${place}`).not.toContain(audioLatin1);
    }
    // The display names are what the public sees.
    expect(tables.participants).toContain("Ana S.");
    expect(tables.review_events).toContain("Maria L.");
  });

  it("stores consent, the display name, a hashed IP and a delete date 90 days on", async () => {
    const { participantId } = await journey();
    const row = await db
      .prepare(
        "SELECT display_name, consent_at, ip_hash, created_at, delete_after FROM participants WHERE id = ?1",
      )
      .bind(participantId)
      .first<{
        display_name: string;
        consent_at: number;
        ip_hash: string;
        created_at: number;
        delete_after: number;
      }>();
    expect(row?.display_name).toBe("Ana S.");
    expect(row?.consent_at).toBe(NOW.getTime());
    expect(row?.ip_hash).toBe(await hashIp(PARTICIPANT_IP, CONFIG.ipHashSalt));
    expect(row?.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect((row?.delete_after ?? 0) - (row?.created_at ?? 0)).toBe(90 * DAY);
    // Reviews keep the reviewer's IP only as a hash too.
    const review = await db
      .prepare("SELECT ip_hash FROM review_events")
      .first<{ ip_hash: string }>();
    expect(review?.ip_hash).toBe(await hashIp(REVIEWER_IP, CONFIG.ipHashSalt));
  });

  /** Rows that still point at the participant or their result. */
  async function leftOver(participantId: string, resultId: number) {
    const one = async (sql: string, ...binds: unknown[]) =>
      (
        await db
          .prepare(sql)
          .bind(...binds)
          .first<{ n: number }>()
      )?.n ?? 0;
    return {
      participants: await one(
        "SELECT COUNT(*) AS n FROM participants WHERE id = ?1",
        participantId,
      ),
      results: await one(
        "SELECT COUNT(*) AS n FROM test_results WHERE participant_id = ?1",
        participantId,
      ),
      attempts: await one(
        "SELECT COUNT(*) AS n FROM attempts WHERE participant_id = ?1",
        participantId,
      ),
      stt: await one("SELECT COUNT(*) AS n FROM attempt_stt"),
      words: await one("SELECT COUNT(*) AS n FROM attempt_step"),
      steps: await one(
        "SELECT COUNT(*) AS n FROM test_step_result WHERE test_results_id = ?1",
        resultId,
      ),
      reviews: await one(
        "SELECT COUNT(*) AS n FROM review_events WHERE test_results_id = ?1",
        resultId,
      ),
    };
  }
  const NOTHING = {
    participants: 0,
    results: 0,
    attempts: 0,
    stt: 0,
    words: 0,
    steps: 0,
    reviews: 0,
  };

  it('"Delete my result" from the participant\'s browser leaves nothing about them', async () => {
    const { participantId, browserId, resultId } = await journey();
    expect((await leftOver(participantId, resultId)).attempts).toBeGreaterThan(0);
    const outcome = await deleteOwnResult({ db, kv, resultId, browserId });
    expect(outcome).toEqual({ outcome: "deleted", participantDeleted: true });
    expect(await leftOver(participantId, resultId)).toEqual(NOTHING);
    expect((await everything()).tables.participants).not.toContain("Ana S.");
  });

  it("the 90-day job leaves nothing about them; a day earlier it keeps everything", async () => {
    const { participantId, resultId } = await journey();
    expect(await deleteExpiredParticipants(db, new Date(NOW.getTime() + 89 * DAY))).toBe(0);
    expect((await leftOver(participantId, resultId)).participants).toBe(1);
    expect(await deleteExpiredParticipants(db, new Date(NOW.getTime() + 90 * DAY + 1))).toBe(1);
    expect(await leftOver(participantId, resultId)).toEqual(NOTHING);
  });
});
