/**
 * The feedback prompt, cached (S-2): a pulled prompt is reused for 5 minutes in the isolate's
 * memory. When a pull fails or times out (5 s), the last copy is used: from memory, else the
 * last-known copy in KV, else the prompt bundled in the code (`FEEDBACK_PROMPT`). Feedback never
 * waits on, or fails because of, Prompt Hub.
 */
import type { KVLike } from "./alerts";
import type { LangSmithConfig } from "./config";
import type { CallPolicy } from "./http";
import { pullPrompt, type PulledPrompt } from "./langsmith";
import { log, serialiseError } from "./log";
import { FEEDBACK_PROMPT, type Prompt } from "./prompts";

export const PROMPT_CACHE_MS = 5 * 60_000;
export const BUNDLED_COMMIT = "bundled";

export type CachedPrompt = PulledPrompt & { source: "hub" | "memory" | "kv" | "bundled" };

type Entry = { pulled: PulledPrompt; at: number };

/** Per isolate. Exported for tests, which clear it between cases. */
export const promptMemory = new Map<string, Entry>();

export const promptKvKey = (identifier: string) => `prompt:${identifier}`;

function fromKv(text: string | null): PulledPrompt | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<PulledPrompt>;
    const prompt = value.prompt as Prompt | undefined;
    if (typeof value.commitHash !== "string" || !Array.isArray(prompt?.messages)) return null;
    return { commitHash: value.commitHash, prompt };
  } catch {
    return null;
  }
}

export async function getFeedbackPrompt({
  kv,
  langsmith,
  now = () => new Date(),
  policy = {},
}: {
  kv: KVLike;
  langsmith: LangSmithConfig | null;
  now?: () => Date;
  policy?: Partial<CallPolicy>;
}): Promise<CachedPrompt> {
  if (!langsmith) return { commitHash: BUNDLED_COMMIT, prompt: FEEDBACK_PROMPT, source: "bundled" };
  const identifier = langsmith.feedbackPromptId;
  const at = now().getTime();
  const cached = promptMemory.get(identifier);
  if (cached && at - cached.at < PROMPT_CACHE_MS) return { ...cached.pulled, source: "memory" };

  try {
    const pulled = await pullPrompt(langsmith.apiKey, identifier, policy);
    promptMemory.set(identifier, { pulled, at });
    try {
      await kv.put(promptKvKey(identifier), JSON.stringify(pulled));
    } catch (error) {
      log.warn("prompt_kv_write_failed", { identifier, error: serialiseError(error).message });
    }
    return { ...pulled, source: "hub" };
  } catch (error) {
    log.warn("prompt_pull_failed", { identifier, error: serialiseError(error).message });
  }

  // Keep using the last copy for another 5 minutes before trying the Hub again.
  if (cached) {
    promptMemory.set(identifier, { pulled: cached.pulled, at });
    return { ...cached.pulled, source: "memory" };
  }
  let stored: PulledPrompt | null = null;
  try {
    stored = fromKv(await kv.get(promptKvKey(identifier)));
  } catch (error) {
    log.warn("prompt_kv_read_failed", { identifier, error: serialiseError(error).message });
  }
  if (stored) {
    promptMemory.set(identifier, { pulled: stored, at });
    return { ...stored, source: "kv" };
  }
  return { commitHash: BUNDLED_COMMIT, prompt: FEEDBACK_PROMPT, source: "bundled" };
}
