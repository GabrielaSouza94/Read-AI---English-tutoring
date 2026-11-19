/**
 * POST /api/results/:id/finalize: finalizes the participant's finished test and returns its
 * result (T3.7). Idempotent: a repeat call, or a reload of the completion page, returns the
 * stored result unchanged.
 */
import { env } from "cloudflare:workers";

import { readBrowserIdCookie } from "~/lib/browser-id";
import { apiError } from "~/lib/errors";
import { finalizeResult } from "~/lib/finalize";
import { log } from "~/lib/log";
import { findParticipant, readGroupCodeCookie } from "~/lib/session-start";

import type { Route } from "./+types/api.results.$id.finalize";

export async function action({ request, params }: Route.ActionArgs) {
  const now = new Date();
  const resultId = /^[1-9]\d{0,9}$/.test(params.id) ? Number(params.id) : null;
  if (resultId === null) return apiError("NOT_FOUND", "This result does not exist.");

  const browserId = readBrowserIdCookie(request);
  const participant = browserId ? await findParticipant(env.DB, browserId, now) : null;
  if (!participant) return apiError("NOT_FOUND", "Please start at the start page first.");

  const result = await finalizeResult({
    db: env.DB,
    kv: env.KV,
    participantId: participant.id,
    resultId,
    groupCode: readGroupCodeCookie(request),
    now,
  });
  if (result instanceof Response) return result;
  log.info("result_finalized", {
    participantId: participant.id,
    resultId,
    reviewStatus: result.reviewStatus,
  });
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
