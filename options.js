'use strict';

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];

/** Mirrors PREF_DEFAULTS in background.js — keep the two in step. */
const DEFAULTS = {
  theme: 'system',
  density: 'comfortable',
  buttonsTop: false,
  focusMode: false,
  badgeCountdown: true,
  defaultTone: 'chime',
  defaultVolume: 50,
  defaultInterval: 30,
  defaultJitter: 0,
  defaultBypass: false,
  defaultVisualTimer: false,
  defaultStopMode: 'never',
  defaultMonitorMode: 'found',
  defaultMatchType: 'text',
  defaultMatchSource: 'visible',
  defaultSkipRepeat: true,
  defaultNotify: true,
  defaultSound: true,
  defaultFocus: false,
  defaultHighlight: true,
  defaultStopOnMatch: true,
  presets: [5, 10, 30, 60, 300, 600, 1800],
  autoStartUrls: [],
  refreshOnUrlOpen: true,
  refreshOnRestart: false,
};

const BOOLS = [
  'buttonsTop', 'focusMode', 'badgeCountdown', 'defaultBypass',
  'defaultVisualTimer', 'defaultSkipRepeat', 'defaultStopOnMatch',
  'defaultNotify', 'defaultSound', 'defaultFocus', 'defaultHighlight',
  'refreshOnUrlOpen', 'refreshOnRestart',
];
const NUMS = ['defaultInterval', 'defaultJitter', 'defaultVolume'];
const SEGS = [
  'theme', 'density', 'defaultStopMode', 'defaultMonitorMode',
  'defaultMatchType', 'defaultMatchSource',
];

let prefs = { ...DEFAULTS };
let savedTimer = null;

const send = (msg) => chrome.runtime.sendMessage(msg);

// ---------------------------------------------------------------- theming

/** An explicit choice writes data-theme; "system" removes it so the
    prefers-color-scheme rules take over again. */
function applyChrome() {
  const root = document.documentElement;
  if (prefs.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', prefs.theme);
  root.setAttribute('data-density', prefs.density || 'comfortable');
}

function flashSaved() {
  $('saved').classList.remove('hidden');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => $('saved').classList.add('hidden'), 1300);
}

async function persist() {
  await chrome.storage.local.set({ settings: prefs });
  applyChrome();
  flashSaved();
}

// ------------------------------------------------------------------- form

function paint() {
  for (const id of BOOLS) $(id).checked = !!prefs[id];
  for (const id of NUMS) $(id).value = prefs[id];
  $('defaultTone').value = prefs.defaultTone;
  $('volLabel').textContent = `${prefs.defaultVolume}%`;
  $('presets').value = (prefs.presets || []).join(', ');
  $('autoStartUrls').value = (prefs.autoStartUrls || []).join('\n');
  for (const k of SEGS) {
    all(`[data-group="${k}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === prefs[k]));
  }
  applyChrome();
}

function read() {
  for (const id of BOOLS) prefs[id] = $(id).checked;
  for (const id of NUMS) prefs[id] = Number($(id).value);
  prefs.defaultTone = $('defaultTone').value;
  prefs.presets = $('presets').value
    .split(',').map((s) => Number(s.trim())).filter((n) => n > 0).slice(0, 10);
  prefs.autoStartUrls = $('autoStartUrls').value
    .split('\n').map((s) => s.trim()).filter(Boolean);
}

// ------------------------------------------------------------------ lists

function itemRow(t1, t2, mono) {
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

function miniBtn(label, title, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `mini ${cls || ''}`;
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', fn);
  return b;
}

async function loadRules() {
  const res = await send({ type: 'getRules' });
  const box = $('ruleList');
  box.textContent = '';
  for (const r of (res?.data || [])) {
    const what = [
      r.cfg.reloadEnabled && 'reload',
      r.cfg.clickEnabled && 'click',
      r.cfg.monitorEnabled && 'watch',
    ].filter(Boolean).join(' + ') || 'nothing';
    const when = r.schedule?.enabled
      ? ` · ${(r.schedule.days || []).length ? 'selected days' : 'every day'} `
        + `${r.schedule.from}–${r.schedule.to}`
      : '';

    const row = itemRow(r.pattern, what + when, true);
    const sw = document.createElement('label');
    sw.className = 'sw';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = r.enabled !== false;
    cb.addEventListener('change', async () => {
      await send({ type: 'updateRule', id: r.id, patch: { enabled: cb.checked } });
      flashSaved();
      loadRules();
    });
    sw.append(cb, document.createElement('span'));
    row.append(sw, miniBtn('✕', 'Delete rule', 'x', async () => {
      await send({ type: 'deleteRule', id: r.id });
      flashSaved();
      loadRules();
    }));
    box.appendChild(row);
  }
}

async function loadSites() {
  const store = await chrome.storage.local.get(null);
  const box = $('siteList');
  box.textContent = '';
  for (const [key, cfg] of Object.entries(store)) {
    if (!key.startsWith('profile:')) continue;
    const origin = key.slice(8);
    const what = [
      cfg.reloadEnabled && `reload ${cfg.reloadInterval}s`,
      cfg.clickEnabled && 'click',
      cfg.monitorEnabled && `watch ${(cfg.keywords || []).length} keyword(s)`,
    ].filter(Boolean).join(' · ') || 'no actions enabled';

    const row = itemRow(origin, what, true);
    row.appendChild(miniBtn('✕', 'Forget this site', 'x', async () => {
      await chrome.storage.local.remove(key);
      flashSaved();
      loadSites();
    }));
    box.appendChild(row);
  }
}

async function loadCommands() {
  const box = $('cmdList');
  box.textContent = '';
  const cmds = await chrome.commands.getAll();
  for (const c of cmds) {
    if (!c.name || c.name === '_execute_action') continue;
    const row = itemRow(c.description || c.name, c.name, false);
    const k = document.createElement('span');
    k.className = 'kbd';
    k.textContent = c.shortcut || 'unassigned';
    row.appendChild(k);
    box.appendChild(row);
  }
}

// ------------------------------------------------------------------- data

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportAll() {
  const store = await chrome.storage.local.get(null);
  download(`loop-settings-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(store, null, 2), 'application/json');
  $('dataNote').textContent = 'Exported.';
}

async function importAll(file) {
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('that file is not a settings export');
    }
    await chrome.storage.local.set(parsed);
    prefs = { ...DEFAULTS, ...(parsed.settings || {}) };
    paint();
    await Promise.all([loadRules(), loadSites()]);
    $('dataNote').textContent = 'Imported.';
    flashSaved();
  } catch (e) {
    $('dataNote').textContent = `Import failed: ${e.message}`;
  }
}

