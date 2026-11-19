# Plan: current work

> Claude works through these one at a time (`/next`). Task ids, acceptance criteria and tests come from
> `Product materials/task-breakdown.md`. Tick a task only when its acceptance criteria are met.

## Before launch: owner checklist (Gate B, then T6.8)

Every open owner item from Sprints 2-5, in the order to do them. Each step only needs the ones above it. The details are in the linked files.
Claude's Sprint 5 work is done, apart from putting the calibrated values in (step 5). T6.8 (production launch) starts when steps 1-8 are ticked.

**1. Quick checks on staging (about an hour)**

- [ ] GitHub Actions: the latest `main` run is green and deployed to staging (it includes T5.3-T6.7)
- [ ] Take one test: the 3 parts, retries, the completion page (Sprint 4 change)
- [ ] Browser console on `/start`, during a test and on `/portal`: no Content-Security-Policy errors (T5.1)
- [ ] Save a review with the real Turnstile (T5.1)
- [ ] `/admin`: log in, try each action; while paused, `/start` shows "Demo paused"; resume (T5.2, T5.3)
- [ ] Look over the 8 demo results on the portal (T4.4)
- [ ] Download both CSV reports; open them in Excel and Google Sheets (T4.3)
- [ ] During a test, disconnect the network while sending; "Send again" works once back online (T2.6)

**2. Content and accounts**

- [ ] Approve the 4 stories in TRD §4.6, including the common first names (Maria, Daniel, Elena) (T6.1)
- [ ] Gemini key on the paid tier: the free key hits 429 at about 15 requests a minute, so the dry run would get fallback feedback (T3.5)
- [ ] Review the 22 feedback samples for tone (`docs/reviews/T3.5-feedback-samples.md`); apply the suggested Hub edits; `npm run feedback:check` (T3.5)

**3. Devices, with the privacy check folded in** (`docs/reviews/T6.3-browser-matrix.md`)

- [ ] Run test 1 in each of the 18 cells (Chrome on Windows and macOS, Edge, Firefox, Safari, Chromebook × built-in, USB and Bluetooth mic). Also try a denied microphone and Record again in each browser (T2.2). Fill in the results with `npm run matrix:report`
- [ ] Use made-up full names for these runs, and review one result under a made-up reviewer name. Then search the staging LangSmith project and the Workers logs for those surnames and your IP: no match (`docs/reviews/T6.6-lgpd-review.md`, T6.6)

**4. Accessibility** (`docs/reviews/T6.2-accessibility.md`)

- [ ] NVDA and VoiceOver runs from the checklist. They cover the result details tables (T4.2) and the Sprint 2 keyboard and screen-reader pass on the word review (T2.4, T6.2)

**5. Calibration dry run** (`docs/reviews/T6.7-calibration.md`)

- [ ] 10+ finished tests per level from several speakers, accents and microphones, on staging. Note the start date
- [ ] `npm run calibrate -- --env staging --since <date>`; listen to 3-5 flagged results per level; try candidates; send the chosen values to Claude
- [ ] Claude: values in the seed, TRD and BRD; deploy to staging; the before/after table (T6.7)

**6. Security scan, when nobody is taking a test** (`docs/reviews/T6.4-security-review.md`)

- [ ] OWASP ZAP baseline scan on staging. Send anything at Medium or High to Claude (T6.4)

**7. Gate B sign-off**

- [ ] Every box above ticked, or its open issue written down and accepted

**8. Ready for T6.8**

- [ ] Production secrets set (separate keys from staging; names only, see `docs/SECRETS.md`) and Turnstile production keys created
- [ ] Launch with `docs/reviews/T6.8-launch.md`: rollback rehearsal and a watched smoke run on staging, then the production approval, admin, smoke and test alert

**Does not block the launch**

- [ ] Recorded fixtures by consenting adults: the 8 for tests 1 and 4, clean + slow for tests 2 and 3 (T3.8). Then whole vs chunked Azure scoring, and slow reads, on those recordings (T3.3). The synthetic fixtures cover the tests until then. The audio has to be recorded outside the app, because the app never stores it

## Sprint 5: QA and calibration (weeks 9-10)

Goal: the MVP is accessible, secure, works on the browsers and microphones people use, keeps its
privacy promises, holds up under load, and its thresholds are tuned on real reads. Ends ready for
the production launch (T6.8, Sprint 6). Several tasks are manual: Claude writes the tests, scripts
and checklists, and the owner runs what needs real people, devices or accounts.

- [x] **T6.1 Load and approve the final stories**
  - [x] Content check in `test/seed-content.test.ts`: 5-7 sentences, 3 parts of 1-3 sentences, no digits or number words, at most 140 words, sentences end with ".", "?" or "!"; a test that the check catches each broken rule
  - [x] The seeded stories match TRD §4.6 word for word (read from the TRD)
  - [x] Found "one" in test 4, sentence 5: now "a single dimension" (owner decision; 115 words); `t4-long` fixture made again at -14%, tests updated; TRD v1.16, BRD v1.7
  - [ ] Owner approves the 4 texts in TRD §4.6, including common first names (Maria, Daniel, Elena) -- in the launch checklist
