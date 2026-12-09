# Waka Go API: Frontend Contract

Base URL (local): `http://localhost:4000`. All app routes are under `/v1`. JSON in and out.

- **Auth:** `Authorization: Bearer <token>` (JWT from the OTP flow below).
- **Errors:** always `{ "error": { "code": string, "message": string, "details"?: any } }`.
  Codes: `bad_request` (400, validation `details` = zod `flatten()`), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `rate_limited` (429: OTP requests per IP and per phone, a daily OTP budget, and `API_RATE_LIMIT_PER_MIN` per IP across `/v1`), `internal` (500).
- **Times:** ISO-8601 UTC. Display them in `Africa/Lagos` (WAT, UTC+1).
- **Bands:** `"red" | "amber" | "green"`. For **readiness and report card** scores, higher is better (green ≥ 80, amber ≥ 65). For **risk**, higher is worse (red ≥ 60, amber ≥ 35).
- **Languages:** `en | pcm | ha | yo | ig`.
- **CORS:** add your origin to `CORS_ORIGINS` in `backend/.env`.

With the demo seed (`npm run db:seed`), these logins exist. With `DEV_MODE=true`, the OTP code comes back in the response as `devCode`.

| Who | Phone | `as` |
|---|---|---|
| Emeka (Buddy) | 08031234567 | `buddy` |
| Corporal Bello (corps reporter, USSD PIN `123456`) | 08051234567 | `reporter` |
| Demo admin | 08000000001 | `staff` |
| Demo CSO desk | 08000000002 | `staff` |

Story ward: `04-15-13` (Ukpor I, Nnewi South; real INEC code, starts red at 61% PVC with illustrative figures). Story unit: `04-15-13-001` (Umuezeani Village Hall I). The seed holds all 615 real polling units of Nnewi South and Nnewi North.

---

## 1. Auth

### `POST /v1/auth/otp/request`
`{ "phone": "08031234567" }` → `{ "sent": true, "devCode"?: "123456" }`. Limit: 3 codes per phone per 10 min.

### `POST /v1/auth/otp/verify`
`{ "phone", "code", "as": "buddy" | "reporter" | "staff" }` → `{ token, kind, registered }`

- `as=buddy` and not registered yet: `kind: "phone"`, `registered: false`, with a 30-minute token that can **only** call `POST /v1/buddies`.
- `as=reporter` or `as=staff` with an unknown number: 404 or 403.

### `GET /v1/auth/me`
Returns the current identity: `{ kind, buddy | reporter | staff }`.

---

## 2. Buddy app (Carry → Waka → Stay)

### `POST /v1/buddies` (phone token)
```json
{ "phone": "08061112222", "name": "Ada", "wardCode": "04-15-13", "unitCode": "04-15-13-002",
  "languagePref": "pcm", "literacyLevel": "standard|simplified",
  "availability": "morning|afternoon|evening|anytime", "pvcConfirmed": true, "consent": true }
```
→ `201 { token, buddy }`. `consent` must be `true`, so show the data processing notice first. `phone` must match the verified phone.

### `GET /v1/buddies/me` · `PATCH /v1/buddies/me` · `DELETE /v1/buddies/me`
PATCH accepts any of `name, unitCode, languagePref, literacyLevel, availability, pvcConfirmed`. DELETE removes the account and dissolves its pairs (204).

### Riders
| | |
|---|---|
| `GET /v1/buddies/me/riders` | list of Rider. Each includes `releaseCode`: show it to the Buddy to pass on, so the Rider can leave by USSD (`*…# → 7`) without the Buddy. |
| `POST /v1/buddies/me/riders` | `{ name?, unitCode?, pvcStatus: unknown\|confirmed\|uncollected, assistNeeded, assistType: none\|audio\|nsl\|physical, assistConsent?, availability }` → 201 Rider. 400 if the unit is outside the Buddy's ward, or if an assistance need is given without `assistConsent: true` (the Rider agreed it may be recorded; it is disability-related data). 409 if the Buddy already has their maximum (default 1). |
| `PATCH /v1/buddies/me/riders/:id` | same fields, all optional. Setting `pvcStatus: "confirmed"` raises the ward's Gap Map score. Setting `unitCode` ticks the "polling unit" checklist item. |
| `DELETE /v1/buddies/me/riders/:id` | dissolve the pair (204) |

Rider shape:
```json
{ "id": "…", "name": "Mama Chioma", "pvcStatus": "uncollected", "assistNeeded": false, "assistType": "none",
  "availability": "anytime",
  "unit": { "code": "04-15-13-001", "name": "UMUEZEANI VILLAGE HALL I", "relocated": false, "relocationNotice": null },
  "checklist": [{ "id": "…", "key": "pvc_status", "label": "…", "status": "pending|done|escalated", "dueAt": "…", "completedAt": null }],
  "assist": { "status": "open|matched|completed|cancelled", "type": "physical" } }
```

