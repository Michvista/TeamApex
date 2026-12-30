#!/bin/sh
# Entrypoint on Azure App Service. Loads the settings, then starts the API (which also serves
# the web app when SERVE_WEB=true).
# With DB_SETUP=true (an Azure database of its own), it first applies migrations and loads the demo
# data if the database is empty. Without it, the database is shared with the Render deploy, which
# migrates and seeds.
set -e
cd "$(dirname "$0")/.."
if [ -n "${SETTINGS_B64:-}" ]; then
  node scripts/load-config.mjs > /tmp/wakago.env
  set -a
  . /tmp/wakago.env
  set +a
  rm -f /tmp/wakago.env
fi
# One instance, far from the shared database: answer public pages from memory and keep rate-limit
# counters in the process (see src/lib/microCache.ts). Either can be overridden by an app setting.
export PUBLIC_CACHE="${PUBLIC_CACHE:-true}" RATE_LIMIT_STORE="${RATE_LIMIT_STORE:-memory}"
# Judging window: the demo election counts as "today" on these dates (staging, "(demo)" elections only;
# see src/services/elections.ts). An app setting overrides either date.
export DEMO_WINDOW_START="${DEMO_WINDOW_START:-2026-12-14}" DEMO_WINDOW_END="${DEMO_WINDOW_END:-2027-02-28}"
if [ "${DB_SETUP:-false}" = "true" ]; then
  export CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
  echo "Applying database migrations..."
  node node_modules/prisma/build/index.js migrate deploy
  echo "Loading demo data if needed..."
  node dist/cli/seed-if-empty.js
fi
exec node dist/server.js
