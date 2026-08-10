# Installing Loop

Loop auto-refreshes a tab, watches it for text you care about, and can click
for you. It runs entirely on your own machine.

You need **Google Chrome** (or Edge, Brave, or any Chromium browser). Nothing
else — no account, no installer, no developer tools.

---

## 1. Unzip it

Unzip `loop-<version>.zip` somewhere you will not delete by accident —
Documents is fine, your Downloads folder is not, because Chrome loads the
extension from this folder every time it starts. **If you move or delete the
folder later, the extension stops working.**

You should end up with a folder containing `manifest.json`, `background.js`,
and a few others.

## 2. Open Chrome's extensions page

Type this into the address bar and press Enter:

```
chrome://extensions
```

## 3. Turn on Developer mode

Top right of that page, there is a **Developer mode** switch. Turn it on. Three
new buttons appear.

## 4. Load the folder

Click **Load unpacked**, then choose the folder you unzipped in step 1 — the
one with `manifest.json` directly inside it, not the zip and not a folder
containing it.

Loop appears in the list. Click the puzzle-piece icon in Chrome's toolbar and
pin it so it is always one click away.

---

## Using it

Open the page you want, click the Loop icon, and you get three switches.

**Reload** — turn it on and pick an interval. The big number is seconds; the
chips underneath are shortcuts. *Steady* repeats the same gap, *Vary* picks a
random gap in a range each time, *Exact* takes hours/minutes/seconds.

**Watch for** — type a word or phrase and press **Add**. Choose whether to be
told when it *appears*, *goes*, or when anything on the page *changes*, and
what should happen then: carry on, pause, or stop. Tick how you want to be
told — notification, sound, focus the tab, outline the match.

**Click** — pick a spot on the page with **Pick…**, or give a CSS selector.
Clicks are real mouse input, so pages treat them as genuine.

Press **Start**. The toolbar icon shows a live countdown to the next action.
Settings stay editable while it runs.

Everything you set is remembered for that page. The gear icon opens Settings,
where you can change defaults, add your own alert sounds, set keyboard
shortcuts, and list URLs that should start by themselves.

---

## Things worth knowing

**A "being debugged" bar appears when Click is on.** Chrome shows this whenever
an extension sends real mouse input, and it cannot be turned off — that is
Chrome protecting you, not something going wrong. Reload and Watch never
trigger it. If you press **Cancel** on that bar, Loop stops clicking and tells
you why.

**Reloading loses anything you were typing on that page.** If you are filling
in a form or writing a reply, pick a longer interval, or pause first.

**Devtools and Click conflict.** Chrome allows one debugger per tab, so close
DevTools on the tab you are clicking, or use a different tab.

**Chrome's own pages are off limits.** `chrome://` pages and the Web Store
cannot be automated by any extension. Loop says so rather than failing quietly.

**Nothing leaves your computer.** Settings live in your browser. There is no
account, no analytics, and no server. The one exception is the optional webhook
field: if you put a URL in it, a match sends that address the matched word, the
page address and the time — never the contents of the page.

---

## If something looks wrong

**"It alerted once and never again."** Open the gear icon → Notifications and
check **Skip repeated keyword** is off. On, it deliberately reports a word only
the first time.

**"It never alerts on a dashboard."** Some sites load their content a moment
after the page finishes. Loop re-checks a few times after each load and every
5 seconds by default; if a site is very slow, raise *Check every* under **Fine
tuning**.

**"It forgot my settings."** Settings are saved per page, so
`site.com/queue/1` and `site.com/queue/2` keep separate setups. If you want one
setup for the whole site, open **Remember for → edit** and tick **Whole site**.

**"I can't hear the alert."** Settings → Notifications → Volume. Also check the
tab is not muted in Chrome.

**A red badge with `!`** means a watch matched. Click the icon to see what.

---

## Updating

Replace the folder's contents with the new version, then go back to
`chrome://extensions` and click the **↻ reload** icon on Loop's card.
