'use strict';

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];

// Chrome nudges a number input's value on wheel scroll whenever it's focused
// or the cursor sits over it — surprising when someone is just scrolling the
// panel past the hero interval readout. Capture, not a per-field listener, so
// it also covers the coordinate/count fields the Options accordion reveals
// after this runs.
document.addEventListener('wheel', (e) => {
  if (e.target.matches?.('input[type="number"]')) e.preventDefault();
}, { passive: false, capture: true });

// Both are Chrome-only WebExtension APIs with no Firefox equivalent — not a
// permission the user can grant, the browser genuinely doesn't have them.
// Hiding the controls here is honest UI; background.js's own guards are what
// actually stop a bad config from doing anything if this ever gets bypassed.
const CAN_CLICK = typeof chrome !== 'undefined' && !!chrome.debugger;
const CAN_SOUND = typeof chrome !== 'undefined' && !!chrome.offscreen;

function gateUnavailableFeatures() {
  if (!CAN_CLICK) {
    // Only the click half is unavailable here — Cookie automation shares
    // this accordion (matching ARP's own grouping) but needs the `cookies`
    // permission, not `chrome.debugger`, so it stays reachable on Firefox.
    $('clickSection').classList.add('hidden');
    $('clickUnavailableNote').classList.remove('hidden');
  }
  if (!CAN_SOUND) {
    $('soundStack').classList.add('hidden');
    $('soundUnavailableNote').classList.remove('hidden');
  }
}

const NUMBERS = [
  'reloadInterval', 'reloadMin', 'reloadMax', 'customH', 'customM', 'customS',
  'maxReloads', 'stopAfterH', 'stopAfterM', 'stopAfterS', 'startDelay',
  'x', 'y', 'clickInterval', 'clickDelay', 'clickCount',
  'monitorInterval', 'alertRepeat', 'jitter', 'soundSeconds', 'interactionDelay',
  'afterLoadScanDelay',
];
const BOOLS = [
  'reloadEnabled', 'bypassCache', 'keepAwake', 'visualTimer', 'clickEnabled', 'humanMove',
  'monitorEnabled', 'caseSensitive', 'skipRepeat',
  'alertNotify', 'alertSound', 'alertFocus', 'alertHighlight',
  'clickOnMatch', 'alarmOnCaptcha', 'alarmOnError',
  'scrollRestore', 'ignoreInputs', 'webhookEnabled', 'alertOnFirstScan',
  'scanBeforeReload', 'instantDetection', 'voiceAnnounce', 'onPageBanner',
  'cookieRulesEnabled',
];
const TEXTS = ['selector', 'monitorScope', 'stopAt', 'soundUrl', 'xhrSelector',
  'notifyTitleTemplate', 'notifyMessageTemplate', 'startAt'];

/** Segmented controls, keyed by their data-group. */
const SEG_KEYS = [
  'intervalMode', 'stopMode', 'clickMode', 'clickTrigger',
  'monitorMode', 'matchType', 'matchSource', 'onDetect', 'timerPosition',
  'soundLength', 'urlMode', 'interactionAction', 'clickMatchTarget', 'matchLogic', 'reloadMode',
  'startMode', 'instantDetectionEngine',
];

// Looked up through t() rather than read directly, so a translation can
// override any entry — see i18n.js. Keys reuse the same names as the
// matching data-i18n attributes in popup.html/settings.html where one exists.
const SCAN_NOTE = {
  text: ['popupScanNoteText', 'Reads every text node in the page, including hidden, collapsed and '
      + 'scrolled-away content, and same-origin frames.'],
  visible: ['popupScanNoteVisible', 'Only what is actually rendered on screen.'],
  html: ['popupScanNoteHtml', 'Raw markup, so attributes and hidden nodes count. Slower.'],
};

const POS_NAME = {
  topLeft: ['popupTopLeft', 'Top left'],
  topRight: ['popupTopRight', 'Top right'],
  center: ['popupCentre', 'Centre'],
  bottomLeft: ['popupBottomLeft', 'Bottom left'],
  bottomRight: ['popupBottomRight', 'Bottom right'],
};

const LENGTH_NOTE = {
  once: ['popupLengthNoteOnce', 'Plays the tone once and stops.'],
  seconds: ['popupLengthNoteSeconds', 'Keeps repeating for the number of seconds above.'],
  until: ['popupLengthNoteUntil', 'Keeps repeating until you click or close the notification.'],
};

const INTERACT_NOTE = {
  off: null,
  pause: ['popupInteractNotePause', 'A click or keypress pauses the job until you resume it.'],
  stop: ['popupInteractNoteStop', 'A click or keypress stops the job outright.'],
  restart: ['popupInteractNoteRestart', 'A click or keypress pushes the countdown back to a full interval.'],
};

const MODE_NOTE = {
  found: ['popupModeNoteFound', 'Alerts the moment a keyword shows up.'],
  lost: ['popupModeNoteLost', 'Alerts when a keyword that was there disappears.'],
  changed: ['popupModeNoteChanged', 'Alerts on any change in the watched area — no keywords needed.'],
};

const MATCH_TYPE_NOTE = {
  xpath: ['popupMatchTypeNoteXPath',
    'A leading // searches the whole document, not just the area below — that is how XPath works, not a bug.'],
};

const RELOAD_MODE_NOTE = {
  xhr: ['popupReloadModeNoteXhr',
    "Fetches the page and swaps fresh content in without a real navigation — keeps your scroll position and any debugger-based clicking attached, but a chart or view a page's own script draws will not redraw."],
};

const ENGINE_NOTE = {
  advanced: ['popupEngineNoteAdvanced',
    "Ignores changes caused by your own click, keypress or scroll, so it won't false-alarm on things you did yourself."],
  basic: ['popupEngineNoteBasic',
    'Reacts to every page change immediately, including ones your own clicks or typing cause — faster, but noisier.'],
};

/** Resolves one of the lookup tables above through t(), defaulting to ''. */
const note = (table, key) => (table[key] ? t(table[key][0], table[key][1]) : '');

/** Sentinel option in the tone list; picking it opens the settings page. */
const ADD_TONE = '__add';

let tabId = null;
let running = false;
let paused = false;
let ticker = null;
let pageKey = '';
let loaded = false;
let seg = {};
let keywords = [];
let clickTargets = [];
let cookieRules = [];
let macros = [];
let lastTone = 'chime';

const send = (msg) => chrome.runtime.sendMessage({ tabId, ...msg });
const scope = () => ($('scopeSite').checked ? 'site' : 'page');
/**
 * Singular/plural nouns for the small set of countable things shown in the
 * UI. Only a two-way split (English's own rule), not full CLDR plural
 * categories — Russian's three forms and Arabic's six are out of scope for
 * v1; every translation gets a correct *pair*, just not every language's
 * full plural grammar.
 */
const UNIT_WORDS = {
  reload: ['unitReload', 'reload', 'unitReloads', 'reloads'],
  click: ['unitClick', 'click', 'unitClicks', 'clicks'],
  match: ['unitMatch', 'match', 'unitMatches', 'matches'],
  endpoint: ['unitEndpoint', 'endpoint', 'unitEndpoints', 'endpoints'],
  step: ['unitStep', 'step', 'unitSteps', 'steps'],
};
function plural(n, unit) {
  const [sKey, sFallback, pKey, pFallback] = UNIT_WORDS[unit];
  return `${n} ${n === 1 ? t(sKey, sFallback) : t(pKey, pFallback)}`;
}

/** h/m/s stay Latin abbreviations in every language — see i18n.js note. */
function human(secs) {
  secs = Math.round(secs);
  if (secs <= 0) return t('popupImmediately', 'immediately');
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return [h && `${h}h`, m && `${m}m`, s && `${s}s`].filter(Boolean).join(' ');
}

/**
 * A countdown has to visibly count. Rounding to whole minutes above 60s meant a
 * 3-minute interval sat on "3m" for a minute at a time and only started moving
 * in the last one, which reads as frozen.
 */
const fmt = (ms) => {
  if (ms == null) return '—';
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const pad = (n) => String(n).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};

// ------------------------------------------------------------ form <-> cfg

function readForm() {
  const cfg = { ...seg, keywords: [...keywords] };
  for (const id of NUMBERS) cfg[id] = Number($(id).value);
  for (const id of BOOLS) cfg[id] = $(id).checked;
  for (const id of TEXTS) cfg[id] = $(id).value;
  cfg.alertTone = $('alertTone').value;
  cfg.alertVolume = Number($('alertVolume').value) / 100;
  cfg.voiceName = $('voiceName').value;
  cfg.voiceRate = Number($('voiceRate').value) || 1;
  cfg.clickTargets = [...clickTargets];
  cfg.cookieRules = [...cookieRules];
  cfg.macros = [...macros];
  return cfg;
}

