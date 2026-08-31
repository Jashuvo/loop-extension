'use strict';

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];

// See the identical listener in popup.js: Chrome changes a number input's
// value on wheel scroll, which on a page as long as this one means scrolling
// past any of the many numeric fields nudges it instead.
document.addEventListener('wheel', (e) => {
  if (e.target.matches?.('input[type="number"]')) e.preventDefault();
}, { passive: false, capture: true });

/** Mirrors PREF_DEFAULTS in background.js — keep the two in step. */
const DEFAULTS = {
  theme: 'system',
  density: 'comfortable',
  focusMode: false,
  uiLanguage: 'auto',
  badgeCountdown: true,
  defaultTone: 'chime',
  defaultVolume: 100,
  defaultInterval: 30,
  defaultJitter: 0,
  defaultBypass: false,
  defaultKeepAwake: false,
  defaultVisualTimer: false,
  defaultTimerPosition: 'bottomRight',
  defaultSoundLength: 'once',
  defaultSoundSeconds: 30,
  defaultSoundUrl: '',
  defaultScrollRestore: true,
  defaultUrlMode: 'follow',
  defaultInteractionAction: 'off',
  defaultInteractionDelay: 0,
  defaultIgnoreInputs: true,
  defaultStopMode: 'never',
  defaultMonitorMode: 'found',
  defaultMonitorInterval: 0,
  defaultMatchType: 'text',
  defaultMatchSource: 'text',
  defaultSkipRepeat: false,
  defaultAlertOnFirstScan: false,
  defaultScanBeforeReload: true,
  defaultAfterLoadScanDelay: 0,
  defaultMatchLogic: 'any',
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
  keywordTemplates: [],
  refreshOnUrlOpen: true,
  refreshOnRestart: false,
  keepAutoStartOpen: false,
  syncSettings: false,
};

const BOOLS = [
  'focusMode', 'badgeCountdown', 'defaultBypass', 'defaultKeepAwake',
  'defaultVisualTimer', 'defaultSkipRepeat', 'defaultAlertOnFirstScan', 'defaultScanBeforeReload', 'defaultStopOnMatch',
  'defaultNotify', 'defaultSound', 'defaultFocus', 'defaultHighlight',
  'refreshOnUrlOpen', 'refreshOnRestart', 'keepAutoStartOpen', 'syncSettings',
  'defaultScrollRestore', 'defaultIgnoreInputs',
];
const NUMS = ['defaultInterval', 'defaultJitter', 'defaultVolume',
  'defaultSoundSeconds', 'defaultInteractionDelay', 'defaultAfterLoadScanDelay'];
const SEGS = [
  'theme', 'density', 'defaultStopMode', 'defaultMonitorMode',
  'defaultMatchType', 'defaultMatchSource', 'defaultSoundLength',
  'defaultUrlMode', 'defaultInteractionAction', 'defaultMatchLogic',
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
  $('uiLanguage').value = prefs.uiLanguage || 'auto';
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
    once: t('settingsLengthNoteOnce', 'The tone plays once and stops.'),
    seconds: t('settingsLengthNoteSeconds', 'The tone repeats for the number of seconds above.'),
    until: t('settingsLengthNoteUntil', 'The tone repeats until the desktop notification is clicked or '
         + 'closed — so leave notifications switched on.'),
  }[prefs.defaultSoundLength] || '';
  // Only "restart" waits, so only "restart" needs the delay beside it.
  $('interactDelayRow').classList.toggle(
    'hidden', prefs.defaultInteractionAction !== 'restart');
  applyChrome();
}

function read() {
  for (const id of BOOLS) prefs[id] = $(id).checked;
  for (const id of NUMS) prefs[id] = Number($(id).value);
  prefs.defaultTone = $('defaultTone').value;
  prefs.uiLanguage = $('uiLanguage').value;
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
      r.cfg.reloadEnabled && t('settingsRuleReload', 'reload'),
      r.cfg.clickEnabled && t('settingsRuleClick', 'click'),
      r.cfg.monitorEnabled && t('settingsRuleWatch', 'watch'),
    ].filter(Boolean).join(' + ') || t('settingsRuleNothing', 'nothing');
    const when = r.schedule?.enabled
      ? ` · ${(r.schedule.days || []).length ? t('settingsRuleSelectedDays', 'selected days') : t('settingsRuleEveryDay', 'every day')} `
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

