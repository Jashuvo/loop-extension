# Changelog

Versions follow [semver](https://semver.org). The `version` field in
`manifest.json` is the source of truth and must move with each entry.

## 5.13.0

Added
- **The visual timer pill is bigger and can be dragged anywhere on the page.**
  Font size and padding grew (12px → 14px, more room around the buttons too);
  it's no longer pinned to the five preset spots (four corners plus centre)
  or nothing — grab it and drop it wherever, and it stays there across
  reloads, pauses, and even a worker eviction. Picking a preset position
  again in the popup is still the way back to a fixed corner.
- **A badge shows while a macro recording is running.** The popup that starts
  a recording closes the moment you click the page to record something on
  it, so there was no surface left saying a recording was even happening.
  The toolbar icon now shows a dot on that tab for the duration, restored on
  a worker eviction mid-recording too.

Fixed
- **Four spacing bugs where a control sat flush against the label, list, or
  banner above it, in the popup and Settings.** The macro editor's "Steps"
  label against its (empty) step list and the row that builds the next step;
  "Edit as JSON"'s textarea against the button that reveals it and the error
  note below it (which, being a `<span>`, was actually overlapping the
  textarea's own bottom edge rather than merely touching it); the "Additional
  click targets" section, entirely unstyled from the toggle above it down to
  the add-target form; Settings' Custom scripts warning banner against the
  script list below it. Also fixed: notification Title/Message sitting flush
  against each other, and two `.osub` variants elsewhere with the same root
  cause — `.osub` relied on `.gated` to supply `display: flex`, so every
  `.osub` that wasn't also `.gated` rendered as a plain block with its own
  `flex-direction`/`gap` silently doing nothing.
- **A permanent match highlight (`onDetect: 'stop'`) went stale and floated
  free of the text it was supposed to be marking.** `highlightMatch()`
  re-measures the marked word every 250ms so the ring tracks scrolling and
  re-renders, but the timer driving that re-measurement was capped at 30s for
  *every* highlight, including ones with no removal timeout to hand off to.
  Past 30s the ring froze at its last on-screen position and any further
  scrolling left it hovering over unrelated content instead of the match.
  Only a highlight with a real lifetime now stops tracking (right as it's
  removed); a permanent one keeps following for as long as the mark is up.

## 5.12.0

Added
- **Macro recorder.** Record a real sequence of clicks, typing, dropdown
  choices, key presses, scrolling, waits, and navigation into a named macro,
  or build one by hand (a step-type picker plus a raw JSON edit mode), then
  replay it on a keyword match — the same "on keyword match" trigger an
  Automation click target already fires on. New "Macros" accordion in the
  popup's Monitor panel, after Automation. Steps run as synthetic page
  interactions (`chrome.scripting.executeScript`), not trusted clicks — the
  same approach Custom scripts already use — so this works on Firefox too,
  no `chrome.debugger` involved. A macro starts disabled, like every other
  new automation entry in this popup. Job-level, like click targets and
  cookie rules — a macro is "this site's specific sequence," not a portable
  script.

## 5.11.0

Added
- **Recurring schedules now have a UI.** The URL-rule schedule engine
  (`{days, from, to}` windows, checked once a minute) has existed and worked
  for a while with no way to create or edit one short of importing a
  settings file. Settings → Autostart → URL rules gets a real "Add rule"
  form: a pattern, an optional day picker and from/to time window, and a new
  "run once, then turn this rule off" switch for a schedule meant to fire a
  single time. The popup's Schedules card, previously a permanent "0
  active," now counts real enabled schedules and its "Open schedules" button
  deep-links straight to the rule form in Settings.

Fixed
- **A schedule-started job that survived a Chrome worker eviction stopped
  being managed by its own schedule.** `restore()` hardcoded the restored
  job's `auto` flag to `false`; the schedule sweep only manages jobs with
  `auto: true`, so a job an eviction happened to catch mid-run kept
  reloading right past the window that was supposed to close it, silently,
  with nothing in the UI showing anything wrong.

## 5.10.0

Added
- **Named webhook presets.** A webhook can now be tagged Discord, Slack,
  Telegram, Mattermost, or ntfy — each shapes the request the way that
  service actually expects (Telegram's bot-token URL path and chat ID,
  ntfy's topic path and Authorization/X-Priority/X-Title headers, Discord
  and Slack's own field names) instead of Loop's one generic JSON body.
  Picking "Custom / generic" — still the default — sends the exact same
  payload every webhook has always sent; nothing changes for anyone who
  hasn't picked a service. The endpoint URL still pre-fills a guessed
  service the way it already guessed a display label, and the guess can
  always be overridden by hand.

## 5.9.0

Added
- **"Any change" watching now points at what changed, not just that it
  did.** `monitorMode: 'changed'` still compares the same reload-cheap
  fingerprint it always has to decide *whether* to alert, but now also
  diffs the current scan against the previous one to pull out the actual
  changed excerpt. With Highlight on, that excerpt gets outlined on the
  page like a real keyword match instead of nothing; the stop reason and
  desktop notification show the real text instead of the literal word
  "changed." Deliberately does **not** reach the webhook payload — that
  leaves the browser for a URL you supply, and page content has never gone
  out through it; the excerpt stays a highlight/notification-only,
  local-machine improvement.

## 5.8.0

Changed
- **Popup reorganized: less clutter in Monitor and Interval.** Click
  automation and Cookie automation now share one "Automation" accordion
  instead of two — Cookie automation was never its own section to begin
  with, just a toggle nested at the bottom of Click automation's config.
  "Scan method" folds into "Detection behaviour" (it was two rows and the
  same "how the text comparison behaves" family as case-sensitivity, not
  its own accordion's worth). "Alert settings" now starts closed like every
  other Monitor accordion instead of open by default. Interval's 15-row
  Options accordion is split into three labelled groups — Refresh
  behaviour, Timing & pacing, Interaction & scope — instead of one flat
  list.
- **The bug/feature-report compose box is now a generic, reusable dialog
  component** (`.dialogoverlay`/`.dialogcard`/`.dialogbody`/`.dialogfoot`)
  rather than a one-off — no visible change to it, just the groundwork for
  reusing the same show/hide/backdrop/Escape mechanics the next time
  something in the popup needs a modal.

## 5.7.0

Added
- **A selectable engine for Instant detection: Advanced (beta) or Basic.**
  Advanced is the existing behaviour, unchanged — a page-driven change is
  caught immediately, but a mutation within 800ms of your own click,
  keypress, scroll or typing is ignored, so it won't false-alarm on things
  you did yourself. Basic skips that guard on purpose: it reacts to every
  page change the instant it happens, including ones your own interaction
  causes — faster, but noisier. Off by default in the sense that nothing
  changes unless you pick Basic; every existing job keeps behaving exactly
  as it did. Picked from the popup's Monitor panel, right under "Instant
  detection"; switching modes on a running job takes effect immediately,
  no reload required.

## 5.6.0

Added
- **The script marketplace is now a real, standalone website** —
  `marketplace.html`, hosted on the project's existing GitHub Pages site —
  instead of a list fetched inline into the Settings page. Anyone can browse
  it without Loop installed at all. Settings → Custom scripts' "Browse
  marketplace" button now opens it in a new tab rather than rendering a list
  in place.
- **One-click install from that page**, for anyone who does have Loop: the
  page pings the extension (`chrome.runtime.sendMessage`, gated by a new
  `externally_connectable` manifest entry scoped to exactly that GitHub
  Pages origin — no new permission prompt) to detect whether it's installed,
  and an "Install to Loop" button sends the script straight into
  `customScripts`. Handled by a new named `handleExternalMessage()` in
  background.js, which treats everything the page sends exactly as
  untrusted as any other page's content: every field is coerced and
  clamped, an unrecognised trigger falls back to `afterLoad`, and the
  script always lands **disabled** regardless of what the page asked for —
  the page can add something for you to review, never switch it on. A
  browser without Loop (or without the extension detected) gets a "Copy
  code" fallback and a link to the Chrome Web Store instead.

## 5.5.1

Fixed
- **Custom scripts form had three spacing bugs, all from the same cause.**
  It's the first `.hookform` card with two bare `.row`s back to back
  (Execution timing, Enabled) — Webhooks and Templates only ever had one, so
  `.osec .row`'s 8px margin and `.card > .row + .row`'s 10px margin never
  had a chance to stack on top of `.hookform`'s own 12px gap. That row pair
  read as 30px where every other gap in the card is 12. Scoped a reset to
  `.hookform > .row` so it can't recur in this or any future hookform card.
- The reveal button ("Add New Script") sat flush against the form card it
  opens — nothing gave it a bottom margin, since every other hookform is
  always on the page rather than toggled into view.
- "Execution timing" used a beside-label style while its own sibling fields
  (Script name, URL pattern) use label-above — moved it to match, and added
  `.fld select` sizing alongside the existing `.fld input` rule.
- **Script marketplace's install list sat flush against the "Community
  scripts" card above it**, 0px between them. Webhooks and Templates put
  their `.hooks` list *before* the add-form card, so this exact adjacency
  (card, then list) never came up before. `.card + .hooks` now gets a top
  margin generally, not just here.
- **The notification Title/Message fields floated with no card around them**,
  between the boxed "Desktop notification" and "Sound" rows. Every other
  toggle-and-its-detail pair in the popup (Sound, Voice announcement,
  Auto-reload, …) shares one `.ostack` card — this was the one pair that
  didn't, for no documented reason. Wrapped it the same way.

## 5.5.0

Added
- **Custom scripts.** Run your own JavaScript on pages matching a URL
  pattern, at any of six moments: when the URL first opens, on every page
  refresh, right before a refresh, or when a watch finds/loses/changes its
  target. Whitelist or Blacklist the pattern — Blacklist runs everywhere
  *except* where it matches, the same inversion Rules already use. Uses
  `chrome.scripting.executeScript` with `world: 'MAIN'`, not
  `chrome.userScripts` — no new permission, no manifest CSP change, and it
  works on Firefox too. A script only ever gets full page access after you
  explicitly enable it: new scripts (including ones installed from the
  marketplace) are added disabled by default. Settings → Custom scripts.
- **Script marketplace.** A small catalog of ready-made scripts hosted as a
  static JSON file on GitHub Pages, fetched only when you click Browse —
  never automatically. Installing one adds it to Custom scripts, disabled,
  so you review the code before it runs.
- **Start at a specific date and time.** Alongside the existing Stop-at
  option, a job's very first reload can now be scheduled for a wall-clock
  moment instead of a delay — only the initial reload; every one after that
  still follows the normal interval.
- **Settings profiles.** Save the popup's entire current configuration under
  a name from the Interval panel, and re-apply it to any site later — a
  complete swap of every setting in one action, distinct from a site's own
  per-page memory.

## 5.4.0

Added
- **Ready-made expression library.** ~15 built-in starter patterns (element
  by ID/class, URL, email, currency, phone, date, XPath text/position
  patterns, multi-line "In Stock / Add to Cart"-style keyword sets) selectable
  from the Watch panel, alongside your own saved keyword templates.
- **Custom boolean AND/OR match expressions.** A keyword written as
  `##(term1|term2) (term3|term4)` matches only when one term from *each*
  parenthesised group is present — `|` is OR within a group, a space between
  groups is AND. Reports the one concrete term that actually matched, so
  highlighting and click-on-match keep working exactly as they do for a plain
  keyword.
- **A global default keyword list.** Settings → Page monitor's new "Default
  keywords" seeds a brand-new site's Watch panel automatically, the way
  `defaultInterval` etc. already seed everything else — and, matching the
  popup's own rule that adding a keyword by hand turns monitoring on, a
  non-empty default list does the same for a freshly seeded site.
- **Notification message templates.** Settings → Notifications' Title/Message
  fields (and the popup's own per-site override) accept `{keyword}`,
  `{event}` and `{website}` placeholders, substituted into the desktop
  notification, the voice announcement and the on-page banner alike. Blank
  keeps today's built-in text, unchanged.
- **Voice announcements.** Reads a match's title and message aloud through
  the same offscreen document that already synthesises alert tones, with a
  voice picker and a rate slider. Chrome only — this needs the same
  `chrome.offscreen` API the Sound feature already requires and gates on.
- **An on-page notification banner.** A toast drawn on the matched page
  itself — separate from the existing "outline the match" ring — that
  auto-dismisses and pauses that timer on hover. Fires for every alert kind,
  including `changed`/`lost`/captcha/error ones that have nothing on-page to
  ring.
- **Interactive controls on the visual timer overlay.** Play, pause, reset
  and stop buttons drawn directly on the on-page countdown pill, so a running
  job never has to be reopened in the popup just to pause it.
- **Multiple, sequenced auto-click targets.** Beyond the single configured
  click, a job can now carry a list of additional CSS-selector targets, each
  independently set to fire on every refresh or on a keyword match — and a
  match-triggered one can open the matched link in a new tab instead of
  clicking it in place. A job whose only targets are "new tab" ones never
  attaches `chrome.debugger` — it has no use for it.
- **Cookie automation.** Named rules — add, edit or delete a cookie by
  name/value — run immediately before or after each reload, gated behind
  their own switch so an imported profile carrying rules never runs them
  until you explicitly turn it on. New `cookies` permission (present in both
  the Chrome and Firefox builds; it's a standard cross-browser WebExtensions
  API, unlike `debugger`/`offscreen`/`power`).

## 5.3.1

Fixed
- **Explicit English option in the Language picker.** "Match browser" was
  the only way to get English, so a browser set to any other language had
  no way to ask for it back. `i18nResolveLang()` already treated an
  unrecognised value as English — the `<option value="en">` was simply
  missing from both selects.
- **Number fields no longer jump on scroll wheel.** Chrome nudges a
  focused/hovered `<input type="number">` on wheel scroll; a `wheel`
  listener in popup.js and settings.js now blocks it everywhere at once.
  Native spinner arrows are also suppressed in the shared base rule instead
  of only on the hero interval numeral.
- **Random range inputs no longer bunch to one side.** Min/max now split the
  card width evenly, matching the pattern Custom duration's h/m/s already
  used.
- **Keyword input no longer touches "No keywords yet."** The empty state
  had no margin of its own — it borrowed `.kwchips`'s margin, which zeroes
  out precisely when the empty state is showing.
- **Language dropdown in the popup header menu no longer truncates.** A
  bare `<select>` sizes to its widest *option* regardless of what's
  selected — wider than the whole label column had room for. Scoped to the
  popup menu only; settings.html reuses the same id in its own wider row.
- **Settings-page 2-up segmented controls (Any/All of these, Found/Lost/Any
  change, etc.) no longer leave dead space after the selected option.** A
  rule meant to size buttons to their label's content was catching the
  fixed-width `.wide2` variant too, so its buttons stopped filling the
  track evenly.

## 5.3.0

Added
- **XHR-style partial refresh.** `reloadMode: 'xhr'` fetches the page's own
  URL and swaps fresh markup into the live document in place, instead of a
  real navigation — faster, keeps your scroll position, and click automation
  never needs to reattach. Swaps the whole `<body>`, or one CSS selector's
  worth if you name one. Only redraws server-rendered content: a `<script>`
  tag never runs when it arrives via `innerHTML`, so a chart or a view a
  page draws with its own JavaScript won't update under this mode — that's
  the actual, permanent scope of the technique, the same limitation any
  tool built this way has.
- **"Keep them open"** (Settings → Autostart) — reopens a wildcard-free
  Autostart URL any time nothing currently matches it, checked on the same
  one-minute sweep Rules already use. "Refresh on browser restart" only ever
  reopened a closed tab once, at launch; this does it continuously, so a tab
  closed mid-session (or one that was never opened at all) comes back and
  starts refreshing without you visiting it yourself. Pressing Stop is still
  respected until you actually close the tab, exactly as it is for Rules.
- **Clicking a match notification now jumps to the match, not just the
  tab.** It re-locates and re-highlights the same keyword, reusing
  `highlightMatch()` — by the time a `requireInteraction` notification
  actually gets clicked, the original highlight has very possibly already
  faded or been wiped by a reload.
- **Multi-keyword match logic.** `matchLogic: 'any' | 'all'` — Found now
  needs every keyword present, not just one, when set to "All of these";
  Lost fires the moment even one goes missing rather than waiting for all of
  them to. Only shown once a job has two or more keywords; the default,
  `'any'`, reproduces the exact pre-5.3 behaviour for every existing profile.
- **Duplicate a running job to a new tab** from the Tabs panel — opens the
  same URL in a background tab, waits for it to finish loading, and starts
  the exact same config there.
- **A configurable delay before the after-load scan.** `afterLoadScanDelay`
  shifts the whole post-reload scan sweep later by N seconds, for a page
  whose real content only shows up well after it reports "complete" — every
  sweep before that point was scanning an empty shell.
- **Keyword templates.** Named, reusable keyword sets managed in Settings →
  Page monitor, distinct from a site's own saved keywords — apply one from
  any site's Watch panel instead of retyping the same list.

Fixed
- **A notification-creation failure was silently discarded.** `fireAlert`
  read `chrome.runtime.lastError` only to suppress Chrome's own "unchecked"
  console warning; a real failure (not the OS blocking the notification,
  which no extension can detect) now surfaces the same way a click, sound or
  webhook failure already did.
- **All five store screenshots** replaced with one consistent style — a
  heading, the real UI at native size, and dashed-line callouts naming
  specific features — and `04` now shows Click automation (real,
  `chrome.debugger`-trusted mouse input) instead of a second Monitor shot;
  Click had no screenshot at all despite being in the product name.
- **An Autostart URL written the encouraged, documented way — no scheme,
  e.g. `example.com/queue` — could never actually be reopened**, by "Refresh
  on browser restart" or the new "Keep them open" alike.
  `chrome.tabs.create({url})` needs a real scheme; the check that decided a
  pattern was concrete enough to open silently required one already be
  there, so the one format the Settings page itself shows as the example
  was exactly the format this never worked for.

## 5.2.0

Added
- **Delay before the first reload.** `startDelay` waits N seconds after Start
  before the countdown begins — every reload after the first still uses the
  normal interval, so it does not repeat.
- **XPath** as a fourth match type alongside text, regex and CSS selector. A
  leading `//` searches the whole document rather than being confined to a
  configured monitor area — that is how XPath itself works, not a Loop
  limitation, and the popup says so next to the picker.
- **Click the matched element.** `clickMatchTarget: 'element'` clicks wherever
  the keyword was actually found, reusing the same "prefer what's on screen"
  locator the highlight already uses, instead of always clicking a fixed
  configured target. The configured target stays the default.
- **Instant detection (experimental).** An opt-in `MutationObserver` reports a
  scan opportunity the moment the page changes on its own, instead of waiting
  for the next reload. This is deliberately not the `monitorInterval` polling
  this codebase already tried and reverted (see CLAUDE.md) — a DOM change
  within a fraction of a second of a click, keydown, wheel or typed input is
  dropped, and mutations under Loop's own overlays (the visual timer, the
  match highlight) are ignored outright, so it cannot reintroduce "fires on
  your own click." The cycle-based scan before each reload is unaffected and
  stays the default.
- **Sync settings across devices** (Settings → Data), via `chrome.storage.sync`
  — your browser's own sign-in sync, no account with Loop, off by default.
  Turning it on adopts whatever's already there from another device, or seeds
  sync from this one if nothing is. Only the global settings object syncs;
  job profiles, alert history and per-site settings stay local.
- The Tabs panel now shows time to the next reload per job, using data
  `listJobs()` already computed but never displayed.

Fixed
- **The Tabs panel's own counts could go stale mid-scan.** `instantDetection`
  and the existing cycle/after-load scans could now land at genuinely
  overlapping moments; two scans racing the same job's edge-triggered state is
  the exact bug a timer-based poll shipped once (see CLAUDE.md). Every
  `runMonitor()` call site is now serialized per job — a second scan arriving
  while one is in flight is skipped rather than raced.
- A leftover `.acc` selector in the popup's accordion wiring matched nothing —
  every accordion button carries class `grp` after an earlier rename. Harmless
  (`grp` alone already covered every case), but confusing to read.

## 5.1.9

Fixed
- **The Tabs panel froze its reload/click/match counts and paused state the
  moment you opened it.** Its 500ms auto-refresh checked
  `.navb.on` for the active panel — a class that does not exist anywhere in
  the markup (`.tab.on` is the real one) — so the refresh silently matched
  nothing and the list only ever updated on the next manual action (pause,
  stop) or by leaving the panel and coming back. Fixing that selector then
  surfaced a second bug it had been masking: the panel rebuilds its whole job
  list from scratch on every tick, which snapped a job's expanded detail row
  shut again about half a second after opening it. Expanded rows are now
  tracked separately from the DOM so a rebuild restores them instead of
  discarding them.

## 5.1.8

Added
- **Nine translations** — Spanish, Portuguese (Brazil), French, German,
  Italian, Japanese, Korean, Chinese (Simplified) and Russian — plus a
  Language picker in Settings and the popup header menu (`auto` follows the
  browser's own UI language). The manifest's store-facing name, description
  and shortcut labels are now `__MSG_*__` keys resolved from `_locales/`, so
  the Chrome Web Store and AMO listings localize too; the Firefox build's own
  (shorter) name and description got their own keys rather than reusing
  Chrome's, since that build can't click. English never touches a fetched
  file or a translation file at all — the shipped markup and source strings
  *are* the English fallback, so a slow/missing/broken locale file degrades
  to exactly what shipped before, never a blank string.

Fixed
- **The watcher could stop alerting on single-page apps after navigating
  back and reloading.** A route change and a real reload arriving close
  together could leave the job comparing the reload against a stale route
  URL, so a same-page reload was classified as "arrived somewhere new" and
  re-baselined instead of re-arming the edge trigger — a keyword sitting on
  the reloaded page then never alerted. The job now tracks the URL of the
  last genuine document separately from route changes, so a reload of the
  page the job is already on always re-arms, while a true navigation to a
  configured URL still adopts that URL's settings.

## 5.1.7

Fixed
- **Report a bug / Request a feature did nothing for some people.** Both
  were `mailto:` links, which depend on the reporter having a default mail
  app configured at the OS level — when they don't, nothing visibly happens
  at all, not even an error. Both now open a small compose box right in the
  popup (or Settings → About) and send straight through Web3Forms, so
  sending doesn't depend on anything installed on the reporter's machine,
  and a failure is something they're actually told about instead of silence.
  Support in Settings stays a `mailto:` — it's the user's own personal
  inbox, not something routed through a third party.

## 5.1.6

Added
- **Keep system awake**, next to Hard refresh in a job's Options. Opt-in per
  job, off by default: the OS is kept from sleeping for as long as *any*
  running, unpaused job asked for it, and freed the instant none do.
- Groundwork for a Firefox release: an `addons.mozilla.org` build
  (`./pack-firefox.sh`) alongside the existing Chrome one, sharing the same
  `background.js`/`popup.*` — see `CLAUDE.md` for what's different and why.
  Firefox has no equivalent to `chrome.debugger` or `chrome.offscreen`, so
  that build's popup hides Auto-click and Sound alerts with an explanation
  rather than shipping a degraded synthetic-click fallback; Reload, Watch,
  notifications, on-page highlighting and webhooks are unaffected. Also
  covers `gecko_android` (Firefox for Android — no permission here is
  desktop-only) and the `data_collection_permissions` declaration AMO has
  required since November 2025: `none` required, `browsingActivity`
  optional, for the webhook feature specifically and only while it's turned
  on.

## 5.1.5

Added
- **Buy me a coffee.** A quiet way to say thanks, never a paywall: reachable
  any time from the popup's header menu and from Settings → About, and
  offered alongside the existing "Rate Loop" nudge — which now shows both
  options together, once a tab has genuinely been used, rather than fielding
  two separate asks. Nobody sees this until they've already gotten value out
  of Loop, and the whole thing is a link to supportkori.com — no account,
  no payment details ever touch the extension. The header menu's three
  outreach actions (report a bug, request a feature, buy a coffee) sit as one
  compact icon row at the bottom of the menu, split off by a rule, rather
  than three more full-width rows on top of an already-tall menu.

## 5.1.4

Added
- **Expand any running tab in the Tabs panel** to see its full settings —
  page URL, reload cadence, click behaviour, watch condition and stop
  condition — without leaving the popup or reopening the panel for that page.
- **Dismiss a single alert** from the Tabs panel's Alerts list, instead of
  only "clear all."
- **Report a bug / Request a feature**, in the popup's header menu and in
  Settings → About. Both open a pre-filled email (browser/extension version
  included) addressed to a dedicated inbox — no account or server involved.

## 5.1.3

Fixed
- **A running job's reload timer could silently drop to the default interval.**
  Navigating (or an in-app route change) between two URLs that were both on the
  bare Autostart list, but neither had settings saved for it individually, was
  treated as "arriving at a page with its own settings" and reset the job to
  whatever `Default interval` says in Settings — the countdown you had running
  disappearing in favour of a number nobody set for that page. Matching the
  Autostart list only ever meant "a fresh tab here may start a job"; it now
  only adopts new settings on arrival when a rule or an actually-saved profile
  exists for the destination. Confirmed against tntdash.one, not just the
  offline fixture.
- **A single missed scan could hide every real match after it.** If the first
  read of a watched page failed — the scoped element not rendered yet, a
  mid-navigation race — that error was remembered and never cleared, because
  nothing ever cleared it on a *successful* scan. The popup's status banner
  prefers an error over a match, so a watcher that was actually detecting
  keywords correctly looked stuck on a stale failure from minutes earlier.

## 5.1.2

Added
- **A quiet "Rate Loop" nudge.** Shown in the popup only once a tab has
  genuinely been used — at least 100 combined reloads/clicks, and only after
  the extension has been installed for 3 days — and only while idle, so it
  never competes with a running job's own status line. Dismissible, and
  dismissed for good the moment you either rate or say not now. A permanent
  "Rate Loop" link also sits in Settings → About, next to Support.

## 5.1.1

Fixed
- **A stopped job could restart on its own, with no timer showing.** Suppression
  after Stop used to expire on a 5-second clock; the once-a-minute Autostart
  sweep would then treat the tab as merely idle and start it right back up —
  with no reload, click, or navigation involved. Suppression now only lifts on
  an actual page load of that tab (or the tab closing), never on a timer. The
  same protection now covers a job that ends on its own — reload limit reached,
  keyword matched with stop-on-detect, or its countdown finishing — since those
  were exposed to the identical resurrection.

## 5.1.0

A polish pass over every surface: the panels and settings sections that were
correct but read as unfinished.

Changed
- **Empty lists say what would fill them.** "Nothing here yet." under Refreshing
  and Alerts told you nothing; each empty state now carries an icon, what is
  missing and the one action that populates it. The same treatment reaches the
  settings page, where Autostart rules and Saved sites had no empty state at all
  after the popup's shared `::after` was replaced.
- **The match type moved above the keyword field.** It describes what you are
  about to type, so it sat in the wrong place under the list it produced.
- **"Clear all" only appears once there is something to clear**, and `stop all`
  / `clear all` drop their accent when their list is empty — an accent-coloured
  link still reads as the thing to press.
- **The keyword block dims while monitoring is off**, rather than looking live.
  Dimmed, not disabled: people fill in their keywords first and flip the switch
  second — and adding the first keyword now turns monitoring on, since that is
  the whole intent of typing one.
- **"Re-check" says when it is not in use.** Cycle scanning replaces the poll
  outright, so the field sat there live-looking while `background.js` ignored
  it.
- **The Remaining card is hidden unless a countdown is set.** With the mode Off
  it was a hero numeral spelling out "not running".
- **Things of different kinds no longer touch.** A standalone action — "Change
  shortcuts in Chrome", Import/Export URLs, the webhook buttons, "Test match
  now" — sat at the same gap as the rows above it and read as one more row that
  happened to be a button. Every such boundary now carries real space; the whole
  set was found by measuring, not by looking.
- **Dividers are visible.** The hairline between a switch and the setting it
  governs used `--sheen`, which also has to work as a light-mode surface fill
  and so could never be strong enough to divide anything. Separators now use
  their own `--rule` token.
- **The autostart reason gets its own tinted well.** It reports what happened
  rather than offering a control, and against a hairline at 9% it looked like
  the row above had overflowed.
- **Hotkeys rows look like every other row**: a mark, the command, and a plain
  sentence about what it does. They were showing the internal command id
  (`pause-job`) as their description, and the binding — the point of the row —
  was an 11px caption. It is now the row's value.
- **A value that qualifies the control above it now says so.** "0 seconds of
  quiet first" sat with its number well touching the segment it belonged to, and
  read as one broken control; the same shape appeared under "For … seconds".
  Both take the hairline their sibling row already had, and both now read as a
  sentence — "Wait for 0 seconds of quiet first".
- "Sound length → Keep playing → Once" said three contradictory things about
  the same control.

Added
- `test/gap_sweep.py` — walks every container, classifies each child as
  heading / list / row / action / prose, and reports any boundary between two
  different kinds with neither space nor a rule between them. It reveals the
  conditionally hidden rows first, which is where the ones the eye keeps missing
  live.

## 5.0.0

**The watcher checks once per cycle now, not on a timer.** This is a change in
how detection works, not a tweak — hence the major version.

Changed
- **The scan happens immediately before each reload**, and the alert with it, so
  the highlight is on screen while the page it refers to still is. The cycle
  runs: alert, highlight, hold a few seconds, reload, repeat — for as long as
  the "what to do on detection" setting says to keep going.
- **Polling is off while the cycle scan is on**, not merely defaulted off.
  Polling is what made the watcher react to the user's own clicks: expanding a
  sidebar puts new text in the DOM, and a scan on a timer cannot tell that from
  the page changing on its own. Changing the default alone would not have fixed
  an existing install — a site set up before this has `monitorInterval: 5` saved
  in its own profile and would have carried on polling — so the cycle scan
  suppresses it outright. Both settings are still there per site and globally.
- The cycle you start in is still the baseline, so a keyword already on the page
  when you press Start does not alert on the first pass unless you asked it to.

Added
- **Clicking the entry you are already on restarts that page's timer.**
  `chrome.tabs.onUpdated` only reports a URL *change*, so a `pushState` to the
  URL you are already viewing is invisible to it — which is why this looked
  impossible in 4.9.0. The page still calls `history.pushState`, so that is
  patched in the page's own world and relayed back. Injecting a `<script>` tag
  from the isolated world would have been simpler and is silently blocked by any
  page with a CSP; `world: 'MAIN'` is not.

Fixed
- Resuming a job on arrival restored the *previous* page's remaining time, so
  the old countdown ran out before the new page's interval started.
- The Start/Stop button now reads **Paused** in amber with its pulse stopped,
  rather than leaving the state to the small icon beside it.

## 4.9.0

Fixed
- **Arriving at a configured URL now does what you would expect**, which it did
  in none of these cases before. A job started *by hand* ignored the next page's
  settings entirely — only auto-started jobs re-targeted. A **paused** job
  blocked it outright, so nothing happened until you stopped or resumed. And an
  identical config counted as nothing to do, so the countdown never restarted.
  Landing on a page that has its own settings now applies them, resumes the job
  if it was paused, and restarts that page's timer from the top.
- **Navigating to a new page fired the keyword instantly.** Any navigation
  re-armed the watcher, so text already sitting on the page you arrived at
  counted as a detection — with a reload still minutes away and "alert on the
  first scan" switched off. Going somewhere new is now a baseline. Only a reload
  of the *same* URL re-arms, which is what that reset was for.
- **The countdown looked frozen above a minute.** It rounded to whole minutes,
  so a 3-minute interval sat on "3m" for a minute at a time and only started
  moving in the last one. It reads `2:40` and ticks.

## 4.8.0

Fixed
- **A single-page app re-alerted on every click.** `status: 'complete'` fires
  when an SPA changes its route — opening a sidebar, switching a channel — with
  no document load at all, and that was resetting the edge-trigger. So a keyword
  that never left the page alerted again every time you used the page, nowhere
  near the next reload. Measured on a route changing every four seconds: eight
  alerts, zero reloads. Only a genuinely new document re-arms the watcher now,
  detected with a marker on `window` that dies with the document — `changeInfo`
  and `tab.url` cannot tell a route change from a navigation.
- **Stop did not silence the alert it started.** A sound set to "until
  dismissed" kept looping after the job stopped, because `hushAlert()` was only
  wired to the notification being clicked or closed — the monitor off, the
  reloader off, and an alert still going.
- **A job that failed to detach wedged its tab silently.** `jobs.delete()` sat
  after `await detach(job)`, so a detach that threw left the job in the map with
  `running: false`: the popup reported it stopped while auto-start bailed at
  `jobs.has(tabId)` for the rest of that tab's life, with nothing in the log.
  Removal is now in a `finally`, and auto-start clears a non-running job rather
  than treating it as a reason to do nothing.

## 4.7.1

Fixed
- **A match marker outlived its job.** 4.5.1 made "stop on match" leave the mark
  up as the end state, but nothing ever cleared it — so a word stayed
  highlighted while the popup read "Stopped manually · 0 matches", which reads
  as an alert firing with the monitor switched off. Starting a job clears any
  mark from the previous run, and stopping by hand clears it too. Only a job
  that stopped *itself* on a detection leaves its mark up.

Added
- The popup shows the last autostart decision for the page you are on, right
  under the Autostart switch, so a page that does not start says why without a
  trip to Settings.
- `PARITY.md` — every feature documented at autorefresh.io/docs checked against
  Loop: 24 present, 8 partial, 9 missing, with a recommended build order.

## 4.7.0

Fixed
- **Stop disabled autostart for that tab permanently.** Suppression lasted until
  the tab navigated to a *different* URL, and `changeInfo.url` is only set when
  the URL actually changes — so reloading the same page never cleared it.
  Autostart worked once, you pressed Stop to try it again, and that tab was dead
  for the rest of its life. Reported as "worked only once on a fresh start, and
  didn't on any condition at all", and that is exactly what it did. Suppression
  now only covers the reload that was already in flight when Stop was pressed,
  and expires regardless after five seconds.
- **A running job carried the previous page's settings from URL to URL.** Five
  pages set up with five presets all ran with whichever one started first,
  because a tab that already had a job never consulted the new URL's profile.
  Arriving at a URL that has its own autostart settings now adopts them; a URL
  with none leaves the running job alone rather than interrupting it.

## 4.6.0

Added
- **Autostart now says why it did or did not fire.** Settings → Autostart lists
  the last 25 pages checked with the reason for each: no rule matched, the
  master switch is off, the tab was stopped by hand, the site's profile has
  nothing switched on, or it started. `maybeAutoStart()` has six separate early
  exits and only one of them said anything — to a console nobody opens — which
  made "sometimes it works and sometimes it doesn't" impossible to answer.
- In particular, a profile with reload, click *and* watch all switched off threw
  "Enable auto-reload, auto-click, or the page monitor" and that was swallowed
  as a console warning. It is now reported like any other outcome.

## 4.5.2

Fixed
- **"Stop on match" counted down for another two or three seconds first.**
  `onDetect` was applied at the *end* of `fireAlert`, after the desktop
  notification, the sound and the webhooks — and creating the audio document
  alone costs a second or two. The job really did halt, just visibly late, which
  reads as the setting not working. The halt now happens before any of that
  work; only the click-on-match still runs first, because stopping detaches the
  debugger it needs.
- **The pause button did not look paused.** It changed its tooltip and nothing
  else, so there was no way to tell the state from the panel. It now swaps to a
  resume glyph and fills, and reports `aria-pressed`.

## 4.5.1

Fixed
- **The highlight marked the wrong "market".** It took the first match in DOM
  order, and a large app carries a lot of text that is never drawn — collapsed
  menus, virtualised rows, accessibility-only labels in 0x0 clipped boxes. On
  Facebook that meant marking an invisible node and scrolling somewhere
  unrelated while the visible "Marketplace" sat untouched in the sidebar. It now
  prefers a match that is on screen, then one that is at least being drawn, and
  ignores text inside `<script>` and `<style>` the way the scanner already did.
  A text node inside a clipped box still measures, so the *element* is asked
  whether it is really visible.
- **The mark did not survive a re-render.** Styling the page's own element meant
  a React app took the style with it on the next render — measured at under
  600ms of a 5s lifetime. The mark is now drawn as our own overlay, tracks the
  text through re-renders and scrolling, and touches nothing in the page.
- The mark is redrawn black-on-yellow over the word, in the browser-find idiom.
  A translucent wash over dark text on a dark page was close to invisible.
- Scrolling to the match now only happens when it is actually off screen.
- **Stopping on a match cleared the mark a few seconds later.** Nothing is going
  to reload, so the marked word is the end state and now stays put. When the job
  continues, the next reload is held back eight seconds so it can be read.

## 4.5.0

Added
- **The matched word is washed as well as outlined**, and the next reload is
  held back for five seconds so it can actually be read. Outlining the
  containing element told you *roughly* where the match was; on a short interval
  the reload wiped it before you saw anything at all.

Fixed
- **A wedged tab silently ended a click job forever.**
  `Input.dispatchMouseEvent` waits for the renderer to acknowledge the event,
  and a throttled renderer — occluded window, machine under load — may never
  answer. The promise then neither resolved nor rejected: `doClick` sat
  mid-glide, its timer already spent, and the job stayed "running" while never
  clicking again. Observed while diagnosing something else, so it is real rather
  than theoretical. CDP calls now time out, which the click loop already knew
  how to recover from — it records the error and schedules the next attempt.

## 4.4.1

Fixed
- **The toolbar badge was still counting the scan, not the reload.** 4.4.0 fixed
  the popup's countdown and left `nextFireIn()` — which feeds the badge — taking
  the soonest of the three. So a 5m reload still showed a badge cycling
  5,4,3,2,1 off the scan interval. The badge is the surface you glance at most;
  it now shows the reload, like the panel.

## 4.4.0

Added
- **Alert on the first scan.** Off by default, matching the old behaviour: a
  keyword already on the page when you press Start is the baseline and raises
  nothing. On, the opening scan alerts like any other — which is what you want
  when you are watching a page precisely because it may *already* say the thing,
  and waiting a whole reload interval to be told so is useless. Per site in the
  Monitor panel, with a global default in Settings.

Fixed
- **"I set 5 minutes but it cycles every 5 seconds and never alerts."** Both
  halves were the panel misreporting a job that was working correctly.
- `NEXT` showed the *soonest* of the reload, click and scan countdowns. The scan
  interval is a default nobody sets, so a 5m reload beside a 5s scan read as the
  reload cycling every five seconds. It shows the reload whenever there is one,
  and names what it is counting down to.
- A keyword already on the page at Start left the job deliberately quiet, which
  is indistinguishable from broken. The popup now says so, and says what will
  change it.

## 4.3.2

Fixed
- **Editing anything while a job ran pushed the next reload back to a full
  interval, so it often never arrived.** The popup applies on every change, and
  `applyConfig()` restarted the reload, click and monitor countdowns each time —
  with a 30s interval and someone adjusting settings every few seconds the
  reload count stayed at zero indefinitely. Countdowns are now only restarted
  when the setting that governs their length actually changed, which is the one
  case where a new cadence is what was asked for. The stop deadline already
  behaved this way; the rest now match it.

## 4.3.1

Added
- **The extension id is pinned.** An unpacked extension derives its id from the
  folder path, so it changed whenever the folder moved — breaking bookmarks to
  the settings page and any autostart rule written against a
  `chrome-extension://` URL. A `key` in the manifest fixes it at
  `ocdgenlcgjdclhjngnbiifnfehcdcakd` on every machine. `pack.sh` strips that key
  from the Web Store build, which gets its id from the store's own key instead.

Fixed
- **The settings page still could not be scrolled.** 4.3.0 undid the `body`
  cap it inherits from `popup.css` but not `html { overflow: hidden }`, which
  that stylesheet also sets so the popup window can never grow a scrollbar of
  its own. The test missed it because `scrollTo()` keeps working when the root
  is `overflow:hidden` — it now asserts on computed `overflowY`.
- The reload-behaviour card was flush against its own edge: a second `.osub.col`
  rule appended later in the stylesheet overrode the indent, so nothing in the
  block lined up with the label above it. One rule now, and the dependent
  switch inside it gets a container instead of floating.
- The settings deep-link highlight used `requestAnimationFrame`, which does not
  fire while a tab is in the background.

Changed
- **The popup no longer asks for a webhook URL.** Endpoints live in Settings and
  are shared; the popup is a switch for whether this site posts to them, plus a
  Webhooks shortcut that opens Settings on the list and rings it. A per-site URL
  box meant pasting the same endpoint on every page you watched, and it could
  silently disagree with what Settings said.
- `options.html` / `.css` / `.js` renamed to `settings.*`, so the page's URL and
  the name it goes by finally match.

## 4.3.0

Fixed
- **The settings page could not be scrolled.** It shares `popup.css`, so when
  the popup became a flex column capped at 600px the settings page inherited
  `max-height: 600px; overflow: hidden` and clipped mid-section with no way to
  reach the rest. Both are undone explicitly now.
- The webhook Name field carried `.num`, which had become a 19px centred
  numeral face — beside a 14px monospace URL it looked like a different form.
  Both fields are one control at one height.
- A glyph in the header menu's labelled segment pushed it past the popover edge
  and it rendered on top of its own label.

Added
- **Auto scroll restoration.** Return to where you were after each reload
  rather than the top, with retries for pages that render their content after
  load. Off means top: Chrome restores scroll by itself on a same-URL reload,
  so the switch has to do something in both positions to mean anything.
- **URL change handling.** Follow a redirect, or go back to the URL the job
  started on.
- **What a click in the page does.** Nothing, pause, stop, or push the
  countdown back out to a full interval — optionally after a set quiet period —
  so a page you are reading does not reload out from under you. Typing in an
  input can be excluded.
- Webhook rows name their service from the URL (Telegram, Discord, Slack, ntfy,
  Make, Zapier, IFTTT) and carry a toggle, Test, edit and delete, with the URL
  the only part allowed to truncate.

## 4.2.0

Fixed
- **Autostart now fires every time, not most times.** `prefs` was loaded
  asynchronously at top level, so an `onUpdated` that *spawned* the worker read
  an empty `autoStartUrls` and quietly did nothing — the more idle the browser,
  the likelier the miss. Every listener now waits on a single `boot()` before
  touching `prefs` or `jobs`.
- Tabs that finished loading before the worker did — session restore, an
  extension reload, an eviction at the wrong moment — never fired a navigation
  event again and so were never picked up. A sweep of open tabs now runs at
  boot and on the existing one-minute alarm.
- Stop no longer comes undone by a worker eviction. The suppressed-tab set was
  memory-only, so a fresh worker started empty and the next sweep restarted
  everything the user had deliberately stopped. It is mirrored into session
  storage.
- **Clicks landed ~28px off.** Attaching the debugger raises Chrome's "being
  debugged" bar, which shrinks the viewport and reflows the page — measured on
  a live site, a centred control moved 28px. Coordinates were picked before
  that happened, so every coords-mode click aimed at stale geometry. The picker
  now attaches first and picks under the geometry the clicks will use.
- **The hero numeral was never a hero.** A generic `input[type='number']` rule
  sat later in the stylesheet with identical specificity and won the cascade,
  rendering the interval at 14px body text instead of its intended display
  size. Field styling is now a base layer above the components.
- **Two scrollbars.** The popup overshot Chrome's 600px cap by 2px — the 3px
  accent border was missing from a hand-tuned `max-height` — so the popup
  window scrolled alongside the panel. The body is a capped flex column now and
  the scroller derives its own height.
- The options page overwrote `settings` wholesale from a copy loaded at page
  open, silently deleting any Autostart URL the popup had added meanwhile. It
  repaints on external changes. Its `DEFAULTS` had also drifted from
  `PREF_DEFAULTS`, dropping four keys on save.
- **Alerts could go permanently silent.** `Number(x) ?? fallback` does not catch
  NaN, so an absent volume became NaN, was stored as JSON `null`, and read back
  as 0. Nothing in the popup showed a volume, so there was no way to discover it
  or undo it. Bad values now heal on load; a deliberate zero still sticks.
- **The popup's tone list was empty.** The built-in tones were never in the
  markup and `loadCustomTones()` only ever adds custom entries, so the dropdown
  rendered blank and no tone could be chosen.

Added
- **Settings menu in the popup header.** Focus mode, density and appearance are
  one click from where you are looking, instead of a round trip to a settings
  tab. They write global preferences, never the site profile.
- **Sound length.** Play once, play for N seconds, or keep playing until the
  desktop notification is clicked or closed. Web Audio has no global stop, so
  every scheduled node is tracked and cancelled on dismissal.
- **Sound from a URL.** Any audio file Chrome can play, fetched and cached by
  the audio document on first use. A 404, a non-audio response and an
  unreachable host each report which of the three went wrong, rather than
  Chrome's "Failed to fetch".
- Volume slider in the popup, per site, beside the tone and repeat count.
- Custom sounds are reachable from the popup: they appear in the tone list, and
  an "Add your own…" entry opens the settings page where they are uploaded.
- Timer position for the on-page countdown — the four corners or the centre,
  picked on a miniature of the page. Changing it moves a running pill straight
  away.

Changed
- Start and Stop are told apart at a glance: a true red rather than a second
  shade of the accent, a square rather than a triangle, and a pulsing dot while
  a job is live.
- Popup grown to 500px with the whole type scale raised. The interval reads at
  72px, and every standalone figure now uses the numeral face instead of mixing
  it with body text.
- **The icon badge is a clock again.** Anything between a minute and an hour
  rounded to `2m`, throwing the seconds away exactly where a countdown earns
  its keep. It now reads `1:52`, and the tooltip spells the remainder out.
- **The settings page uses the screen it is on.** It capped at 1000px, so a
  wide display got a narrow column framed by empty space; it now runs to 1560px
  and splits into two columns past 1180px, collapsing the rail into a wrapping
  chip row under 720px. Every rail entry and section heading carries the same
  mark, so a section is recognisable before it is read.

Removed
- "Buttons on top". With Start in the header it had nothing left to move, and
  its `display: flex` on `<body>` reordered the scroll container *above* the
  header when switched on.

Tests
- `test/run_tntdash.py` — 32 checks against the live tntdash.one, covering the
  redirect, client-rendered text, autostart from a cold worker, and the
  debugger-bar reflow. Kept out of `run_tests.py`, which stays offline-clean.
- `run_tests.py` grows to 334 checks: popup geometry against Chrome's 600px cap,
  the volume-coercion table, overlay positions, badge formatting, which
  configurations attach the debugger, and the full custom-sound path — a real
  WAV uploaded through the settings page, decoded, played, and cache-invalidated
  when it is deleted.

## 4.1.0

Changed
- **Reverted the single-page composer.** 4.0 collapsed each capability behind
  its switch, which read as features having been deleted — they had not (a
  control-by-control diff showed 58 before, 59 after), but a layout that makes
  people hunt is a bad layout regardless. The grouped, always-visible
  arrangement is back, with the identity work kept: pill tab rail, warm
  palette, icon tiles, and the signature numeral, now larger.
- Wider popup (440px) and roomier number fields, so four-digit coordinates and
  long values no longer clip.

Kept from 4.0
- Settings stay editable while a job runs; edits apply to the live job.

Added
- `INSTALL.md`, written for someone who has never side-loaded an extension.
- `./pack.sh --share` builds a hand-off zip containing the extension folder and
  that guide.

## 4.0.0

Changed
- **The popup is no longer a re-skin of the reference tool.** Four tabs named
  after feature categories made sense for a product that has to fill four tabs;
  this one composes a single job for a single page out of three capabilities,
  so it now says so. Reload, Watch for, and Click are cards on one page, each
  collapsing to a line of plain English — "every 5m", "3 phrases appear",
  "#btn every 12s" — with only what you switch on taking up room. Run-until and
  Remember-for sit below as quiet rows. Options read as sentences ("tell me
  when it appears, then pause") rather than as a settings grid.
- Wider popup (440px) with more separation between cards.
- Interval is a large numeral with steppers and preset chips.

Added
- **Settings stay editable while a job runs.** Locking the form was hostile —
  you notice the interval is wrong precisely because it is running. Edits now
  apply to the live job immediately, rebuilding its timers while keeping the
  counters and the deadline intact. The popup also stops repainting the form on
  every poll, which would have fought whatever was being typed.

## 3.6.0

Fixed
- **Pressing Start fired one alert and killed the job.** The opening scan was a
  real scan, so on a page that already contained the keyword it alerted
  immediately — and with the default "stop on detection" that ended the job
  before the first reload, which looked like the reloader never starting. The
  opening scan is now a silent baseline, and it is awaited before the monitor
  is scheduled (fired-and-forgotten, a slow scan resolved after the first real
  one and swallowed the alert).
- **Keywords could match text inside `<script>` and `<style>`.** `textContent`
  includes them, so a keyword appearing anywhere in a page's inline JavaScript
  matched forever and could never be seen to disappear. Script, style, noscript
  and template contents are now excluded from text scanning; HTML-source mode
  still sees them, by design.
- **Multiple webhooks all posted to the wrong URL** — an edit landed on the
  wrong line and left the original single-URL target in place.
- "No keywords yet" showed even when keywords existed: adding or removing a
  chip did not refresh the empty state.
- Alert volume was far too quiet. The default is now 100% and the tone carries
  make-up gain, since a bare oscillator at unity is much quieter than a system
  sound.
- A scan landing mid-reload no longer reports "Frame with ID 0 was removed" as
  a user-facing error.

Added
- **Per-page or whole-site settings.** Settings are per page by default; a
  switch applies them to the entire site instead, which clears the page-level
  override so the site one is what loads. Two queues on one dashboard can keep
  different intervals, or share one.
- **Multiple named webhooks**, each independently switchable, testable and
  editable, alongside the per-site webhook field.
- Autostart now takes effect on a tab that is already open, rather than only
  after the next navigation, and the settings page documents the supported URL
  pattern formats.

Changed
- Removed the keyword template chips, which overlapped and were not wanted.
- Own visual identity rather than a copy of the reference: a filled-pill tab
  rail (selected = filled container, per the MoneyMan charter) instead of an
  underline, a brand hairline across the top, and a round brand mark.

## 3.5.0

Fixed
- **The watcher missed single-page apps entirely.** A dashboard loads its shell,
  fires `complete`, then fetches the real content by XHR a moment later — so the
  one scan at load time saw an empty page and nothing ever fired again. Every
  load now sweeps at 0s, 1.2s, 3s and 6s, and the re-check interval defaults to
  5s instead of 0 (load only). This is why a keyword only ever matched on the
  very first start.

Added
- **Alarm on captcha** and **Alarm on error page** — alert when a challenge or a
  4xx/5xx page appears, keywords or not, edge-triggered like every other alert.
- **Action on detection**: keep going, pause, or stop. Replaces the plain
  stop-on-match switch, which is kept in sync underneath for older profiles.

Changed
- **Popup reorganised into four tabs** — Interval, Timer, Tabs, Monitor —
  matching the shape of the tool it is measured against. Start moved into the
  header, clicking folded into Monitor as "Click automation", and settings are
  grouped under labelled, collapsible headers with icon tiles. One scroll
  container under fixed chrome, with an inset thumb.
- Autostart for the current page is now a switch in the Interval options rather
  than a separate Rules tab; full rule and schedule management stays in
  Settings.

## 3.4.0

Fixed
- **The watcher alerted once and then went quiet.** Edge-triggering persisted
  across page loads, so on a reloading page the condition never "changed" again
  after the first hit. A reload is a new document, so the trigger now resets on
  each load — one alert per load, as expected. Within a single document the
  edge still suppresses repeats.
- **`skipRepeat` now defaults to off.** On by default it muted a keyword
  permanently after its first sighting, which compounded the above.
- **Settings are remembered per page, not per site.** `/chats/3` and
  `/chats/9` keep separate intervals, keywords and conditions. Query and hash
  are ignored so `?page=2` doesn't fork a config, and an origin-level profile
  from an older version still loads as a fallback.
- **Webhook payloads were unusable by existing templates.** They now carry
  `keyword`, `type` and `url` — the field names Auto Refresh Plus posts — so a
  Telegram or Zapier template keeps working. `title`, `host`, `at`, `event`,
  `mode` and `matched` come along too; page contents still never do.
- **Text matching covers the whole page.** The default scan mode reads every
  text node in the DOM, including hidden, collapsed and scrolled-away content,
  and now runs in same-origin iframes as well. "Visible" (rendered text only)
  and "HTML" remain as explicit choices.
- **The popup bled outside its box.** The footer used negative margins to reach
  the window edges; once a scrollbar appeared the viewport narrowed but the
  margins did not, so the footer overflowed on the three tallest panels. The
  scrollbar gutter is now reserved so the width never shifts.
- A segmented control in Settings clipped its longest label.

Changed
- Settings rows carry an icon tile, matching the reference layout much more
  closely.

## 3.3.0

Added
- **Custom alert sounds.** Upload your own audio on the settings page (1 MB
  each, five in total, kept locally) and pick it as the tone in the popup or as
  the default. Deleting one falls back to a built-in tone.

Fixed
- **Alert sounds were completely broken.** An offscreen document is granted
  only `chrome.runtime` — `chrome.storage` is undefined there. Reading storage
  from `offscreen.js` threw at load, which aborted the script before
  `onMessage.addListener` ran, so nothing was listening and every alert sound
  silently failed. Custom sounds now travel by message: the audio document
  answers `need: 'data'` the first time it sees an id and caches the decoded
  buffer afterwards.
- The first alert after the audio document was created could be lost, because
  `createDocument()` resolves before the document's script registers its
  listener. Sends now retry briefly.
- `playAlert` swallowed every failure. Errors now surface on the job.
- Guarded `chrome.debugger` access so a build without that permission still
  loads instead of taking the worker down at startup.

Verified
- `debugger` **cannot** be an optional permission — Chrome answers "Only
  permissions specified in the manifest may be requested." The store notes
  previously recommended that route and have been corrected.

## 3.2.0

Added
- **Settings page** (`options.html`) with sidebar navigation, mirroring the
  sections a user of this category expects: Time interval, Autostart,
  Countdown, Page monitor, Notifications, Hotkeys, Appearance, Saved sites,
  Data, About.
- Defaults for new sites — interval, jitter, hard refresh, visual timer, watch
  mode, match type, scan method, alert actions, tone and volume. A site with a
  saved profile ignores them.
- Autostart: "Refresh on URL opening" and "Refresh on browser restart", a bulk
  URL pattern list, and Import/Export URLs. Restart only reopens wildcard-free
  entries, because a pattern has no single page.
- Keyboard shortcuts: start/stop (Alt+Shift+R), pause/resume (Alt+Shift+P),
  silence alerts (Alt+Shift+S), listed with their live bindings and a link to
  Chrome's own shortcuts page.
- Editable interval presets, theme override (light/dark/system), compact
  density, buttons-on-top, focus mode, and a badge-countdown switch.
- Export and import of all settings as JSON, per-site forget, and a full reset.
- Gear button in the popup header.

Not included, deliberately: **Custom Scripts**. Running user-authored JavaScript
on pages is a Chrome Web Store rejection risk and a security footgun for a
one-person project. Synchronizing, Devices and Settings Profiles are account
features on the competitor's website rather than extension settings; Export and
Import cover the practical need without a backend.

## 3.1.0

Changed
- Renamed to **Loop**, listed as "Auto Refresh, Click & Page Monitor — Loop".
  Chrome Web Store weights the start of the title most heavily and shows only
  ~35 characters in search results, and every high-install competitor is
  keyword-led — so the keywords come first and the brand rides at the end.
- New icon in the MoneyMan language: an accentPrimary superellipse tile with a
  single bold circular reload arrow in warm near-black. No centre dot and no
  ornament — one glyph that reads as "reload" instantly and holds at 16px.

## 3.0.0

Added
- Interval modes: fixed, random min–max range, and custom `h:m:s`.
- Hero stepper with proportional increments and preset chips.
- Stop conditions: after N reloads, after a duration, or at a wall-clock time.
- Visual countdown overlay on the page itself.
- Live countdown on the toolbar badge, replacing the static `ON`.
- Pause and resume, per job, preserving time remaining on each timer.
- Tabs panel: every running job with pause/stop, plus a recent-alerts list.
- Keyword chips with regex templates, replacing the plain textarea.
- `skipRepeat` — mute a keyword after its first report.
- Webhook alerts. Metadata only; page contents are never posted out.
- Silence-alerts button that clears notifications and tears down audio.
- Optional day-and-hour schedules on URL rules, including windows that wrap
  past midnight.

Changed
- Rebuilt the UI on the MoneyMan design language: warm dark-first palette with
  a true light mode, Manrope and Chakra Petch bundled, switch rows, six-panel
  icon nav. No panel forces a nested scrollbar.

Fixed
- `plural()` produced "0 matchs".

## 2.0.0

Added
- Page watcher: Found / Lost / Any-change, over text, regex or CSS selector,
  scoped to the page or one region, against visible text or HTML source.
- Alert actions: desktop notification, synthesised tone, focus tab, outline the
  match, click on match, stop on match.
- URL rules that auto-start saved settings, with stop-suppression per tab.

Fixed
- URL patterns were anchored `^…$`, so `example.com/queue*` matched nothing.
- Nested panel scroller hid the alert settings.
- `picker.js` grew its `style.cssText` without bound on every mousemove.

## 1.0.0

Added
- Auto-reload on a timer, with jitter, hard reload, and a reload cap.
- Trusted mouse clicks via CDP `Input.dispatchMouseEvent`, by coordinate or
  selector, on a timer or after each load.
- Crosshair picker for coordinates and selectors.
- Per-origin profiles; session restore after worker eviction.

Fixed
- Intervals drifted by the duration of the click; scheduling is now anchored to
  when each fire was due.
- The Stop button fell below Chrome's 600px popup ceiling.
