/**
 * The public portal's lists (T4.1; BR-08, BR-03, TR-08): Active, Completed and Needs review, with
 * search by display name or code, filters by test and group code, 25 per page. Hidden participants
 * are never returned.
 *
 * - Active: runs not finalized, with activity (start or an attempt) in the last hour, the test
 *   session's lifetime; scores are the best of this run's attempts so far. Newest activity first.
 * - Completed: finalized runs, newest first; scores are the final ones (the AI's, or the latest review).
 * - Needs review: finalized runs flagged and not reviewed yet, oldest first.
 *
 * Runtime-neutral: the page and `GET /api/portal/sessions` pass the Worker binding.
 */
import type { D1Like } from "./metrics";
import { normaliseGroupCode } from "./participant";

export const PORTAL_STATUSES = ["active", "completed", "needs_review"] as const;
export type PortalStatus = (typeof PORTAL_STATUSES)[number];

export const PAGE_SIZE = 25;
/** Pages past this are empty anyway; a bigger number would not print as a plain SQL integer. */
export const MAX_PAGE = 10_000;

/** Plain-language flag reasons (TR-09), shared with the details view. */
export const FLAG_LABELS: Record<string, string> = {
  accuracy_gap: "The scorers disagree on accuracy",
  wcpm_gap: "The scorers disagree on reading speed",
  verdict_split: "One scorer passed it, the other did not",
  unreliable_input: "The recording was hard to score",
};
/** A run with no activity for this long is no longer active (the KV session's TTL). */
export const ACTIVE_WINDOW_MS = 60 * 60 * 1000;

export type PortalQuery = {
  status: PortalStatus;
  /** Display name (any part) or exact code. */
  search?: string;
  testId?: number;
  groupCode?: string;
  /** 1-based. */
  page?: number;
};

export type PortalItem = {
  id: number;
  displayName: string;
  code: string;
  /** A seeded demo result (T4.4). */
  demo: boolean;
  test: { id: number; cefr: string; title: string };
  groupCode: string | null;
  status: "in_progress" | "auto" | "needs_review" | "reviewed";
  /** Null for an active run with no scored attempt yet. */
  scores: { wcpm: number; accuracy: number; fluency: number } | null;
  flagReasons: string[];
  /** Last activity (active) or finalize time (finished), Unix ms. */
  at: number;
};

export type PortalPage = {
  items: PortalItem[];
  total: number;
  page: number;
  pageSize: number;
  /** All results waiting for review, for the tab's badge (not narrowed by search or filters). */
  needsReviewCount: number;
};

type Row = {
  id: number;
  display_name: string;
  code: string;
  seeded: number;
  test_id: number;
  cefr: string;
  title: string;
  group_code: string | null;
  review_status: PortalItem["status"] | null;
  flag_reasons: string | null;
  wcpm: number | null;
  accuracy: number | null;
  fluency: number | null;
  at: number | null;
};

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

// Best of the run's attempts so far: the higher scorer per attempt, then the best attempt.
// -1 stands in for a scorer that failed (scores are never negative) and is read back as null.
const bestSoFar = (dg: string, az: string) =>
  `(SELECT MAX(MAX(COALESCE(a.${dg}, -1), COALESCE(a.${az}, -1))) FROM attempts a
    WHERE a.session_id = r.session_id AND a.participant_id = r.participant_id)`;
const lastActivity = `MAX(COALESCE(r.started_at, 0), COALESCE(
    (SELECT MAX(a.created_at) FROM attempts a
     WHERE a.session_id = r.session_id AND a.participant_id = r.participant_id), 0))`;

const parseFlags = (text: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value.filter((f): f is string => typeof f === "string") : [];
  } catch {
    return [];
  }
};

const score = (value: number | null) => (value === null || value < 0 ? null : value);

