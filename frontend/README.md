# Waka Go Frontend

Next.js + React + Leaflet (Build Doc §10). The backend contract is in [`../docs/API.md`](../docs/API.md).

Screens the backend supports:

1. **Gap Map** (public): `GET /v1/gapmap/wards.geojson`, coloured by `readinessBand`, with a risk overlay from `riskBand`.
2. **Ward Report Card page** `/ward/[code]`: `GET /v1/reports/wards/:code`, share image at `/card.svg`, national map from `GET /v1/reports/wards`.
3. **Buddy web app**: OTP login, then register (show the data processing notice, `consent: true`), Riders and checklist, briefing, live unit status.
4. **Field reporter tracker** (PWA): four big buttons, with an IndexedDB offline queue drained through `POST /v1/tracker/sync`.
5. **Staff dashboard**: pilot metrics, escalations feed and acknowledge, reporter onboarding (shows the PIN once), volunteers and assists, data import, Last Mile Fund.

Run the backend locally (see the root README) with `CORS_ORIGINS=http://localhost:3000`, then log in with the seeded demo phones listed in the API doc.
