# Decision log

> One entry per significant technical choice. Helps Claude (and teammates) understand _why_.
> Product and scope decisions are logged in the BRD (`Product materials/business-requirements.md` §12).

## 2026-10-21: React Router 8 instead of 7

- **Context:** The TRD names React Router 7. By October 2026, React Router 8.4 is the current major, and it is what Cloudflare's scaffolder generates.
- **Decision:** Build on React Router 8 in framework mode with server-side rendering.
- **Alternatives:** Pinning React Router 7 would start a new project one major version behind.
- **Consequences:** The architecture in the TRD is unchanged. When the TRD's stack table is next revised, update it to version 8.

## 2026-10-21: Standalone repository

- **Context:** The product documents live in the `past-products` portfolio repo. GitHub Actions only runs workflows from a repo's root.
- **Decision:** This folder is its own git repository, with CI in its own `.github/workflows`.
- **Alternatives:** A subfolder of `past-products`, with a path-filtered workflow at its root.
- **Consequences:** `past-products` must ignore this folder, or reference it as a submodule, so that it does not commit the nested repo by accident.

## 2026-10-21: Python starter template replaced

- **Context:** A generic Python/FastAPI starter template (Ollama, Chroma) had been copied into the folder.
- **Decision:** Remove the Python code and keep the workflow parts: the `/plan`, `/next`, `/review` and `/fix-tests` commands, the subagents, `docs/` and the format hook. Adapt them to npm, Vitest, ESLint and Prettier.
- **Consequences:** `global/CLAUDE.md` holds personal preferences from the template and is left as is.

## 2026-11-18: Load test split between local and staging (T6.5)

- **Context:** T6.5 asks for a k6 run on staging with mocked providers. Staging scores with the real providers, a real Turnstile captcha guards every start, and each IP may start 3 tests a day. 20 simulated participants from one machine cannot start there, and would spend speech minutes if they could.
- **Decision:** `load/read-ai.js` has two scenarios. **viewers** (100 portal visitors, read-only) runs on staging, through Cloudflare. **participants** (20 people taking test 1) runs against the local preview build, which has the stub scorer (providers mocked) and Turnstile's test keys; each simulated test gets its own client IP header, as in the E2E tests. The script refuses the participants scenario against any other host.
- **Consequences:** The attempt figure measures our Worker, D1 and KV path on one laptop (one workerd process, a SQLite file), a harder setting than the edge, without provider time. Provider latency is covered by the live check (T3.1: a 30-second read scores in under 12 s). Loading staging attempts would need a test-only bypass of the captcha and IP cap, which is not worth the risk.

## 2026-11-18: "One" taken out of test 4 (T6.1)

- **Context:** the T6.1 content check found the number word "one" in test 4, sentence 5 ("sacrificing accuracy in one dimension"). TRD §4.6 bans number words because Deepgram's smart formatting may write a digit, and the word would then count as misread. The synthetic recording happened to come back as "one".
- **Decision (owner):** "a single dimension". Same meaning; the story has 115 words.
- **Consequences:** the `t4-long` fixture was made again. At its old speed (-10%) it read at 120 WCPM, exactly test 4's threshold, so one scorer passed it; it now reads at -14% (Deepgram 114, Azure 113 WCPM), clearly under, like before. The tests with its exact scores were updated. The seed updates the sentence on every deploy; its id (405) is unchanged.

## 2026-11-16: Admin console (T5.3)

- **Context:** T5.3 asks for hide, delete, revert, trust, usage and a kill switch "in `usage_daily` and KV", each audited. The schema has `hidden` on participants, not results; the TRD names two separate admin endpoints.
- **Decisions:**
  - **One dispatcher** (`runAdminCommand()`) behind the page's forms and `POST /api/admin/actions`, instead of an endpoint per action. The forms work without JavaScript; the Worker gate covers the API, and the page action checks the session itself.
  - **Hide per participant**: hiding an offensive name has to hide it everywhere, so no schema change.
  - **Trust through a review id**, so the audit log never holds a reviewer name (names are redacted from audit details).
  - **Kill switch in D1 only**: it is read fresh on every start already; a KV copy could only disagree. The start page now shows "Demo paused" before the form, also when the speech budget is used up.
  - **Delete shares "Delete my result"'s code** (`deleteAnyResult()` in `retention.ts`).
  - **E2E**: the kill-switch test is its own Playwright project that depends on the browser projects, because pausing affects every test on the shared preview server.

