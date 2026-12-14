#!/bin/sh
# Entrypoint on Azure App Service. The database is shared with the Render deploy, which already
# runs migrations and the demo seed, so this only loads the sealed settings and starts the API
# (which also serves the web app when SERVE_WEB=true).
set -e
cd "$(dirname "$0")/.."
if [ -n "$CONFIG_KEY" ] && [ -f config.enc ]; then
  node scripts/load-config.mjs > /tmp/wakago.env
  set -a
  . /tmp/wakago.env
  set +a
  rm -f /tmp/wakago.env
fi
exec node dist/server.js
