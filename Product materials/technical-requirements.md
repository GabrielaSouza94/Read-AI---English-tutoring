# Read AI - Technical Requirements Document (TRD)

## 1. Cover Page

**Project Name:** Read AI – English Reading Fluency Assessment (Public MVP)  
**Version:** 1.24  
**Date:** October 12, 2026  
**Author:** Gabriela  
**Document Status:** Technical Implementation Specification  
**Based on:** ReadAssist AI TRD v4.2 (November 2025)

---

## 2. Introduction

### 2.1 Document Purpose

This TRD specifies the architecture, technology, data design, integrations, restrictions and delivery plan for Read AI, a public web platform that scores English reading fluency with two speech engines and lets any visitor review results when the engines disagree.

### 2.2 Relationship to BRD

This document implements the Read AI Business Requirements Document (BRD) v1.0, October 12, 2026. Each business requirement (BR) maps to a technical requirement (TR) in section 4.

### 2.3 What Changed from ReadAssist

| Area | ReadAssist PoC | Read AI MVP |
| ---- | -------------- | ----------- |
| Audience | K-12 classrooms (COPPA) | Adults, general public (LGPD) |
| Access | HTTP Basic Auth + URL parameters | Public site; captcha and rate limits; one hidden admin login |
| Identity | First + last name → anonymous id | Name or nickname + 4-character code |
| Tests | 3 fixed passages | 4 stories, CEFR A2-C1, chosen from a menu |
| Second scorer | SpeechAce | Azure AI Speech pronunciation assessment |
| Teacher side | Notes only, per-class dashboards | Public portal, mismatch flags, signed reviews, audit and revert |
| Classes | 5 pre-seeded classes | Optional group code |
| Known bug | Results page errors on reload | Idempotent finalize |

### 2.4 Audience

- Developer (implementation, deployment, operations).
- Technical reviewers of the portfolio project.
- Any future contributor.

---

## 3. Technical Architecture

### 3.1 Architecture Overview

A serverless, edge-first web app on Cloudflare. One Worker serves the React Router 7 app (server-side rendering) and the API. It calls Deepgram and Azure in parallel for every attempt, Gemini for feedback, and stores data in D1 and session state in KV.

```mermaid
flowchart TB
    subgraph CLIENT["Clients (public)"]
        P["Participant app<br/>name + consent, pick test, record"]
        V["Professor portal<br/>results, review queue, CSV"]
        A["Admin page<br/>(hidden login)"]
    end

    subgraph EDGE["Cloudflare"]
        T["Turnstile captcha"]
        W["Worker: React Router 7 SSR + API<br/>access control · attempt pipeline<br/>mismatch check · reports"]
        D1["D1 (SQLite)<br/>tests, attempts, results, reviews"]
        KV["KV<br/>session state, rate-limit counters"]
    end

    subgraph EXT["External services"]
        DG["Deepgram Nova-3<br/>transcript + word confidence"]
        AZ["Azure AI Speech<br/>pronunciation assessment"]
        GM["Gemini 3.5 Flash-Lite<br/>feedback"]
        LS["LangSmith<br/>prompts + tracing"]
    end

    P --> T --> W
    V --> W
    A --> W
    W -->|every attempt, in parallel| DG
    W -->|every attempt, in parallel| AZ
    W --> GM
    W --> LS
    W --> D1
    W --> KV
```

### 3.2 Technology Stack

| Layer | Technology | Purpose |
| ----- | ---------- | ------- |
| Frontend | React + React Router 7, Tailwind CSS 4 | UI with server-side rendering |
| Runtime | Cloudflare Workers | API and business logic at the edge |
| Database | Cloudflare D1 (SQLite) + Drizzle ORM | Persistent data, typed queries, migrations |
| Session and counters | Cloudflare KV | Live session state (1-hour TTL), rate-limit counters |
| Bot protection | Cloudflare Turnstile | Captcha on test start and review save |
| Scorer 1 | Deepgram Nova-3 | Transcript, word confidence and timings |
| Scorer 2 | Azure AI Speech pronunciation assessment | Accuracy, fluency, completeness, prosody, word miscues against the reference text |
| LLM | Gemini 3.5 Flash-Lite (paid tier) | Feedback and words to highlight |
| Observability | LangSmith | Prompt Hub and tracing |
| Audio capture | Web Audio API (AudioWorklet) | 16 kHz mono PCM from any context rate (8 kHz Bluetooth headsets included), encoded to WAV in the browser |

### 3.3 Technical Justification

- **Reuse:** the ReadAssist stack is proven for this exact workflow; reuse shortens delivery.
- **Cost:** Workers, D1 and KV stay within free limits at the expected volume; Azure replaces SpeechAce and cuts scoring cost from about $125 to about $11 a month.
- **Public safety:** Turnstile, KV counters and a Workers rate limiter give bot protection and rate limiting without accounts.
- **Audio format:** Azure's REST endpoint accepts WAV (PCM) or OGG/Opus, not WebM. Recording 16 kHz mono WAV in the browser serves both Deepgram and Azure without server-side conversion.

---

## 4. Technical Requirements Mapping

### 4.1 BR-01 → TR-01: AI Listening and Evaluation

```mermaid
sequenceDiagram
    autonumber
    participant P as Participant
    participant B as Browser
    participant W as Worker
    participant DG as Deepgram
    participant AZ as Azure
    participant G as Gemini
    participant LS as LangSmith
    participant DB as D1
    participant KV as KV

    P->>B: Record, read aloud, stop
    B->>B: Encode 16 kHz mono WAV (max 2 min, 10 MB)
    B->>W: POST /api/attempts (audio + step metadata)
    W->>KV: Check budget and rate limits
    par Parallel scoring
        W->>DG: Audio
        DG-->>W: Transcript, word confidence, timings
    and
        W->>AZ: Audio + reference text (split into ≤25 s chunks if needed)
        AZ-->>W: Accuracy, fluency, completeness, word errors
    end
    W->>W: Compute metrics, compare scorers, set flags
    W->>LS: Pull prompt
    par Feedback per scorer
        W->>G: Deepgram result + reference text
        G-->>W: Feedback + words to highlight
    and
        W->>G: Azure result + reference text
        G-->>W: Feedback + words to highlight
    end
    W->>LS: Log traces (participant id only, no name)
    W->>DB: Insert attempt, attempt_step, attempt_stt
    W->>KV: Update session state
    W-->>B: { passed, highlightedWords, feedback, attemptId }
    Note over W: Audio buffer discarded; never stored
```

