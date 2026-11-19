/**
 * Demo results (T4.4; BR-18, TR-08, TR-17): eight finished tests so a first-time visitor sees the
 * portal working. They cover every status a visitor can meet: auto, needs review (one per flag
 * type), reviewed, and reviewed with a later review reverted by the admin.
 *
 * The scores are typical of the T3.8 fixtures (clean, slow, mumbled, noisy readings). Each part's
 * pass and flags, and each result's AI scores, agreement and flags, are worked out by the real
 * pass rule and finalize code, so the demo can never show a flag the app would not raise.
 *
 * Demo participants have `seeded = 1`: the portal tags them "Demo" and the retention job skips
 * them. Their codes use 0 and 1, which real codes never contain, so they cannot clash with a
 * participant. The browser id is not a real one, so "Delete my result" never shows for them.
 *
 * Every statement inserts only when its row is missing, so the seed runs on every deploy without
 * changing anything, and reviews visitors add to a demo result later (T5.1) are kept. To change
 * the demo, edit this file, then delete the demo participants (`DELETE FROM participants WHERE
 * seeded = 1`; the cascade removes the rest) and seed again. See docs/DEPLOYMENT.md.
 */
import { summarise, type StepAggregate } from "../lib/finalize";
import { decideAttempt, type Flag } from "../lib/pass-rule";
import { buildSteps } from "../lib/steps";
import { SEED_TESTS, sentenceId, type SeedTest } from "./seed-data";

type Triple = [wcpm: number, accuracy: number, fluency: number];

type Review = {
  reviewer: string;
  trusted: boolean;
  scores: Triple;
  note: string;
  /** Minutes after the result was finalized. */
  after: number;
  /** Minutes after the result was finalized, when the admin reverted it. */
  revertedAfter?: number;
};

export type DemoResult = {
  key: string;
  displayName: string;
  /** 4 characters with a 0 or a 1, so never a generated code. */
  code: string;
  testId: number;
  groupCode: string | null;
  /** Finalized this many hours after DEMO_EPOCH. */
  hour: number;
  /** Per part: Deepgram and Azure scores, Deepgram confidence, Azure completeness. */
  parts: { dg: Triple; az: Triple; confidence?: number; completeness?: number; tries?: number }[];
  /** Words to highlight, per part. */
  trouble: string[][];
  feedback: { deepgram: string; azure: string };
  reviews?: Review[];
  /** The flags this demo is meant to show; the seed test checks the rules really raise them. */
  expectedFlags: Flag[];
};

/** 2026-11-02 09:00 UTC: fixed, so every run writes the same rows. */
export const DEMO_EPOCH = Date.UTC(2026, 10, 2, 9);
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DEMO_BROWSER_ID = "demo-seed";

const same = (dg: Triple, delta: Triple = [-6, -2, 2]): { dg: Triple; az: Triple } => ({
  dg,
  az: [dg[0] + delta[0], dg[1] + delta[1], dg[2] + delta[2]],
});

