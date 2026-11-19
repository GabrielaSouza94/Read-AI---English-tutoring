/**
 * /assessment/completed?resultId={id} (T2.5, UC-1 step 8): the finished test's scores, feedback
 * and the participant's public identity. The loader calls finalize, which is idempotent, so a
 * reload shows the same saved result (the ReadAssist reload bug). "Delete my result" (T1.5) asks
 * for confirmation in a dialog, then calls `DELETE /api/results/:id`.
 */
import { env } from "cloudflare:workers";
import { useState } from "react";
import { data, isRouteErrorResponse, Link, redirect } from "react-router";

import { DeleteResult } from "~/components/delete-result";

import { readBrowserIdCookie } from "~/lib/browser-id";
import { getTest } from "~/lib/catalog";
import { finalizeResult } from "~/lib/finalize";
import { log } from "~/lib/log";
import { findParticipant, readGroupCodeCookie } from "~/lib/session-start";

import type { Route } from "./+types/assessment.completed";

export function meta() {
  return [{ title: "Your result · Read AI" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const now = new Date();
  const browserId = readBrowserIdCookie(request);
  const participant = browserId ? await findParticipant(env.DB, browserId, now) : null;
  if (!participant) throw redirect("/start");

  const raw = new URL(request.url).searchParams.get("resultId") ?? "";
  if (!/^[1-9]\d{0,9}$/.test(raw)) throw data("This result does not exist.", { status: 404 });
  const resultId = Number(raw);

  const result = await finalizeResult({
    db: env.DB,
    kv: env.KV,
    participantId: participant.id,
    resultId,
    groupCode: readGroupCodeCookie(request),
    now,
  });
  if (result instanceof Response) {
    const body = (await result.json()) as { error: { message: string } };
    throw data(body.error.message, { status: result.status });
  }
  log.info("result_shown", { participantId: participant.id, resultId });
  const test = await getTest(env.DB, result.testId);

  // Both coaches' feedback; the same text twice (the stub, or a fallback) is shown once.
  const feedback = [
    { coach: "Coach DG", text: result.feedback.deepgram },
    { coach: "Coach AZ", text: result.feedback.azure },
  ].filter(
    (f, i, all): f is { coach: string; text: string } =>
      f.text !== null && all.findIndex((g) => g.text === f.text) === i,
  );
  return {
    participant: { displayName: participant.displayName, code: participant.code },
    test: test && { title: test.title, cefr: test.cefr },
    scores: {
      wcpm: Math.round(result.final.wcpm),
      accuracy: Math.round(result.final.accuracy),
      fluency: Math.round(result.final.fluency),
    },
    needsReview: result.reviewStatus === "needs_review",
    feedback,
    resultId: result.id,
    portalHref: `/portal/results/${result.id}`,
  };
}

function Score({ label, value, unit }: { label: string; value: number; unit: string }) {
  return (
    <div className="rounded-card border-2 border-gray-200 p-6">
      <dt className="font-semibold text-gray-600">{label}</dt>
      <dd className="mt-2 text-h1 font-bold text-gray-900">
        {value}
        <span className="ml-1 text-base font-medium text-gray-600">{unit}</span>
      </dd>
    </div>
  );
}

function Deleted() {
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-content px-8 py-12">
      <h1 className="text-h1 font-bold text-gray-900">Your result was deleted</h1>
      <p role="status" className="mt-4 text-gray-600">
        Your scores, feedback and transcripts for this test are gone, and no longer on the portal.
      </p>
      <Link to="/" className="mt-6 inline-block font-semibold text-primary underline">
        Back to the home page
      </Link>
    </main>
  );
}

export default function Completed({ loaderData }: Route.ComponentProps) {
  const { participant, test, scores, needsReview, feedback, resultId, portalHref } = loaderData;
  const [deleted, setDeleted] = useState(false);
  if (deleted) return <Deleted />;
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-content px-8 py-12">
      {test && (
        <p className="w-fit rounded-control bg-primary-light px-2 py-1 text-sm font-semibold text-primary-dark">
          Level {test.cefr} · {test.title}
        </p>
      )}
      <h1 className="mt-3 text-h1 font-bold text-gray-900">You finished the test</h1>
      <p className="mt-4 text-gray-600">
        Your result is saved as{" "}
        <strong className="text-gray-900" data-testid="public-identity">
          {participant.displayName} · {participant.code}
        </strong>
        . Your best scores across all attempts:
      </p>

      <dl className="mt-6 grid gap-4 sm:grid-cols-3">
        <Score label="Words correct per minute" value={scores.wcpm} unit="WCPM" />
        <Score label="Accuracy" value={scores.accuracy} unit="/ 100" />
        <Score label="Fluency" value={scores.fluency} unit="/ 100" />
      </dl>
      {needsReview && (
        <p className="mt-4 text-gray-600">
          The two coaches scored parts of this test differently, so a professor may review it. The
          scores can change after a review.
        </p>
      )}

      {feedback.length > 0 && (
        <section aria-labelledby="feedback-title" className="mt-8 rounded-card bg-gray-50 p-6">
          <h2 id="feedback-title" className="text-h3 font-semibold text-gray-900">
            Feedback
          </h2>
          <ul className="mt-3 space-y-3">
            {feedback.map((f) => (
              <li key={f.coach} className="text-gray-900">
                {feedback.length > 1 && <strong>{f.coach}: </strong>}
                {f.text}
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="mt-8 text-gray-600">
        Your audio was scored and then discarded. It is never stored.
      </p>
      <div className="mt-6 flex flex-wrap gap-x-8 gap-y-3">
        <Link to={portalHref} className="font-semibold text-primary underline">
          See your result on the portal
        </Link>
        <Link to="/tests" className="font-semibold text-primary underline">
          Choose another test
        </Link>
        <DeleteResult resultId={resultId} onDeleted={() => setDeleted(true)} />
      </div>
    </main>
  );
}

/** An unknown result, another participant's, or a test that is not finished. */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const message =
    isRouteErrorResponse(error) && typeof error.data === "string"
      ? error.data
      : "The result could not be loaded. Please try again in a moment.";
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-content px-8 py-12">
      <h1 className="text-h1 font-bold text-gray-900">Result not available</h1>
      <p className="mt-4 text-gray-600">{message}</p>
      <Link to="/tests" className="mt-6 inline-block font-semibold text-primary underline">
        Choose a test
      </Link>
    </main>
  );
}
