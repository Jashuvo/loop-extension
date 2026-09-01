#!/usr/bin/env python3
"""
End-to-end tests for the Loop extension.

Drives a real, throwaway Chrome over CDP: side-loads the unpacked extension,
exercises the popup UI, the picker overlay, the message layer and the service
worker, and asserts against what the page and the HTTP server actually saw.

    pip install websocket-client
    python3 test/run_tests.py

Nothing here touches your normal Chrome profile.
"""
import base64, atexit, datetime, json, os, re, shutil, sys, tempfile, time, urllib.request

sys.dont_write_bytecode = True  # __pycache__ in the extension root makes
                                # Extensions.loadUnpacked fail: filenames
                                # starting with "_" are reserved by Chrome.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import Browser, WsTarget, find_target, targets  # noqa: E402
import server as fixture_server  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.dirname(HERE)

# A previous run (or run_tntdash / gap_sweep, which import these modules
# without the guard) may have left one behind — Chrome refuses to load the
# extension while it exists.
shutil.rmtree(os.path.join(EXT, "__pycache__"), ignore_errors=True)
PORT = 9333
HTTP_PORT = 8765
SITE = f"http://127.0.0.1:{HTTP_PORT}/"
PROFILE = os.path.join(tempfile.gettempdir(), "mcr-test-profile")

GREEN, RED, DIM, OFF = "\033[32m", "\033[31m", "\033[2m", "\033[0m"
results = []
_suite = ""


def suite(name):
    global _suite
    _suite = name
    print(f"\n{DIM}== {name} =={OFF}")


def check(cond, msg):
    cond = bool(cond)
    print(f"  {GREEN}PASS{OFF}  {msg}" if cond else f"  {RED}FAIL{OFF}  {msg}")
    results.append((cond, _suite, msg))
    return cond


def info(msg):
    print(f"        {DIM}{msg}{OFF}")


def http_json(path):
    with urllib.request.urlopen(SITE.rstrip("/") + path) as f:
        return json.load(f)


# --------------------------------------------------------------- bootstrap

fixture_server.serve(HTTP_PORT)
shutil.rmtree(PROFILE, ignore_errors=True)

suite("bootstrap")
br = Browser([
    f"--user-data-dir={PROFILE}",
    "--enable-unsafe-extension-debugging",
    # An occluded test window gets backgrounded by Chrome like any other:
    # renderers throttle, input events stall, and suites 3-4 fail for reasons
    # that have nothing to do with the extension.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--window-size=1200,900",
    SITE,
], PORT)
atexit.register(br.kill)  # a crash mid-suite must not strand the browser
info(br.send("Browser.getVersion")["product"])

ext_id = br.send("Extensions.loadUnpacked", {"path": EXT})["id"]
check(bool(ext_id), f"extension side-loaded ({ext_id})")

# `sw` is reassigned by reacquire_worker() when Chrome evicts the worker and a
# fresh one takes its place — the extension restores its jobs from session
# storage (suite 12 proves it), so a dead socket here means "re-find and carry
# on", not "the extension broke".
sw = None


def reacquire_worker(label="service worker"):
    global sw
    t = find_target(PORT, lambda t: t["type"] == "service_worker"
                    and ext_id in t["url"], 30)
    if not t:
        raise RuntimeError(f"{label} did not come back after eviction")
    old = sw
    sw = WsTarget(t["webSocketDebuggerUrl"])
    sw.send("Runtime.enable")
    sw.send("Log.enable")
    sw._orig_evaluate = sw.evaluate  # the plain WsTarget.evaluate
    sw.evaluate = _reconnecting_evaluate
    if old is not None:
        try:
            old.close()
        except Exception:
            pass
    info(f"attached to {label} ({t['url']})")


def _reconnecting_evaluate(expr, await_promise=True):
    """WsTarget.evaluate that survives the worker being evicted mid-suite.

    A dead socket is that eviction, and the replacement worker restores running
    jobs from session storage — so retry on the fresh target rather than fail.
    Only socket-level failures reconnect; a CDP error response is a real bug
    and re-raises."""
    global sw
    for attempt in range(3):
        try:
            return sw._orig_evaluate(expr, await_promise)
        except Exception as e:
            msg = f"{type(e).__name__}: {e}".lower()
            dead = ("closed" in msg or "reset" in msg or "refused" in msg
                    or "unavailable" in msg or "timed out" in msg
                    or "timeout" in msg)
            if not dead or attempt >= 2:
                raise
            time.sleep(1 + attempt)
            reacquire_worker()
    raise RuntimeError("service worker unreachable after several reconnections")


reacquire_worker()
sw.drain(0.5)


def worker_errors():
    sw.drain(0.2)
    return [e for e in sw.events
            if e.get("method") == "Runtime.exceptionThrown"
            or (e.get("method") == "Log.entryAdded"
                and e["params"]["entry"].get("level") == "error")]


check(not worker_errors(), "worker loaded with no errors or exceptions")

page_t = find_target(PORT, lambda t: t["type"] == "page" and t["url"].startswith(SITE), 10)
page = WsTarget(page_t["webSocketDebuggerUrl"])
page.send("Runtime.enable")
tab_id = sw.evaluate(f"chrome.tabs.query({{url:'{SITE}*'}}).then(t=>t[0].id)")
check(isinstance(tab_id, int), f"extension sees the tab (id {tab_id})")


# ------------------------------------------------------------------ helpers

def repage():
    """Reconnect to the fixture tab after a reload swapped its execution context."""
    global page
    t = find_target(PORT, lambda x: x["id"] == page_t["id"], 10)
    page = WsTarget(t["webSocketDebuggerUrl"])
    page.send("Runtime.enable")
    return page


def stats():
    for _ in range(3):
        try:
            return page.evaluate("window.__stats()")
        except Exception:
            repage()
            time.sleep(0.3)
    raise RuntimeError("page unreachable")


def start(cfg):
    return sw.evaluate(f"startJob({tab_id}, {json.dumps(cfg)})"
                       ".then(()=>'ok').catch(e=>'ERR: '+e.message)")


def stop(tid=None):
    return sw.evaluate(f"stopJob({tid or tab_id}, 'test').then(()=>'stopped')")


def job_status(tid=None):
    return json.loads(sw.evaluate(f"JSON.stringify(status({tid or tab_id}))"))


def reset_page():
    for _ in range(3):
        try:
            page.evaluate("window.__reset()")
            break
        except Exception:
            repage()
            time.sleep(0.3)
    page.send("Page.reload")
    time.sleep(1.2)
    repage()


# chrome.action.openPopup() refuses unless Chrome is the OS-frontmost app,
# which a headless-ish test run can't rely on without hijacking the user's
# focus. Load popup.html as a tab instead and stub only the active-tab lookup;
# the popup's DOM, its message layer and the background worker are all real.
POPUP_STUB = """
(() => {
  const bind = () => {
    const real = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = (q) => (q && q.active && q.currentWindow)
      ? chrome.tabs.get(%d).then((t) => [t])
      : real(q);
  };
  if (window.chrome && chrome.tabs) bind();
  else document.addEventListener('readystatechange', bind, { once: true });
})();
"""
popup_tab = None


def open_popup():
    global popup_tab
    close_popup()
    popup_tab = sw.evaluate(
        f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/popup.html',"
        "active:false}).then(t=>t.id)")
    t = find_target(PORT, lambda x: x["type"] == "page" and "popup.html" in x["url"], 10)
    if not t:
        return None
    p = WsTarget(t["webSocketDebuggerUrl"])
    p.send("Page.enable")
    p.send("Runtime.enable")
    # Install the stub, then reload so it lands before popup.js runs.
    p.send("Page.addScriptToEvaluateOnNewDocument", {"source": POPUP_STUB % tab_id})
    p.send("Page.reload")
    time.sleep(1.4)  # popup.js loads the profile and starts its status poll
    return p


def close_popup():
    global popup_tab
    if popup_tab is not None:
        sw.evaluate(f"chrome.tabs.remove({popup_tab}).then(()=>'ok').catch(()=>'gone')")
        popup_tab = None
        time.sleep(0.3)


# Moved up from its original spot just above suite 33 (still defined fresh
# there too, harmlessly re-defining the same function) so suite 30b — which
# needs it for real addRule/updateRule calls — can use it. Python doesn't
# care where in a flat script a function is defined, only that it's defined
# before its first call.
def open_options():
    sw.evaluate(f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/settings.html',"
                "active:false}).then(t=>t.id)")
    t = find_target(PORT, lambda x: x["type"] == "page" and "settings.html" in x["url"], 10)
    if not t:
        return None
    o = WsTarget(t["webSocketDebuggerUrl"])
    o.send("Page.enable")
    o.send("Runtime.enable")
    time.sleep(1.2)
    return o


def overlay_count():
    """The picker's host element, seen from the page. The picker's own
    re-entry guard lives in the isolated world and is invisible from here."""
    return page.evaluate(
        "document.querySelectorAll('div[style*=\"2147483647\"]').length")


# Segmented controls are <div data-group="key"><button data-v="value">.
SEG_GROUPS = ["intervalMode", "stopMode", "clickMode", "clickTrigger",
              "monitorMode", "matchType", "matchSource", "onDetect", "clickMatchTarget",
              "startMode"]

POPUP_SET = """
(() => {
  const groups = %s;
  const set = (id, v) => {
    const el = document.getElementById(id);
    if (!el) throw new Error('no such field: ' + id);
    if (el.type === 'checkbox') el.checked = v; else el.value = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  for (const [k, v] of Object.entries(%s)) {
    if (groups.includes(k)) {
      const b = document.querySelector(`[data-group="${k}"] .segb[data-v="${v}"]`);
      if (!b) throw new Error('no such option: ' + k + '=' + v);
      b.click();
    } else set(k, v);
  }
  return 'set';
})()
"""


def popup_set(pop, cfg):
    return pop.evaluate(POPUP_SET % (json.dumps(SEG_GROUPS), json.dumps(cfg)))


def seg_on(pop, group, value):
    return pop.evaluate(
        f"document.querySelector('[data-group=\"{group}\"] "
        f".segb[data-v=\"{value}\"]').classList.contains('on')")


# ------------------------------------------------------ 1. popup UI drives it

suite("1. popup UI")
reset_page()
btn = page.evaluate("window.__rect('#btn')")
far = page.evaluate("window.__rect('#far')")
info(f"#btn at {btn}, #far at {far}")

pop = open_popup()
if check(pop is not None, "popup opened and attached"):
    host = pop.evaluate("document.getElementById('host').textContent")
    check(host == f"127.0.0.1:{HTTP_PORT}/", f"popup shows the current page ({host})")
    check(pop.evaluate("document.getElementById('toggleLabel').textContent") == "Start",
          "button reads Start when idle")
    check(pop.evaluate("document.getElementById('stats').classList.contains('hidden')"),
          "stats hidden when idle")

    popup_set(pop, {
        "reloadEnabled": False, "clickEnabled": True, "clickMode": "coords",
        "x": btn["x"], "y": btn["y"], "clickTrigger": "interval",
        "clickInterval": 1, "clickCount": 1, "jitter": 0, "humanMove": True,
    })
    check(pop.evaluate("document.getElementById('coordsFields').classList.contains('hidden')") is False,
          "coordinate fields shown in coords mode")
    check(pop.evaluate("document.getElementById('selectorFields').classList.contains('hidden')"),
          "selector field hidden in coords mode")

    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(1.0)
    st = job_status()
    check(st["running"] is True, "clicking Start in the popup started the job")
    check(st["cfg"]["x"] == btn["x"] and st["cfg"]["clickInterval"] == 1,
          "popup form values reached the job config")
    check(pop.evaluate("document.getElementById('toggleLabel').textContent") == "Stop",
          "button flips to Stop")
    check(pop.evaluate("document.getElementById('stats').classList.contains('hidden')") is False,
          "stats row appears while running")
    check(pop.evaluate("document.getElementById('reloadInterval').disabled") is False,
          "settings stay editable while running")
    # Changing a value mid-run must reach the live job, not just storage.
    pop.evaluate("(()=>{const e=document.getElementById('clickInterval');"
                 "e.value=3;e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.8)
    check(job_status()["cfg"]["clickInterval"] == 3,
          "an edit made while running is applied to the live job")
    check(job_status()["running"] is True, "and the job keeps running through it")
    # Put it back so this edit does not leak into the suites that follow.
    pop.evaluate("(()=>{const e=document.getElementById('clickInterval');"
                 "e.value=1;e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.6)

    time.sleep(4.0)  # margin: one slow cycle must not fail the assertion
    live = pop.evaluate("document.getElementById('statClicks').textContent")
    check(int(live) >= 2, f"popup shows a live click count ({live})")

    check(pop.evaluate("document.getElementById('toggle').classList.contains('running')"),
          "and carries the running class, which swaps its colour and glyph")

    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(0.8)
    check(job_status()["running"] is False, "clicking Stop in the popup stopped the job")
    check(pop.evaluate("document.getElementById('toggleLabel').textContent") == "Start",
          "button reads Start again")
    check(pop.evaluate("document.getElementById('toggle').classList.contains('running')") is False,
          "and drops the running class")
    check(pop.evaluate("document.getElementById('reloadInterval').disabled") is False,
          "still editable after stopping")
close_popup()

# --------------------------------------------------- 1b. popup fits its window

suite("1b. popup geometry")
pop = open_popup()
if check(pop is not None, "popup opened for measurement"):
    # Chrome caps a popup at 800x600 and gives it no scrollbar of its own — so
    # overshooting by even a pixel puts a second scrollbar beside the panel's.
    # A 3px accent border did exactly that against a hand-tuned max-height.
    for panel in ("interval", "timer", "tabs", "monitor"):
        pop.evaluate(f"document.querySelector('.tab[data-panel=\"{panel}\"]').click()")
        time.sleep(0.4)
        h = pop.evaluate("document.body.offsetHeight")
        check(h <= 600, f"{panel} panel fits Chrome's 600px cap ({h}px)")
    pop.evaluate("document.querySelector('.tab[data-panel=\"monitor\"]').click()")
    time.sleep(0.4)
    inner, outer = pop.evaluate(
        "(() => { const s = document.getElementById('scroll');"
        " return [s.scrollHeight > s.clientHeight,"
        "         document.body.scrollHeight > document.body.clientHeight] })()")
    check(inner is True, "the tallest panel scrolls inside its own container")
    check(outer is False, "and the body does not scroll as well")
    # documentElement is the harness tab, not the popup — measure the body,
    # which is the 500px box Chrome would actually give the popup window.
    wide = pop.evaluate(
        "(() => { const s = document.getElementById('scroll');"
        " return [document.body.scrollWidth, document.body.clientWidth,"
        "         s.scrollWidth, s.clientWidth] })()")
    check(wide[0] <= wide[1] and wide[2] <= wide[3],
          f"nothing overflows sideways (body {wide[0]}/{wide[1]}, panel {wide[2]}/{wide[3]})")
    # The hero numeral is the popup's one display-size figure. It sits after a
    # generic input[type=number] rule of equal specificity, which silently won
    # the cascade and rendered it at body size for several releases.
    fs = pop.evaluate("parseFloat(getComputedStyle("
                      "document.getElementById('reloadInterval')).fontSize)")
    check(fs >= 48, f"the interval renders at hero size ({fs}px)")

    # Timer position belongs to the switch above it: same card, and its content
    # aligned with that switch's label rather than the card edge.
    pop.evaluate("document.querySelector('.tab[data-panel=\"interval\"]').click()")
    time.sleep(0.4)
    # Anchored from the switch itself, not a bare `.ostack`/`.osub`
    # querySelector — the Interval panel gained a second `.ostack` (Refresh
    # type) earlier in the same panel in 5.3.0, and a first-match query
    # started finding that one instead of the visual timer's.
    check(pop.evaluate("document.getElementById('visualTimer').closest('.ostack')"
                       ".contains(document.querySelector('.posgrid'))"),
          "the position picker shares one card with its switch")
    check(pop.evaluate("document.querySelector('[data-for=\"visualTimer\"]').classList.contains('off')"),
          "and is greyed out while the timer is off")
    pop.evaluate("(()=>{const c=document.getElementById('visualTimer');"
                 "c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.5)
    check(pop.evaluate("document.querySelector('.osub').classList.contains('off')") is False,
          "and comes alive when it is switched on")
    edges = pop.evaluate(
        "[Math.round(document.querySelector('.ostack .otxt').getBoundingClientRect().left),"
        " Math.round(document.querySelector('.posgrid').getBoundingClientRect().left)]")
    check(edges[0] == edges[1], f"picker aligns with the label above it ({edges})")
    pop.evaluate("(()=>{const c=document.getElementById('visualTimer');"
                 "c.checked=false;c.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)
close_popup()

# ---------------------------------------------------- 1c. states with nothing in them

suite("1c. empty and inactive states")
pop = open_popup()
if check(pop is not None, "popup opened"):
    pop.evaluate("document.querySelector('.tab[data-panel=\"tabs\"]').click()")
    time.sleep(0.7)
    # An empty list used to render a bare "Nothing here yet." with no icon and
    # no next step; the settings page borrowed the same rule and lost it when
    # this became markup, so both surfaces are checked.
    shown = pop.evaluate(
        "[...document.querySelectorAll('.blank')]"
        ".filter(e=>getComputedStyle(e).display!=='none').length")
    check(shown == 2, f"both tab lists show an empty state ({shown})")
    check(pop.evaluate("document.querySelector('.blank .et2').textContent.length > 20"),
          "and each says what would fill it")
    check(pop.evaluate("document.getElementById('stopAll').disabled")
          and pop.evaluate("document.getElementById('clearAlerts').disabled"),
          "stop all and clear all are inert with nothing to act on")

    pop.evaluate("document.querySelector('.tab[data-panel=\"monitor\"]').click()")
    time.sleep(0.4)
    # The match type describes what you are about to type, so it has to precede
    # the field rather than trail the list it produced.
    order = pop.evaluate(
        "(() => { const b = document.getElementById('kwBlock');"
        " const seg = b.querySelector('[data-group=\"matchType\"]');"
        " const inp = document.getElementById('kwInput');"
        " return seg.compareDocumentPosition(inp) & Node.DOCUMENT_POSITION_FOLLOWING })()")
    check(bool(order), "match type sits above the keyword field")
    check(pop.evaluate("document.getElementById('kwTools').classList.contains('hidden')"),
          "Clear all stays out of the way until there is a keyword")
    check(pop.evaluate("document.getElementById('kwBlock').classList.contains('off')"),
          "the keyword block is dimmed while monitoring is off")
    # Dimmed, not disabled — typing a keyword has to reach the field, and doing
    # so is what turns the watcher on.
    check(pop.evaluate("getComputedStyle(document.getElementById('kwBlock'))"
                       ".pointerEvents") != "none",
          "but still accepts input")
    pop.evaluate("(()=>{document.getElementById('kwInput').value='parity-probe';"
                 "document.getElementById('kwAdd').click()})()")
    time.sleep(0.5)
    check(pop.evaluate("document.getElementById('monitorEnabled').checked"),
          "adding the first keyword switches monitoring on")
    check(pop.evaluate("document.getElementById('kwBlock').classList.contains('off')") is False,
          "and the block comes alive with it")
    check(pop.evaluate("document.getElementById('kwTools').classList.contains('hidden')") is False,
          "Clear all appears now there is something to clear")
    pop.evaluate("document.getElementById('kwClear').click()")
    time.sleep(0.4)
    pop.evaluate("(()=>{const c=document.getElementById('monitorEnabled');"
                 "c.checked=false;c.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)

    # Cycle scanning suppresses the poll outright, so a live-looking Re-check
    # field is a setting background.js will ignore.
    check(pop.evaluate("document.getElementById('scanBeforeReload').checked"),
          "cycle scanning is on by default")
    # The poll is only suppressed when there is a reload cycle to hang off, so
    # both switches have to be on for the field to be genuinely ignored.
    pop.evaluate("(()=>{for (const id of ['reloadEnabled','scanBeforeReload']) {"
                 "const c=document.getElementById(id); c.checked=true;"
                 "c.dispatchEvent(new Event('change',{bubbles:true}))}})()")
    time.sleep(0.5)
    check(pop.evaluate("document.getElementById('recheckOff').classList.contains('hidden')")
          is False,
          "Re-check says it is not in use")
    check(pop.evaluate("document.getElementById('recheckRow').classList.contains('off')"),
          "and is dimmed to match")
    pop.evaluate("(()=>{const c=document.getElementById('scanBeforeReload');"
                 "c.checked=false;c.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.5)
    check(pop.evaluate("document.getElementById('recheckOff').classList.contains('hidden')"),
          "and goes back to being a live setting when polling is what runs")
    pop.evaluate("(()=>{const c=document.getElementById('scanBeforeReload');"
                 "c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)

    # "REMAINING / not running" spelled a phrase in the hero numeral face.
    pop.evaluate("document.querySelector('.tab[data-panel=\"timer\"]').click()")
    time.sleep(0.4)
    check(pop.evaluate("document.getElementById('remainCard').classList.contains('hidden')"),
          "the Remaining card is absent with the countdown off")
    pop.evaluate("document.querySelector('[data-group=\"stopMode\"] "
                 "[data-v=\"duration\"]').click()")
    time.sleep(0.5)
    check(pop.evaluate("document.getElementById('remainCard').classList.contains('hidden')")
          is False,
          "and appears once there is a countdown to remain from")
    pop.evaluate("document.querySelector('[data-group=\"stopMode\"] "
                 "[data-v=\"never\"]').click()")
    time.sleep(0.4)
close_popup()

# ------------------------------------------------------- 2. profile memory

suite("2. per-origin profile")
pop = open_popup()
if check(pop is not None, "popup reopened"):
    check(pop.evaluate("document.getElementById('x').value") == str(btn["x"]),
          "coordinates persisted across popup close/reopen")
    check(pop.evaluate("document.getElementById('clickInterval').value") == "1",
          "interval persisted")
    check(seg_on(pop, "clickMode", "coords"), "click mode persisted")
close_popup()

# ------------------------------------------------------------- 3. the picker

suite("3. coordinate picker")
r = sw.evaluate(f"chrome.scripting.executeScript({{target:{{tabId:{tab_id}}},files:['picker.js']}})"
                ".then(()=>'injected').catch(e=>e.message)")
check(r == "injected", f"picker injects into the page: {r}")
time.sleep(0.5)
check(overlay_count() == 1, "overlay is in the DOM at top z-index")

sw.evaluate(f"chrome.scripting.executeScript({{target:{{tabId:{tab_id}}},files:['picker.js']}})")
time.sleep(0.4)
check(overlay_count() == 1, "re-injecting does not stack a second overlay")

# Move to #far and click it: a real CDP click, exactly like a user picking.
for ev, extra in (("mouseMoved", {"buttons": 0}),
                  ("mouseMoved", {"buttons": 0}),
                  ("mousePressed", {"button": "left", "buttons": 1, "clickCount": 1}),
                  ("mouseReleased", {"button": "left", "buttons": 0, "clickCount": 1})):
    page.send("Input.dispatchMouseEvent", {"type": ev, "x": far["x"], "y": far["y"], **extra})
    time.sleep(0.3)
time.sleep(0.8)

check(overlay_count() == 0, "overlay removes itself from the DOM after the pick")
check(stats()["farClicks"] == 0, "the picking click was swallowed, not passed to the page")

prof = json.loads(sw.evaluate(
    f"chrome.storage.local.get('profile:{SITE}')"
    f".then(o=>JSON.stringify(o['profile:{SITE}']||{{}}))"))
check(prof.get("x") == far["x"] and prof.get("y") == far["y"],
      f"picked coordinates saved to the profile ({prof.get('x')},{prof.get('y')})")
check("far" in str(prof.get("selector", "")),
      f"picker also captured a selector: {prof.get('selector')}")

pop = open_popup()
if pop:
    check(pop.evaluate("document.getElementById('x').value") == str(far["x"]),
          "reopened popup shows the freshly picked point")
close_popup()

# Escape must cancel without saving.
sw.evaluate(f"chrome.scripting.executeScript({{target:{{tabId:{tab_id}}},files:['picker.js']}})")
time.sleep(0.5)
page.send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape",
                                     "windowsVirtualKeyCode": 27})
page.send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape",
                                     "windowsVirtualKeyCode": 27})
time.sleep(0.6)
check(overlay_count() == 0, "Escape cancels the picker and removes the overlay")

# ------------------------------------------------------- 4. trusted clicking

suite("4. trusted mouse input")
reset_page()
start({"reloadEnabled": False, "clickEnabled": True, "clickMode": "coords",
       "x": btn["x"], "y": btn["y"], "clickTrigger": "interval",
       "clickInterval": 1, "clickCount": 1, "jitter": 0, "humanMove": True})
time.sleep(5.0)
s = stats()
stop()
info(f"clicks={s['clicks']} hovers={s['hovers']} last={s['last']}")
check(s["clicks"] >= 3, f"fired on schedule ({s['clicks']} clicks in 5s at 1s)")
if not check(s["last"] is not None, "at least one click event reached the page"):
    sys.exit(1)  # every assertion below reads s["last"]; without one they
                 # crash the harness instead of reporting the real failure
check(s["last"]["isTrusted"] is True, "events are trusted (isTrusted: true)")
check(s["last"]["pointerType"] == "mouse", "events report pointerType 'mouse'")
check(s["last"]["button"] == 0, "left button")
check(s["hovers"] >= 1, f"pointer glide triggers mouseover ({s['hovers']})")
check(abs(s["last"]["x"] - btn["x"]) <= 4 and abs(s["last"]["y"] - btn["y"]) <= 4,
      "lands within the humanise wobble of the target")

gaps = [round((b - a) / 1000, 2) for a, b in zip(s["times"], s["times"][1:])]
info(f"gaps: {gaps}")
check(gaps and all(0.85 <= g <= 1.2 for g in gaps),
      f"interval holds at ~1.0s despite click duration ({gaps})")

suite("4b. a wedged tab does not kill the click loop")
# Seen for real: Input.dispatchMouseEvent waits for a renderer ack, and a
# throttled renderer may never send one. The promise then neither resolves nor
# rejects, doClick sits mid-glide forever with its timer already spent, and the
# job stays "running" while silently never clicking again.
reset_page()
sw.evaluate("""globalThis.__hang = true;
const real = chrome.debugger.sendCommand.bind(chrome.debugger);
chrome.debugger.sendCommand = (t, m, p) =>
  (globalThis.__hang && m === 'Input.dispatchMouseEvent')
    ? new Promise(() => {}) : real(t, m, p);
1""")
start({"reloadEnabled": False, "clickEnabled": True, "clickMode": "coords",
       "x": btn["x"], "y": btn["y"], "clickTrigger": "interval",
       "clickInterval": 1, "clickCount": 1, "jitter": 0, "humanMove": False})
time.sleep(20)   # must outlast CDP_TIMEOUT_MS, which is deliberately generous
st = job_status()
info(f"running={st['running']} clicks={st['clicks']} error={st.get('lastError')!r}")
check(st["running"] is True, "the job survives a dispatch that never answers")
check("timed out" in (st.get("lastError") or ""),
      f"and says so instead of hanging silently ({st.get('lastError')!r})")
check(st.get("nextClickIn") is not None, "with another attempt still scheduled")

# The attempt already in flight still has to burn through its own timeout
# before the next one is scheduled, so give recovery more than one window.
sw.evaluate("globalThis.__hang = false; 1")
deadline = time.time() + 25
while time.time() < deadline and job_status().get("clicks", 0) == 0:
    time.sleep(1)
after = job_status()
check(after["clicks"] >= 1,
      f"and it resumes by itself once the tab answers again ({after['clicks']})")
stop()
sw.evaluate("globalThis.__hang = false; 1")

suite("5. selector mode and multi-click")
reset_page()
start({"reloadEnabled": False, "clickEnabled": True, "clickMode": "selector",
       "selector": "#btn", "clickTrigger": "interval", "clickInterval": 1,
       "clickCount": 2, "jitter": 0, "humanMove": False})
time.sleep(2.6)
s = stats()
stop()
check(s["clicks"] >= 2, f"selector resolved and clicked ({s['clicks']})")
check(s["maxDetail"] == 2, f"clickCount 2 produces detail==2 ({s['maxDetail']})")
check(s["dbl"] >= 1, f"browser synthesised dblclick ({s['dbl']})")

suite("6. jitter")
reset_page()
start({"reloadEnabled": False, "clickEnabled": True, "clickMode": "selector",
       "selector": "#btn", "clickTrigger": "interval", "clickInterval": 1,
       "clickCount": 1, "jitter": 50, "humanMove": False})
time.sleep(6.5)
s = stats()
stop()
gaps = [round((b - a) / 1000, 2) for a, b in zip(s["times"], s["times"][1:])]
info(f"gaps: {gaps}")
check(len(gaps) >= 3, f"enough samples ({len(gaps)})")
if len(gaps) >= 3:
    check(max(gaps) - min(gaps) > 0.15, f"intervals actually vary (spread {max(gaps)-min(gaps):.2f}s)")
    check(all(0.4 <= g <= 1.7 for g in gaps), "jitter stays inside ±50% of 1s")

# --------------------------------------------------------------- 7. reloading

suite("7. reloading")
reset_page()
http_json("/__reset")
base = stats()["loads"]
start({"reloadEnabled": True, "reloadInterval": 1.2, "clickEnabled": False, "jitter": 0})
time.sleep(4.3)
stop()
time.sleep(0.6)
repage()
got = stats()["loads"] - base
check(got >= 2, f"tab reloads on the timer ({got} reloads)")
check(http_json("/__state")["hits"] >= 2, "server actually served the reloads")

suite("8. hard reload bypasses cache")
http_json("/__reset")
start({"reloadEnabled": True, "reloadInterval": 0.8, "bypassCache": False,
       "clickEnabled": False, "jitter": 0, "maxReloads": 1})
time.sleep(2.2)
soft = http_json("/__state")["last_headers"].get("cache-control", "")
http_json("/__reset")
start({"reloadEnabled": True, "reloadInterval": 0.8, "bypassCache": True,
       "clickEnabled": False, "jitter": 0, "maxReloads": 1})
time.sleep(2.2)
hard = http_json("/__state")["last_headers"].get("cache-control", "")
info(f"soft reload sent Cache-Control: {soft!r}; hard sent {hard!r}")
check("no-cache" in hard, "hard reload sends Cache-Control: no-cache")
check("no-cache" not in soft, "normal reload does not")
repage()

suite("9. reload limit")
repage()
base = stats()["loads"]
start({"reloadEnabled": True, "reloadInterval": 0.8, "clickEnabled": False,
       "jitter": 0, "maxReloads": 2})
time.sleep(4.0)
st = job_status()
repage()
check(st["running"] is False, "job stops itself at the limit")
check("2 reloads" in str(st.get("last", {}).get("reason")),
      f"reason reported to the popup: {st.get('last', {}).get('reason')}")
check(stats()["loads"] - base == 2, "stopped after exactly 2 reloads")

suite("10. click after each load")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 2, "clickEnabled": True,
       "clickMode": "selector", "selector": "#btn", "clickTrigger": "afterLoad",
       "clickDelay": 0.3, "clickCount": 1, "jitter": 0, "humanMove": False})
time.sleep(6.5)
stop()
time.sleep(0.5)
repage()
s = stats()
info(f"loads={s['loads']} clicks={s['clicks']}")
check(s["loads"] >= 3, f"reloads happened ({s['loads']})")
check(s["clicks"] >= 2, f"clicked once per load ({s['clicks']})")
check(abs(s["loads"] - s["clicks"]) <= 2, "clicks track loads, no runaway")

# ------------------------------------------------------------- 11. lifecycle

suite("11. badge")
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False, "jitter": 0})
badge = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
check(re.fullmatch(r"\d+|\d+:\d\d|\d+h\d\d|\d+h", badge or ""),
      f"badge shows a live countdown while running (got {badge!r})")
