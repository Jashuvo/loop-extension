#!/usr/bin/env python3
"""
Live check against https://tntdash.one.

Separate from run_tests.py on purpose: that suite is hermetic and must stay
runnable offline, this one needs the real site. tntdash.one is a client-rendered
React app that redirects / -> /login, which makes it a genuinely different shape
of target from the local fixture — the document reaches `complete` before any of
its text exists, and the app then navigates by pushState rather than by loading
a document. Both of those are where auto-start and the watcher go wrong.

Only the public sign-in page is exercised. Nothing here types credentials or
submits the login form.

    pip install websocket-client
    python3 test/run_tntdash.py
"""
import json, os, shutil, sys, tempfile, time

sys.dont_write_bytecode = True  # see run_tests.py: __pycache__ breaks loadUnpacked
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import Browser, WsTarget, find_target  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.dirname(HERE)
shutil.rmtree(os.path.join(EXT, "__pycache__"), ignore_errors=True)
PORT = 9344
SITE = "https://tntdash.one/"
LOGIN = "https://tntdash.one/login"
PROFILE = os.path.join(tempfile.gettempdir(), "mcr-tnt-profile")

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


# --------------------------------------------------------------- bootstrap

shutil.rmtree(PROFILE, ignore_errors=True)

suite("bootstrap")
br = Browser([
    f"--user-data-dir={PROFILE}",
    "--enable-unsafe-extension-debugging",
    "--no-first-run", "--no-default-browser-check", "--disable-sync",
    "--window-size=1280,900",
    "about:blank",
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


def ev(expr):
    return sw.evaluate(expr)


def job_status(tid):
    return json.loads(ev(f"JSON.stringify(status({tid}))"))


def new_tab(url, active=False):
    return ev(f"chrome.tabs.create({{url:{json.dumps(url)},active:{str(active).lower()}}})"
              ".then(t=>t.id)")


def tab_url(tid):
    return ev(f"chrome.tabs.get({tid}).then(t=>t.url).catch(()=>null)")


def close_tab(tid):
    ev(f"chrome.tabs.remove({tid}).then(()=>1).catch(()=>0)")


def settings(obj):
    ev(f"chrome.storage.local.set({{settings:{json.dumps(obj)}}})")
    time.sleep(0.6)  # the worker picks prefs up via storage.onChanged


def page_for(tid):
    """A CDP page connection to the tab the worker knows as `tid`."""
    u = tab_url(tid)
    t = find_target(PORT, lambda x: x["type"] == "page" and x["url"].startswith("https://tntdash"), 15)
    if not t:
        return None
    p = WsTarget(t["webSocketDebuggerUrl"])
    p.send("Runtime.enable")
    return p


# The site has to actually be up, or every check below is meaningless noise.
suite("0. the site is reachable")
probe = new_tab(LOGIN, active=True)
time.sleep(6)
u = tab_url(probe)
info(f"landed on {u}")
reachable = check(bool(u) and "tntdash.one" in (u or ""), f"tntdash.one loads ({u})")
if not reachable:
    print(f"\n{RED}site unreachable — aborting{OFF}\n")
    br.kill(); sys.exit(1)

# Poll rather than sleep a fixed amount: this is a live app over a real
# network, and a slow render is not a failure worth reporting as one.
pg = page_for(probe)
text = ""
for _ in range(20):
    text = pg.evaluate("document.body.innerText") if pg else ""
    if len(text.strip()) > 20:
        break
    time.sleep(1)
info(f"rendered text: {text[:90]!r}")
check(len(text.strip()) > 20, "the React app rendered its text into #root")
check("/login" in (u or ""), "/ redirects to /login, so patterns must not be anchored")

# --------------------------------------------------- 1. reload on the real site

suite("1. auto-reload against the live page")
ev(f"startJob({probe}, {json.dumps({'reloadEnabled': True, 'reloadInterval': 4, 'jitter': 0, 'clickEnabled': False, 'monitorEnabled': False})})"
   ".then(()=>'ok').catch(e=>'ERR '+e.message)")
time.sleep(1)
check(job_status(probe)["running"] is True, "job starts on tntdash.one")

# 4s interval over 14s is 3 reloads; allow one slow cycle on a live network.
time.sleep(14)
st = job_status(probe)
info(f"reloads={st['reloads']} nextReloadIn={st.get('nextReloadIn')}")
check(st["reloads"] >= 2, f"the tab actually reloads on the interval ({st['reloads']} in 14s)")
check(st["running"] is True, "and is still running")
check(not st.get("lastError"), f"with no error ({st.get('lastError')})")
ev(f"stopJob({probe}, 'test')")
time.sleep(0.5)

# --------------------------------------------------- 2. watching a rendered SPA

suite("2. watching text the app renders client-side")
ev(f"chrome.tabs.reload({probe})")
time.sleep(6)

res = ev("(async()=>{try{const [r]=await chrome.scripting.executeScript({"
         "target:{tabId:%d},func:scanPage,args:[%s]});"
         "return JSON.stringify(r.result)}catch(e){return 'ERR '+e.message}})()"
         % (probe, json.dumps({"keywords": ["Welcome to TNTDash"], "matchType": "text",
                               "scope": "", "source": "text", "caseSensitive": False})))
info(f"scan: {res}")
check("Welcome to TNTDash" in str(res),
      "the watcher sees text React put in the DOM after load")

# Watching is edge-triggered, so a keyword that is *already* on screen when you
# press Start is the baseline, not a detection — otherwise every job would alert
# and stop itself on the first scan. On a page like this one, where the wanted
# text is present from the first paint, the edge only exists because each reload
# is a new document. That is the combination worth proving on the live site.
watch_cfg = {"reloadEnabled": True, "reloadInterval": 5, "jitter": 0,
             "clickEnabled": False, "monitorEnabled": True,
             "keywords": ["Welcome to TNTDash"], "monitorMode": "found",
             "monitorInterval": 2, "matchSource": "text", "onDetect": "continue",
             "alertNotify": False, "alertSound": False, "alertHighlight": False}
ev(f"startJob({probe}, {json.dumps(watch_cfg)}).then(()=>'ok').catch(e=>'ERR '+e.message)")
time.sleep(2)
early = job_status(probe)
check(early["matches"] == 0,
      f"text already on screen at Start is the baseline, not an alert ({early['matches']})")

time.sleep(16)
st = job_status(probe)
info(f"reloads={st['reloads']} matches={st['matches']} running={st['running']}")
check(st["matches"] >= 1,
      f"and the keyword alerts once each reload re-arms it ({st['matches']})")
check(st["running"] is True, "onDetect=continue leaves the job running")
ev(f"stopJob({probe}, 'test')")
time.sleep(0.5)

suite("2b. watching for text that is not there")
res = ev("(async()=>{try{const [r]=await chrome.scripting.executeScript({"
         "target:{tabId:%d},func:scanPage,args:[%s]});"
         "return JSON.stringify(r.result.hits)}catch(e){return 'ERR '+e.message}})()"
         % (probe, json.dumps({"keywords": ["Dashboard", "Logout", "Welcome to TNTDash"],
                               "matchType": "text", "scope": "", "source": "text",
                               "caseSensitive": False})))
info(f"hits: {res}")
check(res == '["Welcome to TNTDash"]',
      f"only the keyword actually on the sign-in page matches ({res})")

# ------------------------------------------------------- 3. trusted CDP click

suite("3. the debugger bar moves the page under saved coordinates")
ev(f"chrome.tabs.reload({probe})")
time.sleep(6)

# "Remember Me" only flips local component state — no request, no form submit.
MEASURE = """(async () => {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId: %d },
    func: () => {
      const el = document.querySelector('#remember-me');
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const x = Math.round(b.left + b.width / 2), y = Math.round(b.top + b.height / 2);
      const hit = document.elementFromPoint(x, y);
      return { x, y, vh: innerHeight, checked: el.checked,
               atPoint: hit ? hit.tagName + '#' + hit.id : null };
    },
  });
  return JSON.stringify(r.result);
})()""" % probe

detached = json.loads(ev(MEASURE))
info(f"bar down: y={detached['y']} viewport={detached['vh']}")

ev(f"ensureAttached({{tabId:{probe},attached:false}}).then(()=>'a').catch(e=>'ERR '+e.message)")
time.sleep(2.5)
attached = json.loads(ev(MEASURE))
info(f"bar up:   y={attached['y']} viewport={attached['vh']}")

shift = detached["y"] - attached["y"]
check(shift != 0 or detached["vh"] != attached["vh"],
      f"attaching really does reflow the page (moved {shift}px, "
      f"viewport {detached['vh']}->{attached['vh']})")
info("so the picker must attach first — coordinates picked with the bar down "
     "would land ~{}px low".format(shift))

suite("3b. a coordinate picked with the bar up clicks the right thing")
check(attached["atPoint"] == "INPUT#remember-me",
      f"the re-measured point is on the checkbox ({attached['atPoint']})")
ev("""(async () => {
  await chrome.scripting.executeScript({ target: { tabId: %d }, func: () => {
    window.__trusted = null; window.__target = null;
    document.addEventListener('click', (e) => {
      window.__trusted = e.isTrusted;
      window.__target = e.target.tagName + '#' + e.target.id;
    }, { once: true, capture: true });
  }});
  return 1;
})()""" % probe)

r = ev("(async()=>{try{const j={tabId:%d,cfg:normalise(%s),clicks:0,attached:true,mouse:null};"
       "await doClick(j);return 'ok'}catch(e){return 'ERR '+e.message}})()"
       % (probe, json.dumps({"clickEnabled": True, "clickMode": "coords",
                             "x": attached["x"], "y": attached["y"],
                             "clickCount": 1, "humanMove": False})))
info(f"click: {r}")
time.sleep(1.2)
seen = json.loads(ev("""(async () => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId: %d }, func: () => ({
    trusted: window.__trusted, target: window.__target,
    checked: document.querySelector('#remember-me').checked,
  })});
  return JSON.stringify(r.result);
})()""" % probe))
info(f"landed on {seen['target']} trusted={seen['trusted']}")
check(r == "ok", f"CDP click dispatched without error ({r})")
check(seen["trusted"] is True, f"the page received it as isTrusted ({seen['trusted']})")
check(seen["target"] == "INPUT#remember-me", f"on the intended element ({seen['target']})")
check(seen["checked"] != attached["checked"],
      f"and the live control changed ({attached['checked']} -> {seen['checked']})")

ev(f"detach({{tabId:{probe},attached:true}})")
close_tab(probe)
time.sleep(0.5)

# ------------------------------------------------- 4. autostart, the main fix

suite("4. autostart on tntdash.one")
settings({"refreshOnUrlOpen": True, "autoStartUrls": ["tntdash.one"],
          "defaultInterval": 5, "badgeCountdown": True})
ev("chrome.storage.local.set({rules:[]})")
ev("chrome.storage.local.set({'profile:https://tntdash.one/login':"
   + json.dumps({"reloadEnabled": True, "reloadInterval": 6, "jitter": 0,
                 "clickEnabled": False, "monitorEnabled": False}) + "})")
time.sleep(0.5)

a = new_tab(LOGIN)
time.sleep(8)
sta = job_status(a)
info(f"running={sta['running']} auto={sta.get('auto')} reloads={sta['reloads']}")
check(sta["running"] is True, "opening tntdash.one starts a job by itself")
check(sta.get("auto") is True, "and it is flagged automatic")

suite("5. autostart survives the URL redirect")
b = new_tab(SITE)  # / -> /login
time.sleep(8)
stb = job_status(b)
info(f"url={tab_url(b)} running={stb['running']}")
check(stb["running"] is True,
      "a tab opened at / still starts after the redirect to /login")
close_tab(b)

# --------------------------------- 6. the boot race: a worker woken by the event

suite("6. autostart when the worker was asleep")
# The original bug: `prefs` was loaded asynchronously at top level, so an
# onUpdated that spawned the worker read an empty autoStartUrls and did
# nothing. Re-running the boot path from scratch reproduces that window.
raced = ev("(async()=>{"
           " for(const j of jobs.values()) clearTimers(j); jobs.clear();"
           " prefs = {...PREF_DEFAULTS};"          # exactly what a cold worker has
           " booted = null;"                        # force boot() to run again
           " const before = JSON.stringify(prefs.autoStartUrls);"
           " await boot();"
           " return before + ' -> ' + JSON.stringify(prefs.autoStartUrls);"
           "})()")
info(f"autoStartUrls {raced}")
check("tntdash.one" in str(raced), "boot() loads prefs before anything reads them")

c = new_tab(LOGIN)
time.sleep(8)
stc = job_status(c)
info(f"running={stc['running']} auto={stc.get('auto')}")
check(stc["running"] is True, "a cold worker still autostarts the navigation that woke it")
close_tab(c)
close_tab(a)
time.sleep(1)

# ------------------------------------ 7. tabs that were open before we booted

suite("7. autostart for a tab that loaded before the worker did")
# Session restore, an extension reload, or an eviction at the wrong moment all
# leave a loaded tab that will never fire onUpdated again. The minute sweep is
# what covers them.
d = new_tab(LOGIN)
time.sleep(8)
# Hold it stopped while the precondition is set up — autostart is eager now and
# would otherwise restart it before the assertion runs, which is the point of
# 21g in the offline suite.
ev(f"(async()=>{{suppress({d});await stopJob({d},'clear');return 1}})()")
time.sleep(1)
check(job_status(d)["running"] is False, "tab is loaded and idle, as after a restart")
ev(f"unsuppress({d})")
swept = ev("(async()=>{await sweepAutoStart();return jobs.size})()")
time.sleep(1)
std = job_status(d)
info(f"jobs after sweep={swept} running={std['running']}")
check(std["running"] is True, "sweepAutoStart picks up the already-loaded tab")

# ------------------------------------------ 8. Stop must survive an eviction

suite("8. Stop is not undone by a worker restart")
ev(f"(async()=>{{suppress({d});await stopJob({d},'Stopped manually');return 1}})()")
time.sleep(0.8)
check(job_status(d)["running"] is False, "stopped")
persisted = ev("chrome.storage.session.get('suppressed').then(g=>JSON.stringify(g.suppressed||[]))")
info(f"session suppressed={persisted}")
check(str(d) in str(persisted), "the suppression is written to session storage")

revived = ev("(async()=>{"
             " suppressed.clear(); booted = null;"   # a fresh worker starts empty
             " await boot();"
             " await sweepAutoStart();"
             " return JSON.stringify([...suppressed]);"
             "})()")
time.sleep(1)
info(f"suppressed after restart={revived}")
check(str(d) in str(revived), "and read back by the new worker")
check(job_status(d)["running"] is False,
      "so a manually stopped tab does not resurrect itself")
close_tab(d)

# ------------------------------------------------------- 9. worker log hygiene

suite("9. no worker errors")
errs = [e for e in sw.events
        if e.get("method") == "Log.entryAdded"
        and e["params"]["entry"].get("level") == "error"]
for e in errs[:6]:
    info(e["params"]["entry"].get("text", "")[:160])
check(not errs, f"the service worker logged no errors ({len(errs)})")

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
