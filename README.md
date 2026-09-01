# Loop

A Chrome MV3 extension that reloads a tab on a timer, fires **real mouse
events** inside the page, watches pages for keywords, and alerts you when they
turn up. Clicks are dispatched through the DevTools Protocol, so the page sees
`isTrusted: true` events at genuine viewport coordinates, with pointer
movement, press/release timing, and hover states along the way.

Settings are per-tab while running, remembered per-origin between sessions, and
can be attached to URL patterns that start themselves.

The popup has four panels behind an icon nav — **Interval**, **Timer**,
**Tabs**, **Monitor** — plus a settings page behind the gear. Click and Watch
(described below under their own headings) live as accordions inside the
Monitor panel, not as separate tabs; a dot on a nav icon means that panel's
section is armed. URL rules — attaching settings to a pattern so a tab starts
itself — live in Settings → Autostart, not in the popup.

## Install

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. **Load unpacked** → select this folder
4. Pin the extension so the popup is one click away

## Use

Open the target page, click the toolbar icon.

**Auto-reload tab** — **Fixed** reloads every N seconds; **Random** picks a
fresh delay in a min–max range each cycle. `Stop after` caps the run; `0` runs
until you stop it. `Hard reload` bypasses the cache. `Jitter` adds ±N% wobble
to every interval in every section. `Delay before first reload` only governs
the very first cycle — every reload after it uses the normal interval.

**Refresh type** — `Full page` (the default) is a genuine navigation:
everything on the page restarts, exactly as if you'd pressed Chrome's own
reload button. `Update in place` instead fetches the page's own URL and swaps
fresh HTML into the live document, without navigating anywhere. It keeps your
scroll position and any active click automation without either needing a
special case, and it's faster since nothing else on the page has to restart —
but it only redraws markup the *server* sends back. A chart, a live view, or
anything else a page's own JavaScript draws will not update, because content
inserted this way never executes its `<script>` tags — that's the browser's
own behaviour, not a limitation Loop could lift. Leave `Only this part` blank
to swap the whole page, or give it a CSS selector to update just one region
and leave the rest — a sidebar, a header — untouched.

**Auto-click in page** — pick a target two ways:

- **Coordinates** — type X/Y, or hit **Pick…** and click the spot on the page.
  The picker shows a crosshair and live coordinates; Esc or right-click cancels.
  The popup closes while you pick (it has to — the page needs the click), then
  reopen it and your point is filled in.
- **CSS selector** — e.g. `#refresh-btn`. Resolved fresh before every click, so
  it survives re-renders and moved elements. The extension scrolls the element
  into view and clicks its center. **Pick…** also fills in a selector guess for
  whatever was under your cursor, so you can pick visually and then switch modes.

Then choose when it fires:

- **On a timer** — every N seconds, independent of page loads.
- **After each load** — once per page load, N seconds after the page settles.
  This is the one you want if the click depends on fresh content being there.

`Clicks per fire` set to 2 produces a real double-click (`clickCount: 2`), not
two separate clicks.

**Test click once** fires immediately without starting a job — use it to confirm
your coordinates or selector land where you think they do before committing.

**Glide pointer** moves the cursor to the target over several eased steps with
slight wobble instead of teleporting, which makes hover/mouseover handlers fire
the way they would for a person.

**Additional click targets**, further down the same accordion, are a list of
extra CSS-selector targets clicked in sequence, independent of the single
target above. Each one fires on every refresh, or on a keyword match — and a
match-triggered one can open the link in a new tab instead of clicking it in
place. A job whose only targets are "open in a new tab" ones never triggers
the "being debugged" bar at all, since opening a tab doesn't need trusted
mouse input.

The visual timer overlay (`Timer` panel) isn't just a readout — its pill on
the page carries its own play/pause/reset/stop buttons, so pausing or
stopping a running job doesn't require reopening the popup.

**Cookie automation**, its own accordion in the Monitor panel, runs named
rules — add, edit, or delete a cookie by name and value — immediately before
or immediately after each reload. Gated behind its own switch, independent of
whether any rules are configured, so an imported profile carrying rules never
touches a cookie until you explicitly turn it on.

## Watch

Popup → **Monitor** tab. Watches the page and alerts you. Three modes:

- **Found** — fire when a keyword appears.
- **Lost** — fire when a keyword disappears.
- **Any change** — fire when the watched region changes at all, keywords not
  required. The first scan only sets a baseline.

