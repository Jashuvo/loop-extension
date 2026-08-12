# Loop vs Auto Refresh Plus — feature comparison

Every feature documented at <https://autorefresh.io/docs>, checked against Loop
4.7.0. Marked **present**, **partial** (works but not the whole feature), or
**missing**.

Nothing here is copied from ARP. This is a comparison of what each does, to
decide what is worth building.

**Score: 24 present, 8 partial, 9 missing.**

---

## Refresh Controls — 7 present, 1 partial

| Feature | Loop | Notes |
| --- | --- | --- |
| Predefined intervals | present | Preset chips, editable in Settings |
| Custom interval (h:m:s) | present | |
| Random interval | present | Min/max range |
| Countdown timer | **partial** | Loop schedules when a job *stops* (duration or date/time) and rules can carry a time window. It cannot **delay the start** of a job. |
| Visual timer | present | Plus a position picker, which ARP also has |
| Hard refresh | present | |
| Refresh count limit | present | |
| Stop on user interaction | present | Nothing / pause / stop / restart, with a quiet period and an ignore-typing option |

## URL & Tab Automation — 4 present, 1 partial, 2 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Auto start URLs | present | Plus a per-decision log explaining why it did or did not fire |
| Active tabs list | **partial** | The Tabs panel lists every running job with counts and pause/stop, but not the time to its next reload |
| Refresh predefined URL | **missing** | Refreshing a specific URL regardless of which page you are on |
| URL changes & redirection | present | Follow the redirect, or return to the original URL |
| Captcha detection | present | |
| Error page detection | present | |
| Prevent system sleep | **missing** | Needs the `power` permission, which Loop does not request |

## Page Monitor — 5 present, 2 partial, 2 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Refresh types (full vs XHR) | **missing** | Loop always does a full reload. XHR refresh updates part of a page without reloading it. |
| Monitoring modes | present | Found / lost / any change |
| Change detection method | present | All text, only visible text, or raw HTML |
| Predefined target keyword | **partial** | Keywords are saved per site, but there is no global default keyword list for a new site |
| Keyword templates | **missing** | Named, reusable keyword sets |
| Supported expressions | **partial** | Text, regex and CSS selectors. **No XPath.** |
| Continue refreshing on detection | present | |
| **Real-time detection** | **missing** | **The significant one.** Loop scans on a timer or after a load. ARP watches the live page, so a match is caught the instant it appears rather than at the next scan. |
| Run detection after load | **partial** | Loop scans after every load, but there is no configurable "wait for content" delay before it does |

## Advanced Monitoring — 3 present, 1 partial

| Feature | Loop | Notes |
| --- | --- | --- |
| Monitor a custom page area | present | CSS selector, with a picker |
| Highlight detected keyword | present | Black on yellow over the word, survives re-renders |
| Scroll to keyword | present | Only when the match is off screen |
| Auto click detected keyword | **partial** | `clickOnMatch` clicks a *configured* target. It does not click the element the keyword was found in. |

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

## Account & Sync — 1 partial, 3 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Sync settings | **missing** | Loop stores everything locally. `chrome.storage.sync` would cover this without an account, within its ~100KB quota. |
| Devices management | **missing** | Needs accounts and a backend |
| Settings profiles | **partial** | Loop has per-site profiles, but not named configuration sets you switch between |

---

## What is worth building, in order

1. **Real-time detection.** The one gap you will actually feel. A content script
   with a `MutationObserver` reports matches the moment the page renders them,
   instead of up to one scan interval later. Everything else here is a
   convenience; this changes what the tool can do.
2. **Delay before the first refresh.** Small, and completes the countdown timer.
3. **Time to next reload in the Tabs list.** The data is already in `status()`;
   it just is not displayed.
4. **XPath expressions.** Some pages are far easier to target with XPath than
   with CSS.
5. **Click the detected keyword.** A natural extension of the highlight, which
   already locates the element.
6. **Settings sync** via `chrome.storage.sync` — no account needed.

### Deliberately not recommended

- **Email alerts** and **device management** need a server, an account system
  and a privacy policy covering stored addresses. That is a product decision,
  not a feature.
- **Custom script execution** needs the `userScripts` permission. It is the
  single most scrutinised permission in Web Store review, and combined with the
  `debugger` permission Loop already requests, it would put the listing at real
  risk of rejection.