- [x] **T6.4 Security and abuse testing** (`docs/reviews/T6.4-security-review.md`)
  - [x] OWASP Top 10 review with evidence; abuse cases: replayed token, spoofed headers, oversized and malformed audio, CSV injection, review vandalism
  - [x] Security headers on every response (`SECURITY_HEADERS` in `app/lib/request.ts`): nosniff, frame DENY, referrer origin-only to other sites, microphone for this site only
  - [x] Fix: a huge `?page=` no longer breaks the portal query (page capped at 10,000)
  - [x] Tests: Int replayed Turnstile token refused (start and review), spoofed `X-Forwarded-For` and 4 other headers do not change the rate-limit key, SQL-shaped search and note stay text, markup in names refused, absurd page numbers; Unit headers; E2E headers on a page and the API; admin E2E waits 15 s (local full-run flakes)
  - [x] `npm audit --omit=dev`: 0 vulnerabilities
  - [ ] OWASP ZAP baseline scan on staging (owner; command in the review) -- in the launch checklist
- [x] **T6.6 LGPD compliance review** (`docs/reviews/T6.6-lgpd-review.md`)
  - [x] Every checklist item with evidence: tests, code and read-only aggregates from staging D1 and KV
  - [x] `test/privacy.int.test.ts`: a whole journey (start, 3 parts through the real pipeline with tracing, finalize, review, admin, CSV), then no full name, raw IP or audio in any D1 table, KV, LangSmith traces, provider requests or CSV; consent, display name, IP hash and 90-day date stored; "Delete my result" and the 90-day job leave nothing
  - [x] `test/log-fields.test.ts`: no log call in `app/` or `workers/` has a field that could hold a name, note, email, IP or audio
  - [x] Privacy notice: a section for reviewers; retention counted from the first start (dated 18 November 2026); the review form links to it
  - [ ] Owner: 5 staging tests with made-up surnames, then search LangSmith and the Workers logs for them -- in the launch checklist
- [x] **T6.2 Accessibility pass (WCAG 2.1 AA)** (`docs/reviews/T6.2-accessibility.md`)
  - [x] `e2e/a11y.spec.ts`: axe-core (WCAG 2.1 A/AA and best practices) on every page and state, 19 scans, no findings; one H1 and the skip link's target on each
  - [x] Keyboard only: UC-1 (skip link, start, choose a test, microphone check, 3 parts), the word review, UC-2 (search, open, save a review); focus ring on each control
  - [x] Fixes: the error page had no title; the admin pages had no skip-link target; the demo banner was outside every landmark; reduced motion now stops animations
  - [ ] NVDA and VoiceOver runs (owner; checklist in the review), including the result details tables -- in the launch checklist
- [x] **T6.3 Browser and microphone test matrix** (`docs/reviews/T6.3-browser-matrix.md`)
  - [x] Fix: an audio engine below 16 kHz (Bluetooth hands-free, 8 kHz) gave a WAV half as long, so twice as fast; the recorder now interpolates up (unit test at 8, 11.025 and 12 kHz; E2E with an 8 kHz context in Chromium)
  - [x] `npm run matrix:report -- --env staging <codes>`: one row per attempt with scoring time, both scorers' WCPM and accuracy, confidence and a sanity check (`app/lib/matrix.ts`; unit and integration tests); codes and numbers only
  - [x] Checklist for each run, the 18-cell results table and known issues
  - [ ] Owner: run test 1 in each cell (Chrome on Windows and macOS, Edge, Firefox, Safari, Chromebook × built-in, USB and Bluetooth mic) and fill in the results -- in the launch checklist
- [x] **T6.5 Load test** (`docs/reviews/T6.5-load-test.md`, `load/read-ai.js`)
  - [x] participants: 20 at once take test 1 with the stub scorer on the local preview, 2 minutes: 500 tests, attempt P95 378 ms (target 2 s), 0 errors
  - [x] viewers: 100 at once on the staging portal, 2 minutes: 4,449 pages, P95 183 ms (target 1.5 s), 0 errors
  - [x] Summaries saved in `docs/reviews/load/`; why attempts run locally in DECISIONS
- [ ] **T6.7 Calibration dry run** (`docs/reviews/T6.7-calibration.md`)
  - [x] `npm run calibrate`: replays stored attempts through the pass rule and finalize under the current values and a candidate; flag and pass rates per test, first-attempt percentiles, mismatch sweep with a suggestion in the 10-25% target (`app/lib/calibration.ts`)
  - [x] The replay matches the app on every attempt and result for all 8 test 1 fixtures (`test/calibration.int.test.ts`); unit tests for thresholds, retry limits, unread text, sweep and report
  - [x] Staging baseline saved (3 results, too few to tune)
  - [ ] Owner: dry run, 10+ finished tests per level from several speakers, then choose the values with the report -- in the launch checklist
  - [ ] Claude: final values in the seed, TRD §4.6 and §4.9, BRD Appendix B, and the before/after table -- in the launch checklist

## Sprint 6: Launch (weeks 11-12)