function writeForm(cfg) {
  for (const id of NUMBERS) $(id).value = cfg[id];
  for (const id of BOOLS) $(id).checked = !!cfg[id];
  for (const id of TEXTS) $(id).value = cfg[id] || '';
  $('alertTone').value = cfg.alertTone || 'chime';
  // A profile written before the volume guard can hold null; treat it as full
  // rather than as silence, matching normalise().
  $('alertVolume').value = Math.round(
    (cfg.alertVolume == null ? 1 : cfg.alertVolume) * 100);
  profileVoiceName = cfg.voiceName || '';
  $('voiceName').value = profileVoiceName;
  $('voiceRate').value = cfg.voiceRate == null ? 1 : cfg.voiceRate;
  for (const k of SEG_KEYS) seg[k] = cfg[k];
  keywords = [...(cfg.keywords || [])];
  clickTargets = [...(cfg.clickTargets || [])];
  cookieRules = [...(cfg.cookieRules || [])];
  macros = [...(cfg.macros || [])];
  renderKeywords();
  renderClickTargets();
  renderCookieRules();
  renderMacros();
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
    b.title = t('commonRemove', 'Remove');
    b.addEventListener('click', () => {
      keywords.splice(i, 1);
      renderKeywords();
      sync();
      persist();
    });
    box.appendChild(b);
  });
}

const TRIGGER_LABEL = {
  refresh: ['popupCtOnRefresh', 'On refresh'],
  onDetection: ['popupCtOnDetection', 'On keyword match: click it'],
  newTab: ['popupCtNewTab', 'On keyword match: open in a new tab'],
};

/** -1 = adding a new target; >=0 = the index of the one being edited in place. */
let editingTarget = -1;

function renderClickTargets() {
  const box = $('clickTargetList');
  box.textContent = '';
  clickTargets.forEach((tgt, i) => {
    const [key, fallback] = TRIGGER_LABEL[tgt.trigger] || TRIGGER_LABEL.refresh;
    const d = row(tgt.selector, t(key, fallback), true);
    d.appendChild(mini('✎', t('commonEdit', 'Edit'), '', () => {
      $('ctSelector').value = tgt.selector;
      $('ctTrigger').value = tgt.trigger;
      editingTarget = i;
      $('ctAdd').textContent = t('commonSave', 'Save');
      $('ctCancel').classList.remove('hidden');
    }));
    d.appendChild(mini('✕', t('commonRemove', 'Remove'), 'x', () => {
      clickTargets.splice(i, 1);
      renderClickTargets();
      persist();
    }));
    box.appendChild(d);
  });
}

$('ctAdd').addEventListener('click', () => {
  const selector = $('ctSelector').value.trim();
  const trigger = $('ctTrigger').value;
  const note = $('ctNote');
  if (!selector) {
    note.textContent = t('popupCtNeedSelector', 'Enter a selector first');
    return;
  }
  const entry = { mode: 'selector', selector, trigger, clickCount: 1 };
  if (editingTarget >= 0) clickTargets[editingTarget] = entry;
  else clickTargets.push(entry);
  editingTarget = -1;
  $('ctSelector').value = '';
  $('ctAdd').textContent = t('popupAddTarget', '+ Add target');
  $('ctCancel').classList.add('hidden');
  note.textContent = '';
  renderClickTargets();
  persist();
});

$('ctCancel').addEventListener('click', () => {
  editingTarget = -1;
  $('ctSelector').value = '';
  $('ctAdd').textContent = t('popupAddTarget', '+ Add target');
  $('ctCancel').classList.add('hidden');
  $('ctNote').textContent = '';
});

/** -1 = adding a new rule; >=0 = the index of the one being edited in place. */
let editingRule = -1;

function renderCookieRules() {
  const box = $('cookieRuleList');
  box.textContent = '';
  const ACTION_KEY = { add: 'popupCrAdd', edit: 'popupCrEdit', delete: 'popupCrDelete' };
  cookieRules.forEach((r, i) => {
    const actionLabel = t(ACTION_KEY[r.action] || 'popupCrAdd', r.action);
    const timingLabel = r.timing === 'after'
      ? t('popupCrAfter', 'After refresh') : t('popupCrBefore', 'Before refresh');
    const d = row(r.name, `${actionLabel} · ${timingLabel}`, true);
    d.appendChild(mini('✎', t('commonEdit', 'Edit'), '', () => {
      $('crName').value = r.name;
      $('crValue').value = r.value;
      $('crAction').value = r.action;
      $('crTiming').value = r.timing;
      editingRule = i;
      $('crAdd').textContent = t('commonSave', 'Save');
      $('crCancel').classList.remove('hidden');
    }));
    d.appendChild(mini('✕', t('commonRemove', 'Remove'), 'x', () => {
      cookieRules.splice(i, 1);
      renderCookieRules();
      persist();
    }));
    box.appendChild(d);
  });
}

$('crAdd').addEventListener('click', () => {
  const name = $('crName').value.trim();
  const note = $('crNote');
  if (!name) {
    note.textContent = t('popupCrNeedName', 'Enter a cookie name first');
    return;
  }
  const entry = {
    name, value: $('crValue').value, action: $('crAction').value, timing: $('crTiming').value,
  };
  if (editingRule >= 0) cookieRules[editingRule] = entry;
  else cookieRules.push(entry);
  editingRule = -1;
  $('crName').value = '';
  $('crValue').value = '';
  $('crAdd').textContent = t('popupAddRule', '+ Add rule');
  $('crCancel').classList.add('hidden');
  note.textContent = '';
  renderCookieRules();
  persist();
});

$('crCancel').addEventListener('click', () => {
  editingRule = -1;
  $('crName').value = '';
  $('crValue').value = '';
  $('crAdd').textContent = t('popupAddRule', '+ Add rule');
  $('crCancel').classList.add('hidden');
  $('crNote').textContent = '';
});

// ------------------------------------------------------------------ macros

/** -1 = adding a new macro; >=0 = the index of the one being edited in place. */
let editingMacro = -1;
let macroDraftSteps = [];
let macroRecording = false;

const MACRO_STEP_FIELDS = {
  click: ['selector'], hover: ['selector'], fill: ['selector', 'value'],
  select: ['selector', 'value'], keypress: ['selector', 'key'], waitFor: ['selector', 'timeout'],
  scroll: ['selector', 'to'], wait: ['ms'], navigate: ['url', 'waitForLoad'],
  openTab: ['url', 'waitForLoad'], reload: [],
};

function macroStepLabel(s) {
  switch (s.type) {
    case 'click': return t('popupMsSummaryClick', 'Click {sel}', { sel: s.selector });
    case 'hover': return t('popupMsSummaryHover', 'Hover {sel}', { sel: s.selector });
    case 'fill': return t('popupMsSummaryFill', 'Fill {sel} = "{val}"', { sel: s.selector, val: s.value });
    case 'select': return t('popupMsSummarySelect', 'Choose "{val}" in {sel}', { sel: s.selector, val: s.value });
    case 'keypress': return s.selector
      ? t('popupMsSummaryKeypressIn', 'Press {key} in {sel}', { key: s.key, sel: s.selector })
      : t('popupMsSummaryKeypress', 'Press {key}', { key: s.key });
    case 'scroll': return s.to
      ? t('popupMsSummaryScrollTo', 'Scroll to {to}', { to: s.to })
      : t('popupMsSummaryScrollSel', 'Scroll to {sel}', { sel: s.selector });
    case 'wait': return t('popupMsSummaryWait', 'Wait {ms}ms', { ms: s.ms });
    case 'waitFor': return t('popupMsSummaryWaitFor', 'Wait for {sel}', { sel: s.selector });
    case 'navigate': return t('popupMsSummaryNavigate', 'Go to {url}', { url: s.url });
    case 'reload': return t('popupMsSummaryReload', 'Reload the page');
    case 'openTab': return t('popupMsSummaryOpenTab', 'Open {url} in a new tab', { url: s.url });
    default: return s.type;
  }
}

