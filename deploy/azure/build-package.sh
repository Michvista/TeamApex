#!/bin/sh
# Build wakago-azure.zip for Azure App Service (Linux, Node 22, run-from-package).
#   deploy/azure/build-package.sh out.zip
# The package holds no secrets: runtime settings (database, Redis, provider keys) are passed at
# deploy time as the SETTINGS_B64 app setting (base64 of a JSON object). Build on Linux x64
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
# Azure never migrates (Render does), so drop the Prisma CLI and engines, source maps and the
# WebAssembly/edge runtimes a Node server does not load. Keeps the package well under 100 MB.
rm -rf node_modules/prisma node_modules/@prisma/engines node_modules/@prisma/fetch-engine \
  node_modules/typescript node_modules/effect node_modules/fast-check node_modules/jiti
find node_modules -name "*.map" -delete
find node_modules/@prisma/client/runtime node_modules/.prisma -name "*.wasm*" -delete
rm -f node_modules/@prisma/client/runtime/*edge* node_modules/@prisma/client/runtime/*wasm* node_modules/@prisma/client/runtime/react-native*
rm -rf src tsconfig.json public/web
cp -r "$ROOT/frontend/dist" public/web

echo "zip..."
rm -f "$OUT"
zip -qr "$OUT" .
cd / && rm -rf "$STAGE"
ls -lh "$OUT"