- [ ] **T6.8 Production launch** (`docs/reviews/T6.8-launch.md`)
  - [x] Smoke suite `smoke/production.spec.ts` (`playwright.smoke.config.ts`, headed, real captcha, real scorers): health, start, all of test 1 with no provider error, portal search, review, admin login, test alert, then the smoke result deleted (404); not in CI
  - [x] "Send a test alert" in the admin console and `{ action: "test-alert" }` in the API: same path and 10-minute dedupe as real alerts, audited (production has no debug routes)
  - [x] Launch runbook with the rollback rehearsal and a manual fallback for the captcha steps
  - [ ] Owner: a watched smoke run on staging (does Turnstile pass in the automated browser after a click?), then the launch steps

- [ ] **T6.9 AI vs trusted-review accuracy report** (`docs/reviews/T6.9-accuracy-report.md`)
  - [x] `npm run accuracy:report` (`app/lib/accuracy.ts`): reads both CSV reports or downloads them; per metric, level and scorer the mean absolute difference and bias against trusted final scores; flag precision, overall and per reason; recommendations on scorers, thresholds and mismatch limits from 25 completed tests; demo results left out
  - [x] `Deepgram Fluency` added to the attempts CSV (walkthrough and TRD updated); `parseCsv()` reads back what `toCsv()` writes
  - [x] Tests: Unit fixture CSVs with known values (MAE, bias, precision, the recommendations), CSV round trip; Int both real exports joined per result
  - [ ] After launch: 25+ completed tests with trusted reviews, then the report and a recommendation (owner trusts reviewers in `/admin`)

## MVP2: Own domain (after Gate C, or earlier -- see `task-breakdown.md` §14)

- [ ] T7.1 Domain, DNS and custom domains (`APP_ORIGIN`)
- [ ] T7.2 Redirects and browser-id hand-over (skip the hand-over if done before launch)
- [ ] T7.3 Email on the domain (Resend sender, `privacy@` through Email Routing)
- [ ] T7.4 Edge security on the zone (WAF rule, Access on staging, HSTS, Turnstile hostnames)
- [ ] T7.5 Cutover and documentation

## Done

### Sprint 4: Portal and review (weeks 7-8) -- done 2026-11-18

Goal: the public portal lists, searches and shows every result; anyone can submit a signed review;
the admin can log in, moderate and revert; participants can delete their result and old data expires.
Ends at Gate B (feature complete; final 4 stories loaded). Staging check: `docs/reviews/sprint-4-staging-check.md`.

- [x] **T1.5 Retention job and "Delete my result"**
  - [x] Daily Cron Trigger at 03:00 UTC (`0 3 * * *`): deletes participants past `delete_after` with all their rows (`deleteExpiredParticipants()` in `app/lib/retention.ts`); logs `retention_run`
  - [x] `DELETE /api/results/:id`: 204 from the browser that created it, 403 `FORBIDDEN` (new S-1 code) from any other, 404 unknown; deletes the result and its attempts, and the participant too when it was their last result; clears a test session pointing at it
  - [x] "Delete my result" on the completion page with a confirmation dialog ("Delete for good" / "Keep it")
  - [x] Tests: Int expired participant removed with all rows, future kept; wrong browser → forbidden and nothing deleted; right browser → rows gone; last result removes the participant; E2E delete from the completion page, 403 from another browser; cron run locally
  - [x] The button on the participant's own portal entry (with T4.2)
  - [x] E2E "result no longer in portal search" (with T4.1)
- [x] **T4.1 Portal lists, search and filters**
  - [x] `/portal` tabs Active, Completed (opens first), Needs review (count badge, oldest first); `GET /api/portal/sessions?status=` (`listPortal()` in `app/lib/portal.ts`)
  - [x] Search by part of a display name or exact code; filters by test and group code; hidden participants never returned; 25 per page with Previous / Next
  - [x] Status labels with text (In progress, Auto, Needs review, Reviewed), plain-language flag reasons, "Demo" tag for seeded participants; loading skeleton, empty states, Refresh
  - [x] Active = not finalized with activity in the last hour (migration `0003_portal_started_at` + down script); best scores so far
  - [x] Tests: Int rows per status, ordering, pagination, hidden, search (code finds exactly one; wildcards literal), filters, 1,000 results under 1.5 s; E2E search by name and code, filter by test, empty and loading states; T1.5 deleted result no longer found
- [x] **T4.2 Result details view**
  - [x] `/portal/results/{id}` and `GET /api/results/:id` (`getResultDetails()` in `app/lib/result-details.ts`): final and AI scores, status, agreement, flags in plain language, both coaches' feedback, words with most trouble
  - [x] Per-part table for Coach DG and Coach AZ side by side (WCPM, accuracy, fluency, completeness; caption and column groups), then each part's text, highlighted / skipped / added words, last transcripts, provider errors shown apart
  - [x] Original text, review history, "What the numbers mean"; "Delete my result" for the participant's own browser
  - [x] 404 for unknown, hidden or unfinished results
  - [x] Tests: Int per-part metrics match stored rows, words, transcripts, provider errors, trouble words, review history, 404 cases; E2E flagged result shows its reasons, reviewed result shows history, unknown id, own entry from the completion page with the delete button
  - [ ] Manual screen-reader pass over the tables (owner, or in T6.2) -- in the launch checklist
