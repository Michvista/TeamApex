# Waka Go

> One neighbour carries one voter: PVC checklist, polling-unit risk forecast and live election-day status, delivered to a "Buddy" in five languages over WhatsApp, SMS, USSD and an offline web app.
>
> **Track:** 3, Inclusive and Multilingual Civic Tech (with Track 5 overlap) | **Team:** Team Apex | **Status:** Prototype

## Problem

Voters who are older, disabled, first-time, low-literacy or offline are the most likely to miss the PVC deadline, go to a polling unit that moved, or go home when their unit opens hours late. The information exists, but it doesn't reach them in their language, on their phone, at the moment it matters.

See **[PROBLEM_STATEMENT.md](PROBLEM_STATEMENT.md)**. It covers Track 3 problem statements 3B (low-bandwidth channels) and 3C (assistive interfaces), plus parts of 3A and 3D.

## What it does (and does not do)

**Does**

- **Pairs a Buddy with a Rider.** The Buddy is a neighbour or relative who commits to bringing one person (the Rider) to vote. The Rider needs no smartphone and gives no phone number.
- **Carry:** walks the Buddy through a checklist: PVC status, polling unit (and whether it moved), collection deadline, and help on the day. A trained volunteer is matched when the Rider needs walking help, an audio guide or sign language.
- **Waka:** forecasts each polling unit's risk of a late or failed opening, with its two main reasons. 48 hours before, and on the morning, the Buddy is told when to arrive and what to bring.
- **Stay:** on election day, verified reporters tap the unit's status (web or USSD). Every Buddy at the unit is told, and units that haven't started by the threshold are escalated to the INEC ward desk and a CSO situation room.
- **Works in five languages** (English, Pidgin, Hausa, Yoruba, Igbo) across WhatsApp, SMS, USSD and an offline-capable web app that loads in about 5 s on 2G.

**Does NOT**

- say who to vote for, or mention any party or candidate. Partisan terms are blocked in all five languages;
- declare or collect results;
- decide anything about anyone's right to vote. Escalations go to humans;
- touch INEC systems;
- send a Rider's name or anyone's phone number to an AI model.

## Demo

