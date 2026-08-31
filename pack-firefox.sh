#!/usr/bin/env bash
# Build the addons.mozilla.org upload zip.
#
# Firefox has no equivalent to chrome.debugger (real trusted mouse input) or
# chrome.offscreen (the audio-playback document alert sounds use) — see the
# CAN_CLICK/CAN_SOUND guards in popup.js and the matching checks in
# background.js. Auto-click and Sound alerts are hidden and disabled on this
# build; Reload, Watch, notifications, highlighting and webhooks are not
# affected. offscreen.html/offscreen.js are Chrome-only plumbing for a
# feature this build doesn't have, so they ship in the Chrome build only.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
FILES=(manifest.json background.js popup.html popup.css popup.js i18n.js patterns.js
       picker.js settings.html settings.css settings.js
       icons fonts _locales)

mkdir -p dist

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -R "${FILES[@]}" "$STAGE"/

# `key` and `background.service_worker` are Chrome-only. "debugger",
# "offscreen" and "power" are real Chrome permissions the manifest schema
# knows about — declaring them here is not "harmless and ignored", it is a
# permission request for an API this build never calls, which is exactly the
# kind of thing an AMO review flags. Prevent-sleep quietly does nothing on a
# browser without chrome.power (see updateSystemWakeLock in background.js);
# it isn't hidden in the UI like clicking and sound because failing to keep
# the OS awake is a much quieter, lower-stakes miss than either of those.
python3 - "$STAGE/manifest.json" <<'PY'
import json, sys, collections
p = sys.argv[1]
m = json.load(open(p), object_pairs_hook=collections.OrderedDict)
m.pop("key", None)
m.pop("minimum_chrome_version", None)  # meaningless here; this is a Firefox build
m["background"].pop("service_worker", None)
m["permissions"] = [x for x in m["permissions"] if x not in ("debugger", "offscreen", "power")]
# The Chrome copy's name and description both lead with "Click" — this build
# can't do that (see the CAN_CLICK note in CLAUDE.md), so both need their own
# wording rather than a listing that oversells what's actually in the package.
# These are their own __MSG_ keys (see _locales/*/messages.json) rather than
# reusing extName/extDescription, so this build's listing stays localized too.
m["name"] = "__MSG_extNameFirefox__"
m["description"] = "__MSG_extDescriptionFirefox__"
json.dump(m, open(p, "w"), indent=2)
open(p, "a").write("\n")
PY

OUT="dist/loop-firefox-${VERSION}.zip"
rm -f "$OUT"
(cd "$STAGE" && zip -qr - . -x '*.DS_Store') > "$OUT"
echo "$OUT"
unzip -l "$OUT" | tail -1
