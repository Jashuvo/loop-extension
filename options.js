'use strict';

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];

/** Mirrors PREF_DEFAULTS in background.js — keep the two in step. */
const DEFAULTS = {
  theme: 'system',
  density: 'comfortable',
  focusMode: false,
  badgeCountdown: true,
  defaultTone: 'chime',
  defaultVolume: 100,
  defaultInterval: 30,
  defaultJitter: 0,
  defaultBypass: false,
  defaultVisualTimer: false,
  defaultTimerPosition: 'bottomRight',
  defaultSoundLength: 'once',
  defaultSoundSeconds: 30,
  defaultSoundUrl: '',
  defaultStopMode: 'never',
  defaultMonitorMode: 'found',
  defaultMonitorInterval: 5,
  defaultMatchType: 'text',
  defaultMatchSource: 'text',
  defaultSkipRepeat: false,
  defaultNotify: true,
  defaultSound: true,
  defaultFocus: false,
  defaultHighlight: true,
  defaultStopOnMatch: true,
  defaultOnDetect: 'stop',
  defaultAlarmCaptcha: false,
  defaultAlarmError: false,
  presets: [5, 10, 30, 60, 300, 600, 1800],
  autoStartUrls: [],
  webhooks: [],
  refreshOnUrlOpen: true,
  refreshOnRestart: false,
};

const BOOLS = [
  'focusMode', 'badgeCountdown', 'defaultBypass',
  'defaultVisualTimer', 'defaultSkipRepeat', 'defaultStopOnMatch',
  'defaultNotify', 'defaultSound', 'defaultFocus', 'defaultHighlight',
  'refreshOnUrlOpen', 'refreshOnRestart',
];
const NUMS = ['defaultInterval', 'defaultJitter', 'defaultVolume',
  'defaultSoundSeconds'];
const SEGS = [
  'theme', 'density', 'defaultStopMode', 'defaultMonitorMode',
  'defaultMatchType', 'defaultMatchSource', 'defaultSoundLength',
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

let writing = false;

async function persist() {
  writing = true;
  await chrome.storage.local.set({ settings: prefs });
  writing = false;
  applyChrome();
  flashSaved();
}

/**
 * The popup writes to the same `settings` object — its Autostart toggle adds a
 * URL to the very list this page edits. Without this, an options tab left open
 * holds a stale copy and the next save here silently deletes that URL.
 */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings || writing) return;
  if (document.activeElement && document.activeElement !== document.body) return;
  prefs = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
  paint();
});

// ------------------------------------------------------------------- form

