# Loop vs Auto Refresh Plus — feature comparison

Every feature documented at <https://autorefresh.io/docs> and
<https://autorefresh.io/script-marketplace>, checked against Loop 5.3.0.
Marked **present**, **partial** (works but not the whole feature), or
**missing**.

Nothing here is copied from ARP. This is a comparison of what each does, to
decide what is worth building.

**Score: 32 present, 4 partial, 8 missing.**

---

## Refresh Controls — 7 present, 1 partial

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

## URL & Tab Automation — 7 present

| Feature | Loop | Notes |
| --- | --- | --- |
| Auto start URLs | present | Plus a per-decision log explaining why it did or did not fire |
| Active tabs list | present | The Tabs panel lists every running job with counts, pause/stop, and now time to its next reload |
| Refresh predefined URL | present | "Keep them open" (Settings → Autostart) reopens a wildcard-free Autostart URL any time nothing matches it — checked every minute, not just at browser restart — so it refreshes without you ever visiting that tab yourself. |
| URL changes & redirection | present | Follow the redirect, or return to the original URL |
| Captcha detection | present | |
| Error page detection | present | |
| Prevent system sleep | present | `keepAwake`, per job, via the `power` permission — shipped in 5.1.6 |

## Page Monitor — 8 present, 1 partial, 2 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Refresh types (full vs XHR) | present | `reloadMode: 'xhr'` fetches the page's own URL and swaps fresh markup into the live DOM — the whole page, or one CSS selector's worth — without a real navigation. Only redraws server-rendered content; a page's own script-drawn regions don't update, since `innerHTML` never executes `<script>` tags. |
| Monitoring modes | present | Found / lost / any change |
| Change detection method | present | All text, only visible text, or raw HTML |
| Predefined target keyword | **partial** | Keywords are saved per site, and named templates (below) can be applied to any of them — but there is still no *global default* keyword list that auto-seeds every new site the way `defaultInterval` etc. do. |
| Keyword templates | present | Named, reusable keyword sets, managed in Settings → Page monitor and applied from any site's Watch panel — distinct from a site's own saved keywords, and from the per-site profile a new site is seeded from. |
| Supported expressions | present | Text, regex, CSS selectors, and now XPath |
| Ready-made expression library | **missing** | ARP ships starter patterns you pick and fill in (`Element by ID`, `URL Pattern`, `Sale Detection`, `Email Address`, `Product Availability`, `Price Change`). Loop's keyword templates only save *your own* sets — there's no built-in starter library for someone who has never written a regex or XPath. Static content, cheap to add. |
| AI expression generator | **missing** | ARP has a chat box that turns "alert me when the price drops under $30" into a regex/XPath. Separate from, and smaller than, general custom-script execution — no `userScripts` permission needed, since it only ever produces a match expression, never runs code. Would need a hosted model call, which is the real blocker: an API key living in the extension, or a backend to proxy it. |
| Continue refreshing on detection | present | |
| **Real-time detection** | present | `instantDetection` (experimental): a `MutationObserver` reports a scan opportunity as soon as the page changes on its own, without waiting for the next reload. Deliberately not the same mechanism as ARP's, or as the `monitorInterval` polling this codebase already tried and reverted once (see CLAUDE.md) — mutations inside a suppression window after a click/keydown/wheel/input are dropped, and mutations under Loop's own overlays are ignored outright, specifically so it cannot reintroduce "fires on the user's own click." The cycle-based scan stays the default and the safety net either way. |
| Run detection after load | present | `afterLoadScanDelay` shifts the whole post-reload sweep later by N configurable seconds, for a page whose real content only shows up well after it reports "complete." |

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