Keywords go one per line and are matched as plain **Text**, a **Regex**, a CSS
**Selector** (which fires when the element exists), **XPath** (a leading
`//` searches the whole document, not just `Area` below — that's how XPath
works, not a bug), or **Custom** — a boolean expression written
`##(term1|term2) (term3|term4)`: `|` is OR within one group, a space between
groups is AND, so that example only matches when one term from *each* group
is present. A plain word with no parentheses works too, same as Text. The
match reported (for highlighting and click-on-match) is the one concrete term
that actually satisfied the expression, never the raw `##(...)` string.

Never written a regex or selector before? **Use a ready-made expression**
picks from about fifteen built-in starter patterns — element by ID/class,
URL, email, currency, phone, date, a couple of XPath shapes, and a few
multi-line keyword sets like "In Stock / Add to Cart" — and fills the keyword
field and match type in for you, ready to edit. Distinct from **Apply a saved
template**, which reuses a set you built and saved yourself in
Settings → Page monitor. Settings → Page monitor also has a **Default
keywords** list: one per line, seeds the Watch panel of any site you haven't
configured before, the same way the other defaults on that page seed a new
site's interval, match type, and so on.

`Area` narrows the search to one CSS selector — leave it
blank for the whole page, or hit **Pick…** to choose the region by clicking
it. **Visible text** scans rendered text; **HTML source** scans markup, so it
can see attributes and hidden nodes. `Re-check` sets a scan interval; `0`
scans once per page load, which is what you want when the watch is paired
with auto-reload.

**Instant detection** (experimental, off by default) adds a `MutationObserver`
that reports a scan opportunity the moment the page changes on its own,
instead of waiting for the next reload. It is not the same as polling: any DOM
change within a fraction of a second of a click, keypress, wheel or typed
input is ignored, specifically so it can't fire on your own interaction the
way an earlier, reverted mechanism in this codebase once did. The cycle-based
scan before each reload stays the default and keeps working alongside it.

Alerts are **edge-triggered** — you get one alert on the transition, not one per
scan while the condition holds, and it re-arms once the condition clears.

**On match** can raise a desktop notification (clicking it jumps to the tab),
play a synthesised tone (Chime/Alarm/Ping/Buzz, repeatable — no audio files
involved), read the same alert aloud (voice and rate configurable; needs the
same `chrome.offscreen` API as Sound and is Chrome-only for the same reason),
show a toast on the page itself — separate from the outline below, and shown
even for a `changed`/`lost`/captcha/error alert that has no specific element
to ring — bring the tab to the front, outline the matched element for eight
seconds, click a target, post to a webhook, and/or stop the job. A webhook
(Settings → Notifications) can be tagged Discord, Slack, Telegram,
Mattermost or ntfy — each shapes the request the way that service actually
expects instead of the plain generic JSON body every webhook sent before;
"Custom" keeps sending that same generic body unchanged. The notification,
the voice announcement and the on-page toast all read the same title/message text,
which is either the built-in default or, if you set one in Settings →
Notifications (or override it per-site here), a template using `{keyword}`,
`{event}` and `{website}` placeholders. The click target is either your
configured coordinates/selector, or — with `clickMatchTarget` set to "the
matched element" — wherever the keyword itself was actually found, reusing the
same locator as the highlight. **Test match now** scans immediately and
reports what it found, without starting anything.

## Rules

Settings → Autostart → **URL rules**. Attach the current settings to a URL pattern, and any tab that finishes loading
a matching URL starts them automatically.

Patterns match **anywhere** in the URL, so `example.com/queue` is enough — no
scheme needed — and `*` stands for any run of characters. Pressing **Stop** on
an auto-started job suppresses that rule for that tab until it navigates
somewhere no rule covers, so a rule can't fight you.

A rule can be restricted to a **schedule**: chosen days of the week (leave
none picked for every day) and a from/to time window, checked once a
minute — a matching tab opened outside the window simply doesn't start, and
a job already running from that rule stops the moment the window closes.
**Run once, then turn this rule off** fires the schedule a single time and
disables it afterward, for a one-shot "start this at 9am tomorrow" rule
rather than a recurring one.

