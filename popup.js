'use strict';

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];

const NUMBERS = [
  'reloadInterval', 'reloadMin', 'reloadMax', 'customH', 'customM', 'customS',
  'maxReloads', 'stopAfterH', 'stopAfterM', 'stopAfterS',
  'x', 'y', 'clickInterval', 'clickDelay', 'clickCount',
  'monitorInterval', 'alertRepeat', 'jitter',
];
const BOOLS = [
  'reloadEnabled', 'bypassCache', 'visualTimer', 'clickEnabled', 'humanMove',
  'monitorEnabled', 'caseSensitive', 'skipRepeat',
  'alertNotify', 'alertSound', 'alertFocus', 'alertHighlight',
  'clickOnMatch', 'stopOnMatch',
];
const TEXTS = ['selector', 'monitorScope', 'stopAt', 'webhookUrl'];

/** Segmented controls, keyed by their data-group. */
const SEG_KEYS = [
  'intervalMode', 'stopMode', 'clickMode', 'clickTrigger',
  'monitorMode', 'matchType', 'matchSource',
];

const MODE_NOTE = {
  found: 'Alerts the moment a keyword shows up.',
  lost: 'Alerts when a keyword that was there disappears.',
  changed: 'Alerts on any change in the watched area — no keywords needed.',
};

let tabId = null;
let running = false;
let paused = false;
let ticker = null;
let seg = {};
let keywords = [];
let days = new Set();

const send = (msg) => chrome.runtime.sendMessage({ tabId, ...msg });
/** "1 match" / "2 matches" — sibilant endings take -es, not a bare -s. */
const plural = (n, w) =>
  `${n} ${w}${n === 1 ? '' : /(ch|sh|s|x|z)$/.test(w) ? 'es' : 's'}`;

function human(secs) {
  secs = Math.round(secs);
  if (secs <= 0) return 'immediately';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return [h && `${h}h`, m && `${m}m`, s && `${s}s`].filter(Boolean).join(' ');
}

const fmt = (ms) => (ms == null ? '—' : ms >= 60000
  ? `${Math.ceil(ms / 60000)}m`
  : `${Math.max(0, ms / 1000).toFixed(1)}s`);

// ------------------------------------------------------------ form <-> cfg

function readForm() {
  const cfg = { ...seg, keywords: [...keywords] };
  for (const id of NUMBERS) cfg[id] = Number($(id).value);
  for (const id of BOOLS) cfg[id] = $(id).checked;
  for (const id of TEXTS) cfg[id] = $(id).value;
  cfg.alertTone = $('alertTone').value;
  return cfg;
}

function writeForm(cfg) {
  for (const id of NUMBERS) $(id).value = cfg[id];
  for (const id of BOOLS) $(id).checked = !!cfg[id];
  for (const id of TEXTS) $(id).value = cfg[id] || '';
  $('alertTone').value = cfg.alertTone || 'chime';
  for (const k of SEG_KEYS) seg[k] = cfg[k];
  keywords = [...(cfg.keywords || [])];
  renderKeywords();
  sync();
}

function renderKeywords() {
  const box = $('kwChips');
  box.textContent = '';
  keywords.forEach((kw, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.append(document.createTextNode(kw));
    const x = document.createElement('b');
    x.textContent = '×';
    b.appendChild(x);
    b.title = 'Remove';
    b.addEventListener('click', () => {
      keywords.splice(i, 1);
      renderKeywords();
      persist();
    });
    box.appendChild(b);
  });
}

