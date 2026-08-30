# Loop vs Auto Refresh Plus — feature comparison

Every feature documented at <https://autorefresh.io/docs>, checked against Loop
5.2.0. Marked **present**, **partial** (works but not the whole feature), or
**missing**.

Nothing here is copied from ARP. This is a comparison of what each does, to
decide what is worth building.

**Score: 30 present, 4 partial, 7 missing.**

---

## Refresh Controls — 8 present, 1 partial

| Feature | Loop | Notes |
| --- | --- | --- |
| Predefined intervals | present | Preset chips, editable in Settings |
| Custom interval (h:m:s) | present | |
| Random interval | present | Min/max range |
| Countdown timer | **partial** | Loop schedules when a job *stops* (duration or date/time) and rules can carry a time window. `startDelay` now covers the other half — seconds to wait after Start before the normal interval begins — but only for the *first* reload; it does not delay a later restart. |
| Visual timer | present | Plus a position picker, which ARP also has |
| Hard refresh | present | |
| Refresh count limit | present | |
| Stop on user interaction | present | Nothing / pause / stop / restart, with a quiet period and an ignore-typing option |

## URL & Tab Automation — 5 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Auto start URLs | present | Plus a per-decision log explaining why it did or did not fire |
| Active tabs list | present | The Tabs panel lists every running job with counts, pause/stop, and now time to its next reload |
| Refresh predefined URL | **missing** | Refreshing a specific URL regardless of which page you are on |
| URL changes & redirection | present | Follow the redirect, or return to the original URL |
| Captcha detection | present | |
| Error page detection | present | |
| Prevent system sleep | present | `keepAwake`, per job, via the `power` permission — shipped in 5.1.6 |

## Page Monitor — 7 present, 1 partial, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Refresh types (full vs XHR) | **missing** | Loop always does a full reload. XHR refresh updates part of a page without reloading it. |
| Monitoring modes | present | Found / lost / any change |
| Change detection method | present | All text, only visible text, or raw HTML |
| Predefined target keyword | **partial** | Keywords are saved per site, but there is no global default keyword list for a new site |
| Keyword templates | **missing** | Named, reusable keyword sets — folded into the line above; still not built |
| Supported expressions | present | Text, regex, CSS selectors, and now XPath |
| Continue refreshing on detection | present | |
| **Real-time detection** | present | `instantDetection` (experimental): a `MutationObserver` reports a scan opportunity as soon as the page changes on its own, without waiting for the next reload. Deliberately not the same mechanism as ARP's, or as the `monitorInterval` polling this codebase already tried and reverted once (see CLAUDE.md) — mutations inside a suppression window after a click/keydown/wheel/input are dropped, and mutations under Loop's own overlays are ignored outright, specifically so it cannot reintroduce "fires on the user's own click." The cycle-based scan stays the default and the safety net either way. |
| Run detection after load | **partial** | Loop scans after every load, but there is no configurable "wait for content" delay before it does |

## Advanced Monitoring — 4 present

| Feature | Loop | Notes |
| --- | --- | --- |
| Monitor a custom page area | present | CSS selector, with a picker |
| Highlight detected keyword | present | Black on yellow over the word, survives re-renders |
| Scroll to keyword | present | Only when the match is off screen |
| Auto click detected keyword | present | `clickMatchTarget: 'element'` clicks the element the keyword was actually found in, reusing the same locator logic as the highlight. `'configured'` (the default) keeps clicking a fixed target, unrelated to what matched. |

## Alerts & Notifications — 3 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Push notifications | present | With sound length: once, for N seconds, or until dismissed |
| Email alerts | **missing** | Needs a hosted backend to send mail. Not buildable in the extension alone. |
| Webhook integration | present | Named endpoints, service auto-detected, individually switchable |
| Window focus on detection | present | |

## Automation Tools — 1 present, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Custom scripts / AI automation | **missing** | Running arbitrary JavaScript during refresh. Note this would need a `userScripts` permission and draws heavy review scrutiny. |
| Hotkeys | present | Three commands, rebindable via Chrome |

## Account & Sync — 2 present, 1 partial, 2 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Sync settings | present | `chrome.storage.sync`, opt-in, no account. Syncs the global `settings` object only (theme, defaults, autostart URLs, webhooks, language) — job profiles, alert history and per-site settings stay local, and a very large autostart/webhook list can still hit sync's per-item quota. |
| Language / localization | present | Not an ARP feature to compare against, but worth recording here: nine translations plus an "auto" mode that follows the browser's own UI language. |
| Devices management | **missing** | Needs accounts and a backend |
| Settings profiles | **partial** | Loop has per-site profiles, but not named configuration sets you switch between |

---

## What is worth building next

1. **Refresh a predefined URL regardless of the current tab.** The one clear
   gap left in URL & Tab Automation.
2. **Keyword templates.** Named, reusable keyword sets shared across sites,
   distinct from a per-site global default list.
3. **A "wait for content" delay before the after-load scan**, configurable
   rather than the fixed `AFTER_LOAD_SWEEP` schedule.
4. **XHR-style partial refresh.** The biggest remaining behavioural gap —
   Loop's reload is always a full navigation.

### Deliberately not recommended

- **Email alerts** and **device management** need a server, an account system
  and a privacy policy covering stored addresses. That is a product decision,
  not a feature.
- **Custom script execution** needs the `userScripts` permission. It is the
  single most scrutinised permission in Web Store review, and combined with the
  `debugger` permission Loop already requests, it would put the listing at real
  risk of rejection.