**Keep them open** (Settings → Autostart, off by default) does the same thing
for the plain Autostart URL list, continuously rather than once. "Refresh on
browser restart" reopens a closed URL exactly once, at launch; this checks
every minute — the same sweep Rules already use — and reopens a wildcard-free
URL any time nothing currently matches it, so a tab that gets closed mid-day
comes back and starts refreshing again without you lifting a finger, and
without waiting for Chrome to restart. Pressing Stop is still respected until
you actually close that tab, exactly as it is for Rules.

## Custom scripts

Settings → **Custom scripts**. Run your own JavaScript on pages matching a
URL pattern (whitelist, or blacklist to invert it), at one of six moments:
when the URL opens, on each refresh, right before a refresh, or when a watch
finds, loses, or changes its target. The form stays hidden until you click
**Add New Script** or edit an existing one — a code editor isn't something to
leave open on a page that's just showing you a list.

Runs with full access to the matched page, so a new script — whether typed by
hand or installed from the marketplace below it — is added **disabled**,
letting you read the code before it can run anywhere. Uses
`chrome.scripting.executeScript({world: 'MAIN'})` rather than the
`chrome.userScripts` API, which needs only the `scripting` permission Loop
already has and works on Firefox too — the tradeoff is that there's no "run
before the page loads" injection point, since nothing can inject earlier than
the extension itself is able to.

