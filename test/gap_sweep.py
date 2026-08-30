#!/usr/bin/env python3
"""Find every place a different *kind* of thing butts up against the block above
it with no separation."""
import json, os, shutil, sys, tempfile, time
EXT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True  # see run_tests.py: __pycache__ breaks loadUnpacked
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import Browser, WsTarget, find_target  # noqa
shutil.rmtree(os.path.join(EXT, "__pycache__"), ignore_errors=True)
PORT = 9466
PROFILE = os.path.join(tempfile.gettempdir(), "mcr-gaps-profile")
shutil.rmtree(PROFILE, ignore_errors=True)
br = Browser([f"--user-data-dir={PROFILE}", "--enable-unsafe-extension-debugging",
              "--no-first-run", "--no-default-browser-check", "--disable-sync",
              "--window-size=1400,1000", "about:blank"], PORT)
ext = br.send("Extensions.loadUnpacked", {"path": EXT})["id"]
find_target(PORT, lambda t: t["type"] == "service_worker" and ext in t["url"], 20)
time.sleep(1)


def page(url, w, h):
    tid = br.send("Target.createTarget", {"url": url})["targetId"]
    t = find_target(PORT, lambda x: x["id"] == tid, 10)
    p = WsTarget(t["webSocketDebuggerUrl"])
    p.send("Runtime.enable"); p.send("Page.enable")
    p.send("Emulation.setDeviceMetricsOverride",
           {"width": w, "height": h, "deviceScaleFactor": 1, "mobile": False})
    time.sleep(1.5)
    return p


def ev(p, e):
    r = p.send("Runtime.evaluate", {"expression": e, "returnByValue": True,
                                    "awaitPromise": True})
    if "exceptionDetails" in r:
        return {"__err": r["exceptionDetails"].get("text")}
    return r["result"].get("value")


GAPS = r"""
(() => {
  // What kind of thing is this, for the purpose of "does it need a break".
  const kind = (e) => {
    const c = e.classList;
    if (e.tagName === 'H1' || e.tagName === 'H2') return 'heading';
    if (c.contains('list') || c.contains('hooks')) return 'list';
    if (c.contains('blank')) return 'blank';
    if (c.contains('orow') || c.contains('ostack')) return 'row';
    if (c.contains('row')) return 'actions';
    if (c.contains('seg')) return 'seg';
    if (c.contains('card')) return 'card';
    if (c.contains('note') || c.contains('lead') || c.contains('hint')) return 'prose';
    if (e.tagName === 'BUTTON' || e.tagName === 'A') return 'actions';
    if (e.tagName === 'TEXTAREA' || e.tagName === 'INPUT') return 'field';
    if (e.tagName === 'P') return 'prose';
    return e.tagName.toLowerCase();
  };
  const out = [];
  for (const box of document.querySelectorAll('.osec:not(.hidden), .panel:not(.hidden), .card, .accbody, .ostack, .osub, .hookfields, .formats, .layout > *')) {
    const kids = [...box.children].filter(e => {
      const s = getComputedStyle(e);
      return s.display !== 'none' && e.getBoundingClientRect().height > 0;
    });
    for (let i = 1; i < kids.length; i++) {
      const a = kids[i - 1], b = kids[i];
      const ka = kind(a), kb = kind(b);
      if (ka === kb) continue;                       // a run of like things is fine
      if (ka === 'heading' || kb === 'heading') continue;  // headings carry their own margins
      if (ka === 'prose' || kb === 'prose') continue;      // prose sits close by design
      // A hairline separates as well as space does — that is the whole point of
      // the `.osub` / `.subrow` pattern. Only flag boundaries with neither.
      if (parseFloat(getComputedStyle(b).borderTopWidth) >= 1) continue;
      // Side-by-side flex children have no vertical boundary to measure.
      if (getComputedStyle(box).flexDirection === 'row'
          && getComputedStyle(box).display.includes('flex')) continue;
      const gap = Math.round(b.getBoundingClientRect().top
                             - a.getBoundingClientRect().bottom);
      if (gap < 14) out.push({
        box: box.className.split(' ')[0] + (box.dataset.sec ? ':' + box.dataset.sec : '')
             + (box.dataset.panel ? ':' + box.dataset.panel : ''),
        a: ka + '(' + (a.id || a.className.split(' ')[0]) + ')',
        b: kb + '(' + (b.id || b.className.split(' ')[0]) + ')',
        gap,
      });
    }
  }
  return out;
})()
"""

# Conditional rows are the ones that get missed: they are hidden in the default
# state, so a sweep of what happens to be on screen never measures them. Reveal
# every `.hidden` that is not a whole panel or section, then walk as usual.
REVEAL = ("[...document.querySelectorAll('.hidden')].forEach(e => {"
          " if (!e.classList.contains('panel') && !e.classList.contains('osec')"
          "     && !e.classList.contains('menu')) e.classList.remove('hidden'); });"
          "document.querySelectorAll('.grp').forEach(g => {"
          " if (!g.classList.contains('open')) g.click(); });1")

st = page(f"chrome-extension://{ext}/settings.html", 1400, 1000)
for sec in ev(st, "[...document.querySelectorAll('.sideb')].map(e=>e.dataset.sec)"):
    ev(st, f"document.querySelector('.sideb[data-sec=\"{sec}\"]').click()")
    time.sleep(0.35)
    ev(st, REVEAL)
    time.sleep(0.2)
    for g in ev(st, GAPS) or []:
        print("SETTINGS", sec, json.dumps(g))

pop = page(f"chrome-extension://{ext}/popup.html", 500, 620)
ev(pop, "document.querySelectorAll('.grp').forEach(g=>{"
        "if(!g.classList.contains('open'))g.click()});"
        "document.getElementById('autoStartWhy').classList.remove('hidden');"
        "document.getElementById('autoStartWhy').textContent='why not';"
        "document.querySelector('[data-group=\"stopMode\"] [data-v=\"duration\"]').click();1")
time.sleep(0.6)
for panel in ["interval", "timer", "tabs", "monitor"]:
    ev(pop, f"document.querySelector('.tab[data-panel=\"{panel}\"]').click()")
    time.sleep(0.5)
    ev(pop, REVEAL)
    time.sleep(0.3)
    for g in ev(pop, GAPS) or []:
        print("POPUP", panel, json.dumps(g))
br.kill()