export const DEMO_RESULTS: DemoResult[] = [
  {
    key: "auto-a2",
    displayName: "Ana P.",
    code: "DM01",
    testId: 1,
    groupCode: "DEMO-A",
    hour: 1,
    parts: [same([118, 97, 90]), same([112, 95, 88]), same([121, 98, 91])],
    trouble: [["umbrella"], [], []],
    feedback: {
      deepgram:
        "A smooth, steady read. You kept a good pace and read almost every word as written. Next time, try a little more expression in the last part.",
      azure:
        "Clear pronunciation throughout. Take care with the stress in “umbrella” (um-BREL-la); the rest sounded natural.",
    },
    expectedFlags: [],
  },
  {
    key: "auto-b1",
    displayName: "Bruno C.",
    code: "DM02",
    testId: 2,
    groupCode: "DEMO-A",
    hour: 5,
    parts: [same([104, 93, 84]), { ...same([98, 91, 82]), tries: 2 }, same([107, 94, 86])],
    trouble: [["vegetables"], ["nectar", "lavender"], []],
    feedback: {
      deepgram:
        "Good work. The second part took two tries, and the second try was much smoother. Keep practising longer sentences without stopping.",
      azure:
        "Your vowels were clear. Practise “nectar” and “lavender”, with the stress on the first syllable.",
    },
    expectedFlags: [],
  },
  {
    key: "accuracy-gap",
    displayName: "Chen W.",
    code: "DM03",
    testId: 3,
    groupCode: "DEMO-B",
    hour: 9,
    parts: [
      same([126, 95, 88], [-6, 3, 2]),
      { ...same([130, 92, 65], [-4, -18, 1]), tries: 2 },
      same([124, 94, 86], [-6, 3, 2]),
    ],
    trouble: [[], ["temperatures", "medication"], ["comfortably"]],
    feedback: {
      deepgram:
        "A confident, fast read with very few words missed. Watch the endings of longer words in the middle part.",
      azure:
        "Several sounds in the middle part were unclear, especially in “temperatures”. Slow down slightly on long words.",
    },
    expectedFlags: ["accuracy_gap"],
  },
  {
    key: "wcpm-gap",
    displayName: "Dina R.",
    code: "DM04",
    testId: 4,
    groupCode: null,
    hour: 14,
    parts: [same([142, 96, 90]), same([170, 95, 89], [-46, -1, -1]), same([138, 95, 91])],
    trouble: [[], ["exaggerates"], []],
    feedback: {
      deepgram:
        "A very fluent read at a high speed. Remember to pause at full stops so the listener can follow.",
      azure:
        "Natural rhythm and clear words. Some long pauses in the middle part made it sound slower than the rest.",
    },
    expectedFlags: ["wcpm_gap"],
  },
  {
    key: "verdict-split",
    displayName: "Eva M.",
    code: "DM05",
    testId: 1,
    groupCode: "DEMO-B",
    hour: 20,
    parts: [same([72, 90, 70]), same([66, 87, 62], [-12, -4, -6]), same([74, 89, 68])],
    trouble: [["morning"], ["forgets", "seat"], ["afternoon"]],
    feedback: {
      deepgram:
        "You read every part to the end. Your pace is close to the target; reading the story aloud once more will help.",
      azure:
        "Some words in the second part were hesitant. Practise “forgets” and “seat”, then read the part again.",
    },
    expectedFlags: ["verdict_split"],
  },
  {
    key: "unreliable-input",
    displayName: "Felipe A.",
    code: "DM06",
    testId: 2,
    groupCode: null,
    hour: 26,
    parts: [
      same([96, 90, 80]),
      { ...same([90, 88, 78]), confidence: 0.52, completeness: 74, tries: 2 },
      same([99, 91, 82]),
    ],
    trouble: [[], ["noticed", "nectar"], []],
    feedback: {
      deepgram:
        "Parts one and three were clear and steady. The second part was hard to hear, so its score may not be reliable.",
      azure:
        "The recording of the second part was noisy. Try a quieter room, and keep the microphone close.",
    },
    expectedFlags: ["unreliable_input"],
  },
  {
    key: "reviewed",
    displayName: "Grace O.",
    code: "DM07",
    testId: 3,
    groupCode: "DEMO-A",
    hour: 31,
    parts: [same([140, 97, 92]), same([136, 96, 90]), same([144, 97, 93])],
    trouble: [[], ["schedule"], []],
    feedback: {
      deepgram: "An excellent read: fast, accurate and easy to follow.",
      azure: "Very clear pronunciation. “Schedule” can be said either way; you were consistent.",
    },
    reviews: [
      {
        reviewer: "Prof. Lima",
        trusted: true,
        scores: [124, 96, 90],
        note: "Listened in class: a strong read, but a little slower than the AI measured.",
        after: 90,
      },
    ],
    expectedFlags: [],
  },
  {
    key: "reverted-review",
    displayName: "Hugo T.",
    code: "DM08",
    testId: 4,
    groupCode: "DEMO-B",
    hour: 38,
    parts: [same([134, 93, 86]), same([128, 92, 84]), same([137, 94, 87])],
    trouble: [["projection"], ["consequently"], ["inevitably"]],
    feedback: {
      deepgram: "A strong C1 read. Keep the same pace through the longest sentences.",
      azure: "Clear and natural. Practise “inevitably” (in-EV-i-ta-blee).",
    },
    reviews: [
      {
        reviewer: "Prof. Souza",
        trusted: true,
        scores: [120, 92, 85],
        note: "Fair overall; slightly generous on speed.",
        after: 60,
      },
      {
        reviewer: "Anon R.",
        trusted: false,
        scores: [0, 0, 0],
        note: "test",
        after: 120,
        revertedAfter: 180,
      },
    ],
    expectedFlags: [],
  },
];

