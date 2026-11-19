/**
 * Starting a test and submitting a recording for its current step (T2.3; TR-01, TR-02).
 * Scoring is behind `StepScorer`: the real pipeline (T3.1), or the stub, which always passes and
 * is switched on per environment by `STUB_SCORER` (never in production).
 *
 * Runtime-neutral: routes pass the Worker bindings, integration tests pass Miniflare ones.
 * Audio is only held for the request; nothing about it is stored except the step's outcome.
 */
import type { KVLike } from "./alerts";
import type { TestDetail } from "./catalog";
import { apiError } from "./errors";
import { guardTestStart } from "./limits";
import type { D1Like } from "./metrics";
import { MAX_RECORDING_BYTES, MAX_RECORDING_MS } from "./recorder-machine";
import {
  applyAttempt,
  buildSteps,
  newTestSession,
  OUTCOME_MESSAGES,
  type AttemptOutcome,
  type Step,
  type TestSession,
} from "./steps";
import { loadTestSession, saveTestSession } from "./test-session";
import { parseWav, WavError } from "./wav";

export type ScoreInput = {
  wav: Uint8Array<ArrayBuffer>;
  durationSec: number;
  step: Step;
  test: TestDetail;
  /** The session before this attempt: its run, and the attempt count so far. */
  session: TestSession;
  now: Date;
};

/** Scores for the page (T3.1); null for a scorer that failed. */
export type AttemptMetrics = {
  deepgram: { wcpm: number; accuracy: number; fluency: number } | null;
  azure: { wcpm: number; accuracy: number; fluency: number; completeness: number } | null;
  best: { wcpm: number; accuracy: number; fluency: number };
};

export type ScoreResult = {
  passed: boolean;
  highlightedWords?: string[];
  /** Set by the real scorer (T3.1), which saves the attempt. */
  attemptId?: string;
  feedback?: { deepgram: string | null; azure: string | null };
  metrics?: AttemptMetrics;
  /** One scorer failed after its retry; the other scored the attempt. */
  providerError?: "deepgram" | "azure";
};

/** "unavailable": both scorers failed, so nothing was scored or saved; the browser keeps the
 * recording and may send it again. */
export type StepScorer = (input: ScoreInput) => Promise<ScoreResult | "unavailable">;

/** The fixed scores and feedback the stub saves for every attempt. */
export const STUB_SCORES = { wcpm: 150, accuracy: 95, fluency: 92 };
export const STUB_FEEDBACK = "Stub scorer: no real scoring here. Every reading passes.";

/**
 * Gate A stand-in (T2.3): every attempt passes. It saves the attempt with fixed scores, so finalize
 * and the completion page work in local and CI (T2.5).
 */
export function stubScorer(db: D1Like): StepScorer {
  return async ({ step, test, session, now }) => {
    const attemptId = crypto.randomUUID();
    const s = STUB_SCORES;
    await db
      .prepare(
        `INSERT INTO attempts (
           id, participant_id, test_id, session_id, step_number, attempt_number,
           paragraph_read_number, deepgram_wcpm, deepgram_accuracy, deepgram_fluency,
           deepgram_confidence, azure_wcpm, azure_accuracy, azure_fluency, azure_completeness,
           deepgram_feedback, azure_feedback, highlighted_words, flags, passed, duration_ms,
           created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?8, ?9, ?10, 100, ?11, ?11, '[]', '[]',
                 1, 0, ?12)`,
      )
      .bind(
        attemptId,
        session.participantId,
        test.id,
        session.sessionId,
        step.number,
        session.attempt + 1,
        null,
        s.wcpm,
        s.accuracy,
        s.fluency,
        STUB_FEEDBACK,
        now.getTime(),
      )
      .run();
    return {
      passed: true,
      attemptId,
      feedback: { deepgram: STUB_FEEDBACK, azure: STUB_FEEDBACK },
      metrics: { deepgram: s, azure: { ...s, completeness: 100 }, best: s },
    };
  };
}

export const MIN_RECORDING_SEC = 0.5;
// The browser stops at exactly 120 s; allow a little for rounding.
const MAX_RECORDING_SEC = MAX_RECORDING_MS / 1000 + 1;

export type BeginInput = {
  db: D1Like;
  kv: KVLike;
  participantId: string;
  test: TestDetail;
  ipHash: string;
  dailySttMinutesCap: number;
  now: Date;
};

/**
 * Resumes the test in progress, or starts it: a new start uses one of the IP's 3 daily tests and
 * is refused while the demo is paused (T1.4).
 */