## 2026-11-16: Reviews and the Content-Security-Policy (T5.1)

- **Context:** T5.1 adds the first public form whose text other visitors see (review notes), and asks for a CSP that blocks inline scripts. React Router puts its hydration data in inline scripts.
- **Decisions:**
  - **Nonce-based CSP** on every page, set in `entry.server.tsx`: a fresh nonce per request goes to `<ServerRouter>`, `<Scripts>`, `<ScrollRestoration>` and React's stream. `script-src` also allows Turnstile and `blob:` (the recorder's AudioWorklet is a blob URL). Styles keep `'unsafe-inline'` for `style` attributes (the level bar); scripts never do. Not set in `npm run dev`, where Vite injects its own scripts; `vite preview` and the E2E tests run with it.
  - **Reviewer names** follow the participant name rules and are stored in the public short form ("Maria L."), so a review never publishes a full name.
  - **Concurrency** in SQL: the insert has a `WHERE` on the review count the form loaded, and runs in one batch with the final-score update (`recomputeFinalStatement()`, reused by revert in T5.3). A cheaper pre-check returns 409 before the daily limit is counted.
  - **Trusted** is copied from earlier reviews with the same name; T5.3 sets it.
- **Alternatives:** Hashes of each inline script (they change with every page's data); a CSP only on the result pages (the XSS risk is site-wide once any user text is shown).

## 2026-11-16: Admin sessions, login throttle and CSRF (T5.2)

- **Context:** T5.2 asks for a 12-hour HTTP-only cookie, 5 failed logins per IP per 15 minutes, and CSRF protection on admin POSTs. The TRD says bcrypt or scrypt.
- **Decisions:**
  - The password hash stays PBKDF2-SHA256 (T0.3 decision): Web Crypto has it in the Worker and in Node, bcrypt and scrypt need a library and more CPU than a Worker request gets.
  - Sessions live in KV under the SHA-256 of a random 256-bit token, with a 12-hour expiry. Someone who can read KV cannot rebuild a cookie. Logout deletes the key; KV can take up to a minute to agree everywhere, which is acceptable for one admin.
  - The failed-login count is a KV value per hashed IP with a fixed 15-minute window. KV is not atomic, so a burst of parallel guesses can pass a few more than 5. That is fine with a 12+ character password and PBKDF2.
  - One gate in the Worker (`adminGate()`) runs before routing for `/admin` and `/api/admin/*`: no session → 401 on the API, and anything but GET/HEAD/OPTIONS must carry this origin (`Origin`, or `Sec-Fetch-Site: same-origin`) → otherwise 403. A route added in T5.3 is protected without doing anything; the routes still read the session to know who acts.
  - The cookie keeps the plain name `admin_session` until the own domain (MVP2), because the `__Host-` prefix needs https and local development is plain http.
  - When the gate or the rate limiter refuses a request, the Worker reads and drops a small body (up to 64 KB). The local preview proxy otherwise broke the connection for the next request; large bodies are cancelled instead.
- **Alternatives:** A session table in D1 (one more write per request, no expiry by itself); a CSRF token in each form (the strict cookie and origin check already cover a same-site-only admin).

## 2026-11-12: Result details: transcripts, part text and "tooltips" (T4.2)

- **Context:** TR-08 asks for transcripts aligned to the reference and tooltips for each metric. Azure's transcript was never stored as text, and results saved under the old 8-step layout have different parts.
- **Decisions:**
  - Each part shows its text with what each coach heard on the part's **last** attempt. Azure's comes from the saved responses in `attempt_stt` (`DisplayText`, or the recognised words without omissions). Word-level marks are the highlighted, skipped and added lists, not an inline diff.
  - A part's text comes from the sentences its attempts read (`attempt_step`), so old results display correctly; without word rows (the stub scorer) it falls back to the 3-part split.
  - The "tooltips" are a visible "What the numbers mean" section, plus `title` on the table headers: a hover-only tooltip cannot be reached by keyboard or touch.
  - "Words with most trouble" are the 3 words highlighted most often across all attempts.
  - `GET /api/results/:id` returns the same data without the browser id; the page shows "Delete my result" only when the request's `browser_id` matches.
- **Consequences:** The details page reads `attempt_stt`, so deleting raw responses later would remove Azure's transcript. The E2E tests write flagged and reviewed results straight into local D1 (`wrangler d1 execute --local`), since the stub never flags.

## 2026-11-12: Portal lists: what "Active" means (T4.1)

- **Context:** TR-08's Active tab shows tests in progress. A `test_results` row stays unfinalized forever when a participant abandons a test, and it had no start time, so a test just begun (no attempts yet) could not be dated.
- **Decision:** Migration 0003 adds `test_results.started_at`, set by `beginTest`. A run is Active while it is not finalized and its last activity (start or latest attempt) is within the last hour, the KV session's lifetime. Its scores are the best of the run's attempts so far (the higher scorer per attempt, then the best attempt). Completed shows the final scores (the AI's, or the latest review), newest first; Needs review oldest first. The portal opens on Completed.
- **Alternatives:** Reading Active from KV sessions: KV cannot be listed or searched efficiently, and cannot be joined with D1.
- **Consequences:** Abandoned runs disappear from Active after an hour and never appear under Completed. Rows from before 0003 have no `started_at`; they only count as active through their attempts. Search is `LIKE` on the display name or an exact code; 1,000 results answer in well under 1.5 s locally.

## 2026-11-12: A test is read in 3 parts (BR-02 change)

- **Context:** After the sprint 3 run on staging, the owner found 8 steps for a 6-sentence story too long. Progressive reading plus two full-story reads has each participant read the story about 5.5 times.
- **Decision:** `buildSteps()` splits the story into 3 parts of about a third each (part k ends at sentence round(k × n / 3)); the parts are read one after the other, each once. Thresholds, the read-in-full check, retry limits and word review apply to each part unchanged. A silent recording still counts as one attempt (owner decision).
- **Alternatives:** Growing thirds (1-2, 1-4, 1-6), a half then two full reads, or the whole story 3 times. All kept a full-story read but are 2-3 times as long.
- **Consequences:**
  - No step reads the whole story, so the result has no whole-text WCPM; the test-level scores are the means of the 3 parts. Reading time drops from about 5 minutes to about 1 minute at pass pace, and the cost estimate from about $15 to about $2 a month (TRD §11).
  - `step_type` gains `part`; `progressive` and `full_story` stay valid for rows saved before. `paragraph_read_number` is null for new rows. No migration: SQLite does not enforce the enum.
  - Fixtures are tied to the test's first N sentences (`sentenceCount`), not a step number. Only the 2-sentence fixtures are a step (part 1); the long whole-story fixture is still used for Azure chunking, which a slow read of one part can still need. `/api/debug/score` takes `sentences=N` instead of `step=N`, so the nightly check does not depend on the step layout.
  - Attempts and results saved before keep their old step numbers.

## 2026-11-09: Attempt pipeline and nightly live check (T3.1)

- **Context:** T3.1 joins T3.2-T3.6 behind `POST /api/attempts` and takes over the nightly live call from T3.2.
- **Decision:** The real scorer replaces the stub wherever `STUB_SCORER` is not `"true"` (now staging and production; local and CI keep the stub). Speech minutes are counted before the calls. A step of 25 seconds or less goes to Deepgram and Azure at once; a longer one waits for Deepgram's timings (under a second) to cut Azure's chunks. If both scorers fail, nothing is saved and the attempt is not counted: the participant gets the retryable 502 the page already handles and sends the kept recording again. If one fails, the attempt is saved with `provider_error` and the page says so. The page's highlighted words are both feedback lists merged by text position, at most 8; the per-sentence skipped and added words come from Deepgram when it answered. The nightly check posts fixtures to a staging-only `POST /api/debug/score` instead of calling the providers from GitHub, so no provider key is stored in GitHub.
- **Alternatives:** Nightly calls from GitHub with provider keys as GitHub secrets (more copies of each key); counting a both-failed attempt (it would use up a retry for a provider outage).
- **Consequences:** Staging spends real provider minutes from the next deploy, within the 80-minute daily cap. The nightly job needs `APP_ORIGIN` on the GitHub `staging` environment.

## 2026-11-09: Pass rule needs the text read in full (T3.6)

- **Context:** The pass rule takes the best of each metric separately. Deepgram's accuracy ignores skipped words and Azure's fluency judges only what was read, so on both skipped-sentence fixtures the best-of scores cleared every threshold. On test 4 neither scorer passed on its own.
- **Decision (owner):** A step also needs evidence that the whole text was read: Azure completeness at least 80, or Deepgram similarity to the text at least 0.8. Either scorer's evidence counts.
- **Alternatives:** Keep best-of and rely on the review flags (wrong scores until someone reviews them); one scorer must pass on its own (still passes the test 1 skip, where Deepgram alone passes); both scorers must pass (any one scorer's weakness, such as Azure stopping at long pauses, fails the reader).
- **Consequences:** Both skipped-sentence fixtures fail; every other fixture decides as before. The slow test 1 read counts as complete through Deepgram (similarity 1.0) though Azure's completeness is 62. The limits are starting values, calibrated with recorded fixtures in T6.7. BRD (v1.4), TRD (v1.8), task breakdown (v1.6) and product documentation updated.

## 2026-11-08: Test runs and idempotent finalize (T3.7)

- **Context:** T3.7 asks for a unique key on participant + test + session, so a repeated finalize never duplicates. The schema had no session column, and the same participant may take a test again.
- **Decision:** `beginTest` creates the `test_results` row (review status null) with a new `session_id`, unique with participant and test, and keeps its id in the KV session; `POST /api/results/:id/finalize` takes that id. Attempts store the `session_id`, so finalize reads exactly that run. Finalize writes in one batch whose statements apply only while `finalized_at` is null: a second or concurrent call changes nothing and returns the stored row, even after the KV session has expired. Step rows keep the step's last sentence as `sentence_id`; the full reads keep their read number. AI scores are the best-of the per-scorer means of the step averages; the final check runs the step rules on those means.
- **Alternatives:** Creating the row at finalize with `INSERT OR IGNORE` (needs the session id anyway, and the completion page would have no id until then); matching attempts by time window (fragile across retakes).
- **Consequences:** Migration `0002_test_sessions`. A test started but never finished leaves a row with a null review status; the portal lists only finalized rows, and the 90-day retention removes it. A KV session from before this change is read as missing, so a test in progress during the deploy starts over.

## 2026-11-08: Gemini 3.5 Flash-Lite; deterministic word lists (T3.5)

- **Context:** The BRD and TRD name `gemini-2.5-flash-lite`. On 2026-11-08 the API answered 404: "no longer available to new users", recommending `gemini-3.5-flash-lite`. Google's deprecations page lists no shutdown date for 2.5, but new projects cannot use it, and from 1 December 2026 its requests are routed to 3.5 and billed at 3.5 rates.
- **Decision:** Use `gemini-3.5-flash-lite` through `generateContent`, with `responseMimeType: application/json` and the prompt's schema as `responseJsonSchema`. Measured: about 420 input and 100 output tokens and about 1 second per call; 22 of 22 fixture samples valid. The skipped and added words shown come from the T3.4 alignment, not from the model: two runs on the same input gave different `wordsSkipped`. If every prompt source fails, the prompt bundled in the code is used.
- **Alternatives:** `gemini-3.1-flash-lite` (shutdown 7 May 2027); the Interactions API, which Google now recommends for new work (generateContent still works and needs no extra header).
- **Consequences:** Price per call rises ($0.30 / $2.50 per million tokens, against $0.10 / $0.40), about $0.50 a month at the expected traffic. BRD (v1.3), TRD (v1.6), product documentation and CLAUDE.md updated. The key must be on the paid tier: the free tier's 15 requests a minute gave 429s during the check.

## 2026-11-08: Deepgram model-improvement opt-out (T3.2)

- **Context:** By default Deepgram may keep parts of the audio it receives to train its models (Model Improvement Program). Read AI promises that recordings are never kept, and LGPD asks for data minimisation.
- **Decision:** Every Deepgram call sends `mip_opt_out=true`. Deepgram then keeps the audio only while it processes the request. Decided by the owner.
- **Alternatives:** Staying in the program (the listed prices assume it); opting out reportedly costs more, but no rate is published.
- **Consequences:** With the 80-minute daily cap the extra cost is at most a few cents a day; check it on the first Deepgram invoice. The privacy notice says so (updated 8 November 2026). The fixture responses were re-saved with the new URL.

## 2026-11-07: Audio fixtures: synthetic first, raw responses saved (T3.8)

- **Context:** Every scoring task (T3.2-T3.7) needs audio with known problems, and tests must not call paid services. T3.8 asks for recordings by consenting adults, which take the owner's time.
- **Decision:** 20 synthetic fixtures now, made by `npm run fixtures` with an Azure neural voice; most read step 2 (about 8 s) to keep the repository small (11 MB). Each has the raw Deepgram response and one raw Azure response per chunk, so tests exercise the real parsing. The Deepgram call now uses the T3.2 parameters (`nova-3`, `en-US`, `smart_format=true`; `mip_opt_out=true` since T3.2), and the clients expose `fetchTranscription` and `fetchAssessment` for the raw bodies. Recorded fixtures replace synthetic ones one by one (`source: "recorded"`, never overwritten).
- **Alternatives:** Mocked provider JSON written by hand (does not catch real response shapes); Git LFS for the audio (more setup than 11 MB justifies).
- **Consequences:** Changing a provider call means re-saving with `--responses`; the fixture test fails if the Deepgram URL changed. Synthetic voices are too clean for calibration, so Sprint 5 needs the recorded set.

## 2026-11-06: Participant error states (T2.6)

- **Context:** A failed send threw the recording away, and a network failure showed the browser's own text ("Failed to fetch"). An expired session gave a bare error.
- **Decision:** `postJson` (`app/lib/api-client.ts`) turns every failure into a RequestError with the S-1 message, code and retryable flag; a network failure is "Connection lost". When a send is retryable (network, 5xx, `PROVIDER_ERROR`, the API rate limit), the recorder goes back to ready with the same recording and the button becomes "Send again". A 404 from `/api/attempts` means the KV session is gone, so the page offers "Restart the test". `AttemptResponse.scorerUnavailable` (set from Epic E3) adds "One scorer is unavailable; your attempt was saved."
- **Alternatives:** Keep the recording in IndexedDB so it survives a reload (rejected: TR-01 keeps audio in memory only).
- **Consequences:** Restarting an expired test uses one of the IP's 3 daily tests, like any new start. A reload during a failed send loses the recording.

## 2026-11-06: Word review: matching by position, instruction audio as a static file (T2.4)

- **Context:** The scorer (Gemini, T3.5) returns the words to practise as a deduplicated list in text order. The same word can appear more than once in a story, and the scorer may drop or keep punctuation. TR-07 asks for a spoken instruction in an adult tone.
- **Decision:** `matchHighlights` walks the text in order: each scorer word marks the next unused matching word after the previous one, ignoring capitals and anything that is not a letter or digit, so "farmers'" matches "farmers". Unknown words are ignored. The words are kept on the KV session for the retry, so a reload shows them again; the review itself (which words were clicked) is not kept. The instruction is an MP3 made once with an Azure neural voice (`npm run audio:instructions`, key read from `.dev.vars`) and served from `public/audio/` by relative URL. Autoplay may be blocked by the browser, so a replay button is always shown.
- **Alternatives:** Browser speech synthesis (voice and tone differ per device). Generating the audio per request (cost and latency for the same sentence every time).
- **Consequences:** Changing the instruction text means running the script again and committing the new file. The E2E test mocks the failed attempt, because the Gate A stub scorer always passes.

## 2026-11-05: Audio tests in CI: virtual speaker, one worker, voice-like fake microphone

- **Context:** CI failed on T2.2 twice (the test and its retry): the GitHub runner has no audio device, so Firefox never starts Web Audio, `resume()` never settles, and the recorder waited forever at "Allow the microphone". Reproduced in the Playwright Linux image (`mcr.microsoft.com/playwright:v1.64.1-noble`). Chromium was fine: it falls back to a fake output.
- **Decision:** The capture code allows the audio engine 3 seconds to start, then shows "Your browser could not start audio" (state `no-audio`) instead of hanging. The CI E2E job starts PulseAudio with a null sink, so Firefox has a silent output. CI runs one test at a time. Chromium's fake microphone plays a generated voice-like file instead of its short beep, which sat right at the microphone check's threshold. Buttons that need JavaScript stay disabled until the page has hydrated, so an early click is not lost.
- **Alternatives:** Skip the Firefox audio tests in CI (rejected: Firefox is a supported browser). Lower the check threshold to suit the beep (rejected: tunes the product to a test device).
- **Consequences:** CI E2E takes about 5 minutes. A full run of the suite twice in the Linux image (2 CPUs) passed 168 of 168 with no flakes.

## 2026-11-05: Daily tests count test starts; Gate A stub scorer (T2.3)

- **Context:** T1.3 counted each session start towards the IP's 3 daily tests, so one start could run all four tests. TR-15 and the walkthrough say "3 tests per day". Gate A needs a full test before the scorers exist (Epic E3).
- **Decision:** `guardTestStart` uses up a test when a test begins (`POST /api/assessment/begin`); resuming a test in progress does not. `guardSessionStart` now only checks the kill switch, the budget and that a test is left. Progress is `session:{participantId}:{testId}` in KV (1 hour, refreshed on each attempt). `POST /api/attempts` checks the WAV (16 kHz mono, 0.5 s to 2 min, 10 MB) and scores it with a `StepScorer`; until E3 that is the stub, which always passes and is on only where `STUB_SCORER` is `"true"` (local, staging; never production). Without a scorer the endpoint answers 502 `PROVIDER_ERROR`.
- **Alternatives:** Keep counting session starts (rejected: does not limit tests). Store attempts in D1 now (left to T3.1, with the real scores).
- **Consequences:** Supersedes the T1.3 note that a session start counts. The group code cookie is still unused until the result row is created (T3.7). E2E sends a per-test client IP on every own API request.

## 2026-11-05: Recorder: worklet plus page-side downsampling (T2.2)

- **Context:** The TRD asks for 16 kHz mono WAV. Firefox cannot connect a microphone to an `AudioContext` running at a different rate from the device, so `new AudioContext({ sampleRate: 16000 })` is not portable.
- **Decision:** The context runs at the browser's rate; an AudioWorklet (loaded from a Blob, so no extra file or host name) passes the samples to the page, which averages them down to 16 kHz and encodes WAV. (T6.3: a context below 16 kHz is interpolated up; before, an 8 kHz context gave a WAV half as long as the recording.) The microphone check passes on 300 ms above -40 dBFS within 3 seconds.
- **Alternatives:** MediaRecorder (gives WebM or MP4, which Azure REST does not accept); resampling on the server (more Worker CPU, and the 10 MB limit would cover less audio).
- **Consequences:** The browser tests use fake microphones in Chromium and Firefox. Playwright's WebKit cannot capture audio, so Safari is part of the manual browser check. The check thresholds may need tuning in Sprint 5 with real microphones.

## 2026-11-05: Session start: resume by browser, group code cookie (T1.3)

- **Context:** TR-04 says a returning browser is the same participant, and the group code is stored on each result (`test_results.group_code`), which T2.3 creates later.
- **Decision:** `POST /api/session/start` looks up the browser id (cookie first, then the localStorage copy sent in the body). A live participant is resumed: no name needed, but consent and the captcha are still checked, and the start still counts towards the IP's 3 daily tests. The group code goes into a host-only session cookie, `group_code`, for T2.3 to copy onto the result. Order of checks: consent, fields, captcha, then limits, so a rejected form never uses up a test.
- **Alternatives:** Keep the group code in KV per participant. Rejected: it belongs to the visit, not to the person, and a cookie needs no cleanup.
- **Consequences:** The daily test limit counts session starts. T2.3 must decide whether starting a second test from `/tests` counts too (TR-15 says 3 tests per IP per day). E2E sends its own `cf-connecting-ip` per test so local KV counters never block a rerun; Cloudflare overwrites the header in staging and production.

## 2026-11-05: Design tokens rechecked for contrast (T1.1)

- **Context:** `HiFi-Design.md` (ReadAssist) is reused for Read AI once its colours pass WCAG 2.1 AA. Several do not: success `#059669` (3.8:1) and warning `#D97706` (3.2:1) as text on white, danger `#DC2626` on its light background (4.0:1), the focus ring `#93C5FD` (1.8:1) and input borders `#E5E7EB` (1.2:1, below the 3:1 for UI parts).
- **Decision:** Use the spec's darker shades for success, warning and danger text, primary blue for the focus ring and gray-500 for input borders. The tokens live in the `@theme` block of `app/app.css`, and `test/theme.test.ts` checks every text and UI pair the app uses, so the manual contrast check is now automated. Light theme only.
- **Alternatives:** Keep the spec colours for large text only. Rejected: the same tokens are used for body text and badges.
- **Consequences:** New colour pairs must be added to `test/theme.test.ts`. The E2E keyboard tests skip WebKit, which (like Safari) does not tab to links by default; Chromium and Firefox cover keyboard access.

## 2026-11-05: MVP on workers.dev, own domain in MVP2 (BR-19)

- **Context:** The owner plans to move Read AI to its own domain, but not as part of the MVP. T6.8 had listed "Domain and DNS" as a launch step.
- **Decision:** The MVP launches on `workers.dev`. The move is BR-19 / TR-18, Epic E7 (T7.1-T7.5, about 4 days) in `task-breakdown.md` §14. MVP tasks stay domain-ready (§14.1).
- **Alternatives:** Buy the domain now and launch on it. This avoids the browser-id hand-over in T7.2, and is still possible: E7 only depends on T0.2.
- **Consequences:** Until the move, the Workers rate limiter is the only per-minute limit (no WAF), staging is public, and alerts come from `onboarding@resend.dev`. Moving after launch needs redirects for at least 90 days, plus the browser-id hand-over.

## 2026-11-04: Limits: kill switch in D1, Workers rate limiter (T1.4)

- **Context:** The TRD mirrors the kill switch in KV and asks for a WAF rule on `/api/*`. KV reads can be up to 60 seconds stale in other locations, so a KV switch would not refuse "within one request". WAF rules need a zone (custom domain), and the app runs on `workers.dev`.
- **Decision:** The kill switch and the speech budget are read from D1 `usage_daily` on every session start; the switch is the `paused` flag of the latest row, copied into each new day's row, so it stays on until turned off. The `/api/*` limit uses the Workers rate-limiting binding (60 a minute per IP). Per-IP daily counters stay in KV, as in the TRD; an unreadable counter counts as used up.
- **Alternatives:** A KV mirror for faster reads (stale); a WAF rule once a custom domain exists (can be added on top later).
- **Consequences:** One extra D1 read per session start. The Workers limiter counts per Cloudflare location and syncs its counts with a delay, so the limit is loose: on staging, about 275 requests passed within a minute before the first 429 (2026-11-04). It stops floods, not a careful script; the per-IP daily counters and the speech budget are what cap spend.

## 2026-11-03: Feedback prompt versioned by Prompt Hub tags (T0.6)

- **Context:** BR-RULE-14 says prompts change without a deploy, but a bad edit must not reach production at once.
- **Decision:** One private prompt, `read-ai-feedback`, as a LangChain `StructuredPrompt` with mustache templates and the output JSON schema, so the Playground returns schema-shaped JSON. Local pulls the latest commit, staging and production pull the `staging` and `production` tags. The first version lives in `app/lib/prompts.ts` and is pushed with `npm run prompt:push`. The Worker calls the REST API directly with a small mustache renderer, not the LangChain SDK, to keep the bundle small.
- **Alternatives:** One prompt per environment (edits copied by hand); pulling `latest` everywhere (no review step before production).
- **Consequences:** Promoting a prompt means moving a tag. The renderer supports variables only, so a Hub edit that adds a mustache section fails the pull instead of rendering wrongly. The open-model bake-off below moves to T3.5, where the Gemini client and output validator exist to compare against.

## 2026-11-02: Open model instead of Gemini (to revisit in T3.5)

- **Status:** Bookmarked, not decided. The project stays on Gemini (3.5 Flash-Lite since T3.5) for now.
- **Context:** Gemini writes the feedback and picks the words to highlight (BR-14; two calls per attempt). It does not decide pass or fail, and a fallback covers outages. The question was whether an open model, such as Nous Research's Hermes, could replace it.
- **Options:**
  - **A. Open model on Cloudflare Workers AI.** An `AI` binding instead of an API key, with no extra vendor. The catalog has about 40 open models (Llama 3.3 70B, Gemma 4 26B, Qwen3 30B, gpt-oss and more) but **no Hermes** (checked 2026-11-02). This is the best fit.
  - **B. Hermes through a hosted provider** (OpenRouter, Nous API). Still an outside vendor with a key; little gain over Gemini.
  - **C. Hermes on a personal computer** behind a Cloudflare Tunnel. Not viable for a public site: it needs the machine online 24/7, and it adds latency and security risk.
- **Trade-offs:** Cost barely changes (Gemini is under $1 a month in the TRD). Privacy improves slightly with option A, since Google is no longer a third party. The risk is quality: the model must return valid JSON (feedback, plus highlighted words in text order) within the 15-second timeout.
- **To verify:** In T3.5 (moved from T0.6), run the same fixture attempts through two or three Workers AI models, with Gemini as the baseline, and compare JSON validity, feedback quality and latency. If an open model wins, update BR-14, the BRD restrictions and decisions log, TRD §3.2, §6.3, costs and third parties, `product-documentation.md`, `task-breakdown.md` (T3.5, S-2, T0.2), the privacy notice and `app/lib/config.ts`.

## 2026-11-03: Long reads scored in sentence-boundary chunks (T0.5)

- **Context:** Azure REST pronunciation assessment takes at most 30 seconds; reads reach 100 seconds or more.
- **Decision:** Chunked REST, with chunks of at most 25 seconds split in the pauses between sentences (from Deepgram timings), scored in parallel and averaged by word count. About 7 seconds for a 100-second read on staging.
- **Alternatives:** Azure continuous mode over WebSocket works from a Worker, but takes about 20 seconds for 100 seconds of audio, lacks miscue support and uses an undocumented protocol.
- **Consequences:** Azure waits for Deepgram on reads over 25 seconds (under 1 second). Chunked fluency is slightly higher than a single call, so thresholds are calibrated on this pipeline (T6.7). The Azure client refuses audio over 30 seconds, because Azure would score it only in part without an error. Full note: `docs/spikes/T0.5-azure-long-audio.md`.

## 2026-11-03: Monitoring and alerts (T0.4)

- **Context:** T0.4 asks for structured logs, three email alerts and an admin audit log, on the free Cloudflare plan.
- **Decisions:**
  - **Logs:** Workers Logs, one JSON line per event, through one logger that redacts names, IPs and secrets by key. No Logpush (paid plan) and no separate error tracker: unhandled errors are logged with the stack and request id, and the 5xx alert covers them.
  - **Counters in D1** (`metrics_hourly`), not KV. An atomic upsert per request never loses a count, and the KV free tier allows only 1,000 writes a day. Analytics Engine would need an API token to query.
  - **An hourly Cron Trigger** checks the previous full hour. Rate alerts need a minimum volume (3 provider calls, 10 requests), so one failure at night does not wake the owner.
  - **Email through Resend** (owner's choice, 2026-11-03). A Worker cannot send email itself, and Cloudflare Email Routing needs an owned domain. Without a domain, Resend sends only to the account owner's address, which is the alert recipient. Resend receives no participant data.
  - **Audit log** in a D1 table `admin_audit`, without foreign keys, so it survives deletions.
  - **Debug routes** `/api/debug/error` and `/api/debug/alert` prove the acceptance criteria on staging. Production returns 404.
- **Consequences:** The Resend free tier (100 emails a day) is far above the alert volume. If a domain is added later, Email Routing can replace Resend by changing `alertNotifier` only.

## 2026-11-03: Schema details not fixed by the TRD (T0.3)

- **Context:** TRD §5.1 lists tables and columns, but leaves some details open.
- **Decisions:**
  - `participants.created_at` added, because `delete_after` is "created + 90 days". An index on `browser_id` speeds up the returning-browser lookup on session start. The TRD ERD now shows `created_at`.
  - `review_status` is `auto`, `needs_review` or `reviewed` (T3.7, T4.2). It stays null while a test is in progress.
  - `step_type` is `progressive` or `full_story` (`part` since 2026-11-12, see the 3-part entry).
  - Timestamps are Unix milliseconds. JSON columns are text.
  - Test and sentence ids are fixed (sentence = test × 100 + position), so the seed can upsert, and attempts keep pointing at the right sentence.
  - The admin password is hashed with PBKDF2-SHA256, 100,000 iterations (the Workers limit), through Web Crypto, so the seed script and the Worker share one implementation.
  - Integration tests use Wrangler's `getPlatformProxy` (in-memory D1), not Miniflare's API, which changed shape in Miniflare 5.
- **Consequences:** Removing a sentence from `seed-data.ts` does not delete it from D1. Write a migration for that.
