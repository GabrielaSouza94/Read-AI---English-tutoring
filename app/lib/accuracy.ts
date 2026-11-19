/**
 * AI vs trusted-review accuracy report (T6.9; BR-11, BRD objective 4, TR-10, TR-12). Reads the
 * portal's two CSV reports: the results file for the AI best-of and final scores, flags and
 * reviews; the attempts file for each scorer's own scores, averaged as finalize does. Compares
 * them on results whose latest review is trusted, per metric, per scorer and per level, and
 * measures flag precision. Pure: `scripts/accuracy-report.ts` reads the files.
 *
 * A result is identified by participant (display name and code) and test: a participant takes
 * each test once.
 */
import { SEED_TESTS, type SeedTest } from "../db/seed-data";
import { sentenceIdsOf, seedRules } from "./calibration";
import { aggregateSteps, type AttemptRow, summarise } from "./finalize";
import { CODE_ALPHABET } from "./participant";
import type { Scores } from "./pass-rule";

export const MIN_COMPLETED = 25;
/** Below this many trusted reviews in a group, its numbers are shown but not acted on. */
export const MIN_TRUSTED_FOR_ADVICE = 10;
/** A reviewer "changed" a score when it moved by more than this. */
const CHANGE_TOLERANCE = 0.5;

const METRICS = ["wcpm", "accuracy", "fluency"] as const;
type Metric = (typeof METRICS)[number];
const LABEL: Record<Metric, string> = { wcpm: "WCPM", accuracy: "Accuracy", fluency: "Fluency" };
const COLUMN: Record<Metric, string> = { wcpm: "WCPM", accuracy: "Accuracy", fluency: "Fluency" };
/** A bias worth acting on: WCPM in words a minute, the others in points. */
const BIAS_LIMIT: Record<Metric, number> = { wcpm: 5, accuracy: 3, fluency: 3 };

type Row = Record<string, string>;

export type ResultCase = {
  key: string;
  testId: number;
  ai: Scores;
  final: Scores;
  deepgram: Scores | null;
  azure: Scores | null;
  flagged: boolean;
  flagReasons: string[];
  trusted: boolean;
  changed: boolean;
};

const num = (value: string | undefined) => {
  const n = value === undefined || value === "" ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
};
const scores = (row: Row, prefix: string): Scores | null => {
  const [wcpm, accuracy, fluency] = METRICS.map((m) => num(row[`${prefix} ${COLUMN[m]}`]));
  return wcpm === null || accuracy === null || fluency === null
    ? null
    : { wcpm, accuracy, fluency };
};
/**
 * The seeded demo results are fictional (T4.4). The CSV has no demo column, but their codes
 * contain 0 or 1, which generated codes never do (`CODE_ALPHABET`).
 */
export function isDemoParticipant(participant: string): boolean {
  const code = participant.split("·").pop()?.trim() ?? "";
  return [...code].some((c) => !CODE_ALPHABET.includes(c));
}

const keyOf = (row: Row) => `${row["Participant"]}\u0000${row["Test ID"]}`;

/** Each scorer's result-level scores from its attempts, the way finalize averages them. */
function scorerScores(test: SeedTest, attempts: Row[]) {
  const rows: AttemptRow[] = attempts.map((a) => ({
    step_number: Number(a["Step Number"]),
    deepgram_wcpm: num(a["Deepgram WCPM"]),
    deepgram_accuracy: num(a["Deepgram Accuracy"]),
    deepgram_fluency: num(a["Deepgram Fluency"]),
    deepgram_confidence: num(a["Deepgram Confidence"]),
    azure_wcpm: num(a["Azure WCPM"]),
    azure_accuracy: num(a["Azure Accuracy"]),
    azure_fluency: num(a["Azure Fluency"]),
    azure_completeness: num(a["Azure Completeness"]),
    azure_prosody: null,
    flags: "[]",
    passed: a["Passed"] === "Yes" ? 1 : 0,
    deepgram_feedback: null,
    azure_feedback: null,
  }));
  const summary = summarise(aggregateSteps(sentenceIdsOf(test), rows), seedRules(test));
  return { deepgram: summary.deepgram, azure: summary.azure };
}

/** Joins the two files into one case per finished result. */
export function buildCases(results: Row[], attempts: Row[], tests = SEED_TESTS): ResultCase[] {
  const attemptsBy = new Map<string, Row[]>();
  for (const a of attempts) attemptsBy.set(keyOf(a), [...(attemptsBy.get(keyOf(a)) ?? []), a]);
  return results.flatMap((r): ResultCase[] => {
    const test = tests.find((t) => t.id === Number(r["Test ID"]));
    const ai = scores(r, "AI");
    const final = scores(r, "Final");
    if (!test || !ai || !final || !r["Finalized At"]) return [];
    if (isDemoParticipant(r["Participant"] ?? "")) return [];
    const own = attemptsBy.get(keyOf(r)) ?? [];
    const { deepgram, azure } = own.length
      ? scorerScores(test, own)
      : { deepgram: null, azure: null };
    const flagReasons = (r["Flag Reasons"] ?? "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    return [
      {
        key: keyOf(r),
        testId: test.id,
        ai,
        final,
        deepgram,
        azure,
        flagged: flagReasons.length > 0,
        flagReasons,
        trusted: r["Review Status"] === "Reviewed" && r["Trusted"] === "Yes",
        changed: METRICS.some((m) => Math.abs(ai[m] - final[m]) > CHANGE_TOLERANCE),
      },
    ];
  });
}