const AUTO_LABEL = () => ({
  started: [t('settingsAutoStarted', 'started'), ''],
  skipped: [t('settingsAutoSkipped', 'not started'), 'x'],
  off: [t('settingsAutoOff', 'switched off'), 'x'],
  'no match': [t('settingsAutoNoMatch', 'no match'), 'x'],
  failed: [t('settingsAutoFailed', 'could not start'), 'x'],
});

async function loadAutoLog() {
  const res = await send({ type: 'autoStartLog' });
  const box = $('autoLog');
  box.textContent = '';
  const rows = res?.data || [];
  if (!rows.length) {
    const d = document.createElement('div');
    d.className = 'note';
    d.textContent = t('settingsAutoLogEmpty', 'Nothing checked yet. Open a page you expect to start by itself.');
    box.appendChild(d);
    return;
  }
  const labels = AUTO_LABEL();
  for (const r of rows) {
    const [label, cls] = labels[r.outcome] || [r.outcome, ''];
    const when = new Date(r.at).toLocaleTimeString();
    const row = itemRow(r.url, `${when} · ${label}${r.detail ? ` — ${r.detail}` : ''}`, true);
    const tag = document.createElement('span');
    tag.className = `pill ${cls === 'x' ? 'warn' : ''}`;
    tag.textContent = label;
    row.appendChild(tag);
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
      cfg.reloadEnabled && t('settingsSiteReload', 'reload {sec}s', { sec: cfg.reloadInterval }),
      cfg.clickEnabled && t('settingsRuleClick', 'click'),
      cfg.monitorEnabled && t('settingsSiteWatch', 'watch {n} keyword(s)', { n: (cfg.keywords || []).length }),
    ].filter(Boolean).join(' · ') || t('settingsSiteNoActions', 'no actions enabled');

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
          if (!r?.ok) $('soundNote').textContent = r?.error || t('settingsCouldNotPlay', 'Could not play that.');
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
    note.textContent = t('settingsSoundTooLarge', 'Too large: {size} KB, limit is 1 MB.', { size: Math.round(file.size / 1024) });
    return;
  }
  const sounds = await getSounds();
  if (sounds.length >= SOUND_MAX_COUNT) {
    note.textContent = t('settingsSoundLimitReached', 'Already holding {n} sounds — delete one first.', { n: SOUND_MAX_COUNT });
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
    note.textContent = t('settingsCouldNotSave', 'Could not save: {msg}', { msg: e.message });
    return;
  }
  await Promise.all([loadSounds(), refreshToneOptions()]);
  note.textContent = t('settingsSoundAdded', 'Added {name}.', { name: entry.name });
  flashSaved();
}

/** Index of the webhook currently being edited, or -1 when adding a new one. */
let editing = -1;

/** Named webhooks, each independently switchable, testable and editable. */
const HOOK_KINDS = [
  [/api\.telegram\.org/i, 'Telegram'],
  [/discord(app)?\.com\/api\/webhooks/i, 'Discord'],
  [/hooks\.slack\.com/i, 'Slack'],
  [/ntfy\.sh/i, 'ntfy'],
  [/hook\.(eu\d+|us\d+)?\.?make\.com/i, 'Make'],
  [/hooks\.zapier\.com/i, 'Zapier'],
  [/maker\.ifttt\.com/i, 'IFTTT'],
];

/** Name the service from its URL, the way the reference tool labels a row. */
function hookKind(url) {
  for (const [re, label] of HOOK_KINDS) if (re.test(url || '')) return label;
  return t('settingsHookCustomUrl', 'Custom URL');
}