// ------------------------------------------------------------------ wiring

all('.sideb').forEach((b) =>
  b.addEventListener('click', () => {
    all('.sideb').forEach((x) => x.classList.toggle('on', x === b));
    all('.osec').forEach((s) =>
      s.classList.toggle('hidden', s.dataset.sec !== b.dataset.sec));
    if (b.dataset.sec === 'hotkeys') loadCommands();
    if (b.dataset.sec === 'sites') loadSites();
    if (b.dataset.sec === 'autostart') loadRules();
  }));

all('.seg .segb').forEach((b) =>
  b.addEventListener('click', () => {
    prefs[b.closest('.seg').dataset.group] = b.dataset.v;
    paint();
    persist();
  }));

all('input, select, textarea').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.type === 'file') return;
    read();
    paint();
    persist();
  }));

$('defaultVolume').addEventListener('input', () => {
  $('volLabel').textContent = `${$('defaultVolume').value}%`;
});

$('presetsReset').addEventListener('click', () => {
  prefs.presets = [...DEFAULTS.presets];
  paint();
  persist();
});

$('playTone').addEventListener('click', () =>
  send({
    type: 'testAlert',
    cfg: {
      alertTone: $('defaultTone').value,
      alertVolume: Number($('defaultVolume').value) / 100,
      alertRepeat: 1,
    },
  }));

$('exportUrls').addEventListener('click', () => {
  download('loop-autostart-urls.txt', (prefs.autoStartUrls || []).join('\n'), 'text/plain');
  $('urlNote').textContent = 'Exported.';
});

$('importUrls').addEventListener('click', () => $('importUrlsFile').click());
$('importUrlsFile').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  const lines = (await f.text()).split('\n').map((s) => s.trim()).filter(Boolean);
  // Merge rather than replace: importing a list should not silently drop
  // whatever was already there.
  prefs.autoStartUrls = [...new Set([...(prefs.autoStartUrls || []), ...lines])];
  paint();
  await persist();
  $('urlNote').textContent = `Imported ${lines.length}, ${prefs.autoStartUrls.length} total.`;
});

$('openShortcuts').addEventListener('click', () =>
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

$('export').addEventListener('click', exportAll);
$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) importAll(f);
});

$('reset').addEventListener('click', async () => {
  if (!confirm('Delete every saved site, rule and preference? This cannot be undone.')) return;
  await chrome.storage.local.clear();
  prefs = { ...DEFAULTS };
  paint();
  await Promise.all([loadRules(), loadSites()]);
  $('dataNote').textContent = 'Everything reset.';
});

$('support').addEventListener('click', (e) => {
  e.preventDefault();
  const m = chrome.runtime.getManifest();
  chrome.tabs.create({
    url: 'mailto:jubayedsr@gmail.com'
      + `?subject=${encodeURIComponent(`Loop ${m.version} — support`)}`,
  });
});

// --------------------------------------------------------------------- init

(async function init() {
  const m = chrome.runtime.getManifest();
  $('ver').textContent = m.version;
  $('aboutName').textContent = m.short_name || 'Loop';
  $('aboutVer').textContent = `${m.name} · version ${m.version}`;

  const got = await chrome.storage.local.get('settings');
  prefs = { ...DEFAULTS, ...(got.settings || {}) };
  paint();
  await Promise.all([loadRules(), loadSites(), loadCommands()]);
})();
