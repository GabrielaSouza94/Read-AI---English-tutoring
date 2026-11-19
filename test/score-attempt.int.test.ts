/**
 * T3.1: an attempt through the real pipeline, with Deepgram, Azure and Gemini answered from the
 * saved fixture responses: the response schema, the rows written, usage minutes, provider
 * failures, a long chunked read, and no audio anywhere in D1, KV or the logs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { beginTest, submitAttempt, type AttemptResponse } from "../app/lib/assessment";
import { getTest, type TestDetail } from "../app/lib/catalog";
import { DEEPGRAM_LISTEN_URL } from "../app/lib/deepgram";
import { GEMINI_URL } from "../app/lib/gemini";
import { readSpeechMinutes } from "../app/lib/metrics";
import { pipelineScorer } from "../app/lib/score-attempt";
import type { TestSession } from "../app/lib/steps";
import { loadTestSession, saveTestSession, testSessionKey } from "../app/lib/test-session";
import { parseWav } from "../app/lib/wav";
import {
  applyMigrations,
  count,
  createTestDatabase,
  runStatements,
  type TestD1,
  type TestKV,
} from "./d1";
import {
  fixtureStepNumber,
  getFixture,
  loadFixtureAudio,
  loadFixtureResponses,
} from "./fixtures/fixtures";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;
let logs: string[];

const PARTICIPANT = "participant-1";
const NOW = new Date("2026-11-09T10:00:00Z");

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  await db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, created_at, delete_after)
       VALUES (?1, 'Ana S.', 'K7Q2', 'browser-1', 0, 'ip', 0, 0)`,
    )
    .bind(PARTICIPANT)
    .run();
  logs = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => void logs.push(String(line)));
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await dispose();
});

async function testDetail(id: number): Promise<TestDetail> {
  const test = await getTest(db, id);
  if (!test) throw new Error(`test ${id} not seeded`);
  return test;
}

/** Starts the test and moves the session to the fixture's step. */
async function sessionAt(test: TestDetail, stepNumber: number): Promise<TestSession> {
  const begun = await beginTest({
    db,
    kv,
    participantId: PARTICIPANT,
    test,
    ipHash: "ip-a",
    dailySttMinutesCap: 80,
    now: NOW,
  });
  if (begun instanceof Response) throw new Error(`begin refused: ${begun.status}`);
  const session = { ...begun, stepNumber };
  await saveTestSession(kv, session);
  return session;
}

type Down = { deepgram?: boolean; azure?: boolean; gemini?: boolean };

/** Deepgram, Azure and Gemini from the fixture's saved responses; `down` ones answer 503. */
function providers(fixtureId: string, down: Down = {}) {
  const saved = loadFixtureResponses(fixtureId);
  const calls = { deepgram: 0, azure: 0, gemini: 0 };
  const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
    if (url === DEEPGRAM_LISTEN_URL) {
      calls.deepgram++;
      return down.deepgram ? new Response("", { status: 503 }) : Response.json(saved.deepgram);
    }
    if (url.includes(".stt.speech.microsoft.com/")) {
      calls.azure++;
      if (down.azure) return new Response("", { status: 503 });
      const header = new Headers(init.headers).get("pronunciation-assessment") ?? "";
      const reference = (
        JSON.parse(
          new TextDecoder().decode(Uint8Array.from(atob(header), (c) => c.charCodeAt(0))),
        ) as {
          ReferenceText: string;
        }
      ).ReferenceText;
      const chunk = saved.azure.find((c) => c.referenceText === reference);
      return chunk ? Response.json(chunk.response) : new Response("", { status: 400 });
    }
    if (url === GEMINI_URL) {
      calls.gemini++;
      if (down.gemini) return new Response("", { status: 503 });
      const output = {
        listOfWordsToHighlight: [],
        feedback: "You read clearly and at a good pace.",
        wordsSkipped: [],
        wordsAdded: [],
      };
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }],
      });
    }
    throw new Error(`unexpected request to ${url}`);
  };
  return { fetchImpl, calls };
}

function scorerFor(fixtureId: string, down: Down = {}) {
  const { fetchImpl, calls } = providers(fixtureId, down);
  let tick = 0;
  const scorer = pipelineScorer({
    db,
    kv,
    deepgramApiKey: "dg-key",
    azure: { key: "az-key", region: "brazilsouth" },
    geminiApiKey: "gm-key",
    langsmith: null,
    policy: { timeoutMs: 1000, retryDelayMs: 0, fetchImpl },
    clock: () => (tick += 1500),
  });
  return { scorer, calls };
}

/** A fixture of part 1 through `POST /api/attempts`. */
async function attempt(fixtureId: string, down: Down = {}) {
  const fixture = getFixture(fixtureId);
  const stepNumber = fixtureStepNumber(fixture);
  if (stepNumber === null) throw new Error(`${fixtureId} is not the text of a step`);
  const test = await testDetail(fixture.testId);
  const session = await sessionAt(test, stepNumber);
  const { scorer, calls } = scorerFor(fixtureId, down);
  const response = await submitAttempt({
    kv,
    participantId: PARTICIPANT,
    test,
    stepNumber,
    audio: loadFixtureAudio(fixtureId),
    scorer,
    now: NOW,
  });
  return { response, calls, session, test };
}

/**
 * A fixture that is no step's text (the whole story, for chunking), straight through the scorer
 * as a step of all its sentences.
 */
