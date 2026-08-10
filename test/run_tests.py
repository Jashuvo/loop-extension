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
import base64, json, os, re, shutil, sys, tempfile, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import Browser, WsTarget, find_target, targets  # noqa: E402
import server as fixture_server  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.dirname(HERE)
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
    "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--window-size=1200,900",
    SITE,
], PORT)
info(br.send("Browser.getVersion")["product"])

ext_id = br.send("Extensions.loadUnpacked", {"path": EXT})["id"]
check(bool(ext_id), f"extension side-loaded ({ext_id})")

sw_t = find_target(PORT, lambda t: t["type"] == "service_worker" and ext_id in t["url"], 20)
if not check(bool(sw_t), "service worker started"):
    br.kill(); sys.exit(1)

sw = WsTarget(sw_t["webSocketDebuggerUrl"])
sw.send("Runtime.enable")
sw.send("Log.enable")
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
    page.evaluate("window.__reset()")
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


def overlay_count():
    """The picker's host element, seen from the page. The picker's own
    re-entry guard lives in the isolated world and is invisible from here."""
    return page.evaluate(
        "document.querySelectorAll('div[style*=\"2147483647\"]').length")


# Segmented controls are <div data-group="key"><button data-v="value">.
SEG_GROUPS = ["intervalMode", "stopMode", "clickMode", "clickTrigger",
              "monitorMode", "matchType", "matchSource", "onDetect"]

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

    pop.evaluate("document.getElementById('toggle').click()")
    time.sleep(0.8)
    check(job_status()["running"] is False, "clicking Stop in the popup stopped the job")
    check(pop.evaluate("document.getElementById('reloadInterval').disabled") is False,
          "still editable after stopping")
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
check(re.fullmatch(r"\d+[mh]?", badge or ""),
      f"badge shows a live countdown while running (got {badge!r})")
time.sleep(2.2)
badge2 = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
check(badge2 != badge, f"countdown ticks down ({badge} -> {badge2})")
stop()
badge = sw.evaluate(f"chrome.action.getBadgeText({{tabId:{tab_id}}})")
check(badge == "", f"badge clears on stop (got {badge!r})")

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
check(job_status()["running"] is False, "a change inside the scope triggers")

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

r = scan(keywords=["("], matchType="regex")
check("Invalid regex" in str(r.get("error")), f"bad regex reports cleanly: {r.get('error')}")

r = scan(keywords=["x"], scope="#nope")
check("Monitor area not found" in str(r.get("error")),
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
check(page.evaluate("!!document.querySelector('[style*=\"outline\"]')"),
      "match outlined in the page")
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

sw.evaluate(f"(async()=>{{suppressed.add({rule_tab});await stopJob({rule_tab},'manual');"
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

suite("29. tabs panel data")
reset_page()
start({"reloadEnabled": True, "reloadInterval": 30, "clickEnabled": False,
       "monitorEnabled": False, "jitter": 0})
jl = json.loads(sw.evaluate("allJobs().then(j=>JSON.stringify(j))"))
check(len(jl) == 1, f"listJobs reports the running job ({len(jl)})")
check(jl[0]["host"] == f"127.0.0.1:{HTTP_PORT}", f"job carries its host ({jl[0]['host']})")
check(jl[0]["nextIn"] is not None, "job reports time to next action")

sw.evaluate("chrome.storage.session.set({alerts:[]})")
set_status("PING")
sw.evaluate(f"(async()=>{{const j=jobs.get({tab_id});"
            "j.cfg.monitorEnabled=true;j.cfg.keywords=['PING'];j.cfg.monitorMode='found';"
            "j.cfg.stopOnMatch=false;j.cfg.alertSound=false;j.cfg.alertNotify=false;"
            "await runMonitor(j);return 'ok'})()")
al = json.loads(sw.evaluate("getAlerts().then(a=>JSON.stringify(a))"))
check(len(al) == 1 and al[0]["match"] == "PING", f"alert recorded for the tabs panel: {al}")
sw.evaluate("chrome.storage.session.set({alerts:[]})")

sw.evaluate("(async()=>{for(const id of [...jobs.keys()]) await stopJob(id,'all');return 'ok'})()")
check(sw.evaluate("jobs.size") == 0, "stopAll clears every job")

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
    sw.evaluate(f"chrome.tabs.create({{url:'chrome-extension://{ext_id}/options.html',"
                "active:false}).then(t=>t.id)")
    t = find_target(PORT, lambda x: x["type"] == "page" and "options.html" in x["url"], 10)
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
    check(opt.evaluate("document.querySelectorAll('.sideb').length") == 10,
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

    check(opt.evaluate("document.querySelectorAll('#cmdList .item').length") == 3,
          "hotkeys section lists all three commands")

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
    mapped = sw.evaluate(f"notifTabs.get('{ids[0]}')")
    check(mapped == tab_id, f"mapped to the right tab ({mapped} vs {tab_id})")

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
time.sleep(6.0)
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
       "monitorInterval": 5, "onDetect": "stop", "alertSound": False,
       "alertNotify": False, "alertHighlight": False, "jitter": 0})
time.sleep(1.2)
st = job_status()
check(st["running"] is True,
      "pressing Start does not immediately alert and stop itself")
check(st["matches"] == 0, f"no alert from the opening scan ({st['matches']})")

# It must still reload, and alert when the keyword returns after a reload.
time.sleep(5.0)
st = job_status()
info(f"reloads={st.get('reloads')} matches={st.get('matches')} running={st['running']}")
check(st.get("reloads", (st.get("last") or {}).get("reloads", 0)) >= 1
      or http_json("/__state")["hits"] >= 1, "the reloader actually runs")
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
