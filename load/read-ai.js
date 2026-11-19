/* global __ENV */
/**
 * Load test (T6.5, TRD 3.1). Two k6 scenarios, run together or apart:
 *
 * - participants: 20 people at once each take test 1 through the API, start to completion page
 *   (UC-1). Needs the stub scorer, so the providers are mocked: local preview or CI only, because
 *   staging uses real providers, a real captcha and the 3-tests-per-IP cap.
 * - viewers: 100 people at once browse the portal: the lists, a search and a result's details
 *   (UC-2). Read-only, so it can also run on staging.
 *
 *   k6 run load/read-ai.js                                   # both, against http://localhost:4173
 *   k6 run -e SCENARIOS=viewers -e BASE_URL=https://<staging host> load/read-ai.js
 *
 * Targets: P95 attempt under 2 s, P95 portal page under 1.5 s, no failed requests.
 * See docs/reviews/T6.5-load-test.md.
 */
import { check, fail, sleep } from "k6";
import http from "k6/http";
import { Counter } from "k6/metrics";

const BASE_URL = (__ENV.BASE_URL || "http://localhost:4173").replace(/\/$/, "");
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(BASE_URL);
const SCENARIOS = (__ENV.SCENARIOS || "participants,viewers").split(",");
const DURATION = __ENV.DURATION || "2m";

if (SCENARIOS.includes("participants") && !LOCAL && !__ENV.ALLOW_REMOTE_PARTICIPANTS) {
  // A remote run would spend real provider minutes and hit the captcha and the per-IP caps.
  throw new Error("The participants scenario runs against a local preview (stub scorer) only.");
}

const all = {
  participants: {
    executor: "constant-vus",
    vus: 20,
    duration: DURATION,
    exec: "participant",
  },
  viewers: {
    executor: "constant-vus",
    vus: 100,
    duration: DURATION,
    exec: "viewer",
  },
};

export const options = {
  // \`vite preview\` listens on ::1 only; k6 tries IPv4 first.
  dns: LOCAL ? { policy: "preferIPv6" } : undefined,
  scenarios: Object.fromEntries(SCENARIOS.map((name) => [name, all[name]])),
  thresholds: {
    "http_req_duration{name:attempt}": ["p(95)<2000"],
    "http_req_duration{kind:portal}": ["p(95)<1500"],
    http_req_failed: ["rate==0"],
    checks: ["rate==1"],
    tests_completed: SCENARIOS.includes("participants") ? ["count>0"] : [],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "max"],
};

const testsCompleted = new Counter("tests_completed");

/** One second of a quiet 200 Hz tone, 16 kHz mono 16-bit WAV: what the recorder sends. */
const WAV = (() => {
  const rate = 16000;
  const samples = rate;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const text = (offset, s) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    view.setInt16(44 + i * 2, Math.round(3000 * Math.sin((2 * Math.PI * 200 * i) / rate)), true);
  }
  return buffer;
})();

/**
 * Locally, each test run gets its own client IP, as in the E2E tests: one machine stands in for
 * 20 people, and each IP may start 3 tests a day. Cloudflare overwrites this header elsewhere.
 */
function freshIpHeaders() {
  const octet = () => Math.floor(Math.random() * 254) + 1;
  return LOCAL ? { "cf-connecting-ip": `198.18.${octet()}.${octet()}` } : {};
}

/** A check that also pauses on failure, so a failing server does not get a tight retry loop. */
function ok(response, name) {
  const passed = check(response, { [`${name} 2xx`]: (r) => r.status >= 200 && r.status < 300 });
  if (!passed) sleep(1);
  return passed;
}

function json(response, name) {
  try {
    return response.json();
  } catch {
    fail(`${name}: status ${response.status}, not JSON`);
  }
}

/** UC-1: start, begin test 1, send each part until done, then the completion page. */
export function participant() {
  http.cookieJar().clear(BASE_URL);
  const ip = freshIpHeaders();
  const start = http.post(
    `${BASE_URL}/api/session/start`,
    JSON.stringify({
      name: "Load Tester",
      consent: true,
      // Turnstile's test secret (local and CI) accepts this dummy token.
      turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
    }),
    { headers: { "Content-Type": "application/json", ...ip }, tags: { name: "session_start" } },
  );
  if (!ok(start, "start")) return;

  const begin = http.post(`${BASE_URL}/api/assessment/begin`, JSON.stringify({ testId: 1 }), {
    headers: { "Content-Type": "application/json", ...ip },
    tags: { name: "begin" },
  });
  if (!ok(begin, "begin")) return;
  const session = json(begin, "begin");

  let stepNumber = session.stepNumber;
  for (let sent = 0; sent < 10; sent++) {
    const attempt = http.post(
      `${BASE_URL}/api/attempts`,
      {
        testId: "1",
        stepNumber: String(stepNumber),
        audio: http.file(WAV, "recording.wav", "audio/wav"),
      },
      { headers: ip, tags: { name: "attempt" } },
    );
    if (!ok(attempt, "attempt")) return;
    const body = json(attempt, "attempt");
    if (body.done) break;
    stepNumber = body.stepNumber;
    // Reading the next part aloud takes a few seconds.
    sleep(1 + Math.random() * 2);
  }

  // The completion page finalizes the result (idempotent).
  const done = http.get(`${BASE_URL}/assessment/completed?resultId=${session.resultId}`, {
    headers: ip,
    tags: { name: "completed" },
  });
  if (ok(done, "completed")) testsCompleted.add(1);
}

const TABS = ["", "?tab=completed", "?tab=needs-review", "?q=Demo"];

/** UC-2: a portal list, then the details of the first result on it. */
export function viewer() {
  const tab = TABS[Math.floor(Math.random() * TABS.length)];
  const list = http.get(`${BASE_URL}/portal${tab}`, {
    tags: { name: "portal_list", kind: "portal" },
  });
  if (!ok(list, "portal")) return;
  const match = /\/portal\/results\/(\d+)/.exec(list.body || "");
  sleep(1 + Math.random() * 2);
  if (!match) return;
  const details = http.get(`${BASE_URL}/portal/results/${match[1]}`, {
    tags: { name: "result_details", kind: "portal" },
  });
  ok(details, "details");
  // Reading a page before the next one.
  sleep(2 + Math.random() * 3);
}
