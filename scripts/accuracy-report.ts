/**
 * AI vs trusted-review accuracy report (T6.9): reads the portal's two CSV reports and prints the
 * report in Markdown (app/lib/accuracy.ts).
 *
 *   npm run accuracy:report -- --origin https://<host>                  # downloads both reports
 *   npm run accuracy:report -- --results results.csv --attempts attempts.csv
 *   ... --out docs/reviews/accuracy/2026-12-01.md
 *
 * Read-only. The report holds scores, rates and test numbers only; no names or codes.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { accuracyReport, buildCases } from "../app/lib/accuracy";
import { parseCsv } from "../app/lib/csv";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    results: { type: "string" },
    attempts: { type: "string" },
    out: { type: "string" },
  },
});

async function download(origin: string, file: string): Promise<string> {
  const response = await fetch(new URL(`/api/export/${file}`, origin), {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  return response.text();
}

async function main() {
  let resultsCsv: string;
  let attemptsCsv: string;
  if (values.origin) {
    [resultsCsv, attemptsCsv] = await Promise.all([
      download(values.origin, "results.csv"),
      download(values.origin, "attempts.csv"),
    ]);
  } else if (values.results && values.attempts) {
    resultsCsv = readFileSync(values.results, "utf8");
    attemptsCsv = readFileSync(values.attempts, "utf8");
  } else {
    throw new Error("Pass --origin, or both --results and --attempts.");
  }
  const report = accuracyReport(buildCases(parseCsv(resultsCsv), parseCsv(attemptsCsv)));
  if (values.out) {
    writeFileSync(values.out, report);
    console.log(`Written to ${values.out}.`);
  } else {
    console.log(report);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
