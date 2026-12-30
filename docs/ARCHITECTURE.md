# Architecture and Technical Design

## 1. Overview

Waka Go helps one person (the **Buddy**) bring another (the **Rider**) to vote. It does this in three stages:

1. **Carry:** before the election, the Buddy works through a PVC checklist for their Rider.
2. **Waka:** 48 hours before polls open, and again that morning, the Buddy gets a risk briefing on the polling unit.
3. **Stay:** on election day, verified reporters tap the unit's status. Buddies get live updates, and units that open late are escalated to observers.

**Users**

- Buddies: WhatsApp, SMS or the web app.
- Riders: no phone needed, or USSD on any phone.
- Field reporters: web app or USSD.
- Coordinators, CSO situation rooms and INEC ward desks: the staff dashboard.

```mermaid
flowchart LR
  subgraph Channels
    WA[WhatsApp<br/>Twilio / Meta]
    SMS[SMS<br/>Africa's Talking]
    USSD[USSD<br/>Africa's Talking]
    PWA[Web app / PWA<br/>offline-capable]
  end
  WA & SMS & USSD --> WH[Webhooks<br/>signature checks]
  PWA --> API[Express API<br/>zod validation, JWT auth]
  WH --> Q[(Redis + BullMQ queues)]
  API --> DB[(PostgreSQL)]
  Q --> W[Worker]
  W --> NE[Nudge engine<br/>LLM → guardrails → template]
  NE --> LLM[Gemini → Groq]
  W --> RISK[Risk model<br/>logistic, explained]
  W --> ESC[Escalation check]
  ESC --> H[Human review:<br/>INEC ward desk,<br/>CSO situation room]
  W --> WA & SMS
  API --> STAFF[Staff dashboard]
  STAFF --> H
```

## 2. Components

| Component | Responsibility | Tech | Code |
|---|---|---|---|
| Web app (PWA) | Buddy sign-up and checklist, Gap Map, ward and unit pages, reporter tracker, staff dashboard. Works offline and queues taps. | React 19, Vite, Leaflet, Workbox | `frontend/` |
| API | Auth (OTP + JWT), Buddies, Riders, public data, tracker, admin | Node 24, Express 5, TypeScript, zod, Prisma 6 | `backend/src/routes/` |
| Webhooks | WhatsApp (Twilio and Meta), Africa's Talking SMS, USSD, delivery status | HMAC signature checks, secret paths | `backend/src/routes/webhooks.ts` |
| Worker | Queues and schedules: nudges, matching, reminders, risk briefings, escalation, retention | BullMQ on Redis | `backend/src/worker.ts`, `queues/` |
| Nudge engine | Writes each message: LLM for English and Pidgin, reviewed template otherwise; guardrails | Gemini, Groq (`openai/gpt-oss-120b`) | `services/nudgeEngine.ts`, `templates.ts` |
| Risk model | Polling-unit failure forecast with top-two reasons | Logistic baseline plus additive weather and insecurity; retrainable | `services/scoring.ts`, `cli/train-risk.ts` |
| USSD | Stateless menu: voter lookup, reporter taps with PIN, Rider release code | Africa's Talking | `services/ussd.ts` |
| Translation and audio | Drafts Hausa, Yoruba and Igbo text for review; voices the audio guides | Groq, YarnGPT | `cli/translate.ts`, `cli/audio-yarngpt.ts` |
| Data store | Wards, units, per-election unit state, Buddies, Riders, nudges, escalations | PostgreSQL 16 (Neon on staging) | `backend/prisma/schema.prisma` |

## 3. Data flow

**Sign-up**

1. A Buddy signs up with phone + OTP, and accepts the data notice.
2. They add a Rider: first name, unit, PVC status, and an optional assistance need, recorded only with the Rider's consent.
3. A checklist is created and a welcome message is queued.

**Before election day**

- **Reminders.** The worker sends checklist reminders ahead of the PVC deadline.
- **Risk briefings.** At T-48h and on the morning, each Buddy gets the unit's risk score, its two main reasons, a suggested arrival time and what to bring.

**Election day**

1. A verified reporter taps the unit's status (web or USSD).
2. The status is stored for that election, with conditional writes so a stale tap cannot overwrite a newer one.
3. Every Buddy at that unit gets the template message.
4. Silence past the zone's threshold at a watched unit, or a "problem" tap, triggers an escalation: SMS and email to the INEC ward desk and the CSO situation room, retried until delivered.

**Where personal data appears**

