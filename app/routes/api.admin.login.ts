/**
 * POST /api/admin/login (T5.2): `{ email, password }` → 204 with the session cookie; 401 for a
 * wrong email or password; 429 after 5 failures from the IP in 15 minutes. The gate in the Worker
 * has already rejected a cross-origin request. The logic is in `~/lib/admin-auth`.
 */
import { env } from "cloudflare:workers";

import { adminLogin } from "~/lib/admin-auth";
import { loadAdminConfig } from "~/lib/config";
import { apiError } from "~/lib/errors";
import { clientIp, hashIp } from "~/lib/ip";
import { log } from "~/lib/log";
import { requestIdOf } from "~/lib/request";

import type { Route } from "./+types/api.admin.login";

export async function loader() {
  return apiError("VALIDATION_FAILED", "Use POST to log in.");
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return apiError("VALIDATION_FAILED", "Use POST to log in.");
  const { ipHashSalt } = loadAdminConfig(env as unknown as Record<string, unknown>);
  const response = await adminLogin({
    db: env.DB,
    kv: env.KV,
    request,
    ipHash: await hashIp(clientIp(request), ipHashSalt),
    body: await request.json().catch(() => null),
    now: new Date(),
    requestId: requestIdOf(request),
  });
  if (response.status === 204) log.info("admin_login");
  else log.warn("admin_login_failed", { status: response.status });
  return response;
}
