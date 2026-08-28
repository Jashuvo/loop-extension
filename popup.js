'use strict';

const $ = (id) => document.getElementById(id);
const all = (sel) => [...document.querySelectorAll(sel)];

// Both are Chrome-only WebExtension APIs with no Firefox equivalent — not a
// permission the user can grant, the browser genuinely doesn't have them.
// Hiding the controls here is honest UI; background.js's own guards are what
// actually stop a bad config from doing anything if this ever gets bypassed.
const CAN_CLICK = typeof chrome !== 'undefined' && !!chrome.debugger;
const CAN_SOUND = typeof chrome !== 'undefined' && !!chrome.offscreen;

function gateUnavailableFeatures() {
  if (!CAN_CLICK) {
    $('clickGrpTrigger').classList.add('hidden');
    $('clickGrp').classList.add('hidden');
    $('clickUnavailableNote').classList.remove('hidden');
  }
  if (!CAN_SOUND) {
    $('soundStack').classList.add('hidden');
    $('soundUnavailableNote').classList.remove('hidden');
  }
}

const NUMBERS = [
  'reloadInterval', 'reloadMin', 'reloadMax', 'customH', 'customM', 'customS',
  'maxReloads', 'stopAfterH', 'stopAfterM', 'stopAfterS',
  'x', 'y', 'clickInterval', 'clickDelay', 'clickCount',
  'monitorInterval', 'alertRepeat', 'jitter', 'soundSeconds', 'interactionDelay',
];
const BOOLS = [
  'reloadEnabled', 'bypassCache', 'keepAwake', 'visualTimer', 'clickEnabled', 'humanMove',
  'monitorEnabled', 'caseSensitive', 'skipRepeat',
  'alertNotify', 'alertSound', 'alertFocus', 'alertHighlight',
  'clickOnMatch', 'alarmOnCaptcha', 'alarmOnError',
  'scrollRestore', 'ignoreInputs', 'webhookEnabled', 'alertOnFirstScan',
  'scanBeforeReload',
];
const TEXTS = ['selector', 'monitorScope', 'stopAt', 'soundUrl'];

/** Segmented controls, keyed by their data-group. */
const SEG_KEYS = [
  'intervalMode', 'stopMode', 'clickMode', 'clickTrigger',
  'monitorMode', 'matchType', 'matchSource', 'onDetect', 'timerPosition',
  'soundLength', 'urlMode', 'interactionAction',
];

const SCAN_NOTE = {
  text: 'Reads every text node in the page, including hidden, collapsed and '
      + 'scrolled-away content, and same-origin frames.',
  visible: 'Only what is actually rendered on screen.',
  html: 'Raw markup, so attributes and hidden nodes count. Slower.',
};

const POS_NAME = {
  topLeft: 'Top left',
  topRight: 'Top right',
  center: 'Centre',
  bottomLeft: 'Bottom left',
  bottomRight: 'Bottom right',
};

const LENGTH_NOTE = {
  once: 'Plays the tone once and stops.',
  seconds: 'Keeps repeating for the number of seconds above.',
  until: 'Keeps repeating until you click or close the notification.',
};

const INTERACT_NOTE = {
  off: '',
  pause: 'A click or keypress pauses the job until you resume it.',
  stop: 'A click or keypress stops the job outright.',
  restart: 'A click or keypress pushes the countdown back to a full interval.',
};

const MODE_NOTE = {
  found: 'Alerts the moment a keyword shows up.',
  lost: 'Alerts when a keyword that was there disappears.',
  changed: 'Alerts on any change in the watched area — no keywords needed.',
};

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
let lastTone = 'chime';

const send = (msg) => chrome.runtime.sendMessage({ tabId, ...msg });
const scope = () => ($('scopeSite').checked ? 'site' : 'page');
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