**Requirements:**

1. Both scorers are called for every attempt. A failed call is retried once; a remaining failure stores `provider_error` for that scorer.
2. Raw responses from Deepgram, Azure and Gemini are stored in `attempt_stt` for debugging.
3. Audio is held in memory only for the request and never written to storage.
4. Pass/fail per step is deterministic: the attempt passes when best-of WCPM, accuracy and fluency all meet the test's thresholds **and** the text was read in full (Azure completeness at least 80, or Deepgram similarity to the text at least 0.8). Gemini provides feedback and the words to highlight.

### 4.2 BR-02 → TR-02: Reading in Parts and Feedback Loop

```mermaid
flowchart TD
    A[Pick test] --> B[Part 1: first third of the sentences]
    B --> C[Score with both engines]
    C --> D{Pass?}
    D -->|No| E{Attempts < limit?}
    E -->|Yes| F[Highlight words, acknowledge, retry]
    F --> C
    E -->|No| G[Auto-progress]
    D -->|Yes| G
    G --> H[Next part: the next third]
    H --> C
    G --> I[After part 3]
    I --> J[Finalize result, run final mismatch check]
```

- Steps for a test with n sentences: 3 parts, read one after the other, each once. Part k ends at sentence round(k × n / 3): 5 sentences → 2 + 1 + 2, 6 → 2 + 2 + 2, 7 → 2 + 3 + 2. A story under 3 sentences has one part per sentence.
- A recording with no speech is scored like any other: it fails and counts as one attempt.
- Attempt counter resets per step; limit loaded from `tests.max_attempts_per_step`.
- Progress bar has one segment per step.
- Finalize (`POST /api/results/:id/finalize`) is **idempotent**: a repeated call or a page reload returns the existing result instead of failing (fixes the ReadAssist reload bug). The `test_results` row is created when the test starts, with a `session_id` for that run (unique with participant and test); attempts carry the same `session_id`, and finalize fills the row in once.

### 4.3 BR-03 → TR-03: Public Access Without Login

- No authentication on participant routes or portal routes.
- Write endpoints (`/api/session/start`, `/api/results/:id/reviews`) require a valid Turnstile token verified server-side.
- Admin routes (`/admin/*`, `/api/admin/*`) require an admin session (email + password hash in `admins`, HTTP-only secure cookie, 12-hour expiry). One gate in the Worker (`adminGate()` in `app/lib/admin-auth.ts`) checks every admin request before routing: an `/api/admin/*` request without a session gets 401 `UNAUTHORIZED` (login excepted), and a request that changes something must come from the site's own origin (403). The session lives in KV under the SHA-256 of its random token.
- A demo banner on every page: "Public demo — names and scores are visible to everyone."

### 4.4 BR-04 → TR-04: Name-Based Tracking

- `POST /api/session/start` accepts `name`, `consent=true`, `turnstileToken`, optional `groupCode`.
- Name validation: 2-40 characters, letters, spaces, hyphens and apostrophes; blocked-word filter.
- Display name = first word + initial of last word ("Ana Souza" → "Ana S."). Only the display name is stored.
- Code = 4 random characters from an unambiguous set (no 0/O, 1/I/L), unique per display name.
- A random `browser_id` is stored in a cookie and localStorage; the same browser returns as the same participant.
- The results page shows "Ana S. · K7Q2" and a link to the portal entry.

### 4.5 BR-05 → TR-05: Consent Gate

- The start page shows the consent text and a link to the privacy notice.
- The server rejects a start request without `consent=true` and records `consent_at`.
- Turnstile is verified on the server before a participant is created.

### 4.6 BR-06 → TR-06: Four Graded Reading Tests

| Test | Level | Sentences | Words | `fluency_threshold` (WCPM) | `accuracy_threshold` | `fluency_score_threshold` | `max_attempts_per_step` |
| ---- | ----- | --------- | ----- | -------------------------- | -------------------- | ------------------------- | ----------------------- |
| 1 · The Lost Umbrella | A2 | 5 | 55 | 60 | 85 | 60 | 3 |
| 2 · A Market Morning | B1 | 6 | 81 | 80 | 85 | 65 | 3 |
| 3 · The Night Shift | B2 | 6 | 91 | 100 | 88 | 70 | 2 |
| 4 · The Mapmaker's Problem | C1 | 7 | 115 | 120 | 90 | 75 | 2 |

Reading time at pass pace, before retries: about 0.9, 1.0, 0.9 and 1.0 minutes (each sentence is read once). Thresholds are starting values, calibrated in Sprint 5.

**Content rules:** 5-7 sentences per story (each of the 3 parts has 1-3 sentences); full story under 2 minutes at 70 WCPM (at most 140 words); no digits or number words (Deepgram smart formatting may write "3" for "three"); each sentence ends with ".", "?" or "!"; common first names only. `test/seed-content.test.ts` checks every rule but the names, and that the seeded stories are the texts below, word for word (T6.1).

**Test 1 · The Lost Umbrella (A2)**

1. Maria takes the bus to work every morning.
2. Today it is raining, so she brings her blue umbrella.
3. At her stop, she runs to the office and forgets it on the seat.
4. In the afternoon, the driver finds the umbrella and keeps it safe.
5. The next day, he smiles and gives it back to her.

**Test 2 · A Market Morning (B1)**

1. Every Saturday, Daniel visits the farmers' market near the old train station.
2. He usually buys fresh bread, a few vegetables, and flowers for his kitchen table.
3. This week, however, he noticed a new stall selling honey from a local farm.
4. The owner explained that her bees collect nectar from apple trees and wild lavender.
5. Daniel tasted a small spoonful and was surprised by its light, sweet flavor.
6. He bought a jar for himself and another as a gift for his neighbor.

