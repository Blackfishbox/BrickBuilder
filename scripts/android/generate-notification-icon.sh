#!/usr/bin/env bash
# Resize the user-approved monochrome status icon to Android's 24dp drawable.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SOURCE="$ROOT/artifacts/brickbuilder-mobile/android/branding/notification-status-icon.png"
TARGET="$ROOT/artifacts/brickbuilder-mobile/android/app/src/main/res/drawable/ic_brickbuilder_notification.png"
command -v magick >/dev/null || { echo "ImageMagick 7 (magick) is required." >&2; exit 1; }

magick "$SOURCE" -filter Lanczos -resize 24x24 -strip "PNG32:$TARGET"
echo "Generated Android notification icon from the approved transparent status icon."