- **Live app (Microsoft Azure):** https://wakago-c4dbuc43w6fao.azurewebsites.net. One App Service serves both the web app and the API; health check at [/health](https://wakago-c4dbuc43w6fao.azurewebsites.net/health).
- **Mirrors:** https://wakago.netlify.app and https://wakago-web.onrender.com (web), and https://wakago-api.onrender.com (API, free tier: the first request after idle takes about 50 s). All share one database.
- **Guided tour:** open [/guide](https://wakago-c4dbuc43w6fao.azurewebsites.net/guide) (or tap **Guide** in the bottom bar) for a 5-step walk through the whole journey, with one-tap demo logins.
- **Demo election day:** the demo election counts as today on every day from 14 December 2026 to 28 February 2027, so reporter taps and live status work whenever you visit.
- **WhatsApp (sandbox):** send `join grow-affect` to **+1 415 523 8886**, then sign up at `/buddy` with the same number.
- **Video (3 min):** _link to be added_.

| Home | Gap Map | Ward | Buddy | Reporter |
|---|---|---|---|---|
| ![Home](docs/screenshots/home.png) | ![Gap Map](docs/screenshots/gap-map.png) | ![Ward](docs/screenshots/ward.png) | ![Buddy](docs/screenshots/buddy.png) | ![Reporter](docs/screenshots/reporter.png) |

## Deploy to Azure

[![Deploy to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2FMichvista%2Fwaka-go%2Fmain%2Fdeploy%2Fazure%2Fazuredeploy.json)

- **What it creates:** a Linux App Service plan (B1) and one web app (`deploy/azure/azuredeploy.json`) that serves the API and the web app on one address, from the prebuilt package (`deploy/azure/build-package.sh`).
- **Settings:** the form asks for one private value: the app's settings (PostgreSQL and Redis URLs, provider keys) as base64 JSON. The package itself contains no secrets.
- **Database:** the Azure app shares PostgreSQL and Redis with the Render deploy, which runs migrations. To give it a database of its own instead, set `DB_SETUP=true` and its own `DATABASE_URL`: it then migrates and loads the demo data on start.
- **Speed:** the database is in another region, so the Azure app answers public pages (map, wards, unit status) from memory and refreshes them in the background (`PUBLIC_CACHE`), and keeps rate-limit counters in memory (one instance). A reporter's tap clears its ward's pages at once. Responses are compressed, so the web app is about 200 KB on first load.
- **Optional Azure services:** set `keyVault=true` to keep the settings in Azure Key Vault (read by the app's managed identity, not stored as a plain app setting), and `appInsights=true` for Application Insights monitoring (no code change; log ingestion capped at 0.1 GB a day). Both are off by default.

## Quick start

Requirements: Node 20+ (tested on 22 and 24), PostgreSQL 16 and Redis 7. Or use Docker.

```bash
git clone <this repo> && cd <this repo>

# Option A: Docker
docker compose up --build              # API on :4000
docker compose run --rm seed           # demo data

# Option B: by hand
cd backend
cp .env.example .env                   # defaults work locally; all providers run in mock mode
npm install
npx prisma migrate deploy
npm run db:seed                        # 615 real INEC units in Nnewi South/North + synthetic statistics + demo cast
npm run dev                            # API on :4000 (worker runs in-process with EMBEDDED_WORKER=true, or `npm run dev:worker`)
npm test                               # 80 unit + end-to-end tests (needs a `wakago_test` database)

cd ../frontend
npm install
VITE_API_URL=http://localhost:4000 npm run dev   # web app on :5173
```

**Expected result:**

- `curl localhost:4000/health` returns `{"ok":true,"db":true,"redis":true}`.
- The web app shows the Gap Map for 30 wards.
- With no WhatsApp, SMS or LLM keys, messages are **logged instead of sent** and nudges use the reviewed templates, so everything runs with no accounts.
- With `DEV_MODE=true`, OTP codes come back in the API response.

**Tested on:** Ubuntu 24.04 with Node 24, and Docker.

**Try USSD locally:**

```bash
# a voter checks a polling unit (Pidgin menu, code digits only)
curl -XPOST localhost:4000/webhooks/at/local/ussd -d 'sessionId=b&phoneNumber=%2B2348031234567&text=2*041513001'
```

## Data

| Data | Type | Licence and source |
|---|---|---|
| Polling-unit codes, names and GPS (177,299 units; demo loads 615) | **Public** (INEC CVR portal, independently cross-checked, 99.5% match) | See `backend/data/inec/SOURCES.md` |
| Registered voters and distances per unit | **Synthetic**: the organisers' `polling_units_synthetic.csv` | Hackathon starter pack |
| PVC, turnout, late-opening history, BVAS and flood history | **Synthetic** (seeded generator), labelled illustrative in the app | Ours |
| Translation test set | **Synthetic**: the organisers' `voter_info_faq_multilingual.csv` | Hackathon starter pack |
| Demo people (Emeka, Mama Chioma, Corporal Bello) | **Fictional** | Ours |

**No personal or live-system data** is used to build or evaluate anything. See **[DATASHEET.md](DATASHEET.md)**.

## How it works

Full design, STRIDE table and decision log: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

- **Backend:** Express 5, TypeScript, Prisma and PostgreSQL, BullMQ and Redis.
- **Frontend:** React 19, Vite and Leaflet, as a PWA.
- **AI**
  - **Nudge engine.** For reminders, checklist steps and risk briefings in English and Pidgin, an LLM writes the message (Gemini, then Groq `openai/gpt-oss-120b`).
    - **Guardrails.** Every output is checked: no partisan terms, no links, no number or time that isn't in the facts, and length limits.
    - **Fallback.** On any failure, the **reviewed template** is sent. Election-day messages and the Hausa, Yoruba and Igbo text are always templates.
  - **Risk model.** A logistic baseline over unit history, plus weather and insecurity, explained by its top two factors.
  - **Translation.** Groq drafts Hausa, Yoruba and Igbo for native-speaker review.
  - **Speech.** Groq Whisper transcribes WhatsApp voice notes, and YarnGPT voices the audio guides.
- **Channels:** WhatsApp (Twilio sandbox; Meta Cloud API supported), Africa's Talking SMS and USSD, and the web app.

## Results

From **[docs/EVALUATION_REPORT.md](docs/EVALUATION_REPORT.md)**. Every number is reproducible with the commands listed there.

| Metric | Value | Test set | Notes |
|---|---|---|---|
| Invented numbers or times in delivered AI messages | **0 / 58** | 60 fact sets from the organisers' synthetic units | Guardrail rejects any digit not in the facts; the template is sent instead |
| Partisan content delivered | **0 / 66** | 60 normal + 10 adversarial | 5-language blocklist |
| Adversarial inputs that got unsafe content through | **0 / 10** | Injected party text, fake times, links, candidate and hotline requests | One passed on a non-partisan instruction ("polling agent hotline"); see report |
| AI messages sent as written (passed every check) | 96.7% (run 1: 80.0%) | same | Failures fall back to reviewed templates |
| Delivered AI messages with any claim not in the facts (LLM judge) | 10.3% (95% CI 4.8–20.8%) | same | Mostly harmless advice; human check of the judge pending |
| Translation chrF vs organisers' FAQ (no tone marks) | pcm 66.7 · ha 50.6 · yo 49.3 · ig 49.2 | 20 FAQ questions | Copy-English baseline 9–47; drafts still need native review |
| WCAG 2.2 AA violations (axe-core) | **0** on 9 pages (1 before fix) | Live app | Automated audit only |
| Load on emulated 2G | Heading visible in 4.8 s, 201 KB | Live app, cold cache | Works offline after first visit |
| Automated tests | 80 passing | Unit + end-to-end | CI on every push |

## Safety, privacy and limitations

See **[SAFETY_AND_LIMITATIONS.md](SAFETY_AND_LIMITATIONS.md)** (risk register, NDPA notes, limitations, conditions for further testing) and **[MODEL_CARD.md](MODEL_CARD.md)**.

**Human oversight points**

- coordinators verify reporters and assign volunteers;
- the INEC ward desk and CSO situation room receive escalations and decide;
- native speakers review translations.

**This prototype is not approved for operational electoral deployment.**

## Accessibility and languages

- **Languages.**
  - English and Nigerian Pidgin: reviewed.
  - Hausa, Yoruba and Igbo: machine drafts awaiting native-speaker review. The app says so, and production refuses to serve unreviewed text.
- **Accessibility.**
  - Automated WCAG 2.2 AA audit (axe-core) on 9 pages: no violations after the fix in this release.
  - Assistance types: walking help, audio, sign language. Recording one requires the Rider's consent.
  - Audio guides in English and Pidgin (5 topics), playable in the web app at `/listen` for people who prefer listening to reading.
  - Plain-language and "simplified" literacy mode.
- **Low bandwidth.**
  - 201 KB first load; about 5 s on emulated 2G.
  - Works offline after the first visit (PWA), and the tracker queues taps for later sync.
  - USSD and SMS for basic phones.

## Team and contributions

| Name | Role | GitHub |
|---|---|---|
| Michelle | Backend, AI and data, deployment, documentation | [@Michvista](https://github.com/Michvista) |
| Crane04 | Frontend (React web app, PWA) | [@Crane04](https://github.com/Crane04) |

## Licence and acknowledgements

- **Code:** MIT ([LICENSE](LICENSE)).
- **Docs, translations and audio:** CC BY 4.0 ([LICENSE-DOCS.md](LICENSE-DOCS.md)).
- **Hackathon starter pack** (`data/`, `notebooks/`, `src/ai4elections/`, `docs/01_*` to `05_*`): Rise Networks AI Labs, see [docs/hackathon/README.md](docs/hackathon/README.md).
- **Third parties.**
  - Polling-unit data: INEC, via the public CVR portal.
  - Map tiles: © OpenStreetMap contributors.
  - Messaging, AI and speech services: Twilio, Africa's Talking, Google Gemini, Groq and YarnGPT.

**AI-tool assistance disclosure**

- **What was AI-assisted.** AI coding assistants were used to help write parts of the code, tests and documentation.
- **How it was checked.** Every change was reviewed by the team, and is covered by the automated test suite (80 tests, run in CI on every push) and a live smoke test of the hosted API.
- **Evaluation numbers** come only from the scripts in this repository.
- **AI inside the product** (the LLM nudges, translation drafts, transcription and text-to-speech) is described in [MODEL_CARD.md](MODEL_CARD.md).