### `POST /v1/buddies/me/checklist/:itemId`
`{ "action": "done" | "escalate", "note"? }`. `escalate` hands the Rider to a volunteer coordinator in the ward.

### `GET /v1/buddies/me/briefing`
The Phase 2/3 screen for each Rider: risk, recommended arrival time, live unit status.
```json
{ "election": { "id", "name", "date" },
  "riders": [{ "riderId", "riderName",
    "unit": { "code", "name", "address" },
    "risk": { "score": 69, "band": "red", "explanation": "Risk: 69/100. Main reasons: (1) …, (2) …", "topReasons": ["…", "…"] },
    "recommendedArrival": "2027-02-20T07:00:00.000Z",
    "inecOfficePhone": "+234…", "bring": ["PVC"],
    "status": UnitStatusView }] }
```

### `GET /v1/buddies/me/nudges`
The last 50 messages sent to this Buddy: `{ id, trigger, content, channel, state, createdAt, deliveredAt, readAt }`.

---

## 3. Public (no auth)

### Gap Map
| | |
|---|---|
| `GET /v1/gapmap/wards?state=&lga=` | Ward[] |
| `GET /v1/gapmap/wards.geojson?state=&lga=` | GeoJSON FeatureCollection for Leaflet. Each feature's `properties` is a Ward and its `id` is the ward code. |
| `GET /v1/gapmap/wards/:code` | Ward + `inecOfficePhone` + `units: Unit[]` |
| `GET /v1/gapmap/summary` | per-LGA counts: `{ state, lga, wards, red, amber, green, registered, pvc, pvcCoveragePct }` |

Ward:
```json
{ "code": "04-15-13", "name": "Ukpor I", "lga": "Nnewi South", "state": "Anambra", "registeredVoters": 6234,
  "pvcCoveragePct": 61, "historicalTurnoutPct": 38.2, "unitCount": 5, "relocatedUnitCount": 0,
  "readinessScore": 56.4, "readinessBand": "red", "riskScore": 41.2, "riskBand": "amber", "updatedAt": "…" }
```
For the Phase 2 overlay, colour wards by `readinessBand` and draw `riskBand` as a second layer: hatching, a border, or unit markers.

### Polling units
| | |
|---|---|
| `GET /v1/units?wardCode=&q=` | Unit[] (max 200) |
| `GET /v1/units/:code` | Unit + `ward` + `live: UnitStatusView` |
| `GET /v1/units/:code/status` | `UnitStatusView` + `text`. Served from Redis, so it can be polled every 30–60 s on election day. |

Unit:
```json
{ "code", "name", "address", "lat", "lng", "relocated", "relocationNotice",
  "risk": { "score", "band", "explanation", "topReasons": [] } | null,
  "status": "unknown|materials_arrived|bvas_ok|voting_started|problem", "statusUpdatedAt", "votingStartedAt" }
```
UnitStatusView:
```json
{ "inecPuCode", "name", "status", "label": "Voting don start", "lastConfirmedAt", "votingStartedAt", "stale": false }
```
**When `stale` is true, show "Last confirmed at [time]" instead of a live status** (Build Doc §5.4). `lastConfirmedAt` is when the reporter tapped, not when the tap synced.

### Ward Report Card
| | |
|---|---|
| `GET /v1/reports/wards?state=&lga=&electionId=` | `{ election, wards: [{ code, name, lga, state, score, band, lgaRank, readinessScore, avgOpeningMinutes, turnoutPct, lastComputedAt }] }`, sorted by score. Use it for the national map. |
| `GET /v1/reports/wards/:code` | the public page `wakago.ng/ward/[code]`: `current` (score, band, `components`, `weights`, lgaRank, unitsOpened/Total over covered units, escalations, `baselineScore` from election activation…), `history[]` (trend), `lgaRanking[]` (neighbouring wards), `escalationLog[]`, and a `source` disclaimer to show on the page |
| `GET /v1/reports/wards/:code/card.svg` | 1200×630 share image (also usable as `og:image`) |

`components.opening` and `components.turnout` are `null` until that data exists. The weights are then re-normalised.

### Other
- `GET /v1/escalations?wardCode=`: the public escalation feed for the active election. Each item has `kind`: `no_start` or `problem`.
- `GET /v1/media?topic=&language=&kind=audio|nsl_video`: audio guides and NSL clips. Topics: `pvc_collection, find_unit, what_to_bring, queue, rights`.
- `GET /v1/elections/active`

---

## 4. Field reporter web tracker (reporter token)

