/**
 * Public reviews (T5.1; BR-10, BR-11, BR-RULE-07, BR-RULE-08, TR-10). Any visitor can set a
 * result's final scores with a signed review; the AI scores never change.
 *
 * Order of checks: input (400) → the result exists (404) → captcha (403) → the form is up to date
 * (409) → the IP's 20 reviews a day (429) → save. A stale or refused review is not counted.
 *
 * - The reviewer name follows the participant name rules and is stored in its public form
 *   ("Maria Lima" → "Maria L."), like a participant's (data minimisation, BR-15).
 * - The note is plain text, up to 500 characters; pages render it as text, never as HTML.
 * - Concurrency: the form sends how many reviews it loaded. The insert only happens while the
 *   count still matches, in the same transaction as the final-score update, so of two reviews
 *   sent from the same page one is saved and the other gets 409 with the latest state.
 * - A review is trusted when its reviewer name already is (the admin marks names, T5.3).
 *
 * Runtime-neutral: the route passes the Worker bindings and the Turnstile check.
 */
import type { KVLike } from "./alerts";
import { apiError, type ApiErrorBody } from "./errors";
import { guardReviewSave } from "./limits";
import type { D1Like } from "./metrics";
import { displayName, validateName } from "./participant";
import type { Scores } from "./pass-rule";
import type { CaptchaResult } from "./turnstile";

export const REVIEW_LIMITS = { wcpmMax: 300, scoreMax: 100, noteMax: 500 } as const;

export const REVIEW_MESSAGES = {
  form: "Please check the highlighted fields.",
  wcpm: `Enter a number from 0 to ${REVIEW_LIMITS.wcpmMax}.`,
  score: `Enter a number from 0 to ${REVIEW_LIMITS.scoreMax}.`,
  note: `Use at most ${REVIEW_LIMITS.noteMax} characters.`,
  stale:
    "Someone reviewed this result while you had it open. The latest scores are shown now; check them and send your review again.",
  notFound: "This result does not exist, or it was removed.",
  captcha: "The captcha check failed. Please try it again.",
  captchaUnavailable: "We could not check the captcha just now. Please try again in a minute.",
} as const;

export type ReviewInput = {
  reviewerName: string;
  scores: Scores;
  note: string | null;
  /** How many reviews the form saw when it loaded. */
  expectedCount: number;
  turnstileToken: string;
};

type FieldName = "reviewerName" | "finalWcpm" | "finalAccuracy" | "finalFluency" | "note";

export type ReviewValidation =
  | { ok: true; review: ReviewInput }
  | { ok: false; fields: Partial<Record<FieldName | "form", string>> };

/** A number in range, from a JSON number or a numeric string; one decimal place kept. */
function number(value: unknown, max: number): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 10) / 10;
}

/** Checks a review body. Field messages are shown next to the form's fields. */
export function validateReview(body: unknown): ReviewValidation {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const fields: Partial<Record<FieldName | "form", string>> = {};

  const name = validateName(typeof b.reviewerName === "string" ? b.reviewerName : "");
  if (!name.ok) fields.reviewerName = name.message;
  const wcpm = number(b.finalWcpm, REVIEW_LIMITS.wcpmMax);
  if (wcpm === null) fields.finalWcpm = REVIEW_MESSAGES.wcpm;
  const accuracy = number(b.finalAccuracy, REVIEW_LIMITS.scoreMax);
  if (accuracy === null) fields.finalAccuracy = REVIEW_MESSAGES.score;
  const fluency = number(b.finalFluency, REVIEW_LIMITS.scoreMax);
  if (fluency === null) fields.finalFluency = REVIEW_MESSAGES.score;

  const rawNote = typeof b.note === "string" ? b.note.replace(/\r\n?/g, "\n").trim() : "";
  if ([...rawNote].length > REVIEW_LIMITS.noteMax) fields.note = REVIEW_MESSAGES.note;
  // Plain text: control characters other than line breaks and tabs are dropped.
  // eslint-disable-next-line no-control-regex
  const note = rawNote.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");

  const expectedCount = b.expectedReviewCount;
  if (typeof expectedCount !== "number" || !Number.isInteger(expectedCount) || expectedCount < 0) {
    fields.form = "Please reload the page and try again.";
  }

  if (
    !name.ok ||
    wcpm === null ||
    accuracy === null ||
    fluency === null ||
    fields.note ||
    fields.form
  ) {
    return { ok: false, fields };
  }
  return {
    ok: true,
    review: {
      reviewerName: displayName(name.name),
      scores: { wcpm, accuracy, fluency },
      note: note === "" ? null : note,
      expectedCount: expectedCount as number,
      turnstileToken: typeof b.turnstileToken === "string" ? b.turnstileToken : "",
    },
  };
}

export type ReviewEvent = {
  id: number;
  newValues: Partial<Scores>;
  createdAt: number;
  revertedAt: number | null;
};

/**
 * BR-RULE-07: the final scores are the latest non-reverted review's, or the AI's when there is
 * none. `recomputeFinalStatement` does the same in SQL, inside the write's transaction.
 */
export function resolveFinalScores(ai: Scores, reviews: ReviewEvent[]): Scores {
  const latest = reviews
    .filter((r) => r.revertedAt === null)
    .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)[0];
  if (!latest) return ai;
  return {
    wcpm: latest.newValues.wcpm ?? ai.wcpm,
    accuracy: latest.newValues.accuracy ?? ai.accuracy,
    fluency: latest.newValues.fluency ?? ai.fluency,
  };
}

const LATEST = (field: string) =>
  `(SELECT json_extract(e.new_values, '$.${field}') FROM review_events e
    WHERE e.test_results_id = ?1 AND e.reverted_at IS NULL
    ORDER BY e.created_at DESC, e.id DESC LIMIT 1)`;