**Test 3 · The Night Shift (B2)**

1. Although most of the city was asleep, the hospital's emergency department remained surprisingly busy.
2. Elena, a nurse who had worked night shifts for most of her career, moved calmly between patients.
3. She checked temperatures, answered worried questions, and made sure every medication was given on schedule.
4. Shortly after midnight, an elderly man arrived with chest pain, and the team responded immediately.
5. Thanks to their quick decisions, he was stable within an hour and resting comfortably.
6. When the sun finally rose, Elena felt exhausted but proud of what they had accomplished together.

**Test 4 · The Mapmaker's Problem (C1)**

1. For centuries, mapmakers have faced an unavoidable problem: representing a curved planet on a flat surface.
2. Every projection distorts something, whether it is the size of continents, the shape of coastlines, or the distances between cities.
3. The familiar Mercator map, originally designed for navigation, preserves angles but dramatically exaggerates regions near the poles.
4. Consequently, Greenland appears comparable to Africa, although Africa is many times larger.
5. Alternative projections attempt to balance these compromises, sacrificing accuracy in a single dimension to improve another.
6. Choosing a map, therefore, is never entirely neutral; it subtly shapes how we perceive the world's geography.
7. Thoughtful readers should ask not only what a map shows, but also what it inevitably leaves out.

### 4.7 BR-07 → TR-07: Adaptive Word-Level Feedback

- Candidate words: Deepgram confidence below 0.75; Azure word `ErrorType` of Mispronunciation or Omission, or word accuracy below 70.
- Gemini receives both lists and the reference text and returns `listOfWordsToHighlight` (deduplicated, in text order).
- UI: highlighted words in the text, an audio instruction that auto-plays once, record button disabled until every highlighted word is clicked; clicked words change style.
- Highlighted, skipped and added words are stored per step.

### 4.8 BR-08 → TR-08: Professor Portal