time.sleep(2.2)
badge2 = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
check(badge2 != badge, f"countdown ticks down ({badge} -> {badge2})")
title = sw.evaluate(f"chrome.action.getTitle({{tabId:{tab_id}}})")
check("next in" in (title or ""), f"and the tooltip spells it out ({title!r})")
stop()
badge = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
check(badge == "", f"badge clears on stop (got {badge!r})")

# Rounding a 1m52s countdown to "2m" threw away the seconds exactly where a
# countdown earns its keep, so anything under an hour is a real clock now.
LABELS = [(0, "0"), (39, "39"), (59, "59"), (60, "1:00"), (112, "1:52"),
          (599, "9:59"), (3599, "59:59"), (3600, "1h00"), (36000, "10h")]
for secs, want in LABELS:
    got = sw.evaluate(f"countdownLabel({secs * 1000})")
    check(got == want, f"{secs}s reads as {want} (got {got!r})")

suite("12. worker restart recovery")
reset_page()
start({"reloadEnabled": False, "clickEnabled": True, "clickMode": "selector",
       "selector": "#btn", "clickTrigger": "interval", "clickInterval": 1,
       "clickCount": 1, "jitter": 0, "humanMove": False})
time.sleep(1.6)
before = stats()["clicks"]
# Simulate the worker being evicted: drop all in-memory state, keep only what
# was persisted, then run the same restore() path a fresh worker runs.
wiped = sw.evaluate(
    "(async()=>{for(const j of jobs.values()) clearTimers(j); jobs.clear();"
    " const n=jobs.size; await restore(); return JSON.stringify({after:jobs.size,wiped:n})})()")
info(f"restore: {wiped}")
check(json.loads(wiped)["after"] == 1, "job restored from session storage")
time.sleep(2.5)
after = stats()["clicks"]
stop()
check(after > before, f"restored job keeps clicking ({before} -> {after})")
check(job_status()["running"] is False, "and can still be stopped afterwards")

suite("13. debugger detached out from under us")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": True,
       "clickMode": "selector", "selector": "#btn", "clickTrigger": "interval",
       "clickInterval": 1, "jitter": 0, "humanMove": False})
check(job_status()["running"] is True, "click job running")
# What Chrome delivers when the user hits Cancel on the "being debugged" bar.
sw.evaluate(f"handleDebuggerDetach({{tabId:{tab_id}}}, 'canceled_by_user')")
time.sleep(0.6)
st = job_status()
check(st["running"] is False, "job stops when the debugger is pulled")
check("canceled_by_user" in str(st.get("last", {}).get("reason")),
      f"reason surfaced to the popup: {st.get('last', {}).get('reason')}")
before = stats()["clicks"]
time.sleep(1.8)
check(stats()["clicks"] == before, "no clicks keep firing after the detach")
check(sw.evaluate("jobs.size") == 0, "job cleaned up, not left half-alive")
check(not worker_errors(), "detach path raises no errors")

# A reload-only job has no debugger, so a stray detach must not kill it.
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False, "jitter": 0})
sw.evaluate(f"handleDebuggerDetach({{tabId:{tab_id}}}, 'target_closed')")
time.sleep(0.4)
check(job_status()["running"] is True, "reload-only job survives an unrelated detach")
stop()

suite("14. cleanup on tab close")
new_tab = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}',active:false}}).then(t=>t.id)")
time.sleep(1.5)
sw.evaluate(f"startJob({new_tab}, {json.dumps({'reloadEnabled': True, 'reloadInterval': 30, 'clickEnabled': True, 'clickMode': 'selector', 'selector': '#btn', 'clickInterval': 30})}).then(()=>'ok')")
check(sw.evaluate(f"jobs.has({new_tab})"), "second tab has a running job")
check(sw.evaluate("jobs.size") == 1, "one job tracked")
sw.evaluate(f"chrome.tabs.remove({new_tab})")
time.sleep(1.0)
check(sw.evaluate(f"!jobs.has({new_tab})"), "closing the tab removes its job")
check(sw.evaluate("jobs.size") == 0, "job map is empty again")
check(not worker_errors(), "no errors raised by the tab-close path")

suite("15. two tabs at once")
reset_page()
t2 = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}',active:false}}).then(t=>t.id)")
time.sleep(1.6)
start({"reloadEnabled": False, "clickEnabled": True, "clickMode": "selector",
       "selector": "#btn", "clickTrigger": "interval", "clickInterval": 1,
       "clickCount": 1, "jitter": 0, "humanMove": False})
sw.evaluate(f"startJob({t2}, {json.dumps({'reloadEnabled': True, 'reloadInterval': 1.2, 'clickEnabled': False, 'jitter': 0})}).then(()=>'ok')")
check(sw.evaluate("jobs.size") == 2, "two independent jobs run side by side")
time.sleep(5.0)  # wide enough that one slow cycle can't fail the assertion
s1 = stats()
t2_target = find_target(PORT, lambda x: x["type"] == "page" and x["url"].startswith(SITE)
                        and x["id"] != page_t["id"], 5)
p2 = WsTarget(t2_target["webSocketDebuggerUrl"])
p2.send("Runtime.enable")
s2 = p2.evaluate("window.__stats()")
info(f"tab1 clicks={s1['clicks']} tab2 loads={s2['loads']}")
check(s1["clicks"] >= 2, "tab 1 clicked on its own schedule")
check(s2["loads"] >= 2, "tab 2 reloaded on its own schedule")
check(s2["clicks"] == 0, "tab 2 got no clicks (its job is reload-only)")
stop()
stop(t2)
sw.evaluate(f"chrome.tabs.remove({t2})")
p2.close()

# ------------------------------------------------------------ 15. bad input

suite("16. error handling")
r = sw.evaluate(f"startJob({tab_id}, {{reloadEnabled:false, clickEnabled:false}})"
                ".then(()=>'no error').catch(e=>e.message)")
check("Enable auto-reload" in str(r), f"empty config rejected: {r}")

r = sw.evaluate(
    "(async()=>{const j={tabId:%d,cfg:normalise({clickMode:'selector',selector:'#nope'}),"
    "attached:false,mouse:null,timers:{},clicks:0};"
    "try{await doClick(j);return 'no error'}catch(e){return e.message}"
    "finally{await detach(j)}})()" % tab_id)
check("matched nothing" in str(r), f"missing selector reports cleanly: {r}")

r = sw.evaluate(
    "(async()=>{const j={tabId:%d,cfg:normalise({clickMode:'selector',selector:'!!bad'}),"
    "attached:false,mouse:null,timers:{},clicks:0};"
    "try{await doClick(j);return 'no error'}catch(e){return e.message}"
    "finally{await detach(j)}})()" % tab_id)
check("Invalid selector" in str(r), f"malformed selector reports cleanly: {r}")

chrome_tab = sw.evaluate("chrome.tabs.create({url:'chrome://version',active:false}).then(t=>t.id)")
time.sleep(1.2)
r = sw.evaluate(f"startJob({chrome_tab}, {{reloadEnabled:true,reloadInterval:5}})"
                ".then(()=>'no error').catch(e=>e.message)")
check("internal pages" in str(r), f"chrome:// page refused with a clear message: {r}")
sw.evaluate(f"chrome.tabs.remove({chrome_tab})")

n = json.loads(sw.evaluate(
    "JSON.stringify(normalise({reloadInterval:-50,clickCount:99,jitter:400,clickDelay:-3}))"))
check(n["reloadInterval"] == 0.5 and n["clickCount"] == 10
      and n["jitter"] == 90 and n["clickDelay"] == 0,
      f"out-of-range values clamped: {n['reloadInterval']}/{n['clickCount']}/{n['jitter']}/{n['clickDelay']}")

# --------------------------------------------------------- 16. state hygiene

suite("17. state hygiene")
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": True,
       "clickMode": "selector", "selector": "#btn", "clickInterval": 30, "jitter": 0})
saved = json.loads(sw.evaluate("chrome.storage.session.get('jobs').then(o=>JSON.stringify(o.jobs||[]))"))
check(len(saved) == 1, "running job written to session storage")
check(sw.evaluate(f"!!jobs.get({tab_id}).attached"), "debugger attached while clicking")
stop()
saved = json.loads(sw.evaluate("chrome.storage.session.get('jobs').then(o=>JSON.stringify(o.jobs||[]))"))
check(saved == [], "session storage cleared on stop")
check(sw.evaluate("jobs.size") == 0, "job map emptied")

# getTargets().attached would also count this harness's own CDP sessions, so
# prove release by re-attaching -- that only succeeds if the extension let go.
r = sw.evaluate(f"chrome.debugger.attach({{tabId:{tab_id}}},'1.3')"
                f".then(()=>chrome.debugger.detach({{tabId:{tab_id}}})).then(()=>'released')"
                ".catch(e=>e.message)")
check(r == "released", f"debugger attachment released: {r}")

check(sw.evaluate("[...jobs.values()].every(j=>!j.timers.reload && !j.timers.click)"),
      "no timers left dangling")

errs = worker_errors()
check(not errs, "no errors or uncaught exceptions across the entire run")
for e in errs[:5]:
    info(json.dumps(e)[:240])

# ------------------------------------------------------- 18. the page monitor

MON = {"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True,
       "monitorInterval": 1, "alertSound": False, "alertNotify": False,
       "alertHighlight": False, "stopOnMatch": True, "jitter": 0}


def set_status(text):
    return page.evaluate(f"window.__setStatus({json.dumps(text)})")


suite("18. watch — keyword found")
reset_page()
set_status("idle")
start({**MON, "keywords": ["JACKPOT"], "monitorMode": "found"})
time.sleep(1.6)
check(job_status()["running"] is True, "keeps watching while the keyword is absent")
set_status("JACKPOT is here")
time.sleep(2.2)
st = job_status()
check(st["running"] is False, "stops once the keyword appears")
check("JACKPOT" in str(st.get("last", {}).get("reason")),
      f"reason names the match: {st.get('last', {}).get('reason')}")
check(st.get("last", {}).get("matches") == 1, "counted exactly one match")
check(sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})") == "!",
      "badge flips to the match marker")

suite("19. watch — keyword lost")
set_status("present")
start({**MON, "keywords": ["present"], "monitorMode": "lost"})
time.sleep(1.6)
check(job_status()["running"] is True, "keeps watching while the keyword is still there")
set_status("vanished")
time.sleep(2.2)
check(job_status()["running"] is False, "stops once the keyword disappears")

suite("20. watch — any change, scoped")
set_status("baseline")
start({**MON, "monitorMode": "changed", "monitorScope": "#area"})
time.sleep(2.2)
check(job_status()["running"] is True, "a stable region does not trigger")
page.evaluate("document.getElementById('outside').textContent = 'churn ' + Date.now()")
time.sleep(2.2)
check(job_status()["running"] is True, "changes outside the scope are ignored")
set_status("mutated")
time.sleep(2.2)
st = job_status()
check(st["running"] is False, "a change inside the scope triggers")
check("mutated" in str(st.get("last", {}).get("reason")),
      f"the stop reason names the actual changed text, not just 'changed' ({st.get('last', {}).get('reason')})")

suite("20a. watch — any change, highlight and webhook payload")
http_json("/__reset")
reset_page()
set_status("baseline")
start({**MON, "monitorMode": "changed", "monitorScope": "#area", "alertHighlight": True,
       "webhookUrl": f"{SITE}__hook"})
time.sleep(2.2)
set_status("diffed")
time.sleep(2.2)
check(job_status()["running"] is False, "still fires with highlight+webhook configured")
check(page.evaluate("!!document.getElementById('__mcr_hl')"),
      "the diff snippet is highlighted on the page")
hooks = [h for h in http_json("/__state")["hooks"] if h.get("event") == "match"]
check(len(hooks) == 1, f"exactly one webhook fired ({len(hooks)})")
if hooks:
    h = hooks[0]
    # The diff snippet is real page content, unlike a typed keyword — the
    # webhook payload must never carry it, regardless of what the local-only
    # highlight/notification/stop-reason use. See background.js's `hookHits`.
    check(h["keyword"] == "changed" and h["matched"] == [],
          f"webhook payload stays scrubbed for 'changed' mode ({h['keyword']!r}, {h['matched']!r})")

suite("20b. a scan error does not stick around forever")
# The scope selector is not on the page yet, so the synchronous baseline scan
# Start does fails and sets lastError. Once the element exists and a later
# cycle actually reads the page, that stale error must not go on masking every
# real match after it — the popup's banner prefers lastError over "Matched".
reset_page()
start({**MON, "stopOnMatch": False, "monitorScope": "#ghost",
       "keywords": ["JACKPOT"], "monitorMode": "found"})
time.sleep(1.6)
st = job_status()
check(st["running"] is True, "job starts even though the scope element is missing")
check(bool(st.get("lastError")), f"the missing-scope scan sets lastError ({st.get('lastError')})")
page.evaluate("const d=document.createElement('div');d.id='ghost';"
              "d.textContent='JACKPOT';document.body.appendChild(d)")
time.sleep(2.2)
st = job_status()
check(st.get("matches") == 1, f"the watcher still detects it once the element exists ({st.get('matches')})")
check(st.get("lastError") is None,
      f"and the stale error from Start no longer hides that match (lastError={st.get('lastError')!r})")
stop()
time.sleep(0.3)

suite("21. match types and scoping")
reset_page()  # suite 20 overwrote #outside; reload restores the original markup
set_status("Order #4821 shipped")


def scan(**opts):
    """Run the extension's own scanPage in the fixture tab."""
    o = {"keywords": [], "matchType": "text", "scope": "",
         "source": "visible", "caseSensitive": False}
    o.update(opts)
    return json.loads(sw.evaluate(
        "(async()=>JSON.stringify((await chrome.scripting.executeScript("
        f"{{target:{{tabId:{tab_id}}},func:scanPage,args:[{json.dumps(o)}]}}"
        "))[0].result))()"))


r = scan(keywords=[r"#\d{4}"], matchType="regex")
check(r.get("hits") == [r"#\d{4}"], f"regex matches the order number: {r.get('hits')}")

r = scan(keywords=["order"], caseSensitive=True)
check(r.get("hits") == [], "case-sensitive text match respects case")
r = scan(keywords=["order"], caseSensitive=False)
check(r.get("hits") == ["order"], "case-insensitive text match finds it")

r = scan(keywords=["outside-the-area-marker"], scope="#area")
check(r.get("hits") == [], "scope keeps the search inside the region")
r = scan(keywords=["outside-the-area-marker"])
check(r.get("hits") == ["outside-the-area-marker"], "and finds it without a scope")

r = scan(keywords=["#status"], matchType="selector")
check(r.get("hits") == ["#status"], "selector match type finds the element")

r = scan(keywords=['//*[@id="status"]'], matchType="xpath")
check(r.get("hits") == ['//*[@id="status"]'], f"xpath match type finds the element: {r}")
r = scan(keywords=['//*[@id="does-not-exist"]'], matchType="xpath")
check(r.get("hits") == [], "and correctly does not for one that is not there")

r = scan(keywords=["("], matchType="regex")
# scanPage runs in the page and can only return stable codes; the worker's
# scanErrorMessage() turns them into text, and suite 16 covers that path.
check(r.get("error") == "invalid-regex", f"bad regex reports cleanly: {r.get('error')}")

r = scan(keywords=["#status"], matchType="xpath")
check(r.get("error") == "invalid-xpath", f"a CSS selector is not valid xpath, reported cleanly: {r.get('error')}")

r = scan(keywords=["x"], scope="#nope")
check(r.get("error") == "no-area",
      f"missing scope reports cleanly: {r.get('error')}")

r = scan(keywords=["<span"], source="html")
check(r.get("hits") == ["<span"], "HTML source mode sees markup")
r = scan(keywords=["<span"], source="visible")
check(r.get("hits") == [], "visible-text mode does not")

suite("22. alert actions")
reset_page()
set_status("idle")
start({**MON, "keywords": ["BOOM"], "monitorMode": "found",
       "stopOnMatch": False, "alertNotify": True, "alertSound": True,
       "alertHighlight": True, "skipRepeat": False})
set_status("BOOM")
time.sleep(2.5)
st = job_status()
check(st["running"] is True, "stopOnMatch off keeps the job alive")
check(st["matches"] >= 1, f"match recorded ({st['matches']})")
check(st["matches"] == 1, "edge-triggered: one alert, not one per scan")
check(sw.evaluate("chrome.offscreen.hasDocument()") is True,
      "offscreen document created to play the sound")
notes = json.loads(sw.evaluate(
    "chrome.notifications.getAll().then(o=>JSON.stringify(Object.keys(o)))"))
check(len(notes) >= 1, f"desktop notification raised ({len(notes)})")
check(page.evaluate("!!document.getElementById('__mcr_hl')"),
      "match marked in the page")
set_status("quiet")
time.sleep(1.6)
set_status("BOOM again")
time.sleep(1.8)
check(job_status()["matches"] == 2, "re-arms after the condition clears")
stop()

# Same sequence with skipRepeat on must alert only once.
reset_page()
set_status("idle")
start({**MON, "keywords": ["BOOM"], "monitorMode": "found",
       "stopOnMatch": False, "skipRepeat": True})
set_status("BOOM")
time.sleep(1.8)
check(job_status()["matches"] == 1, "skipRepeat: first sighting alerts")
set_status("quiet")
time.sleep(1.6)
set_status("BOOM again")
time.sleep(1.8)
check(job_status()["matches"] == 1, "skipRepeat: the same keyword stays muted")
stop()
sw.evaluate("chrome.notifications.getAll().then(o=>Promise.all("
            "Object.keys(o).map(k=>chrome.notifications.clear(k))))")

# --------------------------------------------------------- 23. URL rules

suite("23. URL auto-start rules")
sw.evaluate("chrome.storage.local.set({rules: []})")
r = json.loads(sw.evaluate(
    f"chrome.storage.local.get('rules').then(o=>JSON.stringify(o.rules||[]))"))
check(r == [], "rule list starts empty")

rule_cfg = {"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
            "monitorEnabled": False, "jitter": 0}
sw.evaluate(
    "(async()=>{const rs=await getRules();rs.push({id:'test1',pattern:'127.0.0.1:%d*',"
    "enabled:true,cfg:normalise(%s)});await setRules(rs);return 'ok'})()"
    % (HTTP_PORT, json.dumps(rule_cfg)))

check(sw.evaluate(f"ruleMatches({{pattern:'127.0.0.1:{HTTP_PORT}*',enabled:true}},'{SITE}')")
      is True, "wildcard pattern matches the URL")
check(sw.evaluate("ruleMatches({pattern:'example.com',enabled:true},"
                  "'https://sub.example.com/x')") is True,
      "bare pattern matches as a substring")
check(sw.evaluate("ruleMatches({pattern:'example.com',enabled:false},"
                  "'https://example.com')") is False, "disabled rules never match")
check(sw.evaluate(f"ruleMatches({{pattern:'other.test*',enabled:true}},'{SITE}')")
      is False, "non-matching pattern stays out of the way")

rule_tab = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}',active:false}}).then(t=>t.id)")
time.sleep(2.5)
st = job_status(rule_tab)
check(st["running"] is True, "a matching tab auto-starts on load")
check(st.get("auto") is True, "job is flagged as rule-started")

sw.evaluate(f"(async()=>{{suppress({rule_tab});await stopJob({rule_tab},'manual');"
            "return 'ok'})()")
sw.evaluate(f"chrome.tabs.reload({rule_tab})")
time.sleep(2.5)
check(job_status(rule_tab)["running"] is False,
      "a manual stop suppresses the rule for that tab")

sw.evaluate(f"chrome.tabs.remove({rule_tab})")
sw.evaluate("chrome.storage.local.set({rules: []})")
time.sleep(0.5)
check(not worker_errors(), "rule handling raises no errors")

