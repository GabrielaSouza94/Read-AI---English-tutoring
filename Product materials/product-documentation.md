# Read AI - Technical Documentation

## Project Overview

**Read AI** is a public web platform that assesses English reading fluency. A participant reads a short story aloud; two speech engines score every attempt, an LLM writes feedback, and a public professor portal shows the results, flags disagreements between the engines and lets any visitor review them.

It is a portfolio project by Gabriela, built on the design of the ReadAssist AI reading-fluency PoC.

### Key Capabilities

- **Public access** - no login to take a test or open the professor portal; one hidden admin login.
- **Name + code tracking** - participants enter a name or nickname and get a 4-character code (for example "Ana S. · K7Q2").
- **Four graded tests** - original stories at CEFR A2, B1, B2 and C1.
- **Reading in parts** - the story is split into 3 parts of about a third each, read one after the other, each once.
- **Dual scoring** - every attempt is scored by Deepgram and by Azure AI Speech pronunciation assessment in parallel.
- **AI feedback** - Gemini 3.5 Flash-Lite feedback per scorer, with prompts managed in LangSmith.
- **Word-level feedback** - problem words are highlighted and must be acknowledged before a retry.
- **Mismatch detection** - disagreements between the engines flag a result for review.
- **Public review with audit** - any visitor can review; every review is signed, logged and revertible.
- **Privacy by design (LGPD)** - adults only, name only, no audio storage, 90-day deletion.

---

## System Architecture

### High-Level Architecture Diagram

```mermaid
flowchart TB
    subgraph CLIENT["Client Layer (public)"]
        PART["Participant app"]
        PORTAL["Professor portal"]
        ADMIN["Admin page (login)"]
    end

    subgraph EDGE["Cloudflare"]
        TURN["Turnstile captcha"]
        WORKER["Worker<br/>React Router 7 SSR + API"]
        D1["D1 (SQLite)"]
        KV["KV (sessions, counters)"]
        WAF["Rate limiting"]
    end

    subgraph APIS["External APIs"]
        DG["Deepgram Nova-3"]
        AZ["Azure AI Speech<br/>pronunciation assessment"]
        GEM["Gemini 3.5 Flash-Lite"]
    end

    subgraph OBS["Observability"]
        LS["LangSmith"]
    end

    PART --> TURN --> WAF --> WORKER
    PORTAL --> WAF
    ADMIN --> WAF
    WORKER --> DG
    WORKER --> AZ
    WORKER --> GEM
    WORKER --> D1
    WORKER --> KV
    WORKER --> LS
```

### Technology Stack

| Layer | Technology | Purpose |
| ----- | ---------- | ------- |
| **Frontend** | React + React Router 7 | UI framework with SSR |
| **Styling** | Tailwind CSS 4 | Utility-first CSS |
| **Backend** | Cloudflare Workers | Serverless edge compute |
| **Database** | Cloudflare D1 (SQLite) + Drizzle ORM | Persistent data |
| **Session Store** | Cloudflare KV | Session state and rate-limit counters |
| **Bot protection** | Cloudflare Turnstile | Captcha |
| **Scorer 1** | Deepgram Nova-3 | Transcript and word confidence |
| **Scorer 2** | Azure AI Speech | Pronunciation assessment against the story text |
| **LLM** | Gemini 3.5 Flash-Lite | Feedback generation |
| **Observability** | LangSmith | Tracing and prompt management |

---

## Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    tests ||--o{ sentences : contains
    participants ||--o{ attempts : makes
    participants ||--o{ test_results : owns
    tests ||--o{ attempts : has
    tests ||--o{ test_results : has
    attempts ||--|| attempt_stt : raw
    attempts ||--o{ attempt_step : contains
    test_results ||--o{ test_step_result : contains
    test_results ||--o{ review_events : reviewed_by
```

### Table Descriptions

| Table | Purpose |
| ----- | ------- |
| `tests` | The 4 reading tests: level, thresholds, retry limit, mismatch limits |
| `sentences` | Sentences of each test, ordered by `sequence_number` |
| `participants` | Display name, code, browser id, consent time, IP hash, hidden flag, delete date |
| `attempts` | One scored recording per step, with metrics from both engines |
| `attempt_step` | Per-sentence detail: skipped, added and highlighted words |
| `attempt_stt` | Raw responses from Deepgram, Azure and Gemini |
| `test_results` | Final result per participant and test: AI scores, final scores, review status, flags |
| `test_step_result` | Aggregated per-step metrics for the details view |
| `review_events` | Every review: reviewer name, trusted flag, old and new values, revert time |
| `admins` | Admin login |
| `usage_daily` | Daily speech minutes, tests started, pause flag |

Full column lists are in the Technical Requirements Document, section 5.

---

## Data Flow Diagrams

### Submit Attempt Flow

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

    P->>B: Record and read aloud
    B->>B: Encode 16 kHz mono WAV
    B->>W: POST /api/attempts
    W->>KV: Check budget and rate limits
    par Parallel scoring
        W->>DG: Audio
        DG-->>W: Transcript + confidence
    and
        W->>AZ: Audio + reference text
        AZ-->>W: Accuracy, fluency, completeness, word errors
    end
    W->>W: Metrics, pass/fail, mismatch flags
    W->>LS: Pull prompt
    W->>G: Feedback per scorer
    G-->>W: Feedback + words to highlight
    W->>LS: Log traces (ids only)
    W->>DB: Save attempt, steps, raw responses
    W->>KV: Update session
    W-->>B: Pass, highlighted words, feedback
    Note over W: Audio discarded
```

### Reading Flow

```mermaid
flowchart TB
    START([Pick a test]) --> S1["Part 1: first third"]
    S1 --> AI1{Scored: pass?}
    AI1 -->|Pass or limit reached| S2["Part 2: second third"]
    AI1 -->|Below threshold| HL1["Highlight words, acknowledge, retry"]
    HL1 --> AI1
    S2 --> S3["Part 3: last third"]
    S3 --> FIN([Finalize + final mismatch check])
```

`buildSteps()` in `app/lib/steps.ts`: part k ends at sentence round(k × n / 3), so 5 sentences give 2 + 1 + 2, 6 give 2 + 2 + 2 and 7 give 2 + 3 + 2. Each part's own text is scored; the same rules (thresholds, read in full, retries) apply to every part. A recording with no speech fails and counts as one attempt. `step_type` is `part` for new rows (`progressive` and `full_story` remain on rows saved before 12 November 2026); `paragraph_read_number` is null.

### Mismatch and Review Flow

```mermaid
flowchart LR
    A["Attempt scored by Deepgram and Azure"] --> B{Disagree beyond limits?}
    B -->|No| C["AI score stands<br/>status: auto"]
    B -->|Yes| D["Flag with reasons"]
    D --> E["Finalize: status needs_review"]
    E --> F["Any visitor reviews<br/>(name + captcha)"]
    F --> G["review_events row<br/>final score = latest review"]
    G --> H{Admin check}
    H -->|Bad review| I["Revert: final score recomputed"]
    H -->|Known professor| J["Mark trusted<br/>counts in accuracy report"]
```

### Word Highlighting Flow

```mermaid
flowchart TB
    AUDIO["Audio submitted"] --> STT
    subgraph STT["Scoring"]
        DG["Deepgram: words with confidence < 0.75"]
        AZ["Azure: words with Mispronunciation / Omission, or accuracy < 70"]
    end
    STT --> LLM["Gemini: listOfWordsToHighlight"]
    LLM --> CHECK{Passed?}
    CHECK -->|Yes| NEXT["Next step"]
    CHECK -->|No| UI["Highlight words, play instruction,<br/>disable record button"]
    UI --> ACK["Participant clicks each word"]
    ACK --> ENABLE["Record button enabled, retry"]
```

---

## Metrics Calculation

### Deepgram

```typescript
const meanConfidence = mean(words.map(w => w.confidence)); // kept unrounded
const accuracy = Math.round(meanConfidence * 100);
const correct = words.filter(w => w.confidence >= 0.75).length;
const speechSeconds = words.at(-1).end - words[0].start; // first word to last word
const wcpm = Math.round(correct / speechSeconds * 60);
// similarity = 1 - word edit distance / reference word count, floored at 0
const fluency = Math.round(meanConfidence * meanConfidence * similarity * 100);
```

`deepgramMetrics()` and `wordSimilarity()` in `app/lib/deepgram.ts` and `app/lib/align.ts`. With no words heard, every score is 0. Deepgram tends to hear a mispronounced word as the right one, so mispronunciations come from Azure.

### Azure

```typescript
const pa = response.NBest[0].PronunciationAssessment;
const accuracy = pa.AccuracyScore;
const fluency = pa.FluencyScore;
const completeness = pa.CompletenessScore;
const correct = response.NBest[0].Words.filter(w => w.PronunciationAssessment.ErrorType === 'None').length;
const wcpm = Math.round(correct / speechSeconds * 60); // speechSeconds from word offsets
```

Steps longer than 25 seconds are split in the pauses between sentences, using Deepgram word timings, into chunks of at most 25 seconds; chunk scores are averaged weighted by word count (`planChunks()` and `combineChunkResults()` in `app/lib/azure-chunks.ts`). See `docs/spikes/T0.5-azure-long-audio.md`. If Deepgram failed, the cuts assume an even reading pace. `scoreWithAzure()` in `app/lib/azure-score.ts` runs the chunks in parallel; one chunk failing after its retry makes the Azure score a provider error. `azureMetrics()` measures speech from the first spoken word to the end of the last, ignoring omitted words (Azure gives them no offset), and counts omissions, insertions and mispronunciations.

### Problem Words

Each scorer's words are aligned with the step's text (lower case, punctuation stripped, contractions kept) to list skipped, added and misread words. Azure uses its own Omission and Insertion labels. A homophone ("four" for "For") is misread, not skipped. Candidate words are the union of Deepgram confidence below 0.75 and Azure Mispronunciation, Omission or word accuracy below 70: a word fails if either scorer flags it. The list is by text position, deduplicated, in text order (`candidateWords()` in `app/lib/problem-words.ts`).

### Best-of Metrics and Pass Rule

```typescript
const best = {
  wcpm: Math.max(dg.wcpm ?? 0, az.wcpm ?? 0),
  accuracy: Math.max(dg.accuracy ?? 0, az.accuracy ?? 0),
  fluency: Math.max(dg.fluency ?? 0, az.fluency ?? 0),
};
// Read in full: either scorer shows the whole text was read (starting limits, calibrated in T6.7).
const readInFull = (az && az.completeness >= 80) || (dg && dg.similarity >= 0.8);
const passed = readInFull
  && best.wcpm >= test.fluencyThreshold
  && best.accuracy >= test.accuracyThreshold
  && best.fluency >= test.fluencyScoreThreshold;
```

`decideAttempt()` in `app/lib/pass-rule.ts`. If one scorer failed, the other's scores are used and `provider_error` names the failed one. Each metric's best is taken separately, so on its own best-of lets one scorer's blind spot cover the other: on the skipped-sentence fixtures, Deepgram's accuracy (which ignores missing words) and Azure's fluency (which judges only what was read) clear every threshold. The read-in-full check fails them. It accepts either scorer's evidence, so a slow reader whom Azure cuts off at long pauses still counts as complete when Deepgram heard every word. The attempt, one `attempt_step` row per sentence (skipped, added and highlighted words of that sentence) and the raw responses in `attempt_stt` are written in one D1 batch (`saveAttempt()` in `app/lib/attempt-store.ts`).

### Mismatch Rules (starting limits)

| Flag | Rule |
| ---- | ---- |
| `accuracy_gap` | Accuracy differs by more than 15 points |
| `wcpm_gap` | WCPM differs by more than 25% |
| `verdict_split` | One scorer passes, the other fails |
| `unreliable_input` | Azure completeness < 80 or Deepgram mean confidence < 0.6 (from whichever scorer answered) |

A flag fires only over its limit (a 15-point gap does not raise `accuracy_gap`). The gap and split flags need both scorers, so a provider error raises none.

### Finalize

`POST /api/results/:id/finalize` (`finalizeResult()` in `app/lib/finalize.ts`) runs once the last step is done. The `test_results` row was created when the test started, with a `session_id` that the run's attempts also carry.

- `test_step_result`: one row per step, the averages of its attempts per scorer (`sentence_id` is the step's last sentence; full reads keep their read number).
- AI scores: per scorer, the mean of the step averages; then best-of per metric.
- Final check: the mismatch rules on those means; `flag_reasons` is every step flag and final flag; any reason sets `needs_review`, otherwise `auto`.
- `agreement_score` = 100 − mean normalised gap (WCPM as a share of the larger, accuracy and fluency in points out of 100); identical scorers give 100.
- Idempotent: the writes apply only while `finalized_at` is null, in one batch, so a repeat or concurrent call returns the stored result.

### Final Score

The final score is the latest non-reverted review; with no review it is the AI best-of score.

---

## Routes and API

### Pages

| Route | Description |
| ----- | ----------- |
| `/` | Landing page |
| `/start` | Name, consent, captcha |
| `/tests` | Test picker |
| `/assessment?testId={id}` | Reading interface |
| `/assessment/completed?resultId={id}` | Results, code, portal link; calls finalize, so a reload shows the same result |
| `/portal?tab=active\|completed\|needs-review&q=&test=&group=&page=` | Professor portal lists (`listPortal()` in `app/lib/portal.ts`): Active = not finalized, activity in the last hour, best scores so far; Completed = final scores, newest first; Needs review = oldest first, with a count badge. Search by part of a display name or exact code; filters by test and group code; hidden participants never shown; 25 per page |
| `/portal/results/{id}` | Result details (`getResultDetails()` in `app/lib/result-details.ts`): final and AI scores, flags, both coaches' feedback, per-part metrics side by side, words, each part's last transcripts (Azure's from its saved `DisplayText`), words with most trouble, review history; "Delete my result" for the participant's own browser. 404 for unknown, hidden or unfinished results |
| `/privacy` | Privacy notice |
| `/admin` | Admin login (email and password); once signed in, the admin page with Log out. Not linked from the site; `noindex` |

### API Endpoints

| Endpoint | Method | Description |
| -------- | ------ | ----------- |
| `/api/session/start` | POST | Create or resume participant |
| `/api/attempts` | POST | Submit audio for a step: scored by Deepgram and Azure, feedback, pass rule, saved (`pipelineScorer()` in `app/lib/score-attempt.ts`) |
| `/api/results/:id/finalize` | POST | Idempotent finalize |
| `/api/portal/sessions?status=active\|completed\|needs_review` | GET | Portal lists |
| `/api/results/:id` | GET | Result details |
| `/api/results/:id/reviews` | POST | Submit a review (`submitReview()` in `app/lib/reviews.ts`): `reviewerName`, `finalWcpm` (0-300), `finalAccuracy`, `finalFluency` (0-100), `note` (≤ 500), `expectedReviewCount`, `turnstileToken`. 201 with the review and new final scores; 400 with field errors; 403 captcha; 404; 409 `STALE_REVIEW` with `latest`; 429 after 20 a day per IP |
| `/api/results/:id` | DELETE | Delete own result |
| `/api/export/attempts.csv?test=&group=` | GET | Attempts CSV (`attemptRows()` in `app/lib/exports.ts`) |
| `/api/export/results.csv?test=&group=` | GET | Results CSV (`resultRows()`); both UTF-8 with BOM, CRLF, formula cells prefixed with `'` (`app/lib/csv.ts`) |
| `/api/admin/login` | POST | `{ email, password }` → 204 with the `admin_session` cookie; 401 wrong email or password; 429 after 5 failures per IP in 15 minutes |
| `/api/admin/logout` | POST | Ends the session, clears the cookie; 204 |
| `/api/admin/session` | GET | `{ email }` of the signed-in admin |
| `/api/admin/overview` | GET | Usage today and this month against the cap, kill switch state, latest 50 results (hidden included) and reviews (`adminOverview()` in `app/lib/admin.ts`) |
| `/api/admin/actions` | POST | `{ action, id }`: `hide`, `unhide`, `delete` (result id); `revert`, `trust`, `untrust` (review id); `pause`, `resume`, `test-alert` (sends a test alert email, at most one every 10 minutes). 200 `{ outcome: "done" \| "unchanged" }`, 400, 404. Each change audited once |
| `/api/admin/*` | various | Every admin route needs a session (401 otherwise) and same-origin requests for changes (403), checked by `adminGate()` in `app/lib/admin-auth.ts` before routing |
| `/api/health` | GET | Database, storage and configuration status; 200 or 503 |
| `/api/debug/error`, `/api/debug/alert` | GET | Staging and local only: force an error, send a test alert (404 in production) |
| `/api/debug/prompt` | GET | Staging and local only: pull the feedback prompt and render it with a fixture (404 in production) |
| `/api/debug/score` | POST | Staging and local only: score a WAV with the live Deepgram and Azure, save nothing; used by the nightly check (404 in production) |

---

## External Service Integrations

### Deepgram

- `https://api.deepgram.com/v1/listen` with `model=nova-3`, `language=en-US`, `smart_format=true`, `mip_opt_out=true` (audio not kept for model training).

### Azure AI Speech

- `https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US`
- `Pronunciation-Assessment` header: `ReferenceText`, `GradingSystem: HundredMark`, `Granularity: Word`, `Dimension: Comprehensive`, `EnableMiscue: true`.
- WAV PCM 16 kHz mono, at most 30 seconds per request. Longer audio returns 200 but is only partly scored, so `assessPronunciation()` refuses it.

### Gemini

- `gemini-3.5-flash-lite`, paid tier; two calls per attempt (one per scorer).

**Input:**

```typescript
{
  scorer: 'deepgram' | 'azure',
  result: { wcpm, accuracy, fluency, completeness?, transcript, problemWords },
  expectedSentences: [{ id, content, sequenceNumber }],
  thresholds: { wcpm, accuracy, fluency }
}
```

**Output:**

```typescript
{
  listOfWordsToHighlight: string[],
  feedback: string,
  wordsSkipped: string[],
  wordsAdded: string[]
}
```

- `generateFeedback()` in `app/lib/feedback.ts`: both calls in parallel, 15-second timeout and one retry each. Output is checked against the schema (`validateFeedbackOutput()`); invalid output or a failed call falls back to the T3.4 candidate words and a generic encouraging message, so an attempt never fails because of feedback.
- Highlighted words are kept only if they are in the text, once each, at most 8. Skipped and added words come from the T3.4 alignment, not from the model, whose lists vary between runs.
- `npm run feedback:check` runs fixture attempts through the real prompt, Gemini and tracing and writes the samples to `docs/reviews/T3.5-feedback-samples.md`. On the free tier (15 requests a minute) add `-- --pause 9000`.

### LangSmith

- Prompt pulled from Prompt Hub at runtime and kept 5 minutes in memory; the last copy is also kept in KV (`prompt:{id}`). If a pull fails, the last copy is used, then the KV copy, then the prompt bundled in `app/lib/prompts.ts` (`getFeedbackPrompt()` in `app/lib/prompt-cache.ts`).
- Every Gemini call is traced (`POST /runs`) with attempt, participant and test ids, step, scorer, prompt commit and model, never the display name. Traces are sent in the background; a failed trace never changes the feedback.
- Prompt `read-ai-feedback`: local pulls the latest commit, staging and production the `staging` and `production` tags. Mustache variables: `scorer`, `reference_text`, `transcript`, `scores`, `thresholds`, `candidate_words` (`feedbackVariables()` in `app/lib/prompts.ts`).

### Cloudflare Turnstile

- On `/start` and on the review form; verified server-side.

---

## Audio Recording

**Technology:** Web Audio API with an AudioWorklet capturing PCM, encoded to WAV in the browser.

```typescript
{
  sampleRate: 16000,
  channels: 1,
  format: 'audio/wav',
  echoCancellation: true,
  noiseSuppression: true,
  maxDurationSeconds: 120,
  maxBytes: 10 * 1024 * 1024
}
```

WAV is used because Azure's REST endpoint does not accept WebM, and Deepgram accepts WAV.

**Capture:** an AudioWorklet copies the microphone samples at the browser's rate (usually 44.1 or 48 kHz), and the page averages them down to 16 kHz before encoding (`app/lib/audio-level.ts`, `app/lib/wav.ts`). Below 16 kHz (a Bluetooth headset in hands-free mode can run the context at 8 kHz) it interpolates up instead, so the WAV keeps the recording's real length (T6.3). Audio stays in memory until it is sent.

**Microphone check:** before the first recording of a visit, the participant speaks for 3 seconds. The check passes when at least 300 ms of that time is louder than -40 dBFS (a quiet room is around -60 dBFS). A passed check is remembered for the browser tab.

### Recording State Machine

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Requesting: Click Record
    Requesting --> Recording: Permission granted
    Requesting --> Error: Permission denied
    Recording --> Encoding: Stop or 2-minute limit
    Encoding --> Ready: WAV ready
    Ready --> Uploading: Submit
    Ready --> Idle: Re-record
    Uploading --> Idle: Result shown
    Error --> Idle: Dismiss
```

---

## Session State Management

### KV Keys

| Key | Value | TTL |
| --- | ----- | --- |
| `session:{participantId}:{testId}` | Current step, attempt number, best metrics, highlighted words | 1 hour |
| `tests:{ipHash}:{date}` | Tests started today | 24 hours |
| `reviews:{ipHash}:{date}` | Reviews saved today | 24 hours |
| `paused` | Kill-switch state | none |

### Session Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Created: Start (consent + captcha)
    Created --> InProgress: First attempt
    InProgress --> InProgress: Retry or next step
    InProgress --> Completed: Part 3 done
    Completed --> Finalized: Idempotent finalize
    Finalized --> NeedsReview: Mismatch flags
    Finalized --> Auto: No flags
    NeedsReview --> Reviewed: Review saved
    Reviewed --> NeedsReview: All reviews reverted
    Finalized --> [*]: Deleted after 90 days
```

---

## Privacy and LGPD Compliance

### Data Minimisation

- Only a display name (first name + last initial) and a code identify a participant.
- Audio is discarded right after scoring and never played on the portal.
- IP addresses are stored only as salted hashes, for rate limiting and abuse review.
- Retained data: display name, code, scores, transcripts, feedback, reviews.

### Consent and Rights

- Consent gate: 18 or older, results are public; recorded with a timestamp.
- 90-day automatic deletion; "Delete my result" from the creating browser; deletion by request to the admin.
- Privacy notice at `/privacy` naming Gabriela as responsible, with a contact email.

### Third Parties

| Service | Receives |
| ------- | -------- |
| Deepgram, Azure | Audio of the attempt (not stored by Read AI) |
| Gemini, LangSmith | Ids, transcripts, scores, reference text; never names |
| Cloudflare | Hosting, database, captcha |

### Data Flow Privacy

```mermaid
flowchart LR
    subgraph INPUT["Participant input"]
        NAME["Name or nickname"]
        AUDIO["Audio recording"]
    end
    subgraph TRANSFORM["Transformation"]
        DISP["Display name + code<br/>Ana S. · K7Q2"]
        SCORE["Score and discard"]
    end
    subgraph STORED["Stored for 90 days"]
        ID["Display name + code"]
        METRICS["Scores, transcripts"]
        FEEDBACK["AI feedback, reviews"]
    end
    NAME --> DISP --> ID
    AUDIO --> SCORE --> METRICS
    SCORE --> FEEDBACK
```

---

## Restrictions

| Restriction | Value |
| ----------- | ----- |
| Age | 18+ (consent gate) |
| Tests per IP per day | 3 |
| Recording | 2 minutes, 10 MB |
| Reviews per IP per day | 20 |
| Names | 2-40 letters, blocked-word filter |
| Review values | Scores 0-100, WCPM 0-300, notes 500 characters plain text |
| Daily speech budget | 80 minutes |
| Retention | 90 days |

---

## Database Migrations

Drizzle ORM migrations in `db/migrations/`:

```bash
npm run db:migrate:local
npm run db:migrate:staging
npm run db:migrate:production
npm run db:seed:local  # 4 tests and their sentences (also :staging, :production)
npm run db:seed:demo   # the same, plus the 8 demo results (CI adds --demo on deploy)
```

---

## Environment Configuration

### Environments

| Environment | Worker | D1 | KV |
| ----------- | ------ | -- | -- |
| Local | `wrangler dev` | `local-dev` | preview namespace |
| Staging | staging Worker | `read-ai-staging-db` | staging namespace |
| Production | production Worker | `read-ai-production-db` | production namespace |

In the MVP, staging and production run on Cloudflare `workers.dev` addresses. MVP2 moves them to `staging.{domain}` and `{domain}` (TR-18).

### Environment Variables

| Variable | Description |
| -------- | ----------- |
| `DEEPGRAM_API_KEY` | Deepgram key |
| `AZURE_SPEECH_KEY` | Azure Speech key |
| `AZURE_SPEECH_REGION` | Azure region (for example `eastus`) |
| `GEMINI_API_KEY` | Gemini key |
| `GEMINI_TEMPERATURE` | LLM temperature |
| `LANGSMITH_API_KEY` | LangSmith key |
| `LANGSMITH_PROJECT` | LangSmith project name |
| `LANGSMITH_FEEDBACK_PROMPT_ID` | Prompt id in Prompt Hub |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Captcha keys |
| `IP_HASH_SALT` | Salt for IP hashing |
| `DAILY_STT_MINUTES_CAP` | Daily budget (default 80) |
| `RETENTION_DAYS` | Retention (default 90) |
| `PRIVACY_CONTACT_EMAIL` | Contact shown on the privacy notice |
| `ALERT_EMAIL` | Owner address for monitoring alerts |
| `RESEND_API_KEY` | Resend key for alert email (receives no participant data) |
| `APP_ORIGIN` | MVP2: public origin for absolute URLs, for example `https://{domain}` |
| `ALERT_FROM` | MVP2: alert sender on the domain (default `onboarding@resend.dev`) |

---

## Glossary

| Term | Definition |
| ---- | ---------- |
| **Participant** | A member of the public taking a test |
| **Display name + code** | Public identity, for example "Ana S. · K7Q2" |
| **Attempt** | One scored recording of one step |
| **Step** | One of the 3 parts of the story |
| **WCPM** | Words correct per minute |
| **Coach DG / Coach AZ** | Feedback from the Deepgram / Azure result |
| **Mismatch** | Disagreement between the two scorers beyond set limits |
| **Review event** | A stored, signed review; revertible by the admin |
| **Trusted review** | Review by the admin or a trusted reviewer; used in accuracy reporting |
| **Auto-progression** | Moving on after the retry limit regardless of pass |
| **Kill switch** | Admin control that pauses new tests |
| **D1 / KV** | Cloudflare's SQLite database / key-value store |
