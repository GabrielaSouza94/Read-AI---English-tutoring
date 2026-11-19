/**
 * POST /api/admin/actions (T5.3): `{ action, id }` with action one of hide, unhide, delete (result
 * id), revert, trust, untrust (review id), pause, resume, test-alert (no id). 200 `{ outcome: "done" |
 * "unchanged" }`; 400 for an unknown action; 404 for an unknown id. Admin session required.
 */
import { env } from "cloudflare:workers";

import { parseAdminCommand, runAdminCommand } from "~/lib/admin";
import { requireAdmin } from "~/lib/admin-auth";
import { alertNotifier } from "~/lib/email";
import { apiError } from "~/lib/errors";
import { log } from "~/lib/log";
import { requestIdOf } from "~/lib/request";

import type { Route } from "./+types/api.admin.actions";

export async function loader() {
  return apiError("VALIDATION_FAILED", "Use POST to run an admin action.");
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") {
    return apiError("VALIDATION_FAILED", "Use POST to run an admin action.");
  }
  const session = await requireAdmin(env.KV, request);
  if (session instanceof Response) return session;
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const command = parseAdminCommand(body.action, body.id);
  if (!command) return apiError("VALIDATION_FAILED", "Unknown action, or the id is missing.");

  const outcome = await runAdminCommand(
    {
      db: env.DB,
      kv: env.KV,
      adminId: session.adminId,
      requestId: requestIdOf(request),
      now: new Date(),
      notify: alertNotifier(env as unknown as Record<string, unknown>, env.APP_ENV),
    },
    command,
  );
  if (outcome === "not_found")
    return apiError("NOT_FOUND", "That result or review does not exist.");
  log.info("admin_action", { action: command.action, id: command.id, outcome });
  return Response.json({ outcome }, { headers: { "Cache-Control": "no-store" } });
}
