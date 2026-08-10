# CLAUDE.md

Chrome MV3 extension. Reloads tabs, fires CDP-level trusted clicks, watches
pages for keywords, alerts. Vanilla JS — no build step, no dependencies.

## Read before editing

Don't re-derive these. They cost real debugging time to establish.

- **Clicks go through `chrome.debugger` + `Input.dispatchMouseEvent`**, not
  synthetic DOM events. That's the whole point: pages see `isTrusted: true`.
  It forces the "being debugged" bar and conflicts with DevTools on that tab.
- **Repeating timers anchor to when a fire was *due*,** via `nextDelay()`. If
  you reschedule after the work completes, click duration (~500ms) is added to
  every gap and "every 1s" silently becomes 1.5s.
- **MV3 evicts idle workers at ~30s.** Two defences: a 20s `chrome.*` ping while
  a job runs, and a 30s `chrome.alarms` heartbeat that calls `restore()` from
  `chrome.storage.session`. Don't remove either.
- **Watch alerts are edge-triggered** — one alert per transition, re-armed when
  the condition clears. `skipRepeat` additionally mutes a keyword permanently
  once reported; the two interact, so test both.
- **URL rule patterns are unanchored** on purpose. Users type
  `example.com/queue*`, not `https://example.com/queue*`.
- **`picker.js` runs in the isolated world.** Its `__mcrPickerActive` guard is
  invisible from the page's main world — assert on the DOM instead.
- **Audio needs the offscreen document.** Workers have no `AudioContext`; tones
  are synthesised in `offscreen.js`, not shipped as files.
- **Popups cap at 600px tall.** The footer is `position: sticky` so the CTA is
  always reachable. Never add a nested scroller inside a panel.

## Layout

| File | Role |
| --- | --- |
| `background.js` | All job state, timers, CDP input, watcher, alerts, rules |
| `popup.*` | Six-panel control surface (interval/timer/click/watch/tabs/rules) |
| `picker.js` | Injected crosshair for picking coordinates or a selector |
| `offscreen.*` | Alert tone synthesis |
| `options.*` | Settings page — global prefs, autostart list, hotkeys |
| `test/run_tests.py` | 194 checks against a real Chrome over CDP |

Two layers of state: **prefs** (global, `storage.local.settings`, mirrored as `PREF_DEFAULTS` in background.js and `DEFAULTS` in options.js — keep them in step) and **profiles** (per origin, seeded from prefs only when a site has none).

One job per tab, keyed by `tabId` in the `jobs` Map. Config is normalised
through `normalise()` — add new settings to `DEFAULTS` and clamp them there.

## Design

UI follows the MoneyMan design language (`../Money manager/DESIGN_PRINCIPLES.md`):
warm dark-first palette, depth from fill contrast not borders, Manrope for text
and Chakra Petch for hero numerals only, 4-point spacing, filled container =
selected. Tokens live at the top of `popup.css`; don't introduce raw hex below
them.

## Testing

```bash
python3 test/run_tests.py     # needs: pip install websocket-client
```

Launches a throwaway Chrome, side-loads the extension, asserts on what the page
and HTTP fixture actually observed. Never touches the real profile.

Two things the suite cannot reach, both documented in the README: genuine worker
eviction (a debugger attachment prevents it, so `restore()` is exercised
directly), and `chrome.action.openPopup()` (needs OS focus, so the popup loads
as a tab with only the active-tab lookup stubbed).

Timing assertions need margin. A 1s interval checked over 3.6s fails on one slow
cycle — give it 5s.

## Conventions

- No frameworks, no bundler. Plain ES2022, `'use strict'`.
- Comments explain *why*, never *what*. If it restates the code, delete it.
- Ship nothing that only tests use, except the named `handleDebuggerDetach`.
- Bump `manifest.json` version and `CHANGELOG.md` together.