function renderMacroSteps() {
  const box = $('macroStepList');
  box.textContent = '';
  macroDraftSteps.forEach((s, i) => {
    const d = row(macroStepLabel(s), '', true);
    if (i > 0) d.appendChild(mini('↑', t('popupMoveUp', 'Move up'), '', () => {
      [macroDraftSteps[i - 1], macroDraftSteps[i]] = [macroDraftSteps[i], macroDraftSteps[i - 1]];
      renderMacroSteps();
    }));
    if (i < macroDraftSteps.length - 1) d.appendChild(mini('↓', t('popupMoveDown', 'Move down'), '', () => {
      [macroDraftSteps[i + 1], macroDraftSteps[i]] = [macroDraftSteps[i], macroDraftSteps[i + 1]];
      renderMacroSteps();
    }));
    d.appendChild(mini('✕', t('commonRemove', 'Remove'), 'x', () => {
      macroDraftSteps.splice(i, 1);
      renderMacroSteps();
    }));
    box.appendChild(d);
  });
}

function renderMacros() {
  const box = $('macroList');
  box.textContent = '';
  macros.forEach((m, i) => {
    const sub = plural(m.steps.length, 'step') + (m.enabled ? '' : ` · ${t('commonOff', 'off')}`);
    const d = row(m.name || t('popupMacroDefault', 'Macro'), sub, false);
    d.appendChild(mini('✎', t('commonEdit', 'Edit'), '', () => openMacroEditor(i)));
    d.appendChild(mini('✕', t('commonRemove', 'Remove'), 'x', () => {
      macros.splice(i, 1);
      if (editingMacro === i) resetMacroEditor();
      renderMacros();
      persist();
    }));
    box.appendChild(d);
  });
}

function updateMacroStepFields() {
  const fields = MACRO_STEP_FIELDS[$('macroStepType').value] || [];
  $('macroStepSelectorRow').classList.toggle('hidden', !fields.includes('selector'));
  $('macroStepValueRow').classList.toggle('hidden', !fields.includes('value'));
  $('macroStepKeyRow').classList.toggle('hidden', !fields.includes('key'));
  $('macroStepToRow').classList.toggle('hidden', !fields.includes('to'));
  $('macroStepMsRow').classList.toggle('hidden', !fields.includes('ms'));
  $('macroStepTimeoutRow').classList.toggle('hidden', !fields.includes('timeout'));
  $('macroStepUrlRow').classList.toggle('hidden', !fields.includes('url'));
  $('macroStepWaitForLoadRow').classList.toggle('hidden', !fields.includes('waitForLoad'));
}
$('macroStepType').addEventListener('change', updateMacroStepFields);

function resetMacroRecordButtons() {
  $('macroRecord').classList.remove('hidden');
  $('macroRecordStop').classList.add('hidden');
  $('macroRecordNote').textContent = '';
}

function resetMacroEditor() {
  editingMacro = -1;
  macroDraftSteps = [];
  macroRecording = false;
  $('macroName').value = '';
  $('macroEnabled').checked = false;
  $('macroNote').textContent = '';
  $('macroTestNote').textContent = '';
  $('macroStepNote').textContent = '';
  $('macroJson').classList.add('hidden');
  $('macroJson').value = '';
  $('macroJsonNote').textContent = '';
  $('macroSave').textContent = t('popupSaveMacro', 'Save macro');
  $('macroCancel').classList.add('hidden');
  resetMacroRecordButtons();
  renderMacroSteps();
  updateMacroStepFields();
}

function openMacroEditor(i) {
  const m = macros[i];
  editingMacro = i;
  macroDraftSteps = [...(m.steps || [])];
  macroRecording = false;
  $('macroName').value = m.name || '';
  $('macroEnabled').checked = !!m.enabled;
  $('macroNote').textContent = '';
  $('macroTestNote').textContent = '';
  $('macroStepNote').textContent = '';
  $('macroJson').classList.add('hidden');
  $('macroSave').textContent = t('commonSave', 'Save');
  $('macroCancel').classList.remove('hidden');
  resetMacroRecordButtons();
  renderMacroSteps();
  updateMacroStepFields();
}

$('macroCancel').addEventListener('click', resetMacroEditor);

$('macroStepAdd').addEventListener('click', () => {
  const type = $('macroStepType').value;
  const fields = MACRO_STEP_FIELDS[type] || [];
  const note = $('macroStepNote');
  const step = { type };
  if (fields.includes('selector')) {
    step.selector = $('macroStepSelector').value.trim();
    if (!step.selector && type !== 'keypress' && !(type === 'scroll' && $('macroStepTo').value)) {
      note.textContent = t('popupMsNeedSelector', 'Enter a selector first');
      return;
    }
  }
  if (fields.includes('value')) step.value = $('macroStepValue').value;
  if (fields.includes('key')) step.key = $('macroStepKey').value;
  if (fields.includes('to')) step.to = $('macroStepTo').value;
  if (fields.includes('ms')) step.ms = Number($('macroStepMs').value) || 500;
  if (fields.includes('timeout')) step.timeoutMs = Number($('macroStepTimeout').value) || 5000;
  if (fields.includes('url')) {
    step.url = $('macroStepUrl').value.trim();
    if (!/^https?:\/\//i.test(step.url)) {
      note.textContent = t('popupMsNeedUrl', 'Enter a full http(s) URL');
      return;
    }
  }
  if (fields.includes('waitForLoad')) step.waitForLoad = $('macroStepWaitForLoad').checked;
  macroDraftSteps.push(step);
  note.textContent = '';
  $('macroStepSelector').value = '';
  $('macroStepValue').value = '';
  $('macroStepUrl').value = '';
  renderMacroSteps();
});

$('macroJsonToggle').addEventListener('click', () => {
  const ta = $('macroJson');
  if (ta.classList.contains('hidden')) {
    ta.value = JSON.stringify(macroDraftSteps, null, 2);
    ta.classList.remove('hidden');
  } else {
    ta.classList.add('hidden');
  }
});

$('macroJson').addEventListener('blur', () => {
  const ta = $('macroJson');
  if (ta.classList.contains('hidden')) return;
  try {
    const parsed = JSON.parse(ta.value);
    if (!Array.isArray(parsed)) throw new Error(t('popupMsJsonNotArray', 'must be an array of steps'));
    macroDraftSteps = parsed;
    $('macroJsonNote').textContent = '';
    renderMacroSteps();
  } catch (e) {
    $('macroJsonNote').textContent = t('popupMsInvalidJson', 'Invalid JSON: {msg}', { msg: e.message });
  }
});

$('macroTest').addEventListener('click', async () => {
  const note = $('macroTestNote');
  note.textContent = t('popupTesting', 'Testing…');
  const res = await send({ type: 'macroTest', steps: macroDraftSteps });
  if (!res?.ok) {
    note.textContent = res?.error || t('popupMacroTestFailed', 'Test failed');
    return;
  }
  const results = res.data || [];
  const failed = results.filter((r) => !r.ok).length;
  note.textContent = failed
    ? t('popupMacroTestSomeFailed', '{failed} of {total} steps failed', { failed, total: results.length })
    : t('popupMacroTestAllPassed', 'All {total} steps ran', { total: results.length });
});

// See MACRO_REC_KEY's comment in background.js: the popup cannot hold the
// in-progress recording itself, since clicking the page to record anything
// closes this very popup. Start/Stop only ever touch session storage through
// background.js; macroRecordStop's response is this popup's one chance to
// read the final list back while it's guaranteed to still be open.
$('macroRecord').addEventListener('click', async () => {
  const res = await send({
    type: 'macroRecordStart',
    editingIndex: editingMacro,
    name: $('macroName').value.trim(),
    enabled: $('macroEnabled').checked,
    priorSteps: macroDraftSteps,
  });
  if (!res?.ok) {
    $('macroRecordNote').textContent = res?.error || t('popupCouldNotStartRecording', 'Could not start recording');
    return;
  }
  macroRecording = true;
  $('macroRecord').classList.add('hidden');
  $('macroRecordStop').classList.remove('hidden');
  $('macroRecordNote').textContent = t('popupRecordingNow', 'Recording — interact with the page, then reopen this popup.');
});

$('macroRecordStop').addEventListener('click', async () => {
  const res = await send({ type: 'macroRecordStop' });
  macroRecording = false;
  if (res?.data) macroDraftSteps = res.data.steps;
  resetMacroRecordButtons();
  $('macroRecordNote').textContent = t('popupRecordingStopped', 'Recording stopped.');
  renderMacroSteps();
});

