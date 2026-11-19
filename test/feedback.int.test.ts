/**
 * T3.5: feedback for both scorers, the fallback when Gemini is down or answers badly, traces with
 * ids only, and the prompt cache (memory, then KV, then the bundled prompt).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FALLBACK_MESSAGES, generateFeedback, type ScorerResult } from "../app/lib/feedback";
import { GEMINI_URL } from "../app/lib/gemini";
import { LANGSMITH_API_URL, type TraceRun } from "../app/lib/langsmith";
import { readHour } from "../app/lib/metrics";
import {
  BUNDLED_COMMIT,
  getFeedbackPrompt,
  promptKvKey,
  promptMemory,
} from "../app/lib/prompt-cache";
import { FEEDBACK_PROMPT, feedbackManifest, SAMPLE_FEEDBACK_INPUT } from "../app/lib/prompts";
import { applyMigrations, createTestDatabase, type TestD1, type TestKV } from "./d1";

let db: TestD1;
let kv: TestKV;
let dispose: () => Promise<void>;

beforeEach(async () => {
  ({ db, kv, dispose } = await createTestDatabase());
  await applyMigrations(db);
  promptMemory.clear();
});

afterEach(async () => {
  await dispose();
});

const AT = new Date("2026-11-08T12:00:00Z");
const HOUR = "2026-11-08T12";
const LANGSMITH = {
  apiKey: "ls-key",
  project: "read-ai-test",
  feedbackPromptId: "read-ai-feedback",
};
const CONTEXT = { attemptId: "att-1", participantId: "par-9", testId: 1, stepNumber: 2 };
/** The participant's display name: it must never appear in a trace. */
const DISPLAY_NAME = "Zelda Quill";

const STEP = {
  expectedSentences: SAMPLE_FEEDBACK_INPUT.expectedSentences,
  thresholds: SAMPLE_FEEDBACK_INPUT.thresholds,
};

const result = (scorer: "deepgram" | "azure"): ScorerResult => ({
  scorer,
  metrics: {
    wcpm: 52,
    accuracy: 88,
    fluency: 63,
    ...(scorer === "azure" ? { completeness: 94 } : {}),
  },
  transcript:
    "maria takes the bus to work every morning today it is raining so she brings her umbrella",
  candidates: [
    { index: 11, word: "raining," },
    { index: 17, word: "umbrella." },
  ],
  skipped: [{ index: 16, word: "blue" }],
  added: [],
});

const GOOD = {
  listOfWordsToHighlight: ["raining", "umbrella", "notInText"],
  feedback: "You kept a steady pace. Practise raining and umbrella.",
  wordsSkipped: ["blue"],
  wordsAdded: [],
};
const geminiReply = (output: unknown) =>
  new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: typeof output === "string" ? output : JSON.stringify(output) }],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 420, candidatesTokenCount: 100 },
    }),
  );

type Behaviour = "good" | "hang" | "invalid" | "500";

/** Routes Gemini, Prompt Hub and trace requests; records what each one received. */
function services(
  gemini: Behaviour[],
  { hub = "ok" as "ok" | "down", traces = "ok" as "ok" | "down" } = {},
) {
  const geminiCalls: unknown[] = [];
  const traceBodies: string[] = [];
  let pulls = 0;
  const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
    if (url === GEMINI_URL) {
      const behaviour = gemini[geminiCalls.length] ?? "good";
      geminiCalls.push(JSON.parse(init.body as string));
      if (behaviour === "hang") {
        return new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
        );
      }
      if (behaviour === "500") return new Response("", { status: 500 });
      return geminiReply(behaviour === "invalid" ? { feedback: "Nice." } : GOOD);
    }
    if (url.startsWith(`${LANGSMITH_API_URL}/commits/`)) {
      pulls++;
      if (hub === "down") return new Response("", { status: 503 });
      return Response.json({ commit_hash: "hub123", manifest: feedbackManifest() });
    }
    if (url === `${LANGSMITH_API_URL}/runs`) {
      traceBodies.push(init.body as string);
      return traces === "down" ? new Response("", { status: 500 }) : new Response("{}");
    }
    throw new Error(`unexpected request to ${url}`);
  };
  return { fetchImpl, geminiCalls, traceBodies, pulls: () => pulls };
}

const run = (
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  langsmith = LANGSMITH,
) =>
  generateFeedback(
    {
      db,
      kv,
      geminiApiKey: "gm-key",
      langsmith,
      now: () => AT,
      policy: { timeoutMs: 50, retryDelayMs: 0, fetchImpl },
    },
    CONTEXT,
    STEP,
    [result("deepgram"), result("azure")],
  );

