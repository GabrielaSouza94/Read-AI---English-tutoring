/**
 * /portal/results/{id} (T4.2, UC-2 step 3): one finished result, public. Scores, flags in plain
 * language, both coaches' feedback, per-part metrics side by side, words, transcripts, the story,
 * the review history and the review form (T5.1). The participant's own browser also
 * gets "Delete my result" (T1.5).
 */
import { env } from "cloudflare:workers";
import { useState } from "react";
import { data, isRouteErrorResponse, Link, useRevalidator } from "react-router";

import { DeleteResult } from "~/components/delete-result";
import { ReviewForm } from "~/components/review-form";
import { readBrowserIdCookie } from "~/lib/browser-id";
import { loadStartConfig } from "~/lib/config";
import { FLAG_LABELS } from "~/lib/portal";
import { getResultDetails, type PartDetails, publicDetails } from "~/lib/result-details";

import type { Route } from "./+types/portal.results.$id";

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    {
      title: loaderData
        ? `${loaderData.result.displayName} · ${loaderData.result.code}, ${loaderData.result.test.title} · Read AI`
        : "Result · Read AI",
    },
  ];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const id = /^[1-9]\d{0,9}$/.test(params.id) ? Number(params.id) : null;
  const details = id === null ? null : await getResultDetails(env.DB, id);
  if (!details) throw data("This result does not exist, or it was removed.", { status: 404 });
  return {
    result: publicDetails(details),
    canDelete: readBrowserIdCookie(request) === details.browserId,
    siteKey: loadStartConfig(env as unknown as Record<string, unknown>).turnstileSiteKey,
  };
}

/** What each number means: the "tooltips" of TR-08, always visible and readable by keyboard. */
const METRIC_HELP = {
  WCPM: "Words correct per minute: words read correctly, per minute of speech.",
  Accuracy: "How many words were read correctly, 0 to 100.",
  Fluency: "How smoothly and evenly the text was read, 0 to 100.",
  Completeness: "How much of the text was read, 0 to 100 (Coach AZ only).",
  Agreement: "How closely the two coaches agree, 0 to 100.",
};

const STATUS = {
  auto: "Auto: the coaches agreed, so the AI scores are final.",
  needs_review: "Needs review: the coaches disagreed, and nobody has reviewed it yet.",
  reviewed: "Reviewed: the final scores come from the latest review.",
} as const;

const WHEN = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const when = (ms: number) => `${WHEN.format(ms)} UTC`;
/** A stored review value, which is untyped JSON. */
const num = (value: unknown) => (typeof value === "number" ? value : null);
const n = (value: number | null | undefined) =>
  value === null || value === undefined ? "--" : String(Math.round(value));

function ScoreCard({
  label,
  value,
  unit,
}: {
  label: keyof typeof METRIC_HELP;
  value: number;
  unit: string;
}) {
  return (
    <div className="rounded-card border-2 border-gray-200 p-4">
      <dt className="font-semibold text-gray-600">{label}</dt>
      <dd className="mt-1 text-h2 font-bold text-gray-900">
        {n(value)}
        <span className="ml-1 text-base font-medium text-gray-600">{unit}</span>
      </dd>
    </div>
  );
}

function WordList({ label, words }: { label: string; words: string[] }) {
  return (
    <div>
      <dt className="font-semibold text-gray-900">{label}</dt>
      <dd className="text-gray-600">{words.length > 0 ? words.join(", ") : "None"}</dd>
    </div>
  );
}

function PartSection({ part }: { part: PartDetails }) {
  const errors = [
    part.providerErrors.deepgram > 0 &&
      `Coach DG did not respond on ${part.providerErrors.deepgram} of ${part.attempts} attempts.`,
    part.providerErrors.azure > 0 &&
      `Coach AZ did not respond on ${part.providerErrors.azure} of ${part.attempts} attempts.`,
  ].filter((e): e is string => typeof e === "string");
  return (
    <section aria-labelledby={`part-${part.stepNumber}`} className="rounded-card bg-gray-50 p-6">
      <h3 id={`part-${part.stepNumber}`} className="text-h3 font-semibold text-gray-900">
        Part {part.stepNumber}
      </h3>
      <p className="mt-2 text-gray-900">{part.text}</p>
      {part.flags.length > 0 && (
        <ul className="mt-3 text-sm font-medium text-warning">
          {part.flags.map((flag) => (
            <li key={flag}>{FLAG_LABELS[flag] ?? flag}</li>
          ))}
        </ul>
      )}
      {errors.length > 0 && (
        <ul className="mt-3 text-sm text-gray-600">
          {errors.map((e) => (
            <li key={e}>{e} A missing answer is not a disagreement.</li>
          ))}
        </ul>
      )}
      <dl className="mt-4 grid gap-3 sm:grid-cols-3">
        <WordList label="Highlighted words" words={part.words.highlighted} />
        <WordList label="Words skipped" words={part.words.skipped} />
        <WordList label="Words added" words={part.words.added} />
      </dl>
      <dl className="mt-4 space-y-2">
        <div>
          <dt className="font-semibold text-gray-900">Coach DG heard (last attempt)</dt>
          <dd className="text-gray-600">{part.transcripts.deepgram || "Nothing"}</dd>
        </div>
        <div>
          <dt className="font-semibold text-gray-900">Coach AZ heard (last attempt)</dt>
          <dd className="text-gray-600">{part.transcripts.azure || "Nothing"}</dd>
        </div>
      </dl>
    </section>
  );
}

