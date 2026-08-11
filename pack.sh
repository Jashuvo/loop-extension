#!/usr/bin/env bash
# Build the Chrome Web Store upload zip: ships only what the extension loads.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
FILES=(manifest.json background.js popup.html popup.css popup.js
       picker.js offscreen.html offscreen.js settings.html settings.css settings.js
       icons fonts)

mkdir -p dist

# Store build: only what the extension loads.
OUT="dist/loop-${VERSION}.zip"
rm -f "$OUT"
zip -qr "$OUT" "${FILES[@]}" -x '*.DS_Store'
echo "$OUT"
unzip -l "$OUT" | tail -1

# Share build: the same files plus the guide, laid out so the recipient can
# unzip and point Chrome straight at the folder.
if [ "${1:-}" = "--share" ]; then
  SHARE="dist/Loop-${VERSION}"
  rm -rf "$SHARE" "dist/Loop-${VERSION}-share.zip"
  mkdir -p "$SHARE"
  cp -R "${FILES[@]}" "$SHARE"/
  cp INSTALL.md "$SHARE"/
  (cd dist && zip -qr "Loop-${VERSION}-share.zip" "Loop-${VERSION}" -x '*.DS_Store')
  rm -rf "$SHARE"
  echo "dist/Loop-${VERSION}-share.zip"
  unzip -l "dist/Loop-${VERSION}-share.zip" | tail -1
fi