function paint() {
  for (const id of BOOLS) $(id).checked = !!prefs[id];
  for (const id of NUMS) $(id).value = prefs[id];
  $('defaultTone').value = prefs.defaultTone;
  $('defaultSoundUrl').value = prefs.defaultSoundUrl || '';
  $('soundUrlRow').classList.toggle('hidden', prefs.defaultTone !== 'url');
  $('volLabel').textContent = `${prefs.defaultVolume}%`;
  $('presets').value = (prefs.presets || []).join(', ');
  $('autoStartUrls').value = (prefs.autoStartUrls || []).join('\n');
  for (const k of SEGS) {
    all(`[data-group="${k}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === prefs[k]));
  }
  // "Play for N seconds" is the only length that needs a number beside it.
  $('soundSecsRow').classList.toggle('hidden', prefs.defaultSoundLength !== 'seconds');
  $('lengthNote').textContent = {
    once: 'The tone plays once and stops.',
    seconds: 'The tone repeats for the number of seconds above.',
    until: 'The tone repeats until the desktop notification is clicked or '
         + 'closed — so leave notifications switched on.',
  }[prefs.defaultSoundLength] || '';
  applyChrome();
}

function read() {
  for (const id of BOOLS) prefs[id] = $(id).checked;
  for (const id of NUMS) prefs[id] = Number($(id).value);
  prefs.defaultTone = $('defaultTone').value;
  prefs.defaultSoundUrl = $('defaultSoundUrl').value.trim();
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

// Chrome gives an extension ~10 MB of local storage; these caps keep the
// audio well inside it with room for profiles and rules.
const SOUND_MAX_BYTES = 1024 * 1024;
const SOUND_MAX_COUNT = 5;

const getSounds = async () => (await chrome.storage.local.get('sounds')).sounds || [];

async function loadSounds() {
  const sounds = await getSounds();
  const box = $('soundList');
  box.textContent = '';

  for (const s of sounds) {
    const row = itemRow(s.name, `${Math.round(s.bytes / 1024)} KB`, false);
    row.append(
      miniBtn('▶', 'Play', '', () =>
        send({
          type: 'testAlert',
          cfg: {
            alertTone: `custom:${s.id}`,
            alertVolume: Number($('defaultVolume').value) / 100,
            alertRepeat: 1,
          },
        }).then((r) => {
          if (!r?.ok) $('soundNote').textContent = r?.error || 'Could not play that.';
        })),
      miniBtn('✕', 'Delete', 'x', async () => {
        const left = (await getSounds()).filter((x) => x.id !== s.id);
        await chrome.storage.local.set({ sounds: left });
        // Anything still pointing at the deleted sound falls back to a tone.
        if (prefs.defaultTone === `custom:${s.id}`) {
          prefs.defaultTone = 'chime';
          await persist();
        }
        await Promise.all([loadSounds(), refreshToneOptions()]);
        flashSaved();
      }),
    );
    box.appendChild(row);
  }
  $('addSound').disabled = sounds.length >= SOUND_MAX_COUNT;
}

/** Keep the tone <select> in step with whatever custom sounds exist. */
async function refreshToneOptions() {
  const sel = $('defaultTone');
  const current = prefs.defaultTone;
  [...sel.querySelectorAll('option[data-custom]')].forEach((o) => o.remove());
  for (const s of await getSounds()) {
    const o = document.createElement('option');
    o.value = `custom:${s.id}`;
    o.textContent = s.name;
    o.dataset.custom = '1';
    sel.appendChild(o);
  }
  sel.value = [...sel.options].some((o) => o.value === current) ? current : 'chime';
}

async function addSound(file) {
  const note = $('soundNote');
  if (file.size > SOUND_MAX_BYTES) {
    note.textContent = `Too large: ${Math.round(file.size / 1024)} KB, limit is 1 MB.`;
    return;
  }
  const sounds = await getSounds();
  if (sounds.length >= SOUND_MAX_COUNT) {
    note.textContent = `Already holding ${SOUND_MAX_COUNT} sounds — delete one first.`;
    return;
  }

  const data = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('could not read that file'));
    r.readAsDataURL(file);
  });

  const entry = {
    id: `s${Date.now()}`,
    name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Custom',
    bytes: file.size,
    data,
  };

  try {
    await chrome.storage.local.set({ sounds: [...sounds, entry] });
  } catch (e) {
    note.textContent = `Could not save: ${e.message}`;
    return;
  }
  await Promise.all([loadSounds(), refreshToneOptions()]);
  note.textContent = `Added ${entry.name}.`;
  flashSaved();
}

/** Named webhooks, each independently switchable and testable. */
function renderWebhooks() {
  const box = $('hookList');
  box.textContent = '';
  (prefs.webhooks || []).forEach((h, i) => {
    const row = itemRow(h.name || 'Webhook', h.url || '', true);

    const sw = document.createElement('label');
    sw.className = 'sw';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = h.enabled !== false;
    cb.addEventListener('change', () => {
      prefs.webhooks[i].enabled = cb.checked;
      persist();
    });
    sw.append(cb, document.createElement('span'));

    row.append(
      sw,
      miniBtn('↗', 'Send a test', '', async () => {
        const r = await send({ type: 'testWebhook', url: h.url });
        $('hookNote').textContent = r?.ok
          ? `${h.name}: endpoint replied ${r.data.status}`
          : `${h.name}: ${r?.error || 'failed'}`;
      }),
      miniBtn('✎', 'Edit', '', () => {
        $('hookName').value = h.name || '';
        $('hookUrl').value = h.url || '';
        editing = i;
        $('hookAdd').textContent = 'Save changes';
      }),
      miniBtn('✕', 'Delete', 'x', () => {
        prefs.webhooks.splice(i, 1);
        renderWebhooks();
        persist();
      }),
    );
    box.appendChild(row);
  });
}

let editing = -1;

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
    if (b.dataset.sec === 'notify') { loadSounds(); renderWebhooks(); }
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

$('playTone').addEventListener('click', async () => {
  const note = $('soundNote');
  const res = await send({
    type: 'testAlert',
    cfg: {
      alertTone: $('defaultTone').value,
      soundUrl: $('defaultSoundUrl').value.trim(),
      alertVolume: Number($('defaultVolume').value) / 100,
      alertRepeat: 1,
      soundLength: 'once',
    },
  });
  note.textContent = res?.ok ? '' : (res?.error || 'Could not play that sound');
});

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

$('addSound').addEventListener('click', () => $('soundFile').click());
$('soundFile').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) addSound(f);
});

$('hookAdd').addEventListener('click', () => {
  const name = $('hookName').value.trim() || 'Webhook';
  const url = $('hookUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) {
    $('hookNote').textContent = 'Enter a full http(s) URL.';
    return;
  }
  prefs.webhooks = prefs.webhooks || [];
  if (editing >= 0) prefs.webhooks[editing] = { ...prefs.webhooks[editing], name, url };
  else prefs.webhooks.push({ name, url, enabled: true });
  editing = -1;
  $('hookAdd').textContent = 'Add webhook';
  $('hookName').value = '';
  $('hookUrl').value = '';
  renderWebhooks();
  persist();
  $('hookNote').textContent = 'Saved.';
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
  await refreshToneOptions();
  paint();
  await Promise.all([loadRules(), loadSites(), loadSounds()]);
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
  await refreshToneOptions();   // before paint, so the saved tone can be selected
  paint();
  renderWebhooks();
  await Promise.all([loadRules(), loadSites(), loadCommands(), loadSounds()]);
})();
