# Loop — Feature Reference

A complete, categorized index of what Loop 5.3.0 does and exactly where to
find it. Written after auditing every feature listed at
[autorefresh.io/docs](https://autorefresh.io/docs/) and
[autorefresh.io/script-marketplace](https://autorefresh.io/script-marketplace/)
against this codebase — see [PARITY.md](PARITY.md) for the row-by-row
comparison this file is distilled from. If a feature exists here, it exists
in the extension today; nothing below is aspirational.

Every row names the popup tab or Settings section it lives under, so this
doubles as a map of the UI, not just a list of capabilities.

**Legend:** 🧪 experimental (off by default) · 🆕 new in 5.3.0

## Contents

- [Refresh Controls](#refresh-controls)
- [URL & Tab Automation](#url--tab-automation)
- [Page Monitor](#page-monitor)
- [Advanced Monitoring](#advanced-monitoring)
- [Alerts & Notifications](#alerts--notifications)
- [Automation Tools](#automation-tools)
- [Account & Sync](#account--sync)
- [Known gaps](#known-gaps)

---

## Refresh Controls

*Popup → **Interval** tab, unless noted.*

| Feature | What it does |
| --- | --- |
| Predefined intervals | Quick-pick chips (5s, 10s, 30s, 1m, 5m…), editable in **Settings → Time interval**. |
| Custom interval | Any interval as h:m:s, not just the presets. |
| Random interval | A fresh delay picked from a min–max range every cycle, instead of a fixed one. |
| Jitter | ±N% wobble applied to *every* interval — reload, click, and monitor re-check — so timing never looks machine-generated. |
| Countdown / stop conditions | Stop after N reloads, after a duration, or at a specific date and time. |
| Delay before first reload 🆕 | Wait N seconds after pressing Start before the countdown begins. Only shapes the *first* reload — every reload after it runs the normal interval. |
| Visual timer | An on-page countdown overlay, corner position configurable in **Settings → Time interval**. |
| Hard refresh | Bypasses the browser cache on every reload. |
| Refresh count limit | Caps the total number of reloads for the job. |
| Stop on user interaction | Nothing / pause / stop / restart the countdown when you touch the page, with a quiet period and an option to ignore typing. |

## URL & Tab Automation

*Popup → **Tabs** tab, and **Settings → Autostart**.*

| Feature | What it does |
| --- | --- |
| Auto start URLs | Wildcard patterns (`example.com/queue*`) that start a job the moment a matching tab finishes loading. |
| Per-decision autostart log | **Settings → Autostart** shows exactly which check passed or declined for every tab, instead of a silent no-op. |
| Active tabs list | Every running job in one place — live counts, pause/stop, time to next reload. |
| Duplicate a running job | Clone a job's full config to a new tab in one click, from the Tabs panel. |
| "Keep them open" | A wildcard-free Autostart URL is checked every minute and reopened/restarted any time nothing is already running it — not just once at browser launch. |
| URL rules with schedule windows | Attach settings to a URL pattern (**Settings → Autostart → URL rules**); rules can be restricted to chosen days and hours. |
| Stop-suppression | Pressing Stop on an auto-started job suppresses that rule for that tab until it navigates somewhere no rule covers — a rule can't fight you. |
| URL changes & redirects | Follow a redirect, or reload back to the URL you started on. |
| Captcha detection | Alerts when a CAPTCHA challenge appears mid-cycle (Popup → Monitor → Detection behaviour). |
| Error page detection | Alerts on a 4xx/5xx response or an unreachable page (same location). |
| Prevent system sleep | `Keep system awake` per job, via the `power` permission — the OS won't sleep while an unpaused job is running. |

## Page Monitor

*Popup → **Monitor** tab (Monitoring mode & keywords card, and the Monitored
area / Detection behaviour accordions).*

| Feature | What it does |
| --- | --- |
| Full vs. update-in-place refresh | `Full page` is a real navigation. `Update in place` fetches the page's own URL and swaps fresh HTML into the live DOM — whole page or one CSS selector — without navigating, keeping scroll position. Only redraws server-rendered markup; a page's own script-drawn content doesn't update this way. |
| Monitoring modes | **Found**, **Lost**, or **Any change** (baseline-only, no keyword required). |
| Change detection method | Search all text, only visibly rendered text, or the raw HTML. |
| Match types | Plain text, regular expression, CSS selector, or XPath. |
| Multi-keyword logic | Require **any one** of several keywords, or **all** of them, before it counts as a match. |
| Keyword templates | Named, reusable keyword sets — save one, apply it from any site's Watch panel — managed in **Settings → Page monitor**. |
| Monitored area | Narrow the search to one CSS selector, picked visually, instead of the whole page. |
| Continue refreshing on detection | A match doesn't have to stop the job — `Keep going` is one of three actions alongside `Pause` and `Stop`. |
| Instant detection 🧪 | A `MutationObserver` scans the moment the page changes on its own, instead of waiting for the next reload. Suppressed for a moment after your own click/keydown/wheel/input, and ignores Loop's own overlays, so it can't fire on your own interaction. |
| Check before each reload | Scans immediately before a reload, so a match is caught and highlighted while the page it refers to is still on screen. |
| Wait before scanning after a load 🆕 | Delay the post-load scan by up to 60s, for pages whose real content renders a few seconds after "complete". |
| Case sensitivity | Toggle exact-case matching. |

## Advanced Monitoring

*Popup → **Monitor** tab (Alert settings accordion).*

| Feature | What it does |
| --- | --- |
| Highlight the match | Outlines the matched element for 8 seconds, drawn as Loop's own overlay so it survives the page's own re-renders. |
| Scroll to match | Scrolls the match into view, only when it's off screen. |
| Click on match | Fires a click on either a fixed configured target, or — with "the matched element" mode — wherever the keyword itself was actually found, reusing the same locator as the highlight. |
| Edge-triggered alerts | One alert per transition (appear/disappear), not one per scan while the condition holds — re-arms once it clears. |
| Skip repeated keyword | Once a keyword has been reported, mute it permanently rather than re-alerting every cycle. |
| Alert on the first scan | Report a keyword that's already present without waiting for a reload — off by default, so a quiet watcher doesn't fire the moment it's armed. |

## Alerts & Notifications

*Popup → **Monitor** tab (Alert settings accordion), plus **Settings → Notifications**.*

| Feature | What it does |
| --- | --- |
| Desktop notification | Clicking it jumps straight to the match, not just the tab. |
| Sound | A synthesised tone (Chime/Alarm/Ping/Buzz), your own audio file, or a sound hosted at a URL — no bundled audio files. Play once, for N seconds, or until dismissed. |
| Focus the tab | Brings the tab to the front on a match. |
| Webhooks | POST a match to any endpoint you name — service auto-detected, each one individually switchable, managed in **Settings → Notifications**. Payload carries only metadata (matched keyword, match type, URL, title, timestamp) — never page contents. |
| Live countdown | On the toolbar badge always, and optionally on the page itself, in any corner. |

## Automation Tools

*Popup → **Interval** tab (click controls) and **Monitor** tab (Click automation accordion).*

| Feature | What it does |
| --- | --- |
| Real trusted clicks | Delivered via `chrome.debugger` + `Input.dispatchMouseEvent`, so the page sees `isTrusted: true` at genuine viewport coordinates — not a synthetic DOM event. |
| Coordinates or CSS selector | Pick a point with the crosshair, or target a selector that's re-resolved fresh before every click so it survives re-renders. |
| Fire on a timer or after each load | Click on an interval independent of page loads, or once per load after the page settles. |
| Glide pointer | Moves to the target over eased steps with slight wobble instead of teleporting, so hover/mouseover handlers fire the way they would for a person. |
| Real double-click | `Clicks per fire: 2` sends one `clickCount: 2` event, not two separate clicks. |
| Test click once | Fires immediately without starting a job, to confirm a target lands correctly. |
| Hotkeys | Three commands, rebindable via Chrome's own shortcut page — **Settings → Hotkeys**. |

## Account & Sync

*Settings → **Data**, **Appearance**, and **Saved sites**.*

| Feature | What it does |
| --- | --- |
| Per-site profiles | Every origin keeps its own full settings, seeded from the global defaults only the first time it's configured — five tabs can run five different setups. |
| Global defaults | Set once in Settings, applied to any *new* site; sites already configured are untouched. |
| Sync settings across devices | Opt-in, uses `chrome.storage.sync` — your browser's own sign-in sync, no Loop account. Syncs the global settings object only (theme, defaults, autostart URLs, webhooks, language); per-site profiles, alert history and custom sounds stay local to the device. |
| Export / import | JSON export of your full configuration, and import back in — **Settings → Data**. |
| Theme & density | Light/dark override, and a compact layout option — **Settings → Appearance**. |
| Localization | Nine languages plus "Match browser", which follows the browser's own UI language automatically. |

---

## Known gaps

Loop does not have a script marketplace, custom/AI-generated script
execution, cookie automation, macro replay, multi-target sequenced clicks,
email alerts, or multi-device account management. Every one of those is
checked against what [autorefresh.io](https://autorefresh.io) actually ships
in [PARITY.md](PARITY.md), along with which are worth building and which are
deliberately out of scope (mainly: several of them need the `userScripts`
permission, which draws heavy Web Store review scrutiny on top of the
`debugger` permission Loop already carries, or need a hosted backend Loop
doesn't run).