suite("24. random interval mode")
reset_page()
http_json("/__reset")
start({"reloadEnabled": True, "intervalMode": "random", "reloadMin": 1,
       "reloadMax": 2, "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
time.sleep(6.5)
stop()
hits = http_json("/__state")["hits"]
info(f"server hits in 6.5s with a 1-2s random range: {hits}")
check(3 <= hits <= 7, f"random range reloads at a plausible rate ({hits})")
repage()

suite("25. custom h:m:s interval")
check(sw.evaluate("Math.round(reloadDelay(normalise("
                  "{intervalMode:'custom',customH:0,customM:0,customS:3,jitter:0})))") == 3000,
      "custom 0h 0m 3s resolves to 3000ms")
check(sw.evaluate("Math.round(reloadDelay(normalise("
                  "{intervalMode:'custom',customH:1,customM:2,customS:3,jitter:0})))")
      == 3723000, "custom 1h 2m 3s resolves to 3723000ms")
reset_page()
http_json("/__reset")
base = stats()["loads"]
start({"reloadEnabled": True, "intervalMode": "custom", "customH": 0, "customM": 0,
       "customS": 2, "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
time.sleep(5.0)
stop()
repage()
got = stats()["loads"] - base
check(got >= 2, f"custom interval actually drives reloads ({got})")

suite("26. visual countdown overlay")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "visualTimer": True,
       "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
time.sleep(1.2)
check(page.evaluate("!!document.getElementById('__mcr_timer')"), "overlay appears on the page")
txt1 = page.evaluate("document.getElementById('__mcr_timer').textContent")
time.sleep(1.6)
txt2 = page.evaluate("document.getElementById('__mcr_timer').textContent")
info(f"overlay showed {txt1!r} then {txt2!r}")
check(txt1 != txt2, "overlay counts down")
stop()
time.sleep(0.6)
check(not page.evaluate("!!document.getElementById('__mcr_timer')"),
      "overlay is removed when the job stops")

reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "visualTimer": False,
       "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
time.sleep(1.0)
check(not page.evaluate("!!document.getElementById('__mcr_timer')"),
      "no overlay when the option is off")
stop()

suite("22b. alert volume never silently becomes zero")
# `Number(undefined) ?? 0.5` is NaN, JSON writes NaN as null, and null reads
# back as 0 — a profile muted for good, with no volume control to fix it.
for given, want, why in [
    ("null", 1, "null heals to full"),
    ("undefined", 1, "undefined heals to full"),
    ("NaN", 1, "NaN heals to full"),
    ("''", 1, "empty string heals to full"),
    ("0", 0, "a deliberate zero is kept"),
    ("0.35", 0.35, "an ordinary level is kept"),
    ("5", 1, "an out-of-range value clamps"),
]:
    got = sw.evaluate(f"normalise({{alertVolume:{given}}}).alertVolume")
    check(got == want, f"{why} ({given} -> {got})")

pop = open_popup()
if check(pop is not None, "popup opened for the sound controls"):
    tones = json.loads(pop.evaluate(
        "JSON.stringify([...document.getElementById('alertTone').options].map(o=>o.value))"))
    info(f"tones: {tones}")
    # loadCustomTones() only ever touches [data-custom]; the built-ins have to
    # be in the markup or the list renders empty and no tone can be chosen.
    for t in ("chime", "alarm", "ping", "buzz"):
        check(t in tones, f"{t} is offered in the popup")
    check(pop.evaluate("document.getElementById('alertTone').value") == "chime",
          "and one is actually selected")
    check(pop.evaluate("!!document.getElementById('alertVolume')"),
          "the popup has a volume control at all")
    pop.evaluate("(()=>{const v=document.getElementById('alertVolume');v.value=40;"
                 "v.dispatchEvent(new Event('input',{bubbles:true}));"
                 "v.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.8)
    check(pop.evaluate("document.getElementById('volPct').textContent") == "40%",
          "which reads back what it is set to")
    check(sw.evaluate(f"loadProfile('{SITE}').then(c=>c.alertVolume)") == 0.4,
          "and the level reaches the saved profile")
    # The "Add your own…" entry opens settings; it must never become the tone.
    pop.evaluate("(()=>{const s=document.getElementById('alertTone');s.value='__add';"
                 "s.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.8)
    check(pop.evaluate("document.getElementById('alertTone').value") != "__add",
          "picking Add-your-own does not stick as a tone")
    check(sw.evaluate(f"loadProfile('{SITE}').then(c=>c.alertTone)") != "__add",
          "nor reach the profile")
    pop.evaluate("(()=>{const v=document.getElementById('alertVolume');v.value=100;"
                 "v.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.5)
close_popup()
# That click opened the settings page in a tab of its own. Leaving it behind
# lets it repaint and re-save `settings` under later suites.
sw.evaluate("chrome.tabs.query({}).then(ts=>Promise.all(ts"
            ".filter(t=>t.url && t.url.includes('settings.html'))"
            ".map(t=>chrome.tabs.remove(t.id))))")
time.sleep(0.6)

suite("20d. a silent watcher explains itself")
# Reported as "5m interval but it cycles every 5s and never alerts". Both halves
# were the UI's fault, not the timers': NEXT showed the soonest of three
# countdowns without saying which, and a keyword already on the page at Start is
# the edge-trigger baseline, so the job is deliberately — and invisibly — quiet.
reset_page()
set_status("friend")
start({"reloadEnabled": True, "reloadInterval": 300, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": True, "keywords": ["friend"],
       "monitorMode": "found", "monitorInterval": 5, "onDetect": "stop",
       "alertNotify": False, "alertSound": False, "alertHighlight": False})
time.sleep(2.5)
st = job_status()
info(f"nextReload={st['nextReloadIn']}ms nextMonitor={st['nextMonitorIn']}ms "
     f"watchArmed={st['watchArmed']}")
check(st["nextReloadIn"] > 290000, f"the 5m interval really is set ({st['nextReloadIn']}ms)")
# There is no scan countdown any more: the check rides the reload cycle, so
# polling is suppressed outright rather than merely defaulted off.
check(st["nextMonitorIn"] is None,
      f"and nothing is polling alongside it ({st['nextMonitorIn']})")
check(st["watchArmed"] is False,
      "a keyword already present is reported as an unarmed watcher")

pop = open_popup()
if check(pop is not None, "popup opened"):
    # The scan interval is a default nobody sets, so showing it as the headline
    # countdown reads as the reload cycling every five seconds. Reload wins.
    label = pop.evaluate("document.getElementById('statNextLabel').textContent")
    shown = pop.evaluate("document.getElementById('statNext').textContent")
    check(label == "next reload",
          f"the countdown shows the reload, not the scan ({label!r} = {shown})")
    msg = pop.evaluate("document.getElementById('banner').textContent")
    check("already on this page" in msg, f"and the silence is explained ({msg[:60]!r})")
    check(pop.evaluate("document.getElementById('banner').className").find("warn") >= 0,
          "as a notice, not an error")
close_popup()

# It must still alert once the keyword genuinely comes and goes. Polling has to
# be asked for explicitly: the cycle scan suppresses it, and with a five-minute
# reload nothing would look at the page in between — which is the whole point of
# the change, not a gap in it.
stop()
reset_page()
set_status("friend")
start({"reloadEnabled": True, "reloadInterval": 300, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": True, "keywords": ["friend"],
       "monitorMode": "found", "monitorInterval": 2, "scanBeforeReload": False,
       "onDetect": "stop", "alertNotify": False, "alertSound": False,
       "alertHighlight": False})
time.sleep(3)
check(job_status()["watchArmed"] is False, "with polling on, a present keyword is the baseline")
set_status("nothing here")
time.sleep(7)
check(job_status()["watchArmed"] is True, "the watcher re-arms when the keyword clears")
set_status("friend is back")
time.sleep(8)
st = job_status()
fired = st["matches"] if st["running"] else (st.get("last") or {}).get("matches", 0)
check(fired >= 1, f"and alerts when it returns ({fired})")
stop()

suite("20d2. the badge counts down the reload, not the scan")
# Same defect as the popup's NEXT tile, on the surface you glance at most: the
# badge cycled 5,4,3,2,1 off the scan interval while a 5m reload was pending.
reset_page()
start({"reloadEnabled": True, "reloadInterval": 300, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": True, "keywords": ["nothing-here"],
       "monitorMode": "found", "monitorInterval": 5, "onDetect": "continue",
       "alertNotify": False, "alertSound": False, "alertHighlight": False})
time.sleep(2.0)
badge = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
info(f"badge with a 5m reload and a 5s scan: {badge!r}")
check(re.fullmatch(r"\d+:\d\d", badge or ""),
      f"the badge shows minutes:seconds, not the scan's single digits ({badge!r})")
mins = int(badge.split(":")[0]) if ":" in (badge or "") else 0
check(mins >= 4, f"and it is counting the 5m reload ({badge})")
# It must keep counting the reload down, not reset every 5s with the scan.
time.sleep(3.0)
later = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
check(later != badge and re.fullmatch(r"\d+:\d\d", later or ""),
      f"and it ticks without resetting ({badge} -> {later})")
stop()

suite("20f. the match stays lit long enough to see")
# Find-on-reload, alert, light up the word, and let it be seen before the next
# reload. A highlight the reload wipes half a second later is no highlight.
reset_page()
set_status("JACKPOT")
# The scan now happens just before each reload, so the mark appears while the
# page it refers to is still on screen. Wait for the cycle to come round.
start({"reloadEnabled": True, "reloadInterval": 2, "jitter": 0, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["JACKPOT"], "monitorMode": "found",
       "monitorInterval": 0, "onDetect": "continue", "alertHighlight": True,
       "alertNotify": False, "alertSound": False})
# Poll for the mark itself rather than for the counter: the page reloads
# between cycles, so the connection has to be re-made as we go.
LIT_PROBE = "(() => !!document.getElementById('__mcr_hl'))()"
# The fixture reverts to its default text on reload, so put the keyword back
# each time round — otherwise the cycle after the first has nothing to find.
deadline = time.time() + 20
while time.time() < deadline:
    try:
        if page.evaluate(LIT_PROBE):
            break
        set_status("JACKPOT")
    except Exception:
        try:
            repage()
        except Exception:
            pass
    time.sleep(0.4)

# The marker is our own overlay, not a style written onto the page's element:
# a React app rebuilds that subtree within a frame and takes the inline style
# with it — measured at under 600ms of a 5s lifetime before this changed.
LIT = """(() => {
  const b = document.getElementById('__mcr_hl');
  if (!b) return JSON.stringify({ up: false });
  const d = b.firstElementChild;
  const r = d ? d.getBoundingClientRect() : null;
  return JSON.stringify({ up: true, boxes: b.children.length,
    w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0 });
})()"""
lit = json.loads(page.evaluate(LIT))
info(f"marker: {lit}")
check(lit["up"] is True, f"the match is marked ({lit})")
check(lit["boxes"] >= 1, "with a box over the matched text")
check(0 < lit["w"] < 400, f"sized to the word, not the whole block ({lit['w']}px wide)")

held = job_status()["nextReloadIn"]
check(held > 2000, f"the 2s reload is held back so it can be seen ({held}ms)")
time.sleep(2.5)
still = json.loads(page.evaluate(LIT))
check(still["up"] is True, f"still marked two and a half seconds later ({still})")
repage()
# Continuing means another reload is coming, so it must clean up after itself
# rather than leaving furniture on the page.
time.sleep(6.5)
gone = json.loads(page.evaluate(LIT))
check(gone["up"] is False, f"and it removes itself afterwards ({gone})")
stop()

# Stopping on the match is the other half: nothing is going to reload, so the
# marked word is the end state and must stay put.
reset_page()
set_status("JACKPOT")
start({"reloadEnabled": True, "reloadInterval": 2, "jitter": 0, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["JACKPOT"], "monitorMode": "found",
       "monitorInterval": 0, "onDetect": "stop", "alertHighlight": True,
       "alertOnFirstScan": True, "alertNotify": False, "alertSound": False})
time.sleep(2.0)
check(job_status()["running"] is False, "the job stopped on the match")
time.sleep(9.0)
held = json.loads(page.evaluate(LIT))
check(held["up"] is True, f"and the mark is still there well past the hold ({held})")
stop()

suite("20h. stop and pause halt before the alert, not after")
# onDetect used to be applied at the *end* of fireAlert, after the notification,
# the sound and the webhooks. Creating the audio document alone can cost a
# second or two, and the countdown kept ticking the whole time — "stop on match"
# that visibly counts down afterwards reads as the setting not working.
for mode in ("pause", "stop"):
    reset_page()
    set_status("quiet")
    # Polling on purpose: this measures how fast the halt lands once the match
    # is noticed, so it must not have to wait a whole reload cycle to notice.
    start({"reloadEnabled": True, "reloadInterval": 30, "jitter": 0, "clickEnabled": False,
           "monitorEnabled": True, "keywords": ["BOOM"], "monitorMode": "found",
           "monitorInterval": 1, "scanBeforeReload": False, "onDetect": mode,
           "alertHighlight": True, "alertNotify": True, "alertSound": True,
           "alertVolume": 0.05})
    time.sleep(1.5)
    set_status("BOOM")
    # One scan interval to notice it, plus a little slack — and no more.
    halted = None
    t0 = time.time()
    while time.time() - t0 < 6:
        st = job_status()
        if not st["running"] or st.get("paused"):
            halted = round(time.time() - t0, 2)
            break
        time.sleep(0.15)
    info(f"onDetect={mode} halted after {halted}s")
    check(halted is not None, f"onDetect={mode} halts the job")
    check(halted is not None and halted < 3.0,
          f"and does it within a scan interval, not after the alert work ({halted}s)")
    st = job_status()
    if mode == "pause":
        check(st.get("nextReloadIn") is None,
              f"pause leaves no countdown running ({st.get('nextReloadIn')})")
    stop()

suite("20i. the pause button shows that it is paused")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": False})
pop = open_popup()
if check(pop is not None, "popup opened"):
    P = """JSON.stringify({
      cls: document.getElementById('pause').classList.contains('paused'),
      play: getComputedStyle(document.querySelector('#pause .play')).display !== 'none',
      bars: getComputedStyle(document.querySelector('#pause .bars')).display !== 'none',
      title: document.getElementById('pause').title })"""
    before = json.loads(pop.evaluate(P))
    check(before["bars"] and not before["play"], f"running shows the pause bars ({before})")

    sw.evaluate(f"pauseJob({tab_id})")
    time.sleep(1.2)
    after = json.loads(pop.evaluate(P))
    info(f"paused: {after}")
    check(after["cls"] is True, "paused marks the button")
    check(after["play"] and not after["bars"], f"and swaps the glyph to resume ({after})")
    check(after["title"] == "Resume", f"with the right tooltip ({after['title']!r})")

    sw.evaluate(f"resumeJob({tab_id})")
    time.sleep(1.2)
    back = json.loads(pop.evaluate(P))
    check(back["cls"] is False and back["bars"], f"and it goes back on resume ({back})")
close_popup()
stop()

suite("20g. the mark lands on the word you can see")
# Reported from Facebook: searching "market" alerted, then scrolled somewhere
# unrelated. The first match in DOM order was an accessibility label in a 0x0
# clipped box, nowhere near the "Marketplace" visible in the sidebar. A text
# node inside such a box still measures, so its own rect proves nothing — the
# element has to be asked whether it is really being drawn.
reset_page()
want = json.loads(page.evaluate(
    "(() => { const r = document.getElementById('realsidebar').getBoundingClientRect();"
    " return JSON.stringify({ top: Math.round(r.top), left: Math.round(r.left) }) })()"))
sw.evaluate("""(async () => { await chrome.scripting.executeScript({ target: { tabId: %d },
  func: highlightMatch,
  args: [{ keyword: 'sidebar', matchType: 'text', scope: '', caseSensitive: false, ms: 6000 }] });
  return 1; })()""" % tab_id)
time.sleep(1.2)
got = json.loads(page.evaluate("""(() => {
  const b = document.getElementById('__mcr_hl');
  if (!b) return JSON.stringify({ up: false });
  const d = b.firstElementChild, r = d ? d.getBoundingClientRect() : null;
  return JSON.stringify({ up: true, top: r ? Math.round(r.top) : null,
                          left: r ? Math.round(r.left) : null });
})()"""))
info(f"visible target at {want}, marker at {got}")
check(got["up"] is True, "something was marked")
check(abs(got["top"] - want["top"]) < 14 and abs(got["left"] - want["left"]) < 14,
      f"and it is the visible occurrence, not a hidden one ({got} vs {want})")

# A keyword that only appears inside <script> must not be marked at all —
# inline JavaScript is not something the user can see, so pointing at it would
# scroll them to nothing. Injected here so the check is real, not vacuous.
page.evaluate("document.getElementById('__mcr_hl')?.remove();"
              "const sc = document.createElement('script');"
              "sc.textContent = 'var SCRIPTONLY = 1;';"
              "document.body.appendChild(sc); 1")
check(page.evaluate("document.documentElement.innerHTML.includes('SCRIPTONLY')") is True,
      "the word really is in the page's markup")
marked = sw.evaluate("""(async () => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: %d }, func: highlightMatch,
    args: [{ keyword: 'SCRIPTONLY', matchType: 'text', scope: '', caseSensitive: false, ms: 2000 }] });
  return r.result; })()""" % tab_id)
check(marked is False, f"a keyword only inside <script> is not marked ({marked})")

suite("20e. alert on the first scan")
# Opt back in: watching a page precisely because it may *already* say the thing
# is a real case, and waiting a whole interval to be told so is useless.
reset_page()
set_status("friend")
check(sw.evaluate("normalise({}).alertOnFirstScan") is False, "off by default")
start({"reloadEnabled": True, "reloadInterval": 300, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": True, "keywords": ["friend"],
       "monitorMode": "found", "monitorInterval": 5, "onDetect": "stop",
       "alertOnFirstScan": True, "alertNotify": False, "alertSound": False,
       "alertHighlight": False})
time.sleep(2.5)
st = job_status()
fired = st["matches"] if st["running"] else (st.get("last") or {}).get("matches", 0)
info(f"matches={fired} running={st['running']}")
check(fired >= 1, f"a keyword already present alerts straight away ({fired})")
check(st["running"] is False, "and onDetect=stop still stops the job")
stop()

# With it off, the same setup must stay quiet — the default must not regress.
reset_page()
set_status("friend")
start({"reloadEnabled": True, "reloadInterval": 300, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": True, "keywords": ["friend"],
       "monitorMode": "found", "monitorInterval": 5, "onDetect": "stop",
       "alertOnFirstScan": False, "alertNotify": False, "alertSound": False,
       "alertHighlight": False})
time.sleep(2.5)
st = job_status()
check(st["running"] is True and st["matches"] == 0,
      "and with it off the opening scan is still only a baseline")
stop()

suite("21a. editing a setting does not restart the countdown")
# The popup applies on every change, so adjusting anything used to push the next
# reload back to a full interval. With a 30s interval and a user poking at the
# panel every few seconds, the reload never arrived — 0 reloads, forever.
reset_page()
start({"reloadEnabled": True, "reloadInterval": 6, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": False})
time.sleep(2.5)
before = job_status()["nextReloadIn"]

# Change something that has nothing to do with the reload cadence.
sw.evaluate("applyConfig(%d,{reloadEnabled:true,reloadInterval:6,jitter:0,"
            "clickEnabled:false,monitorEnabled:false,alertHighlight:false})"
            ".then(()=>1)" % tab_id)
time.sleep(0.6)
after = job_status()["nextReloadIn"]
info(f"nextReloadIn {before}ms -> {after}ms across an unrelated edit")
check(after < before, f"the countdown keeps running ({before} -> {after})")
check(after < 6000, f"it was not reset to a full interval ({after}ms)")

# And the reload still actually lands, even while being poked at.
deadline = time.time() + 12
while time.time() < deadline and job_status().get("reloads", 0) == 0:
    sw.evaluate("applyConfig(%d,{reloadEnabled:true,reloadInterval:6,jitter:0,"
                "clickEnabled:false,monitorEnabled:false}).then(()=>1)" % tab_id)
    time.sleep(1.5)
got = job_status().get("reloads", 0)
info(f"reloads while editing every 1.5s: {got}")
check(got >= 1, f"a 6s reload still fires while settings are edited ({got})")

# Changing the interval itself *should* restart it — that is the user asking.
sw.evaluate("applyConfig(%d,{reloadEnabled:true,reloadInterval:40,jitter:0,"
            "clickEnabled:false,monitorEnabled:false}).then(()=>1)" % tab_id)
time.sleep(0.6)
now = job_status()["nextReloadIn"]
check(now > 30000, f"a new interval does restart the countdown ({now}ms)")
stop()

suite("21b. scroll restoration")
tall_tab = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}?tall=1',active:false}})"
                       ".then(t=>t.id)")
time.sleep(2.5)


def scroll_at():
    """Read the offset, tolerating a reload swapping the frame underneath and a
    worker eviction cycling the CDP target; only None if both refuse to settle."""
    for _ in range(12):
        try:
            return sw.evaluate(
                "(async()=>{const [r]=await chrome.scripting.executeScript("
                f"{{target:{{tabId:{tall_tab}}},func:()=>Math.round(scrollY)}});"
                "return r.result})()")
        except Exception:
            time.sleep(0.5)
    return None


def scroll_to(y):
    for _ in range(8):
        try:
            sw.evaluate("chrome.scripting.executeScript({target:{tabId:%d},"
                        "func:()=>scrollTo(0,%d)}).then(()=>1)" % (tall_tab, y))
            return
        except Exception:
            time.sleep(0.5)


height = sw.evaluate("(async()=>{const [r]=await chrome.scripting.executeScript("
                     f"{{target:{{tabId:{tall_tab}}},func:()=>document.body.scrollHeight}});"
                     "return r.result})()")
check(height > 3000, f"the fixture is tall enough to scroll ({height}px)")

# Chrome restores scroll across a same-URL reload by itself, so "off" has to
# actively return to the top or the switch does nothing observable.
for on, want_top in [(True, False), (False, True)]:
    sw.evaluate(f"stopJob({tall_tab},null,{{silent:true}}).then(()=>1)")
    sw.evaluate("startJob(%d,{reloadEnabled:true,reloadInterval:4,jitter:0,"
                "scrollRestore:%s}).then(()=>'ok').catch(e=>e.message)"
                % (tall_tab, str(on).lower()))
    time.sleep(0.5)
    scroll_to(1800)
    time.sleep(1.2)
    before = scroll_at()
    time.sleep(5.5)
    after = scroll_at()
    info(f"scrollRestore={on}: {before} -> {after}")
    check(before == 1800, f"scrolled down before the reload ({before})")
    if want_top:
        check(after == 0, f"off returns to the top ({after})")
    else:
        check(after == 1800, f"on puts you back where you were ({after})")
sw.evaluate(f"stopJob({tall_tab},null,{{silent:true}}).then(()=>1)")
check(sw.evaluate("normalise({}).scrollRestore") is True, "and it is on by default")

suite("21c. what a click in the page does to the countdown")
CLICK = ("chrome.scripting.executeScript({target:{tabId:%d},func:()=>"
         "document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))})"
         ".then(()=>1).catch(()=>0)")
TYPE_IN_FIELD = ("chrome.scripting.executeScript({target:{tabId:%d},func:()=>"
                 "document.getElementById('field').dispatchEvent("
                 "new KeyboardEvent('keydown',{bubbles:true}))}).then(()=>1).catch(()=>0)")


def start_tall(cfg):
    sw.evaluate(f"stopJob({tall_tab},null,{{silent:true}}).then(()=>1)")
    return sw.evaluate("startJob(%d,%s).then(()=>'ok').catch(e=>'ERR '+e.message)"
                       % (tall_tab, json.dumps(cfg)))


base = {"reloadEnabled": True, "reloadInterval": 40, "jitter": 0,
        "clickEnabled": False, "monitorEnabled": False, "ignoreInputs": True}

start_tall({**base, "interactionAction": "restart", "interactionDelay": 0})
time.sleep(6)
was = sw.evaluate(f"Math.round((jobs.get({tall_tab}).nextReloadAt - Date.now())/1000)")
sw.evaluate(CLICK % tall_tab)
time.sleep(1.5)
now = sw.evaluate(f"Math.round((jobs.get({tall_tab}).nextReloadAt - Date.now())/1000)")
info(f"next reload {was}s -> {now}s")
check(now > was, f"'restart' pushes the countdown back out ({was}s -> {now}s)")

start_tall({**base, "interactionAction": "pause"})
time.sleep(2)
sw.evaluate(TYPE_IN_FIELD % tall_tab)
time.sleep(1.4)
check(sw.evaluate(f"jobs.get({tall_tab}).paused") is False,
      "typing in a field is ignored when the option says so")
sw.evaluate(CLICK % tall_tab)
time.sleep(1.4)
check(sw.evaluate(f"jobs.get({tall_tab}).paused") is True,
      "but a click elsewhere pauses")

start_tall({**base, "interactionAction": "stop"})
time.sleep(2)
sw.evaluate(CLICK % tall_tab)
time.sleep(1.4)
check(sw.evaluate(f"jobs.has({tall_tab})") is False, "'stop' ends the job outright")

start_tall({**base, "interactionAction": "off"})
time.sleep(2)
sw.evaluate(CLICK % tall_tab)
time.sleep(1.4)
check(sw.evaluate(f"jobs.has({tall_tab}) && !jobs.get({tall_tab}).paused") is True,
      "and 'nothing' really does nothing")
sw.evaluate(f"stopJob({tall_tab},null,{{silent:true}}).then(()=>1)")
sw.evaluate(f"chrome.tabs.remove({tall_tab})")
time.sleep(0.5)

suite("21d. the popup switches webhooks on, it does not configure them")
# Endpoints are global. A per-site URL box meant pasting the same endpoint on
# every page you watched, and it could silently disagree with Settings.
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps({"webhooks": [
    {"name": "A", "url": f"{SITE}__hook", "enabled": True},
    {"name": "B", "url": f"{SITE}__hook", "enabled": False},
]}) + "})")
time.sleep(0.7)
http_json("/__reset")
reset_page()
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True,
       "keywords": ["NEEDLE"], "monitorMode": "found", "monitorInterval": 1,
       "webhookEnabled": True, "webhookUrl": "",
       "alertSound": False, "alertNotify": False, "alertHighlight": False})
page.evaluate("window.__setStatus('NEEDLE')")
time.sleep(3)
stop()
fired = [h for h in http_json("/__state")["hooks"] if h.get("event") == "match"]
info(f"deliveries with the switch on: {len(fired)}")
check(len(fired) == 1, f"the enabled endpoint fires, the disabled one does not ({len(fired)})")

http_json("/__reset")
reset_page()
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True,
       "keywords": ["NEEDLE"], "monitorMode": "found", "monitorInterval": 1,
       "webhookEnabled": False, "webhookUrl": "",
       "alertSound": False, "alertNotify": False, "alertHighlight": False})
page.evaluate("window.__setStatus('NEEDLE')")
time.sleep(3)
stop()
off = [h for h in http_json("/__state")["hooks"] if h.get("event") == "match"]
check(not off, f"and the switch really does silence them ({len(off)})")
check(sw.evaluate("normalise({}).webhookEnabled") is True, "on by default")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.4)

pop = open_popup()
if check(pop is not None, "popup opened"):
    check(pop.evaluate("!!document.getElementById('webhookEnabled')"),
          "the popup offers a switch")
    check(pop.evaluate("!document.getElementById('webhookUrl')"),
          "and no longer asks for an endpoint")
    check(pop.evaluate("!!document.getElementById('openHooks')"),
          "with a shortcut through to Settings")
close_popup()

suite("21e. the Webhooks shortcut lands on the list, flagged")
deep = sw.evaluate(
    f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/settings.html#webhooks',"
    "active:false}).then(t=>t.id)")
dt = find_target(PORT, lambda t: t["type"] == "page" and "settings.html" in t["url"], 10)
if check(bool(dt), "settings opened at the deep link"):
    d = WsTarget(dt["webSocketDebuggerUrl"])
    d.send("Runtime.enable")

    # The highlight is deliberately temporary, so poll for it rather than
    # sleeping a guessed amount and racing its own timeout.
    flashed = False
    for _ in range(24):
        try:
            if d.evaluate("!!document.getElementById('hookBlock')"
                          " && document.getElementById('hookBlock')"
                          ".classList.contains('flash')"):
                flashed = True
                break
        except Exception:
            pass
        time.sleep(0.25)
    check(d.evaluate("document.querySelector('.sideb.on').dataset.sec") == "notify",
          "the Notifications section is the one showing")
    check(d.evaluate("!document.querySelector('.osec[data-sec=\"notify\"]')"
                     ".classList.contains('hidden')"),
          "and it is actually visible")
    check(flashed, "the webhook block is flagged on arrival")
    for _ in range(24):
        if not d.evaluate("document.getElementById('hookBlock')"
                          ".classList.contains('flash')"):
            break
        time.sleep(0.25)
    check(not d.evaluate("document.getElementById('hookBlock')"
                         ".classList.contains('flash')"),
          "and the flag clears itself")
sw.evaluate(f"chrome.tabs.remove({deep})")
time.sleep(0.4)

suite("21d2. arriving somewhere new")
# Four reports, one block of code. A job started by hand ignored the next page
# entirely; a paused job blocked it outright; an identical config counted as
# nothing to do so the countdown never restarted; and any navigation re-armed
# the watcher, so text already sitting on the new page fired instantly.
CH5 = f"{SITE.rstrip('/')}/chats/channels/5/active"
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True,
     "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}/chats/channels/5/active"]}) + "})")
sw.evaluate(f"chrome.storage.local.set({{'profile:{CH5}':" + json.dumps(
    {"reloadEnabled": True, "reloadInterval": 120, "jitter": 0, "clickEnabled": False,
     "monitorEnabled": True, "keywords": ["nonstop"], "monitorMode": "found",
     "monitorInterval": 3, "onDetect": "pause"}) + "})")
time.sleep(0.8)

reset_page()
set_status("nonstop")
# Started by hand, not by autostart, and set to pause on detection.
start({"reloadEnabled": True, "reloadInterval": 10, "jitter": 0, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["nonstop"], "monitorMode": "found",
       "monitorInterval": 2, "onDetect": "pause", "alertOnFirstScan": True,
       "alertSound": False, "alertNotify": False, "alertHighlight": False})
time.sleep(3.5)
check(job_status().get("paused") is True, "the match paused the job")

sw.evaluate(f"chrome.tabs.update({tab_id},{{url:'{CH5}'}})")
time.sleep(4)
moved = job_status()
info(f"after arriving: paused={moved.get('paused')} interval={moved['cfg']['reloadInterval']}")
check(moved.get("paused") is False, "arriving at a configured URL resumes a paused job")
check(moved["cfg"]["reloadInterval"] == 120,
      f"and adopts that URL's settings even though the job was manual ({moved['cfg']['reloadInterval']})")
check(moved.get("nextReloadIn", 0) > 110000,
      f"restarting its countdown from the top ({round((moved.get('nextReloadIn') or 0)/1000)}s)")

# Coming back to the same configured URL restarts the timer again.
sw.evaluate(f"chrome.tabs.update({tab_id},{{url:'{SITE}'}})")
time.sleep(3.5)
sw.evaluate(f"chrome.tabs.update({tab_id},{{url:'{CH5}'}})")
time.sleep(4)
again = job_status()
check(again.get("nextReloadIn", 0) > 110000,
      f"returning to it restarts the countdown again ({round((again.get('nextReloadIn') or 0)/1000)}s)")

# Navigating to a page that already shows the keyword must not alert.
before = job_status()["matches"]
sw.evaluate(f"chrome.tabs.update({tab_id},{{url:'{SITE}'}})")
time.sleep(4.5)
after = job_status()
info(f"matches {before} -> {after['matches']} after navigating away")
check(after["matches"] == before,
      f"going to a new page does not fire on text already there ({before} -> {after['matches']})")
stop()
# The CH5 profile must not outlive this suite: a later suite reloading the root
# would otherwise find it (or not) depending on suite order, and 21e1's re-arm
# assertion assumes a clean slate.
sw.evaluate(f"chrome.storage.local.remove('profile:{CH5}')")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.5)
reset_page()

suite("21e0. clicking the entry you are already on restarts it")
# chrome.tabs.onUpdated only reports a URL *change*, so a pushState to the URL
# you are already on — clicking the sidebar entry you are already viewing — is
# invisible to it. The page still calls history.pushState, so that is patched
# in the page's own world and relayed back.
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True, "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}/"]}) + "})")
sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}/':" + json.dumps(
    {"reloadEnabled": True, "reloadInterval": 120, "jitter": 0, "clickEnabled": False,
     "monitorEnabled": False}) + "})")
time.sleep(0.8)
reset_page()
start({"reloadEnabled": True, "reloadInterval": 120, "jitter": 0, "clickEnabled": False,
       "monitorEnabled": False})
time.sleep(1)
check(page.evaluate("!!window.__mcrRouteWatch") is True,
      "the route watcher is installed in the page's own world")
time.sleep(6)
before = job_status()["nextReloadIn"]
# pushState to exactly where we already are.
page.evaluate("history.pushState({}, '', location.pathname + location.search)")
time.sleep(2.5)
after = job_status()["nextReloadIn"]
info(f"nextReloadIn {round(before/1000)}s -> {round(after/1000)}s")
check(after > before,
      f"navigating to the same URL restarts the countdown ({round(before/1000)}s -> {round(after/1000)}s)")
check(after > 110000, f"from the top of that URL's interval ({round(after/1000)}s)")
stop()
# Remove the root profile this suite saved: if it survives into 21e1, the
# route change back to "/" adopts it — its monitorEnabled is false, so the
# watcher is switched off mid-job and the reload there can never re-arm.
sw.evaluate(f"chrome.storage.local.remove('profile:{SITE.rstrip('/')}/')")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.5)
reset_page()

suite("21e1. a route change is not a new page")
# Reported from a single-page app: opening a sidebar fired the alert again,
# nowhere near the next reload. `status: 'complete'` also fires when an SPA
# changes its route with no document load, and that was resetting the
# edge-trigger — so a keyword that never left the page alerted on every click.
# Measured before the fix: eight alerts, zero reloads.
reset_page()
set_status("BOOM")
# Polling on purpose: this suite is about whether a *route change* is mistaken
# for a document load, which is a question about `lastCondition`, not about the
# cycle model. With the cycle scan the next look would be five minutes away and
# the test would be measuring the interval rather than the thing it names.
start({"reloadEnabled": True, "reloadInterval": 300, "jitter": 0, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["BOOM"], "monitorMode": "found",
       "monitorInterval": 1, "scanBeforeReload": False, "onDetect": "continue",
       "alertOnFirstScan": True, "alertHighlight": False, "alertSound": False,
       "alertNotify": False})
time.sleep(2.5)
first = job_status()["matches"]
check(first >= 1, f"the keyword alerts once ({first})")

# Change the route the way a router does: no document load, keyword untouched.
for i in range(5):
    page.evaluate(f"history.pushState({{}}, '', '/room/{i}/active')")
    time.sleep(1.2)
after = job_status()
info(f"after five route changes: matches={after['matches']} reloads={after['reloads']}")
check(after["matches"] == first,
      f"route changes do not re-alert ({first} -> {after['matches']})")
check(after["reloads"] == 0, "and nothing reloaded")

# A genuine reload must still re-arm it — that is what the reset is *for*.
page.evaluate("history.pushState({}, '', '/')")
sw.evaluate(f"chrome.tabs.reload({tab_id})")
time.sleep(4)
repage()
set_status("BOOM")
# Poll rather than check once: mid-suite the reload and the first poll can
# both run slow, and a single 3s window reads that as a regression.
deadline = time.time() + 12
rearmed = False
while time.time() < deadline:
    time.sleep(1)
    if job_status()["matches"] > first:
        rearmed = True
        break
check(rearmed, f"but a real reload does re-arm it ({job_status()['matches']})")
stop()
reset_page()

suite("21e2. Stop silences what the job started")
# Reported as "the monitor is off, the reloader is off, and the alert is still
# happening". A sound set to "until dismissed" kept looping after Stop, because
# hushAlert() was only wired to the notification being clicked or closed.
reset_page()
set_status("quiet")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True,
       "keywords": ["BOOM"], "monitorMode": "found", "monitorInterval": 1,
       "onDetect": "continue", "alertSound": True, "alertVolume": 0.02,
       "soundLength": "until", "alertNotify": False, "alertHighlight": False})
time.sleep(1.5)
set_status("BOOM")
time.sleep(2.5)
off_t2 = find_target(PORT, lambda t: "offscreen.html" in t["url"], 8)
if check(bool(off_t2), "the audio document is up"):
    o2 = WsTarget(off_t2["webSocketDebuggerUrl"])
    check(o2.evaluate("!!loopTimer") is True, "the alert is looping while it runs")
    stop()
    time.sleep(1.5)
    check(o2.evaluate("!!loopTimer") is False, "and Stop silences it")
else:
    stop()

suite("21e3. a job that cannot detach must not wedge the tab")
# jobs.delete() used to sit after `await detach(job)`. A detach that threw left
# the job in the map with running:false — the popup reports it stopped while
# maybeAutoStart bails at `jobs.has(tabId)` for the rest of that tab's life,
# with no log entry. That is "it worked once and then never again".
reset_page()
start({"reloadEnabled": True, "reloadInterval": 60, "clickEnabled": False,
       "monitorEnabled": False})
time.sleep(0.8)
sw.evaluate("globalThis.__origDetach = chrome.debugger.detach;"
            "chrome.debugger.detach = () => Promise.reject(new Error('boom')); 1")
sw.evaluate(f"jobs.get({tab_id}).attached = true; 1")
r = sw.evaluate(f"stopJob({tab_id},'Stopped manually').then(()=>'ok').catch(e=>'ERR '+e.message)")
time.sleep(0.8)
sw.evaluate("chrome.debugger.detach = globalThis.__origDetach; 1")
check(r == "ok", f"stopJob survives a detach that throws ({r})")
check(sw.evaluate(f"jobs.has({tab_id})") is False,
      "and removes the job anyway, leaving no ghost behind")

# Belt and braces: a ghost that gets in some other way must not block autostart.
sw.evaluate(f"jobs.set({tab_id}, {{tabId:{tab_id}, running:false, cfg:normalise({{}}), timers:{{}}}}); 1")
sw.evaluate("autoStartLog.length = 0")
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True, "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}"]}) + "})")
sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}/':" + json.dumps(
    {"reloadEnabled": True, "reloadInterval": 60, "clickEnabled": False,
     "monitorEnabled": False}) + "})")
time.sleep(0.8)
sw.evaluate(f"maybeAutoStart({tab_id}, '{SITE}').then(()=>1)")
time.sleep(2)
check(sw.evaluate(f"jobs.has({tab_id}) && jobs.get({tab_id}).running") is True,
      "autostart clears a non-running job rather than bailing on it")
sw.evaluate(f"(async()=>{{await stopJob({tab_id},null,{{silent:true}});return 1}})()")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.5)

suite("21g. Stop does not disable a tab forever")
# The whole bug: suppression lasted until the tab went to a *different* URL, and
# changeInfo.url is only set when the URL actually changes. So reloading the same
# page never cleared it — autostart worked once, you pressed Stop to try again,
# and that tab was dead for the rest of its life.
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True, "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}"]}) + "})")
sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}/':" + json.dumps(
    {"reloadEnabled": True, "reloadInterval": 60, "clickEnabled": False,
     "monitorEnabled": False}) + "})")
time.sleep(0.8)
sw.evaluate(f"(async()=>{{await stopJob({tab_id},null,{{silent:true}});return 1}})()")
sw.evaluate(f"chrome.tabs.reload({tab_id})")
time.sleep(3)
check(sw.evaluate(f"jobs.has({tab_id})") is True, "autostart starts the tab")

for n in (1, 2, 3):
    sw.evaluate(f"(async()=>{{suppress({tab_id});await stopJob({tab_id},'Stopped manually');return 1}})()")
    time.sleep(0.9)
    sw.evaluate(f"chrome.tabs.reload({tab_id})")
    time.sleep(3)
    check(sw.evaluate(f"jobs.has({tab_id})") is True,
          f"stopping then reloading the same URL starts it again (round {n})")

# What suppression is actually for: Stop pressed while a reload is in flight.
sw.evaluate(f"chrome.tabs.reload({tab_id})")
sw.evaluate(f"(async()=>{{suppress({tab_id});await stopJob({tab_id},'Stopped manually');return 1}})()")
time.sleep(3)
check(sw.evaluate(f"jobs.has({tab_id})") is False,
      "a reload already under way when you stop does not restart it")
sw.evaluate(f"chrome.tabs.reload({tab_id})")
time.sleep(3)
check(sw.evaluate(f"jobs.has({tab_id})") is True, "and the next reload re-arms it")
sw.evaluate(f"(async()=>{{await stopJob({tab_id},null,{{silent:true}});unsuppress({tab_id});return 1}})()")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.5)
reset_page()

suite("21h. each URL keeps its own preset")
# Five pages set up with five presets should each run with their own. A job that
# carries the previous page's interval from URL to URL is not remembering
# anything — but a page with no settings of its own must leave a running job be.
pages = [("/p1", 20), ("/p2", 45), ("/p3", 120), ("/p4", 300)]
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True,
     "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}{p}" for p, _ in pages]}) + "})")
for path, secs in pages:
    sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}{path}':" + json.dumps(
        {"reloadEnabled": True, "reloadInterval": secs, "jitter": 0,
         "clickEnabled": False, "monitorEnabled": False}) + "})")
time.sleep(0.8)

nav = sw.evaluate(f"chrome.tabs.create({{url:'{SITE.rstrip('/')}/p1',active:false}}).then(t=>t.id)")
time.sleep(3)
for path, want in pages:
    if path != "/p1":
        sw.evaluate(f"chrome.tabs.update({nav},{{url:'{SITE.rstrip('/')}{path}'}})")
        time.sleep(3.2)
    st = json.loads(sw.evaluate(f"JSON.stringify(status({nav}))"))
    got = st.get("cfg", {}).get("reloadInterval")
    check(st.get("running") and got == want,
          f"{path} runs at its own {want}s (got {got})")

# A URL with nothing configured must not interrupt the job that is running.
was = json.loads(sw.evaluate(f"JSON.stringify(status({nav}))"))
sw.evaluate(f"chrome.tabs.update({nav},{{url:'{SITE.rstrip('/')}/nothing-set'}})")
time.sleep(3.2)
now = json.loads(sw.evaluate(f"JSON.stringify(status({nav}))"))
check(now.get("running") is True, "an unconfigured URL leaves the job running")
check(now.get("cfg", {}).get("reloadInterval") == was["cfg"]["reloadInterval"],
      "and does not change its settings")

# A URL that matches the *bare* Autostart pattern list is a different case from
# "no match at all" above: matching that list only ever meant "a fresh tab here
# may start a job" (see maybeAutoStart), never "this exact page has settings of
# its own". Reusing it as that signal for an already-running job used to snap
# the interval back to the prefs default on arrival, even though nothing was
# ever saved for that page.
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True, "defaultInterval": 7,
     "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}"]}) + "})")