| | |
|---|---|
| `GET /v1/tracker/me` | `{ reporter, unit, live, recent[], options }` |
| `POST /v1/tracker/taps` | `{ status, clientTimestamp?, clientId? }` → 201, or 200 with `duplicate: true` |
| `POST /v1/tracker/sync` | `{ taps: [{ status, clientTimestamp, clientId }] }` (max 100) → `{ results: [{ clientId, ok, syncedLate?, error? }] }` |

`status` is one of `materials_arrived | bvas_ok | voting_started | problem`. There is no free text, by design.

**Offline queue (Build Doc §8):** the service worker stores failed POSTs in IndexedDB with `clientTimestamp = new Date().toISOString()` and a unique `clientId` (e.g. `crypto.randomUUID()`). When the device is back online, send the queue to `/sync` and drop entries where `ok: true` or the error is permanent. Replays are idempotent on `clientId`. Taps older than 6 h are rejected.

---

## 5. Staff dashboard (staff token)

Roles: `admin` (can do everything), `inec`, `cso`, `coordinator`.

| Endpoint | Roles | Purpose |
|---|---|---|
| `GET /v1/admin/dashboard` | any | pilot success metrics `{ value, target, unit? }` (Build Doc §13). `unitsWithTrackerTap` is measured over covered units (`totals.unitsCovered`). Also `escalationsUndelivered` (show as a red alert when > 0) and `llm` (hourly Gemini/Groq/template/rejected counts). |
| `GET/POST /v1/admin/elections`, `PATCH /:id`, `POST /:id/activate` | admin (PATCH: inec) | election config: `pollOpenTime`, `escalationThreshold` "HH:mm", `escalationOverrides { state: "HH:mm" }`, `pvcCollectionDeadline` |
| `POST /v1/admin/import/wards` / `import/units` | admin, inec | bulk load INEC open data (see the schema in `routes/admin.ts`). Ward `boundary` is a GeoJSON geometry. |
| `PATCH /v1/admin/wards/:code` | admin, inec, cso | update aggregates (PVC figures etc.) |
| `POST /v1/admin/wards/:code/results` | admin, inec | `{ votesCast, registered }` official turnout |
| `GET/POST /v1/admin/reporters`, `PATCH /:id` | onboard: admin, inec, cso, coordinator | **the response to POST contains the 6-digit USSD `pin` once. Show it and tell the user to save it.** New reporters are `verified: false`; only admin, inec and cso staff can set `verified`. PATCH `{ verified, unitCode, resetPin }` (`resetPin` also unlocks a locked account). List rows include `locked`. |
| `GET/POST/DELETE /v1/admin/observers` | admin, inec, cso | escalation recipients (`wardCode` omitted means all wards) |
| `GET /v1/admin/escalations`, `POST /:id/ack` | any | live escalation list and acknowledge. Each has `kind` (`no_start` or `problem`), `attempts`, `notifiedAt` (null = not yet delivered to every recipient) and `lastError`. |
| `POST /v1/admin/riders/release` | admin, cso, coordinator | `{ releaseCode }` ends a pairing on the Rider's behalf (404 if no active pairing) |
| `PATCH /v1/admin/staff/:id` | admin | `{ active?, role? }`. Takes effect on the staff member's next request. |
| `GET/POST /v1/admin/volunteers` | coordinators | volunteer roster |
| `GET /v1/admin/assists?status=`, `PATCH /:id` | coordinators | assist requests queue |
| `POST /v1/admin/riders/unmatched` | coordinators | register someone who needs a Buddy (auto-matched in their ward) |
| `POST /v1/admin/media` | admin, cso | register an audio or NSL asset URL |
| `GET /v1/admin/fund`, `POST /fund/contributions`, `POST /fund/disbursements` | admin | Last Mile Fund ledger. A disbursement needs the ward's report card to have moved red → green. |
| `POST /v1/admin/staff` | admin | add dashboard users |
| `POST /v1/admin/jobs/:job?sync=true` | admin, inec, cso | `risk-score`, `briefings-t48`, `briefings-morning`, `report-cards`, `escalation-check`. Without `sync=true` the job is queued (202). |

---

## 6. Webhooks (providers, not the frontend)

- `GET/POST /webhooks/whatsapp`: Meta verify and inbound messages and receipts. Checklist buttons send `CHK:<itemId>:done|escalate`. Reporters reply `1`–`4`. Anyone can send `STATUS <PU code>`.
- `POST /webhooks/at/:token/ussd`: Africa's Talking USSD callback. `:token` must equal `AT_WEBHOOK_TOKEN` (403 otherwise); `AT_ALLOWED_IPS` optionally restricts source IPs.
- `POST /webhooks/at/:token/sms-delivery`: Africa's Talking delivery reports, same auth.
- USSD menu option `7` lets a Rider end their pairing with a release code (5 tries per phone per hour).
