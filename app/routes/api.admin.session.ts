/** GET /api/admin/session (T5.2): who is signed in, `{ email }`; 401 without a session. */
import { env } from "cloudflare:workers";

import { requireAdmin } from "~/lib/admin-auth";

import type { Route } from "./+types/api.admin.session";

export async function loader({ request }: Route.LoaderArgs) {
  const session = await requireAdmin(env.KV, request);
  if (session instanceof Response) return session;
  return Response.json({ email: session.email }, { headers: { "Cache-Control": "no-store" } });
}
