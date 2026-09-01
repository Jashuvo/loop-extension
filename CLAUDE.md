# CLAUDE.md

Chrome MV3 extension. Reloads tabs, fires CDP-level trusted clicks, watches
pages for keywords, alerts. Vanilla JS — no build step, no dependencies.

## Read before editing

Don't re-derive these. They cost real debugging time to establish.

- **Clicks go through `chrome.debugger` + `Input.dispatchMouseEvent`**, not
  synthetic DOM events. That's the whole point: pages see `isTrusted: true`.
  It forces the "being debugged" bar and conflicts with DevTools on that tab.
- **That bar reflows the page.** Attaching costs ~56px of viewport; on a
  vertically centred layout a control moved 28px. So coordinates must be picked
  *with the debugger already attached*, or every click aims at stale geometry.
  Selector mode is immune — it re-resolves after attaching.
- **Nothing may read `prefs` or `jobs` before `boot()` resolves.** A worker is
  usually spawned *by* the event it is handling; read too early and you get
  `PREF_DEFAULTS` with an empty `autoStartUrls`. Every listener awaits `boot()`.
- **Every auto-start decision is recorded in `autoStartLog`** and shown in
  Settings. It has six silent exits; debugging it by guesswork does not work.
- **Navigation events are not a reliable auto-start trigger** — they miss any
  tab that loaded before the worker did. `sweepAutoStart()` on the one-minute
  alarm is the net, not a nicety.
- **`changeInfo.url` and `changeInfo.status: 'complete'` arrive in *separate*
  `onUpdated` events.** Testing `info.url` inside the `complete` branch never
  sees it — compare against a URL stored on the job instead. This is why a
  running job never picked up the next URL's preset.
- **Suppression after Stop must lift only on evidence of a real load, never on
  a clock.** It exists to stop a reload that was already in flight from
  restarting the job — that's what the `loading`-status check with
  `SUPPRESS_INFLIGHT_MS` is for, and it fires on a same-URL reload too, so
  there's no need to also time it out. A wall-clock backstop was tried once
  (`SUPPRESS_MAX_MS`) and it was the actual bug behind "the page reloads
  itself even though I stopped it and no timer is showing": the once-a-minute
  `sweepAutoStart` sweep outlives any expiry short enough to feel safe, so it
  silently resurrected every tab the user had stopped by hand, with no
  navigation involved at all. Don't add the backstop back. The same rule
  applies to a job that ends *itself* — reload cap reached, keyword matched
  with `onDetect: 'stop'`, countdown deadline — every one of those calls
  `suppress()` too, because to the sweep an untracked tab is indistinguishable
  from one that was never started. Any new way a job can end needs the same
  call, or it's this bug again under a different trigger.
- **`suppressed` is mirrored to session storage.** In memory only, an eviction
  restarts every job the user deliberately stopped.
- **`applyConfig()` must not restart a countdown that did not change.** The
  popup applies on every keystroke and toggle; restarting the reload timer each
  time means a long interval never elapses while anyone is using the panel.
  Only rebuild a timer when the settings governing *its* length changed.
- **`chrome.debugger.sendCommand` can hang forever, not just fail.** A renderer
  that has been throttled never acks an input event, and the promise neither
  resolves nor rejects — `doClick` then sits mid-glide with its timer already
  spent and the job never clicks again. `cdp()` races every call against
  `CDP_TIMEOUT_MS`; a rejection is recoverable where a hang is not.
- **Repeating timers anchor to when a fire was *due*,** via `nextDelay()`. If
  you reschedule after the work completes, click duration (~500ms) is added to
  every gap and "every 1s" silently becomes 1.5s.
- **MV3 evicts idle workers at ~30s.** Two defences: a 20s `chrome.*` ping while
  a job runs, and a 30s `chrome.alarms` heartbeat that calls `restore()` from
  `chrome.storage.session`. Don't remove either.
- **A correct job that says nothing looks broken.** `status()` reports
  `watchArmed`, and the popup explains a watcher that is quiet because its
  keyword was already present. `alertOnFirstScan` opts out of the baseline
  entirely.
