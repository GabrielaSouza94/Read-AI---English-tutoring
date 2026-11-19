/**
 * Gemini generateContent (TRD §6.3) with JSON output constrained by a JSON Schema.
 * S-2: 15 s timeout, one retry; the caller falls back to generic feedback after that.
 */
import { callWithRetry, type CallPolicy, ProviderError } from "./http";
import type { Role } from "./prompts";

export const GEMINI_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
export const GEMINI_TIMEOUT_MS = 15_000;

export type GeminiUsage = { inputTokens: number; outputTokens: number };
export type GeminiReply = { text: string; usage: GeminiUsage };

type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
};

/** The request body: system messages become the system instruction, the rest the conversation. */
export function geminiRequest(
  messages: { role: Role; content: string }[],
  schema: unknown,
): Record<string, unknown> {
  const system = messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
  return {
    ...(system.length > 0 ? { systemInstruction: { parts: system } } : {}),
    contents: messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
    generationConfig: {
      responseMimeType: "application/json",
      ...(schema === undefined ? {} : { responseJsonSchema: schema }),
      temperature: 0.4,
    },
  };
}

/** The model's text, which should be JSON. Throws ProviderError when there is none. */
export async function generateJson(
  apiKey: string,
  messages: { role: Role; content: string }[],
  schema: unknown,
  policy: Partial<CallPolicy> = {},
): Promise<GeminiReply> {
  const response = await callWithRetry(
    "gemini",
    GEMINI_URL,
    {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(geminiRequest(messages, schema)),
    },
    { timeoutMs: GEMINI_TIMEOUT_MS, ...policy },
  );
  let body: GeminiResponse;
  try {
    body = (await response.json()) as GeminiResponse;
  } catch {
    throw new ProviderError("gemini", "response is not valid JSON");
  }
  const candidate = body.candidates?.[0];
  const text = candidate?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
  if (text === "") {
    throw new ProviderError(
      "gemini",
      `no text in response (${candidate?.finishReason ?? "no candidate"})`,
    );
  }
  return {
    text,
    usage: {
      inputTokens: body.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: body.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}
