# Waka Go: developer guide

Full-cycle voter support for Nigerian elections: **Carry** (PVC readiness and Buddy matching) → **Waka** (polling unit risk forecast and Buddy alerts) → **Stay** (live tracker, nudges through the Buddy, auto-escalation, offline USSD/SMS). The Buddy is the delivery channel. AI is the intelligence layer.

```
backend/    Node.js + TypeScript API and BullMQ worker (Express 5, Prisma/PostgreSQL, Redis)
frontend/   React + Vite web app (PWA): Gap Map, Buddy app, reporter tracker, staff dashboard
docs/API.md API contract for the frontend
```

## Quick start (backend)

Requirements: Node 20+, PostgreSQL 16, Redis 7. Or use Docker Compose.

```bash
cd backend
cp .env.example .env          # defaults work locally; providers run in mock mode
npm install
npx prisma migrate deploy     # create the schema
npm run db:seed               # pilot-sized demo data and the Mama Chioma story cast
npm run dev                   # API on :4000
npm run dev:worker            # queues and schedulers (second terminal)
npm test                      # unit + end-to-end tests (needs a `wakago_test` database)
```

Data tools:
```bash
npm run import:boundaries -- --file wards.geojson --code-prop ward_code   # Gap Map ward polygons
npm run risk:train -- --csv history.csv --out risk-weights.json         # fit the risk model for a new cycle
npm run risk:train -- --synthetic 2000                                  # dry run on synthetic data
```
The training CSV has one row per polling unit per past election, with the columns `hist_late_opening_rate, bvas_failures_prior, flooded_prior, distance_km, ward_pvc_coverage_pct, opened_late`. The script reports holdout AUC against the current weights. To use the new weights, set `RISK_WEIGHTS_FILE` and restart the API and worker. The weights stay frozen until the next cycle.

CI (`.github/workflows/backend.yml`) runs the type-check, tests and build against Postgres and Redis on every push to `main` and on pull requests.

With Docker: `docker compose up --build`, then `docker compose run --rm seed` for demo data.

When no WhatsApp, Africa's Talking or Gemini keys are set, messages are **logged instead of sent** and nudges use the reviewed templates, so the whole system runs locally with no accounts. With `DEV_MODE=true` (set in `.env.example`, off by default), OTP codes come back in the API response. In production the server refuses to start with dev mode, placeholder keys or missing webhook secrets; see the checklist at the bottom of `backend/.env.example`.

Try the demo story. Africa's Talking callbacks carry a secret path token (`AT_WEBHOOK_TOKEN`); locally, with none set, any value works. Tracker taps are only accepted on election day (the seed's is 2027-02-20), so outside that day the USSD tap answers with a refusal.
```bash
# Corporal Bello (PIN 123456) taps "Voting don start" over USSD
curl -XPOST localhost:4000/webhooks/at/local/ussd -d 'sessionId=a&phoneNumber=%2B2348051234567&text=6*123456*3*1'
# a voter checks the unit over USSD (Pidgin, PU code digits only)
curl -XPOST localhost:4000/webhooks/at/local/ussd -d 'sessionId=b&phoneNumber=%2B2348031234567&text=2*041513001'
# Mama Chioma ends her pairing with the release code her Buddy gave her
curl -XPOST localhost:4000/webhooks/at/local/ussd -d 'sessionId=c&phoneNumber=%2B2348090000000&text=7*CHIOMA'
curl localhost:4000/v1/units/04-15-13-001/status
```

## Where each part of the Build Doc lives

| Build Doc | Code |
|---|---|
| §3.1 Gap Map | `services/wards.ts`, `services/scoring.ts` (readiness), `routes/public.ts` `/gapmap/*` |
| §3.2 / §6 Carry Buddy, checklist, matching | `services/buddy.ts`, `routes/buddies.ts` |
| §3.3 Accessibility, volunteer assist | `services/buddy.ts#requestAssist`, `/media`, `/admin/volunteers` |
| §4.1 / §7.1 Failure Forecast | `services/scoring.ts#scoreRisk` (logistic baseline, additive weather/insecurity, top-two factors), `services/risk.ts`, `providers/weather.ts`, retraining in `services/riskTraining.ts` + `cli/train-risk.ts` |
| §4.2 Buddy Alerts (T-48h and morning) | `services/risk.ts#sendRiskBriefings`, `worker.ts` schedules |
| §5.1 Tracker | `services/tracker.ts`, `routes/tracker.ts` |
| §5.2 Nudges through the Buddy | `services/tracker.ts#fanOutStatusChange`, `services/escalation.ts#runStalledCheck` |
| §5.3 Auto-escalation | `services/escalation.ts#runEscalationCheck` (per-zone thresholds, idempotent) |
| §7.2 Nudge Engine | `services/nudgeEngine.ts` (Gemini → Groq → template, non-partisan blocklist, length rules), `services/templates.ts` |
| §8 USSD / SMS fallback / offline queue | `services/ussd.ts`, `services/messaging.ts`, `/tracker/sync` |
| §9 Data model | `backend/prisma/schema.prisma` |
| §11 Ward Report Card, Last Mile Fund | `services/reportCard.ts`, `/reports/*`, `/admin/fund/*` |
| §12 Retention (90 days) | `services/retention.ts` |
| §13 Pilot metrics | `GET /v1/admin/dashboard` |

