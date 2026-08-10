# Changelog

Versions follow [semver](https://semver.org). The `version` field in
`manifest.json` is the source of truth and must move with each entry.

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
