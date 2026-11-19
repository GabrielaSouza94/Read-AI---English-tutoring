/**
 * The admin console (T5.3; BR-11, BR-12, BR-RULE-09, TR-10, TR-11, UC-3 steps 2-5): recent results
 * and reviews, hide and unhide, delete, revert a review, trusted reviewers, usage and the kill
 * switch. Every action that changes something writes one `admin_audit` row (T0.4).
 *
 * - Hide works on the participant: their name and all their results leave the portal, the
 *   details pages and the CSV files (the reason to hide is usually an offensive name).
 * - Trust works on a reviewer name, chosen through one of its reviews, so the audit row holds a
 *   review id and never a name. It applies to past reviews; new reviews copy it (T5.1).
 * - The kill switch is `usage_daily.paused`, read fresh on every start (TR-11); it carries over
 *   to each new day until turned off.
 *
 * Runtime-neutral: the page and the API routes pass the Worker bindings.
 */
import { sendAlerts, testAlert } from "./alerts";
import type { AdminAction } from "./audit";
import { recordAdminAction } from "./audit";
import { dayKey, type D1Like } from "./metrics";
import { readDemoStatus, setPaused } from "./limits";
import { deleteAnyResult, type KVWithDelete } from "./retention";
import { recomputeFinalStatement } from "./reviews";

export const RECENT_LIMIT = 50;

export type AdminResult = {
  id: number;
  displayName: string;
  code: string;
  hidden: boolean;
  demo: boolean;
  testId: number;
  status: "in_progress" | "auto" | "needs_review" | "reviewed";
  final: { wcpm: number | null; accuracy: number | null; fluency: number | null };
  at: number;
};

export type AdminReview = {
  id: number;
  resultId: number;
  participant: string;
  reviewerName: string;
  trusted: boolean;
  oldValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  note: string | null;
  createdAt: number;
  revertedAt: number | null;
};

export type Usage = {
  today: { minutes: number; tests: number };
  month: { minutes: number; tests: number; days: number };
  dailyCap: number;
  paused: boolean;
};

export type Overview = { usage: Usage; results: AdminResult[]; reviews: AdminReview[] };

const json = (text: string | null): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export async function readUsage(db: D1Like, now: Date, dailyCap: number): Promise<Usage> {
  const today = dayKey(now);
  const month = today.slice(0, 7);
  const [rows, status] = await Promise.all([
    db
      .prepare(
        `SELECT date, stt_minutes, tests_started FROM usage_daily WHERE date LIKE ?1 || '-%' ORDER BY date`,
      )
      .bind(month)
      .all<{ date: string; stt_minutes: number; tests_started: number }>(),
    readDemoStatus(db, now),
  ]);
  const todayRow = rows.results.find((r) => r.date === today);
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    today: { minutes: round(todayRow?.stt_minutes ?? 0), tests: todayRow?.tests_started ?? 0 },
    month: {
      minutes: round(rows.results.reduce((sum, r) => sum + r.stt_minutes, 0)),
      tests: rows.results.reduce((sum, r) => sum + r.tests_started, 0),
      days: now.getUTCDate(),
    },
    dailyCap,
    paused: status.paused,
  };
}

