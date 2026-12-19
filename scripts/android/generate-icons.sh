#!/usr/bin/env bash
# Rebuild transparent legacy and adaptive launcher resources from the shared icon.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SOURCE="${1:-$ROOT/artifacts/brickbuilder-mobile/public/icons/brickbuilder-512.png}"
ICON_NAME="${2:-ic_launcher}"
RES="$ROOT/artifacts/brickbuilder-mobile/android/app/src/main/res"
command -v magick >/dev/null || { echo "ImageMagick 7 (magick) is required." >&2; exit 1; }
[[ "$ICON_NAME" =~ ^[a-z][a-z0-9_]*$ ]] || { echo "Icon resource name must be lowercase and contain only letters, digits and underscores." >&2; exit 1; }
[[ -f "$SOURCE" ]] || { echo "Icon source does not exist: $SOURCE" >&2; exit 1; }
for spec in mdpi:48:108:60 hdpi:72:162:90 xhdpi:96:216:120 xxhdpi:144:324:180 xxxhdpi:192:432:240; do
  IFS=: read -r density legacy canvas content <<< "$spec"
  target="$RES/mipmap-$density"
  mkdir -p "$target"
  for name in "$ICON_NAME" "${ICON_NAME}_round"; do
    magick "$SOURCE" -resize "${legacy}x${legacy}" -strip "PNG32:$target/$name.png"
  done
  # Adaptive masks animate/crop a 108dp canvas. Keep the artwork in its safe area.
  magick "$SOURCE" -trim +repage -resize "${content}x${content}" \
    -gravity center -background none -extent "${canvas}x${canvas}" -strip \
    "PNG32:$target/${ICON_NAME}_foreground.png"
done
echo "Launcher resources generated from $SOURCE as $ICON_NAME at all five densities."