- **Countdowns show the reload, not the soonest one.** Picking the soonest is
  defensible and wrong: `monitorInterval` is a default nobody sets, so a 5m
  reload beside a 5s scan reads as the reload cycling every 5s. This applies to
  *both* surfaces — the popup's `NEXT` tile and `nextFireIn()`, which feeds the
  toolbar badge. Fixing one and not the other is how 4.4.0 shipped half a fix.
- **`highlightMatch` must not trust the first match, or the page's own DOM.**
  Big apps carry undrawn text (collapsed menus, a11y labels in 0x0 clipped
  boxes) ahead of the visible copy, and a text node inside a clipped box still
  measures — ask the *element* via `checkVisibility()` plus a non-zero rect. The
  mark is our own overlay on `documentElement`: styling the page's element loses
  it to the next React render, measured at under 600ms of a 5s lifetime.
- **`locateMatchPoint()` duplicates `highlightMatch()`'s locator instead of
  sharing it, on purpose.** `chrome.scripting.executeScript`'s `func` is
  serialized to a string and re-run standalone in the page — it cannot close
  over or call another background.js function, injected or not. Two injected
  functions that need the same "prefer the on-screen occurrence" rule keep two
  copies of it; changing the rule means changing it in both.
- **`startDelay` only ever governs the call to `scheduleReload()` made
  directly from `startJob()`.** It is not a property of the schedule itself —
  every reload after the first is scheduled from inside `scheduleReload`'s own
  `setTimeout` with no explicit delay, which is what makes it fall through to
  the normal `reloadDelay(cfg)` on its own. Do not thread `startDelay` through
  `applyConfig()` or a resume path; those are not "the first reload."
- **`onDetect` must halt the job before `fireAlert` does its work,** not after.
  The notification, the sound (which may have to create the offscreen document)
  and the webhooks all take real time, and the countdown keeps running through
  them — a two-second-late stop reads as a broken setting. Only
  `clickOnMatch` may precede the halt, since stopping detaches the debugger.
- **`status: 'complete'` is not proof of a new document.** A single-page app
  fires it on route changes too, and resetting `lastCondition` there re-alerts
  on every click the user makes. `isFreshDocument()` uses a `window` marker,
  which is the only thing that reliably dies with the document.
- **A job must never linger in `jobs` with `running: false`.** It reports as
  stopped while blocking auto-start for that tab silently and permanently.
- **A navigation is not a reload.** Landing on a new page baselines the watcher
  (`baselineHere`); only a reload of the same URL re-arms it. Alerting on text
  that was already on the page you just opened is not a detection.
- **`reloadMode: 'xhr'` never fires `chrome.tabs.onUpdated` at all** — nothing
  actually navigates, so none of the "a fresh document arrived" machinery runs
  on its own. It does not need most of it to anyway: the interaction watcher
  (`window`-level listeners), the visual timer (mounted on `documentElement`),
  and `instantDetection`'s `MutationObserver` (watching `document.body` itself,
  not a node `body.innerHTML =` replaces) all survive an in-place swap
  untouched, because none of them are anchored to a node the swap destroys.
  Only the three things that generically key off "new document" — the
  watcher's edge state, the after-load click, the after-load scan sweep — are
  re-run explicitly, by `rearmAfterRefresh()`, called from both this path and
  the real `onUpdated` one. Don't re-derive this by re-pushing the other three
  "just in case": it was checked once, deliberately, and doing it anyway is
  merely redundant rather than wrong, which makes it an easy, silent thing to
  add back without noticing it was never needed.
- **`xhrRefresh()` cannot make a page's own script redraw anything.**
  `element.innerHTML = html` never executes `<script>` tags in `html` — that's
  the browser's behaviour, not something this codebase controls — so 'xhr'
  reload mode only ever refreshes server-rendered markup. A chart, a live
  view, anything a page's own JS draws client-side, silently stops updating.
  This is the actual, permanent scope of the feature, not a bug to chase.