/** Usage, and the latest results and reviews, hidden participants included. */
export async function adminOverview(db: D1Like, now: Date, dailyCap: number): Promise<Overview> {
  const [usage, results, reviews] = await Promise.all([
    readUsage(db, now, dailyCap),
    db
      .prepare(
        `SELECT r.id, p.display_name, p.code, p.hidden, p.seeded, r.test_id, r.review_status,
                r.final_wcpm, r.final_accuracy, r.final_fluency,
                COALESCE(r.finalized_at, r.started_at, 0) AS at
         FROM test_results r JOIN participants p ON p.id = r.participant_id
         ORDER BY at DESC, r.id DESC LIMIT ?1`,
      )
      .bind(RECENT_LIMIT)
      .all<{
        id: number;
        display_name: string;
        code: string;
        hidden: number;
        seeded: number;
        test_id: number;
        review_status: AdminResult["status"] | null;
        final_wcpm: number | null;
        final_accuracy: number | null;
        final_fluency: number | null;
        at: number;
      }>(),
    db
      .prepare(
        `SELECT e.id, e.test_results_id, p.display_name, p.code, e.reviewer_name, e.trusted,
                e.old_values, e.new_values, e.note, e.created_at, e.reverted_at
         FROM review_events e
         JOIN test_results r ON r.id = e.test_results_id
         JOIN participants p ON p.id = r.participant_id
         ORDER BY e.created_at DESC, e.id DESC LIMIT ?1`,
      )
      .bind(RECENT_LIMIT)
      .all<{
        id: number;
        test_results_id: number;
        display_name: string;
        code: string;
        reviewer_name: string;
        trusted: number;
        old_values: string | null;
        new_values: string | null;
        note: string | null;
        created_at: number;
        reverted_at: number | null;
      }>(),
  ]);
  return {
    usage,
    results: results.results.map((r) => ({
      id: r.id,
      displayName: r.display_name,
      code: r.code,
      hidden: r.hidden === 1,
      demo: r.seeded === 1,
      testId: r.test_id,
      status: r.review_status ?? "in_progress",
      final: { wcpm: r.final_wcpm, accuracy: r.final_accuracy, fluency: r.final_fluency },
      at: r.at,
    })),
    reviews: reviews.results.map((e) => ({
      id: e.id,
      resultId: e.test_results_id,
      participant: `${e.display_name} · ${e.code}`,
      reviewerName: e.reviewer_name,
      trusted: e.trusted === 1,
      oldValues: json(e.old_values),
      newValues: json(e.new_values),
      note: e.note,
      createdAt: e.created_at,
      revertedAt: e.reverted_at,
    })),
  };
}

// --- Actions: each returns whether it changed something; each change is audited once ---

export type ActionContext = { db: D1Like; adminId: number; requestId?: string; now: Date };
export type ActionOutcome = "done" | "not_found" | "unchanged";

const audit = (
  ctx: ActionContext,
  action: AdminAction,
  targetType: string,
  targetId: string | number,
  details?: Record<string, unknown>,
) =>
  recordAdminAction(ctx.db, {
    action,
    adminId: ctx.adminId,
    targetType,
    targetId,
    details,
    requestId: ctx.requestId,
  });

/** Hides or shows the participant of a result (all their results). */
export async function setResultHidden(
  ctx: ActionContext,
  resultId: number,
  hidden: boolean,
): Promise<ActionOutcome> {
  const { results } = await ctx.db
    .prepare(
      `UPDATE participants SET hidden = ?2
       WHERE id = (SELECT participant_id FROM test_results WHERE id = ?1) AND hidden <> ?2
       RETURNING id`,
    )
    .bind(resultId, hidden ? 1 : 0)
    .all<{ id: string }>();
  if (results.length === 0) {
    const exists = await ctx.db
      .prepare("SELECT 1 AS found FROM test_results WHERE id = ?1")
      .bind(resultId)
      .first<{ found: number }>();
    return exists ? "unchanged" : "not_found";
  }
  await audit(ctx, hidden ? "hide" : "unhide", "test_result", resultId);
  return "done";
}

/** Deletes a result and its attempts; the participant too when it was their last result. */
export async function adminDeleteResult(
  ctx: ActionContext & { kv: KVWithDelete },
  resultId: number,
): Promise<ActionOutcome> {
  const { outcome, participantDeleted } = await deleteAnyResult({
    db: ctx.db,
    kv: ctx.kv,
    resultId,
  });
  if (outcome === "not_found") return "not_found";
  await audit(ctx, "delete", "test_result", resultId, { participantDeleted });
  return "done";
}

/** Reverts a review and recomputes the result's final scores and status (BR-RULE-07). */
export async function revertReview(ctx: ActionContext, reviewId: number): Promise<ActionOutcome> {
  const review = await ctx.db
    .prepare("SELECT test_results_id, reverted_at FROM review_events WHERE id = ?1")
    .bind(reviewId)
    .first<{ test_results_id: number; reverted_at: number | null }>();
  if (!review) return "not_found";
  if (review.reverted_at !== null) return "unchanged";
  await ctx.db.batch([
    ctx.db
      .prepare("UPDATE review_events SET reverted_at = ?2 WHERE id = ?1 AND reverted_at IS NULL")
      .bind(reviewId, ctx.now.getTime()),
    recomputeFinalStatement(ctx.db, review.test_results_id),
  ]);
  await audit(ctx, "revert", "review", reviewId, { resultId: review.test_results_id });
  return "done";
}

