/**
 * T6.6 (BR-RULE-12, TR-14): what the app logs. Reads every `log.info/warn/error("event", { … })`
 * and `log.with({ … })` call in app/ and workers/ and checks no field could carry a name, a note,
 * an email, an IP or audio. `redact()` in app/lib/log.ts would also blank such keys; this keeps
 * them from being logged at all, and fails when someone adds one.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [path] : [];
  });
}

/** The object literal that starts at `open` (a "{"), braces balanced. */
function objectAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

type LogCall = { file: string; event: string; fields: string[] };

/** The log calls in one source text: `{ a, b: x, c }` gives fields a, b, c (top level only). */
function callsIn(text: string, file: string): LogCall[] {
  const calls: LogCall[] = [];
  const pattern =
    /\b(?:\w*[lL]og)(?:\.with\(\s*(\{)|\.(?:info|warn|error)\(\s*"([\w-]+)"\s*(,\s*\{)?)/g;
  for (const match of text.matchAll(pattern)) {
    const event = match[2] ?? "with";
    if (!(match[1] ?? match[3])) {
      calls.push({ file, event, fields: [] });
      continue;
    }
    const object = objectAt(text, (match.index ?? 0) + match[0].lastIndexOf("{"));
    // Drop nested objects, calls and arrays, then read the top-level keys.
    let flat = object.slice(1, -1);
    for (let previous = ""; previous !== flat;) {
      previous = flat;
      flat = flat.replace(/\{[^{}]*\}|\([^()]*\)|\[[^[\]]*\]/g, "");
    }
    const fields = flat
      .split(",")
      .map((part) => part.trim().match(/^(?:\.\.\.)?([\w$]+)/)?.[1])
      .filter((key): key is string => Boolean(key));
    calls.push({ file, event, fields });
  }
  return calls;
}

function loggedFields(): LogCall[] {
  return [...sources(join(ROOT, "app")), ...sources(join(ROOT, "workers"))].flatMap((path) =>
    callsIn(readFileSync(path, "utf8"), relative(ROOT, path)),
  );
}

const SENSITIVE =
  /^(name|fullName|displayName|participantName|reviewerName|note|notes|email|adminEmail|ip|clientIp|ipAddress|audio|wav|body|cookie|password|token|transcript)$/i;

describe("log fields (T6.6)", () => {
  const calls = loggedFields();

  it("reads the fields of a log call, including shorthand and nested values", () => {
    const sample = `log.info("review_saved", { resultId, reviewerName: r.name, meta: { a: 1 }, n: f(x, y) });
      requestLog.warn("x"); log.with({ requestId, ip }).error("boom", { error });`;
    expect(callsIn(sample, "sample.ts")).toEqual([
      {
        file: "sample.ts",
        event: "review_saved",
        fields: ["resultId", "reviewerName", "meta", "n"],
      },
      { file: "sample.ts", event: "x", fields: [] },
      { file: "sample.ts", event: "with", fields: ["requestId", "ip"] },
    ]);
  });

  it("finds the app's log calls", () => {
    // Sanity: the scan sees the calls it is meant to check.
    expect(calls.length).toBeGreaterThan(20);
    expect(calls.map((c) => c.event)).toEqual(
      expect.arrayContaining(["session_started", "review_saved", "admin_action", "request"]),
    );
  });

  it("no log call has a field that could hold a name, note, email, IP, audio or a secret", () => {
    const offending = calls.flatMap((call) =>
      call.fields.filter((f) => SENSITIVE.test(f)).map((f) => `${call.file}: ${call.event}.${f}`),
    );
    expect(offending).toEqual([]);
  });
});
