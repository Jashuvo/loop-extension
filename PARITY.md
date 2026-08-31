# Loop vs Auto Refresh Plus — feature comparison

Checked against Loop 5.5.0. Marked **present**, **partial** (works but not
the whole feature), or **missing**.

Sources, each actually visited in a real browser (not just fetched as static
HTML — see the note below on why that distinction mattered):

- <https://autorefresh.io/docs/> — the full 40-feature guide across 7
  categories, not just the short one-line summary its grid shows at a glance.
- <https://autorefresh.io/script-marketplace/> — 9 scripts, confirmed no
  pagination or "load more."
- <https://autorefresh.io/ready-expressions/> — 15 starter match patterns
  across 2 pages.
- <https://autorefresh.io/ai-generate/> and <https://autorefresh.io/ai-script/>
  — the AI Expression Generator and AI Script Generator pages.
- <https://autorefresh.io/expressions/> — the full text/regex/XPath/CSS/custom
  syntax reference.
- <https://autorefresh.io/changelog/> — for what's actually recent.

**A tool note, since it changed the accuracy of this file once already:** a
plain URL-fetch tool only sees a page's initial server HTML. ARP's docs page
happens to be server-rendered, so an early pass on it looked complete but was
only reading the grid's short blurbs, not the full per-feature write-ups
below each one. Its script-marketplace page is *client*-rendered — a plain
fetch of it returns an empty "no scripts found" shell every time, because the
script list loads via JS after the fact. Everything in this file now comes
from actually loading the pages in a real browser and reading the rendered
DOM, which is the only way the marketplace page's content is visible at all.

Nothing here is copied from ARP. This is a comparison of what each does, to
decide what is worth building.

**Score: 43 present, 1 partial, 4 missing.** Every buildable gap the previous
pass of this file identified — including custom script execution and the
script marketplace, once a `chrome.userScripts`-free approach made the risk
worth taking — shipped in 5.5.0. See "What is worth building next" below for
what that leaves.

---

## Refresh Controls — 7 present, 1 partial

| Feature | Loop | Notes |
| --- | --- | --- |
| Predefined intervals | present | Preset chips, editable in Settings. ARP's own presets are fixed at 5s/10s/15s/5m/10m/15m plus one editable default — Loop's chip set is equally editable, not a strict superset or subset. |
| Custom interval (h:m:s) | present | |
| Random interval | present | Min/max range |
| Countdown timer | **partial** | ARP's has two named modes (Duration, Date/Time) plus day-and-hour schedule windows. Loop schedules when a job *stops* (duration or date/time) and rules can carry a time window. The *start* side now has the same two named modes (5.5.0) — `startMode: 'delay'` (seconds after pressing Start) or `'datetime'` (a specific wall-clock moment) — but, like `startDelay` before it, `startDelayMs()` only ever governs the one reload `startJob()` schedules directly; it is not a property of the recurring schedule, so it does not delay a later restart. Day-and-hour recurring schedule windows are still ARP-only. |
| Visual timer | present | On-page overlay with play/pause/reset/stop buttons drawn directly on the pill (5.4.0) — `overlayTimer()`'s third `'paused'` render mode keeps the panel mounted through a pause, since routing Pause through the ordinary job-pause path would have removed the very overlay the button lives on. |
| Hard refresh | present | |
| Refresh count limit | present | |
| Stop on user interaction | present | Nothing / pause / stop / restart, with a quiet period and an ignore-typing option |

## URL & Tab Automation — 7 present