$('macroSave').addEventListener('click', () => {
  const name = $('macroName').value.trim();
  if (!name) {
    $('macroNote').textContent = t('popupMacroNeedName', 'Enter a name first');
    return;
  }
  const entry = { name, enabled: $('macroEnabled').checked, steps: macroDraftSteps };
  if (editingMacro >= 0) macros[editingMacro] = { ...macros[editingMacro], ...entry };
  else macros.push(entry);
  resetMacroEditor();
  renderMacros();
  persist();
  $('macroNote').textContent = t('settingsHookSaved', 'Saved.');
});

/**
 * A recording started, the popup closed for the user to interact with the
 * page (or was just closed by Chrome the moment they clicked it), and has
 * now reopened — restore the in-progress state rather than silently losing
 * it, which is what made this worth checking on every init() in the first
 * place.
 */
async function restoreMacroRecording() {
  const res = await send({ type: 'macroRecordingStatus' });
  if (!res?.ok || !res.data?.recording) return;
  const d = res.data;
  editingMacro = d.editingIndex;
  macroRecording = true;
  macroDraftSteps = [...d.steps];
  $('macroName').value = d.name || '';
  $('macroEnabled').checked = !!d.enabled;
  $('macroSave').textContent = editingMacro >= 0 ? t('commonSave', 'Save') : t('popupSaveMacro', 'Save macro');
  $('macroCancel').classList.toggle('hidden', editingMacro < 0);
  $('macroRecord').classList.add('hidden');
  $('macroRecordStop').classList.remove('hidden');
  $('macroRecordNote').textContent = t('popupRecordingNow', 'Recording — interact with the page, then reopen this popup.');
  renderMacroSteps();
}