function iconBtn(paths, title, cls, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `hookb ${cls || ''}`;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" `
    + `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  b.addEventListener('click', fn);
  return b;
}

const PENCIL = '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>';
const TRASH = '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/>';
const GLOBE = '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18'
  + 'M12 3a15 15 0 0 0 0 18"/>';

function renderWebhooks() {
  const box = $('hookList');
  box.textContent = '';
  const hooks = prefs.webhooks || [];

  if (!hooks.length) {
    const empty = document.createElement('div');
    empty.className = 'hookempty';
    empty.textContent = t('settingsNoWebhooksYet', 'No webhooks yet. Add one below to get a POST on every match.');
    box.appendChild(empty);
    return;
  }

  hooks.forEach((h, i) => {
    const row = document.createElement('div');
    row.className = 'hookrow';

    const main = document.createElement('div');
    main.className = 'hookmain';
    const name = document.createElement('div');
    name.className = 'hookname';
    name.textContent = h.name || t('settingsWebhookDefault', 'Webhook');
    const meta = document.createElement('div');
    meta.className = 'hookmeta';
    meta.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" `
      + `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLOBE}</svg>`;
    const kind = document.createElement('b');
    kind.textContent = hookKind(h.url);
    const url = document.createElement('code');
    url.textContent = h.url || '';
    meta.append(kind, document.createTextNode(' · '), url);
    main.append(name, meta);

    const acts = document.createElement('div');
    acts.className = 'hookacts';

    const sw = document.createElement('label');
    sw.className = 'sw sm';
    sw.title = 'Enabled';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = h.enabled !== false;
    cb.addEventListener('change', () => {
      prefs.webhooks[i].enabled = cb.checked;
      persist();
    });
    sw.append(cb, document.createElement('span'));

    const test = document.createElement('button');
    test.type = 'button';
    test.className = 'hookb text';
    test.textContent = t('settingsHookTest', 'Test');
    test.addEventListener('click', async () => {
      test.disabled = true;
      test.textContent = t('settingsHookTesting', '…');
      const r = await send({ type: 'testWebhook', url: h.url });
      test.disabled = false;
      test.textContent = t('settingsHookTest', 'Test');
      $('hookNote').textContent = r?.ok
        ? t('settingsHookEndpointReplied', '{name}: endpoint replied {status}', { name: h.name, status: r.data.status })
        : t('settingsHookFailed', '{name}: {msg}', { name: h.name, msg: r?.error || t('settingsHookFailedGeneric', 'failed') });
    });

    acts.append(
      sw,
      test,
      iconBtn(PENCIL, 'Edit', '', () => {
        $('hookName').value = h.name || '';
        $('hookUrl').value = h.url || '';
        editing = i;
        $('hookAddLabel').textContent = t('settingsHookSaveChanges', 'Save changes');
        $('hookCancel').classList.remove('hidden');
        $('hookName').focus();
      }),
      iconBtn(TRASH, 'Delete', 'danger', () => {
        prefs.webhooks.splice(i, 1);
        if (editing === i) resetHookForm();
        renderWebhooks();
        persist();
      }),
    );

    row.append(main, acts);
    box.appendChild(row);
  });
}

function resetHookForm() {
  editing = -1;
  $('hookName').value = '';
  $('hookUrl').value = '';
  $('hookAddLabel').textContent = t('settingsAddWebhook', 'Add webhook');
  $('hookCancel').classList.add('hidden');
}

/* Every other row on this page carries a mark and a sentence; these carried a
   command id, which is our name for the thing, not the user's. */
const CMD_ICON = {
  'toggle-job': '<path d="M7 4l12 8-12 8z"/>',
  'pause-job': '<path d="M9 5v14M15 5v14"/>',
  'silence-alerts': '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h13"/>'
    + '<path d="M10.3 21a2 2 0 0 0 3.4 0"/><path d="M3 3l18 18"/>',
};

const CMD_NOTE = () => ({
  'toggle-job': t('settingsCmdToggleNote', 'Acts on whichever tab is in front'),
  'pause-job': t('settingsCmdPauseNote', 'Holds the countdown without losing the settings'),
  'silence-alerts': t('settingsCmdSilenceNote', 'Cuts a tone that is playing until dismissed'),
});