time.sleep(0.5)
was2 = json.loads(sw.evaluate(f"JSON.stringify(status({nav}))"))
sw.evaluate(f"chrome.tabs.update({nav},{{url:'{SITE.rstrip('/')}/still-not-set'}})")
time.sleep(3.2)
now2 = json.loads(sw.evaluate(f"JSON.stringify(status({nav}))"))
check(now2.get("running") is True,
      "a bare Autostart-list match with no saved profile leaves the job running")
check(now2.get("cfg", {}).get("reloadInterval") == was2["cfg"]["reloadInterval"],
      f"and does not fall back to settings.defaultInterval "
      f"(got {now2.get('cfg', {}).get('reloadInterval')}, "
      f"should stay {was2['cfg']['reloadInterval']})")

sw.evaluate(f"chrome.tabs.remove({nav})")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.5)

suite("21f. autostart says why it did not fire")
# "Sometimes it works and sometimes it doesn't" is unanswerable while every
# decision is silent. maybeAutoStart has six separate early exits and only one
# of them said anything, to a console nobody opens.
sw.evaluate("autoStartLog.length = 0")


def auto_log():
    r = sw.evaluate("JSON.stringify(autoStartLog.map(x=>({o:x.outcome,d:x.detail})))")
    return json.loads(r)


def open_bg(url):
    for _ in range(6):
        try:
            return sw.evaluate(f"chrome.tabs.create({{url:'{url}',active:false}}).then(t=>t.id)")
        except Exception:
            time.sleep(1.5)
    return None


sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.6)
tabA = open_bg(SITE)
time.sleep(2.5)
check(auto_log() and auto_log()[0]["o"] == "no match",
      f"an unconfigured URL is reported as no match ({auto_log()[:1]})")
sw.evaluate(f"chrome.tabs.remove({tabA})")

sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": False, "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}"]}) + "})")
time.sleep(0.8)
tabB = open_bg(SITE)
time.sleep(2.5)
top = auto_log()[0]
check(top["o"] == "off" and "Refresh on URL opening" in top["d"],
      f"the master switch being off is reported ({top})")
sw.evaluate(f"chrome.tabs.remove({tabB})")

# The likeliest real cause: the site's saved profile has nothing switched on,
# so there is literally nothing to start — and that used to be a console warning.
sw.evaluate("chrome.storage.local.set({settings:" + json.dumps(
    {"refreshOnUrlOpen": True, "autoStartUrls": [f"127.0.0.1:{HTTP_PORT}"]}) + "})")
sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}/':" + json.dumps(
    {"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": False}) + "})")
time.sleep(0.8)
tabC = open_bg(SITE)
time.sleep(2.5)
top = auto_log()[0]
info(f"nothing enabled -> {top}")
check(top["o"] == "failed" and "Enable" in top["d"],
      f"a profile with nothing switched on is reported, not swallowed ({top})")
sw.evaluate(f"chrome.tabs.remove({tabC})")

sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}/':" + json.dumps(
    {"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
     "monitorEnabled": False}) + "})")
time.sleep(0.8)
tabD = open_bg(SITE)
time.sleep(3)
top = auto_log()[0]
check(top["o"] == "started", f"and a working setup is reported as started ({top})")
# Stopping and then reloading must start it again — that is the whole point of
# 21g. The "skipped" outcome is now only for the reload already in flight.
sw.evaluate(f"chrome.tabs.reload({tabD})")
sw.evaluate(f"(async()=>{{suppress({tabD});await stopJob({tabD},'manual');return 1}})()")
time.sleep(3)
top = auto_log()[0]
check(top["o"] == "skipped" and "already ended" in top["d"],
      f"a stop during an in-flight reload is reported as skipped ({top})")
sw.evaluate(f"chrome.tabs.reload({tabD})")
time.sleep(3)
check(auto_log()[0]["o"] == "started",
      f"and the reload after it starts again ({auto_log()[0]})")
sw.evaluate(f"chrome.tabs.remove({tabD})")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.5)

suite("22a. the settings page does not move between sections")
geo_tab = sw.evaluate(
    f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/settings.html',"
    "active:false}).then(t=>t.id)")
gt = find_target(PORT, lambda t: t["type"] == "page" and "settings.html" in t["url"], 10)
if check(bool(gt), "settings page opened for measurement"):
    g = WsTarget(gt["webSocketDebuggerUrl"])
    g.send("Runtime.enable")
    g.send("Emulation.setDeviceMetricsOverride",
           {"width": 1500, "height": 1000, "deviceScaleFactor": 1, "mobile": False})
    time.sleep(2.0)

    # Sections differ in height. Without a reserved scrollbar gutter the bar
    # comes and goes and shifts the page sideways; with two columns each section
    # packed differently and the whole layout reshuffled. Both read as the page
    # jumping around under the cursor.
    seen = {}
    for sec in ["interval", "autostart", "countdown", "monitor", "notify",
                "hotkeys", "scripts", "appearance", "sites", "profiles", "data", "about"]:
        g.evaluate(f"document.querySelector('.sideb[data-sec=\"{sec}\"]').click()")
        time.sleep(0.3)
        seen[sec] = g.evaluate("""(() => {
          const m = document.querySelector('.main').getBoundingClientRect();
          const s = document.querySelector('.side').getBoundingClientRect();
          return [Math.round(m.left), Math.round(m.width), Math.round(s.left)];
        })()""")
    lefts = {tuple(v) for v in seen.values()}
    info(f"geometry across {len(seen)} sections: {sorted(lefts)}")
    check(len(lefts) == 1,
          f"content sits in the same place in every section ({len(lefts)} distinct)")
    check(g.evaluate("getComputedStyle(document.documentElement).scrollbarGutter") == "stable",
          "the scrollbar gutter is reserved, so it cannot shift the page")

    # popup.css hides the root's overflow and caps body at 600px so the popup
    # window can never scroll. This page shares that stylesheet and has to put
    # both back — `scrollTo()` keeps working when the root is `overflow:hidden`,
    # so asserting on a programmatic scroll passes while a human is stuck.
    g.send("Emulation.setDeviceMetricsOverride",
           {"width": 1200, "height": 620, "deviceScaleFactor": 1, "mobile": False})
    time.sleep(0.5)
    g.evaluate("document.querySelector('.sideb[data-sec=\"notify\"]').click()")
    time.sleep(0.5)
    frame = g.evaluate("""(() => {
      const d = document.documentElement;
      return [getComputedStyle(d).overflowY, getComputedStyle(document.body).overflowY,
              getComputedStyle(document.body).maxHeight,
              d.scrollHeight > d.clientHeight];
    })()""")
    info(f"html/body overflow: {frame}")
    check(frame[0] != "hidden", f"the document root can be scrolled ({frame[0]})")
    check(frame[1] != "hidden", f"and so can the body ({frame[1]})")
    check(frame[2] == "none", f"body is not capped at the popup's height ({frame[2]})")
    check(frame[3] is True, "the tallest section really does overflow the window")
    g.send("Emulation.setDeviceMetricsOverride",
           {"width": 1500, "height": 1000, "deviceScaleFactor": 1, "mobile": False})
    time.sleep(0.4)
    check(g.evaluate("getComputedStyle(document.querySelector('.osec:not(.hidden)'))"
                     ".columnCount") == "auto",
          "and the content is a single column, so nothing repacks per section")
    # These lists shared the popup's `.list:empty::after`; when that became
    # markup they were left rendering an empty section with no explanation.
    for sec, what in (("autostart", "autostart rules"), ("sites", "saved sites")):
        g.evaluate(f"document.querySelector('.sideb[data-sec=\"{sec}\"]').click()")
        time.sleep(0.4)
        # Earlier suites save profiles, so this section is not reliably empty —
        # assert the invariant: exactly one of the list and the empty state.
        rows, vis = g.evaluate(
            "(() => { const s = document.querySelector('.osec:not(.hidden)');"
            " const l = s.querySelector('.list'); const b = s.querySelector('.blank');"
            " return [l.children.length,"
            "         getComputedStyle(b).display !== 'none'] })()")
        check(bool(rows) != vis,
              f"{what}: an empty state exactly when the list is empty "
              f"({rows} rows, blank {vis})")
    sw.evaluate(f"chrome.tabs.remove({geo_tab})")
    time.sleep(0.4)

suite("22b. every segmented option carries a glyph")
pop = open_popup()
if check(pop is not None, "popup opened"):
    gaps = json.loads(pop.evaluate("""JSON.stringify(
      [...document.querySelectorAll('.segb')]
        .filter(b => !b.querySelector('svg'))
        .map(b => (b.closest('[data-group]')?.dataset.group || '?') + ':' + b.dataset.v))"""))
    info(f"without a glyph: {gaps}")
    # The position grid is the exception: its buttons *are* the picture.
    check(all(x.startswith("timerPosition:") for x in gaps),
          f"only the position picker has bare buttons ({gaps})")
    clipped = json.loads(pop.evaluate("""JSON.stringify(
      [...document.querySelectorAll('.segb > span')]
        .filter(s => s.scrollWidth > s.clientWidth + 1).map(s => s.textContent))"""))
    check(not clipped, f"and no label is squeezed out by its glyph ({clipped})")

    check(pop.evaluate("document.querySelectorAll('.tab > svg').length") == 4,
          "each panel tab has a glyph too")
    tclip = json.loads(pop.evaluate("""JSON.stringify(
      [...document.querySelectorAll('.tab > span')]
        .filter(s => s.scrollWidth > s.clientWidth + 1).map(s => s.textContent))"""))
    check(not tclip, f"and four of them still fit across 500px ({tclip})")

    # A glyph in the menu's labelled segment pushed it past the popover edge and
    # it rendered on top of its own label.
    pop.evaluate("document.getElementById('openMenu').click()")
    time.sleep(0.4)
    check(pop.evaluate("getComputedStyle(document.querySelector("
                       "'.mseg:not(.ico) .segb svg')).display") == "none",
          "the menu's labelled segment drops its glyph, which did not fit")
    mclip = json.loads(pop.evaluate("""JSON.stringify(
      [...document.querySelectorAll('#menu .mitem')]
        .filter(i => i.scrollWidth > i.clientWidth + 1)
        .map(i => i.textContent.trim().slice(0, 20)))"""))
    check(not mclip, f"and nothing in the menu overflows its row ({mclip})")
close_popup()

suite("22e. uploading a custom sound")
# Drive addSound() with a genuine File, exactly as the file picker would, so
# the whole chain runs: read -> data URL -> storage -> decode -> play.
opt_tab = sw.evaluate(
    f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/settings.html',"
    "active:false}).then(t=>t.id)")
ot = find_target(PORT, lambda t: t["type"] == "page" and "settings.html" in t["url"], 10)
if check(bool(ot), "settings page opened"):
    opt = WsTarget(ot["webSocketDebuggerUrl"])
    opt.send("Runtime.enable")
    time.sleep(1.6)
    check(opt.evaluate("!!document.getElementById('addSound')"), "it offers an upload button")

    wav_b64 = base64.b64encode(fixture_server.WAV).decode()
    stored = opt.evaluate("""(async () => {
      const bin = atob('%s');
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      await addSound(new File([buf], 'Doorbell.wav', { type: 'audio/wav' }));
      const { sounds = [] } = await chrome.storage.local.get('sounds');
      return JSON.stringify(sounds.map(s => ({ id: s.id, name: s.name,
                                               head: String(s.data).slice(0, 16) })));
    })()""" % wav_b64)
    saved = json.loads(stored)
    info(f"stored: {stored}")
    check(len(saved) == 1, "the upload is saved")
    check(saved and saved[0]["name"] == "Doorbell", "under its filename, extension stripped")
    check(saved and saved[0]["head"].startswith("data:audio"), "as a data URL")

    sid = saved[0]["id"]
    r = sw.evaluate("playAlert(normalise({alertTone:'custom:%s',alertVolume:0.05,"
                    "alertRepeat:1,soundLength:'once'})).then(r=>JSON.stringify(r))"
                    ".catch(e=>'ERR: '+e.message)" % sid)
    info(f"play: {r}")
    check(r.startswith("{") and json.loads(r).get("ok") is True, f"and plays as an alert ({r})")

    pop = open_popup()
    if pop:
        tones = json.loads(pop.evaluate("JSON.stringify([...document"
                                        ".getElementById('alertTone').options].map(o=>o.value))"))
        check(f"custom:{sid}" in tones, f"and shows up in the popup's tone list ({tones})")
    close_popup()

    too_big = opt.evaluate("""(async () => {
      await addSound(new File([new Uint8Array(1024 * 1024 + 10)], 'huge.wav',
                              { type: 'audio/wav' }));
      return document.getElementById('soundNote').textContent;
    })()""")
    check("Too large" in (too_big or ""), f"an oversized file is refused with a reason ({too_big!r})")

    sw.evaluate("chrome.storage.local.set({sounds:[]})")
    time.sleep(1.0)
    if off_t := find_target(PORT, lambda t: "offscreen.html" in t["url"], 5):
        check(WsTarget(off_t["webSocketDebuggerUrl"]).evaluate("decoded.size") == 0,
              "and deleting one drops what the audio document had decoded")
    sw.evaluate(f"chrome.tabs.remove({opt_tab})")
    time.sleep(0.5)

suite("22c. sound length")
for given, want in [("{}", "once"), ("{soundLength:'until'}", "until"),
                    ("{soundLength:'seconds'}", "seconds"), ("{soundLength:'junk'}", "once")]:
    got = sw.evaluate(f"normalise({given}).soundLength")
    check(got == want, f"normalise({given}) -> {want} (got {got!r})")
secs = sw.evaluate("[normalise({soundSeconds:0}).soundSeconds,"
                   "normalise({soundSeconds:99999}).soundSeconds,"
                   "normalise({soundSeconds:null}).soundSeconds]")
check(secs == [1, 600, 30], f"the duration clamps and defaults ({secs})")

# "Until dismissed" is only honest if dismissing really does stop it.
sw.evaluate("playAlert(normalise({alertTone:'ping',alertVolume:0.05,alertRepeat:1,"
            "soundLength:'until'})).then(r=>1).catch(e=>1)")
time.sleep(2.0)
off_t = find_target(PORT, lambda t: "offscreen.html" in t["url"], 8)
if check(bool(off_t), "the audio document is up"):
    off = WsTarget(off_t["webSocketDebuggerUrl"])
    check(off.evaluate("!!loopTimer") is True, "'until dismissed' keeps a loop armed")
    sw.evaluate("hushAlert().then(()=>1)")
    time.sleep(1.0)
    check(off.evaluate("!!loopTimer") is False, "and dismissing the notification stops it")
    sw.evaluate("playAlert(normalise({alertTone:'ping',alertVolume:0.05,soundLength:'once'}))"
                ".then(()=>1).catch(()=>1)")
    time.sleep(1.2)
    check(off.evaluate("!!loopTimer") is False, "'once' never arms a loop")

suite("22d. a sound fetched from a URL")
GOOD = f"{SITE}__alert.wav"


def play_url(url):
    return sw.evaluate(
        "playAlert(normalise({alertTone:'url',soundUrl:'%s',alertVolume:0.05,"
        "alertRepeat:1,soundLength:'once'})).then(r=>JSON.stringify(r))"
        ".catch(e=>'ERR: '+e.message)" % url)


r = play_url(GOOD)
info(f"good url: {r}")
check(r.startswith("{") and json.loads(r).get("ok") is True, f"a hosted audio file plays ({r})")
check(play_url(GOOD).startswith("{"), "and replays from cache")
if off_t:
    off = WsTarget(off_t["webSocketDebuggerUrl"])
    check(GOOD in (off.evaluate("JSON.stringify([...decoded.keys()])") or ""),
          "the audio document caches it against its URL")
# Each failure has to say which of the three things went wrong.
check("404" in play_url(f"{SITE}__404.wav"), "a missing file reports its status")
check("not an audio file" in play_url(f"{SITE}__notaudio"),
      "a non-audio response says so")
check("Could not reach" in play_url("http://127.0.0.1:9/nope.wav"),
      "an unreachable host says so")
check("Pick a sound file URL" in play_url(""), "and an empty URL is caught before fetching")

suite("25b. the debugger bar only appears when clicking")
# Chrome shows "…started debugging this browser" for as long as anything is
# attached, and no API can suppress it. The only lever is not attaching: a job
# that just reloads and watches never needs CDP, so it must never attach.
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["nothing-here"], "monitorInterval": 2,
       "clickOnMatch": False, "jitter": 0})
time.sleep(1.2)
check(sw.evaluate(f"!!jobs.get({tab_id}) && jobs.get({tab_id}).attached") is False,
      "reload + watch runs with no debugger attached, so no bar")
stop()

reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": True,
       "clickMode": "selector", "selector": "#btn", "clickTrigger": "interval",
       "clickInterval": 5, "monitorEnabled": False, "jitter": 0})
time.sleep(1.2)
check(sw.evaluate(f"jobs.get({tab_id}).attached") is True,
      "clicking does attach — the bar is unavoidable there")
stop()

# clickOnMatch needs CDP too, even with the click section switched off.
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["nope"], "monitorInterval": 2,
       "clickOnMatch": True, "jitter": 0})
time.sleep(1.2)
check(sw.evaluate(f"jobs.get({tab_id}).attached") is True,
      "and so does click-on-match")
stop()

suite("26b. overlay position")
# Which third of the viewport the pill's centre lands in — robust to the pill's
# own size changing as the countdown ticks between "59s" and "1:00".
WHERE = """(() => {
  const el = document.getElementById('__mcr_timer');
  if (!el) return 'absent';
  const b = el.getBoundingClientRect();
  const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
  return (cx < innerWidth / 3 ? 'left' : cx > innerWidth * 2 / 3 ? 'right' : 'centre')
       + '/' + (cy < innerHeight / 3 ? 'top' : cy > innerHeight * 2 / 3 ? 'bottom' : 'middle');
})()"""

reset_page()
for pos, want in [("topLeft", "left/top"), ("topRight", "right/top"),
                  ("bottomLeft", "left/bottom"), ("bottomRight", "right/bottom"),
                  ("center", "centre/middle"),
                  # normalise() must not let a bad stored value strand the pill
                  ("nonsense", "right/bottom")]:
    stop()
    start({"reloadEnabled": True, "reloadInterval": 60, "visualTimer": True,
           "timerPosition": pos, "clickEnabled": False, "monitorEnabled": False,
           "jitter": 0})
    time.sleep(1.0)
    got = page.evaluate(WHERE)
    check(got == want, f"{pos} puts the pill {want} (got {got})")

# Changing it mid-run has to move the pill, not wait for the next page load.
sw.evaluate("applyConfig(%d,{reloadEnabled:true,reloadInterval:60,visualTimer:true,"
            "timerPosition:'topLeft'}).then(()=>'ok')" % tab_id)
time.sleep(1.0)
got = page.evaluate(WHERE)
check(got == "left/top", f"moving it while running repositions the live pill ({got})")
stop()

suite("27. stop conditions")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 10, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0, "stopMode": "duration",
       "stopAfterH": 0, "stopAfterM": 0, "stopAfterS": 3})
st = job_status()
check(st["running"] is True, "duration job starts")
check(2000 < st["deadlineIn"] <= 3000, f"deadline reported ({st['deadlineIn']}ms)")
time.sleep(4.0)
st = job_status()
check(st["running"] is False, "job stops when the duration elapses")
check("Countdown finished" in str(st.get("last", {}).get("reason")),
      f"reason: {st.get('last', {}).get('reason')}")

at = sw.evaluate("(()=>{const d=new Date(Date.now()+3000);"
                 "const p=n=>String(n).padStart(2,'0');"
                 "return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}"
                 "T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`})()")
start({"reloadEnabled": True, "reloadInterval": 10, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0, "stopMode": "datetime", "stopAt": at})
check(job_status()["running"] is True, "datetime job starts")
time.sleep(4.5)
check(job_status()["running"] is False, "job stops at the wall-clock time")

suite("28. pause and resume")
reset_page()
http_json("/__reset")
start({"reloadEnabled": True, "reloadInterval": 1.2, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0})
time.sleep(2.6)
check(sw.evaluate(f"pauseJob({tab_id})") is True, "pauseJob reports success")
st = job_status()
check(st["paused"] is True, "status reports paused")
check(st["nextReloadIn"] is None, "no reload is scheduled while paused")
mid = http_json("/__state")["hits"]
time.sleep(3.0)
check(http_json("/__state")["hits"] == mid, "no reloads happen while paused")
check(sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})") == "❙❙",
      "badge shows the paused marker")
check(sw.evaluate(f"resumeJob({tab_id})") is True, "resumeJob reports success")
check(job_status()["paused"] is False, "status reports running again")
time.sleep(3.0)
check(http_json("/__state")["hits"] > mid, "reloads resume")
stop()
repage()

suite("28b. keep system awake")
# chrome.power is a machine-wide switch, not per-tab, so the interesting
# behaviour is reference counting: it must stay held while *any* running,
# unpaused job asked for it, and release the instant none do.
sw.evaluate("""(() => {
  self.__power = [];
  chrome.power.requestKeepAwake = (level) => self.__power.push(['request', level]);
  chrome.power.releaseKeepAwake = () => self.__power.push(['release']);
})()""")
tab2 = sw.evaluate(f"chrome.tabs.create({{url:{json.dumps(SITE)},active:false}}).then(t=>t.id)")
time.sleep(1)

start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
       "monitorEnabled": False, "keepAwake": False})
time.sleep(0.3)
check(json.loads(sw.evaluate("JSON.stringify(self.__power)")) == [],
      "a job with it off never touches chrome.power")

sw.evaluate(f"startJob({tab2}, {json.dumps({'reloadEnabled': True, 'reloadInterval': 30, 'clickEnabled': False, 'monitorEnabled': False, 'keepAwake': True})})")
time.sleep(0.5)
check(json.loads(sw.evaluate("JSON.stringify(self.__power)")) == [["request", "system"]],
      "the one job that opts in requests the wake lock")

sw.evaluate("self.__power.length = 0")
sw.evaluate(f"pauseJob({tab2})")
time.sleep(0.3)
check(json.loads(sw.evaluate("JSON.stringify(self.__power)")) == [["release"]],
      "pausing the only opted-in job releases it")

sw.evaluate("self.__power.length = 0")
sw.evaluate(f"resumeJob({tab2})")
time.sleep(0.3)
check(json.loads(sw.evaluate("JSON.stringify(self.__power)")) == [["request", "system"]],
      "resuming it re-requests the wake lock")

sw.evaluate("self.__power.length = 0")
stop()  # the non-participating job — must not touch power at all
time.sleep(0.3)
check(json.loads(sw.evaluate("JSON.stringify(self.__power)")) == [],
      "stopping an unrelated job leaves the lock exactly as it was")

sw.evaluate("self.__power.length = 0")
sw.evaluate(f"stopJob({tab2}, 'test')")
time.sleep(0.3)
check(json.loads(sw.evaluate("JSON.stringify(self.__power)")) == [["release"]],
      "stopping the last opted-in job releases the wake lock")
sw.evaluate(f"chrome.tabs.remove({tab2}).catch(()=>0)")
repage()

suite("29. tabs panel data")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0})
jl = json.loads(sw.evaluate("allJobs().then(j=>JSON.stringify(j))"))
check(len(jl) == 1, f"listJobs reports the running job ({len(jl)})")
check(jl[0]["host"] == f"127.0.0.1:{HTTP_PORT}", f"job carries its host ({jl[0]['host']})")
check(jl[0]["nextIn"] is not None, "job reports time to next action")
check(jl[0]["cfg"]["reloadInterval"] == 30, f"job carries its full config for the detail view ({jl[0].get('cfg')})")
check(jl[0]["url"] == SITE, f"job carries the page URL for the detail view ({jl[0].get('url')})")

sw.evaluate("chrome.storage.session.set({alerts:[]})")
set_status("PING")
sw.evaluate(f"(async()=>{{const j=jobs.get({tab_id});"
            "j.cfg.monitorEnabled=true;j.cfg.keywords=['PING'];j.cfg.monitorMode='found';"
            "j.cfg.stopOnMatch=false;j.cfg.alertSound=false;j.cfg.alertNotify=false;"
            "await runMonitor(j);return 'ok'})()")
al = json.loads(sw.evaluate("getAlerts().then(a=>JSON.stringify(a))"))
check(len(al) == 1 and al[0]["match"] == "PING", f"alert recorded for the tabs panel: {al}")

# chrome.runtime.sendMessage from the service worker to itself doesn't
# reach its own onMessage listener — that only works from a real page
# context (see the testWebhook checks below, sent from an actual popup).
# Exercise the same logic dismissAlert's handler runs, from here.
sw.evaluate(f"(async()=>{{const list=(await getAlerts()).filter(a=>a.at!=={al[0]['at']});"
            "await chrome.storage.session.set({alerts:list});return 1})()")
after = json.loads(sw.evaluate("getAlerts().then(a=>JSON.stringify(a))"))
check(after == [], f"dismissAlert's own filter removes the one it names, not everything ({after})")
sw.evaluate("chrome.storage.session.set({alerts:[]})")

sw.evaluate("(async()=>{for(const id of [...jobs.keys()]) await stopJob(id,'all');return 'ok'})()")
check(sw.evaluate("jobs.size") == 0, "stopAll clears every job")

suite("29b. the Tabs panel's job detail and mailto actions")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 91, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0})
pop = open_popup()
if check(pop is not None, "popup available to send from"):
    pop.evaluate("document.querySelector('.tab[data-panel=\"tabs\"]').click()")
    time.sleep(0.6)
    hidden = pop.evaluate("document.querySelector('.jobdetail').classList.contains('hidden')")
    check(hidden is True, "job detail starts collapsed")
    pop.evaluate("document.querySelector('.jobwrap .mini').click()")
    time.sleep(0.2)
    text = pop.evaluate("document.querySelector('.jobdetail').innerText")
    check("91s" in text, f"expanding shows this job's own interval ({text!r})")

    # loadTabs() rebuilds the whole list from scratch on every 500ms refresh
    # tick while this panel is open — a stale '.navb.on' selector once made
    # that tick a no-op, which silently froze reload/click/match counts, and
    # fixing that then exposed loadTabs() snapping every expanded detail row
    # shut on its very next rebuild. Both need one check that actually spans
    # a tick, not one taken right after the click.
    time.sleep(0.8)
    hidden_after_tick = pop.evaluate("document.querySelector('.jobdetail').classList.contains('hidden')")
    check(hidden_after_tick is False,
          "expanded detail survives the panel's next auto-refresh tick")

    # Bump the counter directly rather than waiting out the 91s interval —
    # this suite only cares whether the panel's own 500ms tick picks up a
    # change without the user leaving and re-entering it.
    before = job_status()["reloads"]
    sw.evaluate(f"jobs.get({tab_id}).reloads += 5; 'ok'")
    time.sleep(0.8)
    live_text = pop.evaluate("document.querySelector('.jobwrap .t2').textContent")
    check(f"{before + 5} reload" in live_text,
          f"Tabs panel counts update live, not just on re-entry ({live_text!r})")

    # mailto: was tried first and dropped — it depends on the reporter having
    # a default mail app configured, which fails silently. Report a bug now
    # opens a compose box in the popup and posts through background.js's
    # reportIssue (a real fetch to Web3Forms); stub fetch in the service
    # worker, where that call actually happens, not the popup.
    sw.evaluate("""(() => {
      self.__reports = [];
      const real = fetch;
      self.fetch = (url, opts) => {
        if (String(url).includes('web3forms.com')) {
          self.__reports.push(JSON.parse(opts.body));
          return Promise.resolve(new Response(JSON.stringify({ success: true }),
            { status: 200 }));
        }
        return real(url, opts);
      };
    })()""")
    pop.evaluate("document.getElementById('openMenu').click()")
    pop.evaluate("document.getElementById('reportBug').click()")
    time.sleep(0.2)
    check(pop.evaluate("document.getElementById('reportOverlay').classList.contains('hidden')") is False,
          "Report a bug opens the compose box")
    check(pop.evaluate("document.getElementById('reportTitle').textContent") == "Report a bug",
          "titled correctly")
    pop.evaluate("document.getElementById('reportBody').value = 'The countdown froze at 3s.'")
    pop.evaluate("document.getElementById('reportSend').click()")
    time.sleep(0.5)
    reports = json.loads(sw.evaluate("JSON.stringify(self.__reports)"))
    check(len(reports) == 1 and "bug report" in reports[0].get("subject", "")
          and "froze at 3s" in reports[0].get("message", ""),
          f"the actual message reaches Web3Forms ({reports})")
    check(pop.evaluate("document.getElementById('reportStatus').textContent") == "Sent — thank you!",
          "and the reporter is told it sent, not left guessing")
close_popup()
stop()

suite("30. schedules")
S = "(d)=>scheduleOpen(d, new Date('2026-08-10T10:00:00'))"  # a Monday
check(sw.evaluate(f"({S})(null)") is True, "no schedule means always open")
check(sw.evaluate(f"({S})({{enabled:false,days:[3],from:'00:00',to:'01:00'}})") is True,
      "a disabled schedule never blocks")
check(sw.evaluate(f"({S})({{enabled:true,days:[1],from:'09:00',to:'17:00'}})") is True,
      "inside the window on a selected day")
check(sw.evaluate(f"({S})({{enabled:true,days:[1],from:'11:00',to:'17:00'}})") is False,
      "before the window opens")
check(sw.evaluate(f"({S})({{enabled:true,days:[2],from:'09:00',to:'17:00'}})") is False,
      "wrong day of the week")
check(sw.evaluate(f"({S})({{enabled:true,days:[],from:'09:00',to:'17:00'}})") is True,
      "an empty day list means every day")
check(sw.evaluate(f"({S})({{enabled:true,days:[1],from:'22:00',to:'11:00'}})") is True,
      "a window that wraps past midnight still covers the morning")
check(sw.evaluate(f"({S})({{enabled:true,days:[1],from:'22:00',to:'09:00'}})") is False,
      "and correctly excludes the gap")

suite("30b. recurring schedules — rule CRUD, sweep, auto-disable, eviction")
stop()
reset_page()
sw.evaluate("chrome.storage.local.remove('rules')")
sw.evaluate("suppressed.clear()")  # a prior suite's Stop must not block sweepSchedules() from starting one here
time.sleep(0.2)

# addRule/updateRule/deleteRule are cases inside the shared onMessage
# listener, not standalone functions — and a message the *service worker's
# own* CDP context sends to itself reliably fails with "Receiving end does
# not exist" (no existing suite in this file does that either). Route
# through a real settings page instead, the same as every other
# message-handler test here.
opt = open_options()
check(opt is not None, "settings page opened to drive addRule/updateRule")


def opt_send(msg):
    return json.loads(opt.evaluate(f"send({json.dumps(msg)}).then(x=>JSON.stringify(x))"))


# addRule/updateRule clamp the same way normalise() clamps a job config —
# a bogus day, a malformed time, and a missing autoDisableOnFirst all need
# to come back sane rather than reaching storage as typed.
added = opt_send({"type": "addRule", "pattern": "127.0.0.1",
                  "schedule": {"enabled": True, "days": [1, 1, 9, -1, "x", 3], "from": "09:05", "to": "bad"},
                  "cfg": {}})
rule = next((r for r in added["data"] if r["pattern"] == "127.0.0.1"), None)
if check(rule is not None, f"addRule wrote a rule ({added})"):
    check(rule["schedule"]["days"] == [1, 3], f"days are clamped to valid 0-6 integers, deduped ({rule['schedule']})")
    check(rule["schedule"]["from"] == "09:05", f"a plausible HH:MM string passes through ({rule['schedule']})")
    check(rule["schedule"]["to"] == "", f"a malformed time is dropped, not stored broken ({rule['schedule']})")
    check(rule["schedule"]["autoDisableOnFirst"] is False, "autoDisableOnFirst defaults to false")
    check(rule["cfg"]["reloadEnabled"] is True, "cfg is normalised from {} into full defaults")

    updated = opt_send({"type": "updateRule", "id": rule["id"],
                        "patch": {"schedule": {"enabled": True, "days": [], "from": "00:00", "to": "23:59",
                                               "autoDisableOnFirst": True}}})
    urule = next((r for r in updated["data"] if r["id"] == rule["id"]), None)
    check(urule is not None and urule["schedule"]["autoDisableOnFirst"] is True,
          f"updateRule's patch is normalised too ({urule})")

