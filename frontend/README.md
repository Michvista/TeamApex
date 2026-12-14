# Waka Go Frontend

React + TypeScript + Vite, Leaflet for the Gap Map, and vite-plugin-pwa so the app shell and the reporter tracker work offline. The backend contract is in [`../docs/API.md`](../docs/API.md).

## Run

```bash
cd frontend
npm install
cp .env.example .env        # points at staging by default
npm run dev                 # http://localhost:5173
```

**Without the backend** (no Postgres or Redis needed), use the mock API. It follows `docs/API.md`, uses the real 615 INEC units of Nnewi South and North, and has the same demo cast as the backend seed. Its election date is **today**, so tracker taps work.

```bash
npm run mock                # terminal 1: http://localhost:4000
npm run dev:mock            # terminal 2: frontend against the mock
```

Restart the mock or `POST /mock/reset` to reset its state. Keep it as an offline backup for demo day.

## Screens

| Route | Who | Notes |
|---|---|---|
| `/` | everyone | entry points |
| `/map` | public | Gap Map: fill = readiness band, dashed border = risk band |
| `/ward/:code` | public | ward stats, service card, units with live status, alerts log |
| `/unit/:code` | public | live status (polls every 30 s, shows "Last confirmed at" when stale), risk reasons |
| `/buddy` | Buddy | OTP login, sign-up with the data notice and consent, Rider, checklist, election-day briefing, messages, delete account |
| `/reporter` | field reporter | four buttons; every tap goes to IndexedDB first and syncs through `POST /v1/tracker/sync` |
| `/staff` | INEC, CSO, coordinators | late-opening alerts with acknowledge, pilot metrics, run the escalation check |

## Demo story

1. `/buddy` as **Emeka**: Mama Chioma has no PVC. Tap **Has PVC ✓** and tick the checklist.
2. `/reporter` as the demo reporter: switch the phone to airplane mode and tap **Materials don land**. It's saved on the phone. Reconnect and it syncs, flagged as sent late with the original tap time.
3. `/staff` as the CSO desk: **Run late-opening check**. Ukpor I's unit appears as not started, and Emeka gets "No go home. Come back by 11am".
4. Reporter taps **Voting don start**. Emeka gets "Carry Mama Chioma go vote now". Staff acknowledges the alert.

## Deploy

Netlify. Build command `npm run build`, publish directory `dist`. `public/_redirects` sends every route to `index.html`, so links like `/ward/04-15-13` work on reload.

Set these in Netlify (Site configuration → Environment variables), because `.env` is not committed:

- `VITE_API_URL=https://wakago-api.onrender.com`
- `VITE_DEMO=true` for the demo-day site (shows one-tap demo logins). Leave it unset for a real deployment.

Then ask the backend to add the Netlify URL to `CORS_ORIGINS`.

## Demo-day notes

- **Taps are only accepted on the active election's date.** On staging, the demo election counts as today on every day from `DEMO_WINDOW_START` to `DEMO_WINDOW_END` (set to 14 Dec 2026 – 28 Feb 2027), so taps work whenever judges visit. Outside the window, the stored date (`DEMO_ELECTION_DATE=2026-12-15`) applies.
- The free Render plan sleeps. Open the site about 2 minutes before presenting. The loading screen tells users when the server is waking up.