The **script marketplace**, right below, opens
[its own page](https://jashuvo.github.io/loop-extension/marketplace.html) in a
new tab rather than fetching a list into Settings — browsable whether or not
you have Loop installed at all. If you do, the page detects it and installs a
script with one click, always disabled, same as writing your own; otherwise
it offers a "Copy code" button instead. That one-click path is a page on
Loop's own GitHub Pages site talking to the extension through
`externally_connectable`, scoped to exactly that origin — no other website
can reach it, and it needs no extra permission prompt on install.

## Macros

Popup → **Monitor** tab, **Macros** accordion. Record a real sequence of
clicks, typing, dropdown choices, key presses, hovers, scrolling, waits,
and navigation — click **● Record**, interact with the page, then reopen
the popup and click **Stop recording** (the popup itself closes the moment
you click the page, same as any extension popup; reopening picks the
in-progress recording back up rather than losing it). Or build one by hand
from the step-type picker, or paste raw JSON directly.

Steps replay on a keyword match, the same trigger an "on keyword match"
click target already fires on. They run as ordinary scripted page
interactions (`chrome.scripting.executeScript`), not `chrome.debugger`
clicks — no extra permission beyond what Loop already has, and it works on
Firefox too, unlike real trusted clicks. **Test run** replays the current
draft against the live page and reports pass/fail per step before you save
anything. A new macro is added **disabled**, same as every other new
automation entry here — recorded or hand-typed, review it before it fires
unattended.

## What to expect

- Chrome shows a **"… is debugging this browser"** bar whenever auto-click is
  on. That's mandatory — the debugger API can't be attached silently. Clicking
  **Cancel** on that bar detaches the debugger, and the extension stops the job
  and tells you why. Reload-only jobs never attach the debugger and never show
  the bar.
- Only one debugger client per tab, so this conflicts with DevTools being open
  on the same tab. Open DevTools on a different tab, or use reload-only mode.
- Coordinates are **viewport CSS pixels** from the top-left of the page area,
  not screen pixels. They're independent of where the window sits, but browser
  zoom and window resizing will move your target — selector mode is the robust
  choice if the layout shifts.
- Chrome blocks automation on `chrome://`, `chrome-extension://`, `devtools://`
  and the Web Store. The popup says so rather than failing silently.

## Notes on reliability

MV3 kills idle service workers after ~30 seconds, which would otherwise stop
your timers mid-run. Two things prevent that:

- While any job is running, the worker pings a `chrome.*` API every 20s, which
  resets the idle timer.
- A `chrome.alarms` heartbeat every 30s resurrects the worker and restores jobs
  from `chrome.storage.session` if it gets killed anyway. Restored jobs resume
  mid-interval rather than restarting their countdown.

Jobs do not survive a browser restart — that's deliberate, so nothing is
clicking on a page you forgot about.

## Settings

The gear in the popup header opens a full settings page: defaults for new
sites, the Autostart URL list, keyboard shortcuts, custom scripts, named
settings profiles, theme and density, saved sites, and JSON export/import.
Sites you have already configured keep their own settings — the defaults only
seed new ones.

**Settings profiles** (Popup → Interval tab to save/apply, Settings → Profiles
to rename/delete) are a named, switchable snapshot of the popup's *entire*
current configuration — distinct from the per-site profiles above, which are
scoped to one origin. Save the current setup under a name, then apply it to
any site later; applying one is a full `readForm()`/`writeForm()` round trip,
not a merge.

**Sync settings across devices** (Settings → Data, off by default) uses
`chrome.storage.sync` — your browser's own sign-in sync, no account with Loop.
Turning it on adopts whatever is already there if another device set it up
first, otherwise it seeds sync from this device. Only the global `settings`
object syncs (theme, defaults, autostart URLs, webhooks, language); job
profiles, alert history and per-site settings stay local, and a very large
autostart/webhook list can still exceed sync's per-item quota.

The **Language** picker (Settings, and the popup's header menu) covers nine
languages plus "Match browser". English text lives directly in the markup and
source, so a slow or missing translation file always falls back to it rather
than showing a blank string.

## Tests

```bash
pip install websocket-client && python3 test/run_tests.py
```

641 checks against a real Chrome. The suite launches a throwaway browser
profile, side-loads the extension, and asserts on what the page and the HTTP
server actually observed — not on internal state alone. Your normal Chrome
profile is never touched, and the test browser is killed on exit.

`test/gap_sweep.py` is a layout audit rather than a test: it opens both surfaces,
reveals every conditionally hidden row, and reports any boundary where two
different kinds of block — a list and the button under it, a segment and the
field that qualifies it — meet with neither space nor a rule between them. It
prints a list to read, not a pass/fail: side-by-side flex children and a label
sitting close to its own control show up too.

Covered: the popup UI end to end (Start/Stop, field binding, live counters,
input locking); per-origin profile persistence; the picker overlay (capture,
re-injection guard, Escape, click suppression); trusted input (`isTrusted`,
`pointerType`, `detail`, landing coordinates, hover-on-approach); interval
accuracy, jitter spread, and the random min-max range; reloads, hard reloads
verified via the request's `Cache-Control` header, and the reload limit;
click-after-load; the badge; recovery after the worker is evicted; the debugger
being pulled out from under a running job; tab-close cleanup; two tabs running
independently; rejected configs, bad selectors, `chrome://` pages, and input
clamping; and that no timers, debugger attachments, or session state leak after
a stop.

Also covered for the watcher: Found / Lost / Any-change modes; scoping that
ignores changes outside the region; text, regex and selector matching, case
sensitivity, and visible-text versus HTML-source; clean errors for bad regexes
and missing regions; edge-triggering (one alert per transition, re-arming after
the condition clears); notification, sound, outline and stop-on-match actions;
and URL rules — wildcard and substring matching, disabled rules, auto-start on
load, and stop-suppression.

And for the rest: custom h:m:s intervals, the on-page countdown overlay, the
duration and wall-clock stop conditions, pause/resume preserving time
remaining, the Tabs panel's job and alert lists, schedules including windows
that wrap past midnight, webhook payloads (and that they carry no page
contents), silencing alerts, the settings page and its sidebar, theme override
in both directions, and global defaults seeding new sites without touching
configured ones.

Two caveats about what the suite can and cannot reach:

- Worker eviction is *simulated* — the in-memory state is dropped and the same
  `restore()` path a fresh worker runs is invoked. Attaching a debugger to an
  MV3 worker prevents Chrome from evicting it, so a genuine eviction can't be
  observed while also being instrumented.
- `chrome.action.openPopup()` only works when Chrome is the frontmost app, so
  the popup is loaded as a tab with just the active-tab lookup stubbed. The
  popup's DOM, its message layer, and the background worker are all real.

## Files

| File | Role |
| --- | --- |
| `manifest.json` | MV3 manifest, permissions |
| `background.js` | Service worker — jobs, timers, CDP input, watcher, alerts, rules |
| `picker.js` | On-demand overlay for picking coordinates/selectors |
| `offscreen.html/.js` | Synthesises alert tones (workers have no audio) |
| `popup.html/.css/.js` | Tabbed control panel |
| `test/run_tests.py` | End-to-end suite |
| `test/cdp.py` | Minimal CDP client over websockets |
| `test/server.py` | Fixture server that records requests and headers |
| `test/fixture.html` | Instrumented click target |
