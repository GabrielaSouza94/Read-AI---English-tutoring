/**
 * POST /api/results/:id/reviews (T5.1; TR-10): a visitor's signed review. 201 with the review and
 * the new final scores; 400, 403 (captcha), 404, 409 `STALE_REVIEW` or 429 otherwise. The logic is
 * in `~/lib/reviews`; this route passes the bindings and records the Turnstile call.
 */
import { env } from "cloudflare:workers";

import { loadStartConfig } from "~/lib/config";
import { apiError } from "~/lib/errors";
import { clientIp, hashIp } from "~/lib/ip";
import { log } from "~/lib/log";
import { recordProviderCall } from "~/lib/metrics";
import { submitReview } from "~/lib/reviews";
import { verifyTurnstile } from "~/lib/turnstile";

import type { Route } from "./+types/api.results.$id.reviews";

export async function loader() {
  return apiError("VALIDATION_FAILED", "Use POST to send a review.");
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== "POST") return apiError("VALIDATION_FAILED", "Use POST to send a review.");
  const resultId = /^[1-9]\d{0,9}$/.test(params.id) ? Number(params.id) : null;
  if (resultId === null) return apiError("NOT_FOUND", "This result does not exist.");

  const config = loadStartConfig(env as unknown as Record<string, unknown>);
  const ip = clientIp(request);
  const now = new Date();
  const response = await submitReview({
    db: env.DB,
    kv: env.KV,
    resultId,
    body: await request.json().catch(() => null),
    ip,
    ipHash: await hashIp(ip, config.ipHashSalt),
    now,
    verifyCaptcha: async (token, ip) => {
      const result = await verifyTurnstile(config.turnstileSecretKey, token, ip);
      await recordProviderCall(env.DB, now, result.ok || result.reason === "invalid");
      if (!result.ok && result.reason === "unavailable") log.warn("turnstile_unavailable");
      return result;
    },
  });
  // Never the reviewer's name or note: ids and the outcome only.
  if (response.status === 201) log.info("review_saved", { resultId });
  else log.info("review_refused", { resultId, status: response.status });
  return response;
}
