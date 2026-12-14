#!/bin/sh
# Build wakago-azure.zip for Azure App Service (Linux, Node 22, run-from-package).
#   SETTINGS_JSON=settings.json CONFIG_KEY=... deploy/azure/build-package.sh out.zip
# settings.json holds the runtime settings (database, Redis, provider keys); it is sealed into
# config.enc and only unlocked on Azure with the CONFIG_KEY app setting. Build on Linux x64
# (glibc, OpenSSL 3) so the Prisma engine matches App Service.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=$(realpath -m "${1:-wakago-azure.zip}")
STAGE=$(mktemp -d)

echo "web app..."
(cd "$ROOT/frontend" && npm ci --silent && VITE_API_URL= VITE_DEMO=true npm run -s build)

echo "API..."
cp -r "$ROOT/backend/package.json" "$ROOT/backend/package-lock.json" "$ROOT/backend/tsconfig.json" \
  "$ROOT/backend/prisma" "$ROOT/backend/src" "$ROOT/backend/data" "$ROOT/backend/public" "$ROOT/backend/scripts" "$STAGE/"
cd "$STAGE"
npm ci --silent --ignore-scripts
npx prisma generate >/dev/null
npm run -s build
npm prune --omit=dev --silent
rm -rf src tsconfig.json public/web
cp -r "$ROOT/frontend/dist" public/web
node scripts/seal-config.mjs "$SETTINGS_JSON" > config.enc

echo "zip..."
rm -f "$OUT"
zip -qr "$OUT" .
cd / && rm -rf "$STAGE"
ls -lh "$OUT"
