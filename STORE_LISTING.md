# Chrome Web Store listing — Loop 4.3.1

Everything below is ready to paste into the Developer Dashboard. Upload
`dist/loop-4.3.1.zip` (the signing key is stripped from that build on purpose —
the store issues its own extension id).

Screenshots are in `store-assets/`, all 1280×800 PNG, which is what the store
wants. Five is the maximum; four are supplied.

---

## Product details

**Name**
```
Auto Refresh, Click & Page Monitor — Loop
```

**Short description** (132 characters max — this is 129)
```
Auto-refresh tabs, click with real mouse input, and get alerted the moment a page shows the text you have been waiting for.
```

**Category**: Workflow & Planning
**Language**: English

**Detailed description**
```
Loop reloads a tab on a schedule, clicks inside it with genuine mouse input, and watches it for the words you are waiting for — then tells you the moment they appear.

RELOAD
• Fixed, random or custom h:m:s intervals, with optional jitter so the timing is not machine-perfect
• Hard refresh that bypasses the cache
• Stop after a number of reloads, after a duration, or at a set date and time
• Keep your scroll position across reloads instead of being thrown back to the top
• Follow redirects, or return to the URL you started on
• Pause, stop or push the countdown back out when you start using the page, so it never reloads out from under you mid-read

WATCH
• Alert when text appears, when it disappears, or on any change at all
• Match plain text, a regular expression, or a CSS selector
• Search all page text, only what is visibly rendered, or the raw HTML
• Restrict the search to one region of the page
• Alerts are edge-triggered: one alert per change, not one per scan

TELL ME
• Desktop notification, tone, tab focus, and an outline drawn around the match
• Built-in tones, your own audio file, or a sound hosted at a URL
• Play once, play for a set number of seconds, or keep playing until you dismiss the notification
• Webhooks — POST to Telegram, Discord, Slack, ntfy, Make, Zapier, IFTTT or any endpoint
• A live countdown on the toolbar icon, and optionally on the page itself

CLICK
Clicks are delivered through the Chrome DevTools Protocol, so the page receives
real mouse input rather than synthetic events. Pick a point on screen or a CSS
selector, click on an interval or after each load. Chrome shows a "being
debugged" banner for as long as this is active — that banner is Chrome's, it
cannot be suppressed, and it appears only when clicking is switched on.

PRIVACY
Loop sends no analytics and has no account. Page contents are never transmitted
anywhere. If you configure a webhook, only metadata is posted: the matched
keyword, the match type, the page URL and title, and a timestamp. Everything
else — your settings, per-site profiles and any audio you add — stays on your
own machine in local extension storage.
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
Used to inject three small routines into the user's chosen tab: the keyword
scanner, the on-page countdown overlay, and the crosshair used to pick a click
target. Results stay on the device.
```

`storage`
```
Stores the user's settings, per-site profiles and any custom alert sounds
locally. Nothing is synced or transmitted.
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

- [ ] Upload `dist/loop-4.3.1.zip`
- [ ] Add the four screenshots from `store-assets/`
- [ ] 128×128 store icon — `icons/icon128.png`
- [ ] A privacy policy URL is required because host permissions are broad. A
      single page saying "Loop collects nothing; webhook payloads contain only
      matched-keyword metadata; everything else stays on device" is enough.
- [ ] Expect the `debugger` permission to draw review attention. The
      justification above is the honest one; do not soften it.