async function scoreWhole(fixtureId: string) {
  const fixture = getFixture(fixtureId);
  const test = await testDetail(fixture.testId);
  const session = await sessionAt(test, 1);
  const wav = loadFixtureAudio(fixtureId);
  const { scorer, calls } = scorerFor(fixtureId);
  const result = await scorer({
    wav,
    durationSec: parseWav(wav).durationSec,
    step: {
      number: 1,
      type: "part",
      sentenceIds: test.sentences.slice(0, fixture.sentenceCount).map((s) => s.id),
    },
    test,
    session,
    now: NOW,
  });
  if (result === "unavailable") throw new Error("scorer unavailable");
  return { result, calls };
}

describe("POST /api/attempts with the real pipeline (T3.1)", () => {
  it("happy path: the documented schema, and every row written", async () => {
    const { response, calls, session } = await attempt("t1-clean");
    expect(response.status).toBe(200);
    const body = (await response.json()) as AttemptResponse;

    expect(body).toMatchObject({
      outcome: "passed",
      passed: true,
      stepNumber: 2,
      done: false,
      highlightedWords: [],
      feedback: {
        deepgram: "You read clearly and at a good pace.",
        azure: "You read clearly and at a good pace.",
      },
      metrics: {
        deepgram: { wcpm: 188, accuracy: 98, fluency: 97 },
        azure: { wcpm: 182, accuracy: 96, fluency: 96, completeness: 100 },
        best: { wcpm: 188, accuracy: 98, fluency: 97 },
      },
    });
    expect(body.attemptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.providerError).toBeUndefined();
    expect(calls).toEqual({ deepgram: 1, azure: 1, gemini: 2 });

    const row = await db
      .prepare(
        "SELECT session_id, step_number, attempt_number, passed, duration_ms FROM attempts WHERE id = ?1",
      )
      .bind(body.attemptId)
      .first();
    expect(row).toEqual({
      session_id: session.sessionId,
      step_number: 1,
      attempt_number: 1,
      passed: 1,
      duration_ms: 1500,
    });
    expect(await count(db, "attempt_step")).toBe(2); // part 1 = sentences 1-2
    expect(await count(db, "attempt_stt")).toBe(1);
  });

  it("adds the recording's length to the day's speech minutes", async () => {
    await attempt("t1-clean");
    const seconds = parseWav(loadFixtureAudio("t1-clean")).durationSec;
    expect(await readSpeechMinutes(db, "2026-11-09")).toBeCloseTo(seconds / 60, 6);
  });

  it("Deepgram down after its retry: Azure scores the attempt, saved with provider_error", async () => {
    const { response, calls } = await attempt("t1-clean", { deepgram: true });
    const body = (await response.json()) as AttemptResponse;
    expect(body).toMatchObject({
      passed: true,
      providerError: "deepgram",
      scorerUnavailable: true,
      metrics: { deepgram: null, best: { wcpm: 182 } },
      feedback: { deepgram: null },
    });
    expect(calls.deepgram).toBe(2);
    const row = await db.prepare("SELECT provider_error, flags FROM attempts").first();
    expect(row).toEqual({ provider_error: "deepgram", flags: "[]" });
  });

  it("both scorers down: a retryable 502, nothing saved, the attempt not counted", async () => {
    const { response } = await attempt("t1-clean", { deepgram: true, azure: true });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: { code: "PROVIDER_ERROR", retryable: true },
    });
    expect(await count(db, "attempts")).toBe(0);
    expect((await loadTestSession(kv, PARTICIPANT, 1))?.attempt).toBe(0);
  });

  it("Gemini down: fallback feedback, and the attempt is still scored and saved", async () => {
    const { response } = await attempt("t1-mispronounced", { gemini: true });
    const body = (await response.json()) as AttemptResponse;
    expect(response.status).toBe(200);
    expect(body.feedback?.azure).toMatch(/^Well done for finishing this reading/);
    expect(await count(db, "attempts")).toBe(1);
  });

  it("a failed step keeps its problem words for the retry, in text order", async () => {
    // Gemini down, so the words are the T3.4 candidates: under loud noise, 8 words (the cap).
    const { response } = await attempt("t1-noise", { gemini: true });
    const body = (await response.json()) as AttemptResponse;
    expect(body).toMatchObject({
      outcome: "retry",
      passed: false,
      highlightedWords: ["Maria", "takes", "the", "bus", "to", "work", "every", "morning"],
    });
    expect((await loadTestSession(kv, PARTICIPANT, 1))?.highlightedWords).toEqual(
      body.highlightedWords,
    );
  });

  it("a 61-second read: Azure waits for Deepgram's timings and scores 3 chunks", async () => {
    const { result, calls } = await scoreWhole("t4-long");
    expect(calls.azure).toBe(3);
    expect(result.metrics?.azure).toMatchObject({
      wcpm: 113,
      completeness: expect.closeTo(99.13, 2),
    });
    expect(await count(db, "attempt_step")).toBe(7); // a full read: every sentence
  });

  it("no audio in D1, KV or the logs", async () => {
    await attempt("t1-clean");
    await scoreWhole("t4-long");
    const wav = loadFixtureAudio("t1-clean");
    const audioBase64 = btoa(String.fromCharCode(...wav.slice(44, 44 + 600)));

    const texts: string[] = [...logs];
    for (const table of ["attempts", "attempt_step", "attempt_stt", "test_results"]) {
      const { results } = await db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>();
      texts.push(JSON.stringify(results));
    }
    texts.push((await kv.get(testSessionKey(PARTICIPANT, 1))) ?? "");
    texts.push((await kv.get(testSessionKey(PARTICIPANT, 4))) ?? "");
    for (const text of texts) {
      expect(text).not.toContain("RIFF");
      expect(text).not.toContain(audioBase64.slice(0, 80));
      expect(text).not.toMatch(/[A-Za-z0-9+/]{400,}/); // no long base64 run of any kind
    }
  });
});