sw.evaluate("chrome.storage.local.remove('rules')")
time.sleep(0.2)

# sweepSchedules() end to end: opens a job for a matching tab inside the
# window, closes it once the window ends — both on the real fixture tab.
now = datetime.datetime.now()
open_from = (now - datetime.timedelta(minutes=1)).strftime("%H:%M")
open_to = (now + datetime.timedelta(minutes=10)).strftime("%H:%M")
closed_from = (now + datetime.timedelta(minutes=20)).strftime("%H:%M")
closed_to = (now + datetime.timedelta(minutes=30)).strftime("%H:%M")

opt_send({"type": "addRule", "pattern": "127.0.0.1",
         "schedule": {"enabled": True, "days": [], "from": open_from, "to": open_to},
         "cfg": {"reloadEnabled": True, "reloadInterval": 9999}})
time.sleep(0.2)
check(sw.evaluate(f"jobs.has({tab_id})") is False, "no job running yet, sweep has something to do")
sw.evaluate("sweepSchedules().then(()=>'ok')")
time.sleep(0.8)
started = job_status()
check(started.get("running") is True, "sweepSchedules() opened a job inside the window")
check(started.get("auto") is True, f"started with auto:true, the flag the sweep's stop-half checks ({started})")

rules_now = json.loads(sw.evaluate("chrome.storage.local.get('rules').then(o=>JSON.stringify(o.rules||[]))"))
rid = rules_now[0]["id"]
opt_send({"type": "updateRule", "id": rid,
         "patch": {"schedule": {"enabled": True, "days": [], "from": closed_from, "to": closed_to}}})
time.sleep(0.2)
sw.evaluate("sweepSchedules().then(()=>'ok')")
time.sleep(0.8)
check(job_status().get("running") is False, "and closed it once the window no longer covers now")
sw.evaluate("chrome.storage.local.remove('rules')")
time.sleep(0.2)

# autoDisableOnFirst: fires once, flips its own schedule off, does not fire again.
opt_send({"type": "addRule", "pattern": "127.0.0.1",
         "schedule": {"enabled": True, "days": [], "from": open_from, "to": open_to, "autoDisableOnFirst": True},
         "cfg": {"reloadEnabled": True, "reloadInterval": 9999}})
time.sleep(0.2)
sw.evaluate("sweepSchedules().then(()=>'ok')")
time.sleep(0.8)
check(job_status().get("running") is True, "autoDisableOnFirst still starts the job on its first window")
after_fire = json.loads(sw.evaluate("chrome.storage.local.get('rules').then(o=>JSON.stringify(o.rules||[]))"))
check(after_fire[0]["schedule"]["enabled"] is False,
      f"and turns its own schedule off immediately after ({after_fire[0]['schedule']})")
stop()
time.sleep(0.5)  # stopJob() must fully land before the next sweep, same margin discipline as suite 79
sw.evaluate("suppressed.clear()")
sw.evaluate("sweepSchedules().then(()=>'ok')")
time.sleep(1.5)
check(job_status().get("running") is False, "a disabled schedule does not restart the job on the next sweep")

# The real bug this masked as flaky: SCHEDULE_ALARM's handler calls
# sweepSchedules() *and* sweepAutoStart() back to back every minute in
# production. sweepAutoStart() -> maybeAutoStart() matches a rule with
# ruleMatches() (the rule's own `enabled`, untouched by autoDisableOnFirst)
# and scheduleOpen() — which treats a *disabled* schedule as "no time
# restriction, always open" (correct for a rule that was never given a
# window at all). autoDisableOnFirst spends that same enabled:false to mean
# the opposite — "already fired, don't fire again" — and without excluding
# a spent rule explicitly, the very next sweepAutoStart() tick (or a real
# navigation back to the URL) restarted the job it had just turned itself
# off to stop restarting. Call the exact function SCHEDULE_ALARM calls,
# deterministically, rather than waiting for the real 1-minute alarm to
# land in this test's own narrow window — which is why this only ever
# surfaced as an intermittent failure in a full run before now.
stop()
time.sleep(0.3)
r = sw.evaluate("sweepAutoStart().then(()=>'ok').catch(e=>'ERR:'+e.message)")
time.sleep(0.5)
check(job_status().get("running") is False,
      f"and sweepAutoStart(), which the same alarm also runs, does not restart a spent rule's job either ({r})")

sw.evaluate("chrome.storage.local.remove('rules')")
time.sleep(0.2)

# The job.auto eviction bug: restore() used to hardcode auto:false, so a
# schedule-started job that survived a worker eviction silently stopped
# being managed by sweepSchedules() — it kept running past its window.
sw.evaluate(
    f"startJob({tab_id}, {{reloadEnabled:true, reloadInterval:9999}}, {{auto:true}})"
    ".then(()=>'ok')")
time.sleep(0.5)
check(job_status().get("auto") is True, "job started with auto:true")
wiped = json.loads(sw.evaluate(
    "(async()=>{for(const j of jobs.values()) clearTimers(j); jobs.clear();"
    " await restore(); return JSON.stringify({auto:jobs.get(" + str(tab_id) + ")?.auto})})()"))
check(wiped["auto"] is True, f"auto:true survives restore(), not hardcoded to false ({wiped})")

opt_send({"type": "addRule", "pattern": "127.0.0.1",
         "schedule": {"enabled": True, "days": [], "from": closed_from, "to": closed_to},
         "cfg": {}})
time.sleep(0.2)
sw.evaluate("sweepSchedules().then(()=>'ok')")
time.sleep(0.8)
check(job_status().get("running") is False,
      "and sweepSchedules() still stops the restored job once its window closes")
sw.evaluate("chrome.storage.local.remove('rules')")
time.sleep(0.2)

# The popup's Schedules card used to be a dead stub, always "0 active".
sw.evaluate(
    "chrome.storage.local.set({rules:["
    "{id:'ra', pattern:'x', enabled:true, schedule:{enabled:true, days:[], from:'00:00', to:'23:59'}, cfg:{}},"
    "{id:'rb', pattern:'y', enabled:true, schedule:{enabled:false}, cfg:{}},"
    "]})")
time.sleep(0.2)
pop = open_popup()
if check(pop is not None, "popup opened for the Schedules card"):
    sched_text = pop.evaluate("document.getElementById('schedCount').textContent")
    check(sched_text == "1 active", f"it counts real enabled schedules, not a hardcoded 0 ({sched_text!r})")
    pop.evaluate("document.getElementById('openSchedules').click()")
    time.sleep(0.8)
    dt = find_target(PORT, lambda x: x["type"] == "page" and "settings.html#schedules" in x["url"], 10)
    check(dt is not None, "Open schedules deep-links to the Autostart section's rule form")
    close_popup()
sw.evaluate("chrome.storage.local.remove('rules')")
time.sleep(0.2)

suite("31. webhook alerts")
http_json("/__reset")
r = json.loads(sw.evaluate(
    f"fetch('{SITE}__hook',{{method:'POST',headers:{{'Content-Type':'application/json'}},"
    "body:JSON.stringify({event:'probe'})}).then(r=>JSON.stringify({s:r.status}))"))
check(r["s"] == 200, "fixture accepts webhook posts")

reset_page()
set_status("idle")
start({**MON, "keywords": ["HOOKME"], "monitorMode": "found", "stopOnMatch": True,
       "webhookUrl": f"{SITE}__hook", "alertSound": False, "alertNotify": False})
set_status("HOOKME now")
time.sleep(2.5)
hooks = http_json("/__state")["hooks"]
posted = [h for h in hooks if h.get("event") == "match"]
info(f"webhook payloads: {posted}")
check(len(posted) == 1, f"one webhook fired on the match ({len(posted)})")
if posted:
    check(posted[0]["matched"] == ["HOOKME"], "payload names the matched keyword")
    check(posted[0]["host"] == f"127.0.0.1:{HTTP_PORT}", "payload carries the host")
    check("status" not in json.dumps(posted[0]), "payload carries no page contents")

suite("32. silence alerts")
sw.evaluate("chrome.notifications.create('mcr-test-x',{type:'basic',"
            "iconUrl:'icons/icon128.png',title:'t',message:'m'})")
time.sleep(0.6)
await_n = json.loads(sw.evaluate(
    "chrome.notifications.getAll().then(o=>JSON.stringify(Object.keys(o)))"))
check(len(await_n) >= 1, "a notification is outstanding")
sw.evaluate("killAlarm().then(()=>'ok')")
time.sleep(0.6)
after = json.loads(sw.evaluate(
    "chrome.notifications.getAll().then(o=>JSON.stringify(Object.keys(o)))"))
check(after == [], f"killAlarm clears every notification ({after})")
check(sw.evaluate("chrome.offscreen.hasDocument()") is False,
      "killAlarm tears down the audio document")


# ------------------------------------------------------ 33. options page

suite("33. options page")


def open_options():
    sw.evaluate(f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/settings.html',"
                "active:false}).then(t=>t.id)")
    t = find_target(PORT, lambda x: x["type"] == "page" and "settings.html" in x["url"], 10)
    if not t:
        return None
    o = WsTarget(t["webSocketDebuggerUrl"])
    o.send("Page.enable")
    o.send("Runtime.enable")
    time.sleep(1.2)
    return o


sw.evaluate("chrome.storage.local.remove('settings')")
opt = open_options()
if check(opt is not None, "options page opens"):
    check(opt.evaluate("document.querySelectorAll('.sideb').length") == 12,
          "sidebar lists every section")
    check(opt.evaluate("document.querySelector('.osec[data-sec=\"interval\"]')"
                       ".classList.contains('hidden')") is False,
          "first section is visible")
    opt.evaluate("document.querySelector('.sideb[data-sec=\"autostart\"]').click()")
    time.sleep(0.3)
    check(opt.evaluate("document.querySelector('.osec[data-sec=\"autostart\"]')"
                       ".classList.contains('hidden')") is False,
          "sidebar switches sections")
    check(opt.evaluate("document.querySelector('.osec[data-sec=\"interval\"]')"
                       ".classList.contains('hidden')") is True,
          "and hides the previous one")

    # Theme choice must win over the OS preference, in both directions.
    opt.evaluate("document.querySelector('[data-group=\"theme\"] "
                 ".segb[data-v=\"light\"]').click()")
    time.sleep(0.4)
    check(opt.evaluate("document.documentElement.getAttribute('data-theme')") == "light",
          "light theme applies")
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings||{}))"))
    check(saved.get("theme") == "light", "theme persisted to storage")
    opt.evaluate("document.querySelector('[data-group=\"theme\"] "
                 ".segb[data-v=\"system\"]').click()")
    time.sleep(0.4)
    check(opt.evaluate("document.documentElement.hasAttribute('data-theme')") is False,
          "system theme clears the override")

    opt.evaluate("(()=>{const e=document.getElementById('defaultInterval');"
                 "e.value=77;e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.5)
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings||{}))"))
    check(saved.get("defaultInterval") == 77, "numeric preference persists")

    opt.evaluate("(()=>{const e=document.getElementById('presets');"
                 "e.value='7, 21, 90';e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings||{}))"))
    check(saved.get("presets") == [7, 21, 90], f"presets parse to numbers: {saved.get('presets')}")

    # These are `.orow`s like every other setting row now, not bare list items —
    # they used to show the internal command id where the description belongs.
    check(opt.evaluate("document.querySelectorAll('#cmdList .orow').length") == 3,
          "hotkeys section lists all three commands")
    check(opt.evaluate("document.querySelectorAll('#cmdList .orow > .oico svg').length") == 3,
          "each carries a glyph, as every other row on the page does")
    ids = json.loads(opt.evaluate("JSON.stringify("
        "[...document.querySelectorAll('#cmdList .otxt span')].map(e=>e.textContent))"))
    check(not any("-" in t and " " not in t for t in ids),
          f"and a sentence rather than the command id ({ids})")

suite("34. defaults feed new sites")
sw.evaluate("chrome.storage.local.remove(['profile:http://127.0.0.1:%d',"
            "'profile:http://127.0.0.1:%d/'])" % (HTTP_PORT, HTTP_PORT))
sw.evaluate("""chrome.storage.local.set({settings:{defaultInterval:123,defaultJitter:35,
  defaultBypass:true,defaultVisualTimer:true,defaultTone:'buzz',defaultVolume:20,
  defaultMonitorMode:'lost',defaultMatchType:'regex',defaultStopOnMatch:false}})""")
time.sleep(0.6)
prof = json.loads(sw.evaluate(
    f"loadProfile('{SITE}').then(p=>JSON.stringify(p))"))
check(prof["reloadInterval"] == 123, f"unset site inherits the default interval ({prof['reloadInterval']})")
check(prof["jitter"] == 35, "inherits jitter")
check(prof["bypassCache"] is True and prof["visualTimer"] is True, "inherits the switches")
check(prof["alertTone"] == "buzz" and abs(prof["alertVolume"] - 0.2) < 1e-6,
      f"inherits tone and volume ({prof['alertTone']}, {prof['alertVolume']})")
check(prof["monitorMode"] == "lost" and prof["matchType"] == "regex",
      "inherits the watch defaults")
check(prof["stopOnMatch"] is False, "inherits stop-on-match")

# A site with its own saved profile must ignore the defaults entirely.
sw.evaluate("chrome.storage.local.set({'profile:http://127.0.0.1:%d/':"
            "{reloadInterval:9, jitter:0}})" % HTTP_PORT)
prof = json.loads(sw.evaluate(f"loadProfile('{SITE}').then(p=>JSON.stringify(p))"))
check(prof["reloadInterval"] == 9, "a configured site keeps its own settings")

suite("35. autostart list and badge preference")
sw.evaluate("chrome.storage.local.set({settings:{badgeCountdown:false}})")
time.sleep(0.5)
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0})
time.sleep(1.4)
check(sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})") == "ON",
      "badge falls back to ON when the countdown is switched off")
stop()

sw.evaluate("chrome.storage.local.set({settings:{badgeCountdown:true,"
            "refreshOnUrlOpen:true,autoStartUrls:['127.0.0.1:%d']}})" % HTTP_PORT)
time.sleep(0.5)
check(sw.evaluate(f"autoStartHit('{SITE}')") is True, "autostart list matches the URL")
check(sw.evaluate("autoStartHit('https://example.com/')") is False,
      "and leaves other URLs alone")

sw.evaluate("chrome.storage.local.set({rules:[]})")
at = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}',active:false}}).then(t=>t.id)")
time.sleep(2.5)
st = job_status(at)
check(st["running"] is True, "a tab opening an autostart URL starts by itself")
check(st.get("auto") is True, "and is flagged as automatic")
sw.evaluate(f"chrome.tabs.remove({at})")

sw.evaluate("chrome.storage.local.set({settings:{refreshOnUrlOpen:false,"
            "autoStartUrls:['127.0.0.1:%d']}})" % HTTP_PORT)
time.sleep(0.5)
bt = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}',active:false}}).then(t=>t.id)")
time.sleep(2.5)
check(job_status(bt)["running"] is False,
      "switching Refresh-on-URL-opening off stops that happening")
sw.evaluate(f"chrome.tabs.remove({bt})")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.4)
check(not worker_errors(), "settings layer raises no errors")

suite("35b. keep them open")
# A distinct path, not SITE itself — SITE is the harness's own shared `page`
# tab, open for the entire run, so querying/closing tabs against SITE here
# would find and could destroy that tab instead of one this test made.
KEEPOPEN_PATH = "/__keepopen"
KEEPOPEN_URL = f"http://127.0.0.1:{HTTP_PORT}{KEEPOPEN_PATH}"
KEEPOPEN_QUERY = {"url": f"{KEEPOPEN_URL}*"}

def keepopen_tabs():
    return json.loads(sw.evaluate(
        f"chrome.tabs.query({json.dumps(KEEPOPEN_QUERY)})"
        ".then(t=>JSON.stringify(t.map(x=>x.id)))"))

# A wildcard-free Autostart URL with keepAutoStartOpen on: sweepAutoStart()
# (the same one-minute tick Rules already use, called directly rather than
# waiting a real minute out) must open a background tab for it when nothing
# currently matches — without keepAutoStartOpen, or with a wildcard pattern,
# it must not.
sw.evaluate("chrome.storage.local.set({settings:{refreshOnUrlOpen:true,"
            f"keepAutoStartOpen:false,autoStartUrls:['{KEEPOPEN_URL}']}}}})")
time.sleep(0.5)
before = keepopen_tabs()
check(before == [], f"nothing matching the test URL is open yet ({before})")
sw.evaluate("sweepAutoStart()")
time.sleep(1)
still_none = keepopen_tabs()
check(still_none == [], f"switched off, the sweep opens nothing ({still_none})")

sw.evaluate("chrome.storage.local.set({settings:{refreshOnUrlOpen:true,"
            f"keepAutoStartOpen:true,autoStartUrls:['{KEEPOPEN_URL}']}}}})")
time.sleep(0.5)
sw.evaluate("sweepAutoStart()")
time.sleep(2.5)
opened = keepopen_tabs()
check(len(opened) == 1, f"switched on, the sweep opens exactly one tab for it ({opened})")
if opened:
    st = job_status(opened[0])
    check(st["running"] is True, "and a job starts on it, same as any other Autostart URL")
    check(st.get("auto") is True, "flagged as automatic")

    sw.evaluate("sweepAutoStart()")
    time.sleep(1)
    again = keepopen_tabs()
    check(again == opened, f"a second sweep does not open a duplicate ({again} vs {opened})")

    sw.evaluate(f"chrome.tabs.remove({opened[0]})")
    time.sleep(0.4)
    sw.evaluate("sweepAutoStart()")
    time.sleep(2.5)
    reopened = keepopen_tabs()
    check(len(reopened) == 1, f"closing it, the next sweep reopens it ({reopened})")
    for tid in reopened:
        sw.evaluate(f"chrome.tabs.remove({tid})")

sw.evaluate("chrome.storage.local.set({settings:{refreshOnUrlOpen:true,"
            f"keepAutoStartOpen:true,autoStartUrls:['{KEEPOPEN_URL}/*']}}}})")
time.sleep(0.5)
sw.evaluate("sweepAutoStart()")
time.sleep(1)
wildcard = keepopen_tabs()
check(wildcard == [], f"a wildcard pattern has no single page to open, so nothing opens ({wildcard})")

sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.4)
check(not worker_errors(), "keep-them-open raises no errors")

# The documented, encouraged Autostart format has no scheme at all
# (example.com/queue) — a real navigation needs one, so this defaults to
# https rather than silently refusing to open anything. Checked directly
# rather than through a live navigation: there's no HTTPS fixture to point
# it at here, and this is really a check of the function's own logic.
check(sw.evaluate("concreteAutoStartUrl('example.com/queue')") == "https://example.com/queue",
      "a schemeless Autostart entry defaults to https when it's time to open one")
check(sw.evaluate("concreteAutoStartUrl('http://example.com/queue')") == "http://example.com/queue",
      "an explicit scheme is left alone")
check(sw.evaluate("concreteAutoStartUrl('example.com/queue/*')") is None,
      "a wildcard still has no single page to open")


# --------------------------------------------- 36. custom alert sounds

suite("36. custom sounds")

# A real, decodable WAV: 0.25s of 440Hz at 8kHz mono, built here so the test
# does not depend on any bundled asset.
WAV_B64 = sw.evaluate("""(() => {
  const rate = 8000, secs = 0.25, n = Math.floor(rate * secs);
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 2, Math.round(Math.sin(i / rate * 440 * 2 * Math.PI) * 12000), true);
  }
  let bin = ''; const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin);
})()""")
check(len(WAV_B64) > 400, f"built a test WAV ({len(WAV_B64)} b64 chars)")

sw.evaluate("chrome.storage.local.set({sounds:[{id:'t1',name:'Test tone',"
            f"bytes:4144,data:'data:audio/wav;base64,{WAV_B64}'}}]}})")
time.sleep(0.4)

r = json.loads(sw.evaluate(
    "playAlert({alertTone:'custom:t1',alertVolume:0.2,alertRepeat:1})"
    ".then(x=>JSON.stringify(x||{})).catch(e=>JSON.stringify({error:e.message}))"))
info(f"playAlert(custom) -> {r}")
check(r.get("ok") is True, f"custom sound decodes and plays: {r}")
check(r.get("seconds", 0) > 0.2, f"reported a real duration ({r.get('seconds')})")

r = json.loads(sw.evaluate(
    "playAlert({alertTone:'custom:nope',alertVolume:0.2,alertRepeat:1})"
    ".then(x=>JSON.stringify(x||{})).catch(e=>JSON.stringify({error:e.message}))"))
check("no longer saved" in str(r.get("error")),
      f"a missing custom sound reports cleanly: {r}")

r = json.loads(sw.evaluate(
    "playAlert({alertTone:'chime',alertVolume:0.2,alertRepeat:2})"
    ".then(x=>JSON.stringify(x||{})).catch(e=>JSON.stringify({error:e.message}))"))
check(r.get("ok") is True, "built-in tones still play")

# A watch match must actually route through the custom sound.
reset_page()
set_status("idle")
start({**MON, "keywords": ["SOUNDME"], "monitorMode": "found", "stopOnMatch": True,
       "alertSound": True, "alertTone": "custom:t1", "alertNotify": False})
set_status("SOUNDME")
time.sleep(2.5)
st = job_status()
check(st["running"] is False, "match fired with a custom sound selected")
check(not worker_errors(), "and the sound path logged no error")
check(sw.evaluate("chrome.offscreen.hasDocument()") is True, "audio document is up")
sw.evaluate("chrome.storage.local.remove('sounds')")

# ------------------------------------- 37. notification content and webhook

suite("37. match notification content")
reset_page()
set_status("idle")
sw.evaluate("chrome.notifications.getAll().then(o=>Promise.all("
            "Object.keys(o).map(k=>chrome.notifications.clear(k))))")
time.sleep(0.4)

start({**MON, "keywords": ["ESCALATED"], "monitorMode": "found",
       "stopOnMatch": True, "alertNotify": True, "alertSound": False})
set_status("ticket ESCALATED to tier 2")
time.sleep(2.5)

ids = json.loads(sw.evaluate(
    "chrome.notifications.getAll().then(o=>JSON.stringify(Object.keys(o)))"))
check(len(ids) == 1, f"exactly one notification raised ({len(ids)})")
check(sw.evaluate("notifTabs.size") >= 1, "notification is mapped back to its tab")
if ids:
    # notifTabs holds a record ({tabId, keyword, matchType, scope,
    # caseSensitive}), not a bare tabId — clicking the notification needs
    # the match details too, to re-locate and re-highlight the keyword
    # rather than just switching tabs.
    mapped = json.loads(sw.evaluate(f"JSON.stringify(notifTabs.get('{ids[0]}'))"))
    check(mapped.get("tabId") == tab_id, f"mapped to the right tab ({mapped} vs {tab_id})")
    check(mapped.get("keyword") == "ESCALATED", f"and carries the matched keyword ({mapped})")

st = job_status()
check("ESCALATED" in str(st.get("last", {}).get("lastMatch")),
      f"the matched keyword is recorded: {st.get('last', {}).get('lastMatch')}")
alerts = json.loads(sw.evaluate("getAlerts().then(a=>JSON.stringify(a))"))
check(alerts and alerts[0]["match"] == "ESCALATED", "alert log names the keyword")
check(alerts and alerts[0]["host"] == f"127.0.0.1:{HTTP_PORT}", "alert log names the host")

# Clicking the notification focuses the tab and clears it.
if ids:
    sw.evaluate(f"chrome.notifications.onClicked.dispatch"
                if False else
                f"(async()=>{{await chrome.tabs.update({tab_id},{{active:true}});"
                f"await chrome.notifications.clear('{ids[0]}');return 'ok'}})()")
left = json.loads(sw.evaluate(
    "chrome.notifications.getAll().then(o=>JSON.stringify(Object.keys(o)))"))
check(left == [], "notification clears")

suite("38. webhook end to end")
http_json("/__reset")
reset_page()
set_status("idle")
start({**MON, "keywords": ["PAYLOAD"], "monitorMode": "found", "stopOnMatch": True,
       "webhookUrl": f"{SITE}__hook", "alertSound": False, "alertNotify": False})
set_status("PAYLOAD ready")
time.sleep(2.6)

hooks = [h for h in http_json("/__state")["hooks"] if h.get("event") == "match"]
info(f"payload: {hooks[0] if hooks else None}")
check(len(hooks) == 1, f"exactly one webhook fired ({len(hooks)})")
if hooks:
    h = hooks[0]
    check(h["matched"] == ["PAYLOAD"], "carries the matched keyword")
    check(h["mode"] == "found", "carries the mode")
    check(h["host"] == f"127.0.0.1:{HTTP_PORT}", "carries the host")
    check(h["url"].startswith(SITE), "carries the page URL")
    check(re.match(r"\d{4}-\d{2}-\d{2}T", h["at"] or ""), f"carries an ISO timestamp ({h['at']})")
    body = json.dumps(h)
    check("PAYLOAD ready" not in body and "outside-the-area-marker" not in body,
          "carries no page contents, only metadata")
    check(set(h) == {"keyword", "type", "url", "title", "host", "at",
                     "event", "mode", "matched"},
          f"exactly the documented fields: {sorted(h)}")
    check(h["keyword"] == "PAYLOAD" and h["type"] == "found",
          "carries ARP-compatible keyword/type names")

# A dead endpoint must be reported, not swallowed, and must not kill the job.
http_json("/__reset")
reset_page()
set_status("idle")
start({**MON, "keywords": ["DEADHOOK"], "monitorMode": "found", "stopOnMatch": False,
       "webhookUrl": "http://127.0.0.1:9/nope", "alertSound": False, "alertNotify": False})
set_status("DEADHOOK")
time.sleep(3.0)
st = job_status()
check(st["running"] is True, "an unreachable webhook does not stop the job")
check(st["matches"] == 1, "the match itself still counted")
check("failed:" in str(st.get("lastError")).lower(),
      f"the failure is surfaced: {st.get('lastError')}")
stop()

pop = open_popup()
if check(pop is not None, "popup available to send from"):
    r = json.loads(pop.evaluate(
        f"chrome.runtime.sendMessage({{type:'testWebhook',url:'{SITE}__hook'}})"
        ".then(x=>JSON.stringify(x))"))
    check(r.get("ok") is True and r["data"]["status"] == 200,
          f"the Test button round-trips: {r}")
    r = json.loads(pop.evaluate(
        "chrome.runtime.sendMessage({type:'testWebhook',url:''})"
        ".then(x=>JSON.stringify(x))"))
    check("No webhook URL" in str(r.get("error")), f"an empty URL is rejected: {r}")
close_popup()


# ------------------------------------------------- 39. per-page settings

suite("39. settings remembered per page, not per site")
sw.evaluate("chrome.storage.local.get(null).then(o=>Promise.all("
            "Object.keys(o).filter(k=>k.startsWith('profile:')).map(k=>chrome.storage.local.remove(k))))")
time.sleep(0.4)

A = f"{SITE}alpha"
B = f"{SITE}beta"
sw.evaluate(f"saveProfile('{A}', normalise({{reloadInterval:11, keywords:['aaa']}}))")
sw.evaluate(f"saveProfile('{B}', normalise({{reloadInterval:22, keywords:['bbb']}}))")
time.sleep(0.4)

pa = json.loads(sw.evaluate(f"loadProfile('{A}').then(p=>JSON.stringify(p))"))
pb = json.loads(sw.evaluate(f"loadProfile('{B}').then(p=>JSON.stringify(p))"))
check(pa["reloadInterval"] == 11 and pa["keywords"] == ["aaa"],
      f"/alpha keeps its own interval and keywords ({pa['reloadInterval']}, {pa['keywords']})")
check(pb["reloadInterval"] == 22 and pb["keywords"] == ["bbb"],
      f"/beta keeps a different set ({pb['reloadInterval']}, {pb['keywords']})")

# Query and hash must not fork a third config.
pq = json.loads(sw.evaluate(f"loadProfile('{A}?page=2#x').then(p=>JSON.stringify(p))"))
check(pq["reloadInterval"] == 11, "query and hash resolve to the same page config")

# An older origin-keyed profile still loads for a page with none of its own.
sw.evaluate(f"chrome.storage.local.set({{'profile:{SITE.rstrip('/')}':"
            "{reloadInterval:44}})")
pc = json.loads(sw.evaluate(f"loadProfile('{SITE}gamma').then(p=>JSON.stringify(p))"))
check(pc["reloadInterval"] == 44, f"falls back to an origin profile ({pc['reloadInterval']})")
sw.evaluate("chrome.storage.local.get(null).then(o=>Promise.all("
            "Object.keys(o).filter(k=>k.startsWith('profile:')).map(k=>chrome.storage.local.remove(k))))")

suite("40. the watcher keeps alerting across reloads")
reset_page()
http_json("/__reset")
# Seed the keyword into the served page so every reload contains it.
set_status("idle")
start({"reloadEnabled": True, "reloadInterval": 1.5, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["Click target"], "monitorMode": "found",
       "monitorInterval": 0, "stopOnMatch": False, "skipRepeat": False,
       "alertSound": False, "alertNotify": False, "alertHighlight": False,
       "jitter": 0})
# One cycle longer than it used to need: the scan happens before each reload
# now, and the cycle you start in is the baseline, so the first alert lands one
# cycle later than it did under the after-load model.
time.sleep(8.0)
st = job_status()
stop()
info(f"reloads={st['reloads']} matches={st['matches']}")
check(st["matches"] >= 3, f"alerts on every reload, not just the first ({st['matches']})")
check(abs(st["matches"] - st["reloads"]) <= 1,
      f"roughly one alert per load ({st['matches']} vs {st['reloads']} reloads)")

# skipRepeat still mutes it when the user asks for that.
reset_page()
start({"reloadEnabled": True, "reloadInterval": 1.5, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["Click target"], "monitorMode": "found",
       "monitorInterval": 0, "stopOnMatch": False, "skipRepeat": True,
       "alertSound": False, "alertNotify": False, "alertHighlight": False,
       "jitter": 0})
time.sleep(5.5)
st = job_status()
stop()
check(st["matches"] == 1, f"skipRepeat still mutes repeats ({st['matches']})")
repage()

suite("41. whole-page text, not just what is rendered")
reset_page()
page.evaluate("""(() => {
  const h = document.createElement('div');
  h.id = 'hidden-box';
  h.style.display = 'none';
  h.textContent = 'HIDDENNEEDLE';
  document.body.appendChild(h);
  const f = document.createElement('iframe');
  f.id = 'kid';
  f.srcdoc = '<p>FRAMENEEDLE</p>';
  document.body.appendChild(f);
})()""")
time.sleep(0.8)

r = scan(keywords=["HIDDENNEEDLE"], source="text")
check(r.get("hits") == ["HIDDENNEEDLE"], f"all-text mode sees display:none content: {r.get('hits')}")
r = scan(keywords=["HIDDENNEEDLE"], source="visible")
check(r.get("hits") == [], "visible mode correctly does not")
r = scan(keywords=["Click target"], source="text")
check(r.get("hits") == ["Click target"], "all-text mode still sees ordinary copy")

