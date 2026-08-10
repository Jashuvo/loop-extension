# Changelog

Versions follow [semver](https://semver.org). The `version` field in
`manifest.json` is the source of truth and must move with each entry.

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