export type Comparison = { n: number; mae: number; bias: number };

/** Mean absolute and mean signed difference (source minus final) on trusted cases. */
export function compare(
  cases: ResultCase[],
  metric: Metric,
  source: (c: ResultCase) => Scores | null,
): Comparison {
  const pairs = cases.flatMap((c) => {
    const s = source(c);
    return c.trusted && s ? [s[metric] - c.final[metric]] : [];
  });
  const n = pairs.length;
  const round = (x: number) => Math.round(x * 10) / 10;
  return {
    n,
    mae: n ? round(pairs.reduce((a, d) => a + Math.abs(d), 0) / n) : NaN,
    bias: n ? round(pairs.reduce((a, d) => a + d, 0) / n) : NaN,
  };
}

export type FlagPrecision = {
  flaggedTrusted: number;
  changedWhenFlagged: number;
  precision: number;
  unflaggedTrusted: number;
  changedWhenUnflagged: number;
  byReason: { reason: string; n: number; precision: number }[];
};

/** Of the flagged results a trusted reviewer looked at, how many did they change? */
export function flagPrecision(cases: ResultCase[]): FlagPrecision {
  const trusted = cases.filter((c) => c.trusted);
  const flagged = trusted.filter((c) => c.flagged);
  const unflagged = trusted.filter((c) => !c.flagged);
  const share = (part: number, whole: number) => (whole ? part / whole : NaN);
  const reasons = [...new Set(flagged.flatMap((c) => c.flagReasons))].sort();
  return {
    flaggedTrusted: flagged.length,
    changedWhenFlagged: flagged.filter((c) => c.changed).length,
    precision: share(flagged.filter((c) => c.changed).length, flagged.length),
    unflaggedTrusted: unflagged.length,
    changedWhenUnflagged: unflagged.filter((c) => c.changed).length,
    byReason: reasons.map((reason) => {
      const own = flagged.filter((c) => c.flagReasons.includes(reason));
      return {
        reason,
        n: own.length,
        precision: share(own.filter((c) => c.changed).length, own.length),
      };
    }),
  };
}

const SOURCES = [
  ["AI (best of)", (c: ResultCase) => c.ai],
  ["Deepgram", (c: ResultCase) => c.deepgram],
  ["Azure", (c: ResultCase) => c.azure],
] as const;

const fmt = (x: number) => (Number.isNaN(x) ? "--" : x.toFixed(1));
const signed = (x: number) => (Number.isNaN(x) ? "--" : `${x > 0 ? "+" : ""}${x.toFixed(1)}`);
const pct = (x: number) => (Number.isNaN(x) ? "--" : `${Math.round(x * 100)}%`);