function sync() {
  for (const k of SEG_KEYS) {
    all(`[data-group="${k}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === seg[k]));
  }

  $('heroFixed').classList.toggle('hidden', seg.intervalMode !== 'fixed');
  $('heroRandom').classList.toggle('hidden', seg.intervalMode !== 'random');
  $('heroCustom').classList.toggle('hidden', seg.intervalMode !== 'custom');

  $('startDelayCard').classList.toggle('hidden', seg.startMode === 'datetime');
  $('startAtCard').classList.toggle('hidden', seg.startMode !== 'datetime');

  $('stopDuration').classList.toggle('hidden', seg.stopMode !== 'duration');
  $('stopAtCard').classList.toggle('hidden', seg.stopMode !== 'datetime');
  $('stopNever').classList.toggle('hidden', seg.stopMode === 'duration'
    || seg.stopMode === 'datetime');
  $('remainCard').classList.toggle('hidden', seg.stopMode === 'never');

  $('coordsFields').classList.toggle('hidden', seg.clickMode !== 'coords');
  $('selectorFields').classList.toggle('hidden', seg.clickMode !== 'selector');
  $('clickIntervalRow').classList.toggle('hidden', seg.clickTrigger !== 'interval');
  $('clickDelayRow').classList.toggle('hidden', seg.clickTrigger !== 'afterLoad');

  $('kwBlock').classList.toggle('hidden', seg.monitorMode === 'changed');
  $('posName').textContent = note(POS_NAME, seg.timerPosition) || note(POS_NAME, 'bottomRight');
  $('modeNote').textContent = note(MODE_NOTE, seg.monitorMode);
  $('matchTypeNote').textContent = note(MATCH_TYPE_NOTE, seg.matchType);
  $('scanNote').textContent = note(SCAN_NOTE, seg.matchSource);
  $('scopeNote').textContent = $('scopeSite').checked
    ? t('popupScopeOnNote', 'On: every page on this site shares these settings')
    : t('popupWholeSiteNote', 'Off: these settings apply to this page only');
  $('volPct').textContent = `${$('alertVolume').value}%`;
  $('voiceRatePct').textContent = `${Number($('voiceRate').value).toFixed(1)}×`;
  $('urlModeNote').textContent = seg.urlMode === 'original'
    ? t('popupUrlModeOriginal', 'Goes back to the URL you started on')
    : t('popupUrlModeFollow', 'Keeps reloading wherever the page ends up');
  $('xhrSelectorRow').classList.toggle('hidden', seg.reloadMode !== 'xhr');
  $('reloadModeNote').textContent = note(RELOAD_MODE_NOTE, seg.reloadMode);
  $('instantDetectionEngineRow').classList.toggle('hidden', !$('instantDetection').checked);
  $('instantDetectionEngineNote').textContent = note(ENGINE_NOTE, seg.instantDetectionEngine);
  $('interactDelayRow').classList.toggle('hidden', seg.interactionAction !== 'restart');
  $('ignoreInputsRow').classList.toggle('hidden', seg.interactionAction === 'off');
  $('soundUrlRow').classList.toggle('hidden', $('alertTone').value !== 'url');
  $('soundSecsRow').classList.toggle('hidden', seg.soundLength !== 'seconds');
  $('lengthNote').textContent = seg.soundLength === 'until' && !$('alertNotify').checked
    ? t('popupTurnOnNotification', 'Turn the desktop notification on, or there is nothing to dismiss.')
    : note(LENGTH_NOTE, seg.soundLength) || note(LENGTH_NOTE, 'once');
  if ($('alertTone').value !== ADD_TONE) lastTone = $('alertTone').value;
  $('kwEmpty').classList.toggle('hidden',
    keywords.length > 0 || seg.monitorMode === 'changed');
  $('kwTools').classList.toggle('hidden', keywords.length === 0);
  $('matchLogicRow').classList.toggle('hidden', keywords.length < 2);
  $('kwBlock').classList.toggle('off', !$('monitorEnabled').checked);
  $('cookieRuleBlock').classList.toggle('off', !$('cookieRulesEnabled').checked);
  $('notifyTemplateRow').classList.toggle('off', !$('alertNotify').checked);

  const cycled = $('scanBeforeReload').checked && $('reloadEnabled').checked;
  $('recheckRow').classList.toggle('off', cycled);
  $('recheckOff').classList.toggle('hidden', !cycled);

  all('.gated[data-for]').forEach((el) =>
    el.classList.toggle('off', !$(el.dataset.for).checked));

  // Live summaries
  const lo = Math.min(+$('reloadMin').value, +$('reloadMax').value);
  const hi = Math.max(+$('reloadMin').value, +$('reloadMax').value);
  $('randomNote').textContent = t('popupReloadsBetween', 'Reloads somewhere between {lo}s and {hi}s.', { lo, hi });
  const cs = (+$('customH').value) * 3600 + (+$('customM').value) * 60 + (+$('customS').value);
  $('customNote').textContent = cs
    ? t('popupReloadsEvery', 'Reloads every {dur}.', { dur: human(cs) })
    : t('popupSetDurationAboveZero', 'Set a duration above zero.');
  const ds = (+$('stopAfterH').value) * 3600 + (+$('stopAfterM').value) * 60
    + (+$('stopAfterS').value);
  $('durNote').textContent = ds
    ? t('popupStopsAfter', 'Stops after {dur}.', { dur: human(ds) })
    : t('popupSetDurationAboveZero', 'Set a duration above zero.');
  $('atNote').textContent = $('stopAt').value
    ? t('popupStopsAt', 'Stops at {when}.', { when: new Date($('stopAt').value).toLocaleString() })
    : t('popupPickDateTime', 'Pick a date and time.');
  $('startAtNote').textContent = $('startAt').value
    ? t('popupStartsAt', 'Starts at {when}.', { when: new Date($('startAt').value).toLocaleString() })
    : t('popupPickDateTime', 'Pick a date and time.');

  // A dot marks the tabs that are actually armed.
  const armed = {
    interval: $('reloadEnabled').checked,
    timer: seg.stopMode !== 'never',
    monitor: $('monitorEnabled').checked || $('clickEnabled').checked,
  };
  all('.tab').forEach((t) => {
    const dot = t.querySelector('.dot');
    if (armed[t.dataset.panel]) {
      if (!dot) t.insertAdjacentHTML('beforeend', '<span class="dot"></span>');
    } else if (dot) {
      dot.remove();
    }
  });

  all('.chip[data-sec]').forEach((c) =>
    c.classList.toggle('on', Number(c.dataset.sec) === Number($('reloadInterval').value)));
}

/**
 * Nothing is disabled while a job runs. You notice an interval is wrong
 * precisely because it is running, so edits go straight to the live job.
 */
function lockForm() {}

/** Save, and push the change into a job that is already running. */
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

  $('toggleLabel').textContent = running
    ? (paused ? t('popupPaused', 'Paused') : t('commonStop', 'Stop'))
    : t('popupStart', 'Start');
  $('toggle').classList.toggle('running', running);
  // Paused is a state you sit in; the main button is the thing being looked at,
  // so it has to say so rather than leaving it to a 40px icon beside it.
  $('toggle').classList.toggle('halted', running && paused);
  $('pause').classList.toggle('hidden', !running);
  $('pause').classList.toggle('paused', paused);
  $('pause').title = paused ? t('commonResume', 'Resume') : t('commonPause', 'Pause');
  $('pause').setAttribute('aria-pressed', String(paused));
  $('stats').classList.toggle('hidden', !running);
  lockForm(running);

  if (running) {
    // Only fill the form once: repainting every poll would fight typing.
    if (!loaded && st.cfg) {
      writeForm(st.cfg);
      loaded = true;
    }
    $('statReloads').textContent = st.reloads;
    $('statClicks').textContent = st.clicks;
    $('statMatches').textContent = st.matches;
    // Show the reload countdown whenever there is one. Picking the *soonest* of
    // the three was defensible and wrong in practice: the scan interval is a
    // default nobody sets, so a 5m reload beside a 5s scan read as the reload
    // cycling every five seconds. People come here to see their reload timer.
    const due = [
      [st.nextReloadIn, t('popupNextReload', 'next reload')],
      [st.nextClickIn, t('popupNextClick', 'next click')],
      [st.nextMonitorIn, t('popupNextScan', 'next scan')],
    ].filter(([v]) => v != null);
    $('statNext').textContent = paused ? '❙❙' : due.length ? fmt(due[0][0]) : '—';
    $('statNextLabel').textContent = paused || !due.length ? t('popupNext', 'next') : due[0][1];
    $('deadlineLeft').textContent = st.deadlineIn != null
      ? human(st.deadlineIn / 1000) : '—';
    $('deadlineNote').classList.toggle('hidden', st.deadlineIn != null);
    $('deadlineNote').textContent = t('popupNoStopCondition', 'No stop condition on the running job.');

    if (st.lastError) banner(st.lastError, 'err');
    else if (st.lastMatch) banner(t('popupMatchedX', 'Matched: {match}', { match: st.lastMatch }), 'good');
    else if (st.watchArmed === false && !st.cfg?.alertOnFirstScan) {
      // Deliberately silent, not broken — say so, and say what changes it.
      banner(t('popupAlreadyOnPage', 'Your keyword is already on this page, so there is nothing new to '
           + 'report. You will be alerted when it turns up again after a reload.'),
      'warn');
    } else banner('');
  } else {
    $('deadlineLeft').textContent = '—';
    $('deadlineNote').classList.remove('hidden');
    $('deadlineNote').textContent = t('popupCountsDownNote', 'Counts down once this tab is running.');
    if (st.last?.reason) {
      const l = st.last;
      banner(`${l.reason} · ${plural(l.reloads, 'reload')}, ${plural(l.clicks, 'click')}`
        + `, ${plural(l.matches || 0, 'match')}`, l.matches ? 'good' : '');
    }
  }

  // Only while idle: a running job already has the banner's attention, and a
  // promotional line beside live stats reads as clutter, not encouragement.
  $('rateNudge').classList.toggle('hidden', running || !st.rate);
}

async function refresh() {
  const res = await send({ type: 'status' });
  if (res?.ok) paint(res.data);
  const panel = document.querySelector('.tab.on')?.dataset.panel;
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

const hmsSecs = (h, m, s) => (Number(h) || 0) * 3600 + (Number(m) || 0) * 60 + (Number(s) || 0);

/** Plain-language summary of one job's config, for the Tabs panel's expand row. */
function describeJob(j) {
  const c = j.cfg || {};
  const off = t('commonOff', 'off');
  const lines = [];
  if (j.url) lines.push([t('popupDetailPage', 'Page'), j.url]);
  lines.push([t('popupDetailReload', 'Reload'), !c.reloadEnabled ? off
    : c.intervalMode === 'random'
      ? t('popupDetailEveryRandom', 'every {min}–{max}s, random', { min: c.reloadMin, max: c.reloadMax })
      : c.intervalMode === 'custom'
        ? t('popupDetailEveryDur', 'every {dur}', { dur: human(hmsSecs(c.customH, c.customM, c.customS)) })
        : t('popupDetailEverySecs', 'every {sec}s', { sec: c.reloadInterval })]);
  lines.push([t('popupDetailClick', 'Click'), !c.clickEnabled
    ? (c.clickOnMatch ? t('popupDetailOnlyOnMatch', 'only on match') : off)
    : c.clickTrigger === 'interval'
      ? t('popupDetailEverySecs', 'every {sec}s', { sec: c.clickInterval })
      : t('popupDetailAfterEachLoad', 'after each load')]);
  lines.push([t('popupDetailWatch', 'Watch'), !c.monitorEnabled ? off
    : (c.monitorMode === 'found' ? t('popupDetailAlertIfFound', 'alert if found')
      : c.monitorMode === 'lost' ? t('popupDetailAlertIfLost', 'alert if lost')
        : t('popupDetailAlertAnyChange', 'alert on any change'))
      + ((c.keywords || []).length ? ` “${c.keywords.join(', ')}”` : '')]);
  lines.push([t('popupDetailStops', 'Stops'), c.stopMode === 'reloads'
    ? t('popupDetailAfterReloads', 'after {n} reloads', { n: c.maxReloads })
    : c.stopMode === 'duration'
      ? t('popupDetailAfterDur', 'after {dur}', { dur: human(hmsSecs(c.stopAfterH, c.stopAfterM, c.stopAfterS)) })
      : c.stopMode === 'datetime' ? t('popupDetailAtSetTime', 'at a set time')
        : t('popupDetailNever', 'never')]);
  return lines;
}

function jobDetail(j) {
  const d = document.createElement('div');
  d.className = 'jobdetail hidden';
  for (const [k, v] of describeJob(j)) {
    const r = document.createElement('div');
    r.className = 'jdrow';
    const kk = document.createElement('span');
    kk.className = 'jdk';
    kk.textContent = k;
    const vv = document.createElement('span');
    vv.className = 'jdv';
    vv.textContent = v;
    r.append(kk, vv);
    d.appendChild(r);
  }
  return d;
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

// loadTabs() rebuilds the whole list from scratch every 500ms while the Tabs
// panel is open (see refresh()), so a job's expanded detail row has to be
// remembered here rather than on the element itself — the element is thrown
// away and recreated before the next tick, which silently snapped every
// expanded row shut half a second after opening it.
const expandedJobs = new Set();

async function loadTabs() {
  const jr = await send({ type: 'listJobs' });
  const box = $('jobList');
  box.textContent = '';
  $('jobCount').textContent = (jr?.data || []).length;
  $('stopAll').disabled = !(jr?.data || []).length;
  for (const j of (jr?.data || [])) {
    // Same source nextFireIn() feeds the toolbar badge with: the reload, not
    // whichever of reload/click/monitor happens to be soonest — a 5m reload
    // beside a 5s scan must not read as "cycling every 5s" here either.
    const nextBit = !j.paused && j.nextIn != null
      ? ` · ${t('popupNextIn', 'next in {t}', { t: fmt(j.nextIn) })}` : '';
    const d = row(j.host || t('popupTabN', 'tab {id}', { id: j.tabId }),
      `${plural(j.reloads, 'reload')} · ${plural(j.clicks, 'click')} · `
      + `${plural(j.matches, 'match')}${j.paused ? ` · ${t('popupPausedLower', 'paused')}` : ''}${nextBit}`);
    const detail = jobDetail(j);
    const isOpen = expandedJobs.has(j.tabId);
    detail.classList.toggle('hidden', !isOpen);
    // Declared before mini() so the handler can update its own label — mini()
    // wires the click listener at creation time, before this exists otherwise.
    let chevBtn;
    chevBtn = mini(isOpen ? '▴' : '▾',
      isOpen ? t('popupHideSettings', 'Hide settings') : t('popupShowSettings', 'Show settings'), '', () => {
        const open = detail.classList.toggle('hidden') === false;
        if (open) expandedJobs.add(j.tabId); else expandedJobs.delete(j.tabId);
        chevBtn.textContent = open ? '▴' : '▾';
        chevBtn.title = open ? t('popupHideSettings', 'Hide settings') : t('popupShowSettings', 'Show settings');
      });
    d.appendChild(chevBtn);
    d.appendChild(mini('⧉', t('popupDuplicateToNewTab', 'Duplicate to a new tab'), '', async () => {
      const r = await chrome.runtime.sendMessage({ type: 'duplicateJob', tabId: j.tabId });
      if (!r?.ok) banner(r?.error || t('popupCouldNotDuplicate', 'Could not duplicate'));
      loadTabs();
      refresh();
    }));
    d.appendChild(mini(j.paused ? '▶' : '❙❙', j.paused ? t('commonResume', 'Resume') : t('commonPause', 'Pause'), '', async () => {
      await chrome.runtime.sendMessage({ type: j.paused ? 'resume' : 'pause', tabId: j.tabId });
      loadTabs();
      refresh();
    }));
    d.appendChild(mini('✕', t('commonStop', 'Stop'), 'x', async () => {
      await chrome.runtime.sendMessage({ type: 'stop', tabId: j.tabId });
      loadTabs();
      refresh();
    }));
    const wrap = document.createElement('div');
    wrap.className = 'jobwrap';
    wrap.append(d, detail);
    box.appendChild(wrap);
  }

  const ar = await send({ type: 'listAlerts' });
  const abox = $('alertList');
  abox.textContent = '';
  $('alertCount').textContent = (ar?.data || []).length;
  $('clearAlerts').disabled = !(ar?.data || []).length;
  for (const a of (ar?.data || [])) {
    const when = new Date(a.at).toLocaleTimeString();
    const d = row(a.match || a.mode, `${a.host} · ${when}`);
    d.appendChild(mini('↗', t('popupGoToTab', 'Go to tab'), '', () => {
      chrome.tabs.update(a.tabId, { active: true }).catch(() => {});
    }));
    d.appendChild(mini('✕', t('commonDismiss', 'Dismiss'), 'x', async () => {
      await chrome.runtime.sendMessage({ type: 'dismissAlert', at: a.at });
      loadTabs();
    }));
    abox.appendChild(d);
  }
}


// ------------------------------------------------------------------- wiring

all('.tab').forEach((b) =>
  b.addEventListener('click', () => {
    all('.tab').forEach((x) => x.classList.toggle('on', x === b));
    all('.panel').forEach((p) =>
      p.classList.toggle('hidden', p.dataset.panel !== b.dataset.panel));
    $('scroll').scrollTop = 0;
    if (b.dataset.panel === 'tabs') loadTabs();
  }));

/* `.mseg` groups live in the header menu and edit global prefs, not this
   tab's job — they must not be persisted into the site profile. */
all('.seg:not(.mseg)').forEach((g) =>
  g.querySelectorAll('.segb').forEach((b) =>
    b.addEventListener('click', () => {
      seg[g.dataset.group] = b.dataset.v;
      sync();
      persist();
    })));

// Every accordion toggle in the current markup carries class="grp"; ".acc"
// was a leftover from before that rename and matched nothing here.
all('.grp').forEach((a) =>
  a.addEventListener('click', () => {
    a.classList.toggle('open');
    $(a.dataset.acc).classList.toggle('open');
  }));

/* `#menu` holds global preferences with their own writer; running them through
   persist() would save UI cosmetics into the site profile. Same reasoning for
   the "add a new item" form fields below a list (kwInput's original case, now
   joined by the click-target and cookie-rule forms): the field holds a draft
   that isn't part of cfg until its own Add button commits it, so a change
   event on it must not trigger a save of the unrelated cfg it happens to sit
   inside. */
const DRAFT_FIELD_IDS = new Set([
  'kwInput', 'ctSelector', 'ctTrigger', 'crName', 'crValue', 'crAction', 'crTiming',
  'profileNameInput',
  'macroName', 'macroEnabled', 'macroStepType', 'macroStepSelector', 'macroStepValue',
  'macroStepKey', 'macroStepTo', 'macroStepMs', 'macroStepTimeout', 'macroStepUrl',
  'macroStepWaitForLoad',
]);
all('input, select').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.closest('#menu')) return;
    sync();
    if (!DRAFT_FIELD_IDS.has(el.id)) persist();
  }));