- [x] **T4.3 CSV exports**
  - [x] `GET /api/export/attempts.csv` and `/api/export/results.csv` (`app/lib/exports.ts`, `app/lib/csv.ts`): the walkthrough's columns; display names and codes only; hidden participants left out; optional `?test=` and `?group=` like the portal
  - [x] UTF-8 with BOM, CRLF; formula cells (`=`, `+`, `-`, `@`, tab, CR) prefixed with `'`; "Download CSV report" links on the portal follow its filters
  - [x] Tests: Unit escaping (commas, quotes, line breaks, leading `=`); Int headers read from the walkthrough match exactly, no IP column, rows, latest non-reverted reviewer, filters; E2E both downloads from the portal
  - [ ] Open both files in Excel and Google Sheets (owner, manual) -- in the launch checklist
- [x] **T4.4 Seeded demo results**
  - [x] `app/db/seed-demo.ts`: 8 results of fictional participants (codes with 0 or 1, never generated): 2 auto, 4 needs review (one per flag type), reviewed, reviewed with a reverted review; parts, flags and AI scores from the real pass rule and finalize code
  - [x] `npm run db:seed:demo` locally; CI seeds staging and production with `-- --demo`; insert-only, so idempotent and visitor reviews survive; retention skips `seeded = 1`
  - [x] Tests: Int idempotent, expected statuses, each demo's flags, portal tabs tagged Demo, details view, retention exempt, visitor review kept; E2E Completed and Needs review show Demo rows
  - [ ] Look over the demo on staging after the deploy (owner). The Active tab has none: a run is active for one hour only -- in the launch checklist
- [x] **T5.2 Admin authentication**
  - [x] `/admin` login form (works without JavaScript), the signed-in page with Log out; `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session` (`app/lib/admin-auth.ts`)
  - [x] Session: random token, SHA-256 in KV for 12 hours; cookie `admin_session` HttpOnly, SameSite=Strict, Secure on https, host-only; login, failed login and logout audited
  - [x] 5 failed logins per IP in 15 minutes, then 429; one message for a wrong email or password; `UNAUTHORIZED` (401) added to S-1
  - [x] `adminGate()` in the Worker: every `/api/admin/*` route but login needs a session (401); admin requests that change something must be same-origin (403)
  - [x] Tests: Int cookie and KV hash, same 401 for wrong email and password, 400 malformed, 6th failure → 429 (other IPs fine), window and reset, logout, every admin API route in `routes.ts` → 401, cross-origin POST → 403; E2E 401s, cross-origin 403, login, session, logout
  - [ ] Log in on staging with the admin seeded in Sprint 1 (owner) -- in the launch checklist
- [x] **T5.1 Public review submission**
  - [x] `POST /api/results/:id/reviews` (`submitReview()` in `app/lib/reviews.ts`): WCPM 0-300, scores 0-100, note ≤ 500 plain text, name rules (stored as "Maria L."), Turnstile, 20 per IP per day; checks in the order 400 → 404 → 403 → 409 → 429
  - [x] Optimistic concurrency: the review count the form loaded; conditional insert and final-score update in one transaction; 409 `STALE_REVIEW` with the latest state
  - [x] `review_events` row (old and new values, `ip_hash`); final = latest non-reverted review (`resolveFinalScores()`, `recomputeFinalStatement()`); `review_status = reviewed`; trusted names stay trusted
  - [x] Review form on `/portal/results/{id}` pre-filled with the AI scores; history updates after saving; notes rendered as text
  - [x] Content-Security-Policy with a per-request nonce on every page (`app/lib/csp.ts`); Turnstile hook shared (`app/components/use-turnstile.ts`)
  - [x] Tests: Unit resolver (none → AI, latest, reverted → previous), validation, CSP; Int 201 with AI unchanged, 400 fields, 403 captcha, 404, 21st → 429, concurrent → one 201 one 409, stale not counted, trusted, revert fallback; E2E flagged → Completed as Reviewed, HTML note as text with no dialog, field errors, CSP header and hydration
- [x] **T5.3 Admin console**
  - [x] `/admin` console: usage today and this month against the cap, kill switch, latest 50 results (hide, unhide, delete) and reviews (revert, trust, stop trusting); forms work without JavaScript
  - [x] `app/lib/admin.ts`: one dispatcher for the page and `POST /api/admin/actions`; `GET /api/admin/overview`; hide per participant; delete shared with "Delete my result"; revert recomputes final scores and status; trust through a review id; each change audited once
  - [x] Kill switch in `usage_daily` (D1 only); `/start` shows "Demo paused" (or the budget message) in place of the form
  - [x] Tests: Int revert (latest → previous; only review of a flagged result → Needs review; repeat unchanged), trust past and future, hide out of lists, search and details, delete cascade, kill switch and carry-over, usage, one audit entry each; E2E hide/unhide/delete, trust and revert, API actions, kill switch (own project, after the browsers)
  - [ ] Try each action on staging (owner) -- in the launch checklist

### Change: a test is read in 3 parts (2026-11-12, owner) -- done

- [x] `buildSteps()`: 3 parts of about a third each, read once (5 → 2 + 1 + 2, 6 → 2 + 2 + 2, 7 → 2 + 3 + 2); `step_type` `part`; page labels "Part 2 of 3"
- [x] Silent recordings keep counting as one attempt (owner decision)
- [x] Fixtures by sentence count; `/api/debug/score?sentences=N`; tests updated (unit, integration, E2E)
- [x] BRD v1.5, TRD v1.9, task breakdown v1.7, product documentation, walkthrough, DECISIONS, fixtures README; cost estimate about $2 a month
- [ ] Owner: take one test on staging after the deploy to see the 3 parts -- in the launch checklist

