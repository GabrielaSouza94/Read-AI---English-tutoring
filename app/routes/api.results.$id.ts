/**
 * GET /api/results/:id: a finished result's details for the portal (T4.2); 404 for an unknown,
 * hidden or unfinished one.
 * DELETE /api/results/:id: "Delete my result" (T1.5; BR-RULE-11). Allowed only from the browser
 * that created the result; 204 when deleted, 403 for another browser, 404 for an unknown id.
 */
import { env } from "cloudflare:workers";

import { readBrowserIdCookie } from "~/lib/browser-id";
import { apiError } from "~/lib/errors";
import { log } from "~/lib/log";
import { getResultDetails, publicDetails } from "~/lib/result-details";
import { deleteOwnResult } from "~/lib/retention";

import type { Route } from "./+types/api.results.$id";

const parseId = (raw: string) => (/^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null);

export async function loader({ params }: Route.LoaderArgs) {
  const resultId = parseId(params.id);
  const details = resultId === null ? null : await getResultDetails(env.DB, resultId);
  if (!details) return apiError("NOT_FOUND", "This result does not exist.");
  return Response.json(publicDetails(details), { headers: { "Cache-Control": "no-store" } });
}

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== "DELETE") {
    return apiError("VALIDATION_FAILED", "Use DELETE to delete a result.");
  }
  const resultId = parseId(params.id);
  if (resultId === null) return apiError("NOT_FOUND", "This result does not exist.");

  const { outcome, participantDeleted } = await deleteOwnResult({
    db: env.DB,
    kv: env.KV,
    resultId,
    browserId: readBrowserIdCookie(request),
  });
  if (outcome === "not_found") return apiError("NOT_FOUND", "This result does not exist.");
  if (outcome === "forbidden") {
    return apiError("FORBIDDEN", "Only the browser that took this test can delete its result.");
  }
  log.info("result_deleted", { resultId, participantDeleted });
  return new Response(null, { status: 204 });
}
