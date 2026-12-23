#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename -- "${BASH_SOURCE[0]}")"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
cd "$REPO_ROOT"

APP_DIR="artifacts/brickbuilder"
APP_PACKAGE="$APP_DIR/package.json"
MANIFEST="$APP_DIR/src/features/catalog/manifest.json"
PUBLIC_DIR="$APP_DIR/dist/public"

fail() {
  printf 'Deployment abgebrochen: %s\n' "$1" >&2
  exit 1
}

echo "=== Git aktualisieren ==="
[[ "$(git branch --show-current)" == "main" ]] || fail "Bitte den Deploy von main starten."
SCRIPT_HASH_BEFORE="$(sha256sum "$SCRIPT_PATH" | awk '{print $1}')"
git pull --ff-only origin main
SCRIPT_HASH_AFTER="$(sha256sum "$SCRIPT_PATH" | awk '{print $1}')"
if [[ "$SCRIPT_HASH_BEFORE" != "$SCRIPT_HASH_AFTER" ]]; then
  echo "Deploy-Skript wurde aktualisiert; starte die neue Version erneut."
  exec bash "$SCRIPT_PATH" "$@"
fi
printf 'Verwende Commit %s\n' "$(git rev-parse --short HEAD)"

echo "=== BrickBuilder-Workspace prüfen ==="
[[ -f "$APP_PACKAGE" ]] || fail "Workspace-Paket fehlt: $APP_PACKAGE"
[[ -f "$MANIFEST" ]] || fail "Teilekatalog-Manifest fehlt: $MANIFEST"

if ! PROJECTS="$(pnpm --filter @workspace/brickbuilder list --depth -1 --json)"; then
  fail "pnpm konnte @workspace/brickbuilder nicht im Workspace auflösen."
fi
if ! node -e '
  const { resolve } = require("node:path");
  const projects = JSON.parse(process.argv[1]);
  const expectedPath = resolve(process.argv[2]);
  const found = projects.some(project =>
    project.name === "@workspace/brickbuilder" &&
    resolve(project.path) === expectedPath
  );
  if (!found) process.exit(1);
' "$PROJECTS" "$REPO_ROOT/$APP_DIR" 2>/dev/null; then
  fail "pnpm findet @workspace/brickbuilder nicht unter $APP_DIR."
fi

echo "=== Abhängigkeiten installieren ==="
pnpm install --frozen-lockfile

echo "=== BrickBuilder bauen ==="
BASE_PATH=/ PORT=4173 pnpm --filter @workspace/brickbuilder run build
[[ -f "$PUBLIC_DIR/index.html" ]] || fail "Der Build hat $PUBLIC_DIR/index.html nicht erzeugt."

echo "=== Teilekatalog vorbereiten ==="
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
DEST="$PUBLIC_DIR/api/catalog/snapshot/$HASH"

mkdir -p "$DEST"
cp generated-artifacts/android-inputs/catalog.bin "$DEST/catalog.bin"
test "$(sha256sum "$DEST/catalog.bin" | awk '{print $1}')" = "$HASH"
test "$(stat -c '%s' "$DEST/catalog.bin")" -eq "$EXPECTED_BYTES"

echo "=== Dateien deployen ==="
sudo rsync -a \
  --exclude='/datenschutz.html' \
  --exclude='/.well-known/' \
  "$PUBLIC_DIR/" \
  /var/www/brickbuilder/

echo "=== Datenschutzerklärung aktualisieren ==="
sudo /usr/local/sbin/brickbuilder-update-privacy.py

echo "=== Deployment erfolgreich abgeschlossen ==="
