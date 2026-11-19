/**
 * T3.2: the Deepgram call retries once (S-2), counts every call in `metrics_hourly`, and turns
 * a second failure into `provider_error`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { scoreWithDeepgram } from "../app/lib/deepgram";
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

const AT = new Date("2026-11-08T10:15:00Z");
const HOUR = "2026-11-08T10";
const FIXTURE = "t1-clean";

/** Waits until the call's timeout aborts it, like a provider that never answers. */
const hang = (_url: string, init: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });

const ok = () => new Response(JSON.stringify(loadFixtureResponses(FIXTURE).deepgram));

function scripted(steps: ("hang" | "500" | "ok")[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const step = steps[calls.length - 1];
    if (step === "hang") return hang(url, init);
    if (step === "500") return new Response("", { status: 500 });
    return ok();
  };
  return { calls, fetchImpl };
}

const score = (fetchImpl: (url: string, init: RequestInit) => Promise<Response>) =>
  scoreWithDeepgram(
    {
      db,
      apiKey: "test-key",
      now: () => AT,
      policy: { timeoutMs: 50, retryDelayMs: 0, fetchImpl },
    },
    loadFixtureAudio(FIXTURE),
    getFixture(FIXTURE).referenceText,
  );

describe("scoreWithDeepgram (T3.2)", () => {
  it("timeout then success: one retry, metrics returned, one successful call counted", async () => {
    const { calls, fetchImpl } = scripted(["hang", "ok"]);
    const result = await score(fetchImpl);
    expect(calls).toHaveLength(2);
    expect(result).toMatchObject({ ok: true, metrics: { accuracy: 98, wcpm: 188, fluency: 97 } });
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 1, providerErrors: 0 });
  });

  it("two failures: provider_error, and the failed call is counted", async () => {
    const { calls, fetchImpl } = scripted(["hang", "500"]);
    expect(await score(fetchImpl)).toEqual({ ok: false, error: "provider_error" });
    expect(calls).toHaveLength(2);
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 1, providerErrors: 1 });
  });

  it("an invalid response body is a provider_error too", async () => {
    const fetchImpl = async () => new Response("not json");
    expect(await score(fetchImpl)).toEqual({ ok: false, error: "provider_error" });
  });

  it("sends the WAV with the key in the Authorization header, to the T3.2 URL", async () => {
    const { calls, fetchImpl } = scripted(["ok"]);
    await score(fetchImpl);
    const [call] = calls;
    expect(call.url).toBe(
      "https://api.deepgram.com/v1/listen?model=nova-3&language=en-US&smart_format=true&mip_opt_out=true",
    );
    expect(new Headers(call.init.headers).get("authorization")).toBe("Token test-key");
    expect(new Headers(call.init.headers).get("content-type")).toBe("audio/wav");
  });
});
