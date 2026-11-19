# Sprint 4 check: portal, review and admin on staging

Checks on staging (`read-ai-staging…workers.dev`) on 2026-11-18, by Claude, over plain HTTP without logging in. The owner's checks, which need the admin login, the real Turnstile or a microphone, are listed at the end. T5.3 (admin console) was pushed the same day and had not reached staging by the end of these checks (the admin page was still the T5.2 one); CI was not visible from here.

## Result

| Check                              | Target                                                                 | Measured                                                                                                                                       |      |
| ---------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| Health                             | database, storage and config ok                                        | `{"status":"ok","environment":"staging"}`, all three ok                                                                                        | Pass |
| Pages                              | `/`, `/start`, `/portal`, `/portal?tab=needs-review`, `/admin` load    | all 200                                                                                                                                        | Pass |
| Demo results (T4.4)                | demo results in every finished tab, tagged Demo                        | Completed 9 results (8 demo), Needs review 5 (4 demo, one per flag type); Active 0 (no demo there by design)                                   | Pass |
| Demo details (T4.2, T5.1)          | a reviewed demo with a reverted review shows both, and the review form | Hugo T. · DM08: "Final scores (reviewed)", "Prof. Souza", "Reverted by the admin", "Review this result"                                        | Pass |
| CSV reports (T4.3)                 | UTF-8 with BOM, walkthrough columns, download                          | `results.csv` starts with the BOM and `Participant,Test ID,Group Code,AI WCPM,…`; `attempts.csv` is `text/csv; charset=utf-8` as an attachment | Pass |
| Content-Security-Policy (T5.1)     | on every page, scripts by nonce                                        | present on `/portal`, `script-src 'self' 'nonce-…' https://challenges.cloudflare.com blob:`; the page carries the nonce                        | Pass |
| Admin API without a session (T5.2) | 401                                                                    | `/api/admin/session`, `/overview`, `/actions`: 401                                                                                             | Pass |
| Cross-origin admin POST (T5.2)     | 403                                                                    | `POST /api/admin/logout` with `Origin: https://evil.example`: 403                                                                              | Pass |

## Findings

1. **The demo fills the portal as intended.** A first-time visitor sees 9 completed results and 5 waiting for review, each flag reason once among the demos.
2. **One real result is on staging** besides the demos (in Completed and in Needs review). Nothing to do; it shows real and demo rows side by side.
3. **The Active tab is empty**, as expected: demo runs cannot stay active for more than an hour (T4.4 decision).

## Owner checks for Gate B

- [ ] After the T5.3 deploy: log in at `/admin`, try each action (hide, unhide, delete a non-demo result, revert, trust, pause and resume) and check `/start` shows "Demo paused" while paused.
- [ ] Save a review on a result with the real Turnstile.
- [ ] Browser console on `/start`, a test and `/portal`: no Content-Security-Policy errors.
- [ ] Take one test to see the 3 parts (from the 2026-11-12 change).
- [ ] Open both CSV reports in Excel and Google Sheets (T4.3).
- [ ] Screen-reader pass over the result details tables (T4.2; or in T6.2).
- [ ] "Final 4 stories loaded": confirm the stories in `app/db/seed-data.ts` are the approved ones (T6.1).
