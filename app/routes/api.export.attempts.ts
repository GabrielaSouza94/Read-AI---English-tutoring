/**
 * GET /api/export/attempts.csv?test=&group= (T4.3): the Attempts report: one row per attempt. Public, like
 * the portal; display names only, hidden participants left out.
 */
import { env } from "cloudflare:workers";

import { csvResponse, toCsv } from "~/lib/csv";
import { ATTEMPT_HEADERS, attemptRows, parseExportFilters } from "~/lib/exports";

import type { Route } from "./+types/api.export.attempts";

export async function loader({ request }: Route.LoaderArgs) {
  const filters = parseExportFilters(new URL(request.url).searchParams);
  const rows = await attemptRows(env.DB, filters);
  return csvResponse("read-ai-attempts.csv", toCsv(ATTEMPT_HEADERS, rows));
}