function sync() {
  for (const k of SEG_KEYS) {
    all(`[data-group="${k}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === seg[k]));
  }

  $('heroFixed').classList.toggle('hidden', seg.intervalMode !== 'fixed');
  $('heroRandom').classList.toggle('hidden', seg.intervalMode !== 'random');
  $('heroCustom').classList.toggle('hidden', seg.intervalMode !== 'custom');

  $('stopCount').classList.toggle('hidden', seg.stopMode !== 'count');
  $('stopDuration').classList.toggle('hidden', seg.stopMode !== 'duration');
  $('stopAtCard').classList.toggle('hidden', seg.stopMode !== 'datetime');

  $('coordsFields').classList.toggle('hidden', seg.clickMode !== 'coords');
  $('selectorFields').classList.toggle('hidden', seg.clickMode !== 'selector');
  $('clickIntervalRow').classList.toggle('hidden', seg.clickTrigger !== 'interval');
  $('clickDelayRow').classList.toggle('hidden', seg.clickTrigger !== 'afterLoad');

  $('kwBlock').classList.toggle('hidden', seg.monitorMode === 'changed');
  $('modeNote').textContent = MODE_NOTE[seg.monitorMode] || '';
  $('soundRow').classList.toggle('hidden', !$('alertSound').checked);
  $('schedBody').classList.toggle('hidden', !$('schedOn').checked);

  all('.gated[data-for]').forEach((el) =>
    el.classList.toggle('off', !$(el.dataset.for).checked));

  // Live summaries
  const lo = Math.min(+$('reloadMin').value, +$('reloadMax').value);
  const hi = Math.max(+$('reloadMin').value, +$('reloadMax').value);
  $('randomNote').textContent = `Reloads somewhere between ${lo}s and ${hi}s.`;
  const cs = (+$('customH').value) * 3600 + (+$('customM').value) * 60 + (+$('customS').value);
  $('customNote').textContent = cs ? `Reloads every ${human(cs)}.` : 'Set a duration above zero.';
  const ds = (+$('stopAfterH').value) * 3600 + (+$('stopAfterM').value) * 60
    + (+$('stopAfterS').value);
  $('durNote').textContent = ds ? `Stops after ${human(ds)}.` : 'Set a duration above zero.';
  $('atNote').textContent = $('stopAt').value
    ? `Stops at ${new Date($('stopAt').value).toLocaleString()}.`
    : 'Pick a date and time.';

  // Armed markers on the nav
  const armed = {
    interval: $('reloadEnabled').checked,
    click: $('clickEnabled').checked,
    watch: $('monitorEnabled').checked,
    timer: seg.stopMode !== 'never',
  };
  all('.navb').forEach((b) =>
    b.classList.toggle('armed', !!armed[b.dataset.panel]));

  all('.chip[data-sec]').forEach((c) =>
    c.classList.toggle('on', Number(c.dataset.sec) === Number($('reloadInterval').value)));
  all('.chip[data-day]').forEach((c) =>
    c.classList.toggle('on', days.has(Number(c.dataset.day))));
}

function lockForm(locked) {
  all('input, select, .segb, .chip, .ghost, #addRule')
    .forEach((el) => { el.disabled = locked; });
  all('.mini, .link').forEach((el) => { el.disabled = false; });
}

const persist = () => {
  if (!running) send({ type: 'saveProfile', cfg: readForm() });
};

// ------------------------------------------------------------------ banner

function banner(text, kind = 'err') {
  const el = $('banner');
  if (!text) return el.classList.add('hidden');
  el.textContent = text;
  el.className = `banner ${kind}`;
}

// ------------------------------------------------------------------ status

function paint(st) {
  running = !!st.running;
  paused = !!st.paused;

  $('toggle').textContent = running ? 'Stop' : 'Start';
  $('toggle').classList.toggle('stop', running);
  $('pause').classList.toggle('hidden', !running);
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  $('stats').classList.toggle('hidden', !running);
  lockForm(running);

  if (running) {
    if (st.cfg) writeForm(st.cfg);
    $('statReloads').textContent = st.reloads;
    $('statClicks').textContent = st.clicks;
    $('statMatches').textContent = st.matches;
    const next = [st.nextReloadIn, st.nextClickIn, st.nextMonitorIn].filter((v) => v != null);
    $('statNext').textContent = paused ? '❙❙' : next.length ? fmt(Math.min(...next)) : '—';
    $('deadlineLeft').textContent = st.deadlineIn != null
      ? human(st.deadlineIn / 1000) : 'no stop condition';

    if (st.lastError) banner(st.lastError, 'err');
    else if (st.lastMatch) banner(`Matched: ${st.lastMatch}`, 'good');
    else banner('');
  } else {
    $('deadlineLeft').textContent = 'not running';
    if (st.last?.reason) {
      const l = st.last;
      banner(`${l.reason} · ${plural(l.reloads, 'reload')}, ${plural(l.clicks, 'click')}`
        + `, ${plural(l.matches || 0, 'match')}`, l.matches ? 'good' : '');
    }
  }
}

async function refresh() {
  const res = await send({ type: 'status' });
  if (res?.ok) paint(res.data);
  const panel = document.querySelector('.navb.on')?.dataset.panel;
  if (panel === 'tabs') loadTabs();
}

// -------------------------------------------------------------- tabs panel

function mini(label, title, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `mini ${cls || ''}`;
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', fn);
  return b;
}

function row(t1, t2, mono) {
  const d = document.createElement('div');
  d.className = 'item';
  const m = document.createElement('div');
  m.className = 'main';
  const a = document.createElement('div');
  a.className = `t1 ${mono ? 'mono' : ''}`;
  a.textContent = t1;
  const b = document.createElement('div');
  b.className = 't2';
  b.textContent = t2;
  m.append(a, b);
  d.appendChild(m);
  return d;
}

async function loadTabs() {
  const jr = await send({ type: 'listJobs' });
  const box = $('jobList');
  box.textContent = '';
  for (const j of (jr?.data || [])) {
    const d = row(j.host || `tab ${j.tabId}`,
      `${plural(j.reloads, 'reload')} · ${plural(j.clicks, 'click')} · `
      + `${plural(j.matches, 'match')}${j.paused ? ' · paused' : ''}`);
    d.appendChild(mini(j.paused ? '▶' : '❙❙', j.paused ? 'Resume' : 'Pause', '', async () => {
      await chrome.runtime.sendMessage({ type: j.paused ? 'resume' : 'pause', tabId: j.tabId });
      loadTabs();
      refresh();
    }));
    d.appendChild(mini('✕', 'Stop', 'x', async () => {
      await chrome.runtime.sendMessage({ type: 'stop', tabId: j.tabId });
      loadTabs();
      refresh();
    }));
    box.appendChild(d);
  }

  const ar = await send({ type: 'listAlerts' });
  const abox = $('alertList');
  abox.textContent = '';
  for (const a of (ar?.data || [])) {
    const when = new Date(a.at).toLocaleTimeString();
    const d = row(a.match || a.mode, `${a.host} · ${when}`);
    d.appendChild(mini('↗', 'Go to tab', '', () => {
      chrome.tabs.update(a.tabId, { active: true }).catch(() => {});
    }));
    abox.appendChild(d);
  }
}

// ------------------------------------------------------------------- rules

function renderRules(rules) {
  const box = $('ruleList');
  box.textContent = '';
  for (const r of rules) {
    const what = [
      r.cfg.reloadEnabled && 'reload',
      r.cfg.clickEnabled && 'click',
      r.cfg.monitorEnabled && 'watch',
    ].filter(Boolean).join(' + ') || 'nothing';
    const when = r.schedule?.enabled
      ? ` · ${r.schedule.from}–${r.schedule.to}` : '';

    const d = row(r.pattern, what + when, true);
    const sw = document.createElement('label');
    sw.className = 'sw';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = r.enabled !== false;
    cb.addEventListener('change', async () => {
      const res = await send({ type: 'updateRule', id: r.id, patch: { enabled: cb.checked } });
      if (res?.ok) renderRules(res.data);
    });
    sw.append(cb, document.createElement('span'));
    d.appendChild(sw);
    d.appendChild(mini('✕', 'Delete', 'x', async () => {
      const res = await send({ type: 'deleteRule', id: r.id });
      if (res?.ok) renderRules(res.data);
    }));
    box.appendChild(d);
  }
}

async function loadRules() {
  const res = await send({ type: 'getRules' });
  if (res?.ok) renderRules(res.data);
}

// ------------------------------------------------------------------- wiring

all('.navb').forEach((b) =>
  b.addEventListener('click', () => {
    all('.navb').forEach((x) => x.classList.toggle('on', x === b));
    all('.panel').forEach((p) =>
      p.classList.toggle('hidden', p.dataset.panel !== b.dataset.panel));
    if (b.dataset.panel === 'rules') loadRules();
    if (b.dataset.panel === 'tabs') loadTabs();
  }));

all('.seg').forEach((g) =>
  g.querySelectorAll('.segb').forEach((b) =>
    b.addEventListener('click', () => {
      seg[g.dataset.group] = b.dataset.v;
      sync();
      persist();
    })));

all('.acc').forEach((a) =>
  a.addEventListener('click', () => {
    a.classList.toggle('open');
    $(a.dataset.acc).classList.toggle('open');
  }));

all('input, select').forEach((el) =>
  el.addEventListener('change', () => {
    sync();
    if (el.id !== 'rulePattern' && el.id !== 'kwInput') persist();
  }));

$('reloadInterval').addEventListener('input', sync);

const bump = (delta) => {
  const el = $('reloadInterval');
  const v = Number(el.value) || 0;
  // Step proportionally: single seconds when small, coarser as it grows.
  const stepSize = v >= 600 ? 60 : v >= 60 ? 10 : v >= 15 ? 5 : 1;
  el.value = Math.max(0.5, v + delta * stepSize);
  sync();
  persist();
};

$('minus').addEventListener('click', () => bump(-1));
$('plus').addEventListener('click', () => bump(1));

all('.chip[data-sec]').forEach((c) =>
  c.addEventListener('click', () => {
    $('reloadInterval').value = c.dataset.sec;
    sync();
    persist();
  }));

all('.chip[data-day]').forEach((c) =>
  c.addEventListener('click', () => {
    const d = Number(c.dataset.day);
    days.has(d) ? days.delete(d) : days.add(d);
    sync();
  }));

function addKeyword(v) {
  const kw = (v || '').trim();
  if (!kw || keywords.includes(kw)) return;
  keywords.push(kw);
  renderKeywords();
  persist();
}

$('kwAdd').addEventListener('click', () => {
  addKeyword($('kwInput').value);
  $('kwInput').value = '';
});

$('kwInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  addKeyword($('kwInput').value);
  $('kwInput').value = '';
});

all('.chip.tpl').forEach((c) =>
  c.addEventListener('click', () => {
    seg.matchType = 'regex';
    addKeyword(c.dataset.tpl);
    sync();
  }));

$('kwClear').addEventListener('click', () => {
  keywords = [];
  renderKeywords();
  persist();
});

$('killAlarm').addEventListener('click', async () => {
  await send({ type: 'killAlarm' });
  banner('Alerts silenced.', 'good');
});

$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

/** Apply the options page's cosmetic preferences to this popup. */
function applyPrefs(p) {
  const root = document.documentElement;
  if (!p.theme || p.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', p.theme);
  root.setAttribute('data-density', p.density || 'comfortable');
  document.body.dataset.buttons = p.buttonsTop ? 'top' : 'bottom';

  // Focus mode hides only the advanced panels, never one that can trap you.
  const advanced = ['timer', 'tabs', 'rules'];
  all('.navb').forEach((b) =>
    b.classList.toggle('hidden', !!p.focusMode && advanced.includes(b.dataset.panel)));
  if (p.focusMode && advanced.includes(document.querySelector('.navb.on')?.dataset.panel)) {
    document.querySelector('.navb[data-panel="interval"]').click();
  }

  if (Array.isArray(p.presets) && p.presets.length) {
    const box = $('presets');
    box.textContent = '';
    for (const sec of p.presets) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.dataset.sec = sec;
      b.textContent = sec >= 3600 ? `${sec / 3600}h` : sec >= 60 ? `${sec / 60}m` : `${sec}s`;
      b.addEventListener('click', () => {
        $('reloadInterval').value = sec;
        sync();
        persist();
      });
      box.appendChild(b);
    }
  }
}

$('pick').addEventListener('click', async () => {
  const res = await send({ type: 'pick', forField: 'click' });
  if (!res?.ok) return banner(res?.error || 'Could not open the picker');
  window.close(); // the popup must close so the page can receive the click
});

$('pickScope').addEventListener('click', async () => {
  const res = await send({ type: 'pick', forField: 'monitorScope' });
  if (!res?.ok) return banner(res?.error || 'Could not open the picker');
  window.close();
});

$('test').addEventListener('click', async () => {
  const res = await send({ type: 'testClick', cfg: readForm() });
  banner(res?.ok ? 'Click sent.' : res?.error || 'Click failed', res?.ok ? 'good' : 'err');
});

$('testWatch').addEventListener('click', async () => {
  const res = await send({ type: 'testMonitor', cfg: readForm() });
  if (!res?.ok) return banner(res.error || 'Scan failed');
  const hits = res.data.hits;
  banner(hits.length ? `Present now: ${hits.join(', ')}` : 'No keywords present right now',
    hits.length ? 'good' : '');
});

$('testSound').addEventListener('click', async () => {
  const res = await send({ type: 'testAlert', cfg: readForm() });
  if (!res?.ok) banner(res?.error || 'Could not play the sound');
});

$('testHook').addEventListener('click', async () => {
  const res = await send({ type: 'testWebhook', url: $('webhookUrl').value });
  banner(res?.ok ? `Webhook replied ${res.data.status}` : res?.error || 'Webhook failed',
    res?.ok ? 'good' : 'err');
});

$('stopAll').addEventListener('click', async () => {
  await send({ type: 'stopAll' });
  loadTabs();
  refresh();
});

$('clearAlerts').addEventListener('click', async () => {
  await send({ type: 'clearAlerts' });
  loadTabs();
});

$('addRule').addEventListener('click', async () => {
  const pattern = $('rulePattern').value.trim();
  if (!pattern) return banner('Enter a URL pattern first');
  const schedule = $('schedOn').checked
    ? { enabled: true, days: [...days], from: $('schedFrom').value || '00:00',
        to: $('schedTo').value || '23:59' }
    : null;
  const res = await send({ type: 'addRule', pattern, cfg: readForm(), schedule });
  if (!res?.ok) return banner(res?.error || 'Could not add the rule');
  $('rulePattern').value = '';
  renderRules(res.data);
  banner(`Rule added for ${pattern}`, 'good');
});

$('pause').addEventListener('click', async () => {
  await send({ type: paused ? 'resume' : 'pause' });
  await refresh();
});

$('toggle').addEventListener('click', async () => {
  banner('');
  if (running) {
    await send({ type: 'stop' });
  } else {
    const res = await send({ type: 'start', cfg: readForm() });
    if (!res?.ok) return banner(res?.error || 'Could not start');
  }
  await refresh();
});

window.addEventListener('unload', () => clearInterval(ticker));

// --------------------------------------------------------------------- init

/** Custom sounds added on the settings page show up in the tone list here. */
async function loadCustomTones() {
  const { sounds = [] } = await chrome.storage.local.get('sounds');
  const sel = $('alertTone');
  [...sel.querySelectorAll('option[data-custom]')].forEach((o) => o.remove());
  for (const s of sounds) {
    const o = document.createElement('option');
    o.value = `custom:${s.id}`;
    o.textContent = s.name;
    o.dataset.custom = '1';
    sel.appendChild(o);
  }
}

(async function init() {
  const got = await chrome.storage.local.get('settings');
  applyPrefs(got.settings || {});
  await loadCustomTones(); // before the profile loads, so its tone can be selected

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  tabId = tab.id;

  try {
    const u = new URL(tab.url);
    $('host').textContent = u.host;
    $('rulePattern').placeholder = `${u.host}*`;
  } catch {
    $('host').textContent = 'unsupported page';
  }

  const prof = await send({ type: 'loadProfile' });
  if (prof?.ok) writeForm(prof.data);

  await refresh();
  ticker = setInterval(refresh, 500);
})();