async function loadCommands() {
  const box = $('cmdList');
  box.textContent = '';
  const cmds = await chrome.commands.getAll();
  const notes = CMD_NOTE();
  for (const c of cmds) {
    if (!c.name || c.name === '_execute_action') continue;
    const row = document.createElement('div');
    row.className = 'orow';

    const ico = document.createElement('div');
    ico.className = 'oico';
    ico.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"'
      + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
      + (CMD_ICON[c.name] || '<rect x="3" y="7" width="18" height="10" rx="2"/>')
      + '</svg>';

    const txt = document.createElement('div');
    txt.className = 'otxt';
    const b = document.createElement('b');
    b.textContent = c.description || c.name;
    const sub = document.createElement('span');
    sub.textContent = notes[c.name] || '';
    txt.append(b, sub);

    const k = document.createElement('span');
    k.className = `kbd${c.shortcut ? '' : ' unset'}`;
    k.textContent = c.shortcut || t('settingsHotkeyUnassigned', 'unassigned');

    row.append(ico, txt, k);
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
  $('dataNote').textContent = t('settingsExported', 'Exported.');
}

async function importAll(file) {
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(t('settingsNotAnExport', 'that file is not a settings export'));
    }
    await chrome.storage.local.set(parsed);
    prefs = { ...DEFAULTS, ...(parsed.settings || {}) };
    paint();
    await Promise.all([loadRules(), loadSites()]);
    $('dataNote').textContent = t('settingsImported', 'Imported.');
    flashSaved();
  } catch (e) {
    $('dataNote').textContent = t('settingsImportFailed', 'Import failed: {msg}', { msg: e.message });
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
    if (b.dataset.sec === 'monitor') renderTemplates();
    if (b.dataset.sec === 'sites') loadSites();
    if (b.dataset.sec === 'autostart') { loadRules(); loadAutoLog(); }
  }));

/**
 * `#webhooks`/`#templates` from the popup: open the section, scroll the
 * block into view and ring it. Landing at the top of a settings page and
 * being told to go find something is the thing this is meant to avoid.
 */
const DEEP_LINKS = {
  webhooks: ['notify', 'hookBlock'],
  templates: ['monitor', 'templateBlock'],
};

function openDeepLink() {
  const target = location.hash.replace('#', '');
  const link = DEEP_LINKS[target];
  if (!link) return;
  const [sec, blockId] = link;
  document.querySelector(`.sideb[data-sec="${sec}"]`)?.click();
  const block = $(blockId);
  if (!block) return;
  // Not requestAnimationFrame: it does not fire while the tab is in the
  // background, so opening settings behind the current tab would land with no
  // highlight at all. A timeout runs either way.
  setTimeout(() => {
    block.scrollIntoView({ block: 'center', behavior: 'smooth' });
    block.classList.add('flash');
    setTimeout(() => block.classList.remove('flash'), 3000);
  }, 0);
}

window.addEventListener('hashchange', openDeepLink);

all('.seg .segb').forEach((b) =>
  b.addEventListener('click', () => {
    prefs[b.closest('.seg').dataset.group] = b.dataset.v;
    paint();
    persist();
  }));

all('input, select, textarea').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.type === 'file') return;
    if (el.id === 'uiLanguage') return; // its own listener below reloads instead
    read();
    paint();
    persist();
  }));

$('defaultVolume').addEventListener('input', () => {
  $('volLabel').textContent = `${$('defaultVolume').value}%`;
});

// A language switch touches every translated string on the page at once —
// static markup, dynamic notes, list rows already rendered. Patching each of
// those individually is how one gets missed; a reload re-runs init() and
// gets all of them from a single source of truth instead. Awaiting persist()
// (excluded from the generic wiring above) before reloading is what stops a
// slow write from losing the choice on the next load.
$('uiLanguage').addEventListener('change', async () => {
  read();
  await persist();
  location.reload();
});

$('autoLogRefresh').addEventListener('click', loadAutoLog);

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
  note.textContent = res?.ok ? '' : (res?.error || t('settingsCouldNotPlaySound', 'Could not play that sound'));
});

$('exportUrls').addEventListener('click', () => {
  download('loop-autostart-urls.txt', (prefs.autoStartUrls || []).join('\n'), 'text/plain');
  $('urlNote').textContent = t('settingsExported', 'Exported.');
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
  $('urlNote').textContent = t('settingsUrlsImported', 'Imported {count}, {total} total.', { count: lines.length, total: prefs.autoStartUrls.length });
});

$('addSound').addEventListener('click', () => $('soundFile').click());
$('soundFile').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) addSound(f);
});

$('hookCancel').addEventListener('click', () => {
  resetHookForm();
  $('hookNote').textContent = '';
});

$('hookAdd').addEventListener('click', () => {
  const name = $('hookName').value.trim() || 'Webhook';
  const url = $('hookUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) {
    $('hookNote').textContent = t('settingsHookEnterUrl', 'Enter a full http(s) URL.');
    return;
  }
  prefs.webhooks = prefs.webhooks || [];
  if (editing >= 0) prefs.webhooks[editing] = { ...prefs.webhooks[editing], name, url };
  else prefs.webhooks.push({ name, url, enabled: true });
  editing = -1;
  resetHookForm();
  renderWebhooks();
  persist();
  $('hookNote').textContent = t('settingsHookSaved', 'Saved.');
});