/** Plain-language advice from the numbers; empty below the data the task asks for. */
export function recommendations(cases: ResultCase[], tests = SEED_TESTS): string[] {
  const out: string[] = [];
  const trusted = cases.filter((c) => c.trusted);
  // Scorers: which one tracks the reviewers, per metric, over all levels.
  for (const m of METRICS) {
    const dg = compare(cases, m, (c) => c.deepgram);
    const az = compare(cases, m, (c) => c.azure);
    const best = compare(cases, m, (c) => c.ai);
    if (Math.min(dg.n, az.n) < MIN_TRUSTED_FOR_ADVICE) continue;
    const [closer, other, a, b] =
      dg.mae <= az.mae ? ["Deepgram", "Azure", dg, az] : ["Azure", "Deepgram", az, dg];
    if (b.mae - a.mae >= Math.max(BIAS_LIMIT[m] / 2, 0.2 * b.mae)) {
      out.push(
        `${LABEL[m]}: ${closer} is closer to the trusted reviews than ${other} (mean difference ${fmt(a.mae)} against ${fmt(b.mae)}). Consider using ${closer} alone for ${LABEL[m]} instead of the best of both.`,
      );
    }
    if (best.bias > BIAS_LIMIT[m] && Math.min(dg.mae, az.mae) < best.mae) {
      out.push(
        `${LABEL[m]}: the best of both runs ${signed(best.bias)} above the reviewers, and a single scorer is closer. Taking the best of two scorers overstates this metric.`,
      );
    }
  }
  // Thresholds: a steady bias at a level moves the real pass mark.
  for (const test of tests) {
    const own = cases.filter((c) => c.testId === test.id);
    const threshold: Record<Metric, number> = {
      wcpm: test.fluencyThreshold,
      accuracy: test.accuracyThreshold,
      fluency: test.fluencyScoreThreshold,
    };
    for (const m of METRICS) {
      const b = compare(own, m, (c) => c.ai);
      if (b.n < MIN_TRUSTED_FOR_ADVICE || Math.abs(b.bias) <= BIAS_LIMIT[m]) continue;
      const direction = b.bias > 0 ? "above" : "below";
      const suggested = Math.round(threshold[m] + b.bias);
      out.push(
        `Test ${test.id} (${test.cefr}): AI ${LABEL[m]} runs ${signed(b.bias)} ${direction} the trusted reviews (${b.n} results). The pass mark of ${threshold[m]} behaves like ${Math.round(threshold[m] - b.bias)} on the reviewers' scale; consider ${suggested}.`,
      );
    }
  }
  // Flags: are they worth a reviewer's time?
  const f = flagPrecision(cases);
  if (f.flaggedTrusted >= MIN_TRUSTED_FOR_ADVICE) {
    if (f.precision < 0.5) {
      out.push(
        `Flags: reviewers changed only ${pct(f.precision)} of the flagged results they checked. Loosen the mismatch limits (the T6.7 sweep shows the effect).`,
      );
    }
    if (f.unflaggedTrusted >= MIN_TRUSTED_FOR_ADVICE) {
      const missed = f.changedWhenUnflagged / f.unflaggedTrusted;
      if (missed > 0.25) {
        out.push(
          `Flags: reviewers also changed ${pct(missed)} of the unflagged results they checked. Tighten the mismatch limits, or flag on more reasons.`,
        );
      }
    }
  }
  if (out.length === 0 && trusted.length >= MIN_TRUSTED_FOR_ADVICE) {
    out.push(
      "No change: the AI scores and the flags agree with the trusted reviews within the limits used here.",
    );
  }
  return out;
}

/** The whole report in Markdown. */
export function accuracyReport(cases: ResultCase[], tests = SEED_TESTS): string {
  const trusted = cases.filter((c) => c.trusted);
  const out = [
    "# AI vs trusted-review accuracy",
    "",
    `${cases.length} completed tests (the seeded demo results left out); ${trusted.length} with a trusted review. Differences are the source minus the trusted final score: mean absolute difference, then bias (+ means the AI scored higher).`,
    "",
  ];
  if (cases.length < MIN_COMPLETED) {
    out.push(
      `**Fewer than ${MIN_COMPLETED} completed tests:** the numbers below are shown for checking only, with no recommendation (T6.9).`,
      "",
    );
  }
  const groups: [string, ResultCase[]][] = [
    ["All levels", cases],
    ...tests.map((t): [string, ResultCase[]] => [
      `Test ${t.id} (${t.cefr})`,
      cases.filter((c) => c.testId === t.id),
    ]),
  ];
  for (const m of METRICS) {
    out.push(
      `## ${LABEL[m]}`,
      "",
      "| Group | Trusted | AI (best of) | Deepgram | Azure |",
      "| ----- | ------- | ------------ | -------- | ----- |",
    );
    for (const [name, own] of groups) {
      const cells = SOURCES.map(([, source]) => {
        const c = compare(own, m, source);
        return c.n ? `${fmt(c.mae)} (${signed(c.bias)})` : "--";
      });
      out.push(`| ${name} | ${own.filter((c) => c.trusted).length} | ${cells.join(" | ")} |`);
    }
    out.push("");
  }
  const f = flagPrecision(cases);
  out.push(
    "## Flags",
    "",
    `Flag precision: of ${f.flaggedTrusted} flagged results with a trusted review, the reviewer changed ${f.changedWhenFlagged} (${pct(f.precision)}).`,
    `Unflagged results with a trusted review: ${f.unflaggedTrusted}, of which ${f.changedWhenUnflagged} changed.`,
    "",
  );
  if (f.byReason.length) {
    out.push(
      "| Reason | Flagged and trusted | Changed |",
      "| ------ | ------------------- | ------- |",
    );
    for (const r of f.byReason) out.push(`| ${r.reason} | ${r.n} | ${pct(r.precision)} |`);
    out.push("");
  }
  out.push("## Recommendation", "");
  const advice = cases.length >= MIN_COMPLETED ? recommendations(cases, tests) : [];
  if (cases.length < MIN_COMPLETED) {
    out.push(`None yet: ${cases.length} of the ${MIN_COMPLETED} completed tests needed.`);
  } else if (advice.length === 0) {
    out.push(
      `Not enough trusted reviews to judge (fewer than ${MIN_TRUSTED_FOR_ADVICE} in every group). Trust more reviewers, or review more results as the admin.`,
    );
  } else {
    out.push(...advice.map((a) => `- ${a}`));
  }
  return out.join("\n") + "\n";
}