| Feature | Loop | Notes |
| --- | --- | --- |
| Auto start URLs | present | Plus a per-decision log explaining why it did or did not fire |
| Active tabs list | present | The Tabs panel lists every running job with counts, pause/stop, and time to next reload |
| Refresh predefined URL | present | Worth being precise here — the two products don't do quite the same thing. ARP's version makes Start, from *any* tab, always refresh one fixed URL instead of the current page. Loop's "Keep them open" (Settings → Autostart) instead keeps a wildcard-free Autostart URL continuously running in the background — checked every minute — reopening or restarting it any time nothing already matches it, without you visiting that tab or pressing anything yourself. Different mechanism, same end result: a specific URL refreshes without you navigating to it. |
| URL changes & redirection | present | ARP names its two modes "Follow All Redirects" / "Follow Canonical URL"; Loop's are unnamed but equivalent — follow the redirect, or return to the original URL. |
| Captcha detection | present | |
| Error page detection | present | |
| Prevent system sleep | present | `keepAwake`, per job, via the `power` permission — shipped in 5.1.6 |

## Page Monitor — 11 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Refresh types (full vs XHR) | present | `reloadMode: 'xhr'` fetches the page's own URL and swaps fresh markup into the live DOM — the whole page, or one CSS selector's worth — without a real navigation. Only redraws server-rendered content; a page's own script-drawn regions don't update, since `innerHTML` never executes `<script>` tags. |
| Monitoring modes | present | Found / lost / any change |
| Change detection method | present | All text, only visible text, or raw HTML |
| Predefined target keyword | present | Settings → Page monitor's **Default keywords** (5.4.0) seeds a brand-new site's Watch panel — `PREF_DEFAULTS.defaultKeywords`, consumed by `profileSeed()` — the way `defaultInterval` etc. already seed everything else. A non-empty list also turns `monitorEnabled` on for that fresh site, matching the popup's own "typing a keyword means you meant to turn watching on" rule. |
| Keyword templates | present | Named, reusable keyword sets, managed in Settings → Page monitor and applied from any site's Watch panel. |
| Supported expressions | present | Text, regex, CSS selectors, XPath, and Custom (below). |
| Custom boolean expressions | present | `##(term1\|term2) (term3\|term4)` (5.4.0) — `\|` is OR within one parenthesised group, a space between groups is AND. Parsed entirely inside `scanPage()`'s own function body (it has to be — `chrome.scripting.executeScript`'s injected `func` can't call another top-level background.js function), and the one concrete term that actually satisfied the expression is what gets reported, so highlighting and click-on-match keep working against something real rather than the literal `##(...)` string. |
| Ready-made expression library | present | ~15 built-in starter patterns (5.4.0) — element by ID/class, URL, email, currency, phone, date, a couple of XPath shapes, multi-line keyword sets — selectable from the Watch panel via `patterns.js`, alongside (not replacing) user-saved keyword templates. |
| AI expression generator | **missing** | Confirmed at `/ai-generate/` — and its actual mechanism is worth being precise about, since it changes what building this would cost: it's a **bring-your-own-API-key** tool ("Please set your API key in the settings to generate expressions"), and it's a *companion webpage* the extension's settings page links out to, not in-extension code. So it needs no `userScripts` permission (it only ever outputs a match expression, which Loop already knows how to run) and no backend Loop would have to run or pay for — ARP doesn't run one either. The real cost is just building and hosting that page — still the one item from the last pass of this file that hasn't shipped, since it's a standalone webpage project rather than an extension change. |
| Continue refreshing on detection | present | |
| **Real-time detection** | present | `instantDetection` (experimental): a `MutationObserver` reports a scan opportunity as soon as the page changes on its own, without waiting for the next reload. Deliberately not the same mechanism as ARP's, or as the `monitorInterval` polling this codebase already tried and reverted once (see CLAUDE.md) — mutations inside a suppression window after a click/keydown/wheel/input are dropped, and mutations under Loop's own overlays are ignored outright. |
| Run detection after load | present | `afterLoadScanDelay` shifts the whole post-reload sweep later by N configurable seconds. |

## Advanced Monitoring — 4 present

| Feature | Loop | Notes |
| --- | --- | --- |
| Monitor a custom page area | present | CSS selector, with a picker |
| Highlight detected keyword | present | Black on yellow over the word, survives re-renders |
| Scroll to keyword | present | Only when the match is off screen |
| Auto click detected keyword | present | `clickMatchTarget: 'element'` clicks the element the keyword was actually found in, reusing the same locator logic as the highlight. `'configured'` (the default) keeps clicking a fixed target, unrelated to what matched. |