// -------------------------------------------------------- keyword templates

/**
 * Named, reusable keyword sets, distinct from a site's own saved keywords —
 * a global pref like webhooks/autoStartUrls, so it needs its own editing
 * index rather than sharing `editing` with the webhook form above.
 */
let editingTemplate = -1;

const MATCH_TYPE_LABEL = {
  text: ['commonText', 'Text'], regex: ['commonRegex', 'Regex'],
  selector: ['commonSelector', 'Selector'], xpath: ['commonXPath', 'XPath'],
};

function renderTemplates() {
  const box = $('templateList');
  box.textContent = '';
  const templates = prefs.keywordTemplates || [];

  if (!templates.length) {
    const empty = document.createElement('div');
    empty.className = 'hookempty';
    empty.textContent = t('settingsNoTemplatesYet', 'No templates yet. Add one below to reuse it on any site.');
    box.appendChild(empty);
    return;
  }

  templates.forEach((tpl, i) => {
    const row = document.createElement('div');
    row.className = 'hookrow';

    const main = document.createElement('div');
    main.className = 'hookmain';
    const name = document.createElement('div');
    name.className = 'hookname';
    name.textContent = tpl.name || t('settingsTemplateDefault', 'Template');
    const meta = document.createElement('div');
    meta.className = 'hookmeta';
    const kind = document.createElement('b');
    const [key, fallback] = MATCH_TYPE_LABEL[tpl.matchType] || MATCH_TYPE_LABEL.text;
    kind.textContent = t(key, fallback);
    meta.append(kind, document.createTextNode(` · ${plural((tpl.keywords || []).length, 'keyword')}`));
    main.append(name, meta);

    const acts = document.createElement('div');
    acts.className = 'hookacts';
    acts.append(
      iconBtn(PENCIL, 'Edit', '', () => {
        $('templateName').value = tpl.name || '';
        $('templateMatchType').value = tpl.matchType || 'text';
        $('templateKeywords').value = (tpl.keywords || []).join('\n');
        editingTemplate = i;
        $('templateAddLabel').textContent = t('settingsHookSaveChanges', 'Save changes');
        $('templateCancel').classList.remove('hidden');
        $('templateName').focus();
      }),
      iconBtn(TRASH, 'Delete', 'danger', () => {
        prefs.keywordTemplates.splice(i, 1);
        if (editingTemplate === i) resetTemplateForm();
        renderTemplates();
        persist();
      }),
    );

    row.append(main, acts);
    box.appendChild(row);
  });
}

/** Same helper settings.js doesn't have yet but popup.js does — plural(n, 'word') -> "1 word" / "2 words". */
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function resetTemplateForm() {
  editingTemplate = -1;
  $('templateName').value = '';
  $('templateMatchType').value = 'text';
  $('templateKeywords').value = '';
  $('templateAddLabel').textContent = t('settingsAddTemplate', 'Add template');
  $('templateCancel').classList.add('hidden');
}

$('templateCancel').addEventListener('click', () => {
  resetTemplateForm();
  $('templateNote').textContent = '';
});

$('templateAdd').addEventListener('click', () => {
  const name = $('templateName').value.trim() || t('settingsTemplateDefault', 'Template');
  const matchType = $('templateMatchType').value;
  const keywords = $('templateKeywords').value.split('\n').map((k) => k.trim()).filter(Boolean);
  if (!keywords.length) {
    $('templateNote').textContent = t('settingsTemplateEnterKeyword', 'Add at least one keyword.');
    return;
  }
  prefs.keywordTemplates = prefs.keywordTemplates || [];
  const tpl = { name, matchType, keywords };
  if (editingTemplate >= 0) prefs.keywordTemplates[editingTemplate] = tpl;
  else prefs.keywordTemplates.push(tpl);
  resetTemplateForm();
  renderTemplates();
  persist();
  $('templateNote').textContent = t('settingsHookSaved', 'Saved.');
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
  if (!confirm(t('settingsResetConfirm', 'Delete every saved site, rule and preference? This cannot be undone.'))) return;
  await chrome.storage.local.clear();
  prefs = { ...DEFAULTS };
  await refreshToneOptions();
  paint();
  await Promise.all([loadRules(), loadSites(), loadSounds()]);
  $('dataNote').textContent = t('settingsEverythingReset', 'Everything reset.');
});

