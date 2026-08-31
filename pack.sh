#!/usr/bin/env bash
# Build the Chrome Web Store upload zip: ships only what the extension loads.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
FILES=(manifest.json background.js popup.html popup.css popup.js i18n.js patterns.js
       picker.js offscreen.html offscreen.js settings.html settings.css settings.js
       icons fonts _locales)

mkdir -p dist

# The `key` in manifest.json pins the extension id for local and side-loaded
# installs. The Web Store issues its own id from its own key, so a store upload
# carrying ours is at best ignored and at worst rejected — strip it from that
# build only. `browser_specific_settings` and `background.scripts` exist only
# for the Firefox build (see pack-firefox.sh); Chrome tolerates them present,
# but the store upload should be exactly what Chrome's manifest schema expects.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -R "${FILES[@]}" "$STAGE"/
python3 - "$STAGE/manifest.json" <<'PY'
import json, sys, collections
p = sys.argv[1]
m = json.load(open(p), object_pairs_hook=collections.OrderedDict)
m.pop("key", None)
m.pop("browser_specific_settings", None)
m["background"].pop("scripts", None)
json.dump(m, open(p, "w"), indent=2)
open(p, "a").write("\n")
PY

# Store build: only what the extension loads, and no signing key.
OUT="dist/loop-${VERSION}.zip"
rm -f "$OUT"
(cd "$STAGE" && zip -qr - . -x '*.DS_Store') > "$OUT"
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