## Automation Tools — 1 present, 1 partial, 4 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Custom scripts / AI automation | **missing** | Running arbitrary JavaScript during refresh. Note this would need a `userScripts` permission and draws heavy review scrutiny. |
| Script marketplace | **missing** | A library of pre-built community scripts (LinkedIn auto-apply, price trackers, auto-fill, popup closers). Downstream of custom-script execution above; there is nothing to browse or install until that exists. Note: `autorefresh.io/script-marketplace` renders its script list client-side, so this count (9, seen once) comes from a screenshot at one scroll position, not a verified fetch — treat it as a lower bound, not a total. |
| Hotkeys | present | Three commands, rebindable via Chrome |
| Auto click targets (multiple) | **partial** | Loop's click automation is one target per job (coordinates or selector), firing on a timer or after load. ARP configures *several* elements to click in sequence during one refresh/detection cycle. Loop's single-target click plus `clickMatchTarget` covers the common case, not the sequence. |
| Cookie automation | **missing** | Setting/clearing/reading cookies before or after a refresh. No code touches cookies today; would need the `cookies` permission. |
| Run macro after detection | **missing** | Replaying a recorded sequence of actions (not just one click) when a watch fires. Loop's `onDetect` can click one target and stop the job — no recording, no sequence, no replay. |

## Account & Sync — 2 present, 1 partial, 1 missing

| Feature | Loop | Notes |
| --- | --- | --- |
| Sync settings | present | `chrome.storage.sync`, opt-in, no account. Syncs the global `settings` object only (theme, defaults, autostart URLs, webhooks, language) — job profiles, alert history and per-site settings stay local, and a very large autostart/webhook list can still hit sync's per-item quota. |
| Language / localization | present | Not an ARP feature to compare against, but worth recording here: nine translations plus an "auto" mode that follows the browser's own UI language. |
| Devices management | **missing** | Needs accounts and a backend |
| Settings profiles | **partial** | Loop has per-site profiles, but not named configuration sets you switch between |

---

## What is worth building next

Every item this file previously listed here has shipped as of 5.3.0:
refresh-a-predefined-URL ("Keep them open"), keyword templates, a
configurable after-load scan delay, and XHR-style partial refresh
(`reloadMode: 'xhr'`). Re-checked against the full ARP docs page again for
this pass (not just the earlier summary), in rough order of cost:

1. **A ready-made expression library.** Static content — a handful of
   pre-filled regex/CSS/XPath patterns (price, stock, sale text) a user can
   pick from before they've written their own. No new permission, no
   backend, purely a Settings → Page monitor UI addition alongside keyword
   templates.
2. **A true global default keyword list** that seeds every new site's Watch
   panel automatically, the way `defaultInterval`/`defaultMatchType` etc.
   already do — narrower than it sounds, since keyword templates (5.3.0)
   already cover the "reuse a saved set" half of this row.
3. **Multiple, sequenced auto-click targets.** The single-target case (the
   large majority of real usage) is already covered; this is "click A, then
   B, then C" in one job. No new permission — it's an extension of the
   existing `chrome.debugger` click path, just a list instead of one point.
4. **Cookie automation.** Read/set/clear cookies around a refresh. Needs the
   `cookies` permission, which is far less scrutinised than `debugger` or
   `userScripts` — low review risk relative to the rest of this list.

### Deliberately not recommended

- **Email alerts** and **device management** need a server, an account system
  and a privacy policy covering stored addresses. That is a product decision,
  not a feature.
- **Custom script execution**, and the **script marketplace** built on top of
  it, need the `userScripts` permission. It is the single most scrutinised
  permission in Web Store review, and combined with the `debugger` permission
  Loop already requests, it would put the listing at real risk of rejection.
  A marketplace additionally implies hosting and vetting other people's
  scripts — a moderation and liability surface, not just a permission.
- **Run macro after detection** is custom-script execution's sibling: a
  recorded action *sequence* is materially the same "replay arbitrary
  automation" surface as a script, just captured by clicking instead of
  typing. It inherits the same objection.
- **AI expression/script generation** needs a hosted model call — either an
  API key shipped in client-side code (extractable by anyone who unpacks the
  `.crx`) or a backend Loop would have to run and pay for. Neither fits a
  no-account, no-analytics extension with no server component today.
