/** GET /api/admin/overview (T5.3): usage, recent results and reviews. Admin session required. */
import { env } from "cloudflare:workers";

import { adminOverview } from "~/lib/admin";
import { requireAdmin } from "~/lib/admin-auth";
import { loadMonitoringConfig } from "~/lib/config";

import type { Route } from "./+types/api.admin.overview";

export async function loader({ request }: Route.LoaderArgs) {
  const session = await requireAdmin(env.KV, request);
  if (session instanceof Response) return session;
  const { dailySttMinutesCap } = loadMonitoringConfig(env as unknown as Record<string, unknown>);
  return Response.json(await adminOverview(env.DB, new Date(), dailySttMinutesCap), {
    headers: { "Cache-Control": "no-store" },
  });
}