- **Never clear `lastCondition` before an `await`.** The scheduled scan lands in
  the gap, sees an undefined edge state and alerts. Let
  `runMonitor(baseline:true)` set it — that is the only atomic point.
- **Detection is cycle-based, not polled.** `scanBeforeReload` scans just before
  each reload and *suppresses* `scheduleMonitor` — changing the default was not
  enough, because a profile saved earlier carries its own `monitorInterval`. Polling made the watcher fire
  on the user's own clicks — expanding a menu adds text to the DOM and a timer
  cannot tell that from the page changing itself. `job.scanned` stops the
  highlight hold turning the deferred fire into a loop that never reloads.
- **The cycle you start in is the baseline.** Re-arm only once `job.reloads > 0`,
  or a keyword already present alerts on the first pass and defeats
  `alertOnFirstScan: false`.
- **`instantDetection`'s `MutationObserver` is not the polling bug reborn, but
  only because of two specific guards.** A raw observer has the identical
  blind spot polling did — it cannot tell the user's own click from the page
  changing itself — so `watchDom()` drops any mutation within `SUPPRESS_MS` of
  a click/keydown/wheel/input, and ignores mutations under Loop's own
  `__mcr_*` overlays outright. That second guard is not optional: the visual
  timer repaints every 250ms and the match highlight re-measures on the same
  cadence, and without excluding them "instant detection" is a quarter-second
  poll of nothing. Both guards live in the page-side injected function, not in
  background.js, because the decision has to be made before a message is even
  sent.
- **`instantDetectionEngine: 'basic'` is the one deliberate exception to the
  guard above, and it must stay that way.** It exists because a competing
  extension's equivalent observer has no input-recency guard at all — faster
  to fire, but it also alerts on the user's own page interactions. `'basic'`
  reproduces that tradeoff on purpose, as something the user opts into
  per-job; `'advanced'` (the default) keeps the full guard. "Fixing" `'basic'`
  by quietly re-adding the `SUPPRESS_MS` check would just make it a second
  copy of `'advanced'` and defeat the reason the setting exists. The
  `__mcr_*` self-exclusion guard is unconditional in both modes — it isn't
  a detection-quality tradeoff, just correctness against the observer
  self-triggering on Loop's own overlay repaints.
- **Every `runMonitor()` call site shares one mutex (`beginScan`/`endScan`),
  not just the cycle scan.** `instantDetection` can land at genuinely
  arbitrary times — including mid-flight of the cycle scan, which clears
  `job.lastCondition` synchronously before its own `await` specifically so a
  second scan can't land in that gap (see the note above this one). Once
  `instantDetection` existed, that second scan became a real possibility
  instead of a hypothetical. A scan that loses the mutex race is simply
  skipped, not queued or retried — the next trigger (reload, sweep, or another
  mutation) catches up.
- **`chrome.tabs.onUpdated` cannot see a `pushState` to the same URL.** The
  history patch in `watchRoutes()` can. It must go in `world: 'MAIN'` — a
  `<script>` tag appended from the isolated world is blocked by any page CSP,
  silently.
- **Watch alerts are edge-triggered** — one alert per transition, re-armed when
  the condition clears. `skipRepeat` additionally mutes a keyword permanently
  once reported; the two interact, so test both.
- **URL rule patterns are unanchored** on purpose. Users type
  `example.com/queue*`, not `https://example.com/queue*`.
- **`picker.js` runs in the isolated world.** Its `__mcrPickerActive` guard is
  invisible from the page's main world — assert on the DOM instead.
- **Audio needs the offscreen document.** Workers have no `AudioContext`; tones
  are synthesised in `offscreen.js`, not shipped as files. Web Audio has no
  global stop, so every scheduled node is tracked in `live` — that is what makes
  "play until dismissed" cancellable.
- **`Number(x) ?? fallback` is a trap.** `??` misses NaN, `Number(undefined)`
  *is* NaN, JSON writes NaN as `null`, and `null` reads back as 0. That silenced
  every alert with no UI to show why. Use `finite()`, which treats null and ''
  as absent but keeps a deliberate 0.
