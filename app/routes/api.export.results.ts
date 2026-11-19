/**
 * GET /api/export/results.csv?test=&group= (T4.3): the Final results report: one row per finished test. Public, like
 * the portal; display names only, hidden participants left out.
 */
import { env } from "cloudflare:workers";

import { csvResponse, toCsv } from "~/lib/csv";
import { RESULT_HEADERS, resultRows, parseExportFilters } from "~/lib/exports";

import type { Route } from "./+types/api.export.results";

export async function loader({ request }: Route.LoaderArgs) {
  const filters = parseExportFilters(new URL(request.url).searchParams);
  const rows = await resultRows(env.DB, filters);
  return csvResponse("read-ai-results.csv", toCsv(RESULT_HEADERS, rows));
}