/** Must run before the generic handler above persists a bogus tone. */
$('alertTone').addEventListener('change', (e) => {
  if ($('alertTone').value !== ADD_TONE) return;
  e.stopImmediatePropagation();
  $('alertTone').value = lastTone;
  chrome.runtime.openOptionsPage();
}, true);

$('reloadInterval').addEventListener('input', sync);
$('alertVolume').addEventListener('input', sync);
$('voiceRate').addEventListener('input', sync);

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

function addKeyword(v) {
  const kw = (v || '').trim();
  if (!kw || keywords.includes(kw)) return;
  keywords.push(kw);
  // Adding the first keyword is the whole intent; leaving the master switch off
  // and letting the watcher stay silent is a trap nobody reads their way out of.
  if (keywords.length === 1) $('monitorEnabled').checked = true;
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

$('killAlarm').addEventListener('click', async () => {
  const btn = $('killAlarm');
  // Silence has no persistent "on" state the way Pause does, so a click needs
  // its own confirmation that it actually did something — restart the pulse
  // even on a rapid second click by removing the class, forcing a reflow,
  // then re-adding it (re-adding an already-present class does not replay a
  // CSS animation on its own).
  btn.classList.remove('pulse');
  void btn.offsetWidth;
  btn.classList.add('pulse');
  await send({ type: 'killAlarm' });
  banner(t('popupAlertsSilenced', 'Alerts silenced.'), 'good');
});
$('killAlarm').addEventListener('animationend', () => $('killAlarm').classList.remove('pulse'));

$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

/**
 * Report a bug / Request a feature used to be `mailto:` links. Dropped
 * because they depend on the reporter having a default mail app configured
 * at the OS level, which fails silently — no error, the popup just closes
 * and nothing else happens — often enough that it isn't a reliable way to
 * actually hear from anyone. This sends the message itself (via background.js,
 * which does the fetch — see `reportIssue` there), so "did it send" is
 * something Loop can observe and tell the reporter, not a black box.
 */
/**
 * Generic dialog component — `#reportOverlay`'s show/hide/backdrop/Escape
 * mechanics, generalized so a future modal doesn't have to grow its own
 * copy. Any `.dialogoverlay` in the document is wired by this one block; a
 * dialog only needs a `data-dialog-close` button inside it (or its own call
 * to `closeDialog`) to be dismissible.
 */
function openDialog(id) {
  // The header menu's own click handler stops propagation (so a click
  // inside it doesn't also count as "clicked outside, close the menu") —
  // which means a button *inside* the menu that opens a dialog, like
  // Report bug/Feature, never triggers the document-level auto-close
  // either. Without this, the dialog opens right on top of a menu that's
  // still fully rendered underneath it.
  showMenu(false);
  $(id).classList.remove('hidden');
}
function closeDialog(id) { $(id).classList.add('hidden'); }

all('.dialogoverlay').forEach((ov) => {
  // Clicking the dimmed backdrop closes it; clicking the card itself must not.
  ov.addEventListener('click', (e) => { if (e.target === ov) closeDialog(ov.id); });
  ov.querySelectorAll('[data-dialog-close]').forEach((b) =>
    b.addEventListener('click', () => closeDialog(ov.id)));
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = all('.dialogoverlay').find((ov) => !ov.classList.contains('hidden'));
  if (open) closeDialog(open.id);
});

let reportKind = null;

function openReport(kind, prompt) {
  reportKind = kind;
  $('reportTitle').textContent = kind === 'bug'
    ? t('popupReportBugTitle', 'Report a bug') : t('settingsRequestFeature', 'Request a feature');
  $('reportBody').value = prompt;
  $('reportStatus').textContent = '';
  $('reportStatus').className = 'reportstatus';
  $('reportSend').disabled = false;
  $('reportSend').textContent = t('commonSend', 'Send');
  openDialog('reportOverlay');
  $('reportBody').focus();
  $('reportBody').setSelectionRange(prompt.length, prompt.length);
}

$('reportBug').addEventListener('click', () => openReport('bug',
  t('popupReportBugPrompt', 'What happened:\n\n\nWhat you expected instead:\n\n')));
$('requestFeature').addEventListener('click', () => openReport('feature',
  t('popupRequestFeaturePrompt', 'What should Loop do:\n\n')));

$('reportSend').addEventListener('click', async () => {
  const body = $('reportBody').value.trim();
  if (!body) {
    $('reportStatus').textContent = t('popupWriteSomethingFirst', 'Write something first.');
    $('reportStatus').className = 'reportstatus err';
    return;
  }
  $('reportSend').disabled = true;
  $('reportSend').textContent = t('popupSendingEllipsis', 'Sending…');
  $('reportStatus').textContent = '';
  $('reportStatus').className = 'reportstatus';
  const res = await send({ type: 'reportIssue', kind: reportKind, body });
  if (res?.ok) {
    $('reportStatus').textContent = t('popupSentThankYou', 'Sent — thank you!');
    $('reportStatus').className = 'reportstatus good';
    setTimeout(() => closeDialog('reportOverlay'), 1100);
  } else {
    $('reportStatus').textContent = res?.error || t('popupCouldNotSend', 'Could not send — try again.');
    $('reportStatus').className = 'reportstatus err';
    $('reportSend').disabled = false;
    $('reportSend').textContent = t('commonSend', 'Send');
  }
});

const COFFEE_URL = 'https://www.supportkori.com/jashuvo';
// Always reachable from the menu, not gated behind the nudge's usage
// threshold — someone ready to say thanks shouldn't have to wait for it.
$('buyCoffee').addEventListener('click', () => chrome.tabs.create({ url: COFFEE_URL }));

// Every nudge action means "stop asking" — clicking through on either link is
// not a reason to ask again later, and "Not now" is exactly what it says.
$('rateLink').addEventListener('click', () => send({ type: 'dismissReview' }));
$('coffeeNudgeLink').addEventListener('click', () => send({ type: 'dismissReview' }));
$('rateDismiss').addEventListener('click', () => {
  send({ type: 'dismissReview' });
  $('rateNudge').classList.add('hidden');
});

// ------------------------------------------------------------- header menu

/**
 * The menu edits global preferences, not this tab's job, so it writes straight
 * to storage and never goes through readForm()/persist() — mixing the two
 * would save UI cosmetics into every site profile.
 */
async function setPref(patch) {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const next = { ...settings, ...patch };
  await chrome.storage.local.set({ settings: next });
  applyPrefs(next);
}

const menuOpen = () => !$('menu').classList.contains('hidden');

function showMenu(on) {
  $('menu').classList.toggle('hidden', !on);
  $('openMenu').classList.toggle('on', on);
  $('openMenu').setAttribute('aria-expanded', String(on));
}

$('openMenu').addEventListener('click', (e) => {
  e.stopPropagation();
  showMenu(!menuOpen());
});

// Clicking a control inside the menu must not also count as clicking outside.
$('menu').addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', () => showMenu(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menuOpen()) showMenu(false);
});

