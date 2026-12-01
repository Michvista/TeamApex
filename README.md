# Waka Go

Full-cycle voter support for Nigerian elections: **Carry** (PVC readiness and Buddy matching) → **Waka** (polling unit risk forecast and Buddy alerts) → **Stay** (live tracker, nudges through the Buddy, auto-escalation, offline USSD/SMS). The Buddy is the delivery channel. AI is the intelligence layer.

```
backend/    Node.js + TypeScript API and BullMQ worker (Express 5, Prisma/PostgreSQL, Redis)
frontend/   Next.js dashboard, Gap Map, Buddy web app and tracker (in progress)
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

When no WhatsApp, Africa's Talking or Gemini keys are set, messages are **logged instead of sent** and nudges use the reviewed templates, so the whole system runs locally with no accounts. With `DEV_MODE=true`, OTP codes come back in the API response. Turn this off in production.

Try the demo story:
```bash
# Corporal Bello taps "Voting don start" over USSD
curl -XPOST localhost:4000/webhooks/at/ussd -d 'sessionId=a&phoneNumber=%2B2348051234567&text=6*1234*3*1'
# a voter checks the unit over USSD (Pidgin, PU code digits only)
curl -XPOST localhost:4000/webhooks/at/ussd -d 'sessionId=b&phoneNumber=%2B2348031234567&text=2*041901001'
curl localhost:4000/v1/units/04-19-01-001/status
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
- **USSD is stateless.** Each step is re-derived from Africa's Talking's `text`. The reporter PIN is re-checked at every step and locked after 5 failures. The final step is idempotent per session.
- **Tracker taps:** the newest *submission* time drives current status. `votingStartedAt` keeps the earliest start. Late syncs are flagged `syncedLate`.
- **Readiness** = 0.8 × PVC coverage + 0.2 × historical turnout − relocation penalty. **Report card** = 40% readiness + 35% opening (0 at 3 h late) + 25% turnout. Weights are re-normalised while a component is missing. The constants are in `services/scoring.ts`, and the unit tests reproduce the doc's demo numbers.

## Before the pilot

- Hausa, Yoruba and Igbo templates in `services/templates.ts` are **drafts** and need native-speaker review (§7.3).
- Seed ward and PU codes are **synthetic**. Load INEC open data through `/v1/admin/import/*`.
- The risk weights are hand-set placeholders until `npm run risk:train` is run on historical INEC data (§7.1).
- WhatsApp templates must be pre-approved in Meta Business Manager for messages outside the 24 h window (`providers/whatsapp.ts#sendWhatsAppTemplate`).
- Observer email alerts are logged, not sent yet (no email provider wired).
- Audio guide generation (TTS) is out of scope for the API. Assets are registered by URL via `/v1/admin/media`.
