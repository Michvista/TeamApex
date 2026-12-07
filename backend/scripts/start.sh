#!/bin/sh
# Container entrypoint for hosted deploys (Render): migrate, optionally seed demo data, then start the API.
set -e
node_modules/.bin/prisma migrate deploy
if [ "$SEED_DEMO" = "true" ]; then node dist/cli/seed-if-empty.js; fi
exec node dist/server.js