$('focusMode').addEventListener('change', () =>
  setPref({ focusMode: $('focusMode').checked }));

all('.mseg').forEach((g) =>
  g.querySelectorAll('.segb').forEach((b) =>
    b.addEventListener('click', () => setPref({ [g.dataset.group]: b.dataset.v }))));

// A plain <select>, not a .mseg segment — nine languages don't fit a row of
// buttons. Reloads rather than re-rendering in place, same reasoning as the
// matching listener in settings.js: a language switch touches every
// translated string on the page, not one setting.
$('uiLanguage').addEventListener('change', async () => {
  await setPref({ uiLanguage: $('uiLanguage').value });
  location.reload();
});

/** Apply the options page's cosmetic preferences to this popup. */
function applyPrefs(p) {
  const root = document.documentElement;
  if (!p.theme || p.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', p.theme);
  root.setAttribute('data-density', p.density || 'comfortable');

  $('focusMode').checked = !!p.focusMode;
  $('uiLanguage').value = p.uiLanguage || 'auto';
  for (const [group, value] of [['theme', p.theme || 'system'],
    ['density', p.density || 'comfortable']]) {
    all(`.mseg[data-group="${group}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === value));
  }

  // Focus mode hides only the secondary tabs, never one that can trap you.
  const advanced = ['timer', 'tabs'];
  all('.tab').forEach((b) =>
    b.classList.toggle('hidden', !!p.focusMode && advanced.includes(b.dataset.panel)));
  if (p.focusMode && advanced.includes(document.querySelector('.tab.on')?.dataset.panel)) {
    document.querySelector('.tab[data-panel="interval"]').click();
  }

  {
    const presets = Array.isArray(p.presets) && p.presets.length
      ? p.presets : [5, 10, 30, 60, 300, 600, 1800];
    const box = $('presets');
    box.textContent = '';
    for (const sec of presets) {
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
  if (!res?.ok) return banner(res?.error || t('popupCouldNotOpenPicker', 'Could not open the picker'));
  window.close(); // the popup must close so the page can receive the click
});

$('pickScope').addEventListener('click', async () => {
  const res = await send({ type: 'pick', forField: 'monitorScope' });
  if (!res?.ok) return banner(res?.error || t('popupCouldNotOpenPicker', 'Could not open the picker'));
  window.close();
});

$('test').addEventListener('click', async () => {
  const res = await send({ type: 'testClick', cfg: readForm() });
  banner(res?.ok ? t('popupClickSent', 'Click sent.') : res?.error || t('popupClickFailed', 'Click failed'),
    res?.ok ? 'good' : 'err');
});

$('testWatch').addEventListener('click', async () => {
  const res = await send({ type: 'testMonitor', cfg: readForm() });
  if (!res?.ok) return banner(res.error || t('popupScanFailed', 'Scan failed'));
  const hits = res.data.hits;
  banner(hits.length ? t('popupPresentNow', 'Present now: {list}', { list: hits.join(', ') })
    : t('popupNoKeywordsPresent', 'No keywords present right now'),
  hits.length ? 'good' : '');
});

$('testSound').addEventListener('click', async () => {
  const res = await send({ type: 'testAlert', cfg: readForm() });
  if (!res?.ok) banner(res?.error || t('popupCouldNotPlaySound', 'Could not play the sound'));
});

/**
 * speechSynthesis.getVoices() only exists in a real document, never a service
 * worker — so the picker is populated here (and in settings.js) directly,
 * even though the actual announcement plays through the offscreen document.
 *
 * Chrome can return an empty list the first time it's called and only fill it
 * in once `onvoiceschanged` fires, whenever that is — some platforms (this
 * project's own headless test Chrome included) have zero voices and never
 * fire it at all. Blocking the rest of popup init on that would make every
 * popup open a little slower for a feature most jobs don't use, so this does
 * NOT block init() the way loadCustomTones() does for the analogous tone
 * list. Instead, writeForm() records the profile's actual voiceName in
 * `profileVoiceName`, and paintVoices() re-applies *that* — not whatever the
 * select happens to hold — every time it (re)paints, including whenever
 * voices show up late. That is what stops the failure mode the blocking
 * version was guarding against: persist() saving "no voice" over a real
 * saved one just because the option didn't exist yet when writeForm() ran.
 */
let profileVoiceName = '';

function paintVoices() {
  if (typeof speechSynthesis === 'undefined') return;
  const sel = $('voiceName');
  sel.length = 1; // keep the "Default voice" placeholder
  for (const v of speechSynthesis.getVoices()) {
    const opt = document.createElement('option');
    opt.value = v.name;
    opt.textContent = `${v.name} (${v.lang})`;
    sel.appendChild(opt);
  }
  sel.value = profileVoiceName;
}

function loadVoices() {
  if (typeof speechSynthesis === 'undefined') return Promise.resolve();
  if (speechSynthesis.getVoices().length) { paintVoices(); return Promise.resolve(); }
  return new Promise((resolve) => {
    speechSynthesis.onvoiceschanged = () => { paintVoices(); resolve(); };
    // Some platforms have zero voices and never fire the event at all.
    setTimeout(resolve, 300);
  });
}

$('testVoice').addEventListener('click', async () => {
  const res = await send({ type: 'testVoice', cfg: readForm() });
  if (!res?.ok) banner(res?.error || t('popupCouldNotSpeak', 'Could not read the alert aloud'));
});

/**
 * Endpoints are global and edited in Settings; the popup only says whether this
 * site uses them. Deep-linked so the list is on screen and flagged on arrival,
 * rather than dropping you at the top of a settings page to go hunting.
 */
$('openHooks').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#webhooks') });
  window.close();
});

$('manageTemplates').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#templates') });
  window.close();
});

/** Populates the "Apply a saved template" select — templates live in prefs, managed in Settings. */
async function paintTemplates() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const templates = settings.keywordTemplates || [];
  const sel = $('kwTemplateSelect');
  sel.length = 1; // keep the placeholder option, drop the rest
  templates.forEach((tpl, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = `${tpl.name || t('settingsTemplateDefault', 'Template')} (${(tpl.keywords || []).length})`;
    sel.appendChild(opt);
  });
}

$('kwTemplateSelect').addEventListener('change', async () => {
  const i = $('kwTemplateSelect').value;
  if (i === '') return;
  const { settings = {} } = await chrome.storage.local.get('settings');
  const tpl = (settings.keywordTemplates || [])[Number(i)];
  $('kwTemplateSelect').value = '';
  if (!tpl) return;
  // Replaces the current list rather than appending — applying a template is
  // "use this set", not "add these to whatever's already there"; Clear all
  // already covers the append-by-hand case for anyone who wants both.
  keywords = [...(tpl.keywords || [])];
  seg.matchType = tpl.matchType || 'text';
  renderKeywords();
  sync();
  persist();
});

$('profileManage').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#profiles') });
  window.close();
});

/** Populates the "Apply a saved profile" select — profiles live in prefs, managed in Settings. */
async function paintProfiles() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const profiles = settings.settingsProfiles || [];
  const sel = $('profileApply');
  sel.length = 1; // keep the placeholder option, drop the rest
  profiles.forEach((prof, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = prof.name || t('settingsProfileDefault', 'Profile');
    sel.appendChild(opt);
  });
}

$('profileApply').addEventListener('change', async () => {
  const i = $('profileApply').value;
  if (i === '') return;
  const { settings = {} } = await chrome.storage.local.get('settings');
  const prof = (settings.settingsProfiles || [])[Number(i)];
  $('profileApply').value = '';
  if (!prof?.cfg) return;
  writeForm(prof.cfg);
  persist();
});

$('profileSaveBtn').addEventListener('click', async () => {
  const name = $('profileNameInput').value.trim();
  const note = $('profileNote');
  if (!name) {
    note.textContent = t('popupProfileNeedName', 'Enter a name first');
    return;
  }
  // Read-modify-write on the shared settings object, the same round trip
  // settings.js's own persist() does — the popup has no standing prefs
  // object of its own to keep in sync, so each save/apply here fetches
  // fresh rather than risking a stale copy overwriting a concurrent edit.
  const { settings = {} } = await chrome.storage.local.get('settings');
  const profiles = [...(settings.settingsProfiles || [])];
  profiles.push({ name, cfg: readForm() });
  await chrome.storage.local.set({ settings: { ...settings, settingsProfiles: profiles } });
  $('profileNameInput').value = '';
  note.textContent = t('settingsHookSaved', 'Saved.');
  await paintProfiles();
});

/** Populates the "Use a ready-made expression" select from the static EXPRESSION_LIBRARY. */
function paintLibrary() {
  const sel = $('kwLibrarySelect');
  sel.length = 1; // keep the placeholder option
  EXPRESSION_LIBRARY.forEach((entry, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = entry.name;
    opt.title = entry.hint || '';
    sel.appendChild(opt);
  });
}

$('kwLibrarySelect').addEventListener('change', () => {
  const i = $('kwLibrarySelect').value;
  $('kwLibrarySelect').value = '';
  if (i === '') return;
  const entry = EXPRESSION_LIBRARY[Number(i)];
  if (!entry) return;
  // Same "replace, don't append" rule as applying a saved template — a
  // starter pattern is meant to be edited into place, not stacked onto
  // whatever was already there.
  keywords = entry.pattern.split('\n').filter(Boolean);
  seg.matchType = entry.matchType;
  renderKeywords();
  sync();
  persist();
});

/** "2 endpoints, 1 off" reads better than a number the user has to interpret. */
async function paintHookCount() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const hooks = (settings.webhooks || []).filter((h) => h.url);
  const on = hooks.filter((h) => h.enabled !== false).length;
  const el = $('hookCount');
  if (!hooks.length) {
    el.textContent = t('popupNoEndpointsYet', 'No endpoints yet — set one up in Settings');
    return;
  }
  const off = hooks.length - on;
  el.textContent = `${plural(on, 'endpoint')} ${t('commonOn', 'on')}`
    + (off ? `, ${off} ${t('commonOff', 'off')}` : '');
}

/**
 * Rules live under their own top-level storage key (RULES_KEY in
 * background.js), not nested in `settings` — same direct-storage-read
 * shortcut paintHookCount() above takes for webhooks, so this needs no
 * message round trip either.
 */
async function paintScheduleCount() {
  const { rules = [] } = await chrome.storage.local.get('rules');
  const active = rules.filter((r) => r.enabled !== false && r.schedule?.enabled).length;
  $('schedCount').textContent = t('popupSchedulesActive', '{n} active', { n: active });
}

$('stopAll').addEventListener('click', async () => {
  await send({ type: 'stopAll' });
  loadTabs();
  refresh();
});

$('clearAlerts').addEventListener('click', async () => {
  await send({ type: 'clearAlerts' });
  loadTabs();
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
    if (!res?.ok) return banner(res?.error || t('popupCouldNotStart', 'Could not start'));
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
  // Uploading lives on the settings page, which is a long way from the person
  // looking at this list wondering where their own sound went.
  const add = document.createElement('option');
  add.value = ADD_TONE;
  add.textContent = sounds.length ? t('popupAddAnother', 'Add another…') : t('popupAddYourOwn', 'Add your own…');
  add.dataset.custom = '1';
  sel.appendChild(add);
}

(async function init() {
  gateUnavailableFeatures();
  const got = await chrome.storage.local.get('settings');
  await i18nInit(got.settings?.uiLanguage);
  i18nApplyDom();
  applyPrefs(got.settings || {});
  await paintHookCount();
  await paintScheduleCount();
  await paintTemplates();
  await paintProfiles();
  paintLibrary();
  await loadCustomTones(); // before the profile loads, so its tone can be selected
  loadVoices(); // deliberately not awaited — see paintVoices()'s comment

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  tabId = tab.id;

  try {
    const u = new URL(tab.url);
    $('host').textContent = u.host + u.pathname;
    pageKey = u.origin + u.pathname;
    $('autoStartNote').textContent = t('popupAutoStartNoteX', 'Start by itself whenever {path} opens', { path: u.pathname });
  } catch {
    $('host').textContent = t('popupUnsupportedPage', 'unsupported page');
  }
  $('ver').textContent = `v${chrome.runtime.getManifest().version}`;
  await syncAutoStart();
  await paintAutoStartWhy();

  const sc = await send({ type: 'profileScope' });
  $('scopeSite').checked = sc?.data?.scope === 'site';

  const prof = await send({ type: 'loadProfile' });
  if (prof?.ok) {
    writeForm(prof.data);
    loaded = true;
  }
  await restoreMacroRecording();

  await refresh();
  ticker = setInterval(refresh, 500);
})();


// ------------------------------------------------- autostart for this page

/** The Autostart list is a global preference; this toggle edits one entry. */
async function syncAutoStart() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const list = settings.autoStartUrls || [];
  $('autoStartThis').checked = !!pageKey && list.includes(pageKey);
}

/**
 * The last decision auto-start made about *this* page, shown right under the
 * switch. Sending people to a settings page to find out why nothing happened is
 * how "it just doesn't work" goes unanswered for days.
 */
async function paintAutoStartWhy() {
  const el = $('autoStartWhy');
  const res = await send({ type: 'autoStartLog' });
  const mine = (res?.data || []).find((r) => r.url && pageKey && r.url.startsWith(pageKey));
  if (!mine) return el.classList.add('hidden');
  const when = new Date(mine.at).toLocaleTimeString();
  el.textContent = mine.outcome === 'started'
    ? t('popupLastCheckedStarted', 'Last checked {when}: started.', { when })
    // mine.detail comes from the autostart log in background.js and stays
    // English for now — see CLAUDE.md's autoStartLog note; it is diagnostic
    // text for a power-user feature, not yet part of this translation pass.
    : t('popupLastCheckedNotStarted', 'Last checked {when}: did not start — {detail}',
      { when, detail: mine.detail });
  el.classList.toggle('warn', mine.outcome !== 'started');
  el.classList.remove('hidden');
}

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
    await paintAutoStartWhy();
    banner(r?.ok ? t('popupAutostartOnRunning', 'Autostart on — running now.')
      : r?.error || t('popupAutostartSavedNotStarted', 'Autostart saved, but this tab could not start.'),
    r?.ok ? 'good' : 'err');
    await refresh();
  } else {
    banner(t('popupAutostartRemoved', 'Autostart removed for this page.'), 'good');
  }
});

$('openSchedules').addEventListener('click', () =>
  chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#schedules') }));