## Alerts & Notifications — 6 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Push notifications | present | With sound length: once, for N seconds, or until dismissed |
| Voice announcements | present | Reads the same title/message as the desktop notification aloud (5.4.0), through the offscreen document already used for tone synthesis — a new `speak` message type alongside `playAlert`, with a voice picker and rate slider. Chrome-only, gated the same way Sound is, since Firefox has no `chrome.offscreen`. |
| Notification message templates | present | `{keyword}`/`{event}`/`{website}` placeholders (5.4.0), substituted into the notification, the voice announcement and the on-page banner alike — blank keeps the exact previous hardcoded text, so every existing profile is unaffected. |
| On-page notification (banner) | present | A toast drawn on the page itself (5.4.0), distinct from the "outline the match" highlight — fires even for `changed`/`lost`/captcha/error alerts with no element to ring. Deliberately has no close button: a click on one would risk `watchInteraction()` (which has no `__mcr_`-prefix exclusion the way the DOM-mutation watcher does) misreading it as user interaction and pausing/stopping the job. Hover only pauses the auto-dismiss timer instead. |
| Email alerts | **missing** | Needs a hosted backend to send mail — genuinely not buildable in the extension alone, unlike the rows above. |
| Webhook integration | present | Named endpoints, service auto-detected, individually switchable. Payload is `{keyword, matchType, url, title, timestamp}` — actually more detailed than ARP's own (`content`, `type`, `url`). |
| Window focus on detection | present | |