## Design decisions worth knowing

- **Phone numbers.** The doc says to store SHA-256 hashes only, but Buddies, reporters and observers must be messaged later. So we store a **peppered HMAC-SHA256** for lookup (plain SHA-256 of a phone number can be reversed by brute force) plus an **AES-256-GCM ciphertext** only for people we message. Riders never have a phone stored.
- **Rider names never reach the LLM.** The model sees `{rider}`, and the name is substituted after validation.
- **USSD is stateless.** Each step is re-derived from Africa's Talking's `text`. Reporter PINs are 6 digits and re-checked at every step: 5 wrong tries pause the phone for 15 minutes, 10 lock the account until a coordinator resets the PIN. The final step is idempotent per session.
- **Unit status is per election** (`UnitElectionState`), so a new election starts clean and history is kept.
- **Tracker taps:** only accepted on the active election's day. The newest *submission* time drives current status. `votingStartedAt` keeps the earliest start. Late syncs are flagged `syncedLate`. Every update is a conditional write, so concurrent taps cannot overwrite a newer status.
- **Escalation only covers units with a verified reporter** (or any tap). Silence at an unwatched unit means "no data", not "not started". Each alert is claimed once by a unique key, sent by SMS and email, and retried until every recipient succeeds; after `ESCALATION_MAX_ATTEMPTS` a Sentry alert is raised. "Problem" taps escalate too, at most once an hour per unit.
- **WhatsApp 24-hour window.** Free text (LLM or template) is only sent within 24 h of the Buddy's last message. Outside it, the matching Meta-approved template is sent (`docs/whatsapp-templates.md`). If Meta says the window is closed, the send falls back to the template.
- **LLM guardrails.** Election-day status and escalation messages always use templates. The LLM only writes in `LLM_LANGUAGES` (en, pcm by default). Output is rejected if it contains a link, a partisan term (in any of the five languages, ignoring diacritics), or any number or time that was not in the facts. Results are cached per template and facts, so a fan-out to 500 Buddies makes one LLM call.
- **Report card baseline** is the readiness score snapshotted when the election is activated, and never-opened units count as 3 hours late once the threshold has passed. Fund disbursement requires a baseline.
- **Riders can leave without their Buddy.** Each Rider has a 6-character release code (shown to the Buddy to pass on), usable by USSD option 7 or by a coordinator.
- **Readiness** = 0.8 × PVC coverage + 0.2 × historical turnout − relocation penalty. **Report card** = 40% readiness + 35% opening (0 at 3 h late) + 25% turnout. Weights are re-normalised while a component is missing. The constants are in `services/scoring.ts`, and the unit tests reproduce the doc's demo numbers.

## Before the pilot

- Hausa, Yoruba and Igbo: `npm run i18n:translate` drafts translations with Groq into `backend/data/i18n/`. They are only used once a native speaker reviews them and sets `reviewedBy` (see `data/i18n/README.md`). Audio guides are spoken with YarnGPT (`tools/audio/`). WhatsApp voice notes are transcribed with Groq Whisper.
- Load test results and capacity planning: `docs/load-test.md`.
- Wards and polling units are **real INEC data** (`backend/data/inec/`, 177k units with GPS; see `SOURCES.md`). The seed loads Nnewi South and Nnewi North. `npm run import:inec -- --state <State>` loads any state. Ward statistics (registered voters, PVCs, turnout) and unit risk history in the seed are still **illustrative**: load INEC's official figures before the pilot.
- The risk weights are hand-set placeholders until `npm run risk:train` is run on historical INEC data (§7.1).
- WhatsApp templates in `docs/whatsapp-templates.md` must be approved in Meta Business Manager, and `WHATSAPP_TEMPLATE_LOCALES` set to the locale each was approved under.
- Observer email alerts need `SMTP_URL`; without it they are logged.
- Check `GEMINI_MODEL` against Google's current model list before the pilot.
- Audio guide generation (TTS) is out of scope for the API. Assets are registered by URL via `/v1/admin/media`.
