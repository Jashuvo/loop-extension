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
  'clickOnMatch', 'alarmOnCaptcha', 'alarmOnError',
];
const TEXTS = ['selector', 'monitorScope', 'stopAt', 'webhookUrl'];
const SEG_KEYS = [
  'intervalMode', 'stopMode', 'clickMode', 'clickTrigger',
  'monitorMode', 'matchType', 'matchSource', 'onDetect',
];

const MODE_NOTE = {
  found: 'Fires the moment it turns up.',
  lost: 'Fires when something that was there goes away.',
  changed: 'Fires on any change in the watched area — no text needed.',
};
const SCAN_NOTE = {
  text: 'Every text node, including hidden and scrolled-away content, plus same-origin frames.',
  visible: 'Only what is actually rendered on screen.',
  html: 'Raw markup, so attributes and hidden nodes count. Slower.',
};

let tabId = null;
let pageKey = '';
let running = false;
let paused = false;
let ticker = null;
let seg = {};
let keywords = [];
let loaded = false; // the form has been filled at least once

const send = (msg) => chrome.runtime.sendMessage({ tabId, ...msg });
const scope = () => ($('scopeSite').checked ? 'site' : 'page');
const plural = (n, w) =>
  `${n} ${w}${n === 1 ? '' : /(ch|sh|s|x|z)$/.test(w) ? 'es' : 's'}`;

function human(secs) {
  secs = Math.round(secs);
  if (secs <= 0) return 'now';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return [h && `${h}h`, m && `${m}m`, s && `${s}s`].filter(Boolean).join(' ');
}

const fmt = (ms) => (ms == null ? '—' : ms >= 60000
  ? `${Math.ceil(ms / 60000)}m` : `${Math.max(0, Math.round(ms / 1000))}s`);

// ------------------------------------------------------------ the interval

const DEFAULT_PRESETS = [5, 10, 30, 60, 300, 600, 1800];

/** Steps get coarser as the number grows: nobody nudges 1800s one second. */
function bump(delta) {
  const el = $('reloadInterval');
  const v = Number(el.value) || 0;
  const size = v >= 600 ? 60 : v >= 60 ? 10 : v >= 15 ? 5 : 1;
  el.value = Math.max(0.5, v + delta * size);
  sync();
  persist();
}

function renderPresets(list) {
  const box = $('presets');
  box.textContent = '';
  for (const sec of (list && list.length ? list : DEFAULT_PRESETS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip preset';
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
      sync();
      persist();
    });
    box.appendChild(b);
  });
}

/** Each card states what it will do, in words, so a glance is enough. */
function summarise() {
  const cs = (+$('customH').value) * 3600 + (+$('customM').value) * 60 + (+$('customS').value);
  $('sumReload').textContent = !$('reloadEnabled').checked ? 'off'
    : seg.intervalMode === 'random' ? `every ${$('reloadMin').value}–${$('reloadMax').value}s`
      : seg.intervalMode === 'custom' ? `every ${cs ? human(cs) : '—'}`
        : `every ${human(Number($('reloadInterval').value) || 0)}`;

  const one = keywords.length === 1;
  const verb = { found: one ? 'appears' : 'appear', lost: one ? 'goes' : 'go' }[seg.monitorMode];
  $('sumWatch').textContent = !$('monitorEnabled').checked ? 'off'
    : seg.monitorMode === 'changed' ? 'any change'
      : keywords.length
        ? `${one ? `“${keywords[0]}”` : `${keywords.length} phrases`} ${verb}`
        : 'nothing set';

  $('sumClick').textContent = !$('clickEnabled').checked ? 'off'
    : (seg.clickMode === 'selector' ? ($('selector').value || 'element')
      : `${$('x').value},${$('y').value}`)
      + (seg.clickTrigger === 'afterLoad' ? ' after each load'
        : ` every ${$('clickInterval').value}s`);

  const ds = (+$('stopAfterH').value) * 3600 + (+$('stopAfterM').value) * 60
    + (+$('stopAfterS').value);
  $('sumRun').textContent = {
    never: 'you stop it',
    count: `${$('maxReloads').value} reloads`,
    duration: ds ? human(ds) : 'a set time',
    datetime: 'a set time',
  }[seg.stopMode] || 'you stop it';

  $('scopeNote').textContent = $('scopeSite').checked ? 'the whole site' : 'this page only';
}