// Support stays a real <a href="mailto:">, set once up front — it's the
// user's own personal inbox, not something Loop can send through Web3Forms.
function mailtoHref(address, subject) {
  const m = chrome.runtime.getManifest();
  return `mailto:${address}?subject=${encodeURIComponent(`Loop ${m.version} — ${subject}`)}`;
}

// Report a bug / Request a feature used to be mailto: links too, dropped for
// the same reason as popup.js's identical flow: they depend on the reporter
// having a default mail app configured, which fails silently often enough
// that it isn't reliable. This posts straight through background.js's
// reportIssue instead, so a failure is something the reporter is actually
// told about.
let reportKind = null;

function openReport(kind, prompt) {
  reportKind = kind;
  $('reportTitle').textContent = kind === 'bug' ? t('settingsReportBug', 'Report a bug') : t('settingsRequestFeature', 'Request a feature');
  $('reportBody').value = prompt;
  $('reportStatus').textContent = '';
  $('reportStatus').className = 'reportstatus';
  $('reportSend').disabled = false;
  $('reportSend').textContent = t('settingsReportSend', 'Send');
  $('reportOverlay').classList.remove('hidden');
  $('reportBody').focus();
  $('reportBody').setSelectionRange(prompt.length, prompt.length);
}

$('reportBugSettings').addEventListener('click', () => openReport('bug',
  t('settingsBugPrompt', 'What happened:\n\n\nWhat you expected instead:\n\n')));
$('requestFeatureSettings').addEventListener('click', () => openReport('feature',
  t('settingsFeaturePrompt', 'What should Loop do:\n\n')));

$('reportCancel').addEventListener('click', () => $('reportOverlay').classList.add('hidden'));
$('reportOverlay').addEventListener('click', (e) => {
  if (e.target === $('reportOverlay')) $('reportOverlay').classList.add('hidden');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('reportOverlay').classList.contains('hidden')) {
    $('reportOverlay').classList.add('hidden');
  }
});

$('reportSend').addEventListener('click', async () => {
  const body = $('reportBody').value.trim();
  if (!body) {
    $('reportStatus').textContent = t('settingsReportWriteFirst', 'Write something first.');
    $('reportStatus').className = 'reportstatus err';
    return;
  }
  $('reportSend').disabled = true;
  $('reportSend').textContent = t('settingsReportSending', 'Sending…');
  $('reportStatus').textContent = '';
  $('reportStatus').className = 'reportstatus';
  const res = await send({ type: 'reportIssue', kind: reportKind, body });
  if (res?.ok) {
    $('reportStatus').textContent = t('settingsReportSent', 'Sent — thank you!');
    $('reportStatus').className = 'reportstatus good';
    setTimeout(() => $('reportOverlay').classList.add('hidden'), 1100);
  } else {
    $('reportStatus').textContent = res?.error || t('settingsReportCouldNotSend', 'Could not send — try again.');
    $('reportStatus').className = 'reportstatus err';
    $('reportSend').disabled = false;
    $('reportSend').textContent = t('settingsReportSend', 'Send');
  }
});

// --------------------------------------------------------------------- init

(async function init() {
  const preload = await chrome.storage.local.get('settings');
  await i18nInit(preload.settings?.uiLanguage);
  i18nApplyDom();

  const m = chrome.runtime.getManifest();
  // getManifest() returns the raw manifest — it never resolves __MSG_ name
  // placeholders (only the browser's own UI does that) — and even
  // chrome.i18n.getMessage() would follow the *browser's* language, not the
  // in-app picker below. t() with the English source as fallback keeps this
  // line in step with whatever language the rest of the page is showing.
  $('ver').textContent = m.version;
  $('aboutName').textContent = m.short_name || 'Loop';
  $('aboutVer').textContent = t('settingsNameVersion', '{name} · version {v}',
    { name: t('extName', 'Auto Refresh, Click & Page Monitor — Loop'), v: m.version });
  $('support').href = mailtoHref('jubayedsr@gmail.com', 'support');

  prefs = { ...DEFAULTS, ...(preload.settings || {}) };
  await refreshToneOptions();   // before paint, so the saved tone can be selected
  paint();
  renderWebhooks();
  await Promise.all([loadRules(), loadSites(), loadCommands(), loadSounds(),
    loadAutoLog()]);
  openDeepLink();
})();
