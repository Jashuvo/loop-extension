#!/usr/bin/env bash
# Build the Chrome Web Store upload zip: ships only what the extension loads.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
OUT="dist/loop-${VERSION}.zip"
mkdir -p dist && rm -f "$OUT"
zip -qr "$OUT" \
  manifest.json background.js popup.html popup.css popup.js \
  picker.js offscreen.html offscreen.js options.html options.css options.js icons fonts \
  -x '*.DS_Store'
echo "$OUT"
unzip -l "$OUT" | tail -1