/**
 * Sets a result's final scores and status from its reviews (BR-RULE-07): the latest non-reverted
 * review, else the AI scores with `needs_review` or `auto` from its flags. Also used by revert (T5.3).
 */
export function recomputeFinalStatement(db: D1Like, resultId: number) {
  return db
    .prepare(
      `UPDATE test_results SET
         final_wcpm = COALESCE(${LATEST("wcpm")}, ai_wcpm),
         final_accuracy = COALESCE(${LATEST("accuracy")}, ai_accuracy),
         final_fluency = COALESCE(${LATEST("fluency")}, ai_fluency),
         review_status = CASE
           WHEN EXISTS (SELECT 1 FROM review_events e WHERE e.test_results_id = ?1 AND e.reverted_at IS NULL)
             THEN 'reviewed'
           WHEN json_array_length(COALESCE(flag_reasons, '[]')) > 0 THEN 'needs_review'
           ELSE 'auto' END
       WHERE id = ?1 AND finalized_at IS NOT NULL`,
    )
    .bind(resultId);
}

export type ReviewState = {
  final: Scores;
  reviewStatus: string;
  reviewCount: number;
};

/** The result's current final scores, status and review count; null when it cannot be reviewed. */
export async function reviewState(db: D1Like, resultId: number): Promise<ReviewState | null> {
  const row = await db
    .prepare(
      `SELECT r.final_wcpm, r.final_accuracy, r.final_fluency, r.review_status,
              (SELECT COUNT(*) FROM review_events e WHERE e.test_results_id = r.id) AS reviews
       FROM test_results r JOIN participants p ON p.id = r.participant_id
       WHERE r.id = ?1 AND r.finalized_at IS NOT NULL AND p.hidden = 0`,
    )
    .bind(resultId)
    .first<{
      final_wcpm: number;
      final_accuracy: number;
      final_fluency: number;
      review_status: string;
      reviews: number;
    }>();
  if (!row) return null;
  return {
    final: { wcpm: row.final_wcpm, accuracy: row.final_accuracy, fluency: row.final_fluency },
    reviewStatus: row.review_status,
    reviewCount: row.reviews,
  };
}

/** 409 in the S-1 format, plus the latest state so the form can show it. */
function staleResponse(latest: ReviewState): Response {
  const body: ApiErrorBody & { latest: ReviewState } = {
    error: { code: "STALE_REVIEW", message: REVIEW_MESSAGES.stale, retryable: false },
    latest,
  };
  return Response.json(body, { status: 409, headers: { "Cache-Control": "no-store" } });
}

export type SubmitReviewInput = {
  db: D1Like;
  kv: KVLike;
  resultId: number;
  body: unknown;
  ip: string;
  ipHash: string;
  now: Date;
  verifyCaptcha: (token: string, ip: string) => Promise<CaptchaResult>;
};

/** 201 with the saved review and the new state; 400, 403, 404, 409 or 429 otherwise. */
export async function submitReview(input: SubmitReviewInput): Promise<Response> {
  const { db, resultId, now } = input;
  const checked = validateReview(input.body);
  if (!checked.ok) {
    const { form, ...fields } = checked.fields;
    return apiError("VALIDATION_FAILED", form ?? REVIEW_MESSAGES.form, { fields });
  }
  const review = checked.review;

  const before = await reviewState(db, resultId);
  if (!before) return apiError("NOT_FOUND", REVIEW_MESSAGES.notFound);

  const captcha = review.turnstileToken
    ? await input.verifyCaptcha(review.turnstileToken, input.ip)
    : ({ ok: false, reason: "invalid" } as const);
  if (!captcha.ok) {
    return captcha.reason === "unavailable"
      ? apiError("CAPTCHA_FAILED", REVIEW_MESSAGES.captchaUnavailable, { retryable: true })
      : apiError("CAPTCHA_FAILED", REVIEW_MESSAGES.captcha);
  }

  if (before.reviewCount !== review.expectedCount) return staleResponse(before);
  const refused = await guardReviewSave({ kv: input.kv, ipHash: input.ipHash, now });
  if (refused) return refused;

  const [inserted] = (await db.batch([
    db
      .prepare(
        `INSERT INTO review_events (test_results_id, reviewer_name, trusted, old_values, new_values, note, ip_hash, created_at)
         SELECT ?1, ?2, EXISTS (SELECT 1 FROM review_events t WHERE t.reviewer_name = ?2 AND t.trusted = 1),
                ?3, ?4, ?5, ?6, ?7
         WHERE (SELECT COUNT(*) FROM review_events c WHERE c.test_results_id = ?1) = ?8
         RETURNING id, trusted`,
      )
      .bind(
        resultId,
        review.reviewerName,
        JSON.stringify(before.final),
        JSON.stringify(review.scores),
        review.note,
        input.ipHash,
        now.getTime(),
        review.expectedCount,
      ),
    recomputeFinalStatement(db, resultId),
  ])) as { results?: { id: number; trusted: number }[] }[];

  const saved = inserted?.results?.[0];
  const after = await reviewState(db, resultId);
  if (!after) return apiError("NOT_FOUND", REVIEW_MESSAGES.notFound);
  // Another review was saved between the check above and this insert.
  if (!saved) return staleResponse(after);

  return Response.json(
    {
      review: {
        id: saved.id,
        reviewerName: review.reviewerName,
        trusted: saved.trusted === 1,
        oldValues: before.final,
        newValues: review.scores,
        note: review.note,
        createdAt: now.getTime(),
      },
      result: after,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