function sync() {
  for (const k of SEG_KEYS) {
    all(`[data-group="${k}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === seg[k]));
  }

  // A capability card opens only while its switch is on.
  all('.capbody[data-for]').forEach((el) =>
    el.classList.toggle('open', $(el.dataset.for).checked));

  $('heroRandom').classList.toggle('hidden', seg.intervalMode !== 'random');
  $('heroCustom').classList.toggle('hidden', seg.intervalMode !== 'custom');
  $('heroFixed').classList.toggle('hidden', seg.intervalMode === 'fixed');
  document.querySelector('.dial').classList.toggle('hidden', seg.intervalMode !== 'fixed');

  $('stopCount').classList.toggle('hidden', seg.stopMode !== 'count');
  $('stopDuration').classList.toggle('hidden', seg.stopMode !== 'duration');
  $('stopAtCard').classList.toggle('hidden', seg.stopMode !== 'datetime');

  $('coordsFields').classList.toggle('hidden', seg.clickMode !== 'coords');
  $('selectorFields').classList.toggle('hidden', seg.clickMode !== 'selector');
  $('clickIntervalRow').classList.toggle('hidden', seg.clickTrigger !== 'interval');
  $('clickDelayRow').classList.toggle('hidden', seg.clickTrigger !== 'afterLoad');

  $('kwEmpty').classList.toggle('hidden',
    keywords.length > 0 || seg.monitorMode === 'changed');
  $('kwChips').classList.toggle('hidden', seg.monitorMode === 'changed');
  $('modeNote').textContent = MODE_NOTE[seg.monitorMode] || '';
  $('scanNote').textContent = SCAN_NOTE[seg.matchSource] || '';
  $('soundRow').classList.toggle('hidden', !$('alertSound').checked);

  const lo = Math.min(+$('reloadMin').value, +$('reloadMax').value);
  const hi = Math.max(+$('reloadMin').value, +$('reloadMax').value);
  $('randomNote').textContent = seg.intervalMode === 'random'
    ? `Somewhere between ${lo}s and ${hi}s each time.` : '';
  const cs = (+$('customH').value) * 3600 + (+$('customM').value) * 60 + (+$('customS').value);
  $('customNote').textContent = seg.intervalMode === 'custom'
    ? (cs ? `Every ${human(cs)}.` : 'Set a duration above zero.') : '';

  const ds = (+$('stopAfterH').value) * 3600 + (+$('stopAfterM').value) * 60
    + (+$('stopAfterS').value);
  $('durNote').textContent = seg.stopMode === 'duration'
    ? (ds ? `Stops after ${human(ds)}.` : 'Set a duration above zero.') : '';
  $('atNote').textContent = seg.stopMode === 'datetime' && $('stopAt').value
    ? `Stops at ${new Date($('stopAt').value).toLocaleString()}.` : '';

  const iv = Number($('reloadInterval').value);
  all('.preset').forEach((c) => c.classList.toggle('on', Number(c.dataset.sec) === iv));
  summarise();
}

/** Save, and push the change straight into a job that is already running. */
const persist = () => {
  send({ type: running ? 'apply' : 'saveProfile', cfg: readForm(), scope: scope() });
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

  $('toggleLabel').textContent = running ? 'Stop' : 'Start';
  $('toggle').classList.toggle('running', running);
  $('pause').classList.toggle('hidden', !running);
  $('pause').title = paused ? 'Resume' : 'Pause';
  $('stats').classList.toggle('hidden', !running);

  if (running) {
    // Deliberately not rewriting the form here. Settings stay editable while a
    // job runs, and repainting every poll would fight whatever is being typed.
    if (!loaded && st.cfg) {
      writeForm(st.cfg);
      loaded = true;
    }
    $('statReloads').textContent = st.reloads;
    $('statClicks').textContent = st.clicks;
    $('statMatches').textContent = st.matches;
    const next = [st.nextReloadIn, st.nextClickIn, st.nextMonitorIn].filter((v) => v != null);
    $('statNext').textContent = paused ? '❙❙' : next.length ? fmt(Math.min(...next)) : '—';
    $('deadlineLeft').textContent = st.deadlineIn != null
      ? `${human(st.deadlineIn / 1000)} left` : 'no limit set';

    if (st.lastError) banner(st.lastError, 'err');
    else if (st.lastMatch) banner(`Matched: ${st.lastMatch}`, 'good');
  } else {
    $('deadlineLeft').textContent = 'not running';
    if (st.last?.reason) {
      const l = st.last;
      banner(`${l.reason} · ${plural(l.reloads, 'reload')}, ${plural(l.clicks, 'click')}, `
        + `${plural(l.matches || 0, 'match')}`, l.matches ? 'good' : '');
    }
  }
}

async function refresh() {
  const res = await send({ type: 'status' });
  if (res?.ok) paint(res.data);

  if ($('othersBody').classList.contains('open')) {
    loadOthers();
  } else {
    const jr = await send({ type: 'listJobs' });
    const ar = await send({ type: 'listAlerts' });
    $('jobCount').textContent = (jr?.data || []).length;
    $('alertCount').textContent = (ar?.data || []).length;
  }
}

// ------------------------------------------------------------- other tabs

function itemRow(t1, t2) {
  const d = document.createElement('div');
  d.className = 'item';
  const m = document.createElement('div');
  m.className = 'main';
  const a = document.createElement('div');
  a.className = 't1';
  a.textContent = t1;
  const b = document.createElement('div');
  b.className = 't2';
  b.textContent = t2;
  m.append(a, b);
  d.appendChild(m);
  return d;
}

function mini(label, title, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `mini ${cls || ''}`;
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', fn);
  return b;
}

async function loadOthers() {
  const jr = await send({ type: 'listJobs' });
  const list = jr?.data || [];
  $('jobCount').textContent = list.length;
  const box = $('jobList');
  box.textContent = '';
  for (const j of list) {
    const d = itemRow(j.host || `tab ${j.tabId}`,
      `${plural(j.reloads, 'reload')} · ${plural(j.matches, 'match')}`
      + (j.paused ? ' · paused' : ''));
    d.appendChild(mini(j.paused ? '▶' : '❙❙', j.paused ? 'Resume' : 'Pause', '', async () => {
      await chrome.runtime.sendMessage({ type: j.paused ? 'resume' : 'pause', tabId: j.tabId });
      loadOthers();
      refresh();
    }));
    d.appendChild(mini('✕', 'Stop', 'x', async () => {
      await chrome.runtime.sendMessage({ type: 'stop', tabId: j.tabId });
      loadOthers();
      refresh();
    }));
    box.appendChild(d);
  }

  const ar = await send({ type: 'listAlerts' });
  const alerts = ar?.data || [];
  $('alertCount').textContent = alerts.length;
  const abox = $('alertList');
  abox.textContent = '';
  for (const a of alerts) {
    const d = itemRow(a.match || a.mode,
      `${a.host} · ${new Date(a.at).toLocaleTimeString()}`);
    d.appendChild(mini('↗', 'Go to tab', '', () =>
      chrome.tabs.update(a.tabId, { active: true }).catch(() => {})));
    abox.appendChild(d);
  }
}

// ------------------------------------------------------------------- wiring

all('.seg').forEach((g) =>
  g.querySelectorAll('.segb').forEach((b) =>
    b.addEventListener('click', () => {
      seg[g.dataset.group] = b.dataset.v;
      sync();
      persist();
    })));

all('.more').forEach((m) =>
  m.addEventListener('click', () => {
    m.classList.toggle('open');
    $(m.dataset.more).classList.toggle('open');
  }));

all('input, select').forEach((el) =>
  el.addEventListener('change', () => {
    sync();
    if (el.id !== 'kwInput') persist();
  }));

$('minus').addEventListener('click', () => bump(-1));
$('plus').addEventListener('click', () => bump(1));
$('reloadInterval').addEventListener('input', sync);

function addKeyword(v) {
  const kw = (v || '').trim();
  if (!kw || keywords.includes(kw)) return;
  keywords.push(kw);
  renderKeywords();
  sync();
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

$('kwClear').addEventListener('click', () => {
  keywords = [];
  renderKeywords();
  sync();
  persist();
});

$('othersBtn').addEventListener('click', () => {
  if ($('othersBody').classList.toggle('open')) loadOthers();
});
$('alertsBtn').addEventListener('click', () => $('othersBtn').click());

$('killAlarm').addEventListener('click', async () => {
  await send({ type: 'killAlarm' });
  banner('Alerts silenced.', 'good');
});

$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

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
  banner(hits.length ? `On the page now: ${hits.join(', ')}` : 'Not on the page right now',
    hits.length ? 'good' : '');
});

$('testSound').addEventListener('click', async () => {
  const res = await send({ type: 'testAlert', cfg: readForm() });
  if (!res?.ok) banner(res?.error || 'Could not play the sound');
});

$('testHook').addEventListener('click', async () => {
  const res = await send({ type: 'testWebhook', url: $('webhookUrl').value });
  banner(res?.ok ? `Endpoint replied ${res.data.status}` : res?.error || 'Webhook failed',
    res?.ok ? 'good' : 'err');
});

$('stopAll').addEventListener('click', async () => {
  await send({ type: 'stopAll' });
  loadOthers();
  refresh();
});

$('clearAlerts').addEventListener('click', async () => {
  await send({ type: 'clearAlerts' });
  loadOthers();
});

$('autoStartThis').addEventListener('change', async () => {
  if (!pageKey) return;
  const { settings = {} } = await chrome.storage.local.get('settings');
  const list = new Set(settings.autoStartUrls || []);
  if ($('autoStartThis').checked) list.add(pageKey);
  else list.delete(pageKey);
  await chrome.storage.local.set({
    settings: { ...settings, autoStartUrls: [...list], refreshOnUrlOpen: true },
  });
  if ($('autoStartThis').checked) {
    const r = await send({ type: 'autoStartNow' });
    banner(r?.ok ? 'Autostart on — running now.'
      : r?.error || 'Autostart saved; this tab could not start.', r?.ok ? 'good' : 'err');
    await refresh();
  } else {
    banner('Autostart off for this page.', 'good');
  }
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
    const res = await send({ type: 'start', cfg: readForm(), scope: scope() });
    if (!res?.ok) return banner(res?.error || 'Could not start');
  }
  await refresh();
});

window.addEventListener('unload', () => clearInterval(ticker));

// --------------------------------------------------------------------- init

function applyPrefs(p) {
  const root = document.documentElement;
  if (!p.theme || p.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', p.theme);
  root.setAttribute('data-density', p.density || 'comfortable');
  document.body.dataset.buttons = p.buttonsTop ? 'top' : 'bottom';
}

async function loadCustomTones() {
  const { sounds = [] } = await chrome.storage.local.get('sounds');
  const sel = $('alertTone');
  sel.textContent = '';
  for (const [v, label] of [['chime', 'Chime'], ['alarm', 'Alarm'],
    ['ping', 'Ping'], ['buzz', 'Buzz']]) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = label;
    sel.appendChild(o);
  }
  for (const s of sounds) {
    const o = document.createElement('option');
    o.value = `custom:${s.id}`;
    o.textContent = s.name;
    sel.appendChild(o);
  }
}

(async function init() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  applyPrefs(settings);
  renderPresets(settings.presets);
  await loadCustomTones();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  tabId = tab.id;

  try {
    const u = new URL(tab.url);
    $('host').textContent = u.host + u.pathname;
    pageKey = u.origin + u.pathname;
    $('autoStartThis').checked = (settings.autoStartUrls || []).includes(pageKey);
  } catch {
    $('host').textContent = 'unsupported page';
  }
  $('ver').textContent = `v${chrome.runtime.getManifest().version}`;

  const sc = await send({ type: 'profileScope' });
  $('scopeSite').checked = sc?.data?.scope === 'site';

  const prof = await send({ type: 'loadProfile' });
  if (prof?.ok) {
    writeForm(prof.data);
    loaded = true;
  }

  await refresh();
  ticker = setInterval(refresh, 700);
})();
