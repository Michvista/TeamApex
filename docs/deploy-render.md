# Deploying to Render

`render.yaml` at the repo root is a Render Blueprint. It creates three things in Frankfurt (the closest region to Nigeria):

| Resource | Plan in the Blueprint | About |
|---|---|---|
| `wakago-api` web service (Docker, `backend/Dockerfile`) | starter | API plus queue worker in one process (`EMBEDDED_WORKER`) |
| `wakago-db` Postgres 16 | basic-256mb | |
| `wakago-redis` Key Value | starter | `noeviction`, private network only |

The total is roughly US$25 a month. Check Render's pricing page; prices change.

## One-time setup (about 5 minutes)

1. Sign in at render.com with GitHub and give Render access to `Michvista/TeamApex`.
2. Dashboard → **New** → **Blueprint** → choose the repo, branch `main`.
3. Render lists the resources, then asks for the `sync: false` values. Leave any blank you don't have yet:
   - `CORS_ORIGINS`: the frontend URL(s), comma-separated, e.g. `https://wakago.vercel.app,http://localhost:3000`
   - Africa's Talking, WhatsApp, Groq, Gemini, SMTP, Sentry: see the key table in the handoff doc
4. Click **Apply**. The first deploy builds the image, runs migrations and loads the Nnewi demo data. It takes about 5 to 8 minutes.
5. Open `https://<service>.onrender.com/health`. Expect `{"ok":true,"db":true,"redis":true}`.

Every push to `main` that touches `backend/` redeploys automatically. Migrations run on every start (`backend/scripts/start.sh`).

## Secrets

Render generates these automatically, in the `wakago-config` environment group:

- `JWT_SECRET`, `PHONE_HASH_PEPPER`, `PHONE_ENC_KEY`, `AT_WEBHOOK_TOKEN`, `WHATSAPP_VERIFY_TOKEN`

**Back up `PHONE_ENC_KEY` somewhere safe** (Dashboard → Environment Groups). If it is lost, every stored phone number becomes unreadable.

## Wiring the providers (after deploy)

**Africa's Talking** (dashboard → USSD → your service code, and SMS → callback URLs):

- USSD callback: `https://<service>.onrender.com/webhooks/at/<AT_WEBHOOK_TOKEN>/ussd`
- SMS delivery reports: `https://<service>.onrender.com/webhooks/at/<AT_WEBHOOK_TOKEN>/sms-delivery`

**WhatsApp** (Meta app → WhatsApp → Configuration → Webhook):

- Callback URL: `https://<service>.onrender.com/webhooks/whatsapp`
- Verify token: the generated `WHATSAPP_VERIFY_TOKEN`
- Subscribe to `messages`.

**WhatsApp through Twilio** (instead of Meta directly; set `WHATSAPP_PROVIDER=twilio`):

- Env: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` (`+14155238886` for the sandbox).
- Twilio Console → Messaging → Try it out → WhatsApp sandbox settings → "When a message comes in":
  `https://<service>.onrender.com/webhooks/twilio/whatsapp` (POST). Delivery receipts come back by themselves.
- Sandbox: each tester first sends `join <your-sandbox-word>` to the sandbox number from WhatsApp.
- Buttons are sent as numbered options ("Reply 1: Done"). For a production sender, create the templates in
  `docs/whatsapp-templates.md` as Twilio Content templates, get them approved, and list their SIDs in
  `TWILIO_CONTENT_SIDS` as JSON (`{"wakago_reminder_en": "HX..."}`). Give quick-reply buttons the ids `1`, `2`.
- Twilio waits 15 s for the webhook. On Render's free plan the first message after the service has slept can time out.

## Current staging deploy (free tier)

The live staging API is **https://wakago-api.onrender.com** (handoff page for the frontend: `/handoff`).
It was created by hand rather than from the Blueprint, because the Render workspace is on the free plan and
already uses its one free Postgres and one free Key Value:

| Piece | Where | Notes |
|---|---|---|
| Frontend (main) | Netlify: https://wakago.netlify.app (set up by the frontend dev; see `frontend/README.md`) | In `CORS_ORIGINS`; WhatsApp sign-up links use `WEB_APP_URL=https://wakago.netlify.app/buddy`. |
| Frontend (backup, `wakago-web`) | Render static site (free, never sleeps): https://wakago-web.onrender.com | Root `frontend`, build `npm ci && npm run build`, publish `dist`, rewrite `/*` → `/index.html`. Env: `VITE_API_URL`, `VITE_DEMO=true`, `NODE_VERSION=24`. Auto-deploys from `main`. |
| API (`wakago-api`) | Render, free plan, Ohio | Sleeps after 15 min idle; first request takes up to a minute. Auto-deploys from `main`. |
| Postgres | Neon (us-east-2), direct endpoint | Use the host without `-pooler` (Prisma migrations need a direct connection) and drop `channel_binding`. |
| Redis | Rumpty Cloud, database `/2` | `rediss://` with a private CA: set `REDIS_TLS_CA` to the provider's CA certificate (PEM; `\n` escapes are accepted). |

Provider keys set: Africa's Talking (sandbox), Groq, Gemini. `WHATSAPP_PROVIDER=twilio` is set; the Twilio keys are not yet. Not yet: SMTP, Sentry.
Before real voters, move to paid plans (no sleeping) using the Blueprint above.

## Staging vs production

The Blueprint deploys **staging**: `DEPLOY_ENV=staging`, `DEV_MODE=true` (OTP codes come back in API responses, so the frontend can log in without SMS) and demo data. **Never put real voters on it.**

To test the tracker, taps are only accepted on election day. Move the demo election to today with `PATCH /v1/admin/elections/:id { "date": "YYYY-MM-DD" }`, logged in as the demo admin.

Going to production (real pilot):

1. In the environment group, set `DEPLOY_ENV=production`, `DEV_MODE=false` and `SEED_DEMO=false`.
2. Start from a fresh database, or delete the demo data, then load real figures. See `backend/data/inec/SOURCES.md`.
3. Set `WHATSAPP_APP_SECRET` (the server refuses to boot without it once `WHATSAPP_TOKEN` is set), `SMTP_URL` and `SENTRY_DSN`.
4. Split the worker out:
   - Add a `type: worker` service with the same Docker settings, `dockerCommand: node dist/worker.js`, and the same env vars.
   - Set `EMBEDDED_WORKER=false` on the API.
   - Then you can run 2 or more API instances.
5. Upgrade Postgres to a plan with backups (basic-1gb or more), and append `?connection_limit=30` to the API's `DATABASE_URL`. See `docs/load-test.md`.

The free web plan works for a look around. It sleeps after 15 minutes idle, though, so USSD callbacks time out and scheduled jobs pause. The free Postgres plan is deleted after 30 days.
