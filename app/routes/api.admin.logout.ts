/** POST /api/admin/logout (T5.2): ends the session and clears the cookie; 204. */
import { env } from "cloudflare:workers";

import { adminLogout } from "~/lib/admin-auth";
import { apiError } from "~/lib/errors";
import { requestIdOf } from "~/lib/request";

import type { Route } from "./+types/api.admin.logout";

export async function loader() {
  return apiError("VALIDATION_FAILED", "Use POST to log out.");
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return apiError("VALIDATION_FAILED", "Use POST to log out.");
  return adminLogout({ db: env.DB, kv: env.KV, request, requestId: requestIdOf(request) });
}
