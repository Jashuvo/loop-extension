# Chrome Web Store listing — Loop 5.3.0

Store item id: `ainlihomgljcihhkphdidkmnimmlgcfd` — issued by the store, and
deliberately different from the local dev id `ocdgenlcgjdclhjngnbiifnfehcdcakd`,
because `pack.sh` strips the `key` field from the store build.

Privacy policy: <https://jashuvo.github.io/loop-extension/privacy.html>
(source at `privacy.html`, served by GitHub Pages from `main`).

Everything below is ready to paste into the Developer Dashboard. Upload
`dist/loop-5.3.0.zip` (the signing key is stripped from that build on purpose —
the store issues its own extension id).

**What's new in 5.3.0** — paste into the dashboard's release notes field:
```
- XHR-style partial refresh: update a page in place, no navigation, no lost scroll position
- "Keep them open": an Autostart URL reopens itself any time it isn't already running
- Clicking a match notification now jumps to the match itself, not just the tab
- Multi-keyword match logic: require any one keyword, or all of them
- Duplicate a running job to a new tab from the Tabs panel
- A configurable delay before the after-load scan, for slow-rendering pages
- Keyword templates: named, reusable keyword sets you can apply on any site
```

Screenshots are in `store-assets/`, all 1280×800 PNG, which is what the store
wants. Five is the maximum; all five are supplied, and as of 5.3.0 all five
share one style: a heading, the real popup or settings UI rendered at native
size, and dashed-line callouts naming specific features. `04-click.png`
replaces what used to be a second Monitor screenshot — Click automation
(real, `chrome.debugger`-trusted mouse input) had none before this, despite
being named in the product title. See `store-assets/src/README.md` before
touching any of these again; every one is built from the real markup and CSS
via a small headless-Chrome pipeline, not drawn from scratch, and that file
records a real bug (`popup.css` leaking into an unrelated page) that cost an
hour to track down once already.

**Do not name third-party services in the description.** The first submission was
rejected for keyword spam — reference "Yellow Argon" — over a single bullet that
listed Telegram, Discord, Slack, ntfy, Make, Zapier and IFTTT. Seven brand names
in one line reads as stuffing to the automated check no matter how accurate it
is. Describe the capability, not the logos it can reach.

The dashboard cannot be automated: Chrome and Brave both refuse to let any
extension script the Web Store gallery (`The extensions gallery cannot be
scripted`), on `chrome.google.com/webstore/*` and `chromewebstore.google.com/*`
alike. This file is the paste sheet for doing it by hand.

---

## Product details

**Name**
```
Auto Refresh, Click & Page Monitor — Loop
```

**Short description** (132 characters max — this is 116, and matches `manifest.json`)
```
Auto-refresh tabs, click with real mouse input, and get alerted the moment a page shows the text you're waiting for.
```

**Category**: Workflow & Planning
**Language**: English

**Detailed description**
```
Loop reloads a tab on a schedule, clicks inside it with genuine mouse input, and watches it for the words you are waiting for — then tells you the moment they appear.

RELOAD
• Fixed, random or custom h:m:s intervals, with optional jitter so the timing is not machine-perfect
• Delay the first reload without changing the interval every reload after it uses
• Update the page in place instead of navigating — fetches fresh HTML and swaps it into the whole page or just one region, with your scroll position untouched, for pages whose content is server-rendered
• Hard refresh that bypasses the cache
• Stop after a number of reloads, after a duration, or at a set date and time
• Keep your scroll position across reloads instead of being thrown back to the top
• Follow redirects, or return to the URL you started on
• Pause, stop or push the countdown back out when you start using the page, so it never reloads out from under you mid-read

WATCH
• Alert when text appears, when it disappears, or on any change at all
• Match plain text, a regular expression, a CSS selector, or XPath
• Require any one of several keywords, or all of them, before it counts as a match
• Named, reusable keyword templates — save a keyword set once, apply it on any site
• Search all page text, only what is visibly rendered, or the raw HTML
• Restrict the search to one region of the page
• The check runs immediately before each reload, so the alert and the highlight arrive while the page they refer to is still on screen — not after it has been replaced
• A configurable delay before the after-load scan, for pages whose real content only shows up a few seconds later
• Instant detection (experimental) can react the moment the page changes on its own, instead of waiting for the next reload
• Matches are highlighted in the page and scrolled into view if they are off screen
• Alerts are edge-triggered: one alert per change, not one per scan
• Click on match can target the element the keyword was actually found in, not just a fixed point

TELL ME
• Desktop notification, tone, tab focus, and a mark drawn on the match
• Clicking the notification jumps straight to the match, not just the tab
• Built-in tones, your own audio file, or a sound hosted at a URL
• Play once, play for a set number of seconds, or keep playing until you dismiss the notification
• Webhooks — POST a match to any endpoint you choose, so an alert can reach whatever you already use
• A live countdown on the toolbar icon, and optionally on the page itself, in any corner you choose

TABS
• See every running job in one panel, with live counts and time to next reload
• Duplicate a running job to a new tab in one click, config and all

START BY ITSELF
• Name the URLs that should start refreshing the moment they open, with wildcards: example.com/queue*, *.example.com/*
• Reopen and restart those pages when Chrome launches
• Keep a URL open continuously — checked every minute, it reopens itself any time it isn't already running, without you ever visiting the tab
• Every site keeps its own settings, so five tabs can run five different setups
• Schedules run a rule only on chosen days between chosen hours
• When autostart does not fire, Settings shows exactly which check declined and why

CLICK
Clicks are delivered through the Chrome DevTools Protocol, so the page receives
real mouse input rather than synthetic events. Pick a point on screen or a CSS
selector, click on an interval or after each load. Chrome shows a "being
debugged" banner for as long as this is active — that banner is Chrome's, it
cannot be suppressed, and it appears only when clicking is switched on.

PRIVACY
Loop sends no analytics and has no account. Page contents are never transmitted
anywhere. If you configure a webhook, only metadata is posted: the matched
keyword, the match type, the page URL and title, and a timestamp. Everything —
your settings, per-site profiles and any audio you add — stays on your own
machine in local extension storage, unless you turn on the optional "Sync
settings across devices" switch in Settings, which uses your browser's own
sign-in sync to carry your global settings (not page contents, not per-site
profiles) to your other signed-in devices.
```

