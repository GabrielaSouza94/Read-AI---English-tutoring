/**
 * Browser and microphone matrix (T6.3): after a manual run on staging, prints one row per attempt
 * of the given participant codes, with the WAV and score checks from app/lib/matrix.ts.
 *
 *   npm run matrix:report -- --env staging K7Q2 AB12
 *
 * Read-only. Prints codes and numbers only: no names, no transcript text.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { matrixQuery, matrixTable, type MatrixRow } from "../app/lib/matrix";

const ROOT = join(import.meta.dirname, "..");
const WRANGLER = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

const { values, positionals } = parseArgs({
  options: { env: { type: "string", default: "staging" } },
  allowPositionals: true,
});

function main() {
  const env = values.env;
  if (env !== "local" && env !== "staging" && env !== "production") {
    throw new Error("--env must be local, staging or production");
  }
  const { sql, params } = matrixQuery(positionals.map((c) => c.toUpperCase()));
  // Wrangler's --command has no bound parameters. matrixQuery has checked each code is 4 capital
  // letters or digits, so quoting them here cannot change the query.
  const inlined = sql.replace(/\?(\d+)/g, (_, n: string) => `'${params[Number(n) - 1]}'`);
  const args = [WRANGLER, "d1", "execute", "DB", "--config", join(ROOT, "wrangler.jsonc")];
  args.push(...(env === "local" ? ["--local"] : ["--remote", "--env", env]));
  args.push("--json", "--command", inlined.replace(/\s+/g, " "));
  const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`wrangler exited with status ${result.status}\n${result.stderr}`);
  }
  const [{ results }] = JSON.parse(result.stdout) as [{ results: MatrixRow[] }];
  const found = new Set(results.map((r) => r.code));
  const missing = params.filter((c) => !found.has(c));
  console.log(matrixTable(results));
  if (missing.length > 0) console.log(`\nNo attempts found for: ${missing.join(", ")}`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
