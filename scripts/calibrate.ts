/**
 * Calibration report (T6.7): replays the stored attempts of finished, non-demo results through the
 * pass rule and finalize code, under the current thresholds (the seed) and an optional candidate.
 *
 *   npm run calibrate -- --env staging --since 2026-11-20
 *   npm run calibrate -- --env staging --candidate docs/reviews/calibration/candidate.json
 *
 * The candidate file holds overrides per test id, for example
 *   { "1": { "fluencyThreshold": 70 }, "4": { "mismatchWcpmPct": 30 } }
 *
 * Read-only. Prints rates and scores only: no names, codes or transcripts.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { SEED_TESTS } from "../app/db/seed-data";
import {
  type CalAttempt,
  calibrationQuery,
  calibrationReport,
  type Candidates,
} from "../app/lib/calibration";

const ROOT = join(import.meta.dirname, "..");
const WRANGLER = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

const { values } = parseArgs({
  options: {
    env: { type: "string", default: "staging" },
    since: { type: "string" },
    candidate: { type: "string" },
  },
});

function main() {
  const env = values.env;
  if (env !== "local" && env !== "staging" && env !== "production") {
    throw new Error("--env must be local, staging or production");
  }
  const candidates = values.candidate
    ? (JSON.parse(readFileSync(values.candidate, "utf8")) as Candidates)
    : {};
  const sql = calibrationQuery(values.since).replace(/\s+/g, " ");
  const args = [WRANGLER, "d1", "execute", "DB", "--config", join(ROOT, "wrangler.jsonc")];
  args.push(...(env === "local" ? ["--local"] : ["--remote", "--env", env]));
  args.push("--json", "--command", sql);
  // Large result sets: give the JSON room.
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`wrangler exited with status ${result.status}\n${result.stderr}`);
  }
  const [{ results }] = JSON.parse(result.stdout) as [{ results: CalAttempt[] }];
  console.log(`# Calibration report: ${env}${values.since ? ` since ${values.since}` : ""}\n`);
  console.log(
    `${new Set(results.map((r) => r.result_id)).size} finished results, ${results.length} attempts.\n`,
  );
  console.log(calibrationReport(SEED_TESTS, results, candidates));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