---

## Privacy practices tab

**Single purpose**
```
Loop automates a browser tab on the user's behalf: it reloads the tab on a
schedule, optionally clicks a chosen element inside it, and watches its content
for user-specified text, notifying the user when that text appears or changes.
```

**Permission justifications**

These are the nine in `manifest.json` plus host permissions — no more, no less.

`debugger`
```
Used solely to deliver genuine mouse input to the tab the user has configured,
via Input.dispatchMouseEvent. Many sites ignore synthetic DOM events, so a click
automation feature is not possible without it. It is attached only when the user
switches clicking on for a specific tab, and detached as soon as the job stops.
No other DevTools Protocol domain is used, and no page data is read through it.
```

`tabs`
```
Needed to reload the user's chosen tab, to read its URL so per-site settings and
autostart rules can be matched, and to bring the tab to the front when the user
has asked to be alerted.
```

`scripting`
```
Used to inject four small routines into the user's chosen tab: the keyword
scanner, the mark drawn on a match, the on-page countdown overlay, and the
crosshair used to pick a click target. Results stay on the device.
```

`storage`
```
Stores the user's settings, per-site profiles and any custom alert sounds
locally. Nothing is synced or transmitted unless the user explicitly turns on
"Sync settings across devices" in Settings — off by default — which uses
chrome.storage.sync (the browser's own sign-in sync, not a Loop server or
account) to carry only the global settings object between the user's own
signed-in devices. Per-site profiles, alert history and any custom sounds are
never synced.
```

`power`
```
Keeps the system from sleeping while a job the user opted into "Keep system
awake" for is running and unpaused, so a scheduled reload or watch is not
interrupted by the machine going to sleep. Released the instant no such job
is running.
```

`alarms`
```
Wakes the extension's service worker so a scheduled reload still fires after
Chrome has evicted the worker for being idle.
```

`notifications`
```
Shows the desktop notification the user asked for when a watched page matches.
```

`offscreen`
```
A service worker has no AudioContext, so alert tones are synthesised in an
offscreen document.
```

`cookies`
```
Used only for the optional per-job cookie rules the user configures — adding,
editing or deleting a specific named cookie on the tab's own URL, immediately
before or after a scheduled reload. Off by default (cookieRulesEnabled), and
only ever acts on the tab the user has started a job on.
```

`host permissions (<all_urls>)`
```
The user chooses which page to automate, and that can be any site. The extension
acts only on tabs the user has explicitly started a job on; it does not read or
act on any other tab.
```

**Data usage declarations** — tick nothing except:
- *Website content*: **not** collected. Page contents are never transmitted.
- If asked whether data is sold or transferred: **No** to all three.

**Remote code**: No. Everything executed ships in the package.

---

## Before you submit

- [ ] Upload `dist/loop-5.3.0.zip`
- [ ] Add the four screenshots from `store-assets/`
- [ ] 128×128 store icon — `icons/icon128.png`
- [ ] Privacy policy URL: `https://jashuvo.github.io/loop-extension/privacy.html`
      — requires GitHub Pages to be switched on for the repo, serving `main`
      from the root.
- [ ] Expect the `debugger` permission to draw review attention. The
      justification above is the honest one; do not soften it.
- [ ] If this is the first submission carrying `power`, expect it to draw a
      question too — same rule: the justification above is accurate, keep it.
- [ ] Paste the "What's new in 5.3.0" block above into the release notes field.
