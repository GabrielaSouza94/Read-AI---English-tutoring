/**
 * "Delete my result" (T1.5): the button, its confirmation dialog, and `DELETE /api/results/:id`.
 * On the completion page and on the participant's own portal entry.
 */
import { useRef, useState } from "react";

import { useHydrated } from "~/components/use-hydrated";
import { postJson, RequestError, UNEXPECTED } from "~/lib/api-client";

const dangerButton =
  "rounded-button bg-danger px-5 py-2 font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";
const quietButton =
  "rounded-button border-2 border-gray-300 px-5 py-2 font-semibold text-gray-900 hover:bg-gray-50";

export function DeleteResult({ resultId, onDeleted }: { resultId: number; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const hydrated = useHydrated();

  async function confirm() {
    setDeleting(true);
    setError("");
    try {
      await postJson(`/api/results/${resultId}`, { method: "DELETE" });
      dialog.current?.close();
      onDeleted();
    } catch (failure) {
      setError(failure instanceof RequestError ? failure.message : UNEXPECTED);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        disabled={!hydrated}
        className="font-semibold text-danger underline disabled:opacity-60"
      >
        Delete my result
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="delete-title"
        className="m-auto max-w-md rounded-card p-6 backdrop:bg-gray-900/50"
      >
        <h2 id="delete-title" className="text-h3 font-semibold text-gray-900">
          Delete this result?
        </h2>
        <p className="mt-2 text-gray-600">
          Your scores, feedback and transcripts for this test are deleted for good. They also
          disappear from the portal.
        </p>
        <div role="alert" className="empty:hidden">
          {error && <p className="mt-3 font-medium text-danger">{error}</p>}
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" onClick={confirm} disabled={deleting} className={dangerButton}>
            {deleting ? "Deleting…" : "Delete for good"}
          </button>
          <button type="button" onClick={() => dialog.current?.close()} className={quietButton}>
            Keep it
          </button>
        </div>
      </dialog>
    </>
  );
}