- Route `/portal` with three tabs: Active (in progress with activity in the last hour, the test session's lifetime; best scores of the current session), Completed (final scores, newest first), Needs review (count badge, oldest first). Completed opens first; `?tab=active|completed|needs-review`. 25 per page.
- Search by display name or code; filter by test and group code; hidden results excluded.
- Details view `/portal/results/:id`: per-part metrics for Coach DG (Deepgram) and Coach AZ (Azure) side by side, both transcripts aligned to the reference, top 3 problem words, AI feedback from each coach, the original text, flag reasons, review history and the review form.
- Short explanations (tooltips) for WCPM, accuracy, fluency, completeness and each flag reason.
- Seeded demo results are loaded at deploy and marked `seeded`, which shows a "Demo" tag (`app/db/seed-demo.ts`, `--demo` on the seed). Eight finished results of fictional participants: 2 auto, 4 needs review (one per flag type), 1 reviewed, and 1 reviewed with a later review reverted. Their parts, flags and AI scores are worked out by the real pass rule and finalize code. Their codes contain 0 or 1, which generated codes never do. The seed only inserts missing rows, so it is safe on every deploy and keeps reviews visitors add. The Active tab has no demo rows, because a run counts as active for one hour only.

### 4.9 BR-09 → TR-09: Mismatch Detection

Run after each step and on finalize. Limits are per test (columns on `tests`); starting values:

| Flag | Rule | Starting limit |
| ---- | ---- | -------------- |
| `accuracy_gap` | abs(Deepgram accuracy − Azure accuracy) > limit | 15 points |
| `wcpm_gap` | abs(Deepgram WCPM − Azure WCPM) / max(both) > limit | 25% |
| `verdict_split` | One scorer meets all thresholds, the other does not | — |
| `unreliable_input` | Azure completeness < 80, or Deepgram mean confidence < 0.6 | — |

- A `provider_error` is stored separately and never raises a mismatch flag.
- On finalize, any step or final flag sets `review_status = needs_review` and stores `flag_reasons` (JSON array) and `agreement_score` (0-100).

### 4.10 BR-10 / BR-11 → TR-10: Public Review, Audit and Revert

- `POST /api/results/:id/reviews` with `reviewerName`, `finalWcpm`, `finalAccuracy`, `finalFluency`, `note`, `turnstileToken`.
- Validation: WCPM 0-300, scores 0-100, note max 500 characters, stored as plain text and escaped on render; reviewer name follows name rules.
- Each review inserts a `review_events` row (old and new values, `ip_hash`, timestamp). `test_results.final_*` = latest non-reverted review; `review_status = reviewed`.
- Concurrency: the form sends the `review_events` count it loaded; a stale submit is rejected with 409 `STALE_REVIEW` and the latest state (`latest`: final scores, status, review count). The insert only happens while the count still matches, in the same transaction as the final-score update, so of two reviews sent from the same page exactly one is saved.
- As built (T5.1, `app/lib/reviews.ts`): checks run in the order input (400 with field errors) → result exists, finished and not hidden (404) → captcha (403) → up to date (409) → 20 reviews per IP per day (429). A refused review does not use the daily limit. The reviewer name is stored in its public form ("Maria Lima" → "Maria L."), like a participant's. A review is trusted when its reviewer name already is. Logs carry the result id and outcome, never the name or note.
- Admin: `POST /api/admin/actions` with `{ action: "revert", id: <review id> }` sets `reverted_at` and recomputes the final score and status (reverting the only review of a flagged result returns it to Needs review); `{ action: "trust" | "untrust", id: <review id> }` marks that review's reviewer name as trusted, on past reviews, and new reviews copy it. The audit row holds the review id, never the name.

### 4.11 BR-12 → TR-11: Admin Moderation

- Admin page: recent results and reviews (latest 50 each, hidden ones included), hide/unhide result, delete result, revert review, trusted reviewers, usage today and this month, kill switch. As built (T5.3, `app/lib/admin.ts`): the page's forms and `POST /api/admin/actions` (`hide`, `unhide`, `delete` with a result id; `revert`, `trust`, `untrust` with a review id; `pause`, `resume`, `test-alert`) run one dispatcher; `test-alert` sends a test alert email through the real alert path, at most one every 10 minutes, because production has no debug routes (T6.8); `GET /api/admin/overview` returns the same data as the page. Each change writes one `admin_audit` row; a repeated action changes nothing and writes none.
- Hide works on the participant: their name and all their results leave the portal, the details pages and the CSV files. Delete removes the result and its attempts, and the participant when it was their last result (the same code as "Delete my result").
- Kill switch writes `paused=true` to `usage_daily` (read fresh on every start, and carried over to each new day until turned off); the start page shows "Demo paused" in place of the form, as it does when the day's speech budget is used up. D1 only: KV would only add a second copy that could disagree.

### 4.12 BR-13 → TR-12: CSV Export

- `GET /api/export/attempts.csv` and `GET /api/export/results.csv`, display names only, no IP data.
- Results CSV adds `review_status`, `flag_reasons`, AI and final scores, reviewer name, `trusted`.
- Columns exactly as in the walkthrough's "CSV Export Structure"; hidden participants left out; optional `?test=` and `?group=` filters, as on the portal. UTF-8 with a byte order mark and CRLF line ends; cells starting with `=`, `+`, `-`, `@`, tab or carriage return get a leading `'`.
- The attempts CSV has `Deepgram Fluency` next to `Deepgram Accuracy` (T6.9), so each scorer's three scores can be compared with the reviews.
- **Accuracy report (T6.9):** `npm run accuracy:report` reads both CSV files (or downloads them with `--origin`) and compares the AI best-of, Deepgram and Azure with the trusted final scores: mean absolute difference and bias per metric and level, and flag precision (flagged results a trusted reviewer changed). It recommends on scorers and thresholds from 25 completed tests. Demo results are left out: their codes contain 0 or 1, which generated codes never do.

### 4.13 BR-14 → TR-13: AI Feedback and Prompt Management

- Prompt pulled from LangSmith Prompt Hub at runtime (cached 5 minutes); mustache variables for scorer result, reference text and thresholds.
- Two Gemini calls per attempt (one per scorer) for comparison; output JSON: `listOfWordsToHighlight`, `feedback`, `wordsSkipped`, `wordsAdded`.
- Every call traced in LangSmith with attempt id, participant id, test id, step and scorer; never the display name.

### 4.14 BR-15 → TR-14: Privacy (LGPD)

- Stored per participant: display name, code, browser id, consent time, IP hash (salted SHA-256), hidden flag, delete-after date.
- Daily scheduled Worker deletes participants and all their data past `delete_after` (created + 90 days). Seeded demo participants (§4.8) are fictional and exempt.
- `DELETE /api/results/:id` allowed when the request's `browser_id` matches; otherwise by admin.
- `/privacy` page: responsible person (Gabriela) and contact email, what is stored, purposes, retention, third parties (Deepgram, Azure, Google, LangSmith, Cloudflare), how to delete, and what a reviewer's review stores (T6.6). Retention runs from the participant's first start (`delete_after` never moves), so a later test is deleted with the first.

### 4.15 BR-16 → TR-15: Abuse and Cost Controls

| Control | Implementation |
| ------- | -------------- |
| Captcha | Turnstile token verified server-side on session start and review save |
| Tests per IP | KV counter `tests:{ipHash}:{date}`, max 3 |
| Reviews per IP | KV counter `reviews:{ipHash}:{date}`, max 20 |
| Recording size | Client stops at 2 minutes; server rejects > 10 MB or > 2 minutes |
| Daily budget | `usage_daily.stt_minutes` incremented per attempt; new sessions refused at 80 minutes |
| Kill switch | `usage_daily.paused` of the latest row, read on every session start |
| Input safety | Plain-text storage, output escaping, Content-Security-Policy headers (every page, T5.1: scripts only from `'self'`, Turnstile and a per-request nonce; `app/lib/csp.ts`) |
| API rate limit | Workers rate-limiting binding `API_RATE_LIMITER`: 60 requests per minute per IP on `/api/*` (WAF rules do not apply to `workers.dev`) |

### 4.16 BR-17 → TR-16: Reading Step Metrics

Per step and per scorer: WCPM, accuracy, fluency, attempt count, highlighted, skipped and added words; Azure also completeness and prosody. Aggregated into `test_step_result` on finalize (averages across attempts).

### 4.17 BR-18 → TR-17: Guided Demo Experience

Landing page explaining both sides, demo banner, seeded results, tooltips on the portal, and a one-minute microphone check before the first recording.

### 4.18 BR-19 → TR-18: Own Domain (MVP2)

Planned for MVP2, after Gate C. The MVP runs on Cloudflare's `workers.dev` addresses. Tasks: E7 in `task-breakdown.md` §14.

**Hosting and DNS**

- The domain is registered with Cloudflare Registrar, or its DNS is moved to Cloudflare, in the same account as the Workers.
- Production is served on the apex (`{domain}`), with `www` redirecting to it. Staging is served on `staging.{domain}`.
- Both use Workers Custom Domains (`routes` with `custom_domain: true` in each `wrangler.jsonc` environment). Certificates are issued and renewed automatically.
- A new setting, `APP_ORIGIN` (for example `https://{domain}`), is loaded by `loadConfig()` in every environment. It is the only source of absolute URLs: share links to results, CSV links, email links and canonical tags. Everything else uses relative URLs.

**Redirects and continuity**

- The old `workers.dev` host keeps answering for at least one retention period (90 days):
  - `/api/*` returns 308 to the same path and query on the domain.
  - Pages return a small hand-over page. It copies the participant's browser id from local storage into the URL fragment and redirects to the domain, which stores it again. Local storage belongs to one origin, so without the hand-over a participant created before the move loses "Delete my result" in that browser. Deletion by email still works. Fragments are never sent to the server, so the id does not reach logs.
- After that period, production sets `workers_dev: false`.
- Shared result links (`/portal/results/{id}`) keep working through the redirects.

**Email**

- Resend: the domain is verified with SPF, DKIM and DMARC records in Cloudflare DNS. Alerts are sent from `alerts@{domain}` (new setting `ALERT_FROM`). `ALERT_EMAIL` can then be any address; `onboarding@resend.dev` only sends to the Resend account owner.
- Cloudflare Email Routing forwards `privacy@{domain}` to the owner's inbox. `PRIVACY_CONTACT_EMAIL` changes to it in every environment, and the privacy notice lists Email Routing under Cloudflare and gets a new "Last updated" date.

**Edge security (available once the zone exists)**

- A WAF rate-limiting rule on `/api/*` (the Free plan includes one rule). The Workers limiter `API_RATE_LIMITER` stays as a second layer; T1.4 measured it as loose (about 275 requests passed in one minute).
- Bot Fight Mode, Always Use HTTPS, minimum TLS 1.2, and HSTS (6 months) after one week without problems.
- Cloudflare Access (Zero Trust, free plan) in front of `staging.{domain}`, so staging data and the debug routes are no longer public. CI reaches staging with an Access service token.
- Turnstile: each environment's widget lists its new hostname.
- The admin session cookie (T5.2: `admin_session`, `Secure`, `HttpOnly`, `SameSite=Strict`, no `Domain`) gains the `__Host-` prefix. The prefix is left out until then because local development runs on plain http. The admin signs in again after the move.
- The Content-Security-Policy (TR-15) keeps `'self'` and the Turnstile sources; no host names are hard-coded.
- `robots.txt`: production can be indexed; staging is `noindex`.

**Privacy (LGPD)**

- No new personal data. Cloudflare already processes every request; Email Routing adds the emails sent to the privacy address.

**Operations and cost**

- CI runs the E2E smoke suite against `APP_ORIGIN` after each deploy.
- `app-walkthrough.md` (`{BASE_URL}`), `docs/DEPLOYMENT.md` and the README list the new addresses.
- Rollback: re-enable `workers_dev` and remove the routes; the app does not depend on its host.
- Cost: the domain, about $10-15 a year (Cloudflare Registrar charges cost price). The other items are on free plans.

---

## 5. Data Design

### 5.1 Entity Relationship Model

```mermaid
erDiagram
    tests ||--o{ sentences : contains
    participants ||--o{ attempts : makes
    participants ||--o{ test_results : owns
    tests ||--o{ attempts : has
    tests ||--o{ test_results : has
    sentences ||--o{ attempt_step : references
    attempts ||--|| attempt_stt : raw
    attempts ||--o{ attempt_step : contains
    test_results ||--o{ test_step_result : contains
    test_results ||--o{ review_events : reviewed_by

    tests {
        int id PK
        string title
        int level
        string cefr
        real fluency_threshold
        real accuracy_threshold
        real fluency_score_threshold
        int max_attempts_per_step
        real mismatch_accuracy_gap
        real mismatch_wcpm_pct
    }
    sentences {
        int id PK
        int test_id FK
        string content
        int sequence_number
    }
    participants {
        string id PK
        string display_name
        string code
        string browser_id
        timestamp consent_at
        string ip_hash
        boolean hidden
        timestamp created_at
        timestamp delete_after
        boolean seeded
    }
    attempts {
        string id PK
        string participant_id FK
        int test_id FK
        string session_id
        int step_number
        int attempt_number
        int paragraph_read_number
        string deepgram_transcript
        real deepgram_wcpm
        real deepgram_accuracy
        real deepgram_confidence
        real deepgram_fluency
        real azure_wcpm
        real azure_accuracy
        real azure_fluency
        real azure_completeness
        real azure_prosody
        string azure_miscues
        string deepgram_feedback
        string azure_feedback
        string highlighted_words
        string flags
        boolean passed
        string provider_error
        int duration_ms
        timestamp created_at
    }
    attempt_step {
        string id PK
        string attempt_id FK
        int sentence_id FK
        string step_type
        string words_skipped
        string words_added
        string words_highlighted
    }
    attempt_stt {
        string attempt_id PK
        string raw_deepgram
        string raw_azure
        string raw_gemini
    }
    test_results {
        int id PK
        string participant_id FK
        int test_id FK
        string session_id
        int started_at
        string group_code
        real ai_wcpm
        real ai_accuracy
        real ai_fluency
        real final_wcpm
        real final_accuracy
        real final_fluency
        string review_status
        string flag_reasons
        real agreement_score
        string ai_feedback_deepgram
        string ai_feedback_azure
        timestamp finalized_at
    }
    test_step_result {
        int id PK
        int test_results_id FK
        int sentence_id FK
        int paragraph_read_number
        string step_type
        int attempts
        string metrics_json
    }
    review_events {
        int id PK
        int test_results_id FK
        string reviewer_name
        boolean trusted
        string old_values
        string new_values
        string note
        string ip_hash
        timestamp created_at
        timestamp reverted_at
    }
    admins {
        int id PK
        string email
        string password_hash
    }
    usage_daily {
        string date PK
        real stt_minutes
        int tests_started
        boolean paused
    }
```

### 5.2 Changes from the ReadAssist Schema

| Table | Change |
| ----- | ------ |
| `teachers`, `classes` | Removed; replaced by `admins` and an optional `group_code` on results |
| `participants` | New: public name-based identity, consent and retention |
| `tests` | Added `level`, `cefr`, `fluency_score_threshold`, mismatch limits |
| `attempts`, `attempt_step`, `attempt_stt` | `speechace_*` columns replaced by `azure_*`; added completeness, prosody, miscues, flags, provider error |
| `test_results` | Added AI vs final scores, review status, flag reasons, agreement score |
| `review_events` | New: audit trail for every review |
| `usage_daily` | New: daily budget and kill switch |

---

## 6. External Services Integration

### 6.1 Deepgram

- **Endpoint:** `https://api.deepgram.com/v1/listen?model=nova-3&language=en-US&smart_format=true&mip_opt_out=true` (`mip_opt_out`: Deepgram keeps the audio only while it processes the request, not for model training)
- **Auth:** API key header. **Audio:** WAV 16 kHz mono.
- **Use:** transcript, per-word confidence and timings. Accuracy = mean confidence × 100; WCPM = words with confidence ≥ 0.75 per minute of speech; fluency = accuracy × confidence × similarity to the reference.

### 6.2 Azure AI Speech Pronunciation Assessment

- **Endpoint (REST, short audio):** `https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US`
- **Header** `Pronunciation-Assessment` (base64 JSON): `ReferenceText`, `GradingSystem: HundredMark`, `Granularity: Word`, `Dimension: Comprehensive`, `EnableMiscue: true`.
- **Audio:** WAV PCM 16 kHz mono; **at most 30 seconds per request**.
- **Use:** AccuracyScore, FluencyScore, CompletenessScore, prosody where available, per-word ErrorType (None, Mispronunciation, Omission, Insertion). WCPM = words with ErrorType None ÷ speech duration (from word offsets) × 60.
- **Long audio (decided in the T0.5 spike, `docs/spikes/T0.5-azure-long-audio.md`):** a step of 25 seconds or less is one call, made in parallel with Deepgram. A longer step is split in the pauses between sentences, using Deepgram word timings, into chunks of at most 25 seconds. Each chunk is scored in parallel against its own sentences, and the scores are averaged weighted by reference word count. A 100-second read scores in about 7 seconds from a Worker.
- **Never send more than 30 seconds in one call.** Azure then returns 200 but scores only the first 30 seconds (completeness 32 for a full 97-second read). The client refuses such audio.
- **Fluency bias:** splitting hides the pauses at the cuts, so chunked fluency is a few points higher than a single call (+3 to +4 with two chunks). Thresholds are calibrated on this pipeline (T6.7).
- **Rejected alternative:** continuous assessment over WebSocket works from Workers, but takes about 20 seconds for a 100-second read, has no miscue support, and uses an undocumented protocol.

### 6.3 Gemini

- **Model:** `gemini-3.5-flash-lite`, paid tier (`gemini-2.5-flash-lite` is no longer available to new API users, November 2026). Measured about 420 input and 100 output tokens per call, about 1 second; two calls per attempt.
- **Request:** `generateContent` with `responseMimeType: application/json` and the prompt's JSON schema as `responseJsonSchema`.

### 6.4 LangSmith

- Prompt Hub for the feedback prompt; tracing of every Gemini call with ids only.
- One private prompt, `read-ai-feedback` (a `StructuredPrompt` with mustache templates and the output schema). Local pulls the latest commit; staging and production pull the `staging` and `production` tags, so an edit is promoted by moving a tag, without a deploy.
- One tracing project per environment: `read-ai-local`, `read-ai-staging`, `read-ai-production`.

### 6.5 Cloudflare Turnstile

- Widget on the start page and review form; token verified with the siteverify endpoint.

---

## 7. User Interface Standards

### 7.1 Design System

- React Router 7 + Tailwind CSS 4; desktop-first, works at 1366 × 768 and on Chromebooks; WCAG 2.1 AA.
- Accessibility checks (T6.2): axe-core on every page and its main states finds nothing (WCAG 2.1 A and AA, plus best practices); one H1 per page; a skip link to `main#main` on every page; status and errors in live regions; word buttons use `aria-pressed`; no animation when the system asks for reduced motion. Keyboard-only runs of UC-1 and UC-2 pass. Screen-reader runs with NVDA and VoiceOver are manual (`docs/reviews/T6.2-accessibility.md`).

### 7.2 Routes

| Route | Purpose |
| ----- | ------- |
| `/` | Landing: what Read AI is, links to "Take a test" and "Open the portal" |
| `/start` | Name, consent, captcha |
| `/tests` | Choose one of 4 tests |
| `/assessment?testId={id}` | Recording and the 3 reading parts |
| `/assessment/completed?resultId={id}` | Scores, feedback, display name + code, portal link |
| `/portal` | Active, Completed, Needs review; search; CSV |
| `/portal/results/{id}` | Details, review history, review form |
| `/privacy` | Privacy notice |
| `/admin` | Admin login and moderation |

### 7.3 API Endpoints

| Endpoint | Method | Description |
| -------- | ------ | ----------- |
| `/api/session/start` | POST | Create or resume participant (captcha, consent) |
| `/api/attempts` | POST | Submit audio for a step |
| `/api/results/:id/finalize` | POST | Idempotent finalize and final mismatch check |
| `/api/portal/sessions?status=` | GET | Active, completed or needs-review lists |
| `/api/results/:id` | GET | Result details |
| `/api/results/:id/reviews` | POST | Submit a review (captcha) |
| `/api/results/:id` | DELETE | Delete own result (matching browser) |
| `/api/export/attempts.csv` | GET | Attempts report |
| `/api/export/results.csv` | GET | Final results report |
| `/api/admin/*` | various | Hide, delete, revert, trust, usage, kill switch |

---

## 8. Security, Privacy and Restrictions

### 8.1 LGPD Compliance

- Legal basis: consent, recorded with timestamp.
- Data minimisation: display name and code only; no audio; IP stored only as a salted hash.
- Retention: 90 days, automatic deletion; deletion on request.
- Transparency: privacy notice naming Gabriela as responsible, with a contact email.
- Third parties receive no names: Deepgram and Azure receive audio only; Gemini and LangSmith receive ids, transcripts and scores.

### 8.2 Restrictions (summary)

| Restriction | Value |
| ----------- | ----- |
| Age | 18+ via consent gate |
| Tests per IP per day | 3 |
| Recording | max 2 minutes, 10 MB |
| Reviews per IP per day | 20 |
| Names | 2-40 letters, blocked-word filter |
| Scores in reviews | 0-100; WCPM 0-300 |
| Notes | max 500 characters, plain text |
| Daily speech budget | 80 minutes |
| Retention | 90 days |

### 8.3 Security Measures

- HTTPS only; HSTS; Content-Security-Policy with a per-request nonce, so no injected inline script or event handler runs (`script-src 'self' 'nonce-…' https://challenges.cloudflare.com blob:`; `object-src 'none'`, `frame-ancestors 'none'`); on every response also `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` and `Permissions-Policy: microphone=(self), camera=(), geolocation=(), payment=(), usb=()` (T6.4); output escaping.
- Admin: password hash (PBKDF2-SHA256, 100,000 iterations, the Workers limit; see `docs/DECISIONS.md`), HTTP-only secure `SameSite=Strict` cookie for 12 hours, logout. Login: one message for a wrong email or password, the same work for both; 5 failures per IP in 15 minutes, then 429 until the window ends. CSRF: the strict cookie plus an origin check on every admin request that changes something.
- Secrets in Worker environment variables, never in the client.
- No direct database access from the client.

---

## 9. Testing Strategy

### 9.1 Approach

- **Unit (Vitest):** metric calculations, mismatch rules, display-name and code generation, validation, idempotent finalize.
- **Integration:** mocked Deepgram, Azure and Gemini responses; Azure chunking and averaging.
- **End-to-end (Playwright):** full test flow with recorded fixture audio; review, revert and delete flows.
- **Abuse tests:** rate limits, captcha bypass attempts, oversized audio, script injection in names and notes.
- **Manual:** Chrome, Edge, Firefox, Safari and a Chromebook; several microphones and accents.
- **Load (k6, `load/read-ai.js`):** 20 participants taking test 1 at once with the stub scorer (local preview), P95 attempt under 2 s; 100 portal viewers on staging, P95 page under 1.5 s; no errors. Results on 18 November 2026: attempt P95 378 ms, portal P95 183 ms, 0 errors (T6.5).
- **Calibration:** run seeded and dry-run data to tune mismatch limits and thresholds. `npm run calibrate` replays the stored attempts of finished results through the pass rule and finalize under the current and candidate values, and reports flag and pass rates per test, first-attempt percentiles and a sweep of the mismatch limits (T6.7).

### 9.2 Acceptance Criteria

- A participant completes each of the 4 tests on production.
- Both scorers return results for every attempt, or a logged provider error.
- Flagged results appear in Needs review with reasons; a review updates the final score and can be reverted.
- Reload of the results page never errors.
- All restrictions in 8.2 are enforced server-side.
- No audio persisted; no names in LangSmith traces.

---

## 10. Technical Roadmap

### 10.1 Sprint Plan (12 weeks)

| Sprint | Weeks | Deliverables |
| ------ | ----- | ------------ |
| 1 · Setup and data model | 1-2 | Cloudflare environments (local, staging, production); D1 schema + migrations; seed 4 tests; Turnstile and rate limits; consent page and privacy notice; LangSmith project; Azure long-audio spike |
| 2 · Participant flow | 3-4 | Name + code entry; test picker; WAV recording; reading steps; word highlighting and acknowledgment; KV session state |
| **Gate A** | | A participant finishes a full test on staging |
| 3 · Scoring pipeline | 5-6 | Parallel Deepgram + Azure; WCPM, accuracy, fluency, completeness; Gemini feedback; idempotent finalize; provider-error handling and retry |
| 4 · Public portal and review | 7-8 | Portal tabs, search, details view, CSV; mismatch check; signed reviews, audit log and revert; admin moderation and kill switch |
| **Gate B** | | Feature complete; final 4 stories loaded |
| 5 · QA and calibration | 9-10 | Browser and microphone tests; abuse and load tests; LGPD review; dry run; tune mismatch limits and prompts |
| 6 · Launch and handover | 11-12 | Public launch with seeded demo results; budget cap live; AI-vs-trusted-review accuracy report |
| **Gate C** | | MVP sign-off |

---

## 11. Infrastructure Cost Analysis

**Assumptions:** 50 users a month, 2 tests each, about 3 audio minutes per test with retries (300 minutes, 5 hours). A test is read once in 3 parts: about 1 minute at pass pace, under 2 minutes at 70 WCPM. Prices to recheck on vendor pricing pages before launch.

| Service | Usage | Monthly cost |
| ------- | ----- | ------------ |
| Azure AI Speech pronunciation assessment | about 5 hours; first 5 free, then about $1.32 per hour | about $0 |
| Deepgram Nova-3 | 300 minutes at $0.0043 | about $1.30 |
| Gemini 3.5 Flash-Lite (paid) | about 1,000 calls (2 an attempt, about 5 attempts a test) at $0.30 / $2.50 per million input / output tokens | about $0.40 measured (about $1.50 at 900 / 500 tokens a call) |
| LangSmith Developer | about 1,000 traces of 5,000 free | $0 |
| Cloudflare Workers, D1, KV, Turnstile | within free limits | $0 |
| **Total** | | **about $2** |

**Worst case:** the 80-minute daily budget caps a fully used month at about 2,400 minutes, roughly $60 (Azure about $50, Deepgram about $10, Gemini about $2).

For comparison, the ReadAssist design with SpeechAce Premium would cost about $130 a month at the same volume.

**MVP2:** an own domain adds about $10-15 a year (TR-18).

---

## 12. Future Enhancements

- Own domain (MVP2): DNS, redirects, email on the domain and edge security (TR-18; `task-breakdown.md` E7).
- Choose a single scorer after enough trusted-review data.
- Phoneme-level feedback using Azure phoneme scores.
- Text-to-speech pronunciation models for highlighted words.
- Participant history across tests; more stories per level.
- Reviewer accounts for professors, replacing name-signed reviews.
- Analytics dashboard for AI-vs-human agreement.

---

## 13. Appendices

### 13.1 Technical Glossary

| Term | Definition |
| ---- | ---------- |
| **Attempt** | One recording of one step, scored by both engines |
| **Step** | One of the 3 parts of the story |
| **Coach DG / Coach AZ** | Feedback generated from the Deepgram / Azure result |
| **Best-of metrics** | The higher of the two scorers' values for WCPM, accuracy and fluency |
| **Read in full** | Either scorer shows the whole text was read: Azure completeness ≥ 80 or Deepgram similarity ≥ 0.8 |
| **Mismatch flag** | A rule in TR-09 that fired for an attempt or result |
| **Agreement score** | 0-100 measure of how closely the two scorers agree |
| **Provider error** | A scorer that failed after one retry; not a mismatch |
| **Review event** | One stored review with old and new values |
| **Trusted review** | A review by the admin or a trusted reviewer name |
| **Idempotent finalize** | Finalize that returns the same result on repeat calls |
| **D1 / KV** | Cloudflare's SQLite database / key-value store |
| **Turnstile** | Cloudflare's captcha |

### 13.2 External Documentation

1. Read AI Business Requirements Document (BRD) v1.0, October 12, 2026
2. [Deepgram API documentation](https://developers.deepgram.com)
3. [Azure AI Speech pronunciation assessment](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-pronunciation-assessment)
4. [Azure AI Speech pricing](https://azure.microsoft.com/pricing/details/cognitive-services/speech-services/)
5. [Gemini API documentation](https://ai.google.dev/gemini-api/docs)
6. [Cloudflare developer documentation](https://developers.cloudflare.com)
7. [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/)
8. [LangSmith documentation](https://docs.smith.langchain.com/)

### 13.3 Revision History

| Version | Date | Author | Changes |
| ------- | ---- | ------ | ------- |
| 1.24 | November 18, 2026 | Gabriela | §4.12: `Deepgram Fluency` in the attempts CSV; the AI vs trusted-review accuracy report (T6.9). |
| 1.23 | November 18, 2026 | Gabriela | §4.11: the admin console sends a test alert (T6.8; launch runbook `docs/reviews/T6.8-launch.md`). |
| 1.22 | November 18, 2026 | Gabriela | §9.1: calibration by replaying stored attempts (T6.7; `docs/reviews/T6.7-calibration.md`). |
| 1.21 | November 18, 2026 | Gabriela | §9: load test results (T6.5; `docs/reviews/T6.5-load-test.md`). |
| 1.20 | November 18, 2026 | Gabriela | §3: audio capture resamples from any context rate, including 8 kHz Bluetooth headsets (T6.3; `docs/reviews/T6.3-browser-matrix.md`). |
| 1.19 | November 18, 2026 | Gabriela | §7.1: accessibility checks (T6.2; `docs/reviews/T6.2-accessibility.md`). |
| 1.18 | November 18, 2026 | Gabriela | §4.14: the privacy notice covers reviewers, and retention runs from the first start (T6.6; `docs/reviews/T6.6-lgpd-review.md`). |
| 1.17 | November 18, 2026 | Gabriela | §8.3: security headers on every response (T6.4; review in `docs/reviews/T6.4-security-review.md`). |
| 1.16 | November 18, 2026 | Gabriela | §4.6: test 4, sentence 5 says "a single dimension" instead of "one dimension" (a number word; 115 words); content rules as checked by the seed test (T6.1). |
| 1.15 | November 16, 2026 | Gabriela | §4.10, §4.11: admin console as built: one actions endpoint, hide per participant, trust through a review, kill switch in D1 only, start page shows the pause (T5.3). |
| 1.14 | November 16, 2026 | Gabriela | §4.10: review checks, concurrency and reviewer name as built; §4.15, §8.3: the Content-Security-Policy (T5.1). |
| 1.13 | November 16, 2026 | Gabriela | §4.3, §8.3: admin login, sessions, throttle and origin check as built; MVP2 cookie note (T5.2). |
| 1.12 | November 16, 2026 | Gabriela | §4.8: the eight demo results and how they are seeded; §4.14 retention skips them (T4.4). |
| 1.11 | November 12, 2026 | Gabriela | §4.12: CSV columns, filters, encoding and formula protection (T4.3). |
| 1.10 | November 12, 2026 | Gabriela | §4.8, §5: `test_results.started_at` (migration 0003); Active means activity in the last hour; Completed opens first (T4.1). |
| 1.9 | November 12, 2026 | Gabriela | §4.2, §4.6, §11: the story is read in 3 parts, each once (replaces progressive reading plus two full-story reads); silent recordings count as an attempt; reading times, cost assumption (about 3 audio minutes a test, about $2 a month), routes and glossary updated. `step_type` gains `part`; `paragraph_read_number` stays null for new rows. |
| 1.8 | November 9, 2026 | Gabriela | §3.3, §12: pass rule adds the read-in-full check (Azure completeness ≥ 80 or Deepgram similarity ≥ 0.8). |
| 1.7 | November 8, 2026 | Gabriela | §3.3, §5: `test_results` created at test start; `session_id` on `test_results` and `attempts` (T3.7). |
| 1.6 | November 8, 2026 | Gabriela | §3, §6.3, §11: Gemini 3.5 Flash-Lite replaces 2.5 Flash Lite (no longer available to new API users); measured tokens and cost (T3.5). |
| 1.5 | November 8, 2026 | Gabriela | §6.1: Deepgram calls send `mip_opt_out=true`, so audio is not kept for model training (T3.2). |
| 1.4 | November 5, 2026 | Gabriela | §4.18 TR-18 Own domain (MVP2); §11 domain cost; §12 entry. |
| 1.3 | November 4, 2026 | Gabriela | §4.12, §4.15: kill switch read from D1 only; Workers rate limiter instead of a WAF rule (T1.4). |
| 1.2 | November 3, 2026 | Gabriela | §6.4: prompt tags per environment and one tracing project per environment (T0.6). |
| 1.1 | November 3, 2026 | Gabriela | §6.2: long-audio approach decided by the T0.5 spike (sentence-boundary chunks of at most 25 s; 30-second hard limit; fluency bias; WebSocket rejected). |
| 1.0 | October 12, 2026 | Gabriela | Read AI TRD created from the ReadAssist AI TRD v4.2: public access, captcha and rate limits, admin login, name + code identity, 4 graded tests with texts, Azure pronunciation assessment replacing SpeechAce, WAV recording, mismatch detection, public review with audit and revert, LGPD privacy, new schema, 12-week sprint plan, updated costs. |
