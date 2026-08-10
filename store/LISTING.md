# Chrome Web Store submission

Build the upload with `./pack.sh` → `dist/reloadman-<version>.zip`
(19 files, ~430 KB — `test/` and the repo metadata are excluded).

## Read this first: the `debugger` permission is your main review risk

The extension declares `debugger`. Chrome Web Store review treats that as a
high-risk permission and rejections are common. It is genuinely required — it is
the only way to produce `isTrusted: true` input, which is the feature — but you
should expect scrutiny, and you must justify it precisely in the dashboard.

Three ways to improve the odds, in the order I'd try them:

1. **Move `debugger` to `optional_permissions`** and request it at runtime, only
   when the user turns auto-click on. Reload-only and watch-only users then
   never grant it. This is the strongest signal to a reviewer that the
   capability is opt-in. Cost: Chrome shows a permission prompt at the moment
   auto-click is enabled, and the automated suite can't dismiss that prompt, so
   the tests need a manual path. **Not implemented** — it is the right call for
   a store release but it restructures a tested flow, so it's your decision, not
   one to make silently at the end of a build.
2. **Ship reload + watch only** as the store build and keep clicking for the
   unpacked version. Removes the risk entirely at the cost of the headline
   feature.
3. **Submit as-is** with the justification below and be ready to reply to the
   reviewer.

## Permission justifications

Paste these into the dashboard's single-purpose and permission fields.

**Single purpose.** Automates repetitive browser upkeep on a page the user
chooses: reloading it on a schedule, clicking a control they nominate, and
watching it for text they specify.

- **`debugger`** — dispatches genuine mouse input via
  `Input.dispatchMouseEvent`. Synthetic DOM events carry `isTrusted: false` and
  are ignored by many pages, so this is the only way the click feature works.
  Attached only while a click-enabled job runs on the user's chosen tab, and
  detached the moment it stops. Never used to read page state.
- **`scripting`** + **`host_permissions: <all_urls>`** — injects the keyword
  scanner, the element picker, the match outline, and the countdown overlay.
  Broad host access is needed because the user picks the site; the extension
  has no fixed target. Nothing is injected until a job starts on that tab.
- **`tabs`** — reload the chosen tab, read its URL to match auto-start rules,
  and focus it on a match.
- **`notifications`** — desktop alert when a watch matches.
- **`offscreen`** — MV3 service workers have no audio; the alert tone is
  synthesised in an offscreen document.
- **`alarms`** — resurrects the service worker after MV3 evicts it, so a
  running job survives.
- **`storage`** — per-site settings and URL rules, stored locally.

## Data disclosure

Declare **no data collected**, and it must stay true:

- Settings and rules live in `chrome.storage.local` on the device. Nothing is
  transmitted.
- No analytics, no telemetry, no remote code. All scripts are in the package.
- The **webhook** is the one outbound path, and only when the user enters a URL.
  It posts match metadata — matched keyword, host, page URL, timestamp — never
  page contents. If you would rather avoid the disclosure question entirely,
  drop the webhook from the store build.

`store/PRIVACY.md` is ready to publish; the dashboard needs it at a public URL
(GitHub Pages on this repo is enough).

## Listing copy

**Name** — ReloadMan — Auto Refresh, Click & Page Monitor

**Short description** (132 max)

> Auto-reload tabs, click with real mouse input, and get alerted when a page
> shows the text you're waiting for.

**Detailed description**

> Reload any tab on a schedule, click a control on it, and watch it for the text
> you care about — then get told the moment it turns up.
>
> RELOADING
> Fixed intervals, a random range, or a custom h:m:s. Add jitter so reloads
> aren't perfectly regular. Hard-reload past the cache. Stop after a set number
> of reloads, after a duration, or at a specific time. Optional countdown
> overlay on the page, and a live countdown on the toolbar icon.
>
> CLICKING
> Clicks are dispatched as genuine mouse input, so pages treat them as real. Aim
> by coordinate or CSS selector — selectors re-resolve before every click, so
> they survive re-renders. Click on a timer or once after each page load. The
> pointer glides in so hover states fire, and a double-click is a real
> double-click.
>
> WATCHING
> Alert when a keyword appears, when it disappears, or on any change at all.
> Match plain text, a regular expression, or a CSS selector. Narrow the search
> to one region of the page. Scan visible text or the HTML source. On a match:
> desktop notification, a sound, focus the tab, outline what matched, click your
> target, post a webhook, or stop.
>
> RULES
> Attach settings to a URL pattern and matching tabs start on their own —
> optionally only on chosen days and hours.
>
> Runs entirely on your machine. No account, no analytics, nothing uploaded.
>
> Note: Chrome shows a "being debugged" bar while auto-click is active. That
> banner is required by Chrome and cannot be suppressed. Reload and watch never
> trigger it.

**Category** — Workflow & Planning · **Language** — English

## Assets still needed

- [ ] Screenshots, 1280×800 or 640×400, 1–5 of them. Use the popup over a real
      page; the Interval and Watch panels show best.
- [x] Small promo tile 440×280 — `store/promo-440x280.png`.
- [x] 128×128 icon — in `icons/`.
- [ ] Privacy policy hosted at a public URL.

## Pre-submit check

- [ ] `python3 test/run_tests.py` green.
- [ ] `manifest.json` version bumped and `CHANGELOG.md` updated.
- [ ] `./pack.sh` and load `dist/` unpacked once more to confirm the zip runs.
- [ ] Decide the `debugger` question above.