export async function beginTest(input: BeginInput): Promise<TestSession | Response> {
  const existing = await loadTestSession(input.kv, input.participantId, input.test.id);
  if (existing && !existing.done) return existing;
  const refused = await guardTestStart(input);
  if (refused) return refused;
  // The result row exists from the start (review_status stays null until finalize, T3.7).
  const sessionId = crypto.randomUUID();
  const row = await input.db
    .prepare(
      `INSERT INTO test_results (participant_id, test_id, session_id, started_at)
       VALUES (?1, ?2, ?3, ?4) RETURNING id`,
    )
    .bind(input.participantId, input.test.id, sessionId, input.now.getTime())
    .first<{ id: number }>();
  if (!row) throw new Error("test_results insert returned no id");
  const session = newTestSession(input.participantId, input.test.id, input.now, {
    sessionId,
    resultId: row.id,
  });
  await saveTestSession(input.kv, session);
  return session;
}

export type AttemptResponse = Pick<
  ScoreResult,
  "attemptId" | "feedback" | "metrics" | "providerError"
> & {
  /** Words to practise before the retry (T2.4); empty when the test moves on. */
  highlightedWords: string[];
  /** One of the two scorers failed but the attempt was saved (T2.6; set from Epic E3). */
  scorerUnavailable?: boolean;
  outcome: AttemptOutcome;
  passed: boolean;
  message: string;
  stepNumber: number;
  attempt: number;
  done: boolean;
};

export type SubmitInput = {
  kv: KVLike;
  participantId: string;
  test: TestDetail;
  /** The step the browser recorded; must still be the current one. */
  stepNumber: number;
  audio: Uint8Array<ArrayBuffer>;
  scorer: StepScorer | null;
  now: Date;
};

export async function submitAttempt(input: SubmitInput): Promise<Response> {
  const { kv, participantId, test, now } = input;
  const session = await loadTestSession(kv, participantId, test.id);
  if (!session || session.done) {
    return apiError("NOT_FOUND", "This test is not in progress. Please start it again.");
  }
  if (input.stepNumber !== session.stepNumber) {
    return apiError("VALIDATION_FAILED", "This step is out of date. Please reload the page.", {
      fields: { stepNumber: `The current step is ${session.stepNumber}.` },
    });
  }

  if (input.audio.length > MAX_RECORDING_BYTES) {
    return apiError("AUDIO_TOO_LARGE", "The recording is larger than 10 MB. Please record again.");
  }
  let durationSec: number;
  try {
    const info = parseWav(input.audio);
    if (info.sampleRate !== 16_000 || info.channels !== 1 || info.bitsPerSample !== 16) {
      return apiError("VALIDATION_FAILED", "The recording must be 16 kHz mono WAV.");
    }
    durationSec = info.durationSec;
  } catch (error) {
    if (!(error instanceof WavError)) throw error;
    return apiError("VALIDATION_FAILED", "The recording could not be read. Please record again.");
  }
  if (durationSec > MAX_RECORDING_SEC) {
    return apiError(
      "AUDIO_TOO_LARGE",
      "The recording is longer than 2 minutes. Please record again.",
    );
  }
  if (durationSec < MIN_RECORDING_SEC) {
    return apiError("VALIDATION_FAILED", "The recording is too short. Please read the text aloud.");
  }

  if (!input.scorer) {
    return apiError("PROVIDER_ERROR", "Scoring is not available yet. Please try again later.", {
      retryable: true,
    });
  }
  const steps = buildSteps(test.sentences.map((s) => s.id));
  const step = steps[session.stepNumber - 1];
  const scored = await input.scorer({
    wav: input.audio,
    durationSec,
    step,
    test,
    session,
    now,
  });
  if (scored === "unavailable") {
    return apiError("PROVIDER_ERROR", "Scoring is not available right now. Please send again.", {
      retryable: true,
    });
  }
  const passed = scored.passed;

  const next = applyAttempt(
    session,
    passed,
    { maxAttempts: test.maxAttemptsPerStep, stepCount: steps.length },
    now,
  );
  // The words stay on the session for the retry, so a reload shows them again (T2.4).
  next.session.highlightedWords = next.outcome === "retry" ? (scored.highlightedWords ?? []) : [];
  await saveTestSession(kv, next.session);

  const body: AttemptResponse = {
    outcome: next.outcome,
    passed,
    message: OUTCOME_MESSAGES[next.outcome],
    stepNumber: next.session.stepNumber,
    attempt: next.session.attempt,
    done: next.session.done,
    highlightedWords: next.session.highlightedWords,
    ...(scored.attemptId ? { attemptId: scored.attemptId } : {}),
    ...(scored.feedback ? { feedback: scored.feedback } : {}),
    ...(scored.metrics ? { metrics: scored.metrics } : {}),
    ...(scored.providerError
      ? { providerError: scored.providerError, scorerUnavailable: true }
      : {}),
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
