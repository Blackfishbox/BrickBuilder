#!/usr/bin/env bash
set -euo pipefail

cd ~/BrickBuilder

echo "=== Git aktualisieren ==="
test "$(git branch --show-current)" = "main"
git pull --ff-only origin main

echo "=== Abhängigkeiten installieren ==="
pnpm install --frozen-lockfile

echo "=== Mobile-App bauen ==="
BASE_PATH=/ PORT=4173 pnpm --filter @workspace/brickbuilder-mobile run build

echo "=== Teilekatalog vorbereiten ==="
MANIFEST=artifacts/brickbuilder-mobile/src/features/catalog/manifest.json
# Read the approved digest every deployment so catalog updates never leave a
# stale hard-coded snapshot path in this script.
read -r HASH EXPECTED_BYTES < <(node -e '
  const { readFileSync } = require("node:fs");
  const manifest = JSON.parse(readFileSync(process.argv[1], "utf8"));
  process.stdout.write(`${manifest.sha256} ${manifest.bytes}\n`);
' "$MANIFEST")
[[ "$HASH" =~ ^[a-f0-9]{64}$ ]] || { echo "Ungültiger Teilekatalog-Hash im Manifest." >&2; exit 1; }
[[ "$EXPECTED_BYTES" =~ ^[1-9][0-9]*$ ]] || { echo "Ungültige Teilekatalog-Größe im Manifest." >&2; exit 1; }

node scripts/android/prepare-catalog.mjs
DEST="artifacts/brickbuilder-mobile/dist/public/api/catalog/snapshot/$HASH"

mkdir -p "$DEST"
cp generated-artifacts/android-inputs/catalog.bin "$DEST/catalog.bin"
test "$(sha256sum "$DEST/catalog.bin" | awk '{print $1}')" = "$HASH"
test "$(stat -c '%s' "$DEST/catalog.bin")" -eq "$EXPECTED_BYTES"

echo "=== Dateien deployen ==="
sudo rsync -a \
  --exclude='/datenschutz.html' \
  --exclude='/.well-known/' \
  artifacts/brickbuilder-mobile/dist/public/ \
  /var/www/brickbuilder/

echo "=== Datenschutzerklärung aktualisieren ==="
sudo /usr/local/sbin/brickbuilder-update-privacy.py

echo "=== Deployment erfolgreich abgeschlossen ==="