export async function listPortal(db: D1Like, query: PortalQuery, now: Date): Promise<PortalPage> {
  const asked = Math.floor(query.page ?? 1);
  const page = Number.isFinite(asked) ? Math.min(MAX_PAGE, Math.max(1, asked)) : 1;
  const where = ["p.hidden = 0"];
  const binds: unknown[] = [];
  const bind = (value: unknown) => {
    binds.push(value);
    return `?${binds.length}`;
  };

  let scores: string;
  let at: string;
  let order: string;
  if (query.status === "active") {
    where.push(
      "r.finalized_at IS NULL",
      `${lastActivity} > ${bind(now.getTime() - ACTIVE_WINDOW_MS)}`,
    );
    scores = `${bestSoFar("deepgram_wcpm", "azure_wcpm")} AS wcpm,
      ${bestSoFar("deepgram_accuracy", "azure_accuracy")} AS accuracy,
      ${bestSoFar("deepgram_fluency", "azure_fluency")} AS fluency`;
    at = `${lastActivity} AS at`;
    order = "at DESC, r.id DESC";
  } else {
    where.push("r.finalized_at IS NOT NULL");
    if (query.status === "needs_review") where.push("r.review_status = 'needs_review'");
    scores = "r.final_wcpm AS wcpm, r.final_accuracy AS accuracy, r.final_fluency AS fluency";
    at = "r.finalized_at AS at";
    order =
      query.status === "needs_review"
        ? "r.finalized_at ASC, r.id ASC"
        : "r.finalized_at DESC, r.id DESC";
  }

  const search = query.search?.trim();
  if (search) {
    where.push(
      `(p.code = ${bind(search.toUpperCase())} OR p.display_name LIKE ${bind(`%${escapeLike(search)}%`)} ESCAPE '\\')`,
    );
  }
  if (query.testId !== undefined) where.push(`r.test_id = ${bind(query.testId)}`);
  if (query.groupCode) {
    const group = normaliseGroupCode(query.groupCode);
    // An invalid code matches nothing rather than everything.
    where.push(group.ok && group.groupCode ? `r.group_code = ${bind(group.groupCode)}` : "0");
  }

  const from = `FROM test_results r
    JOIN participants p ON p.id = r.participant_id
    JOIN tests t ON t.id = r.test_id
    WHERE ${where.join(" AND ")}`;
  const listBinds = [...binds];
  const limit = `LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`;

  const [list, total, needsReview] = await Promise.all([
    db
      .prepare(
        `SELECT r.id, p.display_name, p.code, p.seeded, r.test_id, t.cefr, t.title, r.group_code,
                r.review_status, r.flag_reasons, ${scores}, ${at}
         ${from} ORDER BY ${order} ${limit}`,
      )
      .bind(...listBinds)
      .all<Row>(),
    db
      .prepare(`SELECT COUNT(*) AS n ${from}`)
      .bind(...listBinds)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM test_results r JOIN participants p ON p.id = r.participant_id
         WHERE p.hidden = 0 AND r.finalized_at IS NOT NULL AND r.review_status = 'needs_review'`,
      )
      .bind()
      .first<{ n: number }>(),
  ]);

  return {
    items: list.results.map((row) => {
      const wcpm = score(row.wcpm);
      const accuracy = score(row.accuracy);
      const fluency = score(row.fluency);
      return {
        id: row.id,
        displayName: row.display_name,
        code: row.code,
        demo: row.seeded === 1,
        test: { id: row.test_id, cefr: row.cefr, title: row.title },
        groupCode: row.group_code,
        status: query.status === "active" ? "in_progress" : (row.review_status ?? "auto"),
        scores:
          wcpm === null || accuracy === null || fluency === null
            ? null
            : { wcpm, accuracy, fluency },
        flagReasons: parseFlags(row.flag_reasons),
        at: row.at ?? 0,
      };
    }),
    total: total?.n ?? 0,
    page,
    pageSize: PAGE_SIZE,
    needsReviewCount: needsReview?.n ?? 0,
  };
}

/** Reads the list query from URL parameters; null when `status` is unknown. */
export function parsePortalQuery(
  params: URLSearchParams,
  status: string | null,
): PortalQuery | null {
  const normalised = (status ?? "completed").replace("-", "_");
  if (!(PORTAL_STATUSES as readonly string[]).includes(normalised)) return null;
  const testId = Number(params.get("test"));
  const page = Number(params.get("page"));
  return {
    status: normalised as PortalStatus,
    search: params.get("q")?.slice(0, 60) || undefined,
    testId: Number.isInteger(testId) && testId > 0 ? testId : undefined,
    groupCode: params.get("group")?.slice(0, 40) || undefined,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}