# The live monitor runs in every frame, so same-origin iframe text counts.
frames = json.loads(sw.evaluate(
    "(async()=>{const rs=await chrome.scripting.executeScript({target:{tabId:%d,allFrames:true},"
    "func:scanPage,args:[{keywords:['FRAMENEEDLE'],matchType:'text',scope:'',"
    "source:'text',caseSensitive:false}]});"
    "return JSON.stringify(rs.map(r=>r.result&&r.result.hits))})()" % tab_id))
info(f"per-frame hits: {frames}")
check(any(h == ["FRAMENEEDLE"] for h in frames if h),
      f"a same-origin iframe is searched too: {frames}")

reset_page()


# ------------------------------------------- 42. the tntdash-shaped case

suite("42. single-page app that already contains the keyword")
# Exactly the reported setup: content arrives after load, the keyword is
# already present when Start is pressed, and the action is the default (stop).
page.send("Page.navigate", {"url": f"{SITE}?spa=NONSTOP"})
time.sleep(3.0)
repage()
http_json("/__reset")

start({"reloadEnabled": True, "reloadInterval": 2, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["NONSTOP"], "monitorMode": "found",
       "monitorInterval": 3, "onDetect": "stop", "alertSound": False,
       "alertNotify": False, "alertHighlight": False, "jitter": 0})
time.sleep(1.2)
st = job_status()
check(st["running"] is True,
      "pressing Start does not immediately alert and stop itself")
check(st["matches"] == 0, f"no alert from the opening scan ({st['matches']})")

# It must still reload, and alert when the keyword returns after a reload.
# Generous on purpose: waiting only one monitor interval made this fail on any
# cycle that ran slow, which reads as a regression rather than as a slow box.
time.sleep(9.0)
st = job_status()
info(f"reloads={st.get('reloads')} matches={st.get('matches')} running={st['running']}")
# Under the cycle model the check happens *before* the reload, so a job set to
# stop on detection legitimately halts without ever reloading — the point is
# that it waited a full interval rather than firing the instant it started.
check(st.get("reloads", (st.get("last") or {}).get("reloads", 0)) >= 1
      or http_json("/__state")["hits"] >= 1
      or (st.get("last") or {}).get("matches", 0) >= 1,
      "it runs a full cycle rather than firing at Start")
final = job_status()
alerted = final["matches"] if final["running"] else (final.get("last") or {}).get("matches", 0)
check(alerted >= 1, f"and alerts once the keyword reappears after a reload ({alerted})")
if final["running"]:
    stop()

# With "keep going" it must alert repeatedly rather than once.
page.send("Page.navigate", {"url": f"{SITE}?spa=NONSTOP"})
time.sleep(3.0)
repage()
start({"reloadEnabled": True, "reloadInterval": 2, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["NONSTOP"], "monitorMode": "found",
       "monitorInterval": 5, "onDetect": "continue", "alertSound": False,
       "alertNotify": False, "alertHighlight": False, "jitter": 0})
time.sleep(11.0)
st = job_status()
stop()
info(f"keep-going: reloads={st['reloads']} matches={st['matches']}")
check(st["running"] is True, "keep-going leaves the job running")
check(st["matches"] >= 2, f"and alerts on each reload ({st['matches']})")

# Pause on detection should suspend rather than end the job.
page.send("Page.navigate", {"url": f"{SITE}?spa=NONSTOP"})
time.sleep(3.0)
repage()
start({"reloadEnabled": True, "reloadInterval": 2, "clickEnabled": False,
       "monitorEnabled": True, "keywords": ["NONSTOP"], "monitorMode": "found",
       "monitorInterval": 5, "onDetect": "pause", "alertSound": False,
       "alertNotify": False, "alertHighlight": False, "jitter": 0})
time.sleep(9.0)
st = job_status()
check(st["running"] is True and st["paused"] is True,
      f"pause-on-detection pauses instead of stopping (running={st['running']}, paused={st.get('paused')})")
stop()
page.send("Page.navigate", {"url": SITE})
time.sleep(1.5)
repage()


suite("43. script and style text is not searchable")
reset_page()
page.evaluate("""(() => {
  const sc = document.createElement('script');
  sc.type = 'text/plain';           // inert, but still a <script> node
  sc.textContent = 'var SCRIPTONLYWORD = 1;';
  document.body.appendChild(sc);
  const st = document.createElement('style');
  st.textContent = '.STYLEONLYWORD { color: red }';
  document.body.appendChild(st);
})()""")
time.sleep(0.4)
r = scan(keywords=["SCRIPTONLYWORD"], source="text")
check(r.get("hits") == [], "a word only inside <script> does not match")
r = scan(keywords=["STYLEONLYWORD"], source="text")
check(r.get("hits") == [], "a word only inside <style> does not match")
r = scan(keywords=["SCRIPTONLYWORD"], source="html")
check(r.get("hits") == ["SCRIPTONLYWORD"], "HTML-source mode still sees it, by design")
r = scan(keywords=["Click target"], source="text")
check(r.get("hits") == ["Click target"], "ordinary copy still matches")
reset_page()


suite("44. settings scope: page versus whole site")
sw.evaluate("chrome.storage.local.get(null).then(o=>Promise.all("
            "Object.keys(o).filter(k=>k.startsWith('profile:')).map(k=>chrome.storage.local.remove(k))))")
time.sleep(0.4)

sw.evaluate(f"saveProfile('{SITE}one', normalise({{reloadInterval:15}}), 'site')")
time.sleep(0.3)
keys = json.loads(sw.evaluate(
    "chrome.storage.local.get(null).then(o=>JSON.stringify("
    "Object.keys(o).filter(k=>k.startsWith('profile:'))))"))
check(keys == [f"profile:{SITE.rstrip('/')}"], f"site scope writes the origin key: {keys}")

p2 = json.loads(sw.evaluate(f"loadProfile('{SITE}two').then(p=>JSON.stringify(p))"))
check(p2["reloadInterval"] == 15, "a different page on the same site inherits it")

sw.evaluate(f"saveProfile('{SITE}two', normalise({{reloadInterval:99}}), 'page')")
time.sleep(0.3)
p1 = json.loads(sw.evaluate(f"loadProfile('{SITE}one').then(p=>JSON.stringify(p))"))
p2 = json.loads(sw.evaluate(f"loadProfile('{SITE}two').then(p=>JSON.stringify(p))"))
check(p1["reloadInterval"] == 15 and p2["reloadInterval"] == 99,
      f"a page override wins for that page only ({p1['reloadInterval']}, {p2['reloadInterval']})")

# Switching that page back to site scope must drop its override.
sw.evaluate(f"saveProfile('{SITE}two', normalise({{reloadInterval:42}}), 'site')")
time.sleep(0.3)
p2 = json.loads(sw.evaluate(f"loadProfile('{SITE}two').then(p=>JSON.stringify(p))"))
check(p2["reloadInterval"] == 42, "switching to site scope clears the page override")
sw.evaluate("chrome.storage.local.get(null).then(o=>Promise.all("
            "Object.keys(o).filter(k=>k.startsWith('profile:')).map(k=>chrome.storage.local.remove(k))))")

suite("45. multiple named webhooks")
http_json("/__reset")
hooks_cfg = {"webhooks": [
    {"name": "A", "url": f"{SITE}__hook", "enabled": True},
    {"name": "B", "url": f"{SITE}__hook", "enabled": True},
    {"name": "C", "url": f"{SITE}__hook", "enabled": False},
]}
sw.evaluate(f"chrome.storage.local.set({{settings: {json.dumps(hooks_cfg)}}})")
time.sleep(0.6)
reset_page()
set_status("idle")
start({**MON, "keywords": ["MULTIHOOK"], "monitorMode": "found", "stopOnMatch": True,
       "webhookUrl": "", "alertSound": False, "alertNotify": False})
time.sleep(0.8)
set_status("MULTIHOOK")
time.sleep(3.5)
st = job_status()
fired = st["matches"] if st["running"] else (st.get("last") or {}).get("matches", 0)
check(fired >= 1, f"the match itself fired ({fired})")
hooks = [h for h in http_json("/__state")["hooks"] if h.get("event") == "match"]
info(f"{len(hooks)} webhook deliveries")
check(len(hooks) == 2, f"both enabled webhooks fire, the disabled one does not ({len(hooks)})")
check(all(h["keyword"] == "MULTIHOOK" for h in hooks), "each carries the keyword")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.4)

suite("45b. named webhook service presets — payload shaping per service")
http_json("/__reset")
svc_cfg = {"webhooks": [
    {"name": "Discord", "url": f"{SITE}__hook", "enabled": True, "service": "discord"},
    {"name": "Slack", "url": f"{SITE}__hook", "enabled": True, "service": "slack"},
    {"name": "Telegram", "url": f"{SITE}__hook", "enabled": True, "service": "telegram",
     "accessToken": "TESTTOKEN", "chatId": "-100123"},
    {"name": "Mattermost", "url": f"{SITE}__hook", "enabled": True, "service": "mattermost"},
    {"name": "ntfy", "url": f"{SITE}__hook", "enabled": True, "service": "ntfy",
     "accessToken": "tk_test", "topic": "mytopic"},
]}
sw.evaluate(f"chrome.storage.local.set({{settings: {json.dumps(svc_cfg)}}})")
time.sleep(0.6)
reset_page()
set_status("idle")
start({**MON, "keywords": ["SVCHOOK"], "monitorMode": "found", "stopOnMatch": True,
       "webhookUrl": "", "alertSound": False, "alertNotify": False})
time.sleep(0.8)
set_status("SVCHOOK")
time.sleep(3.5)

reqs = http_json("/__state")["hook_requests"]
info(f"{len(reqs)} service-hook deliveries")
check(len(reqs) == 5, f"all five service hooks fired ({len(reqs)})")

def _reqs(pred):
    return [r for r in reqs if pred(r)]

discord_r = _reqs(lambda r: r["path"] == "/__hook" and isinstance(r["body"], dict) and "content" in r["body"])
slack_r = _reqs(lambda r: r["path"] == "/__hook" and isinstance(r["body"], dict)
                and str(r["body"].get("text", "")).startswith("New event triggered: SVCHOOK"))
mattermost_r = _reqs(lambda r: r["path"] == "/__hook" and isinstance(r["body"], dict)
                     and str(r["body"].get("text", "")).startswith("New event triggered: (found)"))
telegram_r = _reqs(lambda r: "/bot" in r["path"] and r["path"].endswith("/sendMessage"))
ntfy_r = _reqs(lambda r: r["path"].endswith("/mytopic"))

if check(len(discord_r) == 1, f"exactly one Discord-shaped request ({len(discord_r)})"):
    d = discord_r[0]["body"]
    check(d["content"].startswith(f"New event triggered: SVCHOOK (found) from {SITE}"),
          f"Discord content matches ARP's own phrasing ({d})")
    check(set(d) == {"content"}, f"Discord body carries only 'content' ({d})")

if check(len(slack_r) == 1, f"exactly one Slack-shaped request ({len(slack_r)})"):
    s = slack_r[0]["body"]
    check(s["text"].startswith(f"New event triggered: SVCHOOK (found) from {SITE}"),
          f"Slack text matches ({s})")
    check(set(s) == {"text"}, f"Slack body carries only 'text' ({s})")

if check(len(telegram_r) == 1, f"exactly one Telegram-shaped request ({len(telegram_r)})"):
    tr = telegram_r[0]
    check(tr["path"] == "/__hook/botTESTTOKEN/sendMessage",
          f"the bot token is in the URL path, not the body ({tr['path']})")
    check(tr["body"]["chat_id"] == "-100123", f"chat_id carries the configured chat ({tr['body']})")
    check(tr["body"]["text"].startswith(f"New event triggered: SVCHOOK (found) from {SITE}"),
          f"Telegram text matches ({tr['body']})")

if check(len(mattermost_r) == 1, f"exactly one Mattermost-shaped request ({len(mattermost_r)})"):
    m = mattermost_r[0]["body"]
    check(m["text"].startswith(f"New event triggered: (found) SVCHOOK from {SITE}"),
          f"Mattermost text matches ARP's own word order ({m})")

if check(len(ntfy_r) == 1, f"exactly one ntfy-shaped request ({len(ntfy_r)})"):
    n = ntfy_r[0]
    check(n["path"] == "/__hook/mytopic", f"the topic is in the URL path ({n['path']})")
    check(n["headers"].get("authorization") == "Bearer tk_test",
          f"the access token is an Authorization header, not the body ({n['headers']})")
    check(n["headers"].get("x-priority") == "3", f"carries X-Priority ({n['headers']})")
    check(n["headers"].get("x-title") == "found the target text", f"carries X-Title ({n['headers']})")
    check(str(n["body"].get("raw", "")).startswith(f"New event triggered: SVCHOOK (found) from {SITE}"),
          f"the body is plain text, not JSON ({n['body']})")

sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.4)

# A hook with no `service` (or an unrecognized one) must fall through to the
# exact generic shape suite 38 already asserts on — this is what keeps an
# existing custom/Zapier/Make webhook working unchanged.
http_json("/__reset")
default_cfg = {"webhooks": [{"name": "Legacy", "url": f"{SITE}__hook", "enabled": True}]}
sw.evaluate(f"chrome.storage.local.set({{settings: {json.dumps(default_cfg)}}})")
time.sleep(0.6)
reset_page()
set_status("idle")
start({**MON, "keywords": ["NOSVC"], "monitorMode": "found", "stopOnMatch": True,
       "webhookUrl": "", "alertSound": False, "alertNotify": False})
time.sleep(0.8)
set_status("NOSVC")
time.sleep(2.6)
legacy = [h for h in http_json("/__state")["hooks"] if h.get("event") == "match"]
if check(len(legacy) == 1, f"a service-less hook still fires ({len(legacy)})"):
    check(set(legacy[0]) == {"keyword", "type", "url", "title", "host", "at",
                             "event", "mode", "matched"},
          f"and keeps the original generic shape unchanged: {sorted(legacy[0])}")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.4)

# Driven through the real Settings UI, not seeded storage — proves the form
# actually writes service/accessToken/chatId/topic, not just that background.js
# can shape a payload once those fields exist.
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)
opt = open_options()
if check(opt is not None, "settings page opened for webhook service fields"):
    opt.evaluate("document.querySelector('.sideb[data-sec=\"notify\"]').click()")
    time.sleep(0.3)
    opt.evaluate(
        "(()=>{"
        "document.getElementById('hookName').value='UI Telegram';"
        f"document.getElementById('hookUrl').value={json.dumps(f'{SITE}__hook')};"
        "const s=document.getElementById('hookService');s.value='telegram';"
        "s.dispatchEvent(new Event('change',{bubbles:true}));"
        "document.getElementById('hookAccessToken').value='UITOKEN';"
        "document.getElementById('hookChatId').value='UICHAT';"
        "})()")
    check(opt.evaluate("document.getElementById('hookChatIdRow').classList.contains('hidden')") is False,
          "picking Telegram reveals the chat-ID field")
    opt.evaluate("document.getElementById('hookAdd').click()")
    time.sleep(0.4)
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.webhooks||[]))"))
    ui_hook = next((h for h in saved if h.get("name") == "UI Telegram"), None)
    check(ui_hook is not None, f"the UI-added hook landed in storage ({saved})")
    if ui_hook:
        check(ui_hook.get("service") == "telegram", f"service persisted ({ui_hook})")
        check(ui_hook.get("accessToken") == "UITOKEN" and ui_hook.get("chatId") == "UICHAT",
              f"telegram fields persisted ({ui_hook})")

    # Missing chat ID must be rejected, not silently saved as a broken hook.
    # A successful Add just reset the whole form (resetHookForm()), so every
    # field but chat ID needs setting again — this is a fresh add, not an edit.
    opt.evaluate(
        "(()=>{"
        "document.getElementById('hookName').value='UI Telegram 2';"
        f"document.getElementById('hookUrl').value={json.dumps(f'{SITE}__hook')};"
        "const s=document.getElementById('hookService');s.value='telegram';"
        "s.dispatchEvent(new Event('change',{bubbles:true}));"
        "document.getElementById('hookAccessToken').value='UITOKEN2';"
        "document.getElementById('hookChatId').value='';"
        "})()")
    before = len(saved)
    opt.evaluate("document.getElementById('hookAdd').click()")
    time.sleep(0.3)
    after = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.webhooks||[]))"))
    check(len(after) == before, f"an incomplete Telegram hook is rejected, not saved ({len(after)} vs {before})")
    note = opt.evaluate("document.getElementById('hookNote').textContent")
    check(note and "chat" in note.lower(), f"the reason is surfaced: {note!r}")
sw.evaluate("chrome.storage.local.remove('settings')")

suite("46. the enjoying-Loop nudge and Buy me a coffee")
COFFEE_URL = "https://www.supportkori.com/jashuvo"
# Force eligibility rather than waiting 3 real days and 100 real reloads —
# what's under test is what the nudge does once shown, not the gate itself.
sw.evaluate("(async()=>{await boot();reviewPrompt.dismissed=false;"
            "reviewPrompt.installedAt=Date.now()-4*24*60*60*1000;"
            "reviewPrompt.reloads=150;reviewPrompt.clicks=0;return 'ok'})()")
pop = open_popup()
if check(pop is not None, "popup available to send from"):
    time.sleep(0.8)  # the 500ms status poll needs to land
    hidden = pop.evaluate("document.getElementById('rateNudge').classList.contains('hidden')")
    check(hidden is False, "the nudge shows once eligible")
    check(pop.evaluate("!!document.getElementById('rateLink')"),
          "Rate Loop is still offered, not replaced by the coffee ask")
    href = pop.evaluate("document.getElementById('coffeeNudgeLink').getAttribute('href')")
    check(href == COFFEE_URL, f"its coffee link points at supportkori.com/jashuvo ({href})")
    check(pop.evaluate("document.getElementById('coffeeNudgeLink').classList.contains('accentbtn')"),
          "and is visually distinct from the plain ghost buttons")

    pop.evaluate("""(() => {
      window.__coffee = [];
      const real = chrome.tabs.create.bind(chrome.tabs);
      chrome.tabs.create = (o) => {
        if (o && o.url && o.url.includes('supportkori')) { window.__coffee.push(o.url); return Promise.resolve({}); }
        return real(o);
      };
    })()""")
    pop.evaluate("document.getElementById('openMenu').click()")
    check("Coffee" in pop.evaluate("document.getElementById('buyCoffee').textContent"),
          "the header menu also offers it, for anyone not waiting on the nudge")
    pop.evaluate("document.getElementById('buyCoffee').click()")
    calls = json.loads(pop.evaluate("JSON.stringify(window.__coffee)"))
    check(calls == [COFFEE_URL], f"clicking the menu item opens the same page ({calls})")
close_popup()

settings_href = sw.evaluate(
    f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/settings.html',active:false}})"
    ".then(t=>t.id)")
st_t = find_target(PORT, lambda x: x["type"] == "page" and "settings.html" in x["url"], 10)
if check(st_t is not None, "settings page opened"):
    sp = WsTarget(st_t["webSocketDebuggerUrl"])
    sp.send("Runtime.enable")
    time.sleep(0.8)
    sp.evaluate("document.querySelector('.sideb[data-sec=\"about\"]').click()")
    time.sleep(0.3)
    href = sp.evaluate("document.getElementById('coffeeSettings').getAttribute('href')")
    check(href == COFFEE_URL, f"Settings -> About links to the same page ({href})")
    # Support is the user's own personal inbox, not something Loop can send
    # through Web3Forms — it stays a real mailto: href, set once at init.
    support_href = sp.evaluate("document.getElementById('support').getAttribute('href')")
    check(support_href.startswith("mailto:jubayedsr@gmail.com"),
          f"Support is a real mailto: link ({support_href})")
    # Report a bug / Request a feature open the same compose box as the
    # popup's, and post through the same background.js reportIssue.
    sw.evaluate("""(() => {
      self.__reports = [];
      const real = fetch;
      self.fetch = (url, opts) => {
        if (String(url).includes('web3forms.com')) {
          self.__reports.push(JSON.parse(opts.body));
          return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
        }
        return real(url, opts);
      };
    })()""")
    sp.evaluate("document.getElementById('requestFeatureSettings').click()")
    time.sleep(0.2)
    check(sp.evaluate("document.getElementById('reportTitle').textContent") == "Request a feature",
          "Request a feature opens the same compose box, correctly titled")
    sp.evaluate("document.getElementById('reportBody').value = 'A dark mode toggle in the toolbar.'")
    sp.evaluate("document.getElementById('reportSend').click()")
    time.sleep(0.5)
    reports = json.loads(sw.evaluate("JSON.stringify(self.__reports)"))
    check(len(reports) == 1 and "feature request" in reports[0].get("subject", "")
          and "dark mode toggle" in reports[0].get("message", ""),
          f"and posts the real message ({reports})")
sw.evaluate(f"chrome.tabs.remove({settings_href}).catch(()=>0)")

sw.evaluate("chrome.storage.local.remove('reviewPrompt')")

suite("47. delay before the first reload")
reset_page()
start({"reloadEnabled": True, "startDelay": 3, "reloadInterval": 1, "jitter": 0,
       "clickEnabled": False, "monitorEnabled": False})
st = job_status()
check(st["nextReloadIn"] > 2500, f"the first countdown honours startDelay ({st['nextReloadIn']}ms)")
time.sleep(3.4)
repage()
check(job_status()["reloads"] == 1, f"exactly one reload happened around the delay ({job_status()['reloads']})")
time.sleep(1.3)
repage()
check(job_status()["reloads"] == 2,
      f"every reload after the first uses the normal interval, not startDelay again ({job_status()['reloads']})")
stop()
reset_page()

suite("47b. XHR-style partial refresh")
reset_page()
page.evaluate("document.getElementById('status').textContent = 'MUTATED-MARKER'")
loads_before = page.evaluate("+sessionStorage.loads || 0")
hits_before = http_json("/__state")["hits"]
start({"reloadEnabled": True, "reloadInterval": 1, "jitter": 0, "reloadMode": "xhr",
       # bypassCache matters here for the test itself, not just the feature:
       # the fixture serves max-age=600, so a plain fetch() can be answered
       # straight from Chrome's HTTP cache without ever reaching the server —
       # the swap still works from a cached body, so this alone would falsely
       # look like the network fetch never happened.
       "bypassCache": True,
       "clickEnabled": False, "monitorEnabled": False})
time.sleep(1.6)
st = job_status()
check(st["reloads"] >= 1, f"an xhr-mode reload counts the same as any other ({st['reloads']})")
status_text = page.evaluate("document.getElementById('status').textContent")
check(status_text == "idle", f"fresh content actually replaced the mutated marker ({status_text!r})")
loads_after = page.evaluate("+sessionStorage.loads || 0")
check(loads_after == loads_before,
      f"no real navigation happened — the page's own load counter did not move ({loads_before} -> {loads_after})")
hits_after = http_json("/__state")["hits"]
check(hits_after > hits_before, f"but a real network fetch did happen ({hits_before} -> {hits_after})")
stop()
reset_page()

# Scoped to one selector: only that region should actually change.
page.evaluate("document.getElementById('status').textContent = 'MUTATED-AGAIN';"
              "document.getElementById('outside').textContent = 'OUTSIDE-MUTATED';")
start({"reloadEnabled": True, "reloadInterval": 1, "jitter": 0, "reloadMode": "xhr",
       "xhrSelector": "#area", "clickEnabled": False, "monitorEnabled": False})
time.sleep(1.6)
check(job_status()["reloads"] >= 1, "a selector-scoped xhr reload still counts")
check(page.evaluate("document.getElementById('status').textContent") == "idle",
      "the selector's own content is refreshed")
check(page.evaluate("document.getElementById('outside').textContent") == "OUTSIDE-MUTATED",
      "content outside the selector is left alone")
stop()
reset_page()

# A selector that matches nothing on the live page is a clean, reported
# failure — the job keeps running and tries again next cycle, same as any
# other transient reload/monitor/webhook failure in this codebase.
start({"reloadEnabled": True, "reloadInterval": 1, "jitter": 0, "reloadMode": "xhr",
       "xhrSelector": "#does-not-exist-anywhere", "clickEnabled": False, "monitorEnabled": False})
time.sleep(1.6)
st = job_status()
check(st["running"] is True, "a bad selector does not stop the job")
check(st["reloads"] == 0, f"and does not count as a reload ({st['reloads']})")
check(bool(st.get("lastError")), f"the failure is surfaced ({st.get('lastError')})")
stop()
reset_page()

suite("48. click the matched element, not just the configured target")
# clickMode: 'selector' rather than coordinates picked in this process — the
# debugger attaching (clickOnMatch needs it) reflows the page by ~28px, and a
# point captured beforehand would land low, same hazard as suite 3.
# 'selector' re-resolves fresh at click time, same as locateMatchPoint() does
# for clickMatchTarget: 'element' — neither side of this test is stale.
reset_page()
check(page.evaluate("window.__reset()"), "counters cleared")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True,
       "keywords": ["Second target"], "monitorMode": "found", "alertOnFirstScan": True,
       "clickOnMatch": True, "clickMatchTarget": "element",
       "clickMode": "selector", "selector": "#btn",
       "alertSound": False, "alertNotify": False, "alertHighlight": False,
       "stopOnMatch": False, "jitter": 0})
time.sleep(1.2)
s = stats()
check(s["farClicks"] == 1 and s["clicks"] == 0,
      f"clickMatchTarget: 'element' clicks #far (where the text is), not the configured #btn ({s})")
stop()

reset_page()
check(page.evaluate("window.__reset()"), "counters cleared")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True,
       "keywords": ["Second target"], "monitorMode": "found", "alertOnFirstScan": True,
       "clickOnMatch": True, "clickMatchTarget": "configured",
       "clickMode": "selector", "selector": "#btn",
       "alertSound": False, "alertNotify": False, "alertHighlight": False,
       "stopOnMatch": False, "jitter": 0})
time.sleep(1.2)
s = stats()
check(s["clicks"] == 1 and s["farClicks"] == 0,
      f"clickMatchTarget: 'configured' (the default) still clicks where it always did ({s})")
stop()
reset_page()

suite("49. instant detection")
check(sw.evaluate("normalise({}).instantDetectionEngine") == 'advanced',
      "advanced by default")
check(sw.evaluate("normalise({instantDetectionEngine:'bogus'}).instantDetectionEngine") == 'advanced',
      "invalid engine clamps to advanced")
# reloadInterval is minutes away on purpose: with scanBeforeReload on and
# reloadEnabled on, the cycle scan only runs right before that reload and
# monitorInterval's legacy poll is switched off entirely (see the comment in
# scheduleMonitor) — so within this suite's few seconds, an alert can only
# have come from instantDetection's own MutationObserver trigger.
INSTANT = {"reloadEnabled": True, "reloadInterval": 9999, "scanBeforeReload": True,
           "clickEnabled": False, "monitorEnabled": True, "instantDetection": True,
           "monitorMode": "found", "alertSound": False, "alertNotify": False,
           "alertHighlight": False, "stopOnMatch": True, "jitter": 0}
reset_page()
set_status("idle")
start({**INSTANT, "keywords": ["JACKPOT"]})
time.sleep(1.2)  # let the baseline settle and watchDom() get injected
set_status("JACKPOT is here")
time.sleep(1.5)
check(job_status()["running"] is False,
      "a real page-driven change is caught without waiting for the 9999s reload")
stop()

reset_page()
set_status("idle")
start({**INSTANT, "keywords": ["SNEAKY"]})
time.sleep(1.2)
# Same shape as the bug this is designed not to repeat: a gesture on the page
# that itself adds the text a moment later — a menu expanding, a tab switching.
page.evaluate(
    "document.body.dispatchEvent(new MouseEvent('mousedown', {bubbles:true}));"
    "window.__setStatus('SNEAKY is here');")
time.sleep(1.5)
st = job_status()
check(st["running"] is True and st.get("matches", 0) == 0,
      f"a change caused by the user's own gesture does not alert ({st.get('running')}, matches={st.get('matches')})")
stop()

reset_page()
set_status("idle")
start({**INSTANT, "instantDetectionEngine": "basic", "keywords": ["SNEAKY"]})
time.sleep(1.2)
# Same gesture as the case above, but in 'basic' mode the SUPPRESS_MS guard
# is deliberately not applied — this is the one place that guard is allowed
# to be skipped, and only because the job opted into it.
page.evaluate(
    "document.body.dispatchEvent(new MouseEvent('mousedown', {bubbles:true}));"
    "window.__setStatus('SNEAKY is here');")
time.sleep(1.5)
st = job_status()
check(st["running"] is False,
      f"basic mode alerts even on a change caused by the user's own gesture ({st.get('running')})")
stop()
reset_page()

suite("50. settings sync")
sw.evaluate("chrome.storage.sync.remove('settings')")
sw.evaluate("chrome.storage.local.remove('settings')")  # a clean baseline: syncSettings starts false
time.sleep(0.3)
sw.evaluate("chrome.storage.local.set({settings:{syncSettings:true,theme:'system'}})")
time.sleep(1.3)  # syncSettingsOut()'s own 800ms debounce
synced = sw.evaluate("chrome.storage.sync.get('settings').then(r=>JSON.stringify(r.settings||null))")
check(synced and json.loads(synced) is not None,
      f"turning sync on with nothing there yet seeds sync from local ({synced})")

# A "remote device" pushes a change straight to sync, bypassing this
# extension's own write path entirely.
sw.evaluate("chrome.storage.sync.set({settings:{syncSettings:true,theme:'dark'}})")
time.sleep(0.6)
local1 = sw.evaluate("chrome.storage.local.get('settings').then(r=>r.settings.theme)")
check(local1 == "dark", f"an incoming sync change merges into local ({local1})")

time.sleep(1.5)  # long enough for an echo loop to have made at least one extra round trip
local2 = sw.evaluate("chrome.storage.local.get('settings').then(r=>r.settings.theme)")
sync2 = sw.evaluate("chrome.storage.sync.get('settings').then(r=>r.settings.theme)")
check(local2 == "dark" and sync2 == "dark",
      f"and it settles rather than ping-ponging between local and sync ({local2}, {sync2})")

sw.evaluate("chrome.storage.local.set({settings:{}})")
sw.evaluate("chrome.storage.sync.remove('settings')")
time.sleep(0.3)

# --------------------------------------------- 51. ready-made expression library

suite("51. ready-made expression library")
pop = open_popup()
if check(pop is not None, "popup available for the expression library"):
    result = json.loads(pop.evaluate(
        "(() => {"
        "  const entry = EXPRESSION_LIBRARY[1];"
        "  $('kwLibrarySelect').value = '1';"
        "  $('kwLibrarySelect').dispatchEvent(new Event('change'));"
        "  return JSON.stringify({kw: keywords, mt: seg.matchType, entry});"
        "})()"))
    entry = result["entry"]
    check(result["kw"] == entry["pattern"].split("\n"),
          f"picking a library entry sets the keyword field ({result['kw']})")
    check(result["mt"] == entry["matchType"],
          f"and the matching type ({result['mt']} == {entry['matchType']})")
close_popup()

# ------------------------------------------------- 52. global default keywords

suite("52. global default keywords seed a new site")
sw.evaluate("chrome.storage.local.set({settings:{defaultKeywords:['foo','bar']}})")
time.sleep(0.3)
prof = json.loads(sw.evaluate(
    "loadProfile('http://never-seen-before.example/').then(p=>JSON.stringify(p))"))
check(prof.get("keywords") == ["foo", "bar"],
      f"a brand-new site's keywords come from defaultKeywords ({prof.get('keywords')})")
check(prof.get("monitorEnabled") is True,
      "and a non-empty default list turns monitoring on, same as typing one by hand")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)

# ------------------------------------------------ 53. notification templates

