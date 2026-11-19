/**
 * The review form on a result's page (T5.1; BR-10, BR-RULE-08, UC-2 steps 4-5). Pre-filled with the
 * AI scores; needs a reviewer name and the captcha. It sends how many reviews the page loaded, so a
 * review made meanwhile by someone else is not overwritten: the server answers 409 and the page
 * reloads its data to show the latest state. The server checks every rule; the form only shows them.
 */
import { useId, useState } from "react";
import { Link } from "react-router";

import { useHydrated } from "~/components/use-hydrated";
import { useTurnstile } from "~/components/use-turnstile";
import { postJson, RequestError, UNEXPECTED } from "~/lib/api-client";
import { NAME_MAX } from "~/lib/participant";
import type { Scores } from "~/lib/pass-rule";
import { REVIEW_LIMITS } from "~/lib/reviews";

type Field = "reviewerName" | "finalWcpm" | "finalAccuracy" | "finalFluency" | "note";

const input =
  "mt-2 block w-full rounded-button border-2 border-input-border px-4 py-2 focus:border-primary aria-invalid:border-danger";
const button =
  "rounded-button bg-primary px-5 py-2 font-semibold text-white hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60";

export function ReviewForm(props: {
  resultId: number;
  ai: Scores;
  reviewCount: number;
  siteKey: string;
  /** Reloads the page's data (new final scores and history). */
  onChanged: () => void;
}) {
  const ids = useId();
  const hydrated = useHydrated();
  const {
    container: captchaRef,
    token: captchaToken,
    failed: captchaFailed,
    reset: resetCaptcha,
  } = useTurnstile(props.siteKey, "review");
  const [fields, setFields] = useState<Partial<Record<Field, string>>>({});
  const [message, setMessage] = useState<{ kind: "error" | "saved"; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [noteLength, setNoteLength] = useState(0);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSending(true);
    setMessage(null);
    setFields({});
    try {
      await postJson(`/api/results/${props.resultId}/reviews`, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reviewerName: form.get("reviewerName"),
          finalWcpm: form.get("finalWcpm"),
          finalAccuracy: form.get("finalAccuracy"),
          finalFluency: form.get("finalFluency"),
          note: form.get("note"),
          expectedReviewCount: props.reviewCount,
          turnstileToken: captchaToken,
        }),
      });
      setMessage({ kind: "saved", text: "Thank you. Your review is saved and shown below." });
      props.onChanged();
    } catch (failure) {
      if (!(failure instanceof RequestError)) {
        setMessage({ kind: "error", text: UNEXPECTED });
      } else {
        setFields(failure.fields ?? {});
        setMessage({ kind: "error", text: failure.message });
        if (failure.code === "STALE_REVIEW") props.onChanged();
      }
    } finally {
      // A captcha token works once.
      resetCaptcha();
      setSending(false);
    }
  }

  const fieldProps = (name: Field) => ({
    id: `${ids}-${name}`,
    name,
    "aria-invalid": fields[name] ? true : undefined,
    "aria-describedby": fields[name] ? `${ids}-${name}-error` : undefined,
  });
  const fieldError = (name: Field) =>
    fields[name] && (
      <p id={`${ids}-${name}-error`} className="mt-1 text-sm font-medium text-danger">
        {fields[name]}
      </p>
    );
  const score = (name: Field, label: string, value: number, max: number) => (
    <div>
      <label htmlFor={`${ids}-${name}`} className="block font-semibold text-gray-900">
        {label}
      </label>
      <input
        {...fieldProps(name)}
        type="number"
        inputMode="decimal"
        min={0}
        max={max}
        step="any"
        required
        defaultValue={value}
        className={input}
      />
      {fieldError(name)}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate aria-labelledby="review-form-title" className="space-y-4">
      <h3 id="review-form-title" className="text-h3 font-semibold text-gray-900">
        Review this result
      </h3>
      <p className="text-gray-600">
        Listened differently? Set the final scores. The AI scores stay as they are, and your review
        is public, signed with your name. See the{" "}
        <Link to="/privacy" target="_blank" rel="noopener" className="text-primary underline">
          privacy notice (opens in a new tab)
        </Link>{" "}
        for what is stored.
      </p>
      <div>
        <label htmlFor={`${ids}-reviewerName`} className="block font-semibold text-gray-900">
          Your name
        </label>
        <p className="mt-1 text-sm text-gray-600">
          Shown as first name and last initial: &ldquo;Maria Lima&rdquo; becomes &ldquo;Maria
          L.&rdquo;.
        </p>
        <input
          {...fieldProps("reviewerName")}
          type="text"
          autoComplete="name"
          maxLength={NAME_MAX + 10}
          required
          className={input}
        />
        {fieldError("reviewerName")}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {score("finalWcpm", "WCPM (0-300)", props.ai.wcpm, REVIEW_LIMITS.wcpmMax)}
        {score("finalAccuracy", "Accuracy (0-100)", props.ai.accuracy, REVIEW_LIMITS.scoreMax)}
        {score("finalFluency", "Fluency (0-100)", props.ai.fluency, REVIEW_LIMITS.scoreMax)}
      </div>
      <div>
        <label htmlFor={`${ids}-note`} className="block font-semibold text-gray-900">
          Note <span className="font-normal text-gray-600">(optional)</span>
        </label>
        <textarea
          {...fieldProps("note")}
          rows={3}
          maxLength={REVIEW_LIMITS.noteMax}
          onChange={(e) => setNoteLength(e.currentTarget.value.length)}
          className={input}
        />
        <p className="mt-1 text-sm text-gray-600" aria-live="polite">
          {noteLength} of {REVIEW_LIMITS.noteMax} characters
        </p>
        {fieldError("note")}
      </div>
      <div>
        <div ref={captchaRef} data-testid="review-captcha" />
        {captchaFailed && (
          <p className="mt-2 text-sm font-medium text-danger">
            The captcha did not load. Reload the page to try again.
          </p>
        )}
      </div>
      <p role="alert" className="font-semibold text-danger">
        {message?.kind === "error" ? message.text : ""}
      </p>
      <p role="status" className="font-semibold text-success">
        {message?.kind === "saved" ? message.text : ""}
      </p>
      <button type="submit" className={button} disabled={!hydrated || sending || !captchaToken}>
        {sending ? "Saving…" : "Save review"}
      </button>
    </form>
  );
}