function sync() {
  for (const k of SEG_KEYS) {
    all(`[data-group="${k}"] .segb`).forEach((b) =>
      b.classList.toggle('on', b.dataset.v === seg[k]));
  }

  $('heroFixed').classList.toggle('hidden', seg.intervalMode !== 'fixed');
  $('heroRandom').classList.toggle('hidden', seg.intervalMode !== 'random');
  $('heroCustom').classList.toggle('hidden', seg.intervalMode !== 'custom');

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
  $('posName').textContent = POS_NAME[seg.timerPosition] || POS_NAME.bottomRight;
  $('modeNote').textContent = MODE_NOTE[seg.monitorMode] || '';
  $('scanNote').textContent = SCAN_NOTE[seg.matchSource] || '';
  $('scopeNote').textContent = $('scopeSite').checked
    ? 'On: every page on this site shares these settings'
    : 'Off: these settings apply to this page only';
  $('volPct').textContent = `${$('alertVolume').value}%`;
  $('urlModeNote').textContent = seg.urlMode === 'original'
    ? 'Goes back to the URL you started on'
    : 'Keeps reloading wherever the page ends up';
  $('interactDelayRow').classList.toggle('hidden', seg.interactionAction !== 'restart');
  $('ignoreInputsRow').classList.toggle('hidden', seg.interactionAction === 'off');
  $('soundUrlRow').classList.toggle('hidden', $('alertTone').value !== 'url');
  $('soundSecsRow').classList.toggle('hidden', seg.soundLength !== 'seconds');
  $('lengthNote').textContent = seg.soundLength === 'until' && !$('alertNotify').checked
    ? 'Turn the desktop notification on, or there is nothing to dismiss.'
    : LENGTH_NOTE[seg.soundLength] || LENGTH_NOTE.once;
  if ($('alertTone').value !== ADD_TONE) lastTone = $('alertTone').value;
  $('kwEmpty').classList.toggle('hidden',
    keywords.length > 0 || seg.monitorMode === 'changed');
  $('kwTools').classList.toggle('hidden', keywords.length === 0);
  $('kwBlock').classList.toggle('off', !$('monitorEnabled').checked);

  const cycled = $('scanBeforeReload').checked && $('reloadEnabled').checked;
  $('recheckRow').classList.toggle('off', cycled);
  $('recheckOff').classList.toggle('hidden', !cycled);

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

  $('toggleLabel').textContent = running ? (paused ? 'Paused' : 'Stop') : 'Start';
  $('toggle').classList.toggle('running', running);
  // Paused is a state you sit in; the main button is the thing being looked at,
  // so it has to say so rather than leaving it to a 40px icon beside it.
  $('toggle').classList.toggle('halted', running && paused);
  $('pause').classList.toggle('hidden', !running);
  $('pause').classList.toggle('paused', paused);
  $('pause').title = paused ? 'Resume' : 'Pause';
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
      [st.nextReloadIn, 'next reload'],
      [st.nextClickIn, 'next click'],
      [st.nextMonitorIn, 'next scan'],
    ].filter(([v]) => v != null);
    $('statNext').textContent = paused ? '❙❙' : due.length ? fmt(due[0][0]) : '—';
    $('statNextLabel').textContent = paused || !due.length ? 'next' : due[0][1];
    $('deadlineLeft').textContent = st.deadlineIn != null
      ? human(st.deadlineIn / 1000) : '—';
    $('deadlineNote').classList.toggle('hidden', st.deadlineIn != null);
    $('deadlineNote').textContent = 'No stop condition on the running job.';

    if (st.lastError) banner(st.lastError, 'err');
    else if (st.lastMatch) banner(`Matched: ${st.lastMatch}`, 'good');
    else if (st.watchArmed === false && !st.cfg?.alertOnFirstScan) {
      // Deliberately silent, not broken — say so, and say what changes it.
      banner('Your keyword is already on this page, so there is nothing new to '
           + 'report. You will be alerted when it turns up again after a reload.',
      'warn');
    } else banner('');
  } else {
    $('deadlineLeft').textContent = '—';
    $('deadlineNote').classList.remove('hidden');
    $('deadlineNote').textContent = 'Counts down once this tab is running.';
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

const hmsSecs = (h, m, s) => (Number(h) || 0) * 3600 + (Number(m) || 0) * 60 + (Number(s) || 0);

/** Plain-language summary of one job's config, for the Tabs panel's expand row. */
function describeJob(j) {
  const c = j.cfg || {};
  const lines = [];
  if (j.url) lines.push(['Page', j.url]);
  lines.push(['Reload', !c.reloadEnabled ? 'off'
    : c.intervalMode === 'random' ? `every ${c.reloadMin}–${c.reloadMax}s, random`
      : c.intervalMode === 'custom' ? `every ${human(hmsSecs(c.customH, c.customM, c.customS))}`
        : `every ${c.reloadInterval}s`]);
  lines.push(['Click', !c.clickEnabled
    ? (c.clickOnMatch ? 'only on match' : 'off')
    : c.clickTrigger === 'interval' ? `every ${c.clickInterval}s` : 'after each load']);
  lines.push(['Watch', !c.monitorEnabled ? 'off'
    : (c.monitorMode === 'found' ? 'alert if found' : c.monitorMode === 'lost' ? 'alert if lost' : 'alert on any change')
      + ((c.keywords || []).length ? ` “${c.keywords.join(', ')}”` : '')]);
  lines.push(['Stops', c.stopMode === 'reloads' ? `after ${c.maxReloads} reloads`
    : c.stopMode === 'duration' ? `after ${human(hmsSecs(c.stopAfterH, c.stopAfterM, c.stopAfterS))}`
      : c.stopMode === 'datetime' ? 'at a set time'
        : 'never']);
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

async function loadTabs() {
  const jr = await send({ type: 'listJobs' });
  const box = $('jobList');
  box.textContent = '';
  $('jobCount').textContent = (jr?.data || []).length;
  $('stopAll').disabled = !(jr?.data || []).length;
  for (const j of (jr?.data || [])) {
    const d = row(j.host || `tab ${j.tabId}`,
      `${plural(j.reloads, 'reload')} · ${plural(j.clicks, 'click')} · `
      + `${plural(j.matches, 'match')}${j.paused ? ' · paused' : ''}`);
    const detail = jobDetail(j);
    // Declared before mini() so the handler can update its own label — mini()
    // wires the click listener at creation time, before this exists otherwise.
    let chevBtn;
    chevBtn = mini('▾', 'Show settings', '', () => {
      const open = detail.classList.toggle('hidden') === false;
      chevBtn.textContent = open ? '▴' : '▾';
      chevBtn.title = open ? 'Hide settings' : 'Show settings';
    });
    d.appendChild(chevBtn);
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
    d.appendChild(mini('↗', 'Go to tab', '', () => {
      chrome.tabs.update(a.tabId, { active: true }).catch(() => {});
    }));
    d.appendChild(mini('✕', 'Dismiss', 'x', async () => {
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

all('.acc, .grp').forEach((a) =>
  a.addEventListener('click', () => {
    a.classList.toggle('open');
    $(a.dataset.acc).classList.toggle('open');
  }));

/* `#menu` holds global preferences with their own writer; running them through
   persist() would save UI cosmetics into the site profile. */
all('input, select').forEach((el) =>
  el.addEventListener('change', () => {
    if (el.closest('#menu')) return;
    sync();
    if (el.id !== 'kwInput') persist();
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
  await send({ type: 'killAlarm' });
  banner('Alerts silenced.', 'good');
});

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
let reportKind = null;

function openReport(kind, prompt) {
  reportKind = kind;
  $('reportTitle').textContent = kind === 'bug' ? 'Report a bug' : 'Request a feature';
  $('reportBody').value = prompt;
  $('reportStatus').textContent = '';
  $('reportStatus').className = 'reportstatus';
  $('reportSend').disabled = false;
  $('reportSend').textContent = 'Send';
  $('reportOverlay').classList.remove('hidden');
  $('reportBody').focus();
  $('reportBody').setSelectionRange(prompt.length, prompt.length);
}

$('reportBug').addEventListener('click', () => openReport('bug',
  'What happened:\n\n\nWhat you expected instead:\n\n'));
$('requestFeature').addEventListener('click', () => openReport('feature',
  'What should Loop do:\n\n'));

$('reportCancel').addEventListener('click', () => $('reportOverlay').classList.add('hidden'));
// Clicking the dimmed backdrop is the same as Cancel; clicking the card itself must not be.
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
    $('reportStatus').textContent = 'Write something first.';
    $('reportStatus').className = 'reportstatus err';
    return;
  }
  $('reportSend').disabled = true;
  $('reportSend').textContent = 'Sending…';
  $('reportStatus').textContent = '';
  $('reportStatus').className = 'reportstatus';
  const res = await send({ type: 'reportIssue', kind: reportKind, body });
  if (res?.ok) {
    $('reportStatus').textContent = 'Sent — thank you!';
    $('reportStatus').className = 'reportstatus good';
    setTimeout(() => $('reportOverlay').classList.add('hidden'), 1100);
  } else {
    $('reportStatus').textContent = res?.error || 'Could not send — try again.';
    $('reportStatus').className = 'reportstatus err';
    $('reportSend').disabled = false;
    $('reportSend').textContent = 'Send';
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

/** Apply the options page's cosmetic preferences to this popup. */
function applyPrefs(p) {
  const root = document.documentElement;
  if (!p.theme || p.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', p.theme);
  root.setAttribute('data-density', p.density || 'comfortable');

  $('focusMode').checked = !!p.focusMode;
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

/**
 * Endpoints are global and edited in Settings; the popup only says whether this
 * site uses them. Deep-linked so the list is on screen and flagged on arrival,
 * rather than dropping you at the top of a settings page to go hunting.
 */
$('openHooks').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#webhooks') });
  window.close();
});

/** "2 endpoints, 1 off" reads better than a number the user has to interpret. */
async function paintHookCount() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const hooks = (settings.webhooks || []).filter((h) => h.url);
  const on = hooks.filter((h) => h.enabled !== false).length;
  const el = $('hookCount');
  if (!hooks.length) {
    el.textContent = 'No endpoints yet — set one up in Settings';
    return;
  }
  const off = hooks.length - on;
  el.textContent = `${plural(on, 'endpoint')} on${off ? `, ${off} off` : ''}`;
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
  // Uploading lives on the settings page, which is a long way from the person
  // looking at this list wondering where their own sound went.
  const add = document.createElement('option');
  add.value = ADD_TONE;
  add.textContent = sounds.length ? 'Add another…' : 'Add your own…';
  add.dataset.custom = '1';
  sel.appendChild(add);
}

(async function init() {
  gateUnavailableFeatures();
  const got = await chrome.storage.local.get('settings');
  applyPrefs(got.settings || {});
  await paintHookCount();
  await loadCustomTones(); // before the profile loads, so its tone can be selected

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  tabId = tab.id;

  try {
    const u = new URL(tab.url);
    $('host').textContent = u.host + u.pathname;
    pageKey = u.origin + u.pathname;
    $('autoStartNote').textContent = `Start by itself whenever ${u.pathname} opens`;
  } catch {
    $('host').textContent = 'unsupported page';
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
    ? `Last checked ${when}: started.`
    : `Last checked ${when}: did not start — ${mine.detail}`;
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
    banner(r?.ok ? 'Autostart on — running now.'
      : r?.error || 'Autostart saved, but this tab could not start.',
    r?.ok ? 'good' : 'err');
    await refresh();
  } else {
    banner('Autostart removed for this page.', 'good');
  }
});

$('openSchedules').addEventListener('click', () => chrome.runtime.openOptionsPage());