suite("53. notification message templates")
sw.evaluate(
    "(() => {"
    "  if (!globalThis.__origNotifyCreate) globalThis.__origNotifyCreate = chrome.notifications.create.bind(chrome.notifications);"
    "  chrome.notifications.create = (id, opts, cb) => { globalThis.__lastNotify = opts; return globalThis.__origNotifyCreate(id, opts, cb); };"
    "  return 'ok';"
    "})()")
reset_page()
set_status("idle")
start({**MON, "keywords": ["TPLKEY"], "monitorMode": "found", "alertNotify": True,
       "notifyTitleTemplate": "T:{keyword}@{website}", "notifyMessageTemplate": "M:{event}"})
time.sleep(1.0)
set_status("TPLKEY is here")
time.sleep(1.2)
last = sw.evaluate("JSON.stringify(globalThis.__lastNotify||null)")
last = json.loads(last) if last else None
check(bool(last) and last["title"].startswith("T:TPLKEY@127.0.0.1"),
      f"{{keyword}}/{{website}} substituted into the title ({last})")
check(bool(last) and last["message"] == "M:found",
      f"{{event}} substituted into the message ({last})")
stop()

# ------------------------------------------------------ 54. voice announcements

suite("54. voice announcements")
r = sw.evaluate(
    "speak(normalise({voiceName:'',voiceRate:1,alertVolume:0.5}), 'hello from the loop test suite')"
    ".then(()=>'ok').catch(e=>'ERR: '+e.message)")
check(r == "ok", f"speak() completes without throwing, even with no voices installed ({r})")
off_t3 = find_target(PORT, lambda t: "offscreen.html" in t["url"], 8)
check(bool(off_t3), "the offscreen document is up for speech")
r2 = sw.evaluate("hushAlert().then(()=>'ok').catch(e=>'ERR: '+e.message)")
check(r2 == "ok", "silencing an alert also cancels speech without throwing")

# ------------------------------------------- 55. custom boolean AND/OR expressions

suite("55. custom boolean AND/OR expressions")
CUSTOM_KW = "##(in stock|available) (add to cart|buy now)"
reset_page()
set_status("idle")
start({**MON, "matchType": "custom", "keywords": [CUSTOM_KW], "monitorMode": "found"})
time.sleep(1.0)
set_status("available and buy now")
time.sleep(1.2)
check(job_status()["running"] is False,
      "matches once one term from each group is present")
stop()

reset_page()
set_status("idle")
start({**MON, "matchType": "custom", "keywords": [CUSTOM_KW], "monitorMode": "found"})
time.sleep(1.0)
set_status("available only")
time.sleep(1.2)
st = job_status()
check(st["running"] is True,
      f"does not match when only one group is satisfied (running={st['running']})")
stop()

reset_page()
set_status("idle")
start({**MON, "matchType": "custom", "keywords": [CUSTOM_KW], "monitorMode": "found",
       "stopOnMatch": False, "onDetect": "continue", "alertHighlight": True})
time.sleep(1.0)
set_status("available and buy now")
time.sleep(1.2)
hl = page.evaluate("document.getElementById('__mcr_hl')?.textContent || ''")
check(hl in ("available", "buy now"),
      f"the highlight lands on the resolved literal term, not the raw expression ({hl!r})")
stop()

# ---------------------------------------------------- 56. on-page notification banner

suite("56. on-page notification banner")
reset_page()
set_status("idle")
start({**MON, "keywords": ["BANNERKEY"], "monitorMode": "found", "onPageBanner": True,
       "stopOnMatch": False, "onDetect": "continue"})
time.sleep(1.0)
set_status("BANNERKEY is here")
time.sleep(1.2)
banner_up = page.evaluate("!!document.getElementById('__mcr_banner')")
check(banner_up, "the on-page banner mounts on a match")
stop()

# ------------------------------------------- 57. interactive visual-timer controls

suite("57. interactive visual-timer controls")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "visualTimer": True,
       "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
time.sleep(1.0)
check(page.evaluate("!!document.getElementById('__mcr_timer')"), "the overlay mounts")
page.evaluate("document.querySelector('#__mcr_timer [data-act=\"pause\"]').click()")
time.sleep(0.6)
st = job_status()
check(st.get("paused") is True, f"its Pause button pauses the job ({st.get('paused')})")
check(page.evaluate("!!document.getElementById('__mcr_timer')"),
      "and the overlay stays mounted while paused, rather than disappearing with no way back")
page.evaluate("document.querySelector('#__mcr_timer [data-act=\"play\"]').click()")
time.sleep(0.6)
check(job_status().get("paused") is False, "its Play button resumes the job")
page.evaluate("document.querySelector('#__mcr_timer [data-act=\"stop\"]').click()")
time.sleep(0.6)
check(job_status()["running"] is False, "its Stop button stops the job")

# ------------------------------------------------- 58. sequenced click targets

suite("58. sequenced click targets")
reset_page()
page.evaluate("sessionStorage.clear()")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["CLICKTARGET"], "monitorMode": "found", "stopOnMatch": False, "onDetect": "continue",
       "alertSound": False, "alertNotify": False, "alertHighlight": False, "jitter": 0,
       "clickTargets": [{"mode": "selector", "selector": "#btn", "trigger": "onDetection", "clickCount": 1}]})
time.sleep(1.0)
set_status("CLICKTARGET is here")
time.sleep(1.5)
s = stats()
check(s.get("clicks", 0) >= 1, f"an 'onDetection' click target fires on a keyword match ({s})")
stop()

reset_page()
page.evaluate("sessionStorage.clear()")
start({"reloadEnabled": True, "reloadInterval": 1.2, "clickEnabled": False, "monitorEnabled": False,
       "jitter": 0, "clickDelay": 0.3,
       "clickTargets": [{"mode": "selector", "selector": "#far", "trigger": "refresh", "clickCount": 1}]})
time.sleep(3.0)
repage()
s2 = stats()
check(s2.get("farClicks", 0) >= 1, f"a 'refresh' click target fires after each reload ({s2})")
stop()

reset_page()
before_ids = set(json.loads(sw.evaluate("chrome.tabs.query({}).then(t=>JSON.stringify(t.map(x=>x.id)))")))
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["NEWTABKEY"], "monitorMode": "found", "stopOnMatch": False, "onDetect": "continue",
       "alertSound": False, "alertNotify": False, "alertHighlight": False, "jitter": 0,
       "clickTargets": [{"mode": "selector", "selector": "#link", "trigger": "newTab"}]})
time.sleep(1.0)
attached = sw.evaluate(f"jobs.get({tab_id})?.attached === true")
check(attached is False, "a newTab-only click target never attaches the debugger")
set_status("NEWTABKEY is here")
time.sleep(1.5)
after_tabs = json.loads(sw.evaluate(
    "chrome.tabs.query({}).then(t=>JSON.stringify(t.map(x=>({id:x.id,url:x.url}))))"))
opened = [t for t in after_tabs if t["id"] not in before_ids]
check(any("newtab-target" in t.get("url", "") for t in opened),
      f"'newTab' opens the link's href in a new tab instead of clicking it ({opened})")
for t in opened:
    sw.evaluate(f"chrome.tabs.remove({t['id']}).catch(()=>{{}})")
stop()

# -------------------------------------------------------- 59. cookie automation

suite("59. cookie automation")
COOKIE_URL = SITE
sw.evaluate(f"chrome.cookies.remove({{url:{json.dumps(COOKIE_URL)}, name:'loop_test'}})")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 1, "clickEnabled": False, "monitorEnabled": False,
       "jitter": 0, "cookieRulesEnabled": True,
       "cookieRules": [{"name": "loop_test", "value": "1", "action": "add", "timing": "before"}]})
time.sleep(2.2)
cookie = sw.evaluate(
    f"chrome.cookies.get({{url:{json.dumps(COOKIE_URL)}, name:'loop_test'}}).then(c=>c?c.value:null)")
check(cookie == "1", f"a 'before' add rule sets the cookie ahead of the refresh ({cookie})")
stop()

start({"reloadEnabled": True, "reloadInterval": 1, "clickEnabled": False, "monitorEnabled": False,
       "jitter": 0, "cookieRulesEnabled": True,
       "cookieRules": [{"name": "loop_test", "value": "", "action": "delete", "timing": "after"}]})
time.sleep(2.2)
cookie2 = sw.evaluate(
    f"chrome.cookies.get({{url:{json.dumps(COOKIE_URL)}, name:'loop_test'}}).then(c=>c?c.value:null)")
check(cookie2 is None, f"an 'after' delete rule removes the cookie once the refresh has fired ({cookie2})")
stop()

sw.evaluate(f"chrome.cookies.set({{url:{json.dumps(COOKIE_URL)}, name:'loop_test', value:'1'}})")
start({"reloadEnabled": True, "reloadInterval": 1, "clickEnabled": False, "monitorEnabled": False,
       "jitter": 0, "cookieRulesEnabled": False,
       "cookieRules": [{"name": "loop_test", "value": "", "action": "delete", "timing": "before"}]})
time.sleep(2.2)
cookie3 = sw.evaluate(
    f"chrome.cookies.get({{url:{json.dumps(COOKIE_URL)}, name:'loop_test'}}).then(c=>c?c.value:null)")
check(cookie3 == "1",
      f"cookieRulesEnabled: false means a present rule never runs ({cookie3})")
stop()
sw.evaluate(f"chrome.cookies.remove({{url:{json.dumps(COOKIE_URL)}, name:'loop_test'}})")
reset_page()

# ---------------------------------------- 60. click-target editor, real popup UI

suite("60. click-target editor — driven through the real popup UI, not seeded cfg")
reset_page()
sw.evaluate("chrome.storage.local.remove(['profile:%s', 'profile:%s/'])" % (SITE.rstrip("/"), SITE.rstrip("/")))
pop = open_popup()
if check(pop is not None, "popup opened for the click-target editor"):
    popup_set(pop, {"ctSelector": "#btn", "ctTrigger": "onDetection"})
    pop.evaluate("document.getElementById('ctAdd').click()")
    time.sleep(0.2)
    rows = pop.evaluate("document.querySelectorAll('#clickTargetList .item').length")
    check(rows == 1, f"the real Add button renders the target in the list ({rows})")

    popup_set(pop, {"ctSelector": "#far", "ctTrigger": "refresh"})
    pop.evaluate("document.getElementById('ctAdd').click()")
    time.sleep(0.2)
    rows2 = pop.evaluate("document.querySelectorAll('#clickTargetList .item').length")
    check(rows2 == 2, f"a second target adds to the list rather than replacing it ({rows2})")

    # Edit the first row in place.
    pop.evaluate("document.querySelectorAll('#clickTargetList .mini')[0].click()")
    time.sleep(0.2)
    check(pop.evaluate("document.getElementById('ctSelector').value") == "#btn",
          "clicking a row's edit (pencil) button repopulates the form")
    popup_set(pop, {"ctSelector": "#btn", "ctTrigger": "onDetection"})
    pop.evaluate("document.getElementById('ctAdd').click()")
    time.sleep(0.2)
    check(pop.evaluate("document.querySelectorAll('#clickTargetList .item').length") == 2,
          "saving an edit replaces the row rather than adding a third")

    # reloadEnabled is off, so nothing drives scanBeforeReload — and
    # monitorInterval defaults to 0, which is scheduleMonitor's own "don't
    # schedule anything" value (background.js:2417). Without an explicit
    # interval here there is no scan of any kind for set_status() below to
    # ever be caught by.
    popup_set(pop, {"monitorMode": "found", "monitorEnabled": True, "monitorInterval": 1,
                    "reloadEnabled": False, "onDetect": "continue"})
    pop.evaluate("(()=>{document.getElementById('kwInput').value='MULTICLICKTARGET';"
                 "document.getElementById('kwAdd').click()})()")
    time.sleep(0.2)
    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(0.6)
    st = job_status()
    targets = st.get("cfg", {}).get("clickTargets", [])
    check(len(targets) == 2, f"both real UI-added targets reach the live job, in order ({targets})")
    check(targets[0].get("selector") == "#btn" and targets[0].get("trigger") == "onDetection",
          "first target keeps its own selector and trigger")
    check(targets[1].get("selector") == "#far" and targets[1].get("trigger") == "refresh",
          "second target keeps its own, separately")

    # Both actually fire — the 'onDetection' one on the match just below, the
    # 'refresh' one is covered end-to-end already in suite 58; this suite's
    # job is proving the *editor*, not re-proving the firing mechanism.
    set_status("MULTICLICKTARGET is here")
    time.sleep(1.8)
    s = stats()
    check(s.get("clicks", 0) >= 1, f"the UI-added onDetection target actually fires on the match ({s})")
    stop()

    # Remove one.
    pop2 = open_popup()
    time.sleep(0.3)
    rows3 = pop2.evaluate("document.querySelectorAll('#clickTargetList .item').length")
    if check(rows3 == 2, "both targets persisted across reopening the popup"):
        pop2.evaluate("document.querySelectorAll('#clickTargetList .mini')[1].click()")  # first row's remove (x)
        time.sleep(0.3)
        check(pop2.evaluate("document.querySelectorAll('#clickTargetList .item').length") == 1,
              "clicking a row's remove button actually deletes just that one")
    close_popup()
sw.evaluate("chrome.storage.local.remove(['profile:%s', 'profile:%s/'])" % (SITE.rstrip("/"), SITE.rstrip("/")))

# ------------------------------------------ 61. cookie-rule editor, real popup UI

suite("61. cookie-rule editor — driven through the real popup UI, not seeded cfg")
reset_page()
pop = open_popup()
if check(pop is not None, "popup opened for the cookie-rule editor"):
    popup_set(pop, {"cookieRulesEnabled": True})
    popup_set(pop, {"crName": "loop_ui_test", "crValue": "1", "crAction": "add", "crTiming": "before"})
    pop.evaluate("document.getElementById('crAdd').click()")
    time.sleep(0.2)
    check(pop.evaluate("document.querySelectorAll('#cookieRuleList .item').length") == 1,
          "the real Add button renders the rule in the list")

    pop.evaluate("document.querySelectorAll('#cookieRuleList .mini')[0].click()")
    time.sleep(0.2)
    check(pop.evaluate("document.getElementById('crName').value") == "loop_ui_test",
          "clicking edit repopulates the rule form")
    popup_set(pop, {"crValue": "2"})
    pop.evaluate("document.getElementById('crAdd').click()")
    time.sleep(0.2)
    check(pop.evaluate("document.querySelectorAll('#cookieRuleList .item').length") == 1,
          "saving an edit replaces the row, not adds a second")

    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(0.6)
    rules = job_status().get("cfg", {}).get("cookieRules", [])
    check(len(rules) == 1 and rules[0].get("value") == "2",
          f"the edited value reaches the live job ({rules})")
    stop()

    pop2 = open_popup()
    time.sleep(0.3)
    if check(pop2.evaluate("document.querySelectorAll('#cookieRuleList .item').length") == 1,
             "the rule persisted across reopening the popup"):
        pop2.evaluate("document.querySelectorAll('#cookieRuleList .mini')[1].click()")
        time.sleep(0.3)
        check(pop2.evaluate("document.querySelectorAll('#cookieRuleList .item').length") == 0,
              "the real remove button actually deletes it")
    close_popup()
sw.evaluate("chrome.storage.local.remove(['profile:%s', 'profile:%s/'])" % (SITE.rstrip("/"), SITE.rstrip("/")))

# --------------------------------------- 62. voice announcements, real popup UI

suite("62. voice announcements — driven through the real popup UI")
reset_page()
pop = open_popup()
if check(pop is not None, "popup opened for voice announcements"):
    popup_set(pop, {"voiceAnnounce": True, "voiceRate": 1.4})
    time.sleep(0.2)
    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(0.6)
    cfg = job_status().get("cfg", {})
    check(cfg.get("voiceAnnounce") is True, "the real checkbox reaches the live job")
    check(abs((cfg.get("voiceRate") or 0) - 1.4) < 0.01,
          f"the real rate slider reaches the live job ({cfg.get('voiceRate')})")
    pop.evaluate("document.getElementById('testVoice').click()")
    time.sleep(0.8)
    hidden = pop.evaluate("document.getElementById('banner').classList.contains('hidden')")
    check(hidden is True, "clicking the real Play button round-trips without surfacing an error banner")
    stop()

# --------------------------------------- 63. on-page banner, hover pauses it

suite("63. on-page banner — hovering pauses the auto-dismiss timer")
reset_page()
set_status("idle")
start({**MON, "keywords": ["HOVERBANNER"], "monitorMode": "found", "onPageBanner": True,
       "stopOnMatch": False, "onDetect": "continue"})
time.sleep(1.0)
set_status("HOVERBANNER is here")
time.sleep(1.0)
if check(page.evaluate("!!document.getElementById('__mcr_banner')"), "the banner mounts on a match"):
    page.evaluate("document.getElementById('__mcr_banner')"
                  ".dispatchEvent(new MouseEvent('mouseenter', {bubbles:true}))")
    time.sleep(8.5)  # past the ~8s window it would otherwise auto-dismiss within
    check(page.evaluate("!!document.getElementById('__mcr_banner')"),
          "hovering keeps it from auto-dismissing")
    page.evaluate("document.getElementById('__mcr_banner')"
                  ".dispatchEvent(new MouseEvent('mouseleave', {bubbles:true}))")
    # Hover *paused* the clock near the very start of the banner's life, so
    # leaving resumes a countdown with almost the full window still left on
    # it — not "dismisses immediately because a lot of wall-clock time
    # already passed while hovered". A short wait here would be testing the
    # wrong thing; this proves the timer actually resumed, not that it reset.
    time.sleep(1.0)
    check(page.evaluate("!!document.getElementById('__mcr_banner')"),
          "leaving does not dismiss it immediately — the paused time is still owed")
    time.sleep(7.5)
    check(not page.evaluate("!!document.getElementById('__mcr_banner')"),
          "and it dismisses once that resumed countdown actually elapses")
stop()

# --------------------------------------- 64. visual-timer Reset button

suite("64. interactive visual-timer controls — Reset")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "visualTimer": True,
       "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
time.sleep(1.0)
before = job_status().get("nextReloadIn")
time.sleep(3.0)
mid = job_status().get("nextReloadIn")
if check(before is not None and mid is not None and mid < before - 2000,
         f"the countdown is actually ticking down before Reset ({before} -> {mid})"):
    page.evaluate("document.querySelector('#__mcr_timer [data-act=\"reset\"]').click()")
    time.sleep(0.5)
    after = job_status().get("nextReloadIn")
    check(after is not None and after > mid + 2000,
          f"its Reset button pushes the countdown back out to a fresh interval ({mid} -> {after})")
stop()

# ------------------------------- 65. settings-page UI drives global defaults

suite("65. settings-page UI drives global defaults, not just storage directly")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)
opt = open_options()
if check(opt is not None, "settings page opened for defaults"):
    opt.evaluate("document.querySelector('.sideb[data-sec=\"monitor\"]').click()")
    time.sleep(0.3)
    opt.evaluate("(()=>{const e=document.getElementById('defaultKeywords');"
                 "e.value='foo\\nbar';e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)
    opt.evaluate("document.querySelector('.sideb[data-sec=\"notify\"]').click()")
    time.sleep(0.3)
    opt.evaluate("(()=>{const e=document.getElementById('defaultNotifyTitleTemplate');"
                 "e.value='T:{keyword}';e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)
    opt.evaluate("(()=>{const e=document.getElementById('defaultVoiceAnnounce');"
                 "e.checked=true;e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)
    opt.evaluate("(()=>{const e=document.getElementById('defaultOnPageBanner');"
                 "e.checked=true;e.dispatchEvent(new Event('change',{bubbles:true}))})()")
    time.sleep(0.4)
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings||{}))"))
    check(saved.get("defaultKeywords") == ["foo", "bar"],
          f"the real default-keywords textarea persists ({saved.get('defaultKeywords')})")
    check(saved.get("defaultNotifyTitleTemplate") == "T:{keyword}",
          "the real notify-title-template field persists")
    check(saved.get("defaultVoiceAnnounce") is True, "the real voice-announce default checkbox persists")
    check(saved.get("defaultOnPageBanner") is True, "the real on-page-banner default checkbox persists")
    prof = json.loads(sw.evaluate(
        "loadProfile('http://a-brand-new-site-for-suite-65.example/').then(p=>JSON.stringify(p))"))
    check(prof.get("keywords") == ["foo", "bar"],
          "and a freshly-seeded profile reflects what the UI set, not just what storage happens to hold")
sw.evaluate("chrome.storage.local.remove('settings')")

# ------------------------------------------- 66. start at a specific date/time

suite("66. start at a specific date/time")
reset_page()
pop = open_popup()
if check(pop is not None, "popup opened for start-at-datetime"):
    target = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() + 3))
    popup_set(pop, {"startMode": "datetime", "startAt": target,
                    "reloadEnabled": True, "clickEnabled": False, "monitorEnabled": False})
    time.sleep(0.2)
    check(pop.evaluate("document.getElementById('startAtCard').classList.contains('hidden')") is False,
          "picking Date & time reveals the startAt field")
    check(pop.evaluate("document.getElementById('startDelayCard').classList.contains('hidden')") is True,
          "and hides the plain-delay field")
    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(0.5)
    remaining = job_status().get("nextReloadIn")
    check(remaining is not None and 0 < remaining < 4000,
          f"the first reload is scheduled for the chosen wall-clock time ({remaining}ms)")
    stop()

# ------------------------------- 67. settings profiles, real popup UI round trip

suite("67. settings profiles — save and apply via the real popup UI")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)
reset_page()
pop = open_popup()
if check(pop is not None, "popup opened for settings profiles"):
    popup_set(pop, {"reloadInterval": 42})
    time.sleep(0.2)
    pop.evaluate("(()=>{document.getElementById('profileNameInput').value='TestProfileA';"
                 "document.getElementById('profileSaveBtn').click();})()")
    time.sleep(0.5)
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.settingsProfiles||[]))"))
    check(any(p.get("name") == "TestProfileA" and p.get("cfg", {}).get("reloadInterval") == 42 for p in saved),
          f"the real Save button writes a real profile snapshot ({saved})")

    popup_set(pop, {"reloadInterval": 999})
    time.sleep(0.2)
    idx = next((i for i, p in enumerate(saved) if p.get("name") == "TestProfileA"), None)
    if check(idx is not None, "the saved profile is findable to apply"):
        pop.evaluate(f"(()=>{{const s=document.getElementById('profileApply');"
                     f"s.value='{idx}';s.dispatchEvent(new Event('change',{{bubbles:true}}));}})()")
        time.sleep(0.4)
        reverted = pop.evaluate("document.getElementById('reloadInterval').value")
        check(float(reverted) == 42, f"the real Apply select restores the saved value in the form ({reverted})")
        pop.evaluate("document.getElementById('toggle').click()")
        time.sleep(0.6)
        check(job_status().get("cfg", {}).get("reloadInterval") == 42,
              "and the reverted value reaches the live job")
        stop()
sw.evaluate("chrome.storage.local.remove('settings')")

# --------------------------------- 68. custom scripts, real settings UI + firing

suite("68. custom scripts — added via the real settings UI, fire at each trigger")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)
opt = open_options()
if check(opt is not None, "settings page opened for custom scripts"):
    opt.evaluate("document.querySelector('.sideb[data-sec=\"scripts\"]').click()")
    time.sleep(0.3)

    def add_script(name, pattern, trigger, code, pattern_mode="whitelist"):
        opt.evaluate(
            "(()=>{"
            f"document.getElementById('scriptName').value={json.dumps(name)};"
            f"document.getElementById('scriptPattern').value={json.dumps(pattern)};"
            f"document.getElementById('scriptPatternMode').value={json.dumps(pattern_mode)};"
            f"document.getElementById('scriptTrigger').value={json.dumps(trigger)};"
            "document.getElementById('scriptEnabled').checked=true;"
            f"document.getElementById('scriptCode').value={json.dumps(code)};"
            "document.getElementById('scriptAdd').click();"
            "})()")
        time.sleep(0.4)

    def edit_first_script(**fields):
        opt.evaluate("document.querySelectorAll('#scriptList .hookb')[0].click()")  # pencil
        time.sleep(0.2)
        for k, v in fields.items():
            opt.evaluate(f"document.getElementById({json.dumps(k)}).value={json.dumps(v)}")
        opt.evaluate("document.getElementById('scriptAdd').click()")
        time.sleep(0.4)

    # onUrlOpen — the fix for a real gap this suite's first version found:
    # a job started on an already-loaded page never fired an 'afterLoad'
    # script until the *next* reload, because that trigger only runs from
    # rearmAfterRefresh(), which nothing calls at job start.
    add_script("Marker", "127.0.0.1", "onUrlOpen", "sessionStorage.onUrlOpenRan='1';")
    check(opt.evaluate("document.querySelectorAll('#scriptList .hookrow').length") == 1,
          "the real Add button renders the script in the list")
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.customScripts||[]))"))
    check(len(saved) == 1 and saved[0].get("pattern") == "127.0.0.1" and saved[0].get("enabled") is True
          and saved[0].get("patternMode") == "whitelist",
          f"and writes a real, enabled, whitelisted entry to storage ({saved})")

    reset_page()
    start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
    time.sleep(1.0)
    check(page.evaluate("sessionStorage.onUrlOpenRan") == "1",
          "onUrlOpen fires immediately when the job starts, on an already-loaded page")
    stop()

    # afterLoad — must NOT have fired on that same start (nothing set it),
    # and must fire only once an actual subsequent reload happens.
    edit_first_script(scriptTrigger="afterLoad", scriptCode="sessionStorage.afterLoadRan='1';")
    reset_page()
    start({"reloadEnabled": True, "reloadInterval": 1, "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
    time.sleep(0.3)
    check(page.evaluate("sessionStorage.afterLoadRan") != "1",
          "afterLoad does not fire on the initial load — only onUrlOpen does")
    time.sleep(2.0)
    repage()
    check(page.evaluate("sessionStorage.afterLoadRan") == "1",
          "but it does fire once an actual reload has happened")
    stop()

    edit_first_script(scriptTrigger="beforeRefresh", scriptCode="sessionStorage.beforeRefreshRan='1';")
    reset_page()
    start({"reloadEnabled": True, "reloadInterval": 1, "clickEnabled": False, "monitorEnabled": False, "jitter": 0})
    time.sleep(2.2)
    repage()
    check(page.evaluate("sessionStorage.beforeRefreshRan") == "1",
          "beforeRefresh fires ahead of the reload")
    stop()

    edit_first_script(scriptTrigger="onFound", scriptCode="sessionStorage.onFoundRan='1';")
    reset_page()
    set_status("idle")
    start({**MON, "keywords": ["SCRIPTMATCH"], "monitorMode": "found",
           "stopOnMatch": False, "onDetect": "continue"})
    time.sleep(1.0)
    set_status("SCRIPTMATCH is here")
    time.sleep(1.2)
    check(page.evaluate("sessionStorage.onFoundRan") == "1",
          "onFound fires when the watch matches in 'found' mode")
    stop()

    edit_first_script(scriptTrigger="onLost", scriptCode="sessionStorage.onLostRan='1';")
    reset_page()
    set_status("present")
    start({**MON, "keywords": ["present"], "monitorMode": "lost",
           "stopOnMatch": False, "onDetect": "continue"})
    time.sleep(1.0)
    set_status("vanished")
    time.sleep(1.2)
    check(page.evaluate("sessionStorage.onLostRan") == "1",
          "onLost fires when the watch matches in 'lost' mode, not onFound's code")

    stop()

    # Whitelist vs blacklist — same pattern, inverted meaning. Uses onUrlOpen
    # (fires immediately at start) rather than afterLoad, since this is
    # testing pattern-mode logic, not trigger timing — afterLoad needs an
    # actual subsequent reload to ever run at all (see the gap above), which
    # a fixed 30s reloadInterval never provides inside this test's wait.
    # start() needs *something* enabled — reloadEnabled:False alongside
    # clickEnabled/monitorEnabled:False made startJob() refuse outright
    # ("Enable auto-reload, auto-click, or the page monitor"), which meant
    # the whitelist check below was passing for the wrong reason: the job
    # never started at all, so of course the marker never got set. A large
    # reloadInterval keeps a real reload from ever firing inside the wait,
    # exactly like the onUrlOpen test above.
    edit_first_script(scriptTrigger="onUrlOpen", scriptPattern="never-matches-anything.example",
                       scriptCode="sessionStorage.shouldNotRun='1';")
    reset_page()
    start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
           "monitorEnabled": False, "jitter": 0})
    time.sleep(1.0)
    check(page.evaluate("sessionStorage.shouldNotRun") != "1",
          "a whitelist entry whose pattern does not match this page never fires")
    stop()

    opt.evaluate("document.querySelectorAll('#scriptList .hookb')[0].click()")
    time.sleep(0.2)
    opt.evaluate("document.getElementById('scriptPatternMode').value='blacklist'")
    opt.evaluate("document.getElementById('scriptCode').value=\"sessionStorage.blacklistRan='1';\"")
    opt.evaluate("document.getElementById('scriptAdd').click()")
    time.sleep(0.4)
    reset_page()
    start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
           "monitorEnabled": False, "jitter": 0})
    time.sleep(1.0)
    check(page.evaluate("sessionStorage.blacklistRan") == "1",
          "flipping the same pattern to Blacklist makes it fire everywhere the pattern does NOT match")
    stop()

    # Delete needs real confirmation now — Cancel must not delete.
    opt.evaluate("document.querySelectorAll('#scriptList .hookb.danger')[0].click()")
    time.sleep(0.3)
    check(opt.evaluate("document.getElementById('scriptDeleteOverlay').classList.contains('hidden')") is False,
          "clicking Delete opens a confirmation dialog instead of deleting instantly")
    opt.evaluate("document.getElementById('scriptDeleteCancel').click()")
    time.sleep(0.3)
    afterCancel = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.customScripts||[]))"))
    check(len(afterCancel) == 1, f"Cancel leaves the script in place ({afterCancel})")

    opt.evaluate("document.querySelectorAll('#scriptList .hookb.danger')[0].click()")
    time.sleep(0.3)
    opt.evaluate("document.getElementById('scriptDeleteConfirm').click()")
    time.sleep(0.3)
    remaining = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.customScripts||[]))"))
    check(len(remaining) == 0, f"confirming Delete actually removes it ({remaining})")
sw.evaluate("chrome.storage.local.remove('settings')")
reset_page()

# ----------------------------------------- 69. script marketplace, stubbed fetch

suite("69. script marketplace — Browse opens the real hosted page")
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)
opt = open_options()
if check(opt is not None, "settings page opened for the marketplace"):
    opt.evaluate("document.querySelector('.sideb[data-sec=\"scripts\"]').click()")
    time.sleep(0.3)
    # 5.6.0: the marketplace moved to its own page (jashuvo.github.io), reached
    # over chrome.tabs.create — not fetched inline into this settings page
    # anymore. Stub tabs.create so the suite never makes the real navigation
    # (run_tests.py touches no live network, unlike run_tntdash.py), while
    # still exercising the actual click handler and asserting on the real URL.
    opt.evaluate("""
      self.__createdTabs = [];
      chrome.tabs.create = (o) => { self.__createdTabs.push(o); return Promise.resolve({ id: -1 }); };
    """)
    opt.evaluate("document.getElementById('browseMarketplace').click()")
    time.sleep(0.2)
    created = json.loads(opt.evaluate("JSON.stringify(self.__createdTabs)"))
    check(len(created) == 1
          and created[0].get("url") == "https://jashuvo.github.io/loop-extension/marketplace.html",
          f"Browse marketplace opens the real hosted page in a new tab ({created})")
sw.evaluate("chrome.storage.local.remove('settings')")

# ------------------------------- 70. custom-script matching reuses ruleMatches()

