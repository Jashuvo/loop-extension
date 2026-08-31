# Screenshot sources

All five of `store-assets/*.png` are built from these files rather than
captured from a running extension — Chrome refuses to let anything script
the Web Store gallery, and there's no clean way to get a polished, curated
*state* (a live job, a real match, specific toggles on) out of the actual
popup without wiring up a whole fake tab and background worker. Real markup
and the real `popup.css`/`settings.css`, staged by hand instead.

## Files

- `popup-mock-<name>.html` / `settings-mock-<name>.html` — a hand-staged copy
  of one popup panel or settings section (copy-pasted from `popup.html` /
  `settings.html`, not generated), with the state you want to show already
  baked into the classes (`.on`, `checked`, filled-in values) instead of left
  for `popup.js`/`settings.js` to set at runtime. Loads the real
  `../../popup.css` (and `../../settings.css` for the settings one) so it's
  pixel-identical to the shipped UI.
- `popup-mock-<name>.png` / `settings-mock-<name>.png` — that file, rendered
  once to a flat PNG. See "Why a flat image" below for why this step exists.
- `screenshot-NN-<name>.html` — the 1280×800 store canvas: gradient
  background, a heading, the PNG above placed at its native (or scaled) size,
  and callout boxes connected to it by `callouts.js` (shared) — it measures
  each box's actual rendered position (so text length changes don't throw the
  connector off) against a small hardcoded table of target points on the PNG,
  which you get once by loading the mock `.html` in a browser and reading
  `getBoundingClientRect()` on the element you want to point at.
- `callouts.css` / `callouts.js` — shared by every `screenshot-NN-*.html`.
  Don't duplicate this into a new composition file; `<link>`/`<script src>`
  it instead.

Current set: `01` interval, `02` settings (Data section), `03` alert
settings, `04` click automation, `05` watch/monitor.

## Rendering one

```bash
# from the repo root, in one terminal:
python3 -m http.server 8743

# in another — rendering the mock to a PNG (2x for crispness when the
# composition displays it smaller or at native size):
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
  --virtual-time-budget=3000 --window-size=<W>,<H> \
  --screenshot="store-assets/src/popup-mock-<name>.png" \
  "http://localhost:8743/store-assets/src/popup-mock-<name>.html"

# then the final canvas, at exactly 1280x800 (no device-scale-factor):
"$CHROME" --headless --disable-gpu --hide-scrollbars --virtual-time-budget=3000 \
  --window-size=1280,800 \
  --screenshot="store-assets/0N-<name>.png" \
  "http://localhost:8743/store-assets/src/screenshot-0N-<name>.html"
```

Finding `<W>,<H>` for a mock: open it in any browser at a guessed size, then
`document.body.getBoundingClientRect().height` (popup) — or just render tall
and crop by eye; either works, since the mock's own body sizes to its
content once `popup.css`'s 600px popup cap is overridden (already done in
every `popup-mock-*.html`).

Finding target points for callouts: same browser session, `document
.getElementById('some-anchor').getBoundingClientRect()` on the id you added
to the mock markup for that purpose. Land the point a few px *above* the
control, not centred on it — centred puts the connector's final dashed
segment and dot straight across the control's own label text.

The settings-page mock (`settings-mock-*.html`) needs a wider window than
you'd expect — `settings.css` switches its sidebar to a wrapped mobile
layout under `@media (max-width: 720px)`, and in this headless setup that
breakpoint fired at requested widths as high as 760. Render it at 1000px
wide (confirmed clear of the breakpoint) and scale the resulting PNG down in
the composition instead of trying to render it narrower directly.

## Routing connectors around a second column

`callouts.js`'s `connect()` draws one elbow: horizontal from the callout box,
then vertical, then horizontal into the target. That's enough when nothing
sits between the callout column and the target — true for every popup mock,
since it's one column of content. It is *not* true for the settings-page
composition (`02`): the sidebar sits between the callout column and anything
in the main content area, and the single elbow's horizontal run at the
*target's* height cuts straight across whatever sidebar row happens to sit
at that height. Pass a third element in that pair's array — an explicit
`midX` past the sidebar's right edge — to route around it:

```js
drawCallouts(targets, [
  ['c-nav', 'nav'],                    // target is IN the sidebar — default routing is fine
  ['c-sync', 'sync', 456 + 232],       // target is past it — override midX
]);
```

A thin dashed line still crossing over a content row on its way to the
target is fine and matches the reference style this whole treatment is
based on; what actually reads as broken is the solid ring/dot *landing* on
top of text, which is what the override is for.

## Why a flat image, not a live iframe

The first version embedded a mock in an `<iframe>` inside the screenshot
canvas instead of pre-rendering it to a PNG. Its own layout measured
correctly from every angle — `getBoundingClientRect()` on the "Detection
behaviour" section reported the exact same numbers standalone and inside the
iframe, well within the iframe's box — and it *still* rendered with the
bottom third solid black, reproducibly, in both headless Chrome and a
second, unrelated browser engine. Swapping the iframe for a plain `<img>` of
the same pre-rendered content made no difference either, which ruled out
iframe painting specifically.

The actual cause: the canvas page linked the real `popup.css` (for its
`@font-face` rules) directly in its own `<head>`, and popup.css's `body {
max-height: 600px; overflow: hidden; ... }` — written for the actual 500px
popup — applied just as validly to *that* page's own `<body>`, silently
capping the whole 1280×800 canvas at 600px tall. Nothing about it was
specific to the iframe; it would have clipped a plain `<img>` at the same
spot too, and did, right up until the stylesheet was removed. Fixed by
lifting just the two `@font-face` blocks into `callouts.css` instead of
linking the real stylesheet — the popup mock still gets the real CSS (it's a
different document), and the canvas page never did need any of the rest of
it, since it draws its own callouts with hardcoded colors rather than
`popup.css`'s custom properties.

Lesson for the next screenshot: **never `<link>` `popup.css` (or
`settings.css`) into a page that isn't the actual popup/settings shell.** If
a future canvas page needs a token from it, copy the value, don't link the
file. The one file that's actually allowed to link both is a
`settings-mock-*.html`, since it genuinely *is* the settings page.