## Automation Tools — 5 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Custom scripts | present | Run your own JavaScript, URL-pattern scoped like Rules, at six moments: when the URL opens, on each refresh, before a refresh, or on found/lost/changed (5.5.0). Deliberately built on `chrome.scripting.executeScript({world:'MAIN'})` instead of `chrome.userScripts` — the permission ARP-style script execution would normally need, and the single biggest review-risk item this file used to recommend against. `world:'MAIN'` needs only the `scripting` permission Loop already has, runs under the *page's* CSP rather than the extension's, and works on Firefox too. The one real gap against ARP's own settings UI: there is no "before page load" injection point — `chrome.scripting.executeScript` can't fire earlier than the extension itself is able to inject, so `onUrlOpen` (fires as soon as the job starts, immediately if the page is already loaded) is as early as this gets. A new script installs disabled, whether hand-written or from the marketplace, so nothing runs until you've read the code and switched it on. No **AI Script Generator** equivalent — see below. |
| Script marketplace | present | A small, original catalog (not copied from ARP's own scripts) hosted as `marketplace.json` on the project's existing GitHub Pages site (5.5.0) — fetched only when you click Browse, never automatically or on a timer, matching the webhook feature's own "nothing reaches the network until you ask" precedent. Installing a script adds it to Custom scripts, disabled. |
| Hotkeys | present | Three commands, rebindable via Chrome |
| Auto click targets (multiple) | present | An additive `clickTargets` list (5.4.0) alongside the original single-target fields — each entry an independent CSS selector set to fire on **Refresh** (from `rearmAfterRefresh()`, so it works under both full and `reloadMode: 'xhr'` reloads for free) or **On Detection** (from `fireAlert()`, in the same position as `clickOnMatch`, before the halt); a detection-triggered entry can additionally be set to **open the link in a new tab** (`chrome.tabs.create`) instead of clicking it in place — bypassing CDP entirely, so a job whose only targets are "new tab" ones never attaches `chrome.debugger` and never shows the "being debugged" bar. |
| Cookie automation | present | Named rules — add, edit or delete a cookie by name/value, before or after each reload (5.4.0). New `cookies` permission, gated behind its own `cookieRulesEnabled` switch independent of whether any rules are configured, so an imported profile carrying rules never mutates a cookie until the switch is explicitly on. |
| Run macro after detection | **missing** | ARP: a recorded-or-hand-built action sequence (click, fill input, select option, press key, hover, scroll, wait, wait-for-element, go to URL, reload, open tab) replayed top-to-bottom when a watch fires, with a test-run mode. Materially the same "replay arbitrary automation" surface as custom scripts, just captured by clicking instead of typing — inherits the same objection. |

## Account & Sync — 3 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Sync settings | present | `chrome.storage.sync`, opt-in, no account. ARP's is a full master/slave device model requiring login on one "Primary Device" and a generated Sync Key to attach each "Secondary Device" — real-time push from master to slaves, slaves can't independently edit synced fields. Loop's is symmetric and account-free: any signed-in device can change the shared `settings` object (theme, defaults, autostart URLs, webhooks, language); job profiles, alert history and per-site settings stay local. |
| Language / localization | present | Not an ARP feature to compare against, but worth recording here: nine translations plus an "auto" mode that follows the browser's own UI language. |
| Devices management | **missing** | The Primary/Secondary device list and Sync Key issuance described above. Needs an account system and a backend. |
| Settings profiles | present | Named, switchable configuration sets, applicable to any site on demand (5.5.0) — saved from the popup's "Save current settings" (a full `readForm()` snapshot under a name in `PREF_DEFAULTS.settingsProfiles`), applied via the same panel, managed (renamed/deleted) from Settings → Profiles. Distinct from, and layered on top of, Loop's existing per-site profiles: applying a saved set to the current site still leaves every *other* site's own settings untouched. ARP's version is scoped to assigning device groups within its account/sync model; Loop's is account-free like the rest of its sync story. |

---

## What is worth building next

5.5.0 closed every gap the previous pass of this file identified as buildable
without an account/backend, including the two that were previously filed
under "deliberately not recommended": custom script execution and the script
marketplace built on it turned out to have a materially lower-risk path than
first assessed — see below. What's left is one item:

1. **An AI expression-generator companion page**, bring-your-own-API-key,
   hosted outside the extension the way ARP's is. Produces a regex/CSS/XPath
   string to paste into a Loop match field Loop already knows how to run —
   no new extension permission, no model cost to Loop. This is a standalone
   webpage project, not an extension change, which is the only reason it
   hasn't shipped alongside everything else. ARP's **AI Script Generator**
   doesn't get the same pass: it feeds arbitrary code into script execution
   rather than a match expression, so it inherits custom scripts' own "only
   run code you've read" posture rather than being a safe, inert-output tool
   the way the expression generator is.

### Reassessed: custom scripts and the marketplace

The previous version of this file grouped custom script execution, the
marketplace, the AI script generator and "run macro after detection" as one
objection: each needing `chrome.userScripts`, the most heavily scrutinised
Web Store permission, on top of the `debugger` permission Loop already
requests. That objection assumed `userScripts` was the only way to run
user-authored code at specific lifecycle moments. It isn't: Loop's own
architecture already decides *when* to act (`rearmAfterRefresh()`,
`fireAlert()`, the reload timer) — repeated, targeted
`chrome.scripting.executeScript({world:'MAIN'})` calls at those exact points
give the same capability using the `scripting` permission Loop already has,
with no new permission and no manifest CSP change, and unlike `userScripts`
it needs no Chrome 138+ manual per-extension toggle and works on Firefox.
Arbitrary code execution is still arbitrary code execution — new scripts
install disabled by design, and the marketplace fetches nothing until asked —
but the specific, sharpest objection (the permission itself) no longer
applies. **Run macro after detection** — a recorded point-and-click action
sequence, not a code editor — remains unbuilt: it's a materially different,
larger UI (a recorder, a step list, a test-run mode) rather than a smaller
version of custom scripts, and doesn't inherit the reassessment above just
because both end in "runs automation on the page."

### Deliberately not recommended

- **Email alerts** and **device management** need a server, an account system
  and a privacy policy covering stored addresses. That is a product decision,
  not a feature.