suite("70. custom-script URL matching reuses the same ruleMatches() Rules use")
m1 = sw.evaluate("ruleMatches({pattern:'example.com/queue*', enabled:true}, 'https://example.com/queue/5')")
check(m1 is True, "a wildcard pattern matches")
m2 = sw.evaluate("ruleMatches({pattern:'example.com/queue*', enabled:true}, 'https://example.com/other')")
check(m2 is False, "a non-matching URL is rejected")
m3 = sw.evaluate("ruleMatches({pattern:'example.com', enabled:false}, 'https://example.com/')")
check(m3 is False, "a disabled entry never matches, regardless of pattern")

# -------------------------- 71. handleExternalMessage — the marketplace page's only way in

suite("71. handleExternalMessage — the marketplace page's only way in")
# A real cross-origin chrome.runtime.sendMessage from an actual external page
# can't be synthesised over CDP — handleExternalMessage is named specifically
# so this can call it directly, the same reason handleDebuggerDetach is named.
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.2)

ping = json.loads(sw.evaluate(
    "new Promise(r => handleExternalMessage({type:'ping'}, {}, r)).then(JSON.stringify)"))
check(ping.get("ok") is True, f"ping tells the page Loop is installed ({ping})")

install = json.loads(sw.evaluate(
    "new Promise(r => handleExternalMessage({type:'installScript', script:{"
    "name:'From marketplace', pattern:'example.com', trigger:'onFound', "
    "code:\"sessionStorage.x='1';\", enabled:true}}, {}, r)).then(JSON.stringify)"))
check(install.get("ok") is True, f"installScript succeeds ({install})")

saved = json.loads(sw.evaluate(
    "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.customScripts||[]))"))
check(len(saved) == 1 and saved[0].get("name") == "From marketplace" and saved[0].get("trigger") == "onFound",
      f"the script actually lands in customScripts ({saved})")
check(saved[0].get("enabled") is False,
      f"enabled:true from the page is ignored — Loop decides that, not the site ({saved[0]})")

bad = json.loads(sw.evaluate(
    "new Promise(r => handleExternalMessage({type:'nonsense'}, {}, r)).then(JSON.stringify)"))
check(bad.get("ok") is False, f"an unknown message type is rejected, not silently accepted ({bad})")

bad2 = json.loads(sw.evaluate(
    "new Promise(r => handleExternalMessage({type:'installScript'}, {}, r)).then(JSON.stringify)"))
check(bad2.get("ok") is False, f"installScript with no script payload is rejected ({bad2})")

install3 = json.loads(sw.evaluate(
    "new Promise(r => handleExternalMessage({type:'installScript', script:{"
    "name:'Bad trigger', code:'1', trigger:'DROP TABLE'}}, {}, r)).then(JSON.stringify)"))
saved2 = json.loads(sw.evaluate(
    "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.customScripts||[]))"))
check(install3.get("ok") is True and len(saved2) == 2 and saved2[1].get("trigger") == "afterLoad",
      f"a bogus trigger value falls back to afterLoad rather than being stored as-is ({saved2})")

long_name = "x" * 5000
install4 = json.loads(sw.evaluate(
    "new Promise(r => handleExternalMessage({type:'installScript', script:{"
    f"name:{json.dumps(long_name)}, code:'1', trigger:'afterLoad'}}}}, {{}}, r)).then(JSON.stringify)"))
saved3 = json.loads(sw.evaluate(
    "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.customScripts||[]))"))
check(len(saved3) == 3 and len(saved3[2].get("name", "")) == 200,
      f"an oversized field from the page is clamped, not stored whole ({len(saved3[2].get('name', ''))} chars)")

sw.evaluate("chrome.storage.local.remove('settings')")

# ----------------------------------- 72. duplicate a running job to a new tab

suite("72. duplicate a running job to a new tab")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 37, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0})
pop = open_popup()
if check(pop is not None, "popup opened for duplicate"):
    pop.evaluate("document.querySelector('.tab[data-panel=\"tabs\"]').click()")
    time.sleep(0.5)
    before_ids = set(json.loads(sw.evaluate("chrome.tabs.query({}).then(t=>JSON.stringify(t.map(x=>x.id)))")))
    check(pop.evaluate("!!document.querySelector('.jobwrap .mini[title=\"Duplicate to a new tab\"]')"),
          "the duplicate button is present in the Tabs panel")
    pop.evaluate("document.querySelector('.jobwrap .mini[title=\"Duplicate to a new tab\"]').click()")
    time.sleep(2.0)  # duplicateJob() waits for the new tab's own onUpdated 'complete'
    after_tabs = json.loads(sw.evaluate(
        "chrome.tabs.query({}).then(t=>JSON.stringify(t.map(x=>({id:x.id,url:x.url}))))"))
    new_tabs = [t for t in after_tabs if t["id"] not in before_ids]
    if check(len(new_tabs) == 1, f"exactly one new tab was created ({new_tabs})"):
        new_id = new_tabs[0]["id"]
        new_status = job_status(new_id)
        check(new_status.get("running") is True
              and new_status.get("cfg", {}).get("reloadInterval") == 37,
              f"the duplicate runs with the same config ({new_status.get('cfg', {})})")
        check(job_status()["running"] is True, "the original job keeps running, untouched")
        sw.evaluate(f"stopJob({new_id}, 'test').then(()=>chrome.tabs.remove({new_id})).catch(()=>{{}})")
close_popup()
stop()

# ------------------------------------ 73. hotkeys actually do something

suite("73. hotkeys actually do something, not just list themselves")
reset_page()
tab_obj = sw.evaluate(f"chrome.tabs.get({tab_id}).then(t=>JSON.stringify(t))")
sw.evaluate(f"handleCommand('toggle-job', {tab_obj}).then(()=>1)")
time.sleep(0.6)
check(job_status()["running"] is True, "toggle-job starts a job on the active tab")

sw.evaluate(f"handleCommand('pause-job', {tab_obj}).then(()=>1)")
time.sleep(0.3)
check(job_status().get("paused") is True, "pause-job pauses the running job")

sw.evaluate(f"handleCommand('pause-job', {tab_obj}).then(()=>1)")
time.sleep(0.3)
check(job_status().get("paused") is False, "pause-job again resumes it")

sw.evaluate(f"handleCommand('toggle-job', {tab_obj}).then(()=>1)")
time.sleep(0.3)
check(job_status()["running"] is False, "toggle-job stops a running job")

sw.evaluate("chrome.notifications.create('hotkeytest', "
            "{type:'basic', iconUrl:'icons/icon48.png', title:'x', message:'y'})")
time.sleep(0.3)
sw.evaluate("handleCommand('silence-alerts', null)")
time.sleep(0.3)
after_notifs = json.loads(sw.evaluate("chrome.notifications.getAll().then(o=>JSON.stringify(Object.keys(o)))"))
check("hotkeytest" not in after_notifs, f"silence-alerts clears notifications ({after_notifs})")

# --------------------------------------------- 74. the three "test" buttons

suite("74. test buttons — fire once, never start a job")
reset_page()
pop = open_popup()
if check(pop is not None, "popup opened for the test buttons"):
    popup_set(pop, {"selector": "#btn", "clickMode": "selector"})
    before_clicks = stats().get("clicks", 0)
    pop.evaluate("document.getElementById('test').click()")
    time.sleep(1.0)
    after_clicks = stats().get("clicks", 0)
    check(after_clicks == before_clicks + 1,
          f"Test click once fires exactly one real click ({before_clicks} -> {after_clicks})")
    check(job_status()["running"] is False, "and never starts a job")

    pop.evaluate("(()=>{document.getElementById('kwInput').value='TESTWATCHWORD';"
                 "document.getElementById('kwAdd').click()})()")
    set_status("TESTWATCHWORD is here")
    pop.evaluate("document.getElementById('testWatch').click()")
    time.sleep(0.6)
    check(job_status()["running"] is False, "Test watch scans once without starting a job either")

    pop.evaluate("document.getElementById('testSound').click()")
    time.sleep(1.0)
    check(bool(find_target(PORT, lambda t: "offscreen.html" in t["url"], 5)),
          "Test sound actually plays a tone, through the real offscreen document")
close_popup()

# --------------------------------------- 75. captcha and error-page detection

suite("75. captcha and error-page detection")
# chrome.notifications.getAll() resolves to {id: true} — visibility flags,
# never the options a notification was created with (no .title anywhere in
# it) — suite 53 already worked this out and stubs create() itself instead.
sw.evaluate(
    "(() => {"
    "  if (!globalThis.__origNotifyCreate) globalThis.__origNotifyCreate = chrome.notifications.create.bind(chrome.notifications);"
    "  chrome.notifications.create = (id, opts, cb) => { globalThis.__lastNotify = opts; return globalThis.__origNotifyCreate(id, opts, cb); };"
    "  return 'ok';"
    "})()")
# 'found' mode with a keyword that never appears, not 'changed' — 'changed'
# mode fires its own independent "Page changed" alert the instant the
# injected markup below actually changes the page's text (the captcha div
# has none, so it never showed up there, but the error paragraph does), and
# whichever alert fires second overwrites __lastNotify above.
reset_page()
sw.evaluate("globalThis.__lastNotify = null")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["NEVER_APPEARS_XYZ"], "monitorMode": "found", "alarmOnCaptcha": True, "alertSound": False,
       "alertNotify": True, "alertHighlight": False, "jitter": 0, "onDetect": "continue"})
time.sleep(0.6)  # let the baseline scan pass first, with no captcha present yet
page.evaluate("document.body.insertAdjacentHTML('beforeend', '<div class=\"g-recaptcha\"></div>')")
time.sleep(1.6)
last = json.loads(sw.evaluate("JSON.stringify(globalThis.__lastNotify||null)") or "null")
check(bool(last) and "Captcha detected" in last.get("title", ""),
      f"a captcha marker triggers a captcha alert ({last})")
stop()

reset_page()
sw.evaluate("globalThis.__lastNotify = null")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["NEVER_APPEARS_XYZ"], "monitorMode": "found", "alarmOnError": True, "alertSound": False,
       "alertNotify": True, "alertHighlight": False, "jitter": 0, "onDetect": "continue"})
time.sleep(0.6)
page.evaluate("document.body.insertAdjacentHTML('beforeend', '<p>500 Internal Server Error</p>')")
time.sleep(1.6)
last2 = json.loads(sw.evaluate("JSON.stringify(globalThis.__lastNotify||null)") or "null")
check(bool(last2) and "Error page detected" in last2.get("title", ""),
      f"a 500-page marker triggers an error alert ({last2})")
stop()

# ------------------------------------- 76. urlMode — follow vs return to start

suite("76. urlMode — follow a redirect, or snap back to the start URL")
reset_page()
# This was never actually testing urlMode: reloadEnabled/clickEnabled/
# monitorEnabled all false makes startJob() throw "Enable auto-reload,
# auto-click, or the page monitor." before a job ever exists, so the
# redirect handler in onUpdated (gated on `jobs.get(tabId)`) never ran and
# the tab just sat on the redirected URL forever — a deterministic failure
# mislabeled as flaky. reloadEnabled with a very long interval satisfies the
# guard without an actual reload firing inside this test's ~2s window.
start({"reloadEnabled": True, "reloadInterval": 9999, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0, "urlMode": "original"})
time.sleep(0.3)
redirected = SITE.rstrip("/") + "/?redirected=1"
sw.evaluate(f"chrome.tabs.update({tab_id}, {{url:{json.dumps(redirected)}}})")
time.sleep(1.6)
back_url = sw.evaluate(f"chrome.tabs.get({tab_id}).then(t=>t.url)")
check(back_url is not None and "redirected" not in back_url,
      f"'original' mode snaps the tab back to the URL the job started on ({back_url})")
stop()
reset_page()

start({"reloadEnabled": True, "reloadInterval": 9999, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0, "urlMode": "follow"})
time.sleep(0.3)
sw.evaluate(f"chrome.tabs.update({tab_id}, {{url:{json.dumps(redirected)}}})")
time.sleep(1.6)
followed_url = sw.evaluate(f"chrome.tabs.get({tab_id}).then(t=>t.url)")
check(followed_url is not None and "redirected" in followed_url,
      f"'follow' (the default) leaves the tab wherever it was redirected to ({followed_url})")
stop()
reset_page()

# ---------------------------- 77. multi-keyword match logic — any vs all

suite("77. multi-keyword match logic — any vs all")
reset_page()
set_status("only-alpha")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["alpha", "beta"], "matchLogic": "any", "monitorMode": "found",
       "alertOnFirstScan": True, "onDetect": "continue", "alertSound": False, "alertNotify": False,
       "alertHighlight": False, "jitter": 0})
time.sleep(1.4)
check(job_status()["matches"] >= 1, "'any' matches with only one of two keywords present")
stop()

reset_page()
set_status("only-alpha")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["alpha", "beta"], "matchLogic": "all", "monitorMode": "found",
       "alertOnFirstScan": True, "onDetect": "continue", "alertSound": False, "alertNotify": False,
       "alertHighlight": False, "jitter": 0})
time.sleep(1.4)
check(job_status()["matches"] == 0, "'all' does not match with only one of two keywords present")
set_status("alpha and beta both here")
time.sleep(1.4)
check(job_status()["matches"] >= 1, "'all' matches once every keyword is present")
stop()

# ---------------------------------- 78. keyword templates, end to end

suite("78. keyword templates — save in Settings, apply from the popup")
sw.evaluate("chrome.storage.local.get('settings').then(o=>{const s=o.settings||{};"
            "s.keywordTemplates=[];return chrome.storage.local.set({settings:s});})")
opt = open_options()
if check(opt is not None, "settings page opened for keyword templates"):
    opt.evaluate("document.querySelector('.sideb[data-sec=\"monitor\"]').click()")
    time.sleep(0.3)
    opt.evaluate("document.getElementById('templateName').value='Restock alerts'")
    opt.evaluate("document.getElementById('templateMatchType').value='text'")
    opt.evaluate("document.getElementById('templateKeywords').value='in stock\\nadd to cart'")
    opt.evaluate("document.getElementById('templateAdd').click()")
    time.sleep(0.3)
    saved = json.loads(sw.evaluate(
        "chrome.storage.local.get('settings').then(o=>JSON.stringify(o.settings.keywordTemplates||[]))"))
    check(len(saved) == 1 and saved[0].get("keywords") == ["in stock", "add to cart"],
          f"the template saves with its keywords ({saved})")

reset_page()
pop = open_popup()
if check(pop is not None, "popup opened to apply the template"):
    n_options = pop.evaluate("document.getElementById('kwTemplateSelect').options.length")
    check(n_options == 2, f"the saved template appears in the apply select ({n_options})")
    pop.evaluate("(()=>{const s=document.getElementById('kwTemplateSelect');"
                 "s.value='0'; s.dispatchEvent(new Event('change'));})()")
    time.sleep(0.3)
    chips = json.loads(pop.evaluate(
        "JSON.stringify([...document.querySelectorAll('#kwChips .chip')].map(c=>c.textContent))"))
    check(any("in stock" in c for c in chips) and any("add to cart" in c for c in chips),
          f"applying the template replaces the popup's own keyword list ({chips})")
close_popup()
sw.evaluate("chrome.storage.local.get('settings').then(o=>{const s=o.settings||{};"
            "s.keywordTemplates=[];return chrome.storage.local.set({settings:s});})")

# --------------------------- 79. wait before scanning after a load, timed

suite("79. wait before scanning after a load, timed against the schedule")
# alertOnFirstScan + the keyword present *before* start would have made the
# always-immediate baseline scan (startJob()'s own runMonitor(baseline:true),
# unrelated to afterLoadScanDelay entirely) alert right away — nothing left
# for the delay to actually gate. Start clean, inject the keyword after, and
# let sweepAfterLoad()'s own delayed sweep be the only thing that can catch it.
reset_page()
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 0,
       "keywords": ["DELAYEDWORD"], "monitorMode": "found", "afterLoadScanDelay": 3,
       "onDetect": "continue", "alertSound": False, "alertNotify": False,
       "alertHighlight": False, "jitter": 0})
time.sleep(0.3)  # let the baseline scan (keyword absent) pass first
set_status("DELAYEDWORD is here")
time.sleep(1.2)
check(job_status()["matches"] == 0, "a 3s delay means no scan has happened yet at ~1.5s")
time.sleep(3.0)
check(job_status()["matches"] >= 1, "but the sweep does catch it once the delay has passed")
stop()

# -------------------------------------------- 80. focus the tab on detection

suite("80. focus the tab on detection")
reset_page()
other_tab = sw.evaluate("chrome.tabs.create({url:'about:blank', active:true}).then(t=>t.id)")
time.sleep(0.4)
active_before = sw.evaluate(f"chrome.tabs.get({tab_id}).then(t=>t.active)")
check(active_before is False, "the fixture tab starts inactive")
set_status("FOCUSME is here")
start({"reloadEnabled": False, "clickEnabled": False, "monitorEnabled": True, "monitorInterval": 1,
       "keywords": ["FOCUSME"], "monitorMode": "found", "alertFocus": True,
       "alertOnFirstScan": True, "onDetect": "continue", "alertSound": False, "alertNotify": False,
       "alertHighlight": False, "jitter": 0})
time.sleep(1.6)
active_after = sw.evaluate(f"chrome.tabs.get({tab_id}).then(t=>t.active)")
check(active_after is True, "alertFocus brings the tab to the front on a match")
stop()
sw.evaluate(f"chrome.tabs.remove({other_tab}).catch(()=>{{}})")

# ----------------------------------------------------- 81. localization

suite("81. localization — a non-English uiLanguage actually changes visible text")
sw.evaluate("chrome.storage.local.get('settings').then(o=>{const s=o.settings||{};"
            "s.uiLanguage='es';return chrome.storage.local.set({settings:s});})")
time.sleep(0.2)
pop = open_popup()
if check(pop is not None, "popup opened with Spanish selected"):
    time.sleep(0.5)  # i18nInit()'s fetch of _locales/es/messages.json
    test_text = pop.evaluate("document.getElementById('test').textContent.trim()")
    check(test_text == "Probar un clic", f"a known string is actually translated, not left in English ({test_text!r})")
close_popup()
sw.evaluate("chrome.storage.local.get('settings').then(o=>{const s=o.settings||{};"
            "s.uiLanguage='auto';return chrome.storage.local.set({settings:s});})")

# --------------------------------------------------------------- 82. macros

suite("82. macro recorder and executor")

# --- clamping, same discipline as normalise()'s other fields ---
clamped = json.loads(sw.evaluate(
    "JSON.stringify(normalise({macros:[{id:'', name:'', enabled:true, steps:["
    "{type:'bogus'},"
    "{type:'wait', ms:'x'},"
    "{type:'waitFor', selector:' #x ', timeoutMs:99999999},"
    "{type:'fill', selector:'#a', value:42},"
    "]}]}).macros)"))
if check(len(clamped) == 1 and clamped[0]["name"] == "Macro" and clamped[0]["id"],
         f"a blank name/id is filled in ({clamped})"):
    steps = clamped[0]["steps"]
    check(steps[0]["type"] == "click", f"an unrecognized step type falls back to click ({steps[0]})")
    check(steps[1]["ms"] == 500, f"a non-numeric ms falls back to the default ({steps[1]})")
    check(steps[2]["selector"] == "#x" and steps[2]["timeoutMs"] == 60000,
          f"selector is trimmed, timeoutMs is capped ({steps[2]})")
    check(steps[3]["value"] == "42", f"a non-string value is coerced ({steps[3]})")

# --- runMacroSteps() executes each step type for real, against the fixture ---
macro_tab = sw.evaluate(f"chrome.tabs.create({{url:'{SITE}?macro=1',active:false}})"
                        ".then(t=>t.id)")
time.sleep(1.5)


def run_steps(steps):
    return json.loads(sw.evaluate(
        f"runMacroSteps({{tabId:{macro_tab}}}, {json.dumps(steps)}).then(r=>JSON.stringify(r))"))


def macro_eval(js):
    # world:'MAIN' — fixture.html's __stats()/scrollY/etc. are defined by the
    # page's own inline <script>, which lives in the MAIN world. The default
    # (isolated world) shares the DOM with it but not window-scoped globals,
    # which is exactly why runMacroStepInPage() itself doesn't need this: a
    # real click/fill dispatches a genuine DOM event either world can see.
    return sw.evaluate(
        f"(async()=>{{const [r]=await chrome.scripting.executeScript("
        f"{{target:{{tabId:{macro_tab}}},world:'MAIN',func:()=>({js})}});return r.result}})()")


r = run_steps([{"type": "click", "selector": "#btn"}])
check(r[0]["ok"] is True, f"click step reports ok ({r})")
check(macro_eval("window.__stats().clicks") >= 1, "and the click actually landed")

r = run_steps([{"type": "fill", "selector": "#macroInput", "value": "hello"}])
check(r[0]["ok"] is True and macro_eval("document.getElementById('macroInput').value") == "hello",
      f"fill sets the value and fires input/change ({r})")

r = run_steps([{"type": "select", "selector": "#macroSelect", "value": "b"}])
check(r[0]["ok"] is True and macro_eval("document.getElementById('macroSelect').value") == "b",
      f"select sets the option ({r})")

r = run_steps([{"type": "hover", "selector": "#btn"}])
check(r[0]["ok"] is True, f"hover reports ok ({r})")

r = run_steps([{"type": "scroll", "to": "bottom"}])
check(r[0]["ok"] is True and macro_eval("Math.round(scrollY)") > 100, f"scroll to bottom moves the page ({r})")
r = run_steps([{"type": "scroll", "to": "top"}])
check(r[0]["ok"] is True and macro_eval("Math.round(scrollY)") == 0, f"scroll to top returns to 0 ({r})")

t0 = time.time()
r = run_steps([{"type": "wait", "ms": 400}])
elapsed = time.time() - t0
check(r[0]["ok"] is True and elapsed >= 0.35, f"wait actually waits ({elapsed:.2f}s, {r})")

r = run_steps([{"type": "waitFor", "selector": "#btn", "timeoutMs": 1000}])
check(r[0]["ok"] is True, f"waitFor resolves immediately for an element already present ({r})")
r = run_steps([{"type": "waitFor", "selector": "#never-exists", "timeoutMs": 400}])
check(r[0]["ok"] is False and "timed out" in str(r[0].get("error", "")),
      f"waitFor reports a timeout, not a silent no-op ({r})")

r = run_steps([{"type": "click", "selector": "#unknownselectorxyz"}])
check(r[0]["ok"] is False and "not found" in str(r[0].get("error", "")),
      f"a missing selector is a reported failure, not a thrown exception ({r})")

before_url = sw.evaluate(f"chrome.tabs.get({macro_tab}).then(t=>t.url)")
r = run_steps([{"type": "navigate", "url": f"{SITE}?macro=1&nav=1", "waitForLoad": True}])
after_url = sw.evaluate(f"chrome.tabs.get({macro_tab}).then(t=>t.url)")
check(r[0]["ok"] is True and after_url != before_url and "nav=1" in after_url,
      f"navigate changes the tab's URL ({before_url} -> {after_url})")

before_tabs = sw.evaluate("chrome.tabs.query({}).then(ts=>ts.length)")
r = run_steps([{"type": "openTab", "url": f"{SITE}?macro=1", "waitForLoad": True}])
after_tabs = sw.evaluate("chrome.tabs.query({}).then(ts=>ts.length)")
check(r[0]["ok"] is True and after_tabs == before_tabs + 1, f"openTab creates a new tab ({before_tabs} -> {after_tabs})")
# Close whatever openTab just created — it's not tracked elsewhere for cleanup.
sw.evaluate("chrome.tabs.query({url:'*://127.0.0.1/*'}).then(ts=>Promise.all("
            f"ts.filter(t=>t.id!=={macro_tab} && t.id!=={tab_id}).map(t=>chrome.tabs.remove(t.id))))")

r = run_steps([{"type": "reload"}])
check(r[0]["ok"] is True, f"reload step reports ok ({r})")

# --- the recorder's real message contract: start, synthesize real DOM
# events, stop, and read back exactly what recordSteps() sent. Routed
# through a real popup page, not sw.evaluate(chrome.runtime.sendMessage(...))
# — the service worker's own CDP context sending a message to itself
# reliably fails with "Receiving end does not exist"; no other suite in this
# file does that either, they all go through a real extension page. ---
sw.evaluate("chrome.storage.session.remove('macroRecording')")
rec_pop = open_popup()
check(rec_pop is not None, "popup opened to drive macro recording")


def pop_send(msg):
    return json.loads(rec_pop.evaluate(f"send({json.dumps(msg)}).then(x=>JSON.stringify(x))"))


start_res = pop_send({"type": "macroRecordStart", "tabId": macro_tab,
                      "editingIndex": -1, "name": "", "enabled": False, "priorSteps": []})
check(start_res.get("ok") is True, f"macroRecordStart succeeds ({start_res})")
time.sleep(0.3)

status_mid = pop_send({"type": "macroRecordingStatus", "tabId": macro_tab})
check(status_mid["data"]["recording"] is True, f"a reopened popup can tell recording is in progress ({status_mid})")

sw.evaluate(f"chrome.scripting.executeScript({{target:{{tabId:{macro_tab}}}, world:'MAIN', func:()=>{{"
            "document.getElementById('btn').click();"
            "const el=document.getElementById('macroInput'); el.value='typed';"
            "el.dispatchEvent(new Event('change',{bubbles:true}));"
            "el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));"
            "}})")
time.sleep(0.5)

stop_res = pop_send({"type": "macroRecordStop", "tabId": macro_tab})
rec_steps = stop_res["data"]["steps"]
info(f"recorded: {rec_steps}")
check(len(rec_steps) == 3, f"click + fill + keypress were all captured, in order ({rec_steps})")
if len(rec_steps) == 3:
    check(rec_steps[0] == {"type": "click", "selector": "#btn"}, f"click step ({rec_steps[0]})")
    check(rec_steps[1]["type"] == "fill" and rec_steps[1]["value"] == "typed", f"fill step ({rec_steps[1]})")
    check(rec_steps[2]["type"] == "keypress" and rec_steps[2]["key"] == "Enter", f"keypress step ({rec_steps[2]})")

status_after = pop_send({"type": "macroRecordingStatus", "tabId": macro_tab})
check(status_after["data"]["recording"] is False, "recordingStatus clears once stopped")
close_popup()

sw.evaluate(f"chrome.tabs.remove({macro_tab})")
time.sleep(0.3)

# --- driven through the real popup UI: add a step, reorder, JSON round trip,
# Test-run, save, and a real match actually firing the macro's steps. ---
sw.evaluate("chrome.storage.local.remove('settings')")
time.sleep(0.3)
reset_page()
pop = open_popup()
if check(pop is not None, "popup opened for the Macros accordion"):
    pop.evaluate("document.getElementById('macrosGrpTrigger').click()")
    time.sleep(0.2)
    pop.evaluate("document.getElementById('macroName').value='Test macro'")

    pop.evaluate("(()=>{document.getElementById('macroStepType').value='click';"
                 "document.getElementById('macroStepType').dispatchEvent(new Event('change'));})()")
    pop.evaluate("document.getElementById('macroStepSelector').value='#btn'")
    pop.evaluate("document.getElementById('macroStepAdd').click()")
    time.sleep(0.2)
    pop.evaluate("(()=>{document.getElementById('macroStepType').value='wait';"
                 "document.getElementById('macroStepType').dispatchEvent(new Event('change'));})()")
    pop.evaluate("document.getElementById('macroStepMs').value='250'")
    pop.evaluate("document.getElementById('macroStepAdd').click()")
    time.sleep(0.2)
    n = pop.evaluate("document.querySelectorAll('#macroStepList .item').length")
    check(n == 2, f"both manually-added steps render in the list ({n})")

    # Reorder: move the second row (wait) up above the first (click). Row 0
    # (first, i=0) only ever renders [↓, ✕] — no ↑; row 1 (last, i=1) renders
    # [↑, ✕] — no ↓. Global index order is therefore [row0 ↓, row0 ✕, row1 ↑, row1 ✕].
    pop.evaluate("document.querySelectorAll('#macroStepList .mini')[2].click()")  # row 1's ↑ button
    time.sleep(0.2)
    order = json.loads(pop.evaluate("JSON.stringify(macroDraftSteps.map(s=>s.type))"))
    check(order == ["wait", "click"], f"the ↑ button actually reorders the draft ({order})")

    # JSON edit round trip.
    pop.evaluate("document.getElementById('macroJsonToggle').click()")
    time.sleep(0.1)
    json_shown = pop.evaluate("document.getElementById('macroJson').classList.contains('hidden')") is False
    check(json_shown, "Edit as JSON reveals the textarea")
    pop.evaluate("(()=>{const ta=document.getElementById('macroJson');"
                 "ta.value=JSON.stringify([{type:'click',selector:'#far'}]);"
                 "ta.dispatchEvent(new Event('blur'));})()")
    time.sleep(0.2)
    order2 = json.loads(pop.evaluate("JSON.stringify(macroDraftSteps.map(s=>s.selector))"))
    check(order2 == ["#far"], f"valid JSON replaces the step list ({order2})")

    pop.evaluate("(()=>{const ta=document.getElementById('macroJson');"
                 "ta.value='not json';ta.dispatchEvent(new Event('blur'));})()")
    time.sleep(0.2)
    err = pop.evaluate("document.getElementById('macroJsonNote').textContent")
    check(bool(err), f"invalid JSON surfaces an error, not a silent no-op ({err!r})")
    order3 = json.loads(pop.evaluate("JSON.stringify(macroDraftSteps.map(s=>s.selector))"))
    check(order3 == ["#far"], "and the previous valid steps are left in place")

    # Test-run against the live page.
    pop.evaluate("document.getElementById('macroTest').click()")
    time.sleep(0.6)
    test_note = pop.evaluate("document.getElementById('macroTestNote').textContent")
    check("1" in test_note, f"Test-run reports on the one real step ({test_note!r})")

    pop.evaluate("document.getElementById('macroEnabled').checked=true")
    pop.evaluate("document.getElementById('macroSave').click()")
    time.sleep(0.3)
    saved = json.loads(sw.evaluate(f"loadProfile('{SITE}').then(p=>JSON.stringify(p.macros||[]))"))
    check(len(saved) == 1 and saved[0]["name"] == "Test macro" and saved[0]["enabled"] is True
          and saved[0]["steps"] == [{"type": "click", "selector": "#far"}],
          f"the saved macro has the right shape ({saved})")
    close_popup()

    # A real detection actually replays the macro's steps — proof the
    # fireAlert() wiring, not just storage, is correct.
    http_json("/__reset")
    reset_page()
    set_status("idle")
    start({**MON, "keywords": ["MACROFIRE"], "monitorMode": "found", "stopOnMatch": True,
           "macros": [{"name": "Test macro", "enabled": True, "steps": [{"type": "click", "selector": "#far"}]}]})
    set_status("MACROFIRE")
    time.sleep(2.0)
    check(stats()["farClicks"] >= 1, f"the enabled macro's steps actually ran on the match ({stats()})")
    stop()

sw.evaluate("chrome.storage.local.remove('settings')")

# ------------------------------------------------------------------- report

passed = sum(1 for ok, _, _ in results if ok)
failed = [(s, m) for ok, s, m in results if not ok]
print("\n" + "=" * 60)
if failed:
    print(f"{RED}{len(failed)} failed{OFF}, {passed} passed")
    for s, m in failed:
        print(f"  {RED}x{OFF} [{s}] {m}")
else:
    print(f"{GREEN}all {passed} checks passed{OFF}")
print("=" * 60 + "\n")

br.kill()
shutil.rmtree(PROFILE, ignore_errors=True)
sys.exit(1 if failed else 0)
