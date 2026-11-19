/**
 * T3.3: Azure scores a long read in parallel chunks, counts every call in `metrics_hourly`, and
 * turns one chunk failing twice into `provider_error`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SEED_TESTS } from "../app/db/seed-data";
import { scoreWithAzure } from "../app/lib/azure-score";
import { parseDeepgramResponse } from "../app/lib/deepgram";
import { readHour } from "../app/lib/metrics";
import { applyMigrations, createTestDatabase, type TestD1 } from "./d1";
import { getFixture, loadFixtureAudio, loadFixtureResponses } from "./fixtures/fixtures";

let db: TestD1;
let dispose: () => Promise<void>;

beforeEach(async () => {
  ({ db, dispose } = await createTestDatabase());
  await applyMigrations(db);
});

afterEach(async () => {
  await dispose();
});

const AT = new Date("2026-11-08T11:05:00Z");
const HOUR = "2026-11-08T11";
const ACCOUNT = { key: "test-key", region: "brazilsouth" };

function stepSentences(id: string): string[] {
  const fixture = getFixture(id);
  const test = SEED_TESTS.find((t) => t.id === fixture.testId);
  if (!test) throw new Error(`unknown test ${fixture.testId}`);
  return test.sentences.slice(0, fixture.sentenceCount);
}

const referenceOf = (init: RequestInit) => {
  const header = new Headers(init.headers).get("pronunciation-assessment") ?? "";
  const json = new TextDecoder().decode(Uint8Array.from(atob(header), (c) => c.charCodeAt(0)));
  return (JSON.parse(json) as { ReferenceText: string }).ReferenceText;
};

/** Answers each chunk with its saved response; `failing` chunks (by reference text) answer 503. */
function savedAzure(id: string, failing: (referenceText: string) => boolean = () => false) {
  const saved = loadFixtureResponses(id).azure;
  const calls: { referenceText: string; bytes: number }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = async (_url: string, init: RequestInit) => {
    const referenceText = referenceOf(init);
    calls.push({ referenceText, bytes: (init.body as Uint8Array).length });
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    if (failing(referenceText)) return new Response("", { status: 503 });
    const chunk = saved.find((c) => c.referenceText === referenceText);
    if (!chunk) return new Response("", { status: 400 });
    return new Response(JSON.stringify(chunk.response));
  };
  return { calls, fetchImpl, maxInFlight: () => maxInFlight };
}

const score = (id: string, fetchImpl: (url: string, init: RequestInit) => Promise<Response>) =>
  scoreWithAzure(
    {
      db,
      account: ACCOUNT,
      now: () => AT,
      policy: { timeoutMs: 1000, retryDelayMs: 0, fetchImpl },
    },
    loadFixtureAudio(id),
    stepSentences(id),
    parseDeepgramResponse(loadFixtureResponses(id).deepgram).words,
  );

describe("scoreWithAzure (T3.3)", () => {
  it("a short step is one call; its metrics come back", async () => {
    const azure = savedAzure("t1-clean");
    const result = await score("t1-clean", azure.fetchImpl);
    expect(result).toMatchObject({ ok: true, chunks: 1, metrics: { accuracy: 96, wcpm: 182 } });
    expect(azure.calls).toHaveLength(1);
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 1, providerErrors: 0 });
  });

  it("a 61-second read is scored in 3 chunks in parallel, each under 30 s of audio", async () => {
    const azure = savedAzure("t4-long");
    const result = await score("t4-long", azure.fetchImpl);
    expect(result).toMatchObject({
      ok: true,
      chunks: 3,
      metrics: { wcpm: 113, completeness: expect.closeTo(99.13, 2) },
    });
    expect(azure.calls).toHaveLength(3);
    expect(azure.maxInFlight()).toBe(3);
    for (const call of azure.calls) expect(call.bytes).toBeLessThanOrEqual(44 + 30 * 32_000);
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 3, providerErrors: 0 });
  });

  it("one chunk failing twice gives provider_error, and only that call counts as failed", async () => {
    const second = loadFixtureResponses("t4-long").azure[1].referenceText;
    const azure = savedAzure("t4-long", (text) => text === second);
    expect(await score("t4-long", azure.fetchImpl)).toEqual({ ok: false, error: "provider_error" });
    expect(azure.calls.filter((c) => c.referenceText === second)).toHaveLength(2); // one retry
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 3, providerErrors: 1 });
  });

  it("silence is a zero score, not a provider error", async () => {
    const result = await score("t1-silence", savedAzure("t1-silence").fetchImpl);
    expect(result).toMatchObject({ ok: true, metrics: { accuracy: 0, wcpm: 0 } });
  });
});
