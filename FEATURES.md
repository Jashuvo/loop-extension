# Loop — Feature Reference

A complete, categorized index of what Loop does and exactly where to find
it. Written after auditing every feature listed at
[autorefresh.io/docs](https://autorefresh.io/docs/) and
[autorefresh.io/script-marketplace](https://autorefresh.io/script-marketplace/)
against this codebase — see [ARP-ARCHITECTURE.md](ARP-ARCHITECTURE.md) for
the structural read that comparison came from. If a feature exists here, it
exists in the extension today; nothing below is aspirational.

Every row names the popup tab or Settings section it lives under, so this
doubles as a map of the UI, not just a list of capabilities.

**Legend:** 🧪 experimental (off by default) · 🆕 new in 5.4.0 · ✨ new in 5.5.0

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
| Delay before first reload | Two modes for the very first reload only — wait N seconds after pressing Start (🆕), or start at a specific date and time (✨). Only shapes the *first* reload; every reload after it runs the normal interval. |
| Visual timer | An on-page countdown overlay, corner position configurable in **Settings → Time interval**. |
| Interactive timer controls 🆕 | Play, pause, reset and stop buttons drawn directly on the overlay pill — no need to reopen the popup to pause a running job. |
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
| URL rules with schedule windows | Attach settings to a URL pattern (**Settings → Autostart → URL rules**); rules can be restricted to chosen days and hours via the Add rule form's day picker and from/to fields, and set to run once and then turn themselves off. |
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
| Match types | Plain text, regular expression, CSS selector, XPath, or Custom (below). |
| Custom boolean expressions 🆕 | `##(term1\|term2) (term3\|term4)` — `\|` is OR within a group, a space between groups is AND, so that example matches only when one term from *each* group is present. A plain word with no parentheses still works like plain text. |
| Multi-keyword logic | Require **any one** of several keywords, or **all** of them, before it counts as a match. |
| Keyword templates | Named, reusable keyword sets — save one, apply it from any site's Watch panel — managed in **Settings → Page monitor**. |
| Ready-made expression library 🆕 | ~15 built-in starter patterns (element by ID/class, URL, email, currency, phone, date, a few XPath shapes, multi-line keyword sets) selectable from the Watch panel, for anyone who hasn't written a regex or XPath before. |
| Default keywords 🆕 | **Settings → Page monitor**'s "Default keywords" seeds a brand-new site's keyword list automatically, the same way other defaults seed a fresh site's interval or match type — and turns monitoring on for that site if the list isn't empty. |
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
| Voice announcements 🆕 | Reads the same title/message a desktop notification would show aloud, through the same offscreen document the tones use — voice and rate configurable. Chrome-only, since it needs the same `chrome.offscreen` API Sound already gates on. |
| Notification message templates 🆕 | Title/message text using `{keyword}`, `{event}` and `{website}` placeholders — set globally in **Settings → Notifications** or overridden per-site in the popup. Blank keeps the built-in text unchanged. |
| On-page notification banner 🆕 | A toast drawn on the matched page itself, separate from the "outline the match" highlight — fires even for a `changed`/`lost`/captcha/error alert with nothing specific to ring. Auto-dismisses; hovering pauses the dismiss timer. |
| Focus the tab | Brings the tab to the front on a match. |
| Webhooks | POST a match to any endpoint you name — service auto-detected, each one individually switchable, managed in **Settings → Notifications**. Payload carries only metadata (matched keyword, match type, URL, title, timestamp) — never page contents. Discord, Slack, Telegram, Mattermost and ntfy can each be picked explicitly, shaping the request the way that service actually expects; "Custom" keeps sending the plain generic body. |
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
| Additional click targets 🆕 | A list of extra CSS-selector targets, independent of and in sequence alongside the single target above. Each fires on every refresh or on a keyword match, and a match-triggered one can open the link in a new tab instead of clicking it in place. A job whose only targets are "new tab" ones never attaches `chrome.debugger`. |
| Cookie automation 🆕 | Named rules — add, edit or delete a cookie by name/value — run immediately before or after each reload. Gated behind its own switch, independent of whether any rules exist, so an imported profile with saved rules never touches a cookie until the switch is explicitly on. |
| Custom scripts ✨ | Run your own JavaScript on pages matching a URL pattern (whitelist or blacklist), at any of six moments: when the URL opens, on each refresh, before a refresh, or on found/lost/changed. Managed in **Settings → Custom scripts** — the form stays hidden until you click Add New Script or edit an existing one, since a code editor isn't something to leave open on a page that's just showing a list. New scripts install disabled, whichever way they were added, so you review the code before it can run. |
| Script marketplace ✨ | A real, standalone page (not fetched inline into Settings) — **Settings → Custom scripts → Browse marketplace** opens it in a new tab. Browsable without Loop installed at all; if it is, the page detects it and offers one-click install straight into Custom scripts, always disabled until you review it. Otherwise: copy the code by hand. |
| Macros | Record a real sequence of clicks, typing, dropdown choices, key presses, hovers, scrolling, waits and navigation (**Monitor** tab → Macros accordion), or build one by hand from a step-type picker or raw JSON. Replays on a keyword match, the same trigger an "on keyword match" click target uses. Steps run as synthetic page interactions, not `chrome.debugger` clicks — no extra permission, works on Firefox too. A new macro starts disabled, like every other new automation entry here. Reorder steps, test-run before saving, per-step pass/fail reported back. |
| Hotkeys | Three commands, rebindable via Chrome's own shortcut page — **Settings → Hotkeys**. |

## Account & Sync

*Settings → **Data**, **Appearance**, and **Saved sites**.*

| Feature | What it does |
| --- | --- |
| Per-site profiles | Every origin keeps its own full settings, seeded from the global defaults only the first time it's configured — five tabs can run five different setups. |
| Settings profiles ✨ | Named, switchable configuration sets, independent of site — save the popup's entire current setup under a name (Interval tab), apply it to any site later, rename or delete saved ones in **Settings → Profiles**. Layered on top of per-site profiles, not a replacement for them. |
| Global defaults | Set once in Settings, applied to any *new* site; sites already configured are untouched. |
| Sync settings across devices | Opt-in, uses `chrome.storage.sync` — your browser's own sign-in sync, no Loop account. Syncs the global settings object only (theme, defaults, autostart URLs, webhooks, language); per-site profiles, alert history and custom sounds stay local to the device. |
| Export / import | JSON export of your full configuration, and import back in — **Settings → Data**. |
| Theme & density | Light/dark override, and a compact layout option — **Settings → Appearance**. |
| Localization | Nine languages plus "Match browser", which follows the browser's own UI language automatically. |

---

## Known gaps

As of 5.12.0, Loop does not have: an AI expression generator, email alerts,
or multi-device account management. Everything else this section used to
list as a gap — the expression library, boolean AND/OR expressions, a
global default keyword list, notification templates, voice announcements,
an on-page banner, interactive timer controls, sequenced click targets,
cookie automation, custom script execution and its marketplace,
start-at-a-specific-time, site-independent settings profiles, named webhook
presets, a recurring-schedule UI, and macro replay — is documented in the
tables above.

What remains is left deliberately, not by omission: email alerts and device
sync both need a hosted backend and account system Loop's client-only
architecture doesn't run; the AI expression generator is a bring-your-own-
key companion webpage, not an extension feature, which is the only reason
it hasn't shipped alongside everything else — its AI Script Generator
counterpart doesn't get the same pass, since it feeds arbitrary code into
script execution rather than an inert match expression, undermining the
"only run code you've read" posture custom scripts depend on. The full
reasoning, checked feature-by-feature against
[autorefresh.io](https://autorefresh.io) — including its script marketplace,
ready-made expression library, and AI generator pages, each visited directly
rather than assumed from a summary — is in
[ARP-ARCHITECTURE.md](ARP-ARCHITECTURE.md)'s §10.
