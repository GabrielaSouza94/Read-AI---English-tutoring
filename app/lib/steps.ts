/**
 * The step engine (T2.3; BR-02, BR-RULE-04, TR-02). A story is read in 3 parts, one after the
 * other: its sentences split into thirds, each read once. Each step allows the test's
 * `max_attempts_per_step`; a pass, or a fail on the last attempt, moves to the next step.
 * Pure: the session state is stored in KV by `~/lib/test-session`.
 */
import type { STEP_TYPES } from "../db/schema";

export type StepType = (typeof STEP_TYPES)[number];

export type Step = {
  number: number;
  type: StepType;
  sentenceIds: number[];
};

export const PART_COUNT = 3;

/**
 * The steps for a test, from its sentence ids in reading order: 3 parts of about a third each
 * (5 sentences: 2 + 1 + 2; 6: 2 + 2 + 2; 7: 2 + 3 + 2). A story under 3 sentences has one part
 * per sentence.
 */
export function buildSteps(sentenceIds: number[]): Step[] {
  if (sentenceIds.length === 0) throw new Error("test has no sentences");
  const n = sentenceIds.length;
  const ends = [
    ...new Set(
      Array.from({ length: PART_COUNT }, (_, i) => Math.round(((i + 1) * n) / PART_COUNT)),
    ),
  ].filter((end) => end > 0);
  return ends.map((end, i): Step => ({
    number: i + 1,
    type: "part",
    sentenceIds: sentenceIds.slice(i === 0 ? 0 : ends[i - 1], end),
  }));
}

export type StepRecord = { stepNumber: number; attempts: number; passed: boolean };

/** One participant's progress through one test. */
export type TestSession = {
  participantId: string;
  testId: number;
  /** This run of the test: its attempts and its `test_results` row carry it (T3.7). */
  sessionId: string;
  /** The `test_results` row created when the run started; finalize fills it in. */
  resultId: number;
  /** The step being read now (1-based); the last step once done. */
  stepNumber: number;
  /** Attempts already made on the current step. */
  attempt: number;
  history: StepRecord[];
  /** Words to practise before retrying the current step (T2.4), if the last attempt failed. */
  highlightedWords?: string[];
  done: boolean;
  startedAt: number;
  updatedAt: number;
};

export function newTestSession(
  participantId: string,
  testId: number,
  now: Date,
  run: { sessionId: string; resultId: number },
): TestSession {
  return {
    participantId,
    testId,
    ...run,
    stepNumber: 1,
    attempt: 0,
    history: [],
    done: false,
    startedAt: now.getTime(),
    updatedAt: now.getTime(),
  };
}

export type AttemptOutcome = "passed" | "retry" | "auto-progressed";

export type StepRules = { maxAttempts: number; stepCount: number };

/** The session after one scored attempt on the current step. */
export function applyAttempt(
  session: TestSession,
  passed: boolean,
  rules: StepRules,
  now: Date,
): { session: TestSession; outcome: AttemptOutcome } {
  if (session.done) throw new Error("test already finished");
  const attempts = session.attempt + 1;
  const updatedAt = now.getTime();

  if (!passed && attempts < rules.maxAttempts) {
    return { session: { ...session, attempt: attempts, updatedAt }, outcome: "retry" };
  }

  const history = [...session.history, { stepNumber: session.stepNumber, attempts, passed }];
  const last = session.stepNumber >= rules.stepCount;
  return {
    session: {
      ...session,
      stepNumber: last ? session.stepNumber : session.stepNumber + 1,
      attempt: 0,
      history,
      done: last,
      updatedAt,
    },
    outcome: passed ? "passed" : "auto-progressed",
  };
}

/** Shown after each attempt (BR-RULE-04: an encouraging message when moving on after the limit). */
export const OUTCOME_MESSAGES: Record<AttemptOutcome, string> = {
  passed: "Well done! On to the next step.",
  retry: "Not quite yet. Look at the highlighted words and try again.",
  "auto-progressed": "Good effort! Let's move on to the next part.",
};