- **The popup's `<select id="alertTone">` needs its built-ins in the markup.**
  `loadCustomTones()` only ever adds and removes `[data-custom]` options.
- **Popups cap at 600px tall and get no scrollbar of their own.** Overshoot by
  a pixel and Chrome scrolls the window *beside* the panel's scrollbar. `body`
  is a flex column at `max-height: 600px` and `.scroll` derives its height from
  what is left — don't reintroduce a hand-tuned `max-height`, it will forget the
  3px accent border again. Never add a nested scroller inside a panel.
- **`popup.css` is shared with the settings page.** It sets `html{overflow:hidden}`
  and caps `body` at 600px so the popup can never grow a second scrollbar; the
  settings page has to undo both in `settings.css` or it cannot be scrolled by
  hand at all. `scrollTo()` still works when the root is `overflow:hidden`,
  which is exactly why a test asserting on a programmatic scroll passed while
  the page was unusable — assert on computed `overflowY` instead.
- **`requestAnimationFrame` does not fire in a background tab.** Anything that
  has to run when a page opens behind the current one — the settings deep-link
  highlight — needs a timeout, not a frame callback.
- **Field styling is a base layer near the top of `popup.css`.**
  `input[type='number']` has class-level specificity, so beside the components
  it ties with `.heronum` / `.num` and wins on source order alone. That is how
  the hero numeral spent several releases rendering at 14px.
- **Anything in `popup.css` reaches the settings page too**, including things
  that only look like popup furniture. `.list:empty::after` was the only empty
  state Autostart rules and Saved sites had; replacing it with `.blank` markup
  in the popup silently left two settings sections rendering a heading and
  nothing else. Grep both HTML files before removing a shared rule.
- **`--sheen` cannot be a divider.** It doubles as a light-mode surface fill, so
  it is pinned at 9% on dark — every hairline drawn with it reads as absent, and
  a note under a switch looks like the row above overflowed. Separators use
  `--rule`; `--sheen` stays for fills and ring shadows.
- **Different kinds of thing must not touch.** A standalone action under a list
  of rows at the list's own 6-8px gap reads as one more row. `test/run_tests.py`
  cannot see this, so `test/gap_sweep.py` does: it walks each container's
  children, classifies each as heading/list/row/action/prose, and flags any
  boundary between *different* kinds under 14px. It found four the eye had
  already passed over twice. Side-by-side flex children and the deliberate
  `.ostack` hairline show up as hits — read the list, don't chase it to zero.
- **A master switch that greys out its section stops people configuring it.**
  `.gated` (opacity + `pointer-events: none`) is right for a detail like the
  timer position, wrong for the keyword list — everyone fills in keywords first
  and flips the switch second. `.dimmable` is the softer form: dimmed, still
  live. Adding the first keyword turns `monitorEnabled` on, since that is what
  typing one means.
- **Custom scripts run via `chrome.scripting.executeScript({world:'MAIN'})`,
  not `chrome.userScripts`, on purpose.** `userScripts` needs a Chrome 138+
  per-extension manual "Allow User Scripts" toggle and an incompatible
  runtime-permission model on Firefox — neither fits "fire at these exact
  lifecycle moments" imperatively. `world:'MAIN'` needs only the `scripting`
  permission Loop already has, runs under the *page's* CSP not the
  extension's, and works on Firefox too. The real cost: no "before page load"
  injection point exists, since nothing can inject earlier than the extension
  itself can act — `onUrlOpen` (fires at job start, immediately if the page is
  already loaded) is as early as this gets.
- **The marketplace page and the extension are two different codebases that
  only talk through `externally_connectable`**, scoped in `manifest.json` to
  exactly `https://jashuvo.github.io/loop-extension/*` — no other origin can
  reach `handleExternalMessage()`. Named for the same reason
  `handleDebuggerDetach` is: a real cross-origin `chrome.runtime.sendMessage`
  from an actual external page can't be synthesised over CDP, so a test calls
  the function directly. Treat its payload exactly as untrusted as any other
  page's DOM content — every field is coerced/clamped the same way the
  hand-typed Add form's fields are, and a script installed this way always
  lands `enabled:false` regardless of what the page sent, no exceptions.