- **Buddy phone:** stored as HMAC plus AES-GCM ciphertext; decrypted only to send.
- **Rider first name:** in the database only. It never goes to an LLM, which sees `{rider}` and gets the name filled in afterwards.
- **WhatsApp voice notes:** sent to Groq Whisper for transcription, then discarded.

**Retention.** Event-level data is deleted after 90 days. Account deletion removes the Buddy and dissolves the pairing.

## 4. Models and logic

**Nudge engine (LLM)**

- **When the LLM is used.** Only for `reminder`, `checklist` and `risk_alert` messages, and only in English and Pidgin. Welcome, election-day status and escalation messages always use reviewed templates, as do Hausa, Yoruba and Igbo.
- **Prompt.** A system prompt sets the rules: non-partisan, only the given facts, copy times exactly, at most 2 sentences (WhatsApp) or 1 (SMS), speak to the Buddy as "you", use `{rider}`.
- **Guardrails** (`validateMessage`). Output is rejected when it has:
  - a partisan term (in five languages, ignoring diacritics);
  - a link;
  - a third-person "the Buddy" or "the Rider";
  - any number or time not in the facts;
  - too many sentences or characters.
- **When output is rejected,** the reviewed template is sent instead, so the system **abstains** from the LLM and never from the message.
- **Fallback chain.** Gemini first, then Groq, then the template.
- **Caching.** Results are cached for 30 minutes per input, so 500 Buddies at one unit cost one LLM call.

**Risk model**

- A logistic baseline over: late-opening history, BVAS failures, past flooding, distance, and the ward's PVC coverage.
- Additive points for the flood forecast (weather) and insecurity.
- Every score shows its top two reasons.
- Weights are fixed per election cycle and can be refitted with `npm run risk:train`.

**Translation.** Groq drafts Hausa, Yoruba and Igbo with placeholder, blocklist and GSM-character checks. Drafts are not used in production until a reviewer signs them off.

## 5. Human oversight points

| Point | Who | What happens if no one is available |
|---|---|---|
| Reporter verification | Ward coordinator | Taps from unverified reporters are refused, so they cannot change status or trigger escalation |
| Escalations | INEC ward desk, CSO situation room | Retried until delivered. After `ESCALATION_MAX_ATTEMPTS`, Sentry raises an alert to the operators. |
| Assistance requests | Coordinator assigns a trained volunteer | The request stays open on the staff dashboard |
| Translations | Native-speaker reviewer | Unreviewed drafts are not used in production; English is used instead |
| Unmatched Riders | Coordinator | They wait in the matching queue; the coordinator can register or match them by hand |
| Message content | Team (templates); guardrails (LLM) | The template is always the fallback |

## 6. Security and privacy design

| Threat (STRIDE) | Component | Mitigation | Residual risk |
|---|---|---|---|
| Spoofing a reporter | USSD and web tracker | Verified reporters only. 6-digit PIN, async scrypt hash; pause after 5 wrong tries, lock after 10. | SIM swap of a reporter's phone |
| Spoofing a provider webhook | Webhooks | Twilio HMAC-SHA1 signature check; Africa's Talking secret path token; Meta verify token | Leaked token, until rotated |
| Tampering with unit status | Tracker | Taps only on election day, conditional writes, late syncs flagged, per-unit dedup | A malicious *verified* reporter |
| Repudiation | Staff actions | Escalation log and assistance assignments recorded | No general audit log yet |
| Information disclosure | Phone numbers, Rider data | HMAC + AES-256-GCM; Rider name never sent to an LLM; role-based staff tokens; HTTPS | Compromise of the server's secrets |
| Denial of service | OTP, API | OTP limits per phone, per IP and per day; API rate limit; queue back-pressure | Free hosting tier capacity |
| Elevation of privilege | Staff API | Role checks per route (admin, CSO, coordinator); JWT with short TTL for staff | — |
| Prompt injection | Nudge engine | Facts come from our own database; output guardrails; template fallback; tested with attack inputs | Wording that carries no numbers |

**Secrets.** Environment variables only. Production refuses to start with dev mode, placeholder keys, weak JWT secrets, unreviewed translations or insecure Redis TLS.

**Dependencies.** Versions are pinned in `package-lock.json`. CI runs type-check, tests and build on every push.

## 7. Deployment and operations