/** SQL literal for trusted seed values. */
function literal(value: string | number | null): string {
  if (value === null) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Cannot seed a non-finite number: ${value}`);
    return String(value);
  }
  return `'${value.replaceAll("'", "''")}'`;
}

type Row = Record<string, string | number | null>;

const insertMissing = (table: string, row: Row) => {
  const columns = Object.keys(row);
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((c) => literal(row[c])).join(", ")}) ON CONFLICT DO NOTHING;`;
};

/** For tables without a natural key: insert unless a row matching `key` exists. */
const insertUnless = (table: string, row: Row, key: string[], raw: Record<string, string>) => {
  const columns = [...Object.keys(row), ...Object.keys(raw)];
  const values = [...Object.values(row).map(literal), ...Object.values(raw)];
  const match = key.map((c) => `${c} = ${c in raw ? raw[c] : literal(row[c])}`).join(" AND ");
  return `INSERT INTO ${table} (${columns.join(", ")}) SELECT ${values.join(", ")} WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${match});`;
};

const testOf = (id: number): SeedTest => {
  const test = SEED_TESTS.find((t) => t.id === id);
  if (!test) throw new Error(`no seed test ${id}`);
  return test;
};

/** Each part as finalize would aggregate it, decided by the real pass rule. */
export function demoParts(demo: DemoResult): StepAggregate[] {
  const test = testOf(demo.testId);
  const steps = buildSteps(test.sentences.map((_, i) => sentenceId(test.id, i + 1)));
  if (steps.length !== demo.parts.length) throw new Error(`${demo.key}: wrong number of parts`);
  return steps.map((step, i) => {
    const part = demo.parts[i];
    const [dw, da, df] = part.dg;
    const [aw, aa, af] = part.az;
    const confidence = part.confidence ?? 0.94;
    const completeness = part.completeness ?? 98;
    const decision = decideAttempt(
      { wcpm: dw, accuracy: da, fluency: df, meanConfidence: confidence, similarity: 1 },
      { wcpm: aw, accuracy: aa, fluency: af, completeness },
      test,
    );
    return {
      stepNumber: step.number,
      sentenceId: step.sentenceIds[step.sentenceIds.length - 1],
      stepType: step.type,
      paragraphReadNumber: null,
      attempts: part.tries ?? 1,
      passed: decision.passed,
      flags: decision.flags,
      deepgram: { wcpm: dw, accuracy: da, fluency: df, confidence },
      azure: { wcpm: aw, accuracy: aa, fluency: af, completeness, prosody: af - 3 },
    };
  });
}

function demoStatements(demo: DemoResult): string[] {
  const test = testOf(demo.testId);
  const participantId = `demo-${demo.key}`;
  const sessionId = `demo-${demo.key}`;
  const finalizedAt = DEMO_EPOCH + demo.hour * HOUR;
  const startedAt = finalizedAt - 5 * MINUTE;
  const resultId = `(SELECT id FROM test_results WHERE participant_id = ${literal(participantId)} AND session_id = ${literal(sessionId)})`;
  const parts = demoParts(demo);
  const summary = summarise(parts, test);
  const steps = buildSteps(test.sentences.map((_, i) => sentenceId(test.id, i + 1)));
  const sentenceText = (id: number) => test.sentences[(id % 100) - 1];

  const latest = [...(demo.reviews ?? [])].reverse().find((r) => r.revertedAfter === undefined);
  const final = latest
    ? { wcpm: latest.scores[0], accuracy: latest.scores[1], fluency: latest.scores[2] }
    : summary.ai;

  const statements = [
    insertMissing("participants", {
      id: participantId,
      display_name: demo.displayName,
      code: demo.code,
      browser_id: DEMO_BROWSER_ID,
      consent_at: startedAt,
      ip_hash: "demo",
      hidden: 0,
      seeded: 1,
      created_at: startedAt,
      // Ignored for seeded participants: the retention job skips them.
      delete_after: startedAt + 90 * 24 * HOUR,
    }),
    insertMissing("test_results", {
      participant_id: participantId,
      test_id: test.id,
      session_id: sessionId,
      started_at: startedAt,
      group_code: demo.groupCode,
      ai_wcpm: summary.ai.wcpm,
      ai_accuracy: summary.ai.accuracy,
      ai_fluency: summary.ai.fluency,
      final_wcpm: final.wcpm,
      final_accuracy: final.accuracy,
      final_fluency: final.fluency,
      review_status: latest ? "reviewed" : summary.reviewStatus,
      flag_reasons: JSON.stringify(summary.flagReasons),
      agreement_score: summary.agreementScore,
      ai_feedback_deepgram: demo.feedback.deepgram,
      ai_feedback_azure: demo.feedback.azure,
      finalized_at: finalizedAt,
    }),
  ];

  parts.forEach((part, i) => {
    const step = steps[i];
    const text = step.sentenceIds.map(sentenceText).join(" ");
    const trouble = demo.trouble[i] ?? [];
    for (let n = 1; n <= part.attempts; n++) {
      const last = n === part.attempts;
      const attemptId = `demo-${demo.key}-${step.number}-${n}`;
      // An earlier try that failed: slower, with the same trouble words.
      const slow = last ? 1 : 0.8;
      const dg = part.deepgram;
      const az = part.azure;
      if (!dg || !az) throw new Error("demo parts always have both scorers");
      statements.push(
        insertMissing("attempts", {
          id: attemptId,
          participant_id: participantId,
          test_id: test.id,
          session_id: sessionId,
          step_number: step.number,
          attempt_number: n,
          deepgram_transcript: text,
          deepgram_wcpm: Math.round(dg.wcpm * slow),
          deepgram_accuracy: dg.accuracy,
          deepgram_confidence: dg.confidence,
          deepgram_fluency: Math.round(dg.fluency * slow),
          azure_wcpm: Math.round(az.wcpm * slow),
          azure_accuracy: az.accuracy,
          azure_fluency: Math.round(az.fluency * slow),
          azure_completeness: az.completeness,
          azure_prosody: az.prosody,
          deepgram_feedback: last ? demo.feedback.deepgram : null,
          azure_feedback: last ? demo.feedback.azure : null,
          highlighted_words: JSON.stringify(trouble),
          flags: JSON.stringify(last ? part.flags : []),
          passed: last && part.passed ? 1 : 0,
          provider_error: null,
          duration_ms: 3800 + 400 * step.number,
          created_at: startedAt + (step.number * 60 + n * 20) * 1000,
        }),
        ...step.sentenceIds.map((id) =>
          insertMissing("attempt_step", {
            id: `${attemptId}:${id}`,
            attempt_id: attemptId,
            sentence_id: id,
            step_type: step.type,
            words_skipped: "[]",
            words_added: "[]",
            words_highlighted: JSON.stringify(
              trouble.filter((w) => sentenceText(id).toLowerCase().includes(w.toLowerCase())),
            ),
          }),
        ),
      );
    }
    statements.push(
      insertUnless(
        "test_step_result",
        {
          sentence_id: part.sentenceId,
          step_type: part.stepType,
          attempts: part.attempts,
          metrics_json: JSON.stringify({
            stepNumber: part.stepNumber,
            passed: part.passed,
            flags: part.flags,
            deepgram: part.deepgram,
            azure: part.azure,
          }),
        },
        ["test_results_id", "sentence_id"],
        { test_results_id: resultId },
      ),
    );
  });

  let previous = summary.ai;
  for (const review of demo.reviews ?? []) {
    const next = { wcpm: review.scores[0], accuracy: review.scores[1], fluency: review.scores[2] };
    statements.push(
      insertUnless(
        "review_events",
        {
          reviewer_name: review.reviewer,
          trusted: review.trusted ? 1 : 0,
          old_values: JSON.stringify(previous),
          new_values: JSON.stringify(next),
          note: review.note,
          ip_hash: "demo",
          created_at: finalizedAt + review.after * MINUTE,
          reverted_at:
            review.revertedAfter === undefined ? null : finalizedAt + review.revertedAfter * MINUTE,
        },
        ["test_results_id", "reviewer_name", "created_at"],
        { test_results_id: resultId },
      ),
    );
    if (review.revertedAfter === undefined) previous = next;
  }
  return statements;
}

/** The demo results. Safe to run on every deploy: rows that exist are left alone. */
export function demoSeedStatements(demos: DemoResult[] = DEMO_RESULTS): string[] {
  return demos.flatMap(demoStatements);
}