- **The extension has two different IDs, and the marketplace page has to try
  both.** A side-loaded build's ID comes from `manifest.json`'s `key` field
  (`ocdgenlcgjdclhjngnbiifnfehcdcakd`); the Chrome Web Store issues its own on
  publish (`ainlihomgljcihhkphdidkmnimmlgcfd`) and `pack.sh` strips `key` from
  that build specifically so the two never collide. A real user has the
  Store one. `marketplace.html` pings the Store ID first, falling back to the
  dev one only so the page itself is testable against a side-loaded copy.
- **A macro recording cannot live in the popup's own memory.**
  `chrome.action.default_popup` closes the instant its user clicks anywhere
  outside it — including the very page a recording needs them to interact
  with. `MACRO_REC_KEY` in `chrome.storage.session` is the recording's real
  home: `recordSteps()`'s `macroStepRecorded` messages accumulate there via
  background.js, not in a popup-side array. `macroRecordStart` also snapshots
  the editor's state at that moment (`editingIndex`/`name`/`enabled`/
  `priorSteps`) into the same record, so a popup that reopens mid-recording
  (`macroRecordingStatus`) restores the *same* macro draft rather than losing
  track of which macro the newly recorded steps belong to.
- **Macro steps run via `chrome.scripting.executeScript`, synthetic like
  custom scripts — never `chrome.debugger`.** A macro's steps come from the
  user's own recording or their own typing, so unlike click targets there is
  no "must look real to the page" requirement, and this is what lets macros
  work on Firefox with no extra permission. `navigate`/`reload`/`openTab`
  are the three step types `runMacroSteps()` handles directly via
  `chrome.tabs`, never injected — nothing else needs `chrome.tabs` itself.
- **`restore()` must carry `job.auto` through from the snapshot, never
  hardcode it.** `sweepSchedules()`'s stop-half only manages jobs with
  `auto: true`; a schedule-started job that survives a worker eviction with
  `auto` clobbered back to `false` silently stops being managed by its own
  schedule and keeps running straight through the window that was supposed
  to close it. `snapshot()` has to save it for `restore()` to have anything
  to carry.
- **`normaliseSchedule()`'s `autoDisableOnFirst` flips itself off from
  inside `sweepSchedules()`'s own start-half**, riding the rule's existing
  persistence rather than tracking separate "already fired" runtime state —
  and because the mutation happens on the same in-memory `rules` array the
  loop is iterating, a schedule matching two tabs in one sweep correctly
  fires on only the first before the second iteration sees it disabled.

## Layout

| File | Role |
| --- | --- |
| `background.js` | All job state, timers, CDP input, watcher, alerts, rules |
| `popup.*` | Four-panel control surface plus a header menu for UI preferences |
| `picker.js` | Injected crosshair for picking coordinates or a selector |
| `offscreen.*` | Alert tone synthesis |
| `settings.*` | Settings page — global prefs, autostart list, webhooks, hotkeys |
| `marketplace.html` | Standalone GitHub Pages site, not part of the extension bundle — talks to it via `externally_connectable` |
| `test/run_tests.py` | 700+ checks against a real Chrome over CDP |
| `test/gap_sweep.py` | Flags boundaries between different kinds of block |
| `test/run_tntdash.py` | 32 live checks against tntdash.one (needs network) |

The header menu writes **prefs**; everything in the panels writes the **profile**.
`.mseg` groups and anything inside `#menu` are excluded from the generic
seg/input wiring for exactly that reason — mixing them saved UI cosmetics into
every site profile.

Two layers of state: **prefs** (global, `storage.local.settings`, mirrored as `PREF_DEFAULTS` in background.js and `DEFAULTS` in settings.js — keep them in step) and **profiles** (per origin, seeded from prefs only when a site has none).