export default function ResultPage({ loaderData }: Route.ComponentProps) {
  const { result, canDelete, siteKey } = loaderData;
  const revalidator = useRevalidator();
  const [deleted, setDeleted] = useState(false);
  const reviewed = result.reviewStatus === "reviewed";

  if (deleted) {
    return (
      <main id="main" tabIndex={-1} className="mx-auto max-w-content px-8 py-12">
        <h1 className="text-h1 font-bold text-gray-900">Your result was deleted</h1>
        <p role="status" className="mt-4 text-gray-600">
          Your scores, feedback and transcripts for this test are gone.
        </p>
        <Link to="/portal" className="mt-6 inline-block font-semibold text-primary underline">
          Back to the portal
        </Link>
      </main>
    );
  }

  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-wide px-8 py-12">
      <Link to="/portal" className="font-semibold text-primary underline">
        Back to the portal
      </Link>
      <h1 className="mt-4 text-h1 font-bold text-gray-900">
        {result.displayName} · {result.code}
        {result.demo && (
          <span className="ml-3 align-middle rounded-control bg-gray-100 px-2 py-0.5 text-base font-medium text-gray-700">
            Demo
          </span>
        )}
      </h1>
      <p className="mt-2 text-gray-600">
        Level {result.test.cefr} · {result.test.title}
        {result.groupCode && <> · Group {result.groupCode}</>} · Finished {when(result.finalizedAt)}
      </p>
      <p data-testid="review-status" className="mt-4 font-semibold text-gray-900">
        {STATUS[result.reviewStatus]}
      </p>

      <section aria-labelledby="scores-title" className="mt-8">
        <h2 id="scores-title" className="text-h2 font-semibold text-gray-900">
          {reviewed ? "Final scores (reviewed)" : "Scores"}
        </h2>
        <dl className="mt-4 grid gap-4 sm:grid-cols-3">
          <ScoreCard label="WCPM" value={result.final.wcpm} unit="WCPM" />
          <ScoreCard label="Accuracy" value={result.final.accuracy} unit="/ 100" />
          <ScoreCard label="Fluency" value={result.final.fluency} unit="/ 100" />
        </dl>
        {reviewed && (
          <p className="mt-3 text-gray-600">
            AI scores: {n(result.ai.wcpm)} WCPM, accuracy {n(result.ai.accuracy)}, fluency{" "}
            {n(result.ai.fluency)}. They are kept and never changed.
          </p>
        )}
        <p className="mt-3 text-gray-600">
          Agreement between the coaches: {n(result.agreementScore)} / 100.
        </p>
      </section>

      {result.flagReasons.length > 0 && (
        <section aria-labelledby="flags-title" className="mt-8 rounded-card bg-warning-light p-6">
          <h2 id="flags-title" className="text-h3 font-semibold text-gray-900">
            Why this result was flagged
          </h2>
          <ul className="mt-2 list-disc pl-5 text-gray-900">
            {result.flagReasons.map((flag) => (
              <li key={flag}>{FLAG_LABELS[flag] ?? flag}</li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="feedback-title" className="mt-8">
        <h2 id="feedback-title" className="text-h2 font-semibold text-gray-900">
          AI feedback
        </h2>
        <dl className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-card bg-gray-50 p-6">
            <dt className="font-semibold text-gray-900">Coach DG (Deepgram)</dt>
            <dd className="mt-2 text-gray-900">{result.feedback.deepgram ?? "No feedback."}</dd>
          </div>
          <div className="rounded-card bg-gray-50 p-6">
            <dt className="font-semibold text-gray-900">Coach AZ (Azure)</dt>
            <dd className="mt-2 text-gray-900">{result.feedback.azure ?? "No feedback."}</dd>
          </div>
        </dl>
        <p className="mt-4 text-gray-900">
          <strong>Words with most trouble:</strong>{" "}
          {result.troubleWords.length > 0 ? result.troubleWords.join(", ") : "None"}
        </p>
      </section>

      <section aria-labelledby="parts-title" className="mt-8">
        <h2 id="parts-title" className="text-h2 font-semibold text-gray-900">
          Scores per part
        </h2>
        <p className="mt-2 text-gray-600">
          Each part&apos;s scores are the average of its attempts.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[48rem] text-left">
            <caption className="sr-only">
              Scores per part from Coach DG and Coach AZ, averaged over the attempts
            </caption>
            <thead className="text-sm text-gray-600">
              <tr>
                <th scope="col" rowSpan={2} className="pb-2 pr-4 align-bottom font-semibold">
                  Part
                </th>
                <th scope="col" rowSpan={2} className="pb-2 pr-4 align-bottom font-semibold">
                  Attempts
                </th>
                <th scope="col" rowSpan={2} className="pb-2 pr-4 align-bottom font-semibold">
                  Passed
                </th>
                <th scope="colgroup" colSpan={3} className="pr-4 font-semibold">
                  Coach DG
                </th>
                <th scope="colgroup" colSpan={4} className="font-semibold">
                  Coach AZ
                </th>
              </tr>
              <tr>
                {["WCPM", "Accuracy", "Fluency", "WCPM", "Accuracy", "Fluency", "Completeness"].map(
                  (label, i) => (
                    <th
                      key={i}
                      scope="col"
                      title={METRIC_HELP[label as keyof typeof METRIC_HELP]}
                      className="pb-2 pr-4 text-right font-semibold"
                    >
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {result.parts.map((part) => (
                <tr key={part.stepNumber} className="border-t border-gray-200">
                  <th scope="row" className="py-2 pr-4 font-semibold text-gray-900">
                    Part {part.stepNumber}
                  </th>
                  <td className="py-2 pr-4">{part.attempts}</td>
                  <td className="py-2 pr-4">{part.passed ? "Yes" : "No"}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{n(part.deepgram?.wcpm)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    {n(part.deepgram?.accuracy)}
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">{n(part.deepgram?.fluency)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{n(part.azure?.wcpm)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{n(part.azure?.accuracy)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{n(part.azure?.fluency)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    {n(part.azure?.completeness)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-6 space-y-4">
          {result.parts.map((part) => (
            <PartSection key={part.stepNumber} part={part} />
          ))}
        </div>
      </section>

      <section aria-labelledby="story-title" className="mt-8">
        <h2 id="story-title" className="text-h2 font-semibold text-gray-900">
          Original text
        </h2>
        <p className="mt-2 text-reading text-gray-900">{result.test.text}</p>
      </section>

      <section aria-labelledby="reviews-title" className="mt-8">
        <h2 id="reviews-title" className="text-h2 font-semibold text-gray-900">
          Review history
        </h2>
        {result.reviews.length === 0 ? (
          <p className="mt-2 text-gray-600">No reviews yet.</p>
        ) : (
          <ol className="mt-4 space-y-4" data-testid="review-history">
            {result.reviews.map((review) => (
              <li key={review.id} className="rounded-card border-2 border-gray-200 p-4">
                <p className="font-semibold text-gray-900">
                  {review.reviewerName}
                  {review.trusted && <span className="ml-2 text-sm text-success">Trusted</span>}
                  <span className="ml-2 font-normal text-gray-600">{when(review.createdAt)}</span>
                </p>
                <p className="mt-1 text-gray-900">
                  WCPM {n(num(review.oldValues.wcpm))} → {n(num(review.newValues.wcpm))}, accuracy{" "}
                  {n(num(review.oldValues.accuracy))} → {n(num(review.newValues.accuracy))}, fluency{" "}
                  {n(num(review.oldValues.fluency))} → {n(num(review.newValues.fluency))}
                </p>
                {/* Plain text: React escapes it, and line breaks are kept. */}
                {review.note && (
                  <p className="mt-1 whitespace-pre-line text-gray-600" data-testid="review-note">
                    {review.note}
                  </p>
                )}
                {review.revertedAt !== null && (
                  <p className="mt-1 font-medium text-danger">
                    Reverted by the admin on {when(review.revertedAt)}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
        <div className="mt-6 rounded-card border-2 border-gray-200 p-6">
          <ReviewForm
            resultId={result.id}
            ai={result.ai}
            reviewCount={result.reviews.length}
            siteKey={siteKey}
            onChanged={() => void revalidator.revalidate()}
          />
        </div>
      </section>

      <section aria-labelledby="help-title" className="mt-8 rounded-card bg-gray-50 p-6">
        <h2 id="help-title" className="text-h3 font-semibold text-gray-900">
          What the numbers mean
        </h2>
        <dl className="mt-3 space-y-2">
          {Object.entries(METRIC_HELP).map(([term, help]) => (
            <div key={term}>
              <dt className="inline font-semibold text-gray-900">{term}: </dt>
              <dd className="inline text-gray-600">{help}</dd>
            </div>
          ))}
          {Object.entries(FLAG_LABELS).map(([flag, label]) => (
            <div key={flag}>
              <dt className="inline font-semibold text-gray-900">Flag: </dt>
              <dd className="inline text-gray-600">{label}.</dd>
            </div>
          ))}
        </dl>
      </section>

      {canDelete && (
        <div className="mt-8">
          <DeleteResult resultId={result.id} onDeleted={() => setDeleted(true)} />
        </div>
      )}
    </main>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-content px-8 py-12">
      <h1 className="text-h1 font-bold text-gray-900">
        {notFound ? "Result not found" : "Something went wrong"}
      </h1>
      <p className="mt-4 text-gray-600">
        {notFound
          ? "This result does not exist, or it was removed."
          : "The result could not be loaded. Please try again in a moment."}
      </p>
      <Link to="/portal" className="mt-6 inline-block font-semibold text-primary underline">
        Back to the portal
      </Link>
    </main>
  );
}