### Sprint 3: Scoring pipeline (weeks 5-6) -- done 2026-11-12

Goal: every attempt is scored by Deepgram and Azure, gets Gemini feedback, is saved in D1, and a
finished test shows its result. Ends with a full test on staging with the real scorers
(`STUB_SCORER` off on staging; the stub stays for CI). Gate B follows Sprint 4.
Reuse the T0.5 spike code: `app/lib/deepgram.ts`, `azure.ts`, `azure-chunks.ts`, `align.ts`.

- [x] **T3.8 Audio fixture library** (first: the other tasks test against it)
  - [x] Manifest and loader in `test/fixtures/fixtures.ts`; `test/fixtures.test.ts` checks every file is 16 kHz mono WAV, reference texts match the steps, responses are current
  - [x] 20 synthetic fixtures (`npm run fixtures`, Azure neural voice): all 8 kinds for tests 1 and 4, clean + slow for tests 2 and 3; noise and silence made in code
  - [x] Raw Deepgram response and one raw Azure response per chunk saved per fixture (`test/fixtures/responses/`)
  - [x] Findings in `test/fixtures/README.md`: Azure REST stops at long pauses (check with recorded slow reads in T3.3); Deepgram homophones ("Four centuries")
  - [ ] Recorded fixtures by consenting adults: the 8 for tests 1 and 4, clean + slow for tests 2 and 3 (owner) -- in the launch checklist
- [x] **T3.2 Deepgram client and metrics**
  - [x] `nova-3`, `en-US`, `smart_format`; accuracy, WCPM (confidence ≥ 0.75 per minute of speech), fluency with similarity (`deepgramMetrics()`, `wordSimilarity()`)
  - [x] `provider_error` after one retry; `recordProviderCall()` (`scoreWithDeepgram()`)
  - [x] Deepgram `mip_opt_out=true` (owner decision, 2026-11-08): in `DECISIONS.md`, TRD §6.1 and the privacy notice; fixture responses re-saved
  - [x] Tests: metrics on 6 fixture responses, matching a separate hand calculation; similarity (1, 0.9, 0); timeout then success; two failures
  - [x] Finding: Deepgram hears mispronounced words as the right ones (similarity 1 on `mispronounced`), so highlighting relies on Azure
  - Nightly live call on staging with fixture audio: moved to T3.1, once the attempt endpoint calls Deepgram
- [x] **T3.3 Azure pronunciation client, chunking and metrics**
  - [x] Accuracy, fluency, completeness, prosody; miscues; WCPM from ErrorType None over the spoken span (`azureMetrics()`)
  - [x] Chunk over 25 s at sentence pauses (T0.5), in parallel, weighted average; one chunk failing twice → `provider_error` (`scoreWithAzure()`, `planAzureChunks()`; even timings when Deepgram failed)
  - [x] Tests: header, 90 s chunk plan, weighted average and WCPM on fixtures matching a separate hand calculation; chunk failure; whole vs two chunks within 5 points (`t3-clean`, `t4-clean`, synthetic)
  - [ ] Whole vs chunked, and slow reads, with real learner recordings (owner, needs the T3.8 recorded fixtures) -- in the launch checklist
  - Finding for T3.6: on `noise`, Azure hears 7 words in 1.8 s (WCPM 230), so best-of WCPM can be inflated by a short span; accuracy (34) and `unreliable_input` still stop a pass
- [x] **T3.4 Text alignment and problem-word candidates**
  - [x] Skipped, added and misread words per scorer (`compareDeepgram()`, `compareAzure()` in `app/lib/problem-words.ts`); candidates = Deepgram confidence < 0.75 ∪ Azure mispronunciation/omission or word accuracy < 70, by text position, in text order (`candidateWords()`)
  - [x] Tests: skipped, added, repeated, reordered, homophone; union and order; fixtures (skipped sentence, added words, mispronounced, silence, long reads)
- [x] **T3.5 Gemini feedback via LangSmith**
  - [x] Prompt from Hub (5-minute cache, last copy in KV, bundled prompt last); two Gemini 3.5 Flash-Lite calls in parallel; schema check; fallback to the T3.4 candidates and a generic message (`generateFeedback()`, `getFeedbackPrompt()`)
  - [x] `gemini-2.5-flash-lite` is no longer available to new API users (404); switched to `gemini-3.5-flash-lite`, docs and costs updated
  - [x] LangSmith traces with ids only, never the display name (22 live traces read back from `read-ai-local`)
  - [x] Tests: schema validator; timeout → fallback; invalid output; trace payload has no name; prompt cache (memory, KV, bundled)
  - [x] Live: 22 of 22 fixture samples from Gemini, about 1.2 s per attempt (`npm run feedback:check`, samples in `docs/reviews/T3.5-feedback-samples.md`)
  - [ ] Review the 22 samples for tone (owner). Suggested Hub edits: name a skipped sentence plainly; do not call added words "repeating"; no highlights for silence -- in the launch checklist
  - [ ] Gemini key on the paid tier (owner): the current key hits 429 after about 15 requests a minute, so a busy minute gets fallback feedback -- in the launch checklist
  - Open-model bake-off (DECISIONS.md, 2026-11-02): still bookmarked; `npm run feedback:check` is the harness for it