**`syncSettings` only ever syncs prefs, never profiles.** Sync pushes are
debounced 800ms so a burst of popup edits — applied on every keystroke —
coalesces into one `chrome.storage.sync.set()` instead of one per keystroke,
and so the write's own echo (see next point) lands after `prefs` has already
settled rather than racing a change made in between. Threading profiles
through the same mechanism was considered and rejected: they are numerous,
can individually be large, and `chrome.storage.sync` caps a single item at
8KB and the whole store at ~100KB — real limits `settings` alone can already
brush up against for a user with a long `autoStartUrls`/`webhooks` list.
**A `chrome.storage.sync.set()` echoes back through `chrome.storage.onChanged`
on the same device that wrote it.** Without the identity check in the `area
=== 'sync'` branch, that echo re-triggers the local write, which re-triggers
another sync push, forever. The check works because `prefs` has already been
updated to the exact value being echoed by the time it arrives — a *stale*
echo (a rapid edit landing in between) would legitimately differ and is
allowed through, which is what stops the debounce above from being redundant
with this guard rather than complementary to it.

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
python3 test/run_tntdash.py   # live site, needs network
```

Launches a throwaway Chrome, side-loads the extension, asserts on what the page
and HTTP fixture actually observed. Never touches the real profile.

Run them one at a time — both bind a fixed debug port and profile directory, and
two at once fail in ways that look like real regressions. A leftover Chrome from
an interrupted run does the same; `pkill -f 'user-data-dir=.*mcr-'` first.

Redirecting to a file buffers the output, so a tail looks empty until the run
ends — use `python3 -u` when you want to watch it.

`run_tntdash.py` is the only test that touches the network. It exercises the
shapes the local fixture cannot: a `/` → `/login` redirect, text that exists
only after React renders, and the debugger-bar reflow. It only uses the public
sign-in page and never submits the form.

Two things the suite cannot reach, both documented in the README: genuine worker
eviction (a debugger attachment prevents it, so `restore()` is exercised
directly), and `chrome.action.openPopup()` (needs OS focus, so the popup loads
as a tab with only the active-tab lookup stubbed).

Timing assertions need margin. A 1s interval checked over 3.6s fails on one slow
cycle — give it 5s.

## Releasing

`./pack.sh` builds `dist/loop-<version>.zip` for the Web Store;
`./pack.sh --share` also builds a side-loadable folder zip with `INSTALL.md`.

`manifest.json` carries a `key` so the extension id stays
`ocdgenlcgjdclhjngnbiifnfehcdcakd` wherever the folder lives. **`pack.sh`
strips it from the store build on purpose** — the Web Store issues an id from
its own key and an uploaded `key` field fights that. The matching private key is
`loop-signing-key.pem`, gitignored; losing it only matters for self-hosted
`.crx` updates, not for the store.

`./pack-firefox.sh` builds `dist/loop-firefox-<version>.zip` for
addons.mozilla.org, from the *same* `manifest.json`, `background.js` and
`popup.*` — see below.

### Firefox has no `chrome.debugger`, `chrome.offscreen`, or `chrome.power`

Neither API exists in Firefox's WebExtension surface, and there is no
workaround for either: `chrome.debugger` is what makes a click real rather
than synthetic (`isTrusted: true`) — a Firefox build genuinely cannot do that,
not "not yet". `chrome.offscreen` is only how Chrome plays audio from an MV3
service worker, which has no `document`. Rather than a second click
implementation (synthetic events, `isTrusted: false`, the exact thing sites
already filter for) or a second audio pipeline, both features are just absent
on a browser that lacks the API — checked once, at the top of `popup.js`:
`CAN_CLICK = !!chrome.debugger`, `CAN_SOUND = !!chrome.offscreen`.
`gateUnavailableFeatures()` hides the click-automation accordion and the
Sound toggle and swaps in an explanatory note; everything else (reload,
watch, notifications, on-page highlight, webhooks) doesn't care and needs no
gating. `background.js`'s own `chrome.offscreen`/`chrome.debugger` call sites
already throw or no-op cleanly if this ever gets bypassed — that was true
before Firefox was ever a target, not new defensive code.

"Keep system awake" (`chrome.power`) is the third missing API, and it is
handled differently on purpose: `updateSystemWakeLock()` just checks
`if (!chrome.power) return;` and the toggle stays visible everywhere. Failing
to keep the OS awake is a quiet, low-stakes miss — nothing crashes, nothing
mis-fires, the job just runs on a browser that may sleep under it — which
doesn't earn the same UI-hiding treatment as a feature that would otherwise
throw or silently do nothing a user asked for.

This is one codebase, not a fork: Chrome and Firefox run the identical
`background.js`/`popup.js`/`popup.html`. `manifest.json` carries fields for
both (`background.service_worker` *and* `background.scripts`,
`browser_specific_settings.gecko`) — each browser reads the field it
understands and ignores the other. `pack.sh` strips the Firefox-only fields
and the Chrome-only permissions Firefox's manifest schema doesn't have
(`key`, `browser_specific_settings`, `background.scripts`); `pack-firefox.sh`
strips the reverse (`background.service_worker`, and the `debugger` /
`offscreen` / `power` permissions — declaring a permission for an API you
never call is exactly what an AMO review flags). It also swaps in a Firefox-
only `name`/`description` that drop "Click", since that build can't do it;
`offscreen.html`/`offscreen.js` ship in the Chrome build only, since nothing
on Firefox ever loads them. `gecko_android` in `manifest.json` targets Firefox
for Android with the same package — nothing in the permission set is
desktop-only, so one upload covers both, though the popup's own layout at
phone width is unverified (no device or emulator in this toolchain to check
it on).

### `data_collection_permissions` is mandatory, and has to be true

AMO rejects a submission without `browser_specific_settings.gecko
.data_collection_permissions` (enforced since November 2025) — it is not
optional boilerplate, it is what Firefox shows the user at install and in
`about:addons` afterward, so it has to actually describe what the code does.
Reload, click and watch touch nothing outside the browser. The one exception
is the webhook feature: `fireAlert`'s webhook `fetch()` posts `url`, `title`
and `host` — deliberately never the page's own content — to an endpoint the
user supplies and has to explicitly enable first. That is `browsingActivity`,
and it belongs under `optional`, not `required`: nothing is sent unless the
user turns webhooks on and gives it somewhere to send to, which is exactly
what `optional` means here. `required` stays `["none"]`. Adding a webhook
payload field beyond metadata, or a new feature that reaches the network at
all, means revisiting this — it is very easy for it to go quietly stale.

The key itself only exists from Firefox 140 (142 on Android) — declaring it
while `strict_min_version` claims support for anything earlier is a real
inconsistency, not a formality: AMO's validator flags it, and it appears to
be why the "Firefox for Android" compatibility checkbox came back unselectable
on submission before this was caught. `gecko.strict_min_version` is `140.0`
and `gecko_android.strict_min_version` is `142.0` because of this, not an
arbitrary choice of "recent enough."

### Report a bug / Request a feature is not a `mailto:` link

It was, and the failure mode was silent: a `mailto:` link only works if the
reporter's OS has a default mail app configured, and when it doesn't, nothing
happens — no error, nothing to see, the popup just closes. `reportIssue()` in
background.js POSTs straight to Web3Forms instead (`fetch`, no extra
permission needed — `host_permissions` is already `<all_urls>`), so sending
doesn't depend on anything installed on the reporter's machine, and a failure
is a message the compose box actually shows them. The access key
(`REPORT_KEY`) is Web3Forms's own "public key, safe in client-side code" —
not a secret, just an inbox routing id. The popup and Settings both have
their own identical compose overlay (`#reportOverlay`) rather than sharing
one across pages, since extension pages don't share a JS module system;
keep both in sync by hand if this changes. Support in Settings stays a plain
`mailto:` on purpose — it goes to the user's own personal inbox, not
somewhere Loop should be routing other people's messages through.

## Conventions

- No frameworks, no bundler. Plain ES2022, `'use strict'`.
- Comments explain *why*, never *what*. If it restates the code, delete it.
- Ship nothing that only tests use, except the named `handleDebuggerDetach`.
- Bump `manifest.json` version and `CHANGELOG.md` together.
