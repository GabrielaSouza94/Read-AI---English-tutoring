/**
 * GET /api/portal/sessions?status=active|completed|needs_review&q=&test=&group=&page= (T4.1):
 * one page of a portal list. Public; hidden participants are never returned.
 */
import { env } from "cloudflare:workers";

import { apiError } from "~/lib/errors";
import { listPortal, parsePortalQuery } from "~/lib/portal";

import type { Route } from "./+types/api.portal.sessions";

export async function loader({ request }: Route.LoaderArgs) {
  const params = new URL(request.url).searchParams;
  const query = parsePortalQuery(params, params.get("status"));
  if (!query) {
    return apiError("VALIDATION_FAILED", "Unknown list.", {
      fields: { status: "Use active, completed or needs_review." },
    });
  }
  return Response.json(await listPortal(env.DB, query, new Date()), {
    headers: { "Cache-Control": "no-store" },
  });
}
