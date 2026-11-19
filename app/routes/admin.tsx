/**
 * /admin (T5.2, T5.3; UC-3): the login form, or, once signed in, the admin console: usage and the
 * kill switch, recent results (hide, unhide, delete) and recent reviews (revert, trust). Every
 * form works without JavaScript; each action is audited (`~/lib/admin`). Not linked from the site,
 * and not indexed.
 */
import { env } from "cloudflare:workers";
import { data, Form, Link, redirect, useNavigation } from "react-router";

import {
  type AdminCommandName,
  type AdminResult,
  type AdminReview,
  adminOverview,
  parseAdminCommand,
  runAdminCommand,
  type Usage,
} from "~/lib/admin";
import { adminLogin, adminLogout, readAdminSession } from "~/lib/admin-auth";
import { loadAdminConfig, loadMonitoringConfig } from "~/lib/config";
import { alertNotifier } from "~/lib/email";
import { clientIp, hashIp } from "~/lib/ip";
import { log } from "~/lib/log";
import { requestIdOf } from "~/lib/request";

import type { Route } from "./+types/admin";

export function meta() {
  return [{ title: "Admin · Read AI" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const session = await readAdminSession(env.KV, request);
  const headers = { "Cache-Control": "no-store" };
  if (!session) return data({ email: null, overview: null }, { headers });
  const { dailySttMinutesCap } = loadMonitoringConfig(env as unknown as Record<string, unknown>);
  const overview = await adminOverview(env.DB, new Date(), dailySttMinutesCap);
  return data({ email: session.email, overview }, { headers });
}

const DONE: Record<AdminCommandName, string> = {
  hide: "Hidden: the participant and all their results are no longer public.",
  unhide: "Shown again on the portal.",
  delete: "Result deleted.",
  revert: "Review reverted; the final scores were recalculated.",
  trust: "Reviewer trusted, on all their reviews.",
  untrust: "Reviewer no longer trusted.",
  pause: "New tests are paused. Tests already running can finish.",
  resume: "New tests can start again.",
  "test-alert": "Test alert sent. Check the alert inbox.",
};

/** When an action changed nothing. */
const UNCHANGED: Partial<Record<AdminCommandName, string>> = {
  "test-alert":
    "No alert sent: one went out in the last 10 minutes, or delivery failed (see the Workers logs).",
};

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const requestId = requestIdOf(request);
  const intent = form.get("intent");

  if (intent === "logout") {
    const response = await adminLogout({ db: env.DB, kv: env.KV, request, requestId });
    return redirect("/admin", { headers: response.headers });
  }
  if (intent === "login") {
    const { ipHashSalt } = loadAdminConfig(env as unknown as Record<string, unknown>);
    const response = await adminLogin({
      db: env.DB,
      kv: env.KV,
      request,
      ipHash: await hashIp(clientIp(request), ipHashSalt),
      body: { email: form.get("email"), password: form.get("password") },
      now: new Date(),
      requestId,
    });
    if (response.status === 204) {
      log.info("admin_login");
      return redirect("/admin", { headers: response.headers });
    }
    log.warn("admin_login_failed", { status: response.status });
    const { error } = (await response.json()) as { error: { message: string } };
    return data({ error: error.message, notice: null }, { status: response.status });
  }

  // Console actions: the page's own session check (the Worker gate only covers /api/admin/*).
  const session = await readAdminSession(env.KV, request);
  if (!session) {
    return data({ error: "Your session has ended. Please log in again.", notice: null }, 401);
  }
  const command = parseAdminCommand(intent, form.get("id"));
  if (!command) return data({ error: "Unknown action.", notice: null }, 400);
  const outcome = await runAdminCommand(
    {
      db: env.DB,
      kv: env.KV,
      adminId: session.adminId,
      requestId,
      now: new Date(),
      notify: alertNotifier(env as unknown as Record<string, unknown>, env.APP_ENV),
    },
    command,
  );
  log.info("admin_action", { action: command.action, id: command.id, outcome });
  if (outcome === "not_found") {
    return data({ error: "That result or review no longer exists.", notice: null }, 404);
  }
  return {
    error: null,
    notice:
      outcome === "done"
        ? DONE[command.action]
        : (UNCHANGED[command.action] ?? "Nothing to change."),
  };
}

const INPUT = "rounded-control border-2 border-input-border px-3 py-2 font-normal";
const BUTTON =
  "rounded-button bg-primary px-5 py-2 font-semibold text-white hover:bg-primary-hover disabled:opacity-60";
const SMALL =
  "rounded-button border-2 border-gray-300 px-3 py-1 text-sm font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-60";
const DANGER =
  "rounded-button bg-danger px-3 py-1 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const when = (ms: number) => (ms > 0 ? `${WHEN.format(ms)} UTC` : "--");
const n = (value: unknown) => (typeof value === "number" ? String(Math.round(value)) : "--");

const STATUS: Record<AdminResult["status"], string> = {
  in_progress: "In progress",
  auto: "Auto",
  needs_review: "Needs review",
  reviewed: "Reviewed",
};

/** A one-button form for a console action. */
function ActionButton(props: {
  intent: AdminCommandName;
  id?: number;
  label: string;
  danger?: boolean;
  confirm?: string;
  busy: boolean;
}) {
  return (
    <Form
      method="post"
      className="inline"
      onSubmit={(event) => {
        if (props.confirm && !window.confirm(props.confirm)) event.preventDefault();
      }}
    >
      <input type="hidden" name="intent" value={props.intent} />
      {props.id !== undefined && <input type="hidden" name="id" value={props.id} />}
      <button type="submit" className={props.danger ? DANGER : SMALL} disabled={props.busy}>
        {props.label}
      </button>
    </Form>
  );
}

function UsagePanel({ usage, busy }: { usage: Usage; busy: boolean }) {
  const share = Math.round((usage.today.minutes / usage.dailyCap) * 100);
  return (
    <section aria-labelledby="usage-title" className="mt-8 rounded-card bg-gray-50 p-6">
      <h2 id="usage-title" className="text-h2 font-semibold text-gray-900">
        Usage and kill switch
      </h2>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2" data-testid="usage">
        <div>
          <dt className="font-semibold text-gray-900">Today</dt>
          <dd className="text-gray-900">
            {usage.today.minutes} of {usage.dailyCap} speech minutes ({share}%) ·{" "}
            {usage.today.tests} tests started
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-gray-900">This month ({usage.month.days} days)</dt>
          <dd className="text-gray-900">
            {usage.month.minutes} of {usage.dailyCap * usage.month.days} speech minutes ·{" "}
            {usage.month.tests} tests started
          </dd>
        </div>
      </dl>
      <p className="mt-4 font-semibold text-gray-900" data-testid="kill-switch-state">
        {usage.paused
          ? "New tests are paused. Visitors see “Demo paused”."
          : "New tests are running."}
      </p>
      <div className="mt-3">
        {usage.paused ? (
          <ActionButton intent="resume" label="Resume new tests" busy={busy} />
        ) : (
          <ActionButton
            intent="pause"
            label="Pause new tests"
            danger
            confirm="Pause new tests for everyone until you resume them?"
            busy={busy}
          />
        )}
      </div>
      <p className="mt-6 text-gray-600">
        Alerts go to the alert inbox. Send a test one to check that they arrive (at most one every
        10 minutes).
      </p>
      <div className="mt-3">
        <ActionButton intent="test-alert" label="Send a test alert" busy={busy} />
      </div>
    </section>
  );
}

function ResultsTable({ results, busy }: { results: AdminResult[]; busy: boolean }) {
  return (
    <section aria-labelledby="results-title" className="mt-8">
      <h2 id="results-title" className="text-h2 font-semibold text-gray-900">
        Recent results
      </h2>
      {results.length === 0 ? (
        <p className="mt-2 text-gray-600">No results yet.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[48rem] text-left">
            <caption className="sr-only">The latest results, hidden ones included</caption>
            <thead className="text-sm text-gray-600">
              <tr>
                {["Participant", "Test", "Status", "Final WCPM", "When", "Actions"].map((h) => (
                  <th key={h} scope="col" className="pb-2 pr-4 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.id} className="border-t border-gray-200" data-testid={`result-${r.id}`}>
                  <th scope="row" className="py-2 pr-4 font-semibold text-gray-900">
                    {r.hidden || r.status === "in_progress" ? (
                      `${r.displayName} · ${r.code}`
                    ) : (
                      <Link to={`/portal/results/${r.id}`} className="text-primary underline">
                        {r.displayName} · {r.code}
                      </Link>
                    )}
                    {r.hidden && <span className="ml-2 text-sm text-danger">Hidden</span>}
                    {r.demo && <span className="ml-2 text-sm text-gray-600">Demo</span>}
                  </th>
                  <td className="py-2 pr-4">Test {r.testId}</td>
                  <td className="py-2 pr-4">{STATUS[r.status]}</td>
                  <td className="py-2 pr-4 tabular-nums">{n(r.final.wcpm)}</td>
                  <td className="py-2 pr-4">{when(r.at)}</td>
                  <td className="space-x-2 py-2 pr-4 whitespace-nowrap">
                    {r.hidden ? (
                      <ActionButton intent="unhide" id={r.id} label="Unhide" busy={busy} />
                    ) : (
                      <ActionButton intent="hide" id={r.id} label="Hide" busy={busy} />
                    )}
                    <ActionButton
                      intent="delete"
                      id={r.id}
                      label="Delete"
                      danger
                      confirm={`Delete the result of ${r.displayName} · ${r.code} for good?`}
                      busy={busy}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ReviewsTable({ reviews, busy }: { reviews: AdminReview[]; busy: boolean }) {
  return (
    <section aria-labelledby="reviews-title" className="mt-8">
      <h2 id="reviews-title" className="text-h2 font-semibold text-gray-900">
        Recent reviews
      </h2>
      {reviews.length === 0 ? (
        <p className="mt-2 text-gray-600">No reviews yet.</p>
      ) : (
        <ol className="mt-4 space-y-4">
          {reviews.map((r) => (
            <li
              key={r.id}
              className="rounded-card border-2 border-gray-200 p-4"
              data-testid={`review-${r.id}`}
            >
              <p className="font-semibold text-gray-900">
                {r.reviewerName}
                {r.trusted && <span className="ml-2 text-sm text-success">Trusted</span>}
                <span className="ml-2 font-normal text-gray-600">
                  on{" "}
                  <Link to={`/portal/results/${r.resultId}`} className="text-primary underline">
                    {r.participant}
                  </Link>
                  , {when(r.createdAt)}
                </span>
              </p>
              <p className="mt-1 text-gray-900">
                WCPM {n(r.oldValues.wcpm)} → {n(r.newValues.wcpm)}, accuracy{" "}
                {n(r.oldValues.accuracy)} → {n(r.newValues.accuracy)}, fluency{" "}
                {n(r.oldValues.fluency)} → {n(r.newValues.fluency)}
              </p>
              {r.note && <p className="mt-1 whitespace-pre-line text-gray-600">{r.note}</p>}
              <div className="mt-2 space-x-2">
                {r.revertedAt === null ? (
                  <ActionButton
                    intent="revert"
                    id={r.id}
                    label="Revert"
                    danger
                    confirm="Revert this review? The final scores go back to the previous review, or to the AI scores."
                    busy={busy}
                  />
                ) : (
                  <span className="font-medium text-danger">Reverted {when(r.revertedAt)}</span>
                )}
                {r.trusted ? (
                  <ActionButton intent="untrust" id={r.id} label="Stop trusting" busy={busy} />
                ) : (
                  <ActionButton intent="trust" id={r.id} label="Trust reviewer" busy={busy} />
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default function Admin({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state === "submitting";

  if (loaderData.email && loaderData.overview) {
    const { overview } = loaderData;
    return (
      <main id="main" tabIndex={-1} className="mx-auto max-w-wide px-8 py-12">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <h1 className="text-h1 font-bold text-gray-900">Admin</h1>
          <Form method="post">
            <input type="hidden" name="intent" value="logout" />
            <button type="submit" className={SMALL} disabled={busy}>
              Log out
            </button>
          </Form>
        </div>
        <p className="mt-2 text-gray-700" data-testid="admin-identity">
          Signed in as {loaderData.email}. Your session lasts 12 hours.
        </p>
        <p role="status" className="mt-4 min-h-6 font-semibold text-success">
          {actionData?.notice ?? ""}
        </p>
        <p role="alert" className="min-h-6 font-semibold text-danger">
          {actionData?.error ?? ""}
        </p>
        <UsagePanel usage={overview.usage} busy={busy} />
        <ResultsTable results={overview.results} busy={busy} />
        <ReviewsTable reviews={overview.reviews} busy={busy} />
      </main>
    );
  }

  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-md px-4 py-8">
      <h1 className="text-h1 font-bold text-gray-900">Admin login</h1>
      <Form method="post" className="mt-6 flex flex-col gap-4" aria-describedby="login-error">
        <input type="hidden" name="intent" value="login" />
        <label className="flex flex-col gap-1 font-semibold text-gray-900">
          Email
          <input
            type="email"
            name="email"
            autoComplete="username"
            required
            maxLength={254}
            className={INPUT}
          />
        </label>
        <label className="flex flex-col gap-1 font-semibold text-gray-900">
          Password
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            maxLength={200}
            className={INPUT}
          />
        </label>
        <p id="login-error" role="alert" className="min-h-6 font-semibold text-danger">
          {actionData?.error ?? ""}
        </p>
        <button type="submit" className={BUTTON} disabled={busy}>
          {busy ? "Logging in…" : "Log in"}
        </button>
      </Form>
    </main>
  );
}