- [x] **T3.6 Pass rule, step mismatch flags and persistence**
  - [x] Best-of WCPM, accuracy, fluency against the test thresholds; flags `accuracy_gap`, `wcpm_gap`, `verdict_split`, `unreliable_input`; provider error raises none (`decideAttempt()` in `app/lib/pass-rule.ts`)
  - [x] `attempts`, `attempt_step` (one row per sentence, words split by sentence), `attempt_stt` in one D1 batch (`saveAttempt()` in `app/lib/attempt-store.ts`)
  - [x] Tests: pass rule table for all 4 tests; each flag at and over its limit; provider error; fixture table (14 fixtures); forced D1 failure leaves no rows
  - KV session update: done by the existing step engine (`applyAttempt`), wired in T3.1
  - [x] Owner decision (2026-11-09): best-of let a skipped sentence pass, so a step now also needs the text read in full (Azure completeness ≥ 80 or Deepgram similarity ≥ 0.8); both skipped-sentence fixtures fail, nothing else changes. Limits calibrated in T6.7
- [x] **T3.1 Attempt endpoint and orchestration** (replaces the stub in `POST /api/attempts`)
  - [x] Speech minutes into `usage_daily`; Deepgram and Azure in parallel (a step over 25 s waits for Deepgram's timings), then feedback, then T3.6; response with `attemptId`, feedback, metrics, `providerError` (`pipelineScorer()` in `app/lib/score-attempt.ts`)
  - [x] One scorer down: saved with `provider_error`, `scorerUnavailable`; both down: retryable 502, nothing saved, attempt not counted
  - [x] Audio in memory only (test scans D1, KV and logs); live: 2.2 s for an 8 s step, 7.3 s for a 58 s read in 3 chunks (local dev against the real providers)
  - [x] Tests: happy path schema; 400/413 cases (T2.3 tests); no binary in D1, KV or logs; usage minutes; provider failures; Gemini down; long read
  - [x] `STUB_SCORER` off on staging (real scorers from the next deploy); the stub stays for local and CI
  - [x] Nightly live check (from T3.2): `npm run live:check` against `POST /api/debug/score`, `.github/workflows/nightly.yml`
  - [x] `APP_ORIGIN` on the `staging` GitHub environment (owner); live check passed on staging: 2.5 s and 7.0 s
  - [x] P95 under 12 s for a 30 s recording, measured on staging: 9.3 s over 12 attempts; full reads of about 32 s in 8.5-8.8 s (sprint check)
- [x] **T3.7 Idempotent finalize and final mismatch check**
  - [x] `POST /api/results/:id/finalize`: `test_step_result` averages, best-of scores, flags, `agreement_score`, `review_status`; group code from the `group_code` cookie (T1.3) (`finalizeResult()` in `app/lib/finalize.ts`)
  - [x] `test_results` row created at test start with a `session_id` (unique with participant and test); attempts carry it; begin returns `resultId` (migration `0002_test_sessions` + down script)
  - [x] Tests: aggregation (50 and 100 → 75); agreement 100; concurrent finalize → one row; flags → `needs_review`; repeat after the session expired; unfinished test; another participant; a second run of the same test
- [x] **T2.5 Completion page**
  - [x] `/assessment/completed?resultId={id}`: best scores, feedback (both coaches, shown once when the same), "Ana S. · K7Q2", portal link `/portal/results/{id}` (portal in T4.x); the loader calls finalize, so a reload shows the same result; a finished test's `/assessment` page goes there
  - [x] The stub scorer now saves each attempt with fixed scores (150 WCPM, 95, 92), so finalize and this page work in local and CI
  - [x] Tests: E2E through 7 steps, 5 reloads with the same values, portal link target, another participant's result refused; Int: stub attempts finalize to the same result 5 times
  - [x] "Delete my result" button: added with T1.5
- [x] **Sprint check:** full test on staging with the real scorers; costs within the TRD estimate (`docs/reviews/sprint-3-staging-check.md`)
  - [x] Test 2 on 2026-11-12: 12 attempts, 0 errors, 2.7 speech minutes (TRD: about 8), about $0.08 (TRD: about $0.15)
  - [x] Owner decision: a silent recording keeps counting as one try (2026-11-12). Open: highlights only from words that were read (finding 3)

### Sprint 2: Participant flow (weeks 3-4) -- done 2026-11-07

Goal: **Gate A** -- a participant finishes a full test on staging, with the stub scorer.
Build every MVP task domain-ready (`task-breakdown.md` §14.1): no host names, relative URLs, host-only cookies.

- [x] **T1.1 Landing page, layout and demo banner**
  - [x] `/` with "Take a test" and "Open the portal"; header, footer (privacy link) and demo banner on every page, error pages included
  - [x] Design tokens from `HiFi-Design.md` in the Tailwind theme, colours rechecked for WCAG AA contrast (`test/theme.test.ts`)
  - [x] Tests: E2E banner on `/`, `/start`, `/portal`, `/privacy`; works at 1366 × 768 and 1024 × 768; keyboard reachable, skip link
- [x] **T1.3 Start page and session start** (includes Turnstile verification)
  - [x] `/start` form: name, consent, optional group code, Turnstile widget; field errors announced; returning browser greeted
  - [x] `POST /api/session/start`: Turnstile verified server-side (5 s, fail closed), consent required, name rules and blocked words; `guardSessionStart()` last
  - [x] Display name and unique 4-character code; `browser_id` (host-only cookie + local storage, in `app/lib/browser-id.ts`); `consent_at`, `ip_hash`, `delete_after`; `group_code` session cookie for T2.3
  - [x] Tests: display name and code units; 403 `CONSENT_REQUIRED` / `CAPTCHA_FAILED`; same browser keeps its participant; E2E consent link opens `/privacy`; full flow lands on `/tests` (Turnstile test keys)
  - [x] Staging: Turnstile widget hostnames match the `workers.dev` addresses (owner, Cloudflare dashboard)
- [x] **T2.1 Test picker**
  - [x] `/tests`: 4 cards (level, title, sentences, time); without a participant for this browser, redirect to `/start`
  - [x] Estimated time: 45 s per step + 1 min microphone check (6, 7, 7 and 8 minutes; `app/lib/catalog.ts`)
  - [x] Tests: E2E each card opens the right test; direct visit without a session redirects; catalogue unit and D1 tests
  - [x] CI seeds the local database before the E2E run
- [x] **T2.2 Audio capture (WAV) and microphone check**
  - [x] AudioWorklet → 16 kHz mono PCM → WAV; record, stop, play back, re-record; stop at 120 s; level meter with text status
  - [x] Microphone check before the first recording (3 s, 300 ms above -40 dBFS); permission-denied, no-device, busy and unsupported states
  - [x] On `/assessment?testId=`: participant required, unknown test 404 (the steps arrive in T2.3)
  - [x] Tests: WAV header and length; state machine and 120 s stop; downsampling and mic check; E2E fake microphone records 5 s (Chromium, Firefox)
  - [ ] Manual: Chrome, Edge, Firefox, Safari and a Chromebook: permission prompt, denied state, re-record (owner) -- in the launch checklist
- [x] **T2.3 Progressive step engine and session state**
  - [x] n progressive steps + 2 full reads; progress bar ("Step 3 of 7"); retry limit and auto-progress with an encouraging message
  - [x] Session state in KV (`session:{participantId}:{testId}`, 1-hour TTL); reload resumes
  - [x] Stub scorer behind `STUB_SCORER` (always passes; local and staging, never production)
  - [x] `POST /api/assessment/begin` (uses one of the 3 daily tests) and `POST /api/attempts` (WAV checks, then the scorer)
  - [x] Tests: step builder (7 and 9 steps); retry logic; begin and submit against D1/KV; E2E test 1 end to end (Gate A); reload resumes step 3
- [x] **T2.4 Word highlighting and acknowledgment**
  - [x] Highlight words by position (`app/lib/highlight.ts`); each word a toggle button (`aria-pressed`); Record disabled with a written reason until all are reviewed; "3 words to review" announced
  - [x] Scorer may return `highlightedWords`; kept on the KV session for the retry and returned with the attempt
  - [x] Instruction audio `public/audio/word-review-instruction.mp3` (Azure neural voice, `npm run audio:instructions`) plays once, with replay
  - [x] Tests: word matching (repeats, capitals, punctuation, "farmers'"); D1/KV keeps and clears the words; E2E Record disabled until 3 words clicked (mouse and keyboard)
  - [ ] Manual: keyboard-only and screen-reader pass (NVDA or VoiceOver) (owner) -- in the launch checklist
- [x] **T2.6 Participant error, empty and edge states**
  - [x] Microphone denied, upload failed ("Connection lost", recording kept, "Send again"), provider error (kept and resendable; "One scorer is unavailable; your attempt was saved"), demo paused, rate limited, bad `testId` (404 with "Choose a test"), expired session ("Restart the test"), unsupported browser (shown up front)
  - [x] `app/lib/api-client.ts`: every failure becomes a plain message and a retryable flag; no raw browser error text
  - [x] Tests: E2E each state through mocked 403, 429, 503, 502, network abort and 404; Send again succeeds without re-recording
  - [ ] Manual: disconnect the network during an upload; Send again succeeds (owner) -- in the launch checklist
- [x] **Gate A:** full test on staging with the stub scorer (owner, 2026-11-07)

### Sprint 1: Setup and data model (weeks 1-2) -- done 2026-11-04

- [x] **T0.1 Repository, tooling and CI/CD**
  - [x] React Router + Tailwind CSS 4 app on Cloudflare Workers, TypeScript strict
  - [x] ESLint, Prettier, Vitest, Playwright, Drizzle Kit
  - [x] GitHub Actions: lint → tests → staging on `main` → production after approval
  - [x] Rollback and forward-only migration policy documented (`docs/DEPLOYMENT.md`)
  - [x] Push to GitHub, add Cloudflare secrets and environments; "hello" page deploys to staging from CI
  - [x] Push a deliberately failing test and confirm CI blocks the deploy
  - [x] Deploy twice, then `wrangler rollback --env staging` once
- [x] **T0.2 Cloudflare environments and secrets** (Azure keys follow in T0.5)
  - [x] D1 `read-ai-staging-db` / `read-ai-production-db` and KV namespaces created, bound as `DB` and `KV`
  - [x] Vars `DAILY_STT_MINUTES_CAP`, `RETENTION_DAYS`, `PRIVACY_CONTACT_EMAIL` in each environment
  - [x] Config loader with a clear error for missing settings (unit-tested); `GET /api/health`
  - [x] Secrets list, owners and rotation notes (`docs/SECRETS.md`); Gitleaks in CI
  - [x] Set `PRIVACY_CONTACT_EMAIL` in `wrangler.jsonc`
  - [x] Staging and production deploy; `/api/health` shows database and storage "ok" in both
  - [x] Secret scan passes in CI
  - [x] Secrets set with separate staging and production keys (Azure key and region still to add, T0.5)
- [x] **T0.3 Database schema, migrations and seed**
  - [x] Drizzle schema for all 11 tables, required indexes, cascades from `participants`
  - [x] Migration `0000_init` with its down script; `db:migrate:*` and `db:seed:*` scripts
  - [x] Idempotent seed: 4 tests, 24 sentences; admin via `-- --admin` (PBKDF2 hash)
  - [x] Tests: seed values match the TRD; migrate + seed twice; cascade delete leaves no orphans
  - [x] CI migrates and seeds before each deploy
  - [x] Migrations and seed applied to staging and production by CI
  - [x] Admin account seeded in staging and production
- [x] **T0.4 Logging, monitoring and alerts**
  - [x] JSON logger with redaction; request id, route, status and latency on every request; `x-request-id` header
  - [x] Unhandled errors logged with the request id (`handleError`); S-1 `INTERNAL` JSON for API 500s
  - [x] `metrics_hourly` counters; hourly cron with speech-budget, provider-error and 5xx alerts; KV dedupe
  - [x] Alert email through Resend (`RESEND_API_KEY`, `ALERT_EMAIL`)
  - [x] `admin_audit` table and `recordAdminAction()` (used from T5.1)
  - [x] Tests: redaction, alert rules, email retry, request finalising, D1 counters and audit, E2E forced error
  - [x] `RESEND_API_KEY` set in staging and production; `RESEND_API_KEY=` added to `.dev.vars.example`
  - [x] Forced error found in staging logs by request id; test alert reaches the owner's inbox
- [x] **T0.5 Azure long-audio technical spike** (`docs/spikes/T0.5-azure-long-audio.md`)
  - [x] REST limit confirmed from a Worker: over 30 s returns 200 but scores only the start; client now refuses it
  - [x] Sentence-boundary chunking with Deepgram timings; 97 s read scored in 7.0 s on staging (target 15 s)
  - [x] Whole vs chunked on short reads: every score within 5 points (two chunks)
  - [x] WebSocket continuous mode works from Workers but takes about 20 s for 100 s; rejected
  - [x] Latency for 20, 33, 69 and 97 s reads; cost about $0.026 per audio minute
  - [x] Decision recorded in TRD §6.2, BRD R8, product docs and T3.3
- [x] **T0.6 LangSmith project and first prompt** (open-model bake-off moved to T3.5)
  - [x] Feedback prompt in `app/lib/prompts.ts`: tone rules, mustache variables, output schema (`StructuredPrompt`)
  - [x] Prompt Hub client (`pullPrompt`), mustache renderer, `LANGSMITH_PROJECT` and `LANGSMITH_FEEDBACK_PROMPT_ID` per environment
  - [x] `npm run prompt:push` (projects, prompt, `staging`/`production` tags); `GET /api/debug/prompt`
  - [x] Tests: render fills every placeholder; manifest round-trip; pull with a stubbed Hub (live test when a key is set)
  - [x] Prompt pushed (commit `7dc45541`, tagged `staging` and `production`); projects created; keys replaced in all 3 environments
  - [x] `/api/debug/prompt` on staging pulls `read-ai-feedback:staging` in 253 ms, every placeholder filled
  - [x] Sample call in the Playground returns valid JSON (Gemini 2.5 Flash Lite)
- [x] **T1.2 Privacy notice and LGPD basics**
  - [x] `/privacy`: controller, contact email and retention from settings (`loadPrivacyConfig`), data stored, purposes and legal basis, third parties, no audio, deletion, rights, age
  - [x] Footer link on every page (minimal footer; full layout shell in T1.1)
  - [x] Tests: E2E footer link and notice content; unit `loadPrivacyConfig`
  - [x] Content checked against BRD §7 privacy rows
  - [x] Consent-box link test moved to T1.3 (the consent box does not exist yet)
- [x] **T1.4 Rate limits, budget guard and kill-switch check** (captcha verification is part of T1.3)
  - [x] `app/lib/limits.ts`: KV counters (3 tests, 20 reviews per IP per UTC day), `guardSessionStart`, `guardReviewSave`
  - [x] Speech budget and kill switch from D1 `usage_daily`; the switch carries over midnight; running attempts never refused
  - [x] `app/lib/ip.ts`: client IP and salted SHA-256 hash
  - [x] `API_RATE_LIMITER` binding: 60 requests a minute per IP on `/api/*` (instead of a WAF rule)
  - [x] Tests: counters and UTC reset; 4th start 429; budget 503 while an attempt finishes; kill switch within one request
