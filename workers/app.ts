import { createRequestHandler } from "react-router";

import { adminGate } from "~/lib/admin-auth";
import { runAlertCheck } from "~/lib/alerts";
import { loadMonitoringConfig } from "~/lib/config";
import { alertNotifier } from "~/lib/email";
import { internalError } from "~/lib/errors";
import { clientIp } from "~/lib/ip";
import { checkApiRateLimit } from "~/lib/limits";
import { log } from "~/lib/log";
import { recordRequest } from "~/lib/metrics";
import { deleteExpiredParticipants } from "~/lib/retention";
import { finaliseResponse, isApiPath, routeOf, withRequestId } from "~/lib/request";

/** Daily at 03:00 UTC (wrangler.jsonc `triggers`); the other cron is the hourly alert check. */
const RETENTION_CRON = "0 3 * * *";

/**
 * A refused request's body is never read. Left unread, the local dev and preview proxy breaks the
 * connection for the next request (seen in T5.2), so small bodies (JSON, forms) are read and
 * dropped; a large one (audio) is cancelled rather than read.
 */
async function discardBody(request: Request): Promise<void> {
  if (!request.body) return;
  const length = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(length) && length <= 64 * 1024) {
    await request.arrayBuffer().catch(() => undefined);
  } else {
    await request.body.cancel().catch(() => undefined);
  }
}

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export default {
  async fetch(request, env, ctx) {
    const started = new Date();
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);
    const requestLog = log.with({ requestId, route: routeOf(url), method: request.method });

    let response: Response;
    try {
      const refused =
        (await checkApiRateLimit(env.API_RATE_LIMITER, url, clientIp(request))) ??
        // T5.2: admin requests need a session (API) and must be same-origin when they change something.
        (await adminGate(request, env.KV));
      if (refused) await discardBody(request);
      response = refused ?? (await requestHandler(withRequestId(request, requestId)));
    } catch (error) {
      // Errors inside loaders and actions are logged by handleError in entry.server.tsx.
      requestLog.error("unhandled_exception", { error });
      response = isApiPath(url.pathname)
        ? internalError(requestId)
        : new Response("Something went wrong.", { status: 500 });
    }
    response = finaliseResponse(response, url, requestId);

    const status = response.status;
    const fields = { status, latencyMs: Date.now() - started.getTime() };
    if (status >= 500) requestLog.error("request", fields);
    else requestLog.info("request", fields);

    ctx.waitUntil(
      recordRequest(env.DB, started, status).catch((error: unknown) =>
        requestLog.warn("metrics_write_failed", { error }),
      ),
    );
    return response;
  },

  async scheduled(controller, env, ctx) {
    const cronLog = log.with({ cron: controller.cron });
    const now = new Date(controller.scheduledTime);
    if (controller.cron === RETENTION_CRON) {
      // T1.5: participants past their 90 days, with all their data.
      ctx.waitUntil(
        deleteExpiredParticipants(env.DB, now)
          .then((deleted) => cronLog.info("retention_run", { deleted }))
          .catch((error: unknown) => cronLog.error("retention_failed", { error })),
      );
      return;
    }
    const { dailySttMinutesCap } = loadMonitoringConfig(env as unknown as Record<string, unknown>);
    ctx.waitUntil(
      runAlertCheck({
        db: env.DB,
        kv: env.KV,
        notify: alertNotifier(env as unknown as Record<string, unknown>, env.APP_ENV),
        dailySttMinutesCap,
        now,
        log: cronLog,
      })
        .then((sent) => cronLog.info("alert_check", { sent: sent.map((alert) => alert.kind) }))
        .catch((error: unknown) => cronLog.error("alert_check_failed", { error })),
    );
  },
} satisfies ExportedHandler<Env>;