- **Local.** `docker compose up --build`, or the steps in the README. With no provider keys, every provider runs in mock mode and messages are logged instead of sent.
- **Azure (main live demo).** One Linux App Service (B1) in the hackathon's resource group, running a prebuilt package that serves both the API and the web app (`deploy/azure/`). Settings are entered privately at deploy time. It shares the database and Redis with the Render deploy, which runs migrations and handles WhatsApp webhooks. Because that database is in another region, public pages are answered from an in-process cache that refreshes in the background, and a reporter's tap clears its ward's entries at once (`backend/src/lib/microCache.ts`).
- **Staging (mirror).**
  - API: Render free tier, Docker, Ohio.
  - Database and Redis: Neon Postgres and Upstash Redis.
  - Frontend: Netlify, with a Render static site as backup.
  - Messaging: Twilio WhatsApp sandbox and Africa's Talking sandbox.
  - See `docs/deploy-render.md`.
- **Redis budget.** Upstash's free plan allows 500,000 commands a month. In December 2026 the always-on Azure worker used that up: idle BullMQ workers poll Redis, and BullMQ wakes every 10 seconds while a repeat schedule is waiting, about 650 commands a minute in our measurement. The API then crashed on start because Redis refused every command. Fixes:
  - the periodic jobs (escalation check, briefings, report cards, retention) now run on an in-process timer (`backend/src/lib/schedule.ts`) instead of BullMQ schedulers;
  - idle workers wait up to 5 minutes per poll (`WORKER_DRAIN_DELAY_S`); new jobs are still picked up at once;
  - Redis errors are logged rather than crashing the process, and rate limits let requests through if Redis is down.

  Measured idle traffic dropped from about 650 commands a minute to almost none.
- **Database budget.** Neon's free plan gives 100 compute-hours a month, and the database only sleeps after 5 minutes with no queries. In December 2026 the always-on Azure app used up the month's allowance, because its health check (`/health`, called by Azure every minute) and the escalation check (every minute) queried the database around the clock. Now, after `IDLE_AFTER_MIN` minutes (default 30) with no real API or webhook traffic, `/health` answers without touching the database or Redis (`/health?deep=1` still checks), and the frequent checks (escalation, stalled units, report cards, briefings) pause until the next real request (`backend/src/lib/activity.ts`). In a local test an idle server made no database queries at all. Daily jobs still run. **For a real election, set `IDLE_AFTER_MIN=0`** so escalation checks run whether or not anyone is using the app.
- **Offline behaviour.**
  - The web app is a PWA: it loads offline, and the reporter tracker queues taps for `/tracker/sync`.
  - USSD and SMS work with no data connection.
- **Monitoring.**
  - `/health` checks the database and Redis.
  - Sentry is optional.
  - The admin dashboard has pilot metrics, including LLM outcome counters (ok, fail, rejected, cache hit).

## 8. Scalability and sustainability

- **Measured capacity.** One API process sustains about 2,400 req/s on public unit status, and 74 USSD reporter sessions per second (`docs/load-test.md`).
- **Cost drivers.** WhatsApp template messages, SMS, and USSD sessions. LLM cost is small because of the cache.
- **Scaling.**
  - API instances scale horizontally behind a load balancer.
  - Workers scale by concurrency.
  - The send rate is capped by WhatsApp throughput (`NUDGE_RATE_PER_SEC`).
- **Scaling to more areas.** Load more states with `npm run import:inec -- --state <name>` (all 177k units are in the repo).
- **Handover.**
  - MIT and CC BY licences.
  - Mock mode means a new team can run it with no accounts.
  - Translations and templates live in JSON files that reviewers can edit.

## 9. Decisions log (ADR)

| Date | Decision | Alternatives | Reason |
|---|---|---|---|
| Nov 2026 | Peppered HMAC + AES-GCM for phones | Plain SHA-256 (as first planned) | A SHA-256 of a Nigerian phone number can be brute-forced, and we must be able to message Buddies |
| Nov 2026 | LLM only for English and Pidgin, only for non-urgent messages | LLM in all languages | No reviewed model quality for ha/yo/ig; election-day messages must not wait on an LLM |
| Nov 2026 | Reject any number not in the facts | Trust the prompt | Invented times and dates are the most harmful error (a red line in the Track 3 brief) |
| Dec 2026 | Real INEC geography plus synthetic statistics | All-synthetic units | Real codes are needed for USSD and map realism; statistics INEC doesn't publish are synthetic |
| Dec 2026 | Twilio WhatsApp sandbox | Meta Cloud API | No Meta business verification available in time; numbered-reply buttons work in the sandbox |
| Dec 2026 | Free hosting (Render, Neon, Upstash) | Paid tier | Hackathon budget; capacity was tested separately |
| Dec 2026 | Rider consent required for assistance needs | Buddy consent only | Disability-related data needs the data subject's own consent (NDPA 2023, Track 3 red line) |