describe("generateFeedback (T3.5)", () => {
  it("valid feedback for both scorers, from parallel Gemini calls", async () => {
    const s = services(["good", "good"]);
    const feedback = await run(s.fetchImpl);

    expect(feedback.map((f) => [f.scorer, f.source])).toEqual([
      ["deepgram", "gemini"],
      ["azure", "gemini"],
    ]);
    expect(feedback[0]).toMatchObject({
      feedback: GOOD.feedback,
      highlightedWords: ["raining", "umbrella"], // "notInText" dropped
      wordsSkipped: ["blue"],
      promptCommit: "hub123",
    });
    expect(s.geminiCalls).toHaveLength(2);
    expect(JSON.stringify(s.geminiCalls[0])).toContain("Deepgram");
    expect(JSON.stringify(s.geminiCalls[1])).toContain("Completeness: 94%");
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 2, providerErrors: 0 });
  });

  it("Gemini timeout twice: fallback feedback, and the attempt still gets an answer", async () => {
    const s = services(["hang", "hang", "hang", "hang"]);
    const feedback = await run(s.fetchImpl);

    for (const f of feedback) {
      expect(f).toMatchObject({
        source: "fallback",
        feedback: FALLBACK_MESSAGES.withWords,
        highlightedWords: ["raining", "umbrella"],
        raw: null,
      });
    }
    expect(s.geminiCalls).toHaveLength(4); // one retry each
    expect(await readHour(db, HOUR)).toMatchObject({ providerCalls: 2, providerErrors: 2 });
  });

  it("output that fails the schema falls back, keeping the raw text", async () => {
    const s = services(["invalid", "good"]);
    const [deepgram, azure] = await run(s.fetchImpl);
    expect(deepgram).toMatchObject({
      source: "fallback",
      raw: JSON.stringify({ feedback: "Nice." }),
    });
    expect(azure.source).toBe("gemini");
  });

  it("traces each call with ids, step and scorer, and never a name", async () => {
    const s = services(["good", "500", "500"]);
    await run(s.fetchImpl);

    expect(s.traceBodies).toHaveLength(2);
    const traces = s.traceBodies.map((body) => JSON.parse(body) as TraceRun);
    expect(traces.map((t) => t.extra.metadata)).toEqual([
      expect.objectContaining({
        attempt_id: "att-1",
        participant_id: "par-9",
        test_id: 1,
        step: 2,
        scorer: "deepgram",
        fallback: false,
      }),
      expect.objectContaining({ scorer: "azure", fallback: true }),
    ]);
    expect(traces[0]).toMatchObject({ run_type: "llm", session_name: "read-ai-test" });
    expect(traces[1].error).toBe("gemini: returned 500");
    for (const body of s.traceBodies) {
      expect(body).not.toMatch(/display_?name|participant_?name/i);
      expect(body).not.toContain(DISPLAY_NAME);
    }
  });

  it("a failing trace never changes the feedback", async () => {
    const s = services(["good", "good"], { traces: "down" });
    const feedback = await run(s.fetchImpl);
    expect(feedback.every((f) => f.source === "gemini")).toBe(true);
  });

  it("without LangSmith settings, uses the bundled prompt and sends no traces", async () => {
    const s = services(["good", "good"]);
    const feedback = await run(s.fetchImpl, null as never);
    expect(feedback[0].promptCommit).toBe(BUNDLED_COMMIT);
    expect(s.pulls()).toBe(0);
    expect(s.traceBodies).toHaveLength(0);
  });
});

describe("getFeedbackPrompt (T3.5, S-2)", () => {
  const get = (fetchImpl: (url: string, init: RequestInit) => Promise<Response>, at = AT) =>
    getFeedbackPrompt({
      kv,
      langsmith: LANGSMITH,
      now: () => at,
      policy: { timeoutMs: 50, retryDelayMs: 0, fetchImpl },
    });

  it("pulls once, reuses the copy for 5 minutes, then pulls again", async () => {
    const s = services([]);
    expect((await get(s.fetchImpl)).source).toBe("hub");
    expect((await get(s.fetchImpl, new Date(AT.getTime() + 4 * 60_000))).source).toBe("memory");
    expect(s.pulls()).toBe(1);
    expect((await get(s.fetchImpl, new Date(AT.getTime() + 5 * 60_000))).source).toBe("hub");
    expect(s.pulls()).toBe(2);
  });

  it("keeps the last-known copy in KV, and uses it when the Hub is down", async () => {
    await get(services([]).fetchImpl);
    expect(await kv.get(promptKvKey("read-ai-feedback"))).toContain("hub123");

    promptMemory.clear(); // a new isolate
    const down = services([], { hub: "down" });
    const prompt = await get(down.fetchImpl);
    expect(prompt).toMatchObject({ source: "kv", commitHash: "hub123" });
    expect(prompt.prompt.messages).toEqual(FEEDBACK_PROMPT.messages);
  });

  it("falls back to the bundled prompt when the Hub is down and KV is empty", async () => {
    const prompt = await get(services([], { hub: "down" }).fetchImpl);
    expect(prompt).toMatchObject({ source: "bundled", commitHash: BUNDLED_COMMIT });
  });
});
