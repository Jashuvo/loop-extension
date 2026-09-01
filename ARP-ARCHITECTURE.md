# Auto Refresh Plus — architecture & settings map

Auto Refresh Plus | Page Monitor (`autorefresh.io`), Chrome Web Store id
`hgeljhfekpckiiplhkigfehkdpldcggm`, version **9.1.7**, 2.8 MiB, 1,000,000
users, 4.9★ (22K ratings), 19 languages. This is a structural read of how
*it* is built and organised — not a feature scorecard. §10 below covers what
Loop has deliberately chosen not to build against it; this file is mostly
about layout and architecture instead.

**Method, stated plainly:** I did not install this into a live browser —
that crosses a line I hold regardless of how the request is phrased
(installing third-party executable code with broad site permissions). What
follows comes from downloading the extension's public `.crx` package
straight from the Chrome Web Store's own update endpoint and statically
unpacking it (no execution) — real `manifest.json`, all 5 HTML entry
points, the full 868-key `_locales/en/messages.json` string catalog, and
the minified `background.js` / `content-scripts/script.js` — cross-checked
against the store listing text and its 3 marketing screenshots. Section 7
marks what's directly confirmed vs. inferred from minified code.

---

## 1. Tech stack

| Layer | What it is |
| --- | --- |
| Framework | [WXT](https://wxt.dev) (Vite-based web-extension framework) + React. Evidenced by `_virtual_wxt-html-plugins-*.js` chunks, `wxt-shadow-root-document-styles`, and typed storage keys like `local:side_panel_enabled` — WXT's `storage.defineItem()` convention, not raw `chrome.storage` calls. |
| Validation | [Zod](https://zod.dev) is bundled (`ZodObject`, `ZodString`, `ZodDefault`, …) — config is schema-validated, not hand-clamped the way Loop's `normalise()`/`finite()` is. |
| Content-script UI | Rendered inside a WXT-managed **Shadow DOM root**, so the visual timer / highlight overlay is style-isolated from the host page. (Loop's overlay mounts straight on `documentElement` instead — see the `highlightMatch` note in [CLAUDE.md](CLAUDE.md).) |
| Clicks | **No `chrome.debugger` permission anywhere in the manifest.** ARP cannot fire OS-trusted (`isTrusted:true`) clicks the way Loop's CDP pipeline does — its "Auto-Click" and macro-recorder clicks are ordinary scripted DOM events. This is the single biggest architectural divergence from Loop. |
| i18n | Standard `_locales/*/messages.json`, 19 languages, 868 message keys in `en`. |
| Device fingerprint | A bundled UA-parser-style table (device vendors, OS families, CPU architectures) backs the multi-device sync UI (labels "Primary Device" / "Secondary Devices" with a device model). |
| Anti-sideload check | `background.js` contains a function that compares `chrome.runtime.id` against a short allowlist of known Web Store ids (own id, plus 2 more — base64-obfuscated in the source, not plaintext) and shows `developer_mode_msg` ("developer mode is not permitted… download from the official store") if it doesn't match. Loop does the opposite — side-loading is a first-class, documented install path. |

## 2. Extension surfaces (entry points)

| Surface | File → bundle | Purpose |
| --- | --- | --- |
| Toolbar popup | `popup.html` → `chunks/popup-*.js` | Main control panel — interval picker, monitor config, active-tabs list (per the store screenshots) |
| Settings | `options.html` → `chunks/options-*.js` | Opens `open_in_tab: true` — a full tab, same call Loop made for Settings |
| Side panel | gated by stored flag `local:side_panel_enabled` | Optional alternate surface to the popup, off by default |
| Offscreen document | `offscreen.html` → `chunks/offscreen-*.js` | Audio playback — same reason Loop has one (MV3 service workers have no `AudioContext`) |
| Remote-config review page | `external.html` → `chunks/external-*.js` | Full-tab diff/approve screen for a config change *proposed by the autorefresh.io website* (§5) |
| Site-access grant page | `permissions.html` → `chunks/permissions-*.js` | Explains and requests the optional host permission for one specific site |

## 3. Feature architecture, by domain

### Refresh engine
- **Interval modes** as a 3-tab switch: Predefined / Custom (h:m:s) / Random (min–max).
- **Countdown Timer**: two named sub-modes, Duration vs. Date & Time — a *one-shot* start/stop control.
- **Schedules**: a separate, recurring-by-weekday feature (start time, day picker, auto-stop, auto-disable-after-first-run) — distinct from the one-shot Countdown Timer above. This is a 4th time-control concept Loop doesn't have a direct equivalent of (Loop's rules carry a time window, not a weekly recurrence).
- **Visual timer**: on-page countdown, 5 named docking positions, pause/resume/restart, rendered in the shadow root.
- **Refresh Type**: Full Page vs. XHR — same two reload modes as Loop's `reloadMode`; XHR is Pro-gated here (`partial_page_pro_required`).
- Hard refresh (bypass cache), refresh count limit, pause/stop-on-interaction.
- **Redirection handling**: explicit modal choice between "Follow All Redirects" and "Follow Canonical URL" — not automatic.
- Captcha detection and Error-page detection, each with its own alarm-sound toggle.
- **Cookie automation**: add/edit/delete cookies before or after each refresh, with a "pick an existing cookie from this site" helper — Loop has the same feature (5.4.0), gated behind its own `cookieRulesEnabled` switch.

### Page Monitor engine
- **3 monitoring modes** as tabs: Found / Lost / Custom (any change).
- **Two selectable detection engines** — `Basic` and `Advanced (beta)` — shipped side by side, with a tooltip explaining the beta core is faster and works across all 3 modes. Loop has a single detection engine.
- **Match source**: Visible text vs. HTML source, with the UI itself warning the source-scan option is "intended mainly for developers… slower and not recommended for everyday monitoring."
- **5 expression syntaxes**, each with its own help dialog and 3 worked examples: Normal (plain keywords), Custom (`##` + boolean AND/OR/NOT), Regex (`$` prefix), XPath (`@@` prefix), CSS selector.
- **Templates**: 9+ ready-made expressions (restock alert, price detector, ticket availability, add-to-cart button, …) plus a separate personal "Your Expressions" library.
- Real-time detection (checks during refresh, not just after), wait-for-content-load delay, skip-repeated-keyword, continue-refreshing-after-alert.
- Custom-area monitoring via CSS selector or element picker; highlight + auto-click the matched keyword; window-focus-on-detection.

### Automation, beyond simple refresh
- **Auto-click targets**: a list of independent click targets, each with its own trigger — "Each refresh" or "When alert triggers" — i.e. click automation is decoupled from detection and can run on a plain timer.
- **Macro recorder** — the deepest automation feature found. Records real interactions (`macroRecord`) or is built by hand; step types are Click, Fill input, Select option, Press key, Hover, Scroll, Wait, Wait for element, Go to URL, Reload page, Open tab. Steps are drag-reorderable, individually toggleable, editable as raw JSON, and independently testable (`macroTest`) before being wired to run after a detection.
- **Custom Scripts + AI Script Generator + Script Marketplace** — the same 3-tier shape Loop shipped in 5.5.0, plus an AI-generator step (natural language → JS) Loop doesn't have. Backed by one shared AI-chat surface (`aiSendPrompt` / `aiGetState` / `aiClearChat`, state persisted under `arp_ai_chat_state_v1`) that also powers the AI Expression Generator — one assistant, two entry points.
- **Hotkeys** — configurable global keyboard shortcuts (`getHotkeys` / `runHotkeys`).

### Alerts & notifications
- Push notification, Window-focus-on-detection.
- **Email alert** — explicitly rate-limited: a visible "Emails sent today: X / Y" counter and an upgrade prompt once the daily cap is hit.
- **Webhooks with named presets baked in**: Discord, Slack, Telegram, Mattermost, ntfy, plus a generic custom endpoint. Loop's webhook is one generic POST; ARP pre-formats payloads per service.

### Account, sync & remote config
This is the most structurally distinctive part of the extension — nothing here has a Loop equivalent.

- **Cloud account**: email/password login, session tokens (`refreshBearerToken`, `refreshSession`, `getSession`, `signOut`), email verification.
- **Primary/secondary device model**: one device holds canonical settings (`userRole: 'master'` internally); secondary devices join with a sync key and mirror it. The UI calls these "Primary Device" / "Secondary Devices," but the code still literally uses `slave` for the follower role, and a locked field on a secondary device shows "You cannot modify this option because you are a slave user."
- **Settings Profiles**: multiple named config sets, assignable per device.
- **Remote-config review/approve flow**: the *autorefresh.io website itself* can propose a configuration change to the installed extension over `externally_connectable` — global options, a domain-specific rule, or a brand-new custom script. Nothing is applied silently: `external.html` renders a diff (`Field` / `Current` / `New`, grouped as Global Options Changes / Domain Configuration / Custom Script (Add New)) and the user must click **Approve & Apply** or **Reject**. A proposed script is restricted to *adding* a new one — the copy is explicit that it "never silently overwrites existing scripts." Pending requests carry Source/Created/Expires metadata and sit in extension storage (`arp_ai_review_pending`) until acted on.

### Monetization / gating layer
Threaded through the whole UI rather than isolated to one screen: inline `premium_tag` badges on gated controls, a "Go Premium" modal with a feature list and pricing, a 7-day free trial, promo/discount banners, a post-downgrade **grace period** flow (warns before Pro features are cut off, then forces a choice — Upgrade or "Disable Premium Features" — once it expires), and a "Premium features in use on free plan" nag. Loop has no paid tier, so this entire layer has no counterpart.

## 4. Manifest & permissions

```json
"permissions": ["notifications","tabs","storage","unlimitedStorage",
                 "contextMenus","scripting","alarms","webRequest",
                 "cookies","sidePanel","offscreen","power"],
"optional_host_permissions": ["http://*/*","https://*/*"],
"content_scripts": [{ "matches": ["*://*.autorefresh.io/*"], "run_at":
                       "document_start", "world": "ISOLATED" }],
"externally_connectable": { "matches": ["*://*.autorefresh.io/*"] }
```

- Host access to arbitrary sites is **optional and requested per-site at
  runtime**, not a blanket `<all_urls>` grant up front — notably more
  conservative than Loop's static `host_permissions: <all_urls>`.
  `permissions.html` is the dedicated screen for that per-site grant flow
  (`checkDashboardPermissions` / `requestDashboardPermissions`).
- The one *statically declared* content script only runs on ARP's own
  `autorefresh.io` domain — it's the dashboard-sync bridge, not the page
  monitor. The actual monitor/timer/highlight/macro engine
  (`content-scripts/script.js`, 565 KB, +1 MB of scoped CSS) is injected
  on demand via `chrome.scripting` into whichever tab the user starts a job
  on — the exact "declare `scripting`, inject on demand" pattern Loop uses
  for custom scripts, except ARP uses it for its entire monitoring surface.
- `web_accessible_resources` opens `assets/*`, `content-scripts/*`, and
  `_locales/*` to `<all_urls>` (needed since the monitor script can land on
  any site), but scopes `script.css` to `*.autorefresh.io` alone with
  `use_dynamic_url` — a fingerprint-resistant asset URL for their own site
  only.
- `externally_connectable` is locked to exactly one origin
  (`*.autorefresh.io`) — the identical one-origin lockdown Loop uses for
  `marketplace.html` in its own manifest, for the same reason.
- No `debugger` permission (see §1 — no trusted clicks) and no
  `userScripts` permission (their custom-script execution, like Loop's,
  goes through `chrome.scripting.executeScript` instead).

## 5. Storage & config model

- Storage keys are namespaced by area using WXT's `local:` / `sync:`
  prefix convention (e.g. `local:side_panel_enabled`), read/written through
  typed `storage.defineItem()` accessors rather than raw
  `chrome.storage.local.get/set` calls.
- Per-domain configuration exists as a first-class concept
  (`getDomainConfig`, `domain_config`, `domain_option`) alongside a global
  options object — conceptually the same **prefs vs. profiles** split Loop
  documents in [CLAUDE.md](CLAUDE.md), independently arrived at.
- Custom-script targeting uses an explicit whitelist/blacklist mode per
  script (`ext_type`: `Whitelist` / `Blacklist`) rather than Loop's single
  unanchored-pattern model.

## 6. What Loop does differently, at a glance

| Axis | Loop | Auto Refresh Plus |
| --- | --- | --- |
| Clicks | `chrome.debugger` + CDP → real `isTrusted:true` clicks | No debugger permission → scripted (non-trusted) DOM clicks only |
| Host permissions | Static `<all_urls>` | Optional, granted per-site at runtime |
| Monetization | None — fully free | Freemium: trial, grace period, per-feature gating, daily email cap |
| Sideloading | First-class, documented (`INSTALL.md`) | Actively blocked outside known store ids |
| Multi-device | Not a feature | Account-based primary/secondary sync with a remote-config approve/reject flow |
| Detection engine | One | Two, user-selectable (Basic / Advanced-beta) |
| Content-script UI isolation | Mounted on `documentElement` | Mounted in a Shadow DOM root |
| Config validation | Hand-rolled `normalise()` / `finite()` clamps | Zod schema validation |

## 7. Detection mechanism, traced through code

This is the part worth being precise about, since it's the product's core.
Unlike the rest of this file, which mostly reads labels and permission
lists, this section is reconstructed from tracing actual function bodies in
`content-scripts/script.js` and `background.js`, so it's named at the
"minified identifier" level (`fo`, `lo`, `anyTimeDetection`, …) rather than
ARP's own vocabulary.

**Two algorithms, chosen per domain.** A single dispatcher —
`e.domainOptions.monitorAlgorithm === 'new' ? to(e) : so(e)` — picks between
the "Advanced (beta)" engine (`to`, config value `'new'`, and — worth
noting — the actual **default** for new installs, not an opt-in) and the
legacy one (`so`, config value `'legacy'`, what the UI calls "Basic") per
the toggle in §3.

**Traced both engines' internals — the marketing claim holds up.** "New
beta core... faster, smarter detection" (the tooltip copy quoted in §8) is
not just a label; the two engines are genuinely different implementations,
not the same logic behind a flag:

- *Keyword matching (Found/Lost).* Legacy's matcher (`xo`) handles plain-
  text and its `##`-boolean syntax by **building an XPath query string from
  the keyword and running it via `document.evaluate`** — case-insensitivity
  comes from XPath's own `translate(text(), 'ABC…', 'abc…')` idiom, and the
  `##` boolean groups get flattened into a chain of XPath `contains(text(),
  …) or contains(…)` clauses by a separate regex-scraping helper (`bo`).
  Functional, but it means every plain-text keyword check pays for a full
  XPath evaluation, and the boolean logic never runs as actual JS logic.
  The new engine's matcher (`Ra`) instead does plain-text and `##`-boolean
  matching as native JS string/array operations (`.includes`, `.every`,
  `.some`) against a pre-scoped text index, and reserves XPath evaluation
  for keywords that are actually `@@`-XPath expressions. Its `$`-regex path
  also checks every same-origin iframe (`La(t)`), where legacy's regex path
  only checks the top document's `innerText` — a real capability gap, not
  cosmetic, and consistent with the "works across all selections" claim.
  Both engines route genuine `@@`-XPath expressions through
  `document.evaluate` the same way — that part doesn't differ, because
  XPath syntax has to run through the XPath engine regardless.
- *"Any change" (Custom mode).* Legacy (`wo`/the `type=='2'` branch inside
  `Eo`) detects a change with a **hand-rolled recursive parallel tree-walk**
  (`I(nodeA, nodeB)`) comparing two sanitized DOM trees child-by-child via
  `firstChild`/`nextSibling` and bailing at the first point they diverge.
  That's a positional walk, not a real diff — inserting or removing a
  single node early in the page shifts every later sibling's position in
  the comparison, so it has no principled way to tell "one thing changed
  here" from "everything after this point looks different." The new engine
  (`Xa`) instead calls a real diff algorithm — `za()` instantiates a
  vendored diff-library class (`new ca({...})`) and runs `.diff(oldHTML,
  newHTML)` on the two sanitized, serialized snapshots, then walks the
  actual diff hunks to find one that qualifies under the user's
  Visual/Source setting. This is the one place the difference is most
  clear-cut: a real diff (handles insertions/deletions correctly) versus a
  positional tree-walk (doesn't).
- Both engines funnel into the same output shape
  (`{result, keyword, url, pattern}` via the shared `Oi()` formatter) and
  the same post-match steps (scroll-to-keyword, highlight, auto-click a
  link) — the divergence is entirely in *how a match is found*, not in what
  happens once one is.
- One thing legacy does that the new engine's traced path doesn't: `Eo`
  (legacy FOUND) re-derives the exact highlighted substring by running a
  fresh case-insensitive `RegExp('\\b'+key+'\\b')` against the matched
  element's `innerHTML` before highlighting it. `Za` (new-engine FOUND) just
  highlights whatever `Range` its matcher already returned. Minor either
  way, but it's the one spot legacy does *extra* work the new engine
  doesn't need, rather than the reverse.

**The cycle scan is debounce → check → (maybe) observe, not a plain
timer.** The core function (`fo`) does, in order: cancel any previous
observer/timer; wait a **hardcoded 800ms**; run the match check once; if it
didn't match, arm a `MutationObserver` on the target node (the user's
custom-area selector, or `document.documentElement` if none is set) and
re-run the same check on *every* mutation batch until one matches, then
disconnect. That MutationObserver *is* what "Real-Time Detection"
(`anyTimeDetection` — a Zod-validated boolean, default `false`) actually is.
It's armed and disarmed per-tab from the background via `listenMonitorChanges`
/ `clearObserver` messages, re-synced around pause/resume and each refresh
cycle — the same shape as `rearmAfterRefresh()` in this codebase.

**The observer has no visible interaction guard.** Loop's own
`instantDetection` MutationObserver is deliberately narrow *because* an
unguarded one "has the identical blind spot polling did — it cannot tell
the user's own click from the page changing itself" (see [CLAUDE.md](CLAUDE.md)):
it drops any mutation within `SUPPRESS_MS` of a click/keydown/wheel/input,
and ignores mutations under Loop's own overlay nodes. In `fo`/`lo`, the
callback runs the match check unconditionally on every mutation record —
there is no click/keydown/wheel debounce and no exclusion list visible
anywhere in that function or its callers. Two things narrow the blast
radius without a guard existing: the observer only watches the configured
custom-area element (when one is set, `document.documentElement` otherwise),
and ARP's own overlay UI lives inside a Shadow DOM root, whose internal
mutations a light-DOM observer can't see at all — so their own visual timer
can't self-trigger it the way an unguarded observer over `documentElement`
would. But a user's own DOM-mutating interaction with the *page itself* —
expanding an accordion, a live-filtered search box, a client-rendered cart
count — still mutates the light DOM under `document.documentElement` and,
on this evidence, would re-run detection immediately. I could not find a
suppression window anywhere in the traced call path, but a 565KB bundle
means I can't rule one out being applied elsewhere either — this is a real
open question, not a confirmed bug, and it's the one place ARP's detection
architecture looks less defended than Loop's own equivalent feature.

**Their own document-death guard mirrors Loop's, independently.** The
captcha-detection observer (a separate MutationObserver, only watching for
`childList` additions) guards its own re-entrancy with
`window.__captchaMonitoringActive` — a flag on `window` that dies with the
document, the exact "window marker" trick `isFreshDocument()` in this
codebase uses for the same reason (see [CLAUDE.md](CLAUDE.md)). Convergent
design, not a borrowed one — worth knowing your own solution independently
checks out.

**XHR refresh mode's actual mechanism is unresolved.** `pmOptions.refresh
=== '2'` (their XHR mode) branches into a distinct function before a fixed
~150ms settle wait and then the normal detection check — so it is a real,
separate code path, not just a relabeled full reload. What that function
actually does — replay the page's own AJAX/XHR calls, or fetch + swap
markup the way Loop's `xhrRefresh()` does — I could not pin down from static
tracing; the one `webRequest` listener I found in `background.js` turns out
to be wired to **Error Page Detection** (watching `main_frame` navigation
errors/completion), not to XHR-refresh at all, which rules out my first
guess that `webRequest` was how they observe the page's own AJAX traffic.
Left as an open question rather than a claim either way.

## 8. Popup & Settings — feature organization map

**Method for this section specifically:** ARP's popup and options pages are
React SPAs bundled into single minified JS chunks — there is no server-
rendered markup to read the way Loop's own `popup.html` can be read line by
line (§2 above). What follows is reconstructed from three things: the
popup bundle's own tab-configuration code (found directly, high
confidence — see below), the 3 marketing screenshots on the store listing
(real rendered UI, not mockups), and the *ordering and prefix clustering*
of the 868-key string catalog. Treat the tab structure itself and the
"what feature lives near what other feature" grouping as high confidence;
treat exact visual order *within* a tab's content as medium confidence;
treat the options-page map as lower confidence still — no screenshot
covers it, so it's string-clustering alone. Anything below marked
"unconfirmed" is inferred from a key's *existence*, not from seeing it
rendered.

**Correction, stated plainly:** an earlier pass of this file claimed the
popup has no tab navigation — a continuous two-column scroll. That was
wrong, caught by re-reading the popup bundle directly. The actual code
(`chunks/popup-*.js`) builds this exact array:
```js
c = [
  {id:`time-interval`, label: e(`interval`), icon: Ye},
  {id:`countdown`,     label: e(`timer`),    icon: Qt,
   notVisible: !t.timercheck || (t.timercheck && t.enableTimer===false && t.enableSchedules===false)},
  {id:`active-tabs`,   label: e(`tabs`),     icon: ht},
  {id:`page-monitor`,  label: e(`monitor`),  icon: xt, eyeIcon: s},
]
```
driven by a `useState`/`useEffect` `activeTab` hook — a real, ordinary
tab-switcher, with **the same 4 tabs, same names, same order** as Loop's
own: Interval, Timer, Tabs, Monitor. (Loop's own tab names were originally
modelled on an older ARP layout, per the project's own history — so this
isn't a coincidence, it's lineage, confirmed to still hold in the current
shipped version too.) Two behavioural details worth keeping: the Timer tab
hides itself entirely — not just empties out — when neither a countdown
nor any schedule is configured (`notVisible`, above), and the Monitor tab
carries an `eyeIcon` badge that lights up once a keyword expression
(`checkme`) is set. The 3 screenshots reproduce individual tabs' content
(Interval and Monitor, most likely, plus a third showing alert-related
controls), not "two columns of one continuous scroll" — the grouping
already recorded below is still accurate, it was just mis-labelled as
sections of one screen rather than as separate tabs.

### Popup (`popup.html` — matched against ARP's `time-interval` /
`countdown` / `active-tabs` / `page-monitor` tabs)

**Header bar** (present across the whole popup, not one section):
- An account menu (avatar icon) opening: theme (Light/Dark/System),
  view mode (**Command** vs **Classic** — two distinct popup layouts,
  switchable; which one the 3 screenshots show is unconfirmed), **Focus
  Mode** (hides secondary UI chrome), and whether the Start/Stop/Pause/
  Resume buttons sit in the header ("Buttons on top") — this is ARP's
  equivalent of Loop's own `#menu` header-prefs concept, arrived at
  independently.
- A "What's New" bell/notification center — release notes plus a small
  feed of account-status notices (trial ending, promo, update available,
  premium-in-use-on-free-plan, secondary-device status).
- A "Go to top" affordance, implying the popup itself scrolls internally
  rather than paginating.

**Interval tab** (`time-interval`; this is the "Flexible Refresh Options"
screenshot, confirmed layout — left column bullets, right column live
controls):
- *Refresh Interval Mode*: 3-way card picker — Predefined / Custom /
  Random — each a mini-card with its own one-line description, confirmed
  from the screenshot pixel-for-pixel.
- *Choose Time Interval*: a preset-chip grid (5s/10s/15s/5m/10m/15m in the
  screenshot) plus a "Default Time Interval" numeric field with its own
  edit icon.
- Below that (bullets confirmed on-screen, sub-controls unconfirmed in
  detail): Countdown Timer (Duration vs Date&Time sub-modes), Visual Timer,
  Hard Refresh, Refresh Limit, Pause & Resume behavior, URL Handling
  (redirect-behavior radio: Follow All Redirects / Follow Canonical URL),
  Captcha & Error detection toggles, Prevent Sleep.
- *Refresh Type* (Full Page / XHR) — appears as its own card in **both**
  this section and the Monitor section below (confirmed: it's visible in
  both the "Flexible Refresh Options" and "Advanced Page Monitor"
  screenshots) — makes sense given it governs both what a plain reload does
  and what a monitor cycle reloads before scanning.
- **"Options" — a real collapsible card** (`collapsible:"time-interval-options"`,
  confirmed directly in the popup bundle's component tree, not inferred —
  same generic collapsible-card component the whole popup uses, covered
  below). Literally titled "Options," same as Loop's own `ivOpts` accordion
  trigger — an independent structural echo, not a coincidence of naming
  alone.
- *Cookie automation is not here* — corrected below; it's nested inside the
  Monitor tab's "Automation" card, not the Interval tab. An earlier pass of
  this file had it as "unconfirmed whether it nests inside this section,"
  inferred from string-clustering alone; direct code confirms neither guess
  was right.

**Monitor tab** (`page-monitor`; the "Advanced Page Monitor" screenshot,
confirmed layout for the top of it, and by far the largest string cluster —
120+ keys). The tab is built from a real, reusable collapsible-card
component (two versions actually coexist in the bundle, `AO` and `L3` —
almost certainly the Command-view/Classic-view pair from the header menu,
same underlying data either way) — this is **directly read from the
component tree**, not inferred from screenshots or string order, and it
overturned two claims an earlier pass of this file made with lower
confidence. Confirmed section list, in render order, each its own
collapsible card (title / `collapsible` id / default state / gating):

| Section | `collapsible` id | Starts | Notes |
| --- | --- | --- | --- |
| *(ungrouped, above the cards)* | — | — | Refresh Type card, Monitoring Mode (3 cards: Found/Lost/Custom + the Basic/Advanced-beta engine picker, §7), Keywords + Templates button — matches the screenshot |
| Monitored area | `monitored-area` | — | a nested child (`searchInPage`) is Premium-gated; the section itself may not be |
| Alert settings | `alerts` | **open** | matches this file's own earlier (correct) guess, and — worth noting — this is the one place Loop's own reorg (§ elsewhere) now *diverges* from ARP: Loop starts this section closed, ARP keeps it open |
| Detection behaviour | `detection-behavior` | closed | Real-Time Detection, Continue Refreshing, Skip Repeated, Wait for Content, Highlight Keyword, Window Focus, Match Visible/Source all live here, confirmed by the `*_switch_desc` key cluster |
| **Automation** | `auto-clicker` | closed | title is literally `click_automation_title`, **Premium-gated, added in 9.0.9** — contains the full click-target config *and*, nested at the very bottom as a plain toggle (not its own card), **Cookie automation** — confirmed by direct code, not inference |
| **Macros** | `macros` | closed | title `macros_title`, **Premium-gated, added in 9.1.7** — the exact version this file was built from, i.e. a brand-new feature at analysis time |
| Scan method | `find-mtr` | closed | its own separate card, not merged into Detection behaviour the way Loop's reorg merges the equivalent pair |

**Correction, stated plainly:** an earlier pass of this file claimed
Cookie automation's location was unconfirmed, and separately claimed
**Macros "reads as its own dedicated screen rather than an inline
accordion, given the complexity."** Both were wrong. Cookie automation is
a plain nested toggle inside the *Automation* card (confirmed by reading
the code right after the "Add Another Click" list — `IW,{isPremium:!0,
id:"cookie_automation", label:e("cookie_automation_label"), ...
checked:t.cookieAutomation}` sits directly inside the same `AO`/`L3`
Automation block). And Macros uses the **exact same collapsible-card
component** as every other section here — same `AO`/`L3`, same
`collapsible` mechanism, no separate route, no modal, nothing in the
bundle suggesting a dedicated screen. The "reads as" reasoning in the
original claim was a plausibility guess from the feature's complexity,
not evidence — and it was wrong. This is the second real correction this
file has needed (the first was the tab-bar claim in §ARP tab list above);
both came from checking the actual component tree instead of trusting
screenshots and string order, and both were caught by the user's own
direct pushback, not by re-checking my own work unprompted.

**Expression Templates dialog** (opened from the "Templates" button,
confirmed as a distinct modal by its own `templates_*` key cluster — this
one genuinely is a separate screen, unlike Macros): tabs for **Ready-made**
(9+ built-in templates: restock alert, price detector, ticket availability,
add-to-cart button, etc.), **Your Expressions** (a personal saved library,
add/edit/delete), a **Syntax** helper (per-type worked examples for
Normal/Custom/Regex/XPath/CSS, quoted in §3), and an **AI** button (the AI
Expression Generator chat).

**Schedules — confirmed to live in the Timer tab**, not unconfirmed as an
earlier pass of this file had it: the Timer tab's own `notVisible` logic
(quoted above) hides the tab only when *both* `enableTimer` and
`enableSchedules` are off, meaning Schedules is a second, independent
feature of that same tab alongside the Countdown Timer — a day-of-week
recurring-refresh list ("Add Schedule" plus a list of existing schedules,
each showing selected days, start time, auto-stop,
auto-disable-after-first-run), separate from the Countdown Timer's one-shot
Duration/Date&Time modes.

**The "Tabs" tab (`active-tabs`)** — this is a full top-level tab, not a
subsection, matching Loop's own Tabs panel concept exactly (both in name
and in kind — a list of jobs, not a settings surface). Two lists: "Alerts"
(tabs that triggered a monitor match, dismiss/clear-all) and "Refreshing"
(tabs currently auto-refreshing, hover to pause/restart/stop) — confirmed
as Premium-gated beyond a count (`active_tabs_upsell_unlock`: "Unlock with
Premium to see them"), which is the one place monetization gates a whole
list rather than a single field.

**Monetization layer** (cross-cutting, not a section): inline
`premium_tag` badges on individual gated controls throughout every section
above, a "Go Premium" modal, trial/promo/grace-period banners in the
header notification area — see §3's "Monetization / gating layer" for what
it contains; it is not confined to one screen.

### Settings / Options page (`options.html`)

Far less evidenced than the popup — no screenshot shows it, so this is
string-clustering only, and should be treated as a rough sketch, not a
verified layout.

- **Extension Settings** heading, with **Appearance** (theme) and
  **Language** (a picker, 19 languages) sub-sections — the global-prefs
  analog of Loop's own Settings page.
- **Pricing / Subscription** — plan details, upgrade entry point.
- **Support Ticket** / **Report Bug/Feedback** — a compose flow, distinct
  from a Loop-style direct `mailto:`.
- **Hotkeys** — configurable global shortcuts; grouped with Automation
  Tools in the store's own marketing copy, but nothing in the string
  catalog pins it to popup vs. options specifically — options is the more
  likely home given hotkeys are typically a one-time, account-wide
  configuration rather than a per-job setting.
- **Account & Sync** — the least evidenced part of the entire map. The
  store listing and §3 describe Primary/Secondary devices, a Sync Key, and
  Settings Profiles in detail, but the string catalog has no distinct
  `device_*` or `profile_*` key cluster the way every other feature does —
  only two indirect mentions inside premium-upsell copy
  (`premium_device_sync`: "Manage up to 3 devices",
  `premium_priority_support`: "Different settings profiles", a key name
  that doesn't match its own message). Either that UI renders its labels
  from data rather than static keys, or it wasn't fully captured by this
  method — this is the one area where a live walkthrough would add real
  information rather than just confirming pixel order.

## 9. Confidence notes

- **High confidence, directly read**: `manifest.json`, permissions, all 5
  HTML entry points and their bundle references, the complete 868-key
  English string catalog (so every setting/help-text label above is a
  literal in-product string, not paraphrase).
- **Medium-high confidence, inferred from minified code**: message/action
  names (`startRefresh`, `macroRecord`, `cookieAutomation`, …), storage-key
  naming, and library fingerprints (Zod, WXT storage, a UA-parser-style
  table) — enough to be confident of the *pattern*, not the exact
  implementation line-by-line.
- **High confidence, directly read function bodies**: the §7 comparison of
  the two detection engines (`to`/`Xa`/`Za`/`Qa`/`Ra` for "new"/Advanced,
  `so`/`ao`/`Eo`/`wo`/`xo` for legacy/"Basic") is read from the actual
  matcher and diff-dispatch functions, not inferred from naming — including
  confirming `'new'` is the real default value, not `'legacy'`.
- **A real error, corrected**: §8 originally claimed ARP's popup has no
  tab navigation. Wrong — a direct read of the popup bundle found a plain
  `useState`/`useEffect` tab array with the exact same 4 tabs, names, and
  order as Loop's own (Interval/Timer/Tabs/Monitor). The original claim
  came from over-reading 3 screenshots as "two columns of one continuous
  scroll" without checking for tab-switching code, when the screenshots
  were almost certainly individual tabs' content the whole time. Left in
  here on purpose rather than quietly fixed — it's not the only claim in
  this file that turned out flatly wrong, not just under-evidenced, and
  neither was caught by re-checking my own work unprompted.
- **A second, larger error, corrected**: §8 also claimed Macros "reads as
  its own dedicated screen rather than an inline accordion," and left
  Cookie automation's location as an open question. Both wrong, found the
  same way as the tabs error — reading the popup bundle's actual component
  tree instead of trusting a plausibility guess. Macros uses the identical
  reusable collapsible-card component (`AO`/`L3`) as every other Monitor
  section; Cookie automation is a plain toggle nested inside the same card
  as Click automation. Both corrections are written into §8's table
  directly, not just noted here. Two real errors in one file, both from the
  same root cause (screenshots + string clustering treated as sufficient
  evidence for structural claims they couldn't actually support) and both
  caught by the user pushing back, not by this file re-checking itself —
  worth remembering next time this method is reached for again.
- **Not independently verified**: pixel-level popup/settings layout beyond
  what the store's own 3 marketing screenshots show (Flexible Refresh
  Options, Advanced Page Monitor, Alerts & Notifications panels). I did not
  click through a live, running copy of the extension — see the method
  note at the top for why. If you install it yourself, I can drive the
  installed copy live via computer-use on your screen and close that gap.

## 10. Scope decisions — what Loop deliberately hasn't built

Folded in from the now-deleted `PARITY.md`, which tracked this feature-by-
feature against ARP until every buildable gap it found closed (named
webhook presets, recurring-schedule UI, and the macro recorder all shipped
in 5.10.0–5.12.0). What's left is left on purpose, not by omission:

- **Email alerts** and **device sync/management** (ARP's Primary/Secondary
  device model with a Sync Key) both need a hosted backend, an account
  system, and — for email specifically — a privacy policy covering stored
  addresses. That's a product decision, not a feature Loop's client-only
  architecture can add by itself. Loop's own `chrome.storage.sync` is
  symmetric and account-free by contrast: any signed-in device can edit the
  shared `settings` object directly, nothing pushes from a "primary" to
  "secondaries."
- **The AI Script Generator** feeds arbitrary natural-language-generated
  code straight into script execution. It inherits the same "only run code
  you've read" posture custom scripts already carry — a generator that
  writes the code *for* you undermines the one thing that safety posture
  depends on, so it doesn't get a pass just because custom-script execution
  itself turned out to be low-risk (see §6 and §9's reassessment history).
- **The AI Expression Generator** is the one AI-adjacent feature that *is*
  a reasonable build, just not one that belongs in this repository: it's a
  bring-your-own-API-key tool that only ever outputs a match expression
  (regex/CSS/XPath) for a field Loop already knows how to run — no new
  extension permission, no model cost to Loop, no arbitrary-code-execution
  question at all. ARP hosts it as a separate companion webpage rather than
  in-extension code, and building Loop's equivalent the same way is a
  standalone webpage project, not an extension change — the only reason it
  hasn't shipped alongside everything else here.
