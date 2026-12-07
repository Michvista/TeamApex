# Waka Go: Backend Handoff for the Frontend

The backend is live and ready to build against.

| | |
|---|---|
| **API** | https://wakago-api.onrender.com |
| **Handoff page** (live, with try-it buttons) | https://wakago-api.onrender.com/handoff |
| **Full API contract** | [`docs/API.md`](API.md) in the repo |

This is a **staging** server with demo data. It runs on a free plan, so it sleeps when idle: **the first request can take up to a minute** to wake it.

---

## 1. Basics

- Everything is JSON under `/v1`.
- Public screens (Gap Map, polling units, report cards, audio guides) need **no login**.
- Logged-in calls send `Authorization: Bearer <token>`.
- **CORS:** `http://localhost:5173` and `http://localhost:3000` already work. Send your deployed URL and it'll be added.

## 2. Login (phone + one-time code)

1. `POST /v1/auth/otp/request` with `{ "phone": "08031234567" }`. On staging the code comes back as `devCode`, so no real SMS is needed.
2. `POST /v1/auth/otp/verify` with `{ "phone", "code", "as": "buddy" | "reporter" | "staff" }` → `{ token, kind, registered }`.
3. A **new** Buddy gets `registered: false` and a 30-minute token that can only call `POST /v1/buddies` (sign-up). Show the data-processing notice first: `consent` must be `true`.

```js
const API = 'https://wakago-api.onrender.com';

const { devCode } = await fetch(`${API}/v1/auth/otp/request`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ phone: '08031234567' }),
}).then(r => r.json());

const { token } = await fetch(`${API}/v1/auth/otp/verify`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ phone: '08031234567', code: devCode, as: 'buddy' }),
}).then(r => r.json());

const me = await fetch(`${API}/v1/buddies/me`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
```

## 3. Demo logins

| Who | Phone | `as` | What you'll see |
|---|---|---|---|
| Emeka (Buddy) | `08031234567` | `buddy` | Paired with Rider "Mama Chioma", checklist, briefing |
| Corporal Bello (field reporter) | `08051234567` | `reporter` | Election-day tracker for unit `04-15-13-001` (USSD PIN `123456`) |
| Demo admin | `08000000001` | `staff` | Full staff dashboard |
| Demo CSO desk | `08000000002` | `staff` | Dashboard as a civil-society partner |
| Any other number | e.g. `08061112222` | `buddy` | The sign-up flow |

Demo story: **Ukpor I ward** (`04-15-13`, Nnewi South, Anambra), which starts red. The polling units are the real 615 INEC units of Nnewi South and Nnewi North; ward statistics are illustrative.

## 4. Screens → endpoints

| Screen | Endpoints | Login |
|---|---|---|
| Login | `POST /v1/auth/otp/request`, `POST /v1/auth/otp/verify`, `GET /v1/auth/me` | none |
| Buddy sign-up | `GET /v1/gapmap/wards` + `GET /v1/units?wardCode=` (pickers), `POST /v1/buddies` | phone token |
| Buddy home / profile | `GET` · `PATCH` · `DELETE /v1/buddies/me` | buddy |
| Add / manage Rider | `GET` · `POST /v1/buddies/me/riders`, `PATCH` · `DELETE /v1/buddies/me/riders/:id` | buddy |
| Checklist | `POST /v1/buddies/me/checklist/:itemId` with `{ "action": "done" \| "escalate" }` | buddy |
| Election-day briefing | `GET /v1/buddies/me/briefing` | buddy |
| Messages | `GET /v1/buddies/me/nudges` | buddy |
| Gap Map | `GET /v1/gapmap/wards.geojson` (Leaflet), `GET /v1/gapmap/summary`, `GET /v1/gapmap/wards/:code` | none |
| Polling unit page | `GET /v1/units/:code`; poll `GET /v1/units/:code/status` every 30–60 s | none |
| Ward Report Card | `GET /v1/reports/wards/:code`, share image `/v1/reports/wards/:code/card.svg`, list `GET /v1/reports/wards` | none |
| Audio guides | `GET /v1/media?topic=&language=&kind=audio` (English and Pidgin are real recordings) | none |
| Reporter tracker (offline-first PWA) | `GET /v1/tracker/me`, `POST /v1/tracker/taps`, `POST /v1/tracker/sync` | reporter |
| Staff dashboard | `GET /v1/admin/dashboard`, `/v1/admin/escalations`, `/v1/admin/reporters`, `/v1/admin/assists`, `/v1/admin/elections` … | staff |

## 5. Rules that matter

- **Errors** are always `{ "error": { "code", "message", "details"? } }`. Codes: `bad_request` 400 (form errors in `details.fieldErrors`), `unauthorized` 401, `forbidden` 403, `not_found` 404, `conflict` 409, `rate_limited` 429, `internal` 500.
- **Colours:** bands are `red | amber | green`. For readiness and report cards, higher is better. **For risk, higher is worse.** On the Gap Map, fill wards by `readinessBand` and show `riskBand` as a second layer (hatching or border).
- **Stale status:** when a unit status has `stale: true`, show **"Last confirmed at [time]"** instead of a live status. Never present old data as live.
- **Times** are ISO-8601 UTC; display them in `Africa/Lagos` (WAT).
- **Languages:** `en`, `pcm` (Pidgin), `ha`, `yo`, `ig`.
- **Offline tracker:** reporter taps must work offline. Queue failed taps in IndexedDB with `clientTimestamp` and a unique `clientId` (`crypto.randomUUID()`), then send them to `POST /v1/tracker/sync`. Replays are safe; taps older than 6 h are rejected. Taps are only accepted on election day (the demo election is 20 Feb 2027).
- **Limits:** 3 login codes per phone per 10 min; 300 API calls per minute per IP; one Rider per Buddy by default (409 if they add more).

## 6. Run the backend locally (optional)

Only if you want to work offline. Needs Docker.

```bash
git clone https://github.com/michvista/teamapex && cd teamapex
docker compose up -d postgres redis
cd backend && cp .env.example .env && npm install
npx prisma migrate deploy && npm run db:seed
npm run dev          # API on http://localhost:4000
```

---

Questions about the API: ask Michelle.