/** Trusts (or stops trusting) the reviewer name of a review, on all their reviews. */
export async function setReviewerTrusted(
  ctx: ActionContext,
  reviewId: number,
  trusted: boolean,
): Promise<ActionOutcome> {
  const { results } = await ctx.db
    .prepare(
      `UPDATE review_events SET trusted = ?2
       WHERE reviewer_name = (SELECT reviewer_name FROM review_events WHERE id = ?1) AND trusted <> ?2
       RETURNING id`,
    )
    .bind(reviewId, trusted ? 1 : 0)
    .all<{ id: number }>();
  if (results.length === 0) {
    const exists = await ctx.db
      .prepare("SELECT 1 AS found FROM review_events WHERE id = ?1")
      .bind(reviewId)
      .first<{ found: number }>();
    return exists ? "unchanged" : "not_found";
  }
  await audit(ctx, trusted ? "trust" : "untrust", "review", reviewId, {
    reviewsChanged: results.length,
  });
  return "done";
}

/** Turns the kill switch on or off. Takes effect on the next start. */
export async function setKillSwitch(ctx: ActionContext, paused: boolean): Promise<ActionOutcome> {
  const current = await readDemoStatus(ctx.db, ctx.now);
  if (current.paused === paused) return "unchanged";
  await setPaused(ctx.db, ctx.now, paused);
  await audit(ctx, paused ? "kill_switch_on" : "kill_switch_off", "site", "demo");
  return "done";
}

// --- One entry point for the page's forms and `POST /api/admin/actions` ---

export const ADMIN_COMMANDS = [
  "hide",
  "unhide",
  "delete",
  "revert",
  "trust",
  "untrust",
  "pause",
  "resume",
  "test-alert",
] as const;
export type AdminCommandName = (typeof ADMIN_COMMANDS)[number];
export type AdminCommand = { action: AdminCommandName; id: number | null };

const NEEDS_ID = new Set<AdminCommandName>([
  "hide",
  "unhide",
  "delete",
  "revert",
  "trust",
  "untrust",
]);

/** `{ action, id }` from a form or JSON body; null when it is not a valid command. */
export function parseAdminCommand(action: unknown, id: unknown): AdminCommand | null {
  if (typeof action !== "string" || !(ADMIN_COMMANDS as readonly string[]).includes(action)) {
    return null;
  }
  const name = action as AdminCommandName;
  if (!NEEDS_ID.has(name)) return { action: name, id: null };
  const n = typeof id === "string" && /^[1-9]\d{0,9}$/.test(id) ? Number(id) : id;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? { action: name, id: n } : null;
}

/** Sends the alert email to the owner (T6.8: production has no debug routes). */
export type Notify = (alert: { subject: string; text: string }) => Promise<void>;

/**
 * A test alert through the real alert path, deduped like the debug route: at most one every
 * 10 minutes. "unchanged" when one was sent recently or delivery failed (logged by sendAlerts).
 */
export async function sendTestAlert(
  ctx: ActionContext & { kv: KVWithDelete; notify?: Notify },
): Promise<ActionOutcome> {
  if (!ctx.notify) throw new Error("sendTestAlert needs a notifier");
  const sent = await sendAlerts([testAlert(ctx.now)], { kv: ctx.kv, notify: ctx.notify });
  if (sent.length === 0) return "unchanged";
  await audit(ctx, "test_alert", "site", "alerts");
  return "done";
}

export function runAdminCommand(
  ctx: ActionContext & { kv: KVWithDelete; notify?: Notify },
  command: AdminCommand,
): Promise<ActionOutcome> {
  const id = command.id ?? 0;
  switch (command.action) {
    case "hide":
    case "unhide":
      return setResultHidden(ctx, id, command.action === "hide");
    case "delete":
      return adminDeleteResult(ctx, id);
    case "revert":
      return revertReview(ctx, id);
    case "trust":
    case "untrust":
      return setReviewerTrusted(ctx, id, command.action === "trust");
    case "pause":
    case "resume":
      return setKillSwitch(ctx, command.action === "pause");
    case "test-alert":
      return sendTestAlert(ctx);
  }
}
