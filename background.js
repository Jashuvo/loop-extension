'use strict';

// Defines i18nInit/i18nApplyDom/t as plain globals in this worker's scope —
// same file popup.html/settings.html load via <script src>, just pulled in
// with importScripts() instead since a service worker has no DOM to tag.
importScripts('i18n.js');

/**
 * Service worker: owns all running jobs.
 *
 * One "job" == one tab. A job can auto-reload the tab, auto-click inside it,
 * watch it for keywords, or any combination. Clicks go through the Chrome
 * DevTools Protocol (Input.dispatchMouseEvent) so the page receives genuine
 * input events with isTrusted === true, at real viewport coordinates.
 */

const SESSION_KEY = 'jobs';
const SUPPRESS_KEY = 'suppressed';
const RULES_KEY = 'rules';
const ALERTS_KEY = 'alerts';
// A `chrome.action.default_popup` closes the instant its user clicks
// anywhere outside it — including the very page a macro recording needs
// them to interact with. The popup cannot hold the in-progress step list in
// memory the way it holds `clickTargets`/`cookieRules` drafts, because it
// will not still be open by the time there is anything to record. This key
// is the recording's real home: background.js appends to it as
// `macroStepRecorded` messages arrive, and the popup only ever reads it back
// (on Stop, and on reopen mid-recording), never accumulates it itself.
const MACRO_REC_KEY = 'macroRecording'; // {tabId, steps} | null
// Two clicks a moment apart can each trigger their own onMessage delivery
// before the first's read-modify-write of MACRO_REC_KEY finishes — without
// serializing, both read the same starting array and the second's write
// clobbers the first's step, silently dropping it. Every append chains onto
// this instead of racing chrome.storage.session directly.
let macroRecordQueue = Promise.resolve();
// Mirrors MACRO_REC_KEY's tabId in memory so paintBadges()'s once-a-second
// tick can skip that tab synchronously — a storage read per tick, on every
// running job, just to answer "is this the recording tab" would be the wrong
// trade for something that changes only twice per recording (start, stop).
let recordingTabId = null;
const REVIEW_KEY = 'reviewPrompt';
const KEEPALIVE_MS = 20000;
const HEARTBEAT_ALARM = 'mcr-heartbeat';
const SCHEDULE_ALARM = 'mcr-schedule';
const CDP_VERSION = '1.3';
/** How long a matched word stays lit, and the reload is held off for. */
const HIGHLIGHT_MS = 8000;

/**
 * Web3Forms's own docs call this "a public key, safe in client-side code" —
 * it identifies which inbox a submission is forwarded to, nothing more, and
 * carries no ability to read anything back. `mailto:` was tried first and
 * dropped: it depends on the reporter having a default mail app configured
 * at the OS level, which fails silently (no error, nothing visibly wrong)
 * often enough that it isn't a reliable way to hear from anyone. This POSTs
 * straight from the extension instead, so "did it send" is something Loop
 * can actually observe and report back on.
 */
const REPORT_KEY = '218981bb-6164-48c5-80c4-ff45898bf13b';

async function reportIssue(kind, body) {
  const m = chrome.runtime.getManifest();
  const label = kind === 'bug' ? 'bug report' : 'feature request';
  const res = await fetch('https://api.web3forms.com/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      access_key: REPORT_KEY,
      from_name: 'Loop',
      subject: `Loop ${m.version} — ${label}`,
      message: `${body}\n\n—\nLoop ${m.version} · ${navigator.userAgent}`,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success !== true) {
    // data.message, when present, is Web3Forms's own English API response —
    // not ours to translate. The fallback is.
    throw new Error(data.message || t('bgErrWeb3FormsHttp', 'Web3Forms returned HTTP {status}', { status: res.status }));
  }
}

const DEFAULTS = {
  // reloading
  reloadEnabled: true,
  intervalMode: 'fixed', // 'fixed' | 'random' | 'custom'
  reloadInterval: 30,
  reloadMin: 15,
  reloadMax: 60,
  customH: 0,
  customM: 5,
  customS: 0,
  bypassCache: false,
  // 'full' is a real chrome.tabs.reload() — everything this codebase has
  // ever assumed about a reload (isFreshDocument, scroll restore, the
  // debugger reattaching) is built on that being a genuine navigation.
  // 'xhr' instead fetches the page's own URL and swaps fresh markup into
  // the live DOM in place — no navigation, so none of that machinery fires
  // or needs to; see doXhrRefresh()'s own comment for exactly what that
  // does and does not require redoing. Best for server-rendered content;
  // a region a page's own script draws (a chart, a SPA view) will not
  // redraw, because inserting a <script> tag via innerHTML never runs it.
  reloadMode: 'full', // 'full' | 'xhr'
  // Which part to swap in 'xhr' mode. Blank means the whole <body>.
  xhrSelector: '',
  keepAwake: false,
  visualTimer: false,
  scrollRestore: true,
  // Seconds before the *first* reload only. 0 behaves exactly as before —
  // every reload after the first always uses the normal interval regardless
  // of this value; see the comment in startJob().
  startDelay: 0,
  // 'datetime' computes the same "first reload only" delay from startAt
  // instead of startDelay — see startDelayMs(). Absent on every profile
  // saved before this existed, which is why the check is ===  'datetime'
  // rather than === 'delay': a missing field must behave exactly like
  // 'delay' always has, with zero migration.
  startMode: 'delay', // 'delay' | 'datetime'
  startAt: '', // 'YYYY-MM-DDTHH:MM'
  // 'follow' keeps reloading wherever the page ended up; 'original' returns to
  // the URL the job was started on after any redirect or in-page navigation.
  urlMode: 'follow',
  // What a click or keypress in the page does to the countdown.
  interactionAction: 'off', // 'off' | 'pause' | 'stop' | 'restart'
  interactionDelay: 0,
  ignoreInputs: true,
  // 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'center'
  timerPosition: 'bottomRight',

  // when to give up
  stopMode: 'never', // 'never' | 'count' | 'duration' | 'datetime'
  maxReloads: 0,
  stopAfterH: 0,
  stopAfterM: 10,
  stopAfterS: 0,
  stopAt: '', // 'YYYY-MM-DDTHH:MM'

  // clicking
  clickEnabled: false,
  clickMode: 'coords', // 'coords' | 'selector'
  x: 100,
  y: 100,
  selector: '',
  clickTrigger: 'interval', // 'interval' | 'afterLoad'
  clickInterval: 10,
  clickDelay: 2,
  clickCount: 1,

  // watching
  monitorEnabled: false,
  keywords: [],
  matchType: 'text', // 'text' | 'regex' | 'selector' | 'xpath'
  // 'any' (OR, default) fires 'found' when at least one keyword is present
  // and 'lost' when at least one is *not* (== all present is the baseline);
  // 'all' (AND) requires every keyword present for 'found', and flips 'lost'
  // to fire the moment even one goes missing rather than waiting for all of
  // them to. Deliberately does not touch monitorMode: === 'changed', which
  // has no keywords to combine.
  matchLogic: 'any', // 'any' | 'all'
  monitorMode: 'found', // 'found' | 'lost' | 'changed'
  monitorScope: '',
  matchSource: 'text', // 'text' (all DOM text) | 'visible' | 'html'
  caseSensitive: false,
  // 0 = do not poll at all. Polling is what makes the watcher react to the
  // user's own clicks, so the cycle-based scan below is the default instead.
  monitorInterval: 0,
  // Opt-in, off by default: a MutationObserver in the page reports a scan
  // opportunity between reloads instead of waiting for the next cycle. It is
  // NOT the same mechanism `monitorInterval` polling used to be — see
  // watchDom()'s own comment for how it specifically avoids firing on the
  // user's own clicks, which is the exact bug that killed timer-based polling.
  instantDetection: false,
  // 'advanced' (default) keeps the SUPPRESS_MS guard in watchDom() — a
  // mutation caused by the user's own click/keydown/wheel/input is ignored.
  // 'basic' trades that guard away on purpose, matching a faster-but-noisier
  // style some competing extensions use — see CLAUDE.md for why this must
  // never be silently "fixed" by re-adding the guard for basic mode.
  instantDetectionEngine: 'advanced', // 'advanced' | 'basic'
  // Check the page immediately before each reload, and alert *then* — so the
  // highlight is on screen while you can still see it, and the reload follows.
  scanBeforeReload: true,
  // Shifts the whole AFTER_LOAD_SWEEP schedule later by N seconds. 0 (the
  // default) leaves the sweep exactly as it was — a scan the instant the
  // page reports 'complete'. A page whose real content only shows up well
  // after that (a slow SPA fetch) wastes its early sweeps scanning an empty
  // shell every single cycle; this skips straight to "wait, then look".
  afterLoadScanDelay: 0,
  skipRepeat: false,
  // Off: a keyword already on the page when you press Start is the baseline and
  // raises nothing. On: the opening scan can alert like any other, which is
  // what you want when you are watching a page that is already showing what
  // you care about.
  alertOnFirstScan: false,

  // what a match does
  alertNotify: true,
  alertSound: true,
  alertTone: 'chime',
  soundUrl: '', // used when alertTone is 'url'
  alertVolume: 1,
  alertRepeat: 3,
  // 'once' | 'until' (the notification is dismissed) | 'seconds'
  soundLength: 'once',
  soundSeconds: 30,
  alertFocus: false,
  alertHighlight: true,
  onDetect: 'stop', // 'continue' | 'stop' | 'pause'
  stopOnMatch: true, // legacy mirror of onDetect === 'stop'
  clickOnMatch: false,
  clickMatchTarget: 'configured', // 'configured' | 'element' — see fireAlert()
  alarmOnCaptcha: false,
  alarmOnError: false,
  // Endpoints live in Settings and are shared; this only says whether *this*
  // site posts to them. A per-site URL box meant re-pasting the same endpoint
  // for every page you watched.
  webhookEnabled: true,
  webhookUrl: '', // legacy per-site endpoint, still honoured if one was saved
  // Blank means "use the built-in title/message" exactly as before — see
  // applyTemplate() and fireAlert(). {keyword} {event} {website} are the
  // supported placeholders.
  notifyTitleTemplate: '',
  notifyMessageTemplate: '',
  // Speaks the same title/message a desktop notification would show, through
  // the offscreen document (no window in a service worker — see speak()).
  // Chrome-only, gated the same way Sound is (CAN_SOUND).
  voiceAnnounce: false,
  voiceName: '', // '' = the platform's default voice
  voiceRate: 1,
  // A toast drawn on the matched page itself, separate from the outline the
  // highlight already draws — see notifyBanner(). Reuses timerPosition rather
  // than a second corner-picker.
  onPageBanner: false,

  // clicking — additional, sequenced targets. Every field above this point
  // still governs the single interval/afterLoad click exactly as before; an
  // empty clickTargets is a no-op, so existing jobs are unaffected.
  clickTargets: [], // [{ mode, x, y, selector, trigger, clickCount }]

  // cookies
  cookieRulesEnabled: false, // independent of cookieRules.length — see normalise()
  cookieRules: [], // [{ name, value, action, timing }]

  // macros — recorded or hand-built interaction sequences, fired on detection
  // the same way clickTargets' 'onDetection' trigger is. Job-level like
  // clickTargets/cookieRules above, not global like customScripts: a macro is
  // "this site's specific interaction sequence," not a portable script.
  macros: [], // [{ id, name, enabled, steps }]

  // shared
  jitter: 0,
  humanMove: true,
};

/**
 * Global preferences from the options page, as opposed to the per-origin job
 * profiles. Mirrored in options.js; keep the two in step.
 */
const PREF_DEFAULTS = {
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
  // Seeds a brand-new site's keyword list the same way defaultMatchType etc.
  // already seed everything else about a fresh Watch panel — see
  // profileSeed(). Distinct from keywordTemplates (a saved set applied by
  // hand, any time) and from a site's own keywords once it has any.
  defaultKeywords: [],
  defaultNotify: true,
  defaultSound: true,
  defaultFocus: false,
  defaultHighlight: true,
  defaultStopOnMatch: true,
  defaultOnDetect: 'stop',
  defaultAlarmCaptcha: false,
  defaultAlarmError: false,
  defaultNotifyTitleTemplate: '',
  defaultNotifyMessageTemplate: '',
  defaultVoiceAnnounce: false,
  defaultVoiceName: '',
  defaultVoiceRate: 1,
  defaultOnPageBanner: false,
  presets: [5, 10, 30, 60, 300, 600, 1800],
  autoStartUrls: [],
  webhooks: [],
  keywordTemplates: [],
  // {name, cfg} — cfg is a full readForm()-shaped job config, unlike
  // keywordTemplates' narrow {keywords, matchType}. See writeForm()/
  // readForm() in popup.js: saving is one readForm() call, applying is one
  // writeForm() call, since both are already fully generic over every field.
  settingsProfiles: [],
  // {name, code, pattern, patternMode, trigger, enabled} — global and
  // URL-pattern scoped, like Rules, not per-job: a real code editor doesn't
  // fit the popup, and "runs wherever this pattern matches" is the same
  // model ARP's own Custom Scripts uses. `patternMode: 'whitelist'` (default)
  // runs only where the pattern matches; `'blacklist'` inverts it — runs
  // everywhere the pattern does NOT match. `trigger` is one of
  // 'onUrlOpen' | 'beforeRefresh' | 'afterLoad' | 'onFound' | 'onLost' |
  // 'onChanged' — see runCustomScripts() and its call sites for exactly when
  // each one fires. Loop has no 'before page load' injection point the way
  // ARP's settings UI lists one; see runCustomScripts()'s own comment for why
  // that's a deliberate exclusion, not an oversight.
  customScripts: [],
  refreshOnUrlOpen: true,
  refreshOnRestart: false,
  // Distinct from refreshOnRestart: that one reopens a closed tab exactly
  // once, at browser launch. This checks continuously (the same one-minute
  // sweep as autostart/rules) and reopens it any time it isn't there —
  // closed mid-session, crashed, whatever — without waiting for a restart.
  keepAutoStartOpen: false,
  // Off by default: syncing is a behaviour change (settings now travel to
  // every signed-in Chrome, silently) that deserves an explicit opt-in rather
  // than happening the moment someone updates.
  syncSettings: false,
};

let prefs = { ...PREF_DEFAULTS };

async function loadPrefs() {
  const got = await chrome.storage.local.get('settings');
  prefs = { ...PREF_DEFAULTS, ...(got.settings || {}) };
  return prefs;
}

/**
 * Pushes the current settings to chrome.storage.sync, debounced so a burst of
 * edits — the popup applies on every keystroke — coalesces into one write
 * instead of one per keystroke, and so the echo this write produces (see the
 * 'sync' branch below) lands after `prefs` has already settled rather than
 * racing a change made in between.
 */
let syncPushTimer = null;
function syncSettingsOut(settings) {
  if (!settings.syncSettings) return;
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(() => {
    // chrome.storage.sync caps a single item at 8KB and the whole store at
    // ~100KB — real limits `settings` (which carries autoStartUrls, webhooks,
    // presets, keywordTemplates) can hit for a heavy user. Failing here must
    // not touch the local copy that already saved; this is best-effort
    // propagation, not the source of truth.
    chrome.storage.sync.set({ settings }).catch((e) => {
      console.warn('settings sync failed:', e?.message || e);
    });
  }, 800);
}

/** Turning sync on: adopt whatever's already there (a second device joining
 * a setup the first one made) rather than silently overwriting it. */
async function pullSettingsFromSync() {
  try {
    const got = await chrome.storage.sync.get('settings');
    if (got.settings && Object.keys(got.settings).length) {
      prefs = { ...PREF_DEFAULTS, ...got.settings, syncSettings: true };
      await chrome.storage.local.set({ settings: prefs });
      i18nInit(prefs.uiLanguage);
      paintBadges();
    } else {
      syncSettingsOut(prefs); // nothing there yet: seed it with what we have
    }
  } catch (e) {
    console.warn('settings sync pull failed:', e?.message || e);
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    const wasSyncing = prefs.syncSettings;
    prefs = { ...PREF_DEFAULTS, ...(changes.settings.newValue || {}) };
    i18nInit(prefs.uiLanguage); // async; a notification mid-fetch just uses the outgoing locale
    paintBadges();
    if (prefs.syncSettings && !wasSyncing) pullSettingsFromSync();
    else syncSettingsOut(prefs);
  } else if (area === 'sync' && changes.settings && prefs.syncSettings) {
    const incoming = { ...PREF_DEFAULTS, ...(changes.settings.newValue || {}), syncSettings: true };
    // Our own push above echoes back through this same listener; `prefs` has
    // already moved to this exact value by the time it arrives, so this is
    // what stops that echo turning into a write-back loop.
    if (JSON.stringify(incoming) === JSON.stringify(prefs)) return;
    prefs = incoming;
    chrome.storage.local.set({ settings: prefs });
    i18nInit(prefs.uiLanguage);
    paintBadges();
  }
});

/** @type {Map<number, object>} tabId -> live job (timers are not serialisable) */
const jobs = new Map();
/**
 * Tabs where the user pressed Stop, so URL rules don't immediately restart.
 * Mirrored into session storage: an evicted worker comes back with an empty
 * Set otherwise, and every stopped tab resurrects itself on the next sweep.
 */
const suppressed = new Map();   // tabId -> when Stop was pressed
const saveSuppressed = () =>
  chrome.storage.session.set({ [SUPPRESS_KEY]: [...suppressed] });
const suppress = (tabId) => {
  suppressed.set(tabId, Date.now());
  saveSuppressed();
};
const unsuppress = (tabId) => {
  if (suppressed.delete(tabId)) saveSuppressed();
};

/**
 * Stop means "not this page, now" — not "never again in this tab".
 *
 * Suppression used to last until the tab navigated to a *different* URL, and
 * `changeInfo.url` is only set when the URL actually changes. So reloading the
 * same page never cleared it: auto-start worked once, you pressed Stop to try
 * again, and that tab was dead for the rest of its life. Reported as "worked
 * only once on a fresh start, and didn't on any condition at all".
 *
 * What suppression is actually for is narrow: a reload that was *already in
 * flight* when Stop was pressed must not immediately restart the job. So the
 * test is whether a load **started** after the stop, not how long ago the stop
 * was — timing out on the clock just made it flaky, since a reload usually
 * completes inside any grace period worth having. A `loading` event arriving
 * while suppressed can only be a load the user asked for afterwards.
 */
/* A reload already in flight fires its `loading` within a few ms of the stop; a
   reload the user then asks for is far later. There is deliberately no clock-based
   expiry here: a wall-clock backstop was tried and it is exactly what let the
   once-a-minute `sweepAutoStart` sweep resurrect a tab the user had stopped by
   hand, with no reload, no click, nothing — the sweep just outlived the timer.
   Suppression must only lift on evidence of an actual load (below) or the tab
   closing (`chrome.tabs.onRemoved`); a job left running is what tells the user
   Stop worked. */
const SUPPRESS_INFLIGHT_MS = 300;

const suppressedNow = (tabId) => {
  const at = suppressed.get(tabId);
  if (at === undefined) return false;
  return true;
};
/** Short-lived record so the popup can explain why a job ended. */
const lastStopped = new Map();

/**
 * Whether to offer the popup's "rate Loop" nudge. Lives in `storage.local`
 * (not session) because it has to survive a browser restart, and separately
 * from `prefs` so it never races the settings page's own writes to that key.
 * Gated on both real usage and install age — a first-run user who has clicked
 * Start once is not "enjoying" anything yet, and reload count alone hits a
 * high number in minutes for anyone with a short interval.
 */
const REVIEW_ACTION_THRESHOLD = 100;
const REVIEW_MIN_AGE_MS = 3 * 24 * 60 * 60 * 1000;
let reviewPrompt = { reloads: 0, clicks: 0, dismissed: false, installedAt: null };
const saveReviewPrompt = () => chrome.storage.local.set({ [REVIEW_KEY]: reviewPrompt });
function noteReviewActivity(job) {
  if (reviewPrompt.dismissed) return;
  reviewPrompt.reloads += job.reloads || 0;
  reviewPrompt.clicks += job.clicks || 0;
  saveReviewPrompt();
}
function shouldOfferReview() {
  if (reviewPrompt.dismissed || !reviewPrompt.installedAt) return false;
  if (Date.now() - reviewPrompt.installedAt < REVIEW_MIN_AGE_MS) return false;
  return reviewPrompt.reloads + reviewPrompt.clicks >= REVIEW_ACTION_THRESHOLD;
}
/**
 * notificationId -> { tabId, keyword, matchType, scope, caseSensitive }, for
 * click-through from a desktop notification. The match fields are only set
 * when the alert came with a specific keyword (not 'changed'/captcha/error) —
 * clicking re-locates and re-highlights it, since by the time a
 * `requireInteraction` notification actually gets clicked, the original
 * highlight (bounded by HIGHLIGHT_MS, or already cleared by a reload) is
 * very possibly long gone. Without this, "click it to jump to the tab" was
 * the whole feature — you still had to find the word yourself.
 */
const notifTabs = new Map();
let keepaliveTimer = null;
let badgeTimer = null;

// ---------------------------------------------------------------- utilities

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => min + Math.random() * (max - min);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
/**
 * `Number(x) ?? fallback` does not do what it looks like: `??` only catches
 * null and undefined, and `Number(undefined)` is NaN, which sails straight
 * through. `clamp(NaN)` is NaN, JSON.stringify writes it as null, and the next
 * load reads it back as 0 — a volume of zero, saved permanently, with nothing
 * in the UI to show why the alerts went quiet.
 *
 * `null` and `''` are therefore treated as absent rather than as zero, so a
 * profile already poisoned this way heals on its next load instead of staying
 * mute forever. A deliberate 0 still survives.
 */
const finite = (v, fallback) =>
  (v === null || v === '' || !Number.isFinite(Number(v)) ? fallback : Number(v));
const hms = (h, m, s) => (Number(h) || 0) * 3600 + (Number(m) || 0) * 60 + (Number(s) || 0);
/**
 * Substitutes {keyword}/{event}/{website}-style placeholders into a
 * user-written notification template. A missing var becomes '' rather than
 * leaving the literal placeholder in place — matches how `t()`'s own `{sub}`
 * substitution behaves for i18n strings.
 */
const applyTemplate = (str, vars) => String(str || '')
  .replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));

/** Interval in ms for one reload cycle, honouring the interval mode + jitter. */
function reloadDelay(cfg) {
  if (cfg.intervalMode === 'random') {
    const lo = Math.min(cfg.reloadMin, cfg.reloadMax);
    const hi = Math.max(cfg.reloadMin, cfg.reloadMax);
    return Math.max(200, rand(lo, hi) * 1000);
  }
  if (cfg.intervalMode === 'custom') {
    return jitterMs(hms(cfg.customH, cfg.customM, cfg.customS) || 1, cfg.jitter);
  }
  return jitterMs(cfg.reloadInterval, cfg.jitter);
}

/**
 * The one-shot delay before a job's *first* reload — see the comment at the
 * single call site in startJob() for why this must never be reused for a
 * resume/apply path. 'datetime' mode reduces to the same kind of delay as
 * 'delay' mode always has, just computed from a wall-clock target instead of
 * a fixed number of seconds — mirrors scheduleDeadline()'s own
 * new Date(...).getTime() + Number.isNaN parse of stopAt on the stop side.
 */
function startDelayMs(cfg) {
  if (cfg.startMode === 'datetime' && cfg.startAt) {
    const t = new Date(cfg.startAt).getTime();
    if (!Number.isNaN(t)) return Math.max(0, t - Date.now());
  }
  return cfg.startDelay > 0 ? cfg.startDelay * 1000 : undefined;
}

/** Interval in ms, with ±jitter% applied. Never drops below 200ms. */
function jitterMs(seconds, jitterPct) {
  const base = Number(seconds) * 1000;
  if (!jitterPct) return Math.max(200, base);
  const factor = 1 + (Math.random() * 2 - 1) * (jitterPct / 100);
  return Math.max(200, base * factor);
}

const MACRO_STEP_TYPES = [
  'click', 'fill', 'select', 'keypress', 'hover', 'scroll',
  'wait', 'waitFor', 'navigate', 'reload', 'openTab',
];

/** Clamps one macro step to a safe shape, keyed off `type` — mirrors the
 * per-field clamping normalise() already does for the rest of a job's cfg. */
function normaliseMacroStep(s) {
  const type = MACRO_STEP_TYPES.includes(s?.type) ? s.type : 'click';
  const out = { type };
  switch (type) {
    case 'click':
    case 'hover':
      out.selector = String(s.selector || '').trim();
      break;
    case 'fill':
    case 'select':
      out.selector = String(s.selector || '').trim();
      out.value = String(s.value ?? '');
      break;
    case 'keypress':
      out.key = String(s.key || '').trim();
      out.selector = String(s.selector || '').trim();
      break;
    case 'scroll':
      out.selector = String(s.selector || '').trim();
      out.to = ['top', 'bottom'].includes(s.to) ? s.to : '';
      break;
    case 'wait':
      out.ms = clamp(Math.round(finite(s.ms, 500)), 0, 60000);
      break;
    case 'waitFor':
      out.selector = String(s.selector || '').trim();
      out.timeoutMs = clamp(Math.round(finite(s.timeoutMs, 5000)), 100, 60000);
      break;
    case 'navigate':
    case 'openTab':
      out.url = String(s.url || '').trim();
      out.waitForLoad = !!s.waitForLoad;
      break;
    case 'reload':
      break;
  }
  return out;
}

function normalise(cfg = {}) {
  const out = { ...DEFAULTS, ...cfg };
  out.reloadInterval = clamp(Number(out.reloadInterval) || 30, 0.5, 86400);
  out.reloadMin = clamp(Number(out.reloadMin) || 15, 0.5, 86400);
  out.reloadMax = clamp(Number(out.reloadMax) || 60, 0.5, 86400);
  out.customH = clamp(Math.round(Number(out.customH) || 0), 0, 23);
  out.customM = clamp(Math.round(Number(out.customM) || 0), 0, 59);
  out.customS = clamp(Math.round(Number(out.customS) || 0), 0, 59);
  out.stopAfterH = clamp(Math.round(Number(out.stopAfterH) || 0), 0, 99);
  out.stopAfterM = clamp(Math.round(Number(out.stopAfterM) || 0), 0, 59);
  out.stopAfterS = clamp(Math.round(Number(out.stopAfterS) || 0), 0, 59);
  out.clickInterval = clamp(Number(out.clickInterval) || 10, 0.2, 86400);
  out.clickDelay = clamp(Number(out.clickDelay) || 0, 0, 600);
  out.clickCount = clamp(Math.round(Number(out.clickCount) || 1), 1, 10);
  out.jitter = clamp(Number(out.jitter) || 0, 0, 90);
  out.maxReloads = clamp(Math.round(Number(out.maxReloads) || 0), 0, 1e6);
  out.monitorInterval = clamp(Number(out.monitorInterval) || 0, 0, 86400);
  out.alertVolume = clamp(finite(out.alertVolume, 1), 0, 1);
  out.alertRepeat = clamp(Math.round(Number(out.alertRepeat) || 1), 1, 10);
  out.soundSeconds = clamp(Math.round(finite(out.soundSeconds, 30)), 1, 600);
  if (!['once', 'until', 'seconds'].includes(out.soundLength)) out.soundLength = 'once';
  out.x = Math.round(Number(out.x) || 0);
  out.y = Math.round(Number(out.y) || 0);
  out.selector = String(out.selector || '');
  out.monitorScope = String(out.monitorScope || '');
  out.webhookUrl = String(out.webhookUrl || '').trim();
  out.soundUrl = String(out.soundUrl || '').trim();
  out.keywords = (Array.isArray(out.keywords) ? out.keywords : String(out.keywords || '')
    .split('\n')).map((k) => String(k).trim()).filter(Boolean);

  // onDetect is the real setting; stopOnMatch is the older boolean. Whichever
  // the caller supplied, make them agree so neither path can contradict.
  if (cfg.onDetect !== undefined) {
    out.stopOnMatch = out.onDetect === 'stop';
  } else if (cfg.stopOnMatch !== undefined) {
    out.onDetect = out.stopOnMatch ? 'stop' : 'continue';
  }
  if (!['continue', 'stop', 'pause'].includes(out.onDetect)) out.onDetect = 'continue';
  if (!['topLeft', 'topRight', 'bottomLeft', 'bottomRight', 'center']
    .includes(out.timerPosition)) out.timerPosition = 'bottomRight';
  if (!['follow', 'original'].includes(out.urlMode)) out.urlMode = 'follow';
  if (!['off', 'pause', 'stop', 'restart'].includes(out.interactionAction)) {
    out.interactionAction = 'off';
  }
  out.interactionDelay = clamp(Math.round(finite(out.interactionDelay, 0)), 0, 3600);
  out.startDelay = clamp(Math.round(finite(out.startDelay, 0)), 0, 86400);
  if (!['delay', 'datetime'].includes(out.startMode)) out.startMode = 'delay';
  out.afterLoadScanDelay = clamp(Math.round(finite(out.afterLoadScanDelay, 0)), 0, 60);
  if (!['configured', 'element'].includes(out.clickMatchTarget)) out.clickMatchTarget = 'configured';
  if (!['any', 'all'].includes(out.matchLogic)) out.matchLogic = 'any';
  if (!['full', 'xhr'].includes(out.reloadMode)) out.reloadMode = 'full';
  if (!['advanced', 'basic'].includes(out.instantDetectionEngine)) {
    out.instantDetectionEngine = 'advanced';
  }
  out.xhrSelector = String(out.xhrSelector || '').trim();
  out.notifyTitleTemplate = String(out.notifyTitleTemplate || '').trim();
  out.notifyMessageTemplate = String(out.notifyMessageTemplate || '').trim();
  out.voiceName = String(out.voiceName || '').trim();
  out.voiceRate = clamp(finite(out.voiceRate, 1), 0.1, 10);
  out.clickTargets = Array.isArray(out.clickTargets) ? out.clickTargets.map((tgt) => ({
    mode: tgt.mode === 'selector' ? 'selector' : 'coords',
    x: Math.round(Number(tgt.x) || 0),
    y: Math.round(Number(tgt.y) || 0),
    selector: String(tgt.selector || '').trim(),
    trigger: ['refresh', 'onDetection', 'newTab'].includes(tgt.trigger) ? tgt.trigger : 'refresh',
    clickCount: clamp(Math.round(Number(tgt.clickCount) || 1), 1, 10),
  })).filter((tgt) => tgt.mode === 'coords' || tgt.selector) : [];
  out.cookieRules = Array.isArray(out.cookieRules) ? out.cookieRules.map((r) => ({
    name: String(r.name || '').trim(),
    value: String(r.value || ''),
    action: ['add', 'edit', 'delete'].includes(r.action) ? r.action : 'add',
    timing: r.timing === 'after' ? 'after' : 'before',
  })).filter((r) => r.name) : [];
  out.macros = Array.isArray(out.macros) ? out.macros.map((m) => ({
    id: String(m.id || '').trim() || `m${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    name: String(m.name || '').trim() || 'Macro',
    // Not the marketplace's install-disabled gate — a macro's steps come from
    // the user's own live interactions or their own typing, never a third
    // party. Off by default for the ordinary "review before it fires
    // unattended" reason every other feature here starts unconfigured/off.
    enabled: !!m.enabled,
    steps: Array.isArray(m.steps) ? m.steps.map(normaliseMacroStep) : [],
  })) : [];
  return out;
}

// ------------------------------------------------------------ state / badge

function snapshot() {
  return [...jobs.values()]
    .filter((j) => j.running)
    .map((j) => ({
      tabId: j.tabId,
      url: j.url || j.startUrl || '',
      docUrl: j.docUrl || '',
      cfg: j.cfg,
      auto: !!j.auto,
      paused: j.paused,
      reloads: j.reloads,
      clicks: j.clicks,
      matches: j.matches,
      nextReloadAt: j.nextReloadAt,
      nextClickAt: j.nextClickAt,
      nextMonitorAt: j.nextMonitorAt,
      deadlineAt: j.deadlineAt,
      startedAt: j.startedAt,
      timerCustomPos: j.timerCustomPos || null,
    }));
}

const save = () => chrome.storage.session.set({ [SESSION_KEY]: snapshot() });

/**
 * What the countdown should show, in ms from now, or null if nothing is
 * scheduled. The reload wins whenever there is one — *not* the soonest of the
 * three. `monitorInterval` is a default nobody sets, so a 5m reload beside a 5s
 * scan made the badge cycle 5,4,3,2,1 forever and read as the reload firing
 * every five seconds. The badge is the most glanceable surface there is; it has
 * to show the number the user actually chose.
 */
function nextFireIn(job) {
  const at = job.nextReloadAt || job.nextClickAt || job.nextMonitorAt;
  return at ? Math.max(0, at - Date.now()) : null;
}

/**
 * Badge text is only a few glyphs wide, but digits and a colon are narrow
 * enough for a real clock. `2m` for anything between 61s and 2min was throwing
 * the seconds away exactly when they matter most — watching the last minute
 * tick down is the whole point of a countdown on the icon.
 */
function countdownLabel(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  if (s < 60) return String(s);
  if (s < 3600) return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  const h = Math.floor(s / 3600);
  return h < 10 ? `${h}h${pad(Math.floor((s % 3600) / 60))}` : `${h}h`;
}

/** Spelled out in full on hover, where there is room to be unambiguous. */
function countdownTitle(ms) {
  if (ms == null) return 'Loop — running';
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [h && `${h}h`, m && `${m}m`, (s % 60) && `${s % 60}s`].filter(Boolean);
  return `Loop — next in ${parts.join(' ') || '0s'}`;
}

async function setBadgeRaw(tabId, text, color) {
  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (text) await chrome.action.setBadgeBackgroundColor({ tabId, color });
  } catch {
    /* tab is gone */
  }
}

/**
 * Set once, from `macroRecordStart`, and left up for the whole recording —
 * there is nothing to tick, unlike the countdown badges below, and it has to
 * survive on its own since a recording tab need not have any job running on
 * it at all.
 */
function paintRecordingBadge(tabId) {
  recordingTabId = tabId;
  setBadgeRaw(tabId, '●', '#E2705A');
  chrome.action.setTitle({ tabId, title: t('bgRecordingTitle', 'Loop — recording a macro') }).catch(() => {});
}

/**
 * `paintBadges()`'s tick would otherwise overwrite this badge within a
 * second on any tab that also has a job running — the countdown resumes on
 * its own from there, so this only needs to hand the tab back, not repaint
 * it itself. `nextFireIn`/`countdownTitle` are what the tab's own title
 * reverts to once a real job repaints it; with none running there, leaving
 * an empty title is correct too.
 */
function clearRecordingBadge() {
  if (recordingTabId == null) return;
  const tabId = recordingTabId;
  recordingTabId = null;
  if (!jobs.get(tabId)?.running) {
    setBadgeRaw(tabId, '', '#000');
    chrome.action.setTitle({ tabId, title: '' }).catch(() => {});
  }
}

/** Live countdown on the toolbar icon, ticking once a second. */
function paintBadges() {
  for (const job of jobs.values()) {
    if (!job.running || job.tabId === recordingTabId) continue;
    if (job.paused) {
      setBadgeRaw(job.tabId, '❙❙', '#E0B15E');
      continue;
    }
    // A fresh match outranks the countdown for a few seconds.
    if (job.lastMatchAt && Date.now() - job.lastMatchAt < 10000) {
      setBadgeRaw(job.tabId, '!', '#E2705A');
      continue;
    }
    const ms = nextFireIn(job);
    const show = prefs.badgeCountdown && ms != null ? countdownLabel(ms) : 'ON';
    setBadgeRaw(job.tabId, show, '#FA966E');
    chrome.action.setTitle({ tabId: job.tabId, title: countdownTitle(ms) }).catch(() => {});
  }
}

function updateBadgeTicker() {
  if (anyRunning() && !badgeTimer) {
    badgeTimer = setInterval(paintBadges, 1000);
    paintBadges();
  } else if (!anyRunning() && badgeTimer) {
    clearInterval(badgeTimer);
    badgeTimer = null;
  }
}

const anyRunning = () => [...jobs.values()].some((j) => j.running);

/**
 * "Keep system awake" is a machine-wide switch, not a per-tab one — the OS has
 * exactly one sleep timer — so it is on whenever *any* running, unpaused job
 * opted in, and off the instant none do. `wakeLockOn` avoids calling
 * chrome.power on every status change when nothing about the answer moved.
 * No feature-detect fallback here the way clicking and sound have one: a job
 * that asked for this just runs with the OS free to sleep on a browser that
 * lacks the API, which is a quieter failure than either of those two.
 */
let wakeLockOn = false;
function updateSystemWakeLock() {
  if (!chrome.power) return;
  const want = [...jobs.values()].some((j) => j.running && !j.paused && j.cfg.keepAwake);
  if (want === wakeLockOn) return;
  wakeLockOn = want;
  if (want) chrome.power.requestKeepAwake('system');
  else chrome.power.releaseKeepAwake();
}

/**
 * MV3 kills an idle service worker after ~30s. Touching a chrome.* API resets
 * that timer, so we ping while work is outstanding. chrome.alarms is the
 * backstop that resurrects us if we get killed anyway.
 */
function updateKeepalive() {
  if (anyRunning() && !keepaliveTimer) {
    keepaliveTimer = setInterval(() => chrome.runtime.getPlatformInfo(), KEEPALIVE_MS);
    chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
  } else if (!anyRunning() && keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
    chrome.alarms.clear(HEARTBEAT_ALARM);
  }
  updateBadgeTicker();
}

// ------------------------------------------------------------------- debugger

/**
 * Whether a job's click configuration needs chrome.debugger attached at all.
 * A clickTargets entry whose trigger is 'newTab' opens a link via
 * chrome.tabs.create and never touches CDP — a job whose only click targets
 * are 'newTab' ones must not attach, or it triggers the "being debugged" bar
 * (and the layout reflow that comes with it) for a feature that has no use
 * for either. Single source of truth for this so all four call sites (start,
 * apply, restore, and the debugger-detach handler) agree.
 */
function needsDebugger(cfg) {
  return cfg.clickEnabled || cfg.clickOnMatch
    || (cfg.clickTargets || []).some((t) => t.trigger !== 'newTab');
}

async function ensureAttached(job) {
  if (job.attached) return;
  if (!chrome.debugger) {
    throw new Error(t('bgErrClickingDisabled', 'This build has clicking disabled (no debugger permission).'));
  }
  try {
    await chrome.debugger.attach({ tabId: job.tabId }, CDP_VERSION);
  } catch (e) {
    const msg = String(e?.message || e);
    // Re-attaching to a target we already hold is not an error worth failing on.
    if (!/already attached/i.test(msg)) throw new Error(msg);
  }
  job.attached = true;
}

async function detach(job) {
  if (!job.attached) return;
  job.attached = false;
  try {
    await chrome.debugger.detach({ tabId: job.tabId });
  } catch {
    /* already detached, or tab closed */
  }
}

/**
 * `Input.dispatchMouseEvent` waits for the renderer to acknowledge the event,
 * and a renderer that has been throttled — an occluded window, a machine under
 * load — may never answer. Observed in the wild: the promise neither resolves
 * nor rejects, so `doClick` sits mid-glide forever, its timer already consumed.
 * The job stays "running" and silently never clicks again.
 *
 * A rejection is recoverable where a hang is not: the caller records it and
 * schedules the next attempt, so a stalled dispatch costs one click instead of
 * the rest of the run.
 */
/* Generous on purpose. A healthy dispatch is milliseconds; this only has to be
   short enough that a wedged tab recovers on its own, and long enough that a
   merely slow one is never mistaken for a wedged one. */
const CDP_TIMEOUT_MS = 15000;

const cdp = (tabId, method, params) => Promise.race([
  chrome.debugger.sendCommand({ tabId }, method, params),
  new Promise((_, reject) => setTimeout(
    () => reject(new Error(`${method} timed out — the tab stopped responding`)),
    CDP_TIMEOUT_MS)),
]);

// ---------------------------------------------------------------- the click

/** Glide the pointer to (x, y) over a few frames so hover states fire. */
async function moveTo(job, x, y) {
  const from = job.mouse || { x, y };
  const steps = job.cfg.humanMove ? Math.round(rand(6, 12)) : 1;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // ease-in-out so the pointer accelerates and settles
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const wobble = job.cfg.humanMove && i < steps ? rand(-1.5, 1.5) : 0;
    await cdp(job.tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(from.x + (x - from.x) * e + wobble),
      y: Math.round(from.y + (y - from.y) * e + wobble),
      button: 'none',
      buttons: 0,
      pointerType: 'mouse',
    });
    if (steps > 1) await sleep(rand(8, 20));
  }
  job.mouse = { x, y };
}

/**
 * Resolve the click target to viewport CSS pixels. `overridePoint` — an
 * already-known {x,y}, from locateMatchPoint() — skips selector/coords
 * resolution entirely; it exists for clickMatchTarget: 'element', where the
 * point to click was already found while locating the match, not read from
 * job.cfg at all.
 */
async function resolvePoint(job, overrideSelector, overridePoint) {
  if (overridePoint) return overridePoint;
  const sel = (overrideSelector
    ?? (job.cfg.clickMode === 'selector' ? job.cfg.selector : '')).trim();
  if (!sel) return { x: job.cfg.x, y: job.cfg.y };

  // Runs inside the page's own world, not this worker's — importScripts('i18n.js')
  // never reaches it, so it can only hand back a stable code. The message that
  // code means is looked up back here, where t() is actually in scope.
  const [hit] = await chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: (s) => {
      let el;
      try {
        el = document.querySelector(s);
      } catch {
        return { error: 'invalid-selector' };
      }
      if (!el) return { error: 'no-match' };
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return { error: 'no-size' };
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    args: [sel],
  });

  const res = hit?.result;
  if (!res || res.error) {
    const messages = {
      'invalid-selector': t('bgErrInvalidSelector', 'Invalid selector'),
      'no-match': t('bgErrSelectorNoMatch', 'Selector matched nothing'),
      'no-size': t('bgErrElementNoSize', 'Element has no size'),
    };
    throw new Error(messages[res?.error] || t('bgErrCouldNotLocateElement', 'Could not locate element'));
  }
  return { x: Math.round(res.x), y: Math.round(res.y) };
}

async function doClick(job, overrideSelector, overridePoint, overrideClickCount) {
  await ensureAttached(job);

  let pt = await resolvePoint(job, overrideSelector, overridePoint);
  if (job.cfg.humanMove) {
    pt = { x: pt.x + Math.round(rand(-2, 2)), y: pt.y + Math.round(rand(-2, 2)) };
  }

  await moveTo(job, pt.x, pt.y);
  await sleep(rand(40, 90));

  const count = overrideClickCount || job.cfg.clickCount;
  for (let i = 1; i <= count; i++) {
    const common = { x: pt.x, y: pt.y, button: 'left', clickCount: i, pointerType: 'mouse' };
    await cdp(job.tabId, 'Input.dispatchMouseEvent', {
      ...common, type: 'mousePressed', buttons: 1,
    });
    await sleep(rand(45, 110)); // dwell time of a real press
    await cdp(job.tabId, 'Input.dispatchMouseEvent', {
      ...common, type: 'mouseReleased', buttons: 0,
    });
    if (i < count) await sleep(rand(60, 120));
  }

  job.clicks++;
  job.lastClickAt = Date.now();
  job.lastError = null;
  job.lastErrorSource = null;
}

/**
 * Fires one clickTargets entry — 'refresh' and 'onDetection' triggers both
 * end up here. 'newTab' is handled separately in openClickTargetTab(): it
 * never touches CDP, so it must not come through doClick()/ensureAttached().
 */
async function fireClickTarget(job, target) {
  try {
    await doClick(
      job,
      target.mode === 'selector' ? target.selector : undefined,
      target.mode === 'coords' ? { x: target.x, y: target.y } : undefined,
      target.clickCount,
    );
  } catch (e) {
    job.lastError = String(e?.message || e);
    job.lastErrorSource = 'click';
  }
}

/** 'newTab' click targets always resolve via selector — "open the link at
 * these coordinates" has no obvious meaning the way "click here" does. */
async function openClickTargetTab(job, target) {
  try {
    const [hit] = await chrome.scripting.executeScript({
      target: { tabId: job.tabId },
      func: (s) => document.querySelector(s)?.href || null,
      args: [target.selector],
    });
    const url = hit?.result;
    if (url) await chrome.tabs.create({ url, active: false });
  } catch (e) {
    job.lastError = String(e?.message || e);
    job.lastErrorSource = 'click';
  }
}

async function fireClickTargets(job, trigger) {
  const targets = (job.cfg.clickTargets || []).filter((tgt) => tgt.trigger === trigger);
  for (const target of targets) {
    if (target.trigger === 'newTab') await openClickTargetTab(job, target);
    else await fireClickTarget(job, target);
  }
}

/**
 * Where a matched keyword sits, for clickMatchTarget: 'element' — a natural
 * extension of the highlight, which already has to find the same element.
 * Deliberately its own injected function rather than a shared one:
 * chrome.scripting.executeScript serializes `func` and re-runs it standalone
 * in the page, so it cannot call out to highlightMatch's own `locate()` — the
 * "prefer what's on screen" rule below is duplicated from there on purpose,
 * not drifted from it.
 */
async function locateMatchPoint(job, keyword) {
  const cfg = job.cfg;
  const [hit] = await chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: (opts) => {
      const root = opts.scope ? document.querySelector(opts.scope) : document.body;
      if (!root) return null;

      if (opts.matchType === 'selector' || opts.matchType === 'xpath') {
        let el;
        try {
          el = opts.matchType === 'selector'
            ? root.querySelector(opts.keyword)
            : document.evaluate(opts.keyword, root, null,
              XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
        } catch {
          return null;
        }
        if (!el || !el.getBoundingClientRect) return null;
        const r = el.getBoundingClientRect();
        return (r.width || r.height) ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      }

      const flags = opts.caseSensitive ? 'g' : 'gi';
      const re = opts.matchType === 'regex'
        ? new RegExp(opts.keyword, flags)
        : new RegExp(opts.keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
      const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1 };
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (SKIP[n.parentNode && n.parentNode.nodeName]
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      let best = null;
      let scanned = 0;
      for (let n = walk.nextNode(); n && scanned < 400; n = walk.nextNode()) {
        re.lastIndex = 0;
        const m = re.exec(n.nodeValue);
        if (!m || !m[0]) continue;
        scanned++;
        const host = n.parentElement;
        if (!host) continue;
        if (host.checkVisibility
          && !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const hr = host.getBoundingClientRect();
        if (hr.width < 1 || hr.height < 1) continue;
        const range = document.createRange();
        try {
          range.setStart(n, m.index);
          range.setEnd(n, m.index + m[0].length);
        } catch {
          continue;
        }
        const r = range.getClientRects()[0];
        if (!r || (!r.width && !r.height)) continue;
        const pt = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        best = best || pt;
        const onScreen = r.bottom > 0 && r.top < innerHeight
          && r.right > 0 && r.left < innerWidth;
        if (onScreen) return pt;
      }
      return best;
    },
    args: [{
      keyword, matchType: cfg.matchType, scope: cfg.monitorScope,
      caseSensitive: cfg.caseSensitive,
    }],
  }).catch(() => [null]);
  return hit?.result || null;
}

// ------------------------------------------------------- on-page count-down

/** Runs in the page: a small pill that counts itself down to `deadline`. */
/**
 * `gone` is one of three states, not a boolean, despite the name kept for the
 * common `true`/`false` callers: `true` removes the overlay outright, `false`
 * (or omitted) is the normal ticking countdown, and `'paused'` is a third
 * state — a frozen readout with a Play button — that exists specifically so
 * pausing from the overlay's own button does not remove the very panel that
 * button lives on. See pushOverlay()'s pause handling for why that matters.
 */
function overlayTimer(deadline, gone, position, customPos, labels) {
  const ID = '__mcr_timer';
  let el = document.getElementById(ID);

  if (gone === true) {
    if (el) el.remove();
    if (window.__mcrTick) clearInterval(window.__mcrTick);
    return;
  }
  const paused = gone === 'paused';

  // Whichever corner the pill is pinned to, it must clear that corner —
  // "bottom right" is where most sites put their own chat bubble.
  const PLACE = {
    topLeft: 'top:14px;left:14px',
    topRight: 'top:14px;right:14px',
    bottomLeft: 'bottom:14px;left:14px',
    bottomRight: 'bottom:14px;right:14px',
    center: 'top:50%;left:50%;transform:translate(-50%,-50%)',
  };
  // A drag overrides whichever preset is configured — `customPos` is the
  // last place the user actually dropped it, in viewport px, clamped again
  // here in case the window shrank since. Left/top rather than transform:
  // a `translate(-50%,-50%)` center placement would otherwise survive a
  // drag and offset every subsequent pixel the pointer moves by half the
  // pill's own size.
  const place = customPos
    ? `left:${Math.max(0, Math.min(customPos.x, window.innerWidth - 40))}px;`
      + `top:${Math.max(0, Math.min(customPos.y, window.innerHeight - 24))}px`
    : (PLACE[position] || PLACE.bottomRight);

  let text;
  let btns;
  if (!el) {
    el = document.createElement('div');
    el.id = ID;
    text = document.createElement('span');
    btns = document.createElement('span');
    btns.style.cssText = 'display:inline-flex;gap:6px;margin-left:9px;vertical-align:middle';
    const mkBtn = (action, glyph, label) => {
      const b = document.createElement('button');
      b.dataset.act = action;
      b.textContent = glyph;
      b.setAttribute('aria-label', label);
      b.style.cssText = [
        'all:unset', 'cursor:pointer', 'width:18px', 'height:18px',
        'display:inline-flex', 'align-items:center', 'justify-content:center',
        'border-radius:50%', 'background:rgba(255,255,255,.16)', 'font-size:10px', 'line-height:1',
      ].join(';');
      // stopPropagation so a click here is never also read as the mousedown
      // the drag handler below listens for on the pill as a whole.
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        try {
          chrome.runtime.sendMessage({ type: 'timerControl', action: b.dataset.act });
        } catch {
          /* worker asleep; the next heartbeat picks the click up on retry-free jobs only */
        }
      });
      return b;
    };
    btns.append(
      mkBtn(paused ? 'play' : 'pause', paused ? '▶' : '⏸', paused ? labels.resume : labels.pause),
      mkBtn('reset', '↺', labels.reset),
      mkBtn('stop', '✕', labels.stop),
    );
    el.append(text, btns);
    document.documentElement.appendChild(el);

    // Drag the whole pill by anything on it that isn't one of the three
    // buttons above (they stopPropagation on their own click, but not on
    // mousedown, so bailing out by tagName here is still required). This is
    // the one place the pill accepts pointer input over its full area, not
    // just the button row — the tradeoff CLAUDE.md's earlier
    // pointer-events:none note describes, made deliberately so the pill can
    // be picked up and moved anywhere on screen, not just the four corners
    // and center `timerPosition` offers. Wired once per element via this
    // `window.__mcr*` guard, the same idiom `__mcrTick` already uses, since
    // overlayTimer() re-runs on every push and would otherwise stack a fresh
    // set of listeners on top of the ones from the last run.
    if (!window.__mcrDragWired) {
      window.__mcrDragWired = true;
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let baseLeft = 0;
      let baseTop = 0;
      el.addEventListener('mousedown', (e) => {
        if (e.target.tagName === 'BUTTON') return;
        dragging = true;
        const r = el.getBoundingClientRect();
        baseLeft = r.left;
        baseTop = r.top;
        startX = e.clientX;
        startY = e.clientY;
        e.preventDefault();
      });
      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        const x = Math.max(0, Math.min(baseLeft + (e.clientX - startX), window.innerWidth - el.offsetWidth));
        const y = Math.max(0, Math.min(baseTop + (e.clientY - startY), window.innerHeight - el.offsetHeight));
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.transform = 'none';
      });
      window.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        const r = el.getBoundingClientRect();
        try {
          chrome.runtime.sendMessage({
            type: 'timerReposition', x: Math.round(r.left), y: Math.round(r.top),
          });
        } catch {
          /* worker asleep; the drop lands wherever the mouse let go, but
             nothing records it, so the next push snaps back to the preset */
        }
      });
    }
  } else {
    text = el.firstChild;
    btns = el.lastChild;
  }

  // Re-applied every push, so changing the position mid-run moves the pill
  // rather than waiting for the next page load to rebuild it.
  el.style.cssText = [
    'position:fixed', place, 'z-index:2147483646',
    'background:rgba(30,30,30,.92)', 'color:#FAE6D2',
    'font:600 14px/1 ui-monospace,SFMono-Regular,Menlo,monospace',
    'padding:9px 14px', 'border-radius:999px', 'cursor:move', 'user-select:none',
    'box-shadow:0 4px 16px rgba(0,0,0,.35)', 'letter-spacing:.04em',
  ].join(';');

  // The play/pause button's glyph and target action flip with the mode this
  // call was drawn in, since the same button toggles between the two.
  const toggle = btns.firstChild;
  toggle.dataset.act = paused ? 'play' : 'pause';
  toggle.textContent = paused ? '▶' : '⏸';
  toggle.setAttribute('aria-label', paused ? labels.resume : labels.pause);

  const paint = () => {
    const left = Math.max(0, deadline - Date.now());
    const s = Math.ceil(left / 1000);
    text.textContent = s >= 60
      ? `↻ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
      : `↻ ${s}s`;
  };

  if (window.__mcrTick) clearInterval(window.__mcrTick);
  paint(); // draws the current (possibly frozen, while paused) remaining time either way
  if (!paused) window.__mcrTick = setInterval(paint, 250);
}

// ------------------------------------------------- scroll / interaction

/**
 * A reload puts the page back at the top, which is wrong for anything you are
 * watching partway down a long list. Read the offset just before reloading and
 * put it back once the new document is up.
 */
async function readScroll(job) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: job.tabId },
      func: () => [Math.round(window.scrollX), Math.round(window.scrollY)],
    });
    return r?.result || null;
  } catch {
    return null;
  }
}

/**
 * Chrome already restores scroll across a same-URL reload, so "off" has to do
 * real work too or the switch does nothing you can see. Off means top.
 */
function resetScroll(job) {
  chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: () => {
      history.scrollRestoration = 'manual';
      window.scrollTo(0, 0);
    },
  }).catch(() => {});
}

function restoreScroll(job) {
  const at = job.scrollAt;
  if (!at || (!at[0] && !at[1])) return;
  chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: (x, y) => {
      // The document is `complete` but a client-rendered page may still be
      // filling in, and you cannot scroll to an offset that does not exist yet.
      // Retry briefly, then stop rather than fighting the user.
      let tries = 0;
      const go = () => {
        window.scrollTo(x, y);
        if (++tries < 12 && Math.abs(window.scrollY - y) > 2) setTimeout(go, 100);
      };
      go();
    },
    args: [at[0], at[1]],
  }).catch(() => {});
}

/**
 * Runs in the page. Reports the first click or keypress so the worker can
 * pause, stop or restart the countdown — the point being that a page you are
 * actually reading should not reload out from under you.
 */
function watchInteraction(ignoreInputs) {
  if (window.__mcrWatchingInput) return;
  window.__mcrWatchingInput = true;

  let last = 0;
  const inField = (el) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
    || el.isContentEditable);

  const fire = (e) => {
    if (ignoreInputs && inField(e.target)) return;
    const now = Date.now();
    if (now - last < 700) return; // one report per gesture, not per keystroke
    last = now;
    try {
      chrome.runtime.sendMessage({ type: 'userInteraction' });
    } catch {
      /* worker asleep; the next gesture will wake it */
    }
  };

  addEventListener('mousedown', fire, true);
  addEventListener('keydown', fire, true);
  addEventListener('wheel', fire, { capture: true, passive: true });
}

function pushInteractionWatcher(job) {
  if (job.cfg.interactionAction === 'off') return;
  chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: watchInteraction,
    args: [!!job.cfg.ignoreInputs],
  }).catch(() => {});
}

/**
 * Runs inside the page: reports "something changed here, and not from you" so
 * an `instantDetection` job can scan between reloads instead of only right
 * before the next one.
 *
 * This is deliberately not the `monitorInterval` polling this codebase
 * already tried and reverted (see the scanBeforeReload comment in
 * scheduleReload) — that failed because a timer cannot tell the user's own
 * click from the page changing itself. A MutationObserver has the identical
 * blind spot on its own, so two things compensate for it: mutations under our
 * own `__mcr_*` overlays are ignored outright, since the visual timer redraws
 * itself every 250ms and the match highlight re-measures on the same cadence
 * — without this exclusion, either feature turns "instant detection" into a
 * quarter-second poll of nothing; and any mutation within `SUPPRESS_MS` of a
 * click/keydown/wheel/input is dropped, which is exactly the menu-expands-
 * and-adds-text case that broke polling. Neither guarantee is perfect — a fetch
 * a click merely started could still resolve outside that window — but the
 * cycle-based scan stays the safety net regardless, since this is additive.
 */
function watchDom(engine) {
  // Refreshed on every injection call, even when the observer below is
  // already attached — watchDom() no-ops re-injection (next line), which is
  // what lets pushDomWatcher() call this unconditionally on every
  // applyConfig(). Without writing the flag before that early return, a live
  // Advanced<->Basic toggle on an already-running job would silently do
  // nothing until the next fresh document, since the observer's own closure
  // would still be reading whatever value it captured at first injection.
  window.__mcrEngine = engine;
  if (window.__mcrWatchingDom) return;
  window.__mcrWatchingDom = true;

  const SUPPRESS_MS = 800;
  const QUIET_MS = 400;
  let lastInput = 0;
  const noteInput = () => { lastInput = Date.now(); };
  addEventListener('mousedown', noteInput, true);
  addEventListener('keydown', noteInput, true);
  addEventListener('input', noteInput, true);
  addEventListener('wheel', noteInput, { capture: true, passive: true });

  const ours = (n) => {
    const el = n.nodeType === 1 ? n : n.parentElement;
    return !!el?.closest?.('[id^="__mcr_"]');
  };

  let quiet = null;
  new MutationObserver((records) => {
    if (records.every((r) => ours(r.target))) return;
    clearTimeout(quiet);
    quiet = setTimeout(() => {
      // 'basic' trades this guard away on purpose — see CLAUDE.md.
      if (window.__mcrEngine !== 'basic' && Date.now() - lastInput < SUPPRESS_MS) return;
      try {
        chrome.runtime.sendMessage({ type: 'domActivity' });
      } catch {
        /* worker asleep; the next mutation (or the cycle scan) will catch it */
      }
    }, QUIET_MS);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
}

function pushDomWatcher(job) {
  if (!job.cfg.monitorEnabled || !job.cfg.instantDetection) return;
  chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: watchDom,
    args: [job.cfg.instantDetectionEngine],
  }).catch(() => {});
}

// The injected timer runs outside the worker and cannot call t() directly.
function overlayLabels() {
  return {
    resume: t('commonResume', 'Resume'),
    pause: t('commonPause', 'Pause'),
    reset: t('bgResetTimer', 'Reset the countdown'),
    stop: t('commonStop', 'Stop'),
  };
}

function pushOverlay(job, remove = false) {
  if (!job.cfg.visualTimer && !remove) return;
  chrome.scripting.executeScript({
    target: { tabId: job.tabId },
    func: overlayTimer,
    args: [job.nextReloadAt || 0, remove, job.cfg.timerPosition, job.timerCustomPos || null, overlayLabels()],
  }).catch(() => {});
}

// -------------------------------------------------------------- page monitor

/**
 * Runs inside the page. Returns which keywords are present plus a cheap
 * fingerprint of the watched region, which 'changed' mode compares between
 * runs. When `opts.wantRaw` is set it also returns the scanned text itself
 * (capped), so 'changed' mode can diff two scans for a highlight snippet
 * instead of only knowing *that* something changed — see `diffSnippet()`.
 * Kept dependency-free because it is injected as a bare function.
 */
function scanPage(opts) {
  const root = opts.scope ? document.querySelector(opts.scope) : document.body;
  if (!root) return { error: 'no-area', scope: opts.scope };

  // 'text' reads every text node in the DOM — including nodes that are
  // scrolled away, collapsed or display:none — but *not* the contents of
  // <script> and <style>. Plain textContent includes those, so a keyword
  // appearing anywhere in a page's inline JavaScript would match forever and
  // could never be seen to disappear. 'visible' is innerText, only what is
  // actually rendered; 'html' is the raw markup.
  const domText = (el) => {
    const skip = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1 };
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (skip[n.parentNode && n.parentNode.nodeName]
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let out = '';
    for (let n = walk.nextNode(); n; n = walk.nextNode()) out += `${n.nodeValue} `;
    return out;
  };

  const raw = opts.source === 'html'
    ? root.innerHTML
    : opts.source === 'visible'
      ? (root.innerText || '')
      : domText(root);
  const hay = opts.caseSensitive ? raw : raw.toLowerCase();

  const hits = [];
  for (const kw of opts.keywords) {
    let hit = false;
    let matched = kw; // what gets recorded as the hit — 'custom' overrides this below
    if (opts.matchType === 'selector') {
      try {
        hit = !!root.querySelector(kw);
      } catch {
        return { error: 'invalid-selector', kw };
      }
    } else if (opts.matchType === 'xpath') {
      // Unlike the selector branch above, `root` only sets the context node —
      // a leading `//` in XPath means "from the document root" regardless of
      // it, so a monitor area scope does not actually confine a `//` query.
      // That is XPath, not a bug here; a relative expression (`.//div`) does
      // stay scoped.
      try {
        hit = !!document.evaluate(kw, root, null, XPathResult.BOOLEAN_TYPE, null).booleanValue;
      } catch {
        return { error: 'invalid-xpath', kw };
      }
    } else if (opts.matchType === 'regex') {
      try {
        hit = new RegExp(kw, opts.caseSensitive ? '' : 'i').test(raw);
      } catch {
        return { error: 'invalid-regex', kw };
      }
    } else if (opts.matchType === 'custom') {
      // `##(term1|term2) (term3|term4)` — a leading `##` is optional, `|` is
      // OR within one parenthesised group, a space between groups is AND. A
      // string with no parens at all degrades to one implicit single-term
      // group, so a plain word typed here still works like plain text. This
      // has to stay entirely inline: scanPage() is serialised to a string by
      // chrome.scripting.executeScript and re-run standalone, so it cannot
      // call another top-level background.js function.
      const body = kw.replace(/^##/, '').trim();
      let groups;
      if (!body.includes('(')) {
        groups = body ? [[body]] : null;
      } else {
        // Only the space *between* groups is a delimiter — stripping all
        // whitespace here (as an earlier version of this did) corrupts any
        // multi-word term inside a group, turning "in stock" into "instock"
        // and silently breaking every match. Removing each matched group
        // instead and checking what's left is only whitespace (trimmed)
        // validates the "(a) (b)" shape without touching a term's own spaces.
        groups = [];
        const remainder = body.replace(/\(([^()]*)\)/g, (_all, inner) => {
          groups.push(inner.split('|').map((s) => s.trim()).filter(Boolean));
          return '';
        });
        if (remainder.trim() !== '' || !groups.length || groups.some((g) => !g.length)) groups = null;
      }
      if (!groups) return { error: 'invalid-custom', kw };
      let term = null;
      hit = groups.every((group) => {
        const found = group.find((g) => hay.includes(opts.caseSensitive ? g : g.toLowerCase()));
        if (found) term = found;
        return !!found;
      });
      // The raw expression is never literally on the page — only the one
      // concrete term that actually satisfied the last group is, and that is
      // what highlightMatch()/locateMatchPoint() (both plain literal-text
      // searches for anything that isn't 'selector'/'regex') need to find
      // something real rather than search for "##(...)" and fail silently.
      matched = term || groups[0][0];
    } else {
      hit = hay.includes(opts.caseSensitive ? kw : kw.toLowerCase());
    }
    if (hit) hits.push(matched);
  }

  let fp = 0;
  for (let i = 0; i < raw.length; i++) fp = (Math.imul(fp, 31) + raw.charCodeAt(i)) | 0;

  // 'changed' mode opts into getting the actual scanned text back (capped —
  // this is a defensive ceiling for the unscoped whole-page case, not the
  // expected path; monitorScope already lets a job narrow this on purpose),
  // so runMonitor() can diff two scans against each other for a highlight
  // snippet instead of just knowing *that* something changed. 200000 has to
  // be a literal here, not a shared top-level constant — this function is
  // serialised to a string and re-run standalone in the page, so it cannot
  // close over anything outside itself.
  const rawOut = opts.wantRaw && raw.length <= 200000 ? raw : undefined;

  // Cheap heuristics for the two states worth interrupting a run for.
  let captcha = false;
  let errored = false;
  if (opts.wantCaptcha || opts.wantError) {
    const low = (document.body?.innerText || '').toLowerCase().slice(0, 4000);
    if (opts.wantCaptcha) {
      captcha = !!document.querySelector(
        '.g-recaptcha, #g-recaptcha, .h-captcha, #cf-challenge-running, '
        + 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')
        || /verify (that )?you( a|')re (a )?human|i'm not a robot|unusual traffic/.test(low);
    }
    if (opts.wantError) {
      errored = /\b(4\d{2}|5\d{2})\b[^\n]{0,20}(error|forbidden|not found|unavailable)/.test(low)
        || /(page|site) (can.?t be reached|not found)|internal server error|service unavailable|gateway time-?out/.test(low);
    }
  }

  return { hits, fingerprint: `${fp}:${raw.length}`, captcha, errored, raw: rawOut };
}

/** scanPage() runs inside the page and can't reach t() — translate its error code here instead. */
function scanErrorMessage(out) {
  if (!out?.error) return null;
  switch (out.error) {
    case 'no-area': return t('bgErrMonitorAreaNotFound', 'Monitor area not found: {scope}', { scope: out.scope });
    case 'invalid-selector': return t('bgErrInvalidSelectorKw', 'Invalid selector: {kw}', { kw: out.kw });
    case 'invalid-regex': return t('bgErrInvalidRegexKw', 'Invalid regex: {kw}', { kw: out.kw });
    case 'invalid-xpath': return t('bgErrInvalidXPathKw', 'Invalid XPath: {kw}', { kw: out.kw });
    case 'invalid-custom': return t('bgErrInvalidCustomKw', 'Invalid expression: {kw}', { kw: out.kw });
    default: return out.error;
  }
}

/** Runs inside the page: ring the matched element so it is findable by eye. */
function highlightMatch(opts) {
  const ID = '__mcr_hl';
  // ms === 0 means "leave it up": the job stopped on this match, so there is no
  // next reload to make room for and the marked word is the end state.
  const LIFE = opts.ms === 0 ? 0 : (opts.ms || 8000);
  document.getElementById(ID)?.remove();

  /**
   * The text node and offset where the keyword sits, or null.
   *
   * Deliberately *not* the first match in DOM order. A big app carries a lot of
   * text that is never drawn — collapsed menus, virtualised rows, aria-only
   * labels — and the first "market" on Facebook is nowhere near the
   * "Marketplace" you can see in the sidebar. Taking it meant marking a
   * zero-size node and scrolling to a random part of the page. Prefer what is
   * on screen, then anything that is at least rendered.
   */
  const locate = () => {
    const root = opts.scope ? document.querySelector(opts.scope) : document.body;
    if (!root) return null;

    if (opts.matchType === 'selector') {
      try {
        const el = root.querySelector(opts.keyword);
        return el ? { el } : null;
      } catch {
        return null;
      }
    }

    const flags = opts.caseSensitive ? 'g' : 'gi';
    const re = opts.matchType === 'regex'
      ? new RegExp(opts.keyword, flags)
      : new RegExp(opts.keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);

    // Same exclusions as the scanner: a keyword inside inline JavaScript is not
    // something the user can see, so it must not be what we point at.
    const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1 };
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (SKIP[n.parentNode && n.parentNode.nodeName]
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });

    let best = null;
    let scanned = 0;
    for (let n = walk.nextNode(); n && scanned < 400; n = walk.nextNode()) {
      re.lastIndex = 0;
      const m = re.exec(n.nodeValue);
      if (!m || !m[0]) continue;
      scanned++;

      const hit = { node: n, from: m.index, to: m.index + m[0].length };

      // A text node inside a 0x0 `overflow:hidden` box still measures, so its
      // own rect is not proof of anything — Facebook's accessibility labels sit
      // in exactly such boxes and that is what used to get marked. Ask the
      // element whether it is really being drawn, then whether it has any size.
      const host = n.parentElement;
      if (!host) continue;
      if (host.checkVisibility
        && !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const hr = host.getBoundingClientRect();
      if (hr.width < 1 || hr.height < 1) continue;

      const r = rects(hit)[0];
      if (!r || (!r.width && !r.height)) continue;
      best = best || hit;                            // drawn somewhere: keep as fallback
      const onScreen = r.bottom > 0 && r.top < innerHeight
        && r.right > 0 && r.left < innerWidth;
      if (onScreen) return hit;                      // in front of the user: done
    }
    return best;
  };

  /** Viewport rectangles covering just the matched text. */
  const rects = (hit) => {
    if (hit.el) return [...hit.el.getClientRects()];
    const r = document.createRange();
    try {
      r.setStart(hit.node, hit.from);
      r.setEnd(hit.node, hit.to);
    } catch {
      return [];
    }
    return [...r.getClientRects()];
  };

  const first = locate();
  if (!first) return false;

  // Drawn as our own overlay rather than by styling the page's own element:
  // a React app rebuilds that subtree within a frame or two and the inline
  // style goes with it — measured on a re-rendering page, the highlight was
  // gone inside 600ms of a 5s lifetime. Nothing here touches the page's DOM.
  const box = document.createElement('div');
  box.id = ID;
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483645;pointer-events:none';
  /**
   * The matched text is *redrawn* black-on-yellow over the original rather than
   * tinted. A translucent wash over dark text on a dark page is close to
   * invisible, which is the state this started in; painting the word again in
   * the browser-find idiom reads the same on any site.
   */
  const paint = (rs, word, host) => {
    box.textContent = '';
    const f = host ? getComputedStyle(host) : null;
    for (const r of rs) {
      if (!r.width && !r.height) continue;
      const d = document.createElement('div');
      d.style.cssText = [
        'position:fixed', `left:${r.left}px`, `top:${r.top}px`,
        `width:${r.width}px`, `height:${r.height}px`,
        'background:#FFE14D', 'color:#111', 'border-radius:2px',
        'box-shadow:0 0 0 2px #FA966E, 0 2px 10px rgba(0,0,0,.35)',
        'pointer-events:none', 'display:flex', 'align-items:center',
        'justify-content:center', 'overflow:hidden', 'white-space:pre',
        `font:${f ? f.font || `${f.fontWeight} ${f.fontSize}/${f.lineHeight} ${f.fontFamily}` : '600 14px sans-serif'}`,
      ].join(';');
      if (rs.length === 1 && word) d.textContent = word;
      box.appendChild(d);
    }
  };
  const wordOf = (hit) => (hit.el ? '' : hit.node.nodeValue.slice(hit.from, hit.to));
  paint(rects(first), wordOf(first), first.el || first.node.parentElement);
  document.documentElement.appendChild(box);

  // Scroll to it only when it is actually off-screen. Yanking the page when
  // the match is already in front of you is disorienting, and on a job that
  // matches every reload it would fight you continuously.
  const seen = rects(first)[0];
  const offscreen = !seen || seen.bottom <= 0 || seen.top >= innerHeight
    || seen.right <= 0 || seen.left >= innerWidth;
  if (offscreen) {
    (first.el || first.node.parentElement)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // Re-find and re-measure while it is up, so it tracks a re-render, a reflow
  // or the user scrolling instead of pointing at where the text used to be.
  const follow = setInterval(() => {
    const hit = locate();
    if (!hit) return;
    paint(rects(hit), wordOf(hit), hit.el || hit.node.parentElement);
  }, 250);

  // A temporary mark stops following once it's about to disappear anyway —
  // that bound is what keeps a timer from outliving the box for the life of
  // the tab. A permanent mark (LIFE === 0, the job stopped on this match) has
  // no removal to hand off to, so it has to keep tracking indefinitely:
  // capping it here left the box frozen at a stale viewport position after
  // 30s, drifting away from the real text on the next scroll instead of
  // marking the end state it's supposed to represent.
  if (LIFE) {
    setTimeout(() => clearInterval(follow), LIFE);
    setTimeout(() => box.remove(), LIFE);
  }
  return true;
}

/**
 * Runs inside the page: a toast for a match, separate from highlightMatch()'s
 * ring around the matched element itself — this is a notification about the
 * event, not a pointer to where it happened, so it still shows for
 * 'changed'/'lost'/captcha/error alerts that have nothing on-page to ring.
 *
 * Deliberately has no close button. A click on one would fire mousedown on
 * `window`, and watchInteraction() (unlike watchDom()) has no exclusion for
 * elements under the __mcr_ prefix — it would risk being misread as the user
 * interacting with the page and pausing/stopping the job as a side effect of
 * dismissing a toast. Hover only pausing the auto-dismiss timer sidesteps
 * that entirely, and still lets it be read before it goes.
 *
 * The __mcr_ id prefix is load-bearing, not cosmetic: watchDom()'s
 * MutationObserver explicitly ignores mutations under it, specifically so
 * this element's own mount/unmount can never be mistaken for "the page
 * changed" by instantDetection.
 */
function notifyBanner(opts) {
  const ID = '__mcr_banner';
  document.getElementById(ID)?.remove();

  const PLACE = {
    topLeft: 'top:14px;left:14px', topRight: 'top:14px;right:14px',
    bottomLeft: 'bottom:14px;left:14px', bottomRight: 'bottom:14px;right:14px',
    center: 'top:50%;left:50%;transform:translate(-50%,-50%)',
  };
  const el = document.createElement('div');
  el.id = ID;
  el.style.cssText = [
    'position:fixed', PLACE[opts.position] || PLACE.bottomRight,
    // One below the timer overlay's 2147483646 and the highlight's 2147483645
    // — and deliberately not 2147483647, which is the picker overlay's own
    // z-index and the exact value test/run_tests.py's overlay_count() greps
    // for; sharing it would make the banner miscounted as a picker overlay
    // in any test where both could be on screen at once.
    'z-index:2147483644', 'max-width:320px',
    'background:rgba(30,30,30,.96)', 'color:#FAE6D2',
    'font:600 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    'padding:10px 14px', 'border-radius:10px',
    'box-shadow:0 6px 20px rgba(0,0,0,.4)', 'letter-spacing:.01em',
  ].join(';');

  const title = document.createElement('div');
  title.textContent = opts.title || '';
  title.style.cssText = 'font-weight:700;margin-bottom:2px';
  const message = document.createElement('div');
  message.textContent = opts.message || '';
  message.style.cssText = 'font-weight:400;opacity:.85';
  el.append(title, message);
  document.documentElement.appendChild(el);

  const life = Math.max(1000, opts.ms || 8000);
  let deadline = Date.now() + life;
  let remaining = life;
  let timer = setTimeout(() => el.remove(), life);
  el.addEventListener('mouseenter', () => {
    clearTimeout(timer);
    remaining = Math.max(0, deadline - Date.now());
  });
  el.addEventListener('mouseleave', () => {
    deadline = Date.now() + remaining;
    timer = setTimeout(() => el.remove(), remaining);
  });
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: 'Play an alert tone when a watched page matches.',
  });
}

/**
 * createDocument() resolves once the document exists, which is *before* its
 * script has run and registered onMessage. Sending immediately therefore loses
 * the first alert after the audio document is created — including the first one
 * after "Silence alerts" tore it down. Retry briefly until the listener is up.
 */
async function sendToOffscreen(msg, tries = 6) {
  for (let i = 0; ; i++) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
      const gone = /Receiving end does not exist/i.test(String(e?.message || e));
      if (!gone || i >= tries - 1) throw e;
      await sleep(50);
    }
  }
}

async function playAlert(cfg) {
  // Same shape of guard as ensureAttached's for clicking: a browser without
  // this API can't be made to have it, so fail cleanly rather than throw
  // "chrome.offscreen is undefined" from three calls deep.
  if (!chrome.offscreen) {
    throw new Error(t('bgErrNoAudioApi', 'This browser has no audio-playback API for alert sounds.'));
  }
  await ensureOffscreen();
  const base = {
    type: 'playAlert',
    tone: cfg.alertTone,
    volume: cfg.alertVolume,
    repeat: cfg.alertRepeat,
    length: cfg.soundLength,
    seconds: cfg.soundSeconds,
    url: cfg.soundUrl,
    errors: {
      unreachable: t('bgSoundUnreachable', 'Could not reach that sound URL'),
      http: t('bgSoundHttp', 'Sound URL returned {status}'),
      decode: t('bgSoundDecode', 'That URL is not an audio file Chrome can play'),
    },
  };

  if (cfg.alertTone === 'url' && !cfg.soundUrl) {
    throw new Error(t('bgErrPickSoundUrl', 'Pick a sound file URL first'));
  }

  let res = await sendToOffscreen(base);

  // The audio document has no storage access, so it asks for the bytes the
  // first time it meets a custom sound; afterwards it plays from its cache.
  if (res?.need === 'data') {
    const { sounds = [] } = await chrome.storage.local.get('sounds');
    const found = sounds.find((s) => s.id === res.id);
    if (!found) throw new Error(t('bgErrCustomSoundGone', 'That custom sound is no longer saved'));
    res = await sendToOffscreen({ ...base, data: found.data });
  }

  if (res && res.ok === false) throw new Error(res.error || t('bgErrCouldNotPlayAlert', 'Could not play the alert'));
  return res;
}

/**
 * Reads a match's title/message aloud, through the same offscreen document
 * playAlert() uses — a service worker has no window and therefore no
 * speechSynthesis, exactly the reason the offscreen document exists at all.
 */
async function speak(cfg, text) {
  if (!chrome.offscreen) {
    throw new Error(t('bgErrNoAudioApi', 'This browser has no audio-playback API for alert sounds.'));
  }
  await ensureOffscreen();
  const res = await sendToOffscreen({
    type: 'speak', text, voice: cfg.voiceName, rate: cfg.voiceRate, volume: cfg.alertVolume,
  });
  if (res && res.ok === false) throw new Error(res.error || t('bgErrCouldNotSpeak', 'Could not read the alert aloud'));
  return res;
}

// Uploaded audio changed: drop whatever the audio document decoded earlier.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.sounds) return;
  try {
    if (await chrome.offscreen.hasDocument()) {
      await sendToOffscreen({ type: 'forgetSounds' }, 2);
    }
  } catch { /* nothing listening; it will decode fresh anyway */ }
});

/** Silence any repeating tone and clear every outstanding notification. */
async function killAlarm() {
  try {
    if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  } catch { /* nothing playing */ }
  const all = await chrome.notifications.getAll();
  await Promise.all(Object.keys(all).map((id) => chrome.notifications.clear(id)));
  notifTabs.clear();
}

const getAlerts = async () => (await chrome.storage.session.get(ALERTS_KEY))[ALERTS_KEY] || [];

async function recordAlert(entry) {
  const list = await getAlerts();
  list.unshift(entry);
  await chrome.storage.session.set({ [ALERTS_KEY]: list.slice(0, 30) });
}

const jsonPost = (obj) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(obj),
});

/**
 * Shapes a webhook's URL/body/headers per `hook.service`, matching Auto
 * Refresh Plus's own per-service formats so an existing Discord/Slack/
 * Telegram/Mattermost/ntfy target just works. `body` is the same metadata
 * object every hook has always received — `default`/'custom' returns it
 * unchanged, which is what keeps the generic-webhook shape (and its tests)
 * byte-identical for anyone who hasn't picked a service.
 */
function webhookRequest(hook, body) {
  const { keyword, type, url } = body;
  switch (hook.service) {
    case 'discord':
      return { url: hook.url, options: jsonPost({ content: `New event triggered: ${keyword} (${type}) from ${url}` }) };
    case 'slack':
      return { url: hook.url, options: jsonPost({ text: `New event triggered: ${keyword} (${type}) from ${url}` }) };
    case 'telegram':
      return {
        url: `${hook.url}/bot${hook.accessToken}/sendMessage`,
        options: jsonPost({ chat_id: hook.chatId, text: `New event triggered: ${keyword} (${type}) from ${url}` }),
      };
    case 'mattermost':
      return { url: hook.url, options: jsonPost({ text: `New event triggered: (${type}) ${keyword} from ${url}` }) };
    case 'ntfy':
      return {
        url: `${hook.url}/${hook.topic}`,
        options: {
          method: 'POST',
          headers: { Authorization: `Bearer ${hook.accessToken}`, 'X-Priority': '3', 'X-Title': `${type} the target text` },
          body: `New event triggered: ${keyword} (${type}) from ${url}`,
        },
      };
    default:
      return { url: hook.url, options: jsonPost(body) };
  }
}

/** Everything that happens when a watch condition is met. */
async function fireAlert(job, hits, why) {
  const cfg = job.cfg;
  job.matches++;
  job.lastMatchAt = Date.now();
  job.lastMatch = hits.join(', ') || why;

  let url = '';
  let host = '';
  try {
    const tab = await chrome.tabs.get(job.tabId);
    url = tab.url;
    job.lastTitle = tab.title || '';
    host = new URL(url).host;
  } catch {
    /* tab may have gone */
  }

  // Shared by the notification, the voice announcement and the on-page
  // banner, so all three read the same title/message a user configured once.
  // `event` is deliberately the raw `why` code ('found'/'lost'/'changed'/
  // 'captcha'/'error') rather than a prettified phrase — the same value
  // webhooks already post as `type`/`mode`, so a template and a webhook
  // template agree on what {event} means.
  const vars = { keyword: hits.join(', ') || why, event: why, website: host };
  const defaultTitle = why === 'changed' ? t('bgNotifyPageChanged', 'Page changed')
    : why === 'captcha' ? t('bgNotifyCaptchaDetected', 'Captcha detected')
      : why === 'error' ? t('bgNotifyErrorPageDetected', 'Error page detected')
        : t('bgNotifyMatch', 'Match: {list}', { list: hits.join(', ') });
  const defaultMessage = host ? t('bgNotifyOnHost', 'on {host}', { host })
    : t('bgNotifyWatchedPageTriggered', 'Watched page triggered');
  const alertTitle = cfg.notifyTitleTemplate ? applyTemplate(cfg.notifyTitleTemplate, vars) : defaultTitle;
  const alertMessage = cfg.notifyMessageTemplate ? applyTemplate(cfg.notifyMessageTemplate, vars) : defaultMessage;

  await recordAlert({
    tabId: job.tabId, host, match: job.lastMatch, mode: why, at: job.lastMatchAt,
  });
  await setBadgeRaw(job.tabId, '!', '#E2705A');

  // Halt *before* the side effects, not after. None of the notification, sound,
  // highlight or webhook work below decides whether the job keeps running, but
  // all of it takes time — the audio document alone can cost a second or two to
  // create — and the countdown carried on ticking through it. "Stop on match"
  // that visibly counts down for another two seconds reads as broken.
  // The click has to come first: stopping detaches the debugger it needs.
  if (cfg.clickOnMatch) {
    try {
      // 'lost'/captcha/error alerts carry no specific keyword to locate, and
      // a vanished element by the time we get here is a real possibility
      // either way — both fall back to the configured target rather than
      // clicking nothing. 'changed' is excluded here on purpose too, even
      // though it can carry a diff snippet in `hits` now (see fireAlert's
      // caller) — a snippet is just changed *text*, not necessarily inside
      // anything clickable, so click-on-match keeps its existing, predictable
      // fallback to the configured target rather than chasing it.
      const point = cfg.clickMatchTarget === 'element' && hits.length && why !== 'changed'
        ? await locateMatchPoint(job, hits[0])
        : null;
      await doClick(job, undefined, point || undefined);
    } catch (e) {
      job.lastError = String(e?.message || e);
      job.lastErrorSource = 'click';
    }
  }
  // Same reasoning, same position: a job about to stop still needs the
  // debugger it hasn't lost yet, so 'onDetection' click targets fire here
  // too, before the halt below. 'newTab' targets are paired with detection
  // rather than refresh — the popup lists "Open in a new tab" alongside "On
  // keyword match" in the same trigger picker, not alongside "On refresh" —
  // and firing them here costs nothing extra: openClickTargetTab() never
  // touches CDP, so it has no debugger-detach ordering to respect either way.
  if ((cfg.clickTargets || []).some((t) => t.trigger === 'onDetection' || t.trigger === 'newTab')) {
    await fireClickTargets(job, 'onDetection');
    await fireClickTargets(job, 'newTab');
  }
  if (cfg.onDetect === 'stop') {
    // The job reached the end condition it was configured for — same as the
    // user pressing Stop themselves. Without this an Autostart-listed tab
    // gets its match-and-stop undone by the next minute's sweep.
    suppress(job.tabId);
    await stopJob(job.tabId, t('bgReasonMatched', 'Matched "{match}" — stopped', { match: job.lastMatch }));
  } else if (cfg.onDetect === 'pause') {
    pauseJob(job.tabId);
  }

  // Unlike the click targets above, a custom script never touches
  // chrome.debugger — chrome.scripting.executeScript needs no attachment at
  // all — so it has no reason to precede the halt the way clickOnMatch and
  // clickTargets do. It belongs with the other slow, order-independent side
  // effects below instead. Split by `why` rather than one generic "matched"
  // trigger, so a script can react specifically to a keyword appearing,
  // disappearing, or the region simply changing — captcha/error have no
  // equivalent script trigger and fire nothing here.
  const SCRIPT_TRIGGER_FOR_WHY = { found: 'onFound', lost: 'onLost', changed: 'onChanged' };
  if (SCRIPT_TRIGGER_FOR_WHY[why]) {
    await runCustomScripts(job, SCRIPT_TRIGGER_FOR_WHY[why]);
  }

  // Same reasoning as custom scripts above: no chrome.debugger involved, so no
  // reason to run before the halt. Every enabled macro fires on any detection —
  // found/lost/changed, same scope custom scripts cover; captcha/error carry no
  // matched element for a macro's steps to reasonably act on.
  if (SCRIPT_TRIGGER_FOR_WHY[why] && (cfg.macros || []).some((m) => m.enabled)) {
    for (const macro of cfg.macros.filter((m) => m.enabled)) {
      await runMacroSteps(job, macro.steps);
    }
  }

  if (cfg.alertHighlight && hits.length) {
    chrome.scripting.executeScript({
      target: { tabId: job.tabId },
      func: highlightMatch,
      args: [{
        // 'changed' mode doesn't use matchType for matching at all (it can
        // bypass keywords entirely), so a job's matchType here may just be
        // leftover from prior use in Found/Lost mode — treating a diff
        // snippet as a regex/selector/XPath would silently fail to locate
        // it. Force literal text for 'changed' specifically.
        keyword: hits[0], matchType: why === 'changed' ? 'text' : cfg.matchType,
        scope: cfg.monitorScope, caseSensitive: cfg.caseSensitive,
        // Stopping on the match means the page is not going anywhere, so the
        // mark stays put rather than clearing itself a few seconds later.
        ms: cfg.onDetect === 'stop' ? 0 : HIGHLIGHT_MS,
      }],
    }).catch(() => {});

    // A highlight the next reload wipes half a second later is no highlight at
    // all. Hold the reload just long enough to see the word that was found,
    // then let the normal cadence resume — the delay is not compounded, because
    // the following interval is measured from when this one was due.
    if (job.running && !job.paused && cfg.reloadEnabled && job.timers.reload
        && (!job.nextReloadAt || job.nextReloadAt - Date.now() < HIGHLIGHT_MS)) {
      clearTimeout(job.timers.reload);
      scheduleReload(job, HIGHLIGHT_MS);
    }
  }

  if (cfg.onPageBanner) {
    chrome.scripting.executeScript({
      target: { tabId: job.tabId },
      func: notifyBanner,
      args: [{ title: alertTitle, message: alertMessage, position: cfg.timerPosition, ms: HIGHLIGHT_MS }],
    }).catch(() => {});
  }

  if (cfg.alertSound) {
    playAlert(cfg).catch((e) => {
      job.lastError = t('bgAlertSoundError', 'Alert sound: {msg}', { msg: e.message });
      job.lastErrorSource = 'sound';
    });
  }

  if (cfg.voiceAnnounce) {
    speak(cfg, `${alertTitle}. ${alertMessage}`).catch((e) => {
      job.lastError = t('bgVoiceAnnounceError', 'Voice announcement: {msg}', { msg: e.message });
      job.lastErrorSource = 'voice';
    });
  }

  if (cfg.alertNotify) {
    const id = `mcr-${job.tabId}-${Date.now()}`;
    notifTabs.set(id, {
      tabId: job.tabId,
      ...(hits.length ? {
        keyword: hits[0], matchType: cfg.matchType, scope: cfg.monitorScope, caseSensitive: cfg.caseSensitive,
      } : {}),
    });
    chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: alertTitle,
      message: alertMessage,
      priority: 2,
      requireInteraction: true,
    }, () => {
      // chrome.runtime.lastError here is Chrome refusing to create the
      // notification (e.g. a bad icon path) — it is NOT set when the OS
      // itself blocks it (macOS Focus/DND, or Chrome's notification
      // permission off in System Settings), which fails silently by design
      // on every extension, not just this one. Surfacing what we *can* see
      // beats swallowing it outright, since "why didn't I get notified" had
      // no trail to follow before this.
      if (chrome.runtime.lastError) {
        job.lastError = t('bgNotifyFailed', 'Notification failed: {msg}', { msg: chrome.runtime.lastError.message });
        job.lastErrorSource = 'notify';
      }
    });
  }

  const hooks = cfg.webhookEnabled ? [
    ...(cfg.webhookUrl ? [{ name: 'Webhook', url: cfg.webhookUrl, enabled: true }] : []),
    ...(prefs.webhooks || []).filter((h) => h.enabled !== false && h.url),
  ] : [];
  // 'changed' mode's hits can now carry a diff snippet (see runMonitor) —
  // that snippet is scraped page text, not a keyword the user typed, so
  // unlike every other value of `hits` it must never reach here: the
  // webhook leaves the browser, for a URL the user supplies, and "the
  // page's contents are never posted out" (below) has to stay true
  // regardless of what a local feature starts putting in `hits`.
  const hookHits = why === 'changed' ? [] : hits;
  const hookBody = {
    // `keyword`, `type` and `url` are the names Auto Refresh Plus posts, so
    // an existing Telegram/Zapier template keeps working unchanged. The rest
    // is extra context; page contents are still never included.
    keyword: hookHits.join(', ') || why,
    type: why,
    url,
    title: job.lastTitle || '',
    host,
    at: new Date(job.lastMatchAt).toISOString(),
    event: 'match',
    mode: why,
    matched: hookHits,
  };
  for (const hook of hooks) {
    // Deliberately metadata only — the page's contents are never posted out.
    // webhookRequest() only ever sees hookBody (already scrubbed above for
    // 'changed'), so that guarantee holds for every service, not just custom.
    const { url: reqUrl, options } = webhookRequest(hook, hookBody);
    fetch(reqUrl, options).catch((e) => {
      job.lastError = t('bgWebhookFailed', 'Webhook "{name}" failed: {msg}', { name: hook.name, msg: e.message });
      job.lastErrorSource = 'webhook';
    });
  }

  if (cfg.alertFocus) {
    try {
      const tab = await chrome.tabs.get(job.tabId);
      await chrome.tabs.update(job.tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch { /* tab may have gone */ }
  }

}

/**
 * Serialises runMonitor() per job. Two scans landing in each other's gap is
 * exactly the bug a timer-based poll shipped once (see the scanBeforeReload
 * comment below): one of them clears `job.lastCondition` synchronously before
 * its own await, and whichever scan finishes second sees that undefined edge
 * and alerts on whatever is already on the page. `instantDetection` adds a
 * trigger that can land at genuinely arbitrary times, including mid-scan, so
 * this now matters in a way it did not when every call site fired on its own
 * fixed schedule.
 */
function beginScan(job) {
  if (job.scanBusy) return false;
  job.scanBusy = true;
  return true;
}
function endScan(job) { job.scanBusy = false; }

/**
 * `complete` fires when the document finished loading, but a single-page app
 * fetches its content immediately afterwards — so one scan at that moment sees
 * an empty shell and nothing more ever fires. Re-scan a few times over the
 * next few seconds to catch content that arrives late.
 */
const AFTER_LOAD_SWEEP = [0, 1200, 3000, 6000];

function sweepAfterLoad(job) {
  const wait = (job.cfg.afterLoadScanDelay || 0) * 1000;
  for (const delay of AFTER_LOAD_SWEEP) {
    const t = setTimeout(async () => {
      job.sweeps.delete(t);
      if (!job.running || job.paused || !job.cfg.monitorEnabled) return;
      if (!beginScan(job)) return; // another scan already owns this moment
      try {
        await runMonitor(job);
      } catch (e) {
        // A reload can tear the frame down mid-scan; the next sweep covers it.
        if (!/Frame with ID|No frame with id|No tab with id/i.test(String(e?.message || e))) {
          job.lastError = String(e?.message || e);
          job.lastErrorSource = 'monitor';
        }
      } finally {
        endScan(job);
      }
    }, wait + delay);
    job.sweeps.add(t);
  }
}

// A diff spanning more than this (a near-total page rewrite, e.g. an SPA
// re-render) isn't "point at what changed" material anyway — falls back to
// no snippet, same as before this existed.
const DIFF_SNIPPET_MAX = 200;

/**
 * Common-prefix/common-suffix trim — the cheapest diff shape that still
 * localises a single-region change (a price, a stock-status label, a
 * countdown) without pulling in a real diff library. Runs in the background
 * script, not injected into the page, so — unlike scanPage() — it can be a
 * normal function that closes over nothing but its own arguments.
 */
function diffSnippet(oldStr, newStr, maxLen) {
  if (oldStr === newStr) return '';
  let start = 0;
  const minLen = Math.min(oldStr.length, newStr.length);
  while (start < minLen && oldStr[start] === newStr[start]) start++;
  let endOld = oldStr.length;
  let endNew = newStr.length;
  while (endOld > start && endNew > start && oldStr[endOld - 1] === newStr[endNew - 1]) {
    endOld--;
    endNew--;
  }
  const snippet = newStr.slice(start, endNew).trim();
  return snippet.length && snippet.length <= maxLen ? snippet : '';
}

async function runMonitor(job, { baseline = false } = {}) {
  const cfg = job.cfg;
  if (!cfg.monitorEnabled) return;
  if (cfg.monitorMode !== 'changed' && !cfg.keywords.length) return;

  // allFrames so same-origin iframes count as part of the page. Frames that
  // don't contain the scope simply report an error; that only matters if every
  // frame failed.
  const frames = await chrome.scripting.executeScript({
    target: { tabId: job.tabId, allFrames: true },
    func: scanPage,
    args: [{
      keywords: cfg.keywords, matchType: cfg.matchType, scope: cfg.monitorScope,
      source: cfg.matchSource, caseSensitive: cfg.caseSensitive,
      wantCaptcha: cfg.alarmOnCaptcha, wantError: cfg.alarmOnError,
      wantRaw: cfg.monitorMode === 'changed',
    }],
  });

  // frameId carried through (not just the result) so 'changed' mode can
  // diff each frame against its own previous scan, not a blob of every
  // frame's text joined together — see the monitorMode==='changed' branch.
  const good = frames.filter((f) => f?.result && !f.result.error)
    .map((f) => ({ frameId: f.frameId, ...f.result }));
  if (!good.length) {
    const firstOut = frames.map((f) => f?.result).find((r) => r?.error);
    throw new Error(scanErrorMessage(firstOut) || t('bgErrMonitorUnreadable', 'Monitor could not read the page'));
  }
  // A scan that gets this far actually read the page. Without this, one
  // transient failure — the scope selector not rendered yet on a single slow
  // cycle, a mid-navigation race — sets `lastError` and it never clears again,
  // since nothing else here ever did. The popup's banner prefers lastError
  // over a match, so every real detection afterward silently loses its "Matched"
  // banner to a stale error from a cycle that has long since succeeded — the
  // watcher looks broken while it is actually working.
  // Only clear an error *this* scan is responsible for — `lastError` is one
  // shared slot for click, sound, webhook and attach failures too, and a scan
  // succeeding a moment after an unrelated webhook failure must not erase it.
  if (job.lastErrorSource === 'monitor') {
    job.lastError = null;
    job.lastErrorSource = null;
  }

  const out = {
    hits: [...new Set(good.flatMap((r) => r.hits))],
    fingerprint: good.map((r) => r.fingerprint).join('|'),
    captcha: good.some((r) => r.captcha),
    errored: good.some((r) => r.errored),
  };

  // A captcha or an error page is worth interrupting for regardless of
  // keywords, but only on the transition into that state.
  for (const [flag, why] of [['captcha', 'captcha'], ['errored', 'error']]) {
    if (!out[flag]) {
      job[`saw_${flag}`] = false;
      continue;
    }
    if (job[`saw_${flag}`]) continue;
    job[`saw_${flag}`] = true;
    if (baseline) continue;
    await fireAlert(job, [], why);
    if (!job.running) return;
  }

  job.lastScanAt = Date.now();

  if (cfg.monitorMode === 'changed') {
    // The trigger is unchanged from before this diffing existed: did the
    // joined fingerprint change. The snippet search below is purely
    // additive best-effort on top of that — if no frame has a usable raw
    // pair (cap exceeded, or a frame seen for the first time), `snippet`
    // stays '' and this fires exactly as it always did, with empty hits.
    const prev = job.fingerprint;
    const prevFrames = job.frameSnapshots;
    job.fingerprint = out.fingerprint;
    job.frameSnapshots = Object.fromEntries(
      good.map((r) => [r.frameId, { fingerprint: r.fingerprint, raw: r.raw }]));
    if (!baseline && prev !== undefined && prev !== out.fingerprint) {
      let snippet = '';
      if (prevFrames) {
        for (const r of good) {
          const p = prevFrames[r.frameId];
          if (p && p.fingerprint !== r.fingerprint && r.raw !== undefined && p.raw !== undefined) {
            snippet = diffSnippet(p.raw, r.raw, DIFF_SNIPPET_MAX);
            if (snippet) break;
          }
        }
      }
      await fireAlert(job, snippet ? [snippet] : [], 'changed');
    }
    return;
  }

  const wantFound = cfg.monitorMode === 'found';

  // skipRepeat mutes a keyword that has already been reported once, so a value
  // that flickers in and out doesn't alert every time it returns.
  const fresh = wantFound && cfg.skipRepeat
    ? out.hits.filter((k) => !job.seen.has(k))
    : out.hits;

  // 'any' (requiredHits=1) reproduces the exact pre-5.3 formulas below byte
  // for byte — found: fresh.length>0, lost: hits.length===0 — so an existing
  // profile with no matchLogic saved (normalise() defaults it to 'any')
  // behaves identically to before this existed. 'all' requires every
  // keyword present for 'found', and for 'lost' fires the moment even one
  // goes missing rather than waiting for all of them to.
  const requiredHits = cfg.matchLogic === 'all' ? cfg.keywords.length : 1;
  const condition = wantFound ? fresh.length >= requiredHits : out.hits.length < requiredHits;

  // The very first scan of a job only records where things stand. Without
  // this, starting on a page that already contains the keyword fires an alert
  // instantly — and with "stop on detection" that killed the job before the
  // first reload, which looked like the reloader never starting at all.
  // `alertOnFirstScan` opts back in: some people are watching a page precisely
  // because it may already say the thing, and waiting a whole interval to be
  // told so is useless.
  if (baseline && !cfg.alertOnFirstScan) {
    job.lastCondition = condition;
    return;
  }

  // Edge-triggered: alert on the transition, not on every scan while it holds.
  if (condition && job.lastCondition !== true) {
    job.lastCondition = true;
    if (wantFound && cfg.skipRepeat) fresh.forEach((k) => job.seen.add(k));
    await fireAlert(job, wantFound ? fresh : cfg.keywords, cfg.monitorMode);
  } else if (!condition) {
    job.lastCondition = false;
  }
}

// ------------------------------------------------------------- scheduling

function clearTimers(job) {
  for (const t of job.sweeps || []) clearTimeout(t);
  job.sweeps?.clear();
  for (const key of ['reload', 'click', 'afterLoad', 'monitor', 'deadline', 'interact', 'clickTargetsRefresh']) {
    if (job.timers[key]) {
      clearTimeout(job.timers[key]);
      job.timers[key] = null;
    }
  }
}

/**
 * Next delay for a repeating action, anchored to when this one was *due*
 * rather than to when it finished. Without this, however long the work took
 * (a click glide is several hundred ms) silently gets added to every gap and
 * "every 1s" drifts into "every 1.5s".
 */
function nextDelay(due, computeMs) {
  return Math.max(200, computeMs() - (Date.now() - due));
}

/**
 * Runs inside the page for 'xhr' reload mode: fetch this page's own URL and
 * swap fresh markup into the live DOM, without a real navigation. Standalone
 * on purpose — chrome.scripting.executeScript's `func` is serialised to a
 * string and re-run in the page; it cannot close over or call another
 * background.js function, so everything it needs is a page-native global.
 * A <script> tag in the fetched HTML never runs — innerHTML does not execute
 * script content — so this only actually redraws server-rendered markup, not
 * a region a page's own script draws.
 */
function xhrRefresh(opts) {
  return fetch(location.href, {
    cache: opts.bypassCache ? 'reload' : 'default',
    credentials: 'same-origin',
  }).then((res) => {
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return res.text().then((html) => {
      const fresh = new DOMParser().parseFromString(html, 'text/html');
      const sel = opts.selector && opts.selector.trim();
      const target = sel ? document.querySelector(sel) : document.body;
      const source = sel ? fresh.querySelector(sel) : fresh.body;
      if (!target) return { ok: false, reason: 'no-target', sel };
      if (!source) return { ok: false, reason: sel ? 'no-source' : 'no-body', sel };
      target.innerHTML = source.innerHTML;
      return { ok: true };
    });
  }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
}

/** Runs xhrRefresh() in the tab and folds the result into the job's error state. */
async function doXhrRefresh(job) {
  let out;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: job.tabId },
      func: xhrRefresh,
      args: [{ bypassCache: job.cfg.bypassCache, selector: job.cfg.xhrSelector }],
    });
    out = res?.result;
  } catch (e) {
    out = { ok: false, error: e.message };
  }
  if (!out?.ok) {
    let msg = out?.error || t('bgErrUnknownError', 'unknown error');
    switch (out?.reason) {
      case 'no-target': msg = t('bgXhrNoTarget', 'Selector not found on this page: {sel}', { sel: out.sel }); break;
      case 'no-source': msg = t('bgXhrNoSource', 'Selector not found in the fetched page: {sel}', { sel: out.sel }); break;
      case 'no-body': msg = t('bgXhrNoBody', 'The fetched page has no <body>'); break;
    }
    job.lastError = t('bgErrXhrRefreshFailed', 'Update in place failed: {msg}', { msg });
    job.lastErrorSource = 'reload';
    return false;
  }
  // Only clear an error this action is responsible for — see the identical
  // guard in runMonitor() for why a shared lastError slot needs this.
  if (job.lastErrorSource === 'reload') {
    job.lastError = null;
    job.lastErrorSource = null;
  }
  return true;
}

/**
 * The parts of "a fresh document arrived" that a real navigation and an
 * 'xhr'-mode refresh both need — chrome.tabs.onUpdated below calls this for
 * the former, scheduleReload()'s xhr branch for the latter, since XHR mode
 * never fires onUpdated at all (nothing actually navigates).
 *
 * Deliberately NOT included: re-pushing the interaction watcher, the overlay,
 * or the DOM mutation observer, and resetting scroll. All three watchers are
 * anchored to `window`, `documentElement`, or a node reference that setting
 * `body.innerHTML` does not actually destroy — document.body itself is the
 * same node before and after, so a MutationObserver watching it with
 * subtree:true keeps working, and window-level listeners were never touched.
 * Re-pushing them anyway would not be wrong, just redundant. Scroll simply
 * never moved, since nothing navigated.
 */
function rearmAfterRefresh(job) {
  // Each reload is a new document, so a keyword found again is a new
  // detection, not the same one still standing. Without this the watcher
  // alerts once and then never again on a reloading page. Edge-triggering
  // still suppresses repeats within a single document.
  job.lastCondition = undefined;

  // Fire-and-forget: rearmAfterRefresh() itself is synchronous and its own
  // callers don't await it either (a real navigation's onUpdated listener
  // included), so runCustomScripts()'s promise is deliberately not awaited
  // here — it already records its own errors onto job.lastError.
  runCustomScripts(job, 'afterLoad').catch(() => {});

  if (job.cfg.clickEnabled && job.cfg.clickTrigger === 'afterLoad') {
    if (job.timers.afterLoad) clearTimeout(job.timers.afterLoad);
    job.timers.afterLoad = setTimeout(async () => {
      if (!job.running || job.paused) return;
      try {
        await doClick(job);
      } catch (e) {
        job.lastError = String(e?.message || e);
        job.lastErrorSource = 'click';
      }
      save();
    }, job.cfg.clickDelay * 1000);
  }

  if ((job.cfg.clickTargets || []).some((t) => t.trigger === 'refresh')) {
    if (job.timers.clickTargetsRefresh) clearTimeout(job.timers.clickTargetsRefresh);
    job.timers.clickTargetsRefresh = setTimeout(async () => {
      if (!job.running || job.paused) return;
      await fireClickTargets(job, 'refresh');
      save();
    }, job.cfg.clickDelay * 1000);
  }

  if (job.cfg.monitorEnabled && !job.paused) sweepAfterLoad(job);
}

/**
 * Runs the job's cookie rules for one timing ('before' or 'after' the
 * reload). Gated on cookieRulesEnabled independently of cookieRules.length,
 * so a profile carrying stale rules from an import doesn't start mutating
 * cookies the moment it runs a job — the master switch has to be explicitly
 * on, the way a keyword list turns monitoring on but an empty one doesn't.
 */
async function applyCookieRules(job, timing) {
  if (!job.cfg.cookieRulesEnabled) return;
  const rules = (job.cfg.cookieRules || []).filter((r) => r.timing === timing);
  if (!rules.length || !chrome.cookies) return;
  let url;
  try {
    url = (await chrome.tabs.get(job.tabId)).url;
  } catch {
    return; // tab is gone; nothing to apply rules to
  }
  for (const r of rules) {
    try {
      if (r.action === 'delete') await chrome.cookies.remove({ url, name: r.name });
      else await chrome.cookies.set({ url, name: r.name, value: r.value }); // add and edit are the same call
    } catch (e) {
      job.lastError = String(e?.message || e);
      job.lastErrorSource = 'cookie';
    }
  }
}

function scheduleReload(job, explicitDelay) {
  if (!job.running || job.paused || !job.cfg.reloadEnabled) return;
  const delay = explicitDelay ?? reloadDelay(job.cfg);
  const due = Date.now() + delay;
  job.nextReloadAt = due;
  pushOverlay(job);

  job.timers.reload = setTimeout(async () => {
    if (!job.running || job.paused) return;

    // Look before you leap. The page about to be thrown away is the one worth
    // checking, and checking it here rather than on a timer is what stops the
    // watcher reacting to the user's own clicks: expanding a menu puts new text
    // in the DOM, and a poll cannot tell that from the page changing on its own.
    // One scan per cycle, and it happens here — before the page is replaced, so
    // the alert and its highlight are on screen while the page they refer to
    // still is. `scanned` stops the hold below turning into a loop: the match
    // pushes the reload back so the mark can be read, and when that deferred
    // fire comes round it must reload rather than scan and defer again.
    if (job.cfg.monitorEnabled && job.cfg.scanBeforeReload && !job.scanned) {
      // Each cycle is a fresh look: the edge that matters is "was it there when
      // the cycle came round", not "has it changed since the last poll". The
      // document boundary does not reset it in this mode; this is the only scan.
      //
      // Every cycle, including the first. `alertOnFirstScan` governs the scan
      // taken the instant you press Start — not this one, which happens a whole
      // interval later and is the check the user is waiting on. Holding the
      // first cycle back meant stop-on-match reloaded once before saying
      // anything, which is the opposite of alerting before the reload.
      job.scanned = true;
      // Reset only if this scan actually runs — an instantDetection scan that
      // happens to be mid-flight right now owns `lastCondition` already, and
      // clearing it out from under that scan reintroduces the exact bug this
      // mutex exists to prevent. Skipping the cycle's own scan this one time
      // is fine: the reload still happens, and the next cycle catches up.
      if (beginScan(job)) {
        job.lastCondition = undefined;
        try {
          await runMonitor(job);
        } catch (e) {
          job.lastError = String(e?.message || e);
          job.lastErrorSource = 'monitor';
        } finally {
          endScan(job);
        }
      }
      // The match may have stopped or paused the job, or held the reload back
      // so its highlight can be read.
      if (!job.running || job.paused) return;
      if (job.nextReloadAt && job.nextReloadAt - Date.now() > 250) return;
    }
    job.scanned = false;

    await applyCookieRules(job, 'before');
    await runCustomScripts(job, 'beforeRefresh');

    if (job.cfg.reloadMode === 'xhr') {
      // A failed fetch is not "the tab closed" — an unreachable webhook or a
      // bad monitor scan doesn't stop the job either, and this is the same
      // kind of transient failure. Try again next cycle instead.
      if (!(await doXhrRefresh(job))) {
        scheduleReload(job, nextDelay(due, () => reloadDelay(job.cfg)));
        save();
        return;
      }
      job.reloads++;
      await applyCookieRules(job, 'after');
      rearmAfterRefresh(job);
    } else {
      try {
        // Captured before the reload, restored once the new document reports in.
        job.scrollAt = job.cfg.scrollRestore ? await readScroll(job) : null;
        await chrome.tabs.reload(job.tabId, { bypassCache: job.cfg.bypassCache });
        job.reloads++;
        await applyCookieRules(job, 'after');
      } catch {
        return stopJob(job.tabId, t('bgReasonTabClosed', 'Tab closed'));
      }
    }
    // A non-zero cap always applies, whichever stop condition is showing in the
    // UI — if two limits are set, the first one reached wins.
    if (job.cfg.maxReloads > 0 && job.reloads >= job.cfg.maxReloads) {
      // Reaching the configured cap is the job finishing, not an interruption —
      // the sweep must not treat this tab as merely idle and start it over.
      suppress(job.tabId);
      return stopJob(job.tabId, t('bgReasonStoppedAfterReloads', 'Stopped after {n} reloads', { n: job.reloads }));
    }
    scheduleReload(job, nextDelay(due, () => reloadDelay(job.cfg)));
    save();
  }, delay);
}

function scheduleClick(job, explicitDelay) {
  if (!job.running || job.paused || !job.cfg.clickEnabled) return;
  if (job.cfg.clickTrigger !== 'interval') return;

  const delay = explicitDelay ?? jitterMs(job.cfg.clickInterval, job.cfg.jitter);
  const due = Date.now() + delay;
  job.nextClickAt = due;

  job.timers.click = setTimeout(async () => {
    if (!job.running || job.paused) return;
    try {
      await doClick(job);
    } catch (e) {
      job.lastError = String(e?.message || e);
      job.lastErrorSource = 'click';
    }
    if (!job.running) return; // stopped while the click was in flight
    scheduleClick(job, nextDelay(due, () => jitterMs(job.cfg.clickInterval, job.cfg.jitter)));
    save();
  }, delay);
}

function scheduleMonitor(job, explicitDelay) {
  if (!job.running || job.paused || !job.cfg.monitorEnabled || !job.cfg.monitorInterval) return;

  // The cycle scan replaces polling rather than sitting alongside it. Changing
  // the default was not enough on its own: a site configured before this change
  // has `monitorInterval: 5` saved in its own profile, so it would have carried
  // on polling — and polling is what fires the alert when the user opens a
  // menu, which is the whole complaint.
  if (job.cfg.scanBeforeReload && job.cfg.reloadEnabled) return;

  const delay = explicitDelay ?? jitterMs(job.cfg.monitorInterval, job.cfg.jitter);
  const due = Date.now() + delay;
  job.nextMonitorAt = due;

  job.timers.monitor = setTimeout(async () => {
    if (!job.running || job.paused) return;
    if (beginScan(job)) {
      try {
        await runMonitor(job);
      } catch (e) {
        job.lastError = String(e?.message || e);
        job.lastErrorSource = 'monitor';
      } finally {
        endScan(job);
      }
    }
    if (!job.running) return; // a match may have stopped us
    scheduleMonitor(job, nextDelay(due, () => jitterMs(job.cfg.monitorInterval, job.cfg.jitter)));
    save();
  }, delay);
}

/** 'duration' and 'datetime' stop modes both reduce to one deadline timer. */
function scheduleDeadline(job, explicitAt) {
  const cfg = job.cfg;
  let at = explicitAt;
  if (at == null) {
    if (cfg.stopMode === 'duration') {
      const secs = hms(cfg.stopAfterH, cfg.stopAfterM, cfg.stopAfterS);
      if (secs > 0) at = Date.now() + secs * 1000;
    } else if (cfg.stopMode === 'datetime' && cfg.stopAt) {
      const t = new Date(cfg.stopAt).getTime();
      if (!Number.isNaN(t)) at = t;
    }
  }
  if (!at) return;

  job.deadlineAt = at;
  const wait = Math.max(0, at - Date.now());
  job.timers.deadline = setTimeout(() => {
    if (job.running) {
      // A deadline is a deliberate end, exactly like Stop — it must not be
      // undone by the next sweep just because the tab is still open.
      suppress(job.tabId);
      stopJob(job.tabId, t('bgReasonCountdownFinished', 'Countdown finished'));
    }
  }, wait);
}

// -------------------------------------------------------------- job control

async function startJob(tabId, rawCfg, { auto = false } = {}) {
  await stopJob(tabId, null, { silent: true });

  const cfg = normalise(rawCfg);
  if (!cfg.reloadEnabled && !cfg.clickEnabled && !cfg.monitorEnabled) {
    throw new Error(t('bgErrEnableSomething', 'Enable auto-reload, auto-click, or the page monitor.'));
  }

  const tab = await chrome.tabs.get(tabId);
  if (/^(chrome|edge|about|devtools|chrome-extension|view-source):/i.test(tab.url || '')) {
    throw new Error(t('bgErrInternalPage', 'Chrome blocks automation on internal pages. Open a normal http(s) page.'));
  }

  const job = {
    tabId,
    cfg,
    running: true,
    paused: false,
    auto,
    reloads: 0,
    clicks: 0,
    matches: 0,
    startedAt: Date.now(),
    nextReloadAt: null,
    nextClickAt: null,
    nextMonitorAt: null,
    deadlineAt: null,
    lastClickAt: null,
    lastMatchAt: null,
    lastMatch: null,
    lastError: null,
    lastErrorSource: null,
    attached: false,
    mouse: null,
    scrollAt: null,
    timerCustomPos: null,
    startUrl: tab.url || '',
    // The URL of the last genuinely new document the job saw, as opposed to
    // `job.url`, which the route-change handler updates too. A reload of the
    // page the job is already on must re-arm the watcher; a navigation that
    // *lands* on a URL with its own settings must re-baseline instead. Only a
    // document boundary moves docUrl, so a same-URL reload is never mistaken
    // for "arriving somewhere new" even when a route change and the reload
    // race (routeChanged may land after the reload's complete event).
    docUrl: tab.url || '',
    fingerprint: undefined,
    frameSnapshots: undefined,
    lastCondition: undefined,
    seen: new Set(),
    sweeps: new Set(),
    remaining: null,
    timers: {
      reload: null, click: null, afterLoad: null, monitor: null,
      deadline: null, interact: null, clickTargetsRefresh: null,
    },
  };
  // Any mark left over from a previous run belongs to that run. Leaving it up
  // reads as an alert firing right now — reported with the popup showing
  // "Stopped manually · 0 matches" and a word still highlighted on the page.
  clearMark(tabId);
  // Claim the current document, so the `complete` that lands just after Start
  // is not mistaken for a fresh one and does not re-arm the watcher early.
  await isFreshDocument(tabId);
  watchRoutes(tabId);

  job.url = tab.url;
  jobs.set(tabId, job);
  if (!auto) unsuppress(tabId);

  // 'onUrlOpen' custom scripts fire exactly once here — the only trigger tied
  // to the job starting rather than to a later reload. 'afterLoad' scripts
  // fire from rearmAfterRefresh() instead, which only runs on a *subsequent*
  // reload/navigation — a job started on a page that was already sitting
  // there would otherwise never fire an 'afterLoad' script at all until the
  // first reload happened, minutes later. Fire-and-forget: nothing here
  // needs to wait on it, and it records its own errors onto job.lastError.
  runCustomScripts(job, 'onUrlOpen').catch(() => {});

  if (needsDebugger(cfg)) {
    try {
      await ensureAttached(job);
    } catch (e) {
      jobs.delete(tabId);
      // e.message is Chrome's own native debugger-attach error — not ours to translate.
      throw new Error(t('bgErrCouldNotAttachDebugger', 'Could not attach debugger: {msg}', { msg: e.message }));
    }
  }

  // Record where the page stands right now, silently, so the first real scan
  // has something to compare against. This must finish *before* the monitor is
  // scheduled: fired and forgotten, a slow scan resolves after the first real
  // one and overwrites the edge state, losing the alert entirely.
  if (cfg.monitorEnabled) {
    if (beginScan(job)) {
      try {
        await runMonitor(job, { baseline: true });
      } catch (e) {
        job.lastError = String(e?.message || e);
        job.lastErrorSource = 'monitor';
      } finally {
        endScan(job);
      }
    }
    if (!job.running) return status(tabId); // stopped while we were scanning
    // sweepAfterLoad() is otherwise only ever reached from rearmAfterRefresh(),
    // which only runs on a *subsequent* reload/navigation — a job started on a
    // page that's already sitting there (no reload enabled, nothing about to
    // navigate) would otherwise never get a delayed sweep at all, and
    // afterLoadScanDelay would silently do nothing for exactly the case its
    // own name describes: the load this job just started watching after.
    // Gated the same way rearmAfterRefresh() gates its own call to this —
    // a cycle-scan job (reload + scanBeforeReload both on) already gets its
    // one scan right before each reload; adding this here too fired a second,
    // untimed scan competing for the same edge-triggered lastCondition and
    // silently ate real alerts (measured: 3 alerts over 5 reload cycles,
    // should be ~5 — suite 40's "roughly one alert per load").
    const cycleScan = cfg.scanBeforeReload && cfg.reloadEnabled;
    if (!cycleScan) sweepAfterLoad(job);
  }

  // startDelay/startAt only ever govern *this* first call — every reload
  // after it is scheduled from inside scheduleReload's own timeout with no
  // explicit delay, so it always falls back to the normal reloadDelay(cfg).
  scheduleReload(job, startDelayMs(cfg));
  scheduleClick(job);
  scheduleMonitor(job);
  scheduleDeadline(job);
  pushInteractionWatcher(job);
  pushDomWatcher(job);

  updateKeepalive();
  updateSystemWakeLock();
  paintBadges();
  await save();
  return status(tabId);
}

/**
 * Has this tab loaded a new document since we last looked?
 *
 * A marker on `window` is the only reliable tell: it dies with the document, so
 * its absence means a real navigation, while a pushState route change leaves it
 * in place. `chrome.webNavigation` would answer this directly but needs another
 * permission, and `changeInfo`/`tab.url` cannot tell the two apart.
 */
async function isFreshDocument(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const had = !!window.__mcrDoc;
        window.__mcrDoc = 1;
        return !had;
      },
    });
    return r?.result !== false;
  } catch {
    return true; // cannot tell — treat it as new, which is the old behaviour
  }
}

/**
 * Record where the page stands without raising anything, and take the mark
 * down. Used when a tab lands somewhere new: whatever is on that page was
 * already there, so it is the starting point, not a detection.
 */
async function baselineHere(job) {
  job.mouse = null;
  clearMark(job.tabId);
  pushOverlay(job);
  if (!job.cfg.monitorEnabled || job.paused) {
    job.lastCondition = undefined;
    return;
  }
  // Deliberately *not* clearing lastCondition first. The scheduled scan can
  // land between the clear and this scan finishing, and an undefined edge state
  // is exactly what makes it alert — `runMonitor(baseline)` sets both the
  // condition and the fingerprint itself, atomically as far as the scans are
  // concerned. beginScan() covers the rest of that same hazard: runMonitor
  // itself awaits mid-way through, and an instantDetection scan landing in
  // that gap would read and write `lastCondition` right alongside this one.
  if (beginScan(job)) {
    try {
      await runMonitor(job, { baseline: true });
    } catch (e) {
      job.lastError = String(e?.message || e);
      job.lastErrorSource = 'monitor';
      job.lastCondition = undefined;
    } finally {
      endScan(job);
    }
  }
}

/**
 * Tell the worker when the page navigates *itself*.
 *
 * `chrome.tabs.onUpdated` only reports a URL change, so clicking the sidebar
 * entry you are already on — a `pushState` to the same URL — is invisible to
 * it. The page still calls `history.pushState`, so patching that catches every
 * route change, including the ones that land where you already were.
 *
 * The patch has to run in the page's own world to see the app's calls, and that
 * world has no `chrome.runtime`; the relay runs in the isolated world and has
 * no access to the page's `history`. Hence two injections talking by
 * `postMessage`. Injecting a `<script>` tag from the isolated world would be
 * one call, but any page with a CSP blocks it — measured, it silently did
 * nothing — whereas `world: 'MAIN'` is not subject to the page's CSP.
 */
function watchRoutes(tabId) {
  chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      if (window.__mcrRouteWatch) return;
      window.__mcrRouteWatch = 1;
      const announce = (why) => {
        try {
          window.postMessage({ __mcrRoute: location.href, why }, '*');
        } catch { /* nothing to be done from in here */ }
      };
      for (const name of ['pushState', 'replaceState']) {
        const real = history[name];
        if (typeof real !== 'function') continue;
        history[name] = function patched(...args) {
          const r = real.apply(this, args);
          announce(name); // after, so location.href is already the new one
          return r;
        };
      }
      addEventListener('popstate', () => announce('popstate'));
      addEventListener('hashchange', () => announce('hashchange'));
    },
  }).catch(() => { /* restricted page, or the tab went away */ });

  chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      if (window.__mcrRouteRelay) return;
      window.__mcrRouteRelay = 1;
      addEventListener('message', (e) => {
        if (e.source !== window || !e.data || typeof e.data.__mcrRoute !== 'string') return;
        chrome.runtime.sendMessage({
          type: 'routeChanged', url: e.data.__mcrRoute, why: e.data.why,
        }).catch(() => { /* worker asleep, or the job is gone */ });
      });
    },
  }).catch(() => {});
}

/** Remove the on-page match marker, if one is up. */
function clearMark(tabId) {
  chrome.scripting.executeScript({
    target: { tabId },
    func: () => document.getElementById('__mcr_hl')?.remove(),
  }).catch(() => {});
}

async function stopJob(tabId, reason, { silent = false } = {}) {
  const job = jobs.get(tabId);
  if (!job) return;
  // Stopping by hand means you are done with this match; only a job that
  // stopped *itself* on a detection leaves its mark up as the end state.
  if (!silent && !/^Matched /.test(reason || '')) clearMark(tabId);

  job.running = false;
  clearTimers(job);
  pushOverlay(job, true);
  noteReviewActivity(job);
  // Stopping the job silences what it started. Without this a sound set to
  // "until dismissed" carries on looping after Stop — the monitor and the
  // reloader both off, and an alert still going.
  hushAlert();
  try {
    await detach(job);
  } finally {
    // In a `finally` because it must happen even if detaching throws. A job
    // left in the map with running:false is invisible — the popup reports it
    // stopped, while `maybeAutoStart` bails at `jobs.has(tabId)` for the rest
    // of that tab's life, which is "it worked once and then never again".
    jobs.delete(tabId);
  }

  if (!silent) {
    lastStopped.set(tabId, {
      reason,
      reloads: job.reloads,
      clicks: job.clicks,
      matches: job.matches,
      lastMatch: job.lastMatch,
      at: Date.now(),
    });
    // A match badge stays until the user looks at the popup.
    await setBadgeRaw(tabId, job.matches > 0 ? '!' : '', '#E2705A');
  }
  updateKeepalive();
  updateSystemWakeLock();
  await save();
}

function pauseJob(tabId) {
  const job = jobs.get(tabId);
  if (!job || !job.running || job.paused) return false;
  const now = Date.now();
  job.remaining = {
    reload: job.nextReloadAt ? Math.max(200, job.nextReloadAt - now) : null,
    click: job.nextClickAt ? Math.max(200, job.nextClickAt - now) : null,
    monitor: job.nextMonitorAt ? Math.max(200, job.nextMonitorAt - now) : null,
    deadline: job.deadlineAt ? Math.max(0, job.deadlineAt - now) : null,
  };
  clearTimers(job);
  job.paused = true;
  job.nextReloadAt = job.nextClickAt = job.nextMonitorAt = null;
  pushOverlay(job, true);
  paintBadges();
  updateSystemWakeLock();
  save();
  return true;
}

function resumeJob(tabId) {
  const job = jobs.get(tabId);
  if (!job || !job.running || !job.paused) return false;
  job.paused = false;
  const r = job.remaining || {};
  scheduleReload(job, r.reload ?? undefined);
  scheduleClick(job, r.click ?? undefined);
  scheduleMonitor(job, r.monitor ?? undefined);
  if (r.deadline) scheduleDeadline(job, Date.now() + r.deadline);
  job.remaining = null;
  paintBadges();
  updateSystemWakeLock();
  save();
  return true;
}

/**
 * Change a running job's settings in place. Locking the form while a job runs
 * is hostile — you notice the interval is wrong precisely *because* it is
 * running — so the popup edits live and the timers are rebuilt around the new
 * config, keeping counters and the deadline intact.
 */
async function applyConfig(tabId, rawCfg, { restart = false } = {}) {
  const job = jobs.get(tabId);
  if (!job || !job.running) return null;

  const cfg = normalise(rawCfg);
  const prev = job.cfg;
  const wantsDebugger = needsDebugger(cfg);
  const deadline = job.deadlineAt;

  // Picking a preset in the popup is the one explicit way back from a drag —
  // without clearing it here, `pushOverlay()` would keep passing the old
  // dropped point and the new preset would never visibly take effect.
  if (prev.timerPosition !== cfg.timerPosition) job.timerCustomPos = null;

  /**
   * Editing a setting must not push the next reload back to a full interval.
   * The popup applies on *every* change, so poking at anything — even an
   * unrelated switch — used to restart the countdown: with a 30s interval and a
   * user adjusting things every few seconds, the reload never arrived at all.
   *
   * A countdown is only restarted when the thing that governs its length
   * actually changed, which is the one case where the user is asking for a new
   * cadence. The deadline has always worked this way; the rest now match.
   */
  const same = (...keys) => keys.every((k) => prev[k] === cfg[k]);
  const keeps = {
    reload: same('reloadEnabled', 'intervalMode', 'reloadInterval', 'reloadMin',
      'reloadMax', 'customH', 'customM', 'customS', 'jitter'),
    click: same('clickEnabled', 'clickTrigger', 'clickInterval', 'jitter'),
    monitor: same('monitorEnabled', 'monitorInterval'),
  };
  const left = (at) => (at && at > Date.now() ? at - Date.now() : undefined);
  const remaining = restart ? {} : {
    reload: keeps.reload ? left(job.nextReloadAt) : undefined,
    click: keeps.click ? left(job.nextClickAt) : undefined,
    monitor: keeps.monitor ? left(job.nextMonitorAt) : undefined,
  };

  job.cfg = cfg;
  clearTimers(job);
  // Idempotent (watchDom's own __mcrWatchingDom guard no-ops a repeat
  // injection), so this can run on every settings change and still leave
  // turning instantDetection on take effect without a reload or navigation.
  pushDomWatcher(job);
  if (wantsDebugger && !job.attached) {
    try {
      await ensureAttached(job);
    } catch (e) {
      job.lastError = String(e?.message || e);
      job.lastErrorSource = 'attach';
    }
  } else if (!wantsDebugger && job.attached) {
    await detach(job);
  }

  if (!cfg.visualTimer) pushOverlay(job, true);

  if (!job.paused) {
    scheduleReload(job, remaining.reload);
    scheduleClick(job, remaining.click);
    scheduleMonitor(job, remaining.monitor);
  }
  // Keep the existing deadline rather than restarting the countdown.
  if (deadline) scheduleDeadline(job, deadline);
  else scheduleDeadline(job);

  paintBadges();
  updateSystemWakeLock();
  await save();
  return status(tabId);
}

function status(tabId) {
  const job = jobs.get(tabId);
  if (!job || !job.running) {
    return { running: false, last: lastStopped.get(tabId) || null, rate: shouldOfferReview() };
  }
  return {
    running: true,
    rate: shouldOfferReview(),
    paused: job.paused,
    cfg: job.cfg,
    auto: job.auto,
    reloads: job.reloads,
    clicks: job.clicks,
    matches: job.matches,
    nextReloadIn: job.nextReloadAt ? Math.max(0, job.nextReloadAt - Date.now()) : null,
    nextClickIn: job.nextClickAt ? Math.max(0, job.nextClickAt - Date.now()) : null,
    nextMonitorIn: job.nextMonitorAt ? Math.max(0, job.nextMonitorAt - Date.now()) : null,
    deadlineIn: job.deadlineAt ? Math.max(0, job.deadlineAt - Date.now()) : null,
    // Watching is edge-triggered, so a keyword that is already on the page when
    // you press Start is the baseline and raises nothing. Without surfacing
    // that, a job sitting there deliberately silent is indistinguishable from
    // one that is simply broken.
    watchArmed: job.cfg.monitorEnabled ? job.lastCondition !== true : null,
    lastMatch: job.lastMatch,
    lastMatchAt: job.lastMatchAt,
    lastError: job.lastError,
    startedAt: job.startedAt,
  };
}

async function allJobs() {
  const out = [];
  for (const job of jobs.values()) {
    if (!job.running) continue;
    let title = '';
    let host = '';
    let url = job.url || '';
    try {
      const t = await chrome.tabs.get(job.tabId);
      title = t.title || '';
      host = new URL(t.url).host;
      url = t.url;
    } catch { /* gone */ }
    out.push({
      tabId: job.tabId, host, title, url, paused: job.paused,
      reloads: job.reloads, clicks: job.clicks, matches: job.matches,
      nextIn: nextFireIn(job), startedAt: job.startedAt, cfg: job.cfg,
    });
  }
  return out;
}

// ------------------------------------------------------------------ profiles

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Settings are remembered per *page*, not per site: /chats/3 and /chats/9 are
 * different jobs with different intervals and keywords. Query and hash are
 * dropped so `?page=2` doesn't fork a second config. The origin key remains as
 * a fallback so anything saved by an older version still loads.
 */
function profileKeys(url) {
  try {
    const u = new URL(url);
    return [`profile:${u.origin}${u.pathname}`, `profile:${u.origin}`];
  } catch {
    return [];
  }
}

/** A site with no saved profile starts from the options page's defaults. */
function profileSeed() {
  return {
    reloadInterval: prefs.defaultInterval,
    jitter: prefs.defaultJitter,
    bypassCache: prefs.defaultBypass,
    keepAwake: prefs.defaultKeepAwake,
    visualTimer: prefs.defaultVisualTimer,
    timerPosition: prefs.defaultTimerPosition,
    stopMode: prefs.defaultStopMode,
    monitorMode: prefs.defaultMonitorMode,
    matchType: prefs.defaultMatchType,
    matchSource: prefs.defaultMatchSource,
    skipRepeat: prefs.defaultSkipRepeat,
    scanBeforeReload: prefs.defaultScanBeforeReload,
    afterLoadScanDelay: prefs.defaultAfterLoadScanDelay,
    matchLogic: prefs.defaultMatchLogic,
    alertOnFirstScan: prefs.defaultAlertOnFirstScan,
    alertTone: prefs.defaultTone,
    alertVolume: finite(prefs.defaultVolume, 100) / 100,
    soundLength: prefs.defaultSoundLength,
    soundSeconds: prefs.defaultSoundSeconds,
    soundUrl: prefs.defaultSoundUrl,
    scrollRestore: prefs.defaultScrollRestore,
    urlMode: prefs.defaultUrlMode,
    interactionAction: prefs.defaultInteractionAction,
    interactionDelay: prefs.defaultInteractionDelay,
    ignoreInputs: prefs.defaultIgnoreInputs,
    alertNotify: prefs.defaultNotify,
    alertSound: prefs.defaultSound,
    alertFocus: prefs.defaultFocus,
    alertHighlight: prefs.defaultHighlight,
    stopOnMatch: prefs.defaultStopOnMatch,
    keywords: prefs.defaultKeywords,
    // A default keyword list seeding a brand-new site is the same signal as
    // someone typing a keyword by hand — the .dimmable rule in popup.css
    // already treats "has a keyword" as "meant to turn monitoring on."
    monitorEnabled: Array.isArray(prefs.defaultKeywords) && prefs.defaultKeywords.length > 0,
    notifyTitleTemplate: prefs.defaultNotifyTitleTemplate,
    notifyMessageTemplate: prefs.defaultNotifyMessageTemplate,
    voiceAnnounce: prefs.defaultVoiceAnnounce,
    voiceName: prefs.defaultVoiceName,
    voiceRate: prefs.defaultVoiceRate,
    onPageBanner: prefs.defaultOnPageBanner,
  };
}

async function loadProfile(url) {
  const keys = profileKeys(url);
  if (!keys.length) return normalise(profileSeed());
  const got = await chrome.storage.local.get(keys);
  for (const k of keys) {
    if (got[k]) return normalise(got[k]);
  }
  return normalise(profileSeed());
}

/**
 * Whether this page (or its origin) actually has settings someone saved, as
 * opposed to whatever `loadProfile` seeds from prefs when nothing was ever
 * saved. The distinction matters for a job already in flight: landing on a
 * page with its own saved settings is the user asking for that page's timer;
 * landing on a bare Autostart-list URL that was never individually configured
 * is not — see the callers in `onUpdated` and `routeChanged`.
 */
async function hasSavedProfile(url) {
  const keys = profileKeys(url);
  if (!keys.length) return false;
  const got = await chrome.storage.local.get(keys);
  return keys.some((k) => got[k]);
}

/**
 * `scope` decides which key the settings land under. Per page is the default
 * because two queues on one dashboard usually want different intervals; whole
 * site is there for when they don't, and it clears the page-level entry so the
 * site-level one is what actually loads.
 */
async function saveProfile(url, cfg, scope = 'page') {
  const [pageKey, originKey] = profileKeys(url);
  if (!pageKey) return;
  const value = normalise(cfg);
  if (scope === 'site' && originKey) {
    await chrome.storage.local.set({ [originKey]: value });
    await chrome.storage.local.remove(pageKey);
  } else {
    await chrome.storage.local.set({ [pageKey]: value });
  }
}

// -------------------------------------------------------- URL auto-start rules

const getRules = async () => (await chrome.storage.local.get(RULES_KEY))[RULES_KEY] || [];
const setRules = (rules) => chrome.storage.local.set({ [RULES_KEY]: rules });

/**
 * Patterns match anywhere in the URL, with `*` standing for any run of
 * characters. Deliberately unanchored: people type `example.com/queue*`, not
 * `https://example.com/queue*`, and anchoring would quietly match nothing.
 * A pattern with no wildcard therefore behaves as a plain substring test.
 */
function ruleMatches(rule, url) {
  if (!rule || rule.enabled === false || !rule.pattern || !url) return false;
  const p = rule.pattern.trim();
  if (!p) return false;
  const re = new RegExp(
    p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'), 'i');
  return re.test(url);
}

/**
 * Whether a script's pattern says it should run on this URL. 'blacklist'
 * inverts ruleMatches() rather than duplicating its wildcard/substring
 * logic — an empty pattern still means "matches nothing" under
 * ruleMatches(), which inverted means "run everywhere," so a blank blacklist
 * pattern is a deliberate, if unusual, "run on every page" entry rather than
 * a silent no-op the way a blank whitelist pattern is.
 */
function scriptMatchesUrl(script, url) {
  const hit = ruleMatches({ pattern: script.pattern, enabled: true }, url);
  return script.patternMode === 'blacklist' ? !hit : hit;
}

/**
 * Runs every enabled custom script whose pattern matches this job's URL and
 * whose trigger is the one that just fired. Global and URL-scoped rather
 * than per-job, on purpose — see the comment on PREF_DEFAULTS.customScripts.
 *
 * Deliberately `chrome.scripting.executeScript` with `world: 'MAIN'`, not
 * `chrome.userScripts`: this needs only the `scripting` permission Loop
 * already has, needs no manifest CSP change (code run in the MAIN world is
 * governed by the *page's* CSP, not the extension's), and — unlike click and
 * sound — works on Firefox too. The tradeoff a persistent-registration API
 * would have offered (survives without re-firing this function) isn't one
 * Loop needs: it already decides *when* to act at each of these six call
 * sites, the same way it already decides when to click or scan. This is also
 * why there is no "before page load" injection point to offer — that needs a
 * registration Chrome will run before Loop's own code gets a chance to
 * decide anything, which is exactly the `chrome.userScripts` model this was
 * built to avoid (the Chrome 138+ manual per-extension toggle, and an
 * incompatible runtime-permission-request model on Firefox).
 *
 * `(0, eval)` runs the string as a plain global-scope script rather than
 * `eval`'s "sees the calling scope" form — the calling scope here is this
 * injected function's own tiny closure, which the user's code has no
 * business reaching into.
 */
async function runCustomScripts(job, trigger) {
  const scripts = (prefs.customScripts || []).filter((s) =>
    s.enabled !== false && s.trigger === trigger && scriptMatchesUrl(s, job.url));
  for (const script of scripts) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: job.tabId },
        world: 'MAIN',
        func: (code) => {
          try {
            (0, eval)(code);
          } catch (e) {
            console.error('Loop custom script error:', e);
          }
        },
        args: [script.code],
      });
    } catch (e) {
      // A chrome:// tab, a crashed renderer, etc. — not fatal to the job.
      job.lastError = String(e?.message || e);
      job.lastErrorSource = 'script';
    }
  }
}

/**
 * Runs one macro step in the page. Injected as `func`, so — same constraint
 * as scanPage()/watchDom() — it is serialized to a string and re-run
 * standalone: no closing over background.js, no calling another function.
 * Synthetic, not CDP-trusted, matching runCustomScripts' own precedent above:
 * a macro's steps come from the user's own recording or typing, not a page
 * this needs to fool into thinking it was really clicked.
 */
function runMacroStepInPage(step) {
  return new Promise((resolve) => {
    const done = (ok, error) => resolve({ ok, error });
    try {
      switch (step.type) {
        case 'click': {
          const el = document.querySelector(step.selector);
          if (!el) return done(false, 'selector not found');
          el.click();
          return done(true);
        }
        case 'hover': {
          const el = document.querySelector(step.selector);
          if (!el) return done(false, 'selector not found');
          el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          return done(true);
        }
        case 'fill': {
          const el = document.querySelector(step.selector);
          if (!el) return done(false, 'selector not found');
          el.value = step.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return done(true);
        }
        case 'select': {
          const el = document.querySelector(step.selector);
          if (!el) return done(false, 'selector not found');
          el.value = step.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return done(true);
        }
        case 'keypress': {
          const el = step.selector ? document.querySelector(step.selector) : document.activeElement;
          if (!el) return done(false, 'selector not found');
          el.dispatchEvent(new KeyboardEvent('keydown', { key: step.key, bubbles: true }));
          el.dispatchEvent(new KeyboardEvent('keyup', { key: step.key, bubbles: true }));
          return done(true);
        }
        case 'scroll': {
          if (step.to === 'top') { window.scrollTo(0, 0); return done(true); }
          if (step.to === 'bottom') { window.scrollTo(0, document.body.scrollHeight); return done(true); }
          const el = document.querySelector(step.selector);
          if (!el) return done(false, 'selector not found');
          el.scrollIntoView();
          return done(true);
        }
        case 'wait':
          setTimeout(() => done(true), step.ms || 0);
          return;
        case 'waitFor': {
          const timeout = step.timeoutMs || 5000;
          const start = Date.now();
          const tick = () => {
            if (document.querySelector(step.selector)) return done(true);
            if (Date.now() - start >= timeout) return done(false, 'timed out waiting for selector');
            setTimeout(tick, 100);
          };
          tick();
          return;
        }
        default:
          return done(false, `'${step.type}' is not run in the page`);
      }
    } catch (e) {
      done(false, String((e && e.message) || e));
    }
  });
}

/** Resolves once `tabId` reaches status:'complete', or after `timeoutMs` regardless —
 * mirrors the wait duplicateJob() already does before starting a job on a fresh tab. */
function waitForTabComplete(tabId, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdate);
      resolve();
    };
    const onUpdate = (id, info) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    chrome.tabs.onUpdated.addListener(onUpdate);
    setTimeout(finish, timeoutMs);
  });
}

/**
 * Runs a macro's steps in order against `job`'s tab. `navigate`/`reload`/
 * `openTab` need chrome.tabs itself, not a page injection — every other step
 * type runs via one runMacroStepInPage() injection. Returns one {ok, error?}
 * result per step, in order, for Test-run to report back to the popup.
 */
async function runMacroSteps(job, steps) {
  const results = [];
  for (const step of steps) {
    try {
      if (step.type === 'navigate') {
        await chrome.tabs.update(job.tabId, { url: step.url });
        if (step.waitForLoad) await waitForTabComplete(job.tabId);
        results.push({ ok: true });
      } else if (step.type === 'reload') {
        await chrome.tabs.reload(job.tabId);
        results.push({ ok: true });
      } else if (step.type === 'openTab') {
        const created = await chrome.tabs.create({ url: step.url, active: false });
        if (step.waitForLoad) await waitForTabComplete(created.id);
        results.push({ ok: true });
      } else {
        const [{ result } = {}] = await chrome.scripting.executeScript({
          target: { tabId: job.tabId },
          func: runMacroStepInPage,
          args: [step],
        });
        results.push(result || { ok: false, error: 'no result' });
      }
    } catch (e) {
      results.push({ ok: false, error: String((e && e.message) || e) });
    }
  }
  return results;
}

/**
 * Injected to record real interactions into an ordered step list, sent back
 * one message at a time via `macroStepRecorded` — the popup accumulates them
 * in memory. Modeled on watchDom()'s injection/self-exclusion/message-back
 * shape, not on what it captures: that's a one-shot boolean signal, this is
 * an ordered log.
 *
 * `window.__mcrRecording` is refreshed on every injection call, same as
 * watchDom()'s `window.__mcrEngine` — this is what lets macroRecordStop()
 * flip recording off with a second, tiny injection rather than re-running
 * this whole function with a stop flag threaded through it.
 */
function recordSteps() {
  window.__mcrRecording = true;
  if (window.__mcrRecordingArmed) return;
  window.__mcrRecordingArmed = true;

  // Copied inline from picker.js's cssPath(), not called — a second injected
  // function is serialized to a string and re-run standalone, same as
  // locateMatchPoint() vs highlightMatch(). Keep the two in step by hand.
  function cssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return `#${el.id}`;
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.tagName.toLowerCase();
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      const classes = [...node.classList]
        .filter((c) => /^[A-Za-z][\w-]*$/.test(c) && !/^(is|has)-/.test(c))
        .slice(0, 2);
      if (classes.length) part += '.' + classes.join('.');
      const parent = node.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((s) => s.tagName === node.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = node.parentElement;
      if (node === document.body) break;
    }
    return parts.join(' > ');
  }

  const send = (step) => {
    if (!window.__mcrRecording) return;
    try {
      chrome.runtime.sendMessage({ type: 'macroStepRecorded', step });
    } catch {
      /* worker asleep; the step is simply missed, same tradeoff watchDom() makes */
    }
  };

  document.addEventListener('click', (e) => {
    if (!window.__mcrRecording || !(e.target instanceof Element)) return;
    send({ type: 'click', selector: cssPath(e.target) });
  }, true);

  // One 'fill'/'select' step per field, committed on change/blur — not one
  // per keystroke, which is what a raw 'input' listener would record.
  document.addEventListener('change', (e) => {
    if (!window.__mcrRecording || !(e.target instanceof Element)) return;
    const el = e.target;
    if (el.tagName === 'SELECT') {
      send({ type: 'select', selector: cssPath(el), value: el.value });
    } else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      send({ type: 'fill', selector: cssPath(el), value: el.value });
    }
  }, true);

  // Only the non-text keys worth replaying — every other keystroke is
  // already captured as the 'fill' step above once the field loses focus.
  document.addEventListener('keydown', (e) => {
    if (!window.__mcrRecording || !['Enter', 'Escape', 'Tab'].includes(e.key)) return;
    send({ type: 'keypress', key: e.key, selector: e.target instanceof Element ? cssPath(e.target) : '' });
  }, true);
}

/**
 * Clamps a schedule object to a safe shape the same way normalise() clamps a
 * job config — every write path (addRule, updateRule) goes through this
 * rather than trusting the popup/settings form's own validation alone.
 */
function normaliseSchedule(sched) {
  if (!sched) return null;
  const days = Array.isArray(sched.days)
    ? [...new Set(sched.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
    : [];
  const time = (v) => (/^\d{1,2}:\d{2}$/.test(String(v || '')) ? String(v) : '');
  return {
    enabled: !!sched.enabled,
    days,
    from: time(sched.from),
    to: time(sched.to),
    // Fires the job once, then flips its own `enabled` off — see sweepSchedules().
    autoDisableOnFirst: !!sched.autoDisableOnFirst,
  };
}

/** A schedule of {days:[0-6], from:'HH:MM', to:'HH:MM'}; no schedule = always. */
function scheduleOpen(sched, now = new Date()) {
  if (!sched || !sched.enabled) return true;
  if (Array.isArray(sched.days) && sched.days.length && !sched.days.includes(now.getDay())) {
    return false;
  }
  const mins = now.getHours() * 60 + now.getMinutes();
  const parse = (t) => {
    const [h, m] = String(t || '').split(':').map(Number);
    return Number.isFinite(h) ? h * 60 + (m || 0) : null;
  };
  const from = parse(sched.from);
  const to = parse(sched.to);
  if (from == null || to == null) return true;
  // A window like 22:00->06:00 wraps past midnight.
  return from <= to ? mins >= from && mins < to : mins >= from || mins < to;
}

/** Bare patterns from the options page's Autostart list, matched the same way. */
const autoStartHit = (url) =>
  (prefs.autoStartUrls || []).some((p) => ruleMatches({ pattern: p, enabled: true }, url));

/**
 * Every reason auto-start decided not to run, newest first.
 *
 * It has six separate silent exits and the only one that said anything wrote to
 * a console nobody opens. "Sometimes it works and sometimes it doesn't" is
 * unanswerable without this; with it, the settings page can just show why.
 */
const autoStartLog = [];

function noteAutoStart(url, outcome, detail) {
  autoStartLog.unshift({ at: Date.now(), url: url || '', outcome, detail: detail || '' });
  autoStartLog.length = Math.min(autoStartLog.length, 25);
  chrome.storage.session.set({ autoStartLog }).catch(() => {});
}

async function maybeAutoStart(tabId, url, knownRules) {
  const existing = jobs.get(tabId);
  if (existing) {
    // A job that is not running has no business being in the map, and while it
    // is there it blocks this tab silently. Clear it out rather than treating
    // it as a reason to do nothing.
    if (!existing.running) jobs.delete(tabId);
    else return noteAutoStart(url, 'skipped', t('bgAutoAlreadyRunning', 'this tab already has a job running'));
  }
  if (!/^https?:/i.test(url || '')) return;
  if (suppressedNow(tabId)) {
    return noteAutoStart(url, 'skipped',
      t('bgAutoEnded', 'this tab\'s job already ended (stopped, matched, or finished) — reload the page to start it again'));
  }

  const rules = knownRules || await getRules();
  // scheduleOpen()'s `!sched.enabled -> always open` is correct for a rule
  // that was never given a time window — but autoDisableOnFirst spends that
  // same `enabled:false` state to mean the opposite: "this fired once,
  // don't fire again." Without excluding it here, the very next periodic
  // sweepAutoStart() tick (or a real navigation back to the URL) reads
  // "disabled schedule" as "unrestricted" and restarts the job it just
  // turned itself off to stop restarting.
  const spent = (r) => r.schedule?.autoDisableOnFirst && r.schedule?.enabled === false;
  const rule = rules.find((r) => ruleMatches(r, url) && !spent(r) && scheduleOpen(r.schedule));

  // A rule carries its own settings; a bare Autostart URL uses whatever that
  // site was last configured with.
  let cfg = rule?.cfg;
  let via = rule ? t('bgAutoRule', 'rule "{pattern}"', { pattern: rule.pattern }) : '';
  if (!cfg && autoStartHit(url)) {
    if (!prefs.refreshOnUrlOpen) {
      return noteAutoStart(url, 'off',
        t('bgAutoOff', 'the URL is on the Autostart list, but "Refresh on URL opening" is switched off'));
    }
    cfg = await loadProfile(url);
    via = t('bgAutoList', 'the Autostart list');
  }
  if (!cfg) {
    const outOfHours = rules.find((r) => ruleMatches(r, url));
    return noteAutoStart(url, 'no match', outOfHours
      ? t('bgAutoOutside', 'rule "{pattern}" matches but is outside its schedule', { pattern: outOfHours.pattern })
      : t('bgAutoNoMatch', 'no rule and no Autostart entry matches this URL'));
  }

  try {
    await startJob(tabId, { ...cfg }, { auto: true });
    noteAutoStart(url, 'started', t('bgAutoVia', 'via {via}', { via }));
  } catch (e) {
    // Overwhelmingly this is "nothing is switched on for this site" — the
    // profile it loaded has reload, click and watch all off, so there is
    // nothing to start. Silently warning about that was the worst of it.
    noteAutoStart(url, 'failed', String(e?.message || e));
  }
}

/**
 * A navigation event is the *normal* trigger for auto-start, but it is not a
 * reliable one. It is missed whenever the tab finished loading before we
 * booted — session restore, an extension reload, a worker evicted at the wrong
 * moment — and those misses are exactly the "it only starts sometimes"
 * complaint. Sweeping every open tab covers all of them; it is one tabs.query
 * and `maybeAutoStart` already bails on tabs that have a job or are suppressed.
 */
/**
 * A pattern with no wildcard is a single concrete page — the only kind that
 * can be *opened*, not just matched. Autostart entries are documented (and
 * the Settings placeholder shows it) as not needing a scheme —
 * `example.com/queue` is the encouraged form, matched fine by ruleMatches()
 * elsewhere — but chrome.tabs.create({url}) needs a real, schemed URL. This
 * used to just require the scheme already be there and silently open
 * nothing otherwise, which meant the single most common way to write one of
 * these never actually got reopened by "Refresh on browser restart" (or,
 * now, "Keep them open") at all.
 */
function concreteAutoStartUrl(raw) {
  const url = String(raw || '').trim();
  if (!url || url.includes('*')) return null;
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/**
 * "Keep them open": unlike openAutoStartUrls() below (a one-shot check at
 * browser launch), this runs on the same one-minute sweep as autostart/rules
 * and reopens a concrete URL any time nothing currently matches it — closed
 * mid-session, crashed, whatever — without waiting for a restart. `tabs` is
 * whatever sweepAutoStart() already fetched for this tick; querying twice a
 * minute for the same thing would be pointless.
 *
 * Only opens the tab. Starting the job on it is maybeAutoStart()'s job
 * either way — the normal onUpdated 'complete' listener fires the instant
 * this new tab finishes loading, same as any other Autostart URL; this
 * function does not need to (and must not) call startJob() itself.
 */
async function sweepKeepOpen(tabs) {
  if (!prefs.keepAutoStartOpen) return;
  for (const raw of (prefs.autoStartUrls || [])) {
    const url = concreteAutoStartUrl(raw);
    if (!url) continue; // a wildcard pattern has no single page to open
    const alreadyOpen = tabs.some((tb) => ruleMatches({ pattern: url, enabled: true }, tb.url));
    if (alreadyOpen) continue;
    try {
      await chrome.tabs.create({ url, active: false });
    } catch (e) {
      console.warn('could not reopen', url, e?.message || e);
    }
  }
}

async function sweepAutoStart() {
  const rules = await getRules();
  if (!rules.length && !(prefs.refreshOnUrlOpen && (prefs.autoStartUrls || []).length)
    && !prefs.keepAutoStartOpen) return;

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  } catch {
    return;
  }
  for (const tab of tabs) {
    await maybeAutoStart(tab.id, tab.url, rules);
  }
  await sweepKeepOpen(tabs);
}

/**
 * "Refresh on browser restart": reopen the concrete URLs from the Autostart
 * list and start them. Patterns containing a wildcard are skipped — there is
 * no single page to open — but they still arm on navigation.
 */
async function openAutoStartUrls() {
  if (!prefs.refreshOnRestart) return;
  for (const raw of (prefs.autoStartUrls || [])) {
    const url = concreteAutoStartUrl(raw);
    if (!url) continue;
    try {
      await chrome.tabs.create({ url, active: false });
    } catch (e) {
      console.warn('could not reopen', url, e?.message || e);
    }
  }
}

/** Runs each minute: opens jobs whose window just began, closes those that ended. */
async function sweepSchedules() {
  const rules = await getRules();
  if (!rules.some((r) => r.schedule?.enabled)) return;

  for (const job of [...jobs.values()]) {
    if (!job.auto) continue;
    let url = '';
    try {
      url = (await chrome.tabs.get(job.tabId)).url;
    } catch {
      continue;
    }
    const rule = rules.find((r) => ruleMatches(r, url));
    if (rule?.schedule?.enabled && !scheduleOpen(rule.schedule)) {
      await stopJob(job.tabId, t('bgReasonOutsideSchedule', 'Outside the scheduled window'));
    }
  }

  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
    if (jobs.has(tab.id)) continue;
    const rule = rules.find((r) => ruleMatches(r, tab.url) && r.schedule?.enabled);
    if (rule && scheduleOpen(rule.schedule) && !suppressedNow(tab.id)) {
      startJob(tab.id, { ...rule.cfg }, { auto: true }).catch(() => {});
      // "Fires once, then turns itself off" — ride the rule's own persistence
      // rather than tracking separate runtime state for it.
      if (rule.schedule.autoDisableOnFirst) {
        rule.schedule.enabled = false;
        await setRules(rules);
      }
    }
  }
}

// -------------------------------------------------------------- restoration

async function restore() {
  const got = await chrome.storage.session.get(SESSION_KEY);
  const saved = got[SESSION_KEY] || [];
  if (!saved.length) return;

  for (const s of saved) {
    if (jobs.has(s.tabId)) continue;
    try {
      await chrome.tabs.get(s.tabId);
    } catch {
      continue; // tab is gone
    }

    const job = {
      tabId: s.tabId,
      cfg: normalise(s.cfg),
      running: true,
      paused: !!s.paused,
      // Carried through from the snapshot, not hardcoded false — a schedule-
      // started job that survives a worker eviction still needs sweepSchedules()
      // to stop it when its window closes. See CLAUDE.md's note on this.
      auto: !!s.auto,
      reloads: s.reloads || 0,
      clicks: s.clicks || 0,
      matches: s.matches || 0,
      startedAt: s.startedAt || Date.now(),
      nextReloadAt: null,
      nextClickAt: null,
      nextMonitorAt: null,
      deadlineAt: null,
      lastClickAt: null,
      lastMatchAt: null,
      lastMatch: null,
      lastError: null,
      lastErrorSource: null,
      attached: false,
      mouse: null,
      // Carried through the same way `auto` is: a worker eviction mid-drag
      // would otherwise silently snap the pill back to its preset corner,
      // which is exactly the kind of "no timer showing, but it moved on its
      // own" surprise CLAUDE.md's other restore()-carrying notes warn about.
      timerCustomPos: s.timerCustomPos || null,
      url: s.url || '',
      docUrl: s.docUrl || s.url || '',
      fingerprint: undefined,
      frameSnapshots: undefined,
      lastCondition: undefined,
      seen: new Set(),
      sweeps: new Set(),
      remaining: null,
      timers: {
      reload: null, click: null, afterLoad: null, monitor: null,
      deadline: null, interact: null, clickTargetsRefresh: null,
    },
    };
    jobs.set(s.tabId, job);

    if (needsDebugger(job.cfg)) {
      try {
        await ensureAttached(job);
      } catch (e) {
        job.lastError = String(e?.message || e);
        job.lastErrorSource = 'attach';
      }
    }

    // Resume mid-interval rather than restarting the countdown.
    const remain = (at) => (at ? Math.max(200, at - Date.now()) : undefined);
    if (!job.paused) {
      scheduleReload(job, remain(s.nextReloadAt));
      scheduleClick(job, remain(s.nextClickAt));
      scheduleMonitor(job, remain(s.nextMonitorAt));
    }
    if (s.deadlineAt) scheduleDeadline(job, s.deadlineAt);
  }
  updateKeepalive();
  updateSystemWakeLock();
  paintBadges();
}

// --------------------------------------------------------------- listeners

/**
 * Every listener below runs on a worker that may have been spawned *by* the
 * very event it is handling, with `prefs` still at its defaults and `jobs`
 * still empty. Reading either before this settles is the difference between
 * auto-start firing and silently doing nothing, so nothing touches them until
 * `boot()` resolves. It runs once per worker lifetime.
 */
let booted = null;
function boot() {
  booted ||= (async () => {
    await loadPrefs();
    await i18nInit(prefs.uiLanguage);
    const got = await chrome.storage.session.get([SUPPRESS_KEY, 'autoStartLog']);
    for (const e of got[SUPPRESS_KEY] || []) {
      if (Array.isArray(e)) suppressed.set(e[0], e[1]);
      else suppressed.set(e, Date.now());
    }
    if (!autoStartLog.length) autoStartLog.push(...(got.autoStartLog || []));
    const gotReview = await chrome.storage.local.get(REVIEW_KEY);
    if (gotReview[REVIEW_KEY]) reviewPrompt = { ...reviewPrompt, ...gotReview[REVIEW_KEY] };
    if (!reviewPrompt.installedAt) {
      // Backfilled on whatever day this code first runs, existing installs
      // included — the alternative is every install in the world crossing the
      // age gate on the same day this ships, which is worse, not better.
      reviewPrompt.installedAt = Date.now();
      saveReviewPrompt();
    }
    await restore();
    // A recording in progress when the worker gets evicted is otherwise
    // invisible on wake: nothing else touches MACRO_REC_KEY until the user
    // clicks Stop, so the badge has to be repainted here or it just stays
    // dark until then despite the recording itself still being live.
    const rec = (await chrome.storage.session.get(MACRO_REC_KEY))[MACRO_REC_KEY];
    if (rec) paintRecordingBadge(rec.tabId);
  })();
  return booted;
}

chrome.runtime.onStartup.addListener(async () => {
  await boot();
  await openAutoStartUrls();
  await sweepAutoStart();
});
chrome.runtime.onInstalled.addListener(() => boot().then(sweepAutoStart));
chrome.alarms.create(SCHEDULE_ALARM, { periodInMinutes: 1 });
boot().then(sweepAutoStart);

/**
 * Named for the same reason `handleDebuggerDetach` is: a real global OS
 * keyboard shortcut can't be synthesised over CDP (there is no page or frame
 * to dispatch a key event *to* — it has to reach Chrome's own chrome://
 * shortcut dispatch, outside anything Input.dispatchKeyEvent can target), so
 * a test calls this directly instead. Takes `tab` as a parameter rather than
 * querying `{active:true, currentWindow:true}` itself so a test can pass the
 * fixture tab in without needing to fight for OS-level window focus the way
 * `chrome.action.openPopup()` already can't be tested for the same reason.
 */
async function handleCommand(command, tab) {
  if (command === 'silence-alerts') return killAlarm();
  if (!tab) return;

  if (command === 'toggle-job') {
    if (jobs.has(tab.id)) {
      suppress(tab.id);
      await stopJob(tab.id, t('bgReasonStoppedByShortcut', 'Stopped by shortcut'));
    } else {
      try {
        await startJob(tab.id, await loadProfile(tab.url));
      } catch (e) {
        console.warn('shortcut start failed:', e?.message || e);
      }
    }
  } else if (command === 'pause-job') {
    const job = jobs.get(tab.id);
    if (job) (job.paused ? resumeJob : pauseJob)(tab.id);
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  await boot();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await handleCommand(command, tab);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await boot();
  if (alarm.name === HEARTBEAT_ALARM) await restore();
  if (alarm.name === SCHEDULE_ALARM) {
    await sweepSchedules();
    // The minute sweep is also the safety net for navigations we never saw.
    await sweepAutoStart();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (jobs.has(tabId)) stopJob(tabId, t('bgReasonTabClosed', 'Tab closed'), { silent: true });
  lastStopped.delete(tabId);
  unsuppress(tabId);
  // The badge dies with the tab either way; this is only so a reopened
  // popup does not offer to resume a recording on a tab that no longer
  // exists, and so a later boot() does not repaint a badge for it.
  if (tabId === recordingTabId) {
    recordingTabId = null;
    chrome.storage.session.remove(MACRO_REC_KEY);
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  // A load beginning while the tab is suppressed is one the user started after
  // pressing Stop, so it re-arms auto-start. The reload that was already under
  // way when they stopped fired its `loading` before the suppression existed.
  if (info.status === 'loading' && !jobs.has(tabId)) {
    const at = suppressed.get(tabId);
    if (at !== undefined && Date.now() - at > SUPPRESS_INFLIGHT_MS) unsuppress(tabId);
  }
  if (info.status !== 'complete') return;
  await boot();

  const job = jobs.get(tabId);
  if (!job || !job.running) {
    return maybeAutoStart(tabId, tab.url);
  }

  // A redirect or an in-page navigation can carry the job somewhere it was
  // never pointed at. "Follow" is the sane default; "original" sends it back.
  // Gating this on `info.url`, on top of the `tab.url` comparison already
  // here, meant it never actually fired: `changeInfo.url` and
  // `changeInfo.status: 'complete'` arrive in *separate* onUpdated events
  // (see the NOTE a little further down, for the auto-start-preset bug this
  // is the same mistake as), so `info.url` is essentially always undefined
  // by the time a real redirect's 'complete' event reaches here.
  if (job.cfg.urlMode === 'original' && job.startUrl
      && tab.url !== job.startUrl) {
    // Guard against a redirect that fires again on arrival: one attempt per
    // navigation, and never against the URL we are already trying to reach.
    if (job.returningTo !== job.startUrl) {
      job.returningTo = job.startUrl;
      chrome.tabs.update(job.tabId, { url: job.startUrl }).catch(() => {});
      return;
    }
  }
  if (tab.url === job.startUrl) job.returningTo = null;

  // Arriving at a *different* URL that has its own auto-start settings adopts
  // them: five pages set up with five presets should each run with their own,
  // and a job carrying the previous page's interval around is not "remembering"
  // anything. A URL with no settings of its own leaves the job exactly as it
  // is rather than interrupting it — which is why this checks for a saved
  // profile, not merely `autoStartHit`. That list is bare URL patterns with no
  // config attached; matching it only ever meant "a fresh tab here may start a
  // job" (see `maybeAutoStart`), never "this exact page has its own settings".
  // Reusing it here silently dropped a running job's interval to the prefs
  // default on every navigation between two Autostart-listed URLs that neither
  // had a profile saved — the reload timer resetting to a number nobody set.
  // NOTE: `changeInfo.url` and `changeInfo.status: 'complete'` arrive in
  // *separate* onUpdated events, so testing `info.url` here never sees it.
  // Compare against the URL the job was last configured for instead. That must
  // be the last *document* URL — a route change updates `job.url` without a
  // document boundary, and if the message races a reload the stale route URL
  // would turn a plain same-URL reload into a "navigation" below.
  const docBefore = job.docUrl || job.url || '';
  const movedTo = tab.url && tab.url !== docBefore ? tab.url : null;
  if (movedTo) {
    job.url = tab.url;
    job.docUrl = tab.url;
    const rules = await getRules();
    const rule = rules.find((r) => ruleMatches(r, movedTo) && scheduleOpen(r.schedule));

    if (rule || await hasSavedProfile(movedTo)) {
      // Arriving at a URL that has its own settings restarts it with them, and
      // resumes it if it was paused. Three separate things were wrong here:
      // only auto-started jobs re-targeted, so a job you began by hand ignored
      // the next page entirely; a paused job blocked it outright; and an
      // identical config was treated as nothing to do, so the countdown never
      // restarted. Landing on a configured page is the user asking for that
      // page's timer, from the top.
      const next = rule?.cfg || await loadProfile(movedTo);
      await applyConfig(tabId, next, { restart: true });
      const live = jobs.get(tabId);
      if (live) {
        if (live.paused) {
          // Drop what was left of the old page's countdown first. Resuming
          // restores it, which meant the previous page's remaining time ran out
          // before this page's interval ever started.
          live.remaining = null;
          resumeJob(tabId);
        }
        await baselineHere(live);
      }
      noteAutoStart(movedTo, 'started', 'settings for this URL applied on arrival');
      return;
    }

    // A different page with no settings of its own. Still not somewhere to
    // raise an alert about text that was already sitting there — going to a new
    // page is not the same event as the page you are watching changing under
    // you. Only a reload of the *same* URL re-arms.
    await baselineHere(job);
    return;
  }

  // `status: 'complete'` also fires when a single-page app changes its route —
  // opening a sidebar, switching a channel — with no document load at all. Only
  // a genuinely new document may reset the state below, or a keyword that never
  // left the page re-alerts on every click the user makes. Measured on a route
  // that changed every 4s: eight alerts, zero reloads.
  const fresh = await isFreshDocument(tabId);
  if (!fresh) return;

  watchRoutes(tabId);  // it died with the old document
  job.mouse = null; // pointer position is meaningless on a fresh document
  pushOverlay(job); // the overlay died with the old document
  pushDomWatcher(job); // the observer died with the old document too
  job.docUrl = tab.url; // this IS the document the job is now on

  // With the cycle scan on, the scan before the *next* reload is the only one.
  // Resetting here as well would alert twice per cycle: once on the way in and
  // once on the way out.
  const cycleScan = job.cfg.monitorEnabled && job.cfg.scanBeforeReload
    && job.cfg.reloadEnabled;
  if (cycleScan) return;
  pushInteractionWatcher(job); // listeners died with it too
  if (job.cfg.scrollRestore) restoreScroll(job);
  else if (job.reloads > 0) resetScroll(job);

  rearmAfterRefresh(job);
});

// User hit "Cancel" on the "Chrome is being debugged" bar, or DevTools opened.
function handleDebuggerDetach(source, reason) {
  const job = source.tabId != null && jobs.get(source.tabId);
  if (!job) return;
  job.attached = false; // it's already gone; don't try to detach it again
  if (needsDebugger(job.cfg)) {
    stopJob(job.tabId, t('bgReasonDebuggerDetached', 'Debugger detached ({reason}) — clicking stopped', { reason }));
  }
}

// Guarded so a build without the debugger permission (reload + watch only)
// still loads: chrome.debugger would be undefined and this would throw at
// top level, taking the whole worker down with it.
if (chrome.debugger) chrome.debugger.onDetach.addListener(handleDebuggerDetach);

/**
 * "Play until I dismiss the notification" is only true if dismissing it
 * actually stops the sound, so both ways out of a notification silence it.
 * Closing the audio document would work too, but it would have to be rebuilt
 * for the next alert and that costs the first tone.
 */
/* eslint-disable no-use-before-define -- declared here, used by stopJob above */
async function hushAlert() {
  try {
    if (await chrome.offscreen.hasDocument()) await sendToOffscreen({ type: 'stopAlert' }, 2);
  } catch { /* nothing playing */ }
}

chrome.notifications.onClicked.addListener((id) => {
  hushAlert();
  const rec = notifTabs.get(id);
  if (rec == null) return;
  const { tabId, keyword, matchType, scope, caseSensitive } = rec;
  chrome.tabs.get(tabId).then((t) => {
    chrome.tabs.update(tabId, { active: true });
    chrome.windows.update(t.windowId, { focused: true });
    // "Click it to jump to the tab" used to mean exactly that and no more —
    // by the time a requireInteraction notification actually gets clicked,
    // the original highlight (HIGHLIGHT_MS, or wiped by a reload since) is
    // very possibly gone. Re-locate and re-highlight the same keyword now
    // that the tab is actually in front of the user; a keyword no longer on
    // the page just means this quietly does nothing, same as any other
    // highlightMatch() call that finds no match.
    if (keyword != null) {
      chrome.scripting.executeScript({
        target: { tabId },
        func: highlightMatch,
        args: [{ keyword, matchType, scope, caseSensitive, ms: 0 }],
      }).catch(() => {});
    }
  }).catch(() => {});
  chrome.notifications.clear(id);
  notifTabs.delete(id);
});

chrome.notifications.onClosed.addListener((id) => {
  hushAlert();
  notifTabs.delete(id);
});

/**
 * The marketplace webpage (jashuvo.github.io/loop-extension/marketplace.html)
 * talks to whichever copy of Loop is actually installed through this
 * channel — the only origin `externally_connectable` allows to reach it.
 * 'ping' lets the page tell whether Loop is installed at all before it draws
 * an Install button; 'installScript' is the one thing this exists for.
 * Named (not an inline arrow passed straight to addListener) so a test can
 * call it directly the way `handleDebuggerDetach` already does — an actual
 * cross-origin `chrome.runtime.sendMessage` from a real page can't be
 * synthesised over CDP, so this is the only way the logic gets exercised at
 * all. The payload is exactly as untrusted as any other page's DOM content:
 * every field is coerced to the same shape and enum `normalise()` already
 * enforces for a hand-typed script, and it always lands disabled — the page
 * can add a script for you to review, never switch one on.
 */
function handleExternalMessage(msg, sender, sendResponse) {
  (async () => {
    await boot();
    if (msg?.type === 'ping') {
      sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
      return;
    }
    if (msg?.type === 'installScript' && msg.script && typeof msg.script === 'object') {
      const s = msg.script;
      const trigger = ['onUrlOpen', 'afterLoad', 'beforeRefresh', 'onFound', 'onLost', 'onChanged']
        .includes(s.trigger) ? s.trigger : 'afterLoad';
      const entry = {
        name: String(s.name || 'Script').slice(0, 200),
        pattern: String(s.pattern || '').slice(0, 500),
        patternMode: s.patternMode === 'blacklist' ? 'blacklist' : 'whitelist',
        trigger,
        code: String(s.code || '').slice(0, 1000000),
        enabled: false, // never trust the page to turn itself on
      };
      prefs.customScripts = [...(prefs.customScripts || []), entry];
      await chrome.storage.local.set({ settings: prefs });
      sendResponse({ ok: true });
      return;
    }
    sendResponse({ ok: false, error: 'Unknown request' });
  })();
  return true; // keep the message channel open for the async sendResponse
}
chrome.runtime.onMessageExternal.addListener(handleExternalMessage);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      await boot();
      switch (msg?.type) {
        case 'status':
          sendResponse({ ok: true, data: status(msg.tabId) });
          break;

        case 'dismissReview':
          reviewPrompt.dismissed = true;
          saveReviewPrompt();
          sendResponse({ ok: true });
          break;

        case 'start': {
          const data = await startJob(msg.tabId, msg.cfg);
          const tab = await chrome.tabs.get(msg.tabId);
          await saveProfile(tab.url, msg.cfg, msg.scope);
          sendResponse({ ok: true, data });
          break;
        }

        case 'stop':
          suppress(msg.tabId);
          await stopJob(msg.tabId, t('bgReasonStoppedManually', 'Stopped manually'));
          sendResponse({ ok: true, data: status(msg.tabId) });
          break;

        case 'apply': {
          const data = await applyConfig(msg.tabId, msg.cfg);
          const tab = await chrome.tabs.get(msg.tabId);
          await saveProfile(tab.url, msg.cfg, msg.scope);
          sendResponse({ ok: !!data, data });
          break;
        }

        case 'duplicateJob': {
          const src = jobs.get(msg.tabId);
          if (!src || !src.running) {
            throw new Error(t('bgErrNoJobToDuplicate', 'That job is no longer running.'));
          }
          const srcTab = await chrome.tabs.get(msg.tabId);
          const created = await chrome.tabs.create({ url: srcTab.url, active: false });
          // Same wait maybeAutoStart effectively gets for free from
          // chrome.tabs.onUpdated — a job started on a tab that has not
          // finished its own navigation yet races that navigation, and a
          // click job in particular would be clicking a document that's
          // about to be replaced.
          await new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              chrome.tabs.onUpdated.removeListener(onUpdate);
              resolve();
            };
            const onUpdate = (id, info) => {
              if (id === created.id && info.status === 'complete') finish();
            };
            chrome.tabs.onUpdated.addListener(onUpdate);
            // Something that never reaches 'complete' — a hung request, a
            // download — must not strand the duplicate un-started forever.
            setTimeout(finish, 8000);
          });
          const cfg = { ...src.cfg };
          const data = await startJob(created.id, cfg);
          sendResponse({ ok: true, data: { tabId: created.id, ...data } });
          break;
        }

        case 'pause':
          sendResponse({ ok: pauseJob(msg.tabId), data: status(msg.tabId) });
          break;

        case 'resume':
          sendResponse({ ok: resumeJob(msg.tabId), data: status(msg.tabId) });
          break;

        case 'stopAll':
          for (const id of [...jobs.keys()]) {
            suppress(id);
            await stopJob(id, t('bgReasonStoppedAll', 'Stopped all'));
          }
          sendResponse({ ok: true });
          break;

        case 'listJobs':
          sendResponse({ ok: true, data: await allJobs() });
          break;

        case 'listAlerts':
          sendResponse({ ok: true, data: await getAlerts() });
          break;

        case 'clearAlerts':
          await chrome.storage.session.set({ [ALERTS_KEY]: [] });
          sendResponse({ ok: true, data: [] });
          break;

        case 'dismissAlert': {
          // `at` is the millisecond the alert was recorded — unique enough to
          // address one entry without giving every alert a separate id field.
          const list = (await getAlerts()).filter((a) => a.at !== msg.at);
          await chrome.storage.session.set({ [ALERTS_KEY]: list });
          sendResponse({ ok: true, data: list });
          break;
        }

        case 'killAlarm':
          await killAlarm();
          sendResponse({ ok: true });
          break;

        case 'testClick': {
          const cfg = normalise(msg.cfg);
          let job = jobs.get(msg.tabId);
          const temporary = !job;
          if (temporary) {
            job = {
              tabId: msg.tabId, cfg, running: false, clicks: 0,
              attached: false, mouse: null, timers: {},
            };
          } else {
            job.cfg = cfg;
          }
          await doClick(job);
          if (temporary) await detach(job);
          sendResponse({ ok: true });
          break;
        }

        case 'testMonitor': {
          const cfg = normalise(msg.cfg);
          const [res] = await chrome.scripting.executeScript({
            target: { tabId: msg.tabId },
            func: scanPage,
            args: [{
              keywords: cfg.keywords, matchType: cfg.matchType,
              scope: cfg.monitorScope, source: cfg.matchSource,
              caseSensitive: cfg.caseSensitive,
            }],
          });
          const out = res?.result || {};
          if (out.error) throw new Error(scanErrorMessage(out));
          sendResponse({ ok: true, data: { hits: out.hits || [] } });
          break;
        }

        case 'testAlert':
          await playAlert(normalise(msg.cfg));
          sendResponse({ ok: true });
          break;

        case 'testVoice':
          // Goes through the same speak() a real alert uses, rather than
          // calling speechSynthesis directly from the popup/settings page —
          // so "Play" previews exactly what will be read aloud, voice/rate
          // included, not an approximation of it.
          await speak(normalise(msg.cfg), t('popupVoiceTestPhrase', 'This is what a voice announcement sounds like.'));
          sendResponse({ ok: true });
          break;

        case 'reportIssue':
          await reportIssue(msg.kind, msg.body);
          sendResponse({ ok: true });
          break;

        case 'testWebhook': {
          // A bare `url` (no `hook`) still works — it's what a plain custom
          // webhook needs, and keeps this message's older, simpler shape valid.
          const hook = msg.hook || { url: msg.url, service: 'custom' };
          if (!hook.url) throw new Error(t('bgErrNoWebhookUrl', 'No webhook URL set'));
          // Routed through webhookRequest() so Test actually exercises the same
          // per-service URL/body/headers a real match would send — a Telegram
          // hook, for instance, needs its bot-token path appended, not the bare URL.
          const { url: reqUrl, options } = webhookRequest(hook, {
            keyword: 'test', type: 'test', url: 'https://example.com/', title: '', host: 'example.com',
            at: new Date().toISOString(), event: 'test', mode: 'test', matched: [],
          });
          const r = await fetch(reqUrl, options);
          sendResponse({ ok: true, data: { status: r.status } });
          break;
        }

        case 'pick':
          // Attaching raises Chrome's "being debugged" bar, which shrinks the
          // viewport and reflows the page — measured live, a centred control
          // moved 28px. Coordinates picked without the bar therefore point
          // somewhere else the moment a job starts and attaches. So pick under
          // the geometry the clicks will actually use, not the one the user
          // happens to be looking at. Only for coordinates; the scope picker
          // stores a selector, which is re-resolved at scan time anyway.
          if ((msg.forField || 'click') === 'click' && chrome.debugger) {
            try {
              await ensureAttached(jobs.get(msg.tabId) || { tabId: msg.tabId });
              await sleep(350); // let the bar animate in and the page settle
            } catch {
              // No debugger, or the user refused: pick anyway rather than
              // blocking, since selector mode does not need the coordinates.
            }
          }
          // picker.js is injected as a file and can't take arguments, so leave
          // the destination field in the isolated world for it to read.
          await chrome.scripting.executeScript({
            target: { tabId: msg.tabId },
            func: (field, hint) => {
              window.__mcrPickField = field;
              window.__mcrPickHint = hint;
            },
            args: [msg.forField || 'click', t('bgPickHint', 'Click to set the target · Esc to cancel')],
          });
          await chrome.scripting.executeScript({
            target: { tabId: msg.tabId },
            files: ['picker.js'],
          });
          sendResponse({ ok: true });
          break;

        case 'picked': {
          // Sent by picker.js from the content script context.
          const tabId = sender.tab?.id;
          if (tabId != null) {
            const tab = await chrome.tabs.get(tabId);
            const cfg = await loadProfile(tab.url);
            if (msg.forField === 'monitorScope') {
              if (msg.selector) cfg.monitorScope = msg.selector;
            } else {
              cfg.x = msg.x;
              cfg.y = msg.y;
              if (msg.selector) cfg.selector = msg.selector;
            }
            await saveProfile(tab.url, cfg);
            const job = jobs.get(tabId);
            if (job) Object.assign(job.cfg, { x: msg.x, y: msg.y });
            // The pick borrowed an attachment to get the right geometry; give
            // it back unless a real job is using it.
            else await detach({ tabId, attached: true });
          }
          sendResponse({ ok: true });
          break;
        }

        // Sent from the page by recordSteps() — see MACRO_REC_KEY's comment
        // for why this appends to session storage rather than to anything
        // the popup holds itself.
        case 'macroStepRecorded': {
          const tabId = sender.tab?.id;
          // Chained, not awaited directly against a fresh read — see
          // macroRecordQueue's comment. Each append waits for every earlier
          // one's full read-modify-write before starting its own. `.catch`
          // here, not just at the end: an unhandled rejection would leave
          // the chain permanently rejected, silently dropping every step
          // recorded after the first failure.
          macroRecordQueue = macroRecordQueue.then(async () => {
            const rec = (await chrome.storage.session.get(MACRO_REC_KEY))[MACRO_REC_KEY];
            if (rec && rec.tabId === tabId) {
              rec.recordedSteps.push(msg.step);
              await chrome.storage.session.set({ [MACRO_REC_KEY]: rec });
            }
          }).catch(() => {});
          await macroRecordQueue;
          sendResponse({ ok: true });
          break;
        }

        case 'macroRecordStart':
          try {
            // editingIndex/name/enabled/priorSteps are the editor's state at
            // the moment recording started — carried through so a reopened
            // popup can restore the *same* macro draft, not just the newly
            // recorded steps as an unrelated new one. See MACRO_REC_KEY.
            await chrome.storage.session.set({
              [MACRO_REC_KEY]: {
                tabId: msg.tabId,
                editingIndex: Number.isInteger(msg.editingIndex) ? msg.editingIndex : -1,
                name: String(msg.name || ''),
                enabled: !!msg.enabled,
                priorSteps: Array.isArray(msg.priorSteps) ? msg.priorSteps : [],
                recordedSteps: [],
              },
            });
            await chrome.scripting.executeScript({
              target: { tabId: msg.tabId },
              func: recordSteps,
            });
            // The popup that started this closes the moment its user clicks
            // the page to record something — the badge is the only surface
            // left to say a recording is running at all.
            paintRecordingBadge(msg.tabId);
            sendResponse({ ok: true });
          } catch (e) {
            await chrome.storage.session.remove(MACRO_REC_KEY);
            sendResponse({ ok: false, error: String(e?.message || e) });
          }
          break;

        case 'macroRecordStop': {
          // Wait for any macroStepRecorded append already queued (the very
          // last click/keystroke before Stop) to finish before reading —
          // otherwise Stop can race that append and read the record one
          // step short.
          await macroRecordQueue;
          const rec = (await chrome.storage.session.get(MACRO_REC_KEY))[MACRO_REC_KEY];
          try {
            await chrome.scripting.executeScript({
              target: { tabId: msg.tabId },
              func: () => { window.__mcrRecording = false; },
            });
          } catch { /* tab may already be gone — the steps recorded so far still matter */ }
          await chrome.storage.session.remove(MACRO_REC_KEY);
          clearRecordingBadge();
          const match = rec?.tabId === msg.tabId;
          sendResponse({
            ok: true,
            data: {
              editingIndex: match ? rec.editingIndex : -1,
              name: match ? rec.name : '',
              enabled: match ? rec.enabled : false,
              steps: match ? [...rec.priorSteps, ...rec.recordedSteps] : [],
            },
          });
          break;
        }

        // Lets the popup, which just reopened after the auto-close a page
        // click causes, tell whether this tab is still mid-recording and
        // restore the full draft, not just the newly captured steps.
        case 'macroRecordingStatus': {
          const rec = (await chrome.storage.session.get(MACRO_REC_KEY))[MACRO_REC_KEY];
          const recording = !!rec && rec.tabId === msg.tabId;
          sendResponse({
            ok: true,
            data: recording ? {
              recording: true,
              editingIndex: rec.editingIndex,
              name: rec.name,
              enabled: rec.enabled,
              steps: [...rec.priorSteps, ...rec.recordedSteps],
            } : { recording: false },
          });
          break;
        }

        case 'macroTest': {
          const steps = Array.isArray(msg.steps) ? msg.steps.map(normaliseMacroStep) : [];
          const results = await runMacroSteps({ tabId: msg.tabId }, steps);
          sendResponse({ ok: true, data: results });
          break;
        }

        case 'userInteraction': {
          // Sent from the page, so the tab is the sender's — never msg.tabId,
          // which a page could otherwise use to reach into another tab.
          const tabId = sender.tab?.id;
          const job = tabId != null && jobs.get(tabId);
          if (!job || !job.running) {
            sendResponse({ ok: true });
            break;
          }
          const act = job.cfg.interactionAction;
          if (act === 'stop') {
            suppress(tabId);
            await stopJob(tabId, t('bgReasonStoppedInteraction', 'Stopped — you started using the page'));
          } else if (act === 'pause') {
            pauseJob(tabId);
          } else if (act === 'restart') {
            // Push the countdown back out to a full interval, optionally after
            // a grace period, so reading the page keeps deferring the reload.
            clearTimeout(job.timers.reload);
            job.timers.reload = null;
            const wait = job.cfg.interactionDelay * 1000;
            clearTimeout(job.timers.interact);
            job.timers.interact = setTimeout(() => {
              if (job.running && !job.paused) scheduleReload(job);
            }, Math.max(0, wait));
            job.nextReloadAt = Date.now() + Math.max(0, wait) + reloadDelay(job.cfg);
          }
          sendResponse({ ok: true });
          break;
        }

        case 'domActivity': {
          // Sent from the page by watchDom() — never msg.tabId, same reasoning
          // as userInteraction above.
          const tabId = sender.tab?.id;
          const job = tabId != null && jobs.get(tabId);
          if (job && job.running && !job.paused
              && job.cfg.monitorEnabled && job.cfg.instantDetection) {
            // watchDom()'s own 400ms debounce already coalesces one burst of
            // mutations; this stops two separate bursts a moment apart from
            // queuing two scans back to back for no benefit — one covers both.
            const now = Date.now();
            if (!job.lastInstantScanAt || now - job.lastInstantScanAt > 1000) {
              job.lastInstantScanAt = now;
              if (beginScan(job)) {
                try {
                  await runMonitor(job);
                } catch (e) {
                  if (!/Frame with ID|No frame with id|No tab with id/i.test(String(e?.message || e))) {
                    job.lastError = String(e?.message || e);
                    job.lastErrorSource = 'monitor';
                  }
                } finally {
                  endScan(job);
                }
              }
            }
          }
          sendResponse({ ok: true });
          break;
        }

        case 'timerControl': {
          // Sent from the page by the buttons overlayTimer() draws on the
          // countdown pill itself — never msg.tabId, same reasoning as
          // userInteraction/domActivity above: a page must only ever be able
          // to control its own tab's job, not name another one.
          const tabId = sender.tab?.id;
          const job = tabId != null && jobs.get(tabId);
          if (!job || !job.running) { sendResponse({ ok: true }); break; }
          if (msg.action === 'play') {
            resumeJob(tabId); // scheduleReload() inside it redraws the live overlay itself
          } else if (msg.action === 'pause') {
            // pauseJob() removes the overlay outright (pushOverlay(job, true))
            // — correct for every other pause path, but here the button the
            // user just clicked lives on that overlay, so redraw it in the
            // frozen 'paused' mode right after instead of leaving it gone with
            // no way back to Play except reopening the popup.
            pauseJob(tabId);
            if (job.cfg.visualTimer) {
              const frozenAt = Date.now() + (job.remaining?.reload || 0);
              chrome.scripting.executeScript({
                target: { tabId },
                func: overlayTimer,
                args: [frozenAt, 'paused', job.cfg.timerPosition, job.timerCustomPos || null, overlayLabels()],
              }).catch(() => {});
            }
          } else if (msg.action === 'reset') {
            // Only the reload timer — the overlay only ever shows
            // job.nextReloadAt, per "countdowns show the reload, not the
            // soonest one," so only the reload is what Reset should touch.
            clearTimeout(job.timers.reload);
            scheduleReload(job);
          } else if (msg.action === 'stop') {
            // Every job-ending path calls suppress() before stopJob(), or the
            // once-a-minute autostart sweep treats a tab it stopped as one
            // that was simply never started and silently restarts it.
            suppress(tabId);
            await stopJob(tabId, t('bgReasonStoppedOverlay', 'Stopped from the on-page timer'));
          }
          sendResponse({ ok: true });
          break;
        }

        case 'timerReposition': {
          // Sent from the drag handler `overlayTimer()` wires on the pill
          // itself — same tabId-from-sender reasoning as timerControl above,
          // not msg.tabId, so a page can only move its own tab's pill.
          const tabId = sender.tab?.id;
          const job = tabId != null && jobs.get(tabId);
          if (job && job.running) {
            job.timerCustomPos = { x: msg.x, y: msg.y };
            await save();
          }
          sendResponse({ ok: true });
          break;
        }

        case 'pickCancelled': {
          const tabId = sender.tab?.id;
          if (tabId != null && !jobs.has(tabId)) await detach({ tabId, attached: true });
          sendResponse({ ok: true });
          break;
        }

        case 'loadProfile': {
          const tab = await chrome.tabs.get(msg.tabId);
          sendResponse({ ok: true, data: await loadProfile(tab.url), url: tab.url });
          break;
        }

        case 'saveProfile': {
          const tab = await chrome.tabs.get(msg.tabId);
          await saveProfile(tab.url, msg.cfg, msg.scope);
          sendResponse({ ok: true });
          break;
        }

        case 'profileScope': {
          // Which key the current page's settings actually came from.
          const tab = await chrome.tabs.get(msg.tabId);
          const [pageKey, originKey] = profileKeys(tab.url);
          const got = await chrome.storage.local.get([pageKey, originKey]);
          sendResponse({
            ok: true,
            data: { scope: got[pageKey] ? 'page' : got[originKey] ? 'site' : 'page' },
          });
          break;
        }

        case 'autoStartNow': {
          // Toggling autostart on a tab that is already open should take
          // effect now, not only after the next navigation.
          const tab = await chrome.tabs.get(msg.tabId);
          unsuppress(msg.tabId);
          if (!jobs.has(msg.tabId)) {
            await startJob(msg.tabId, await loadProfile(tab.url), { auto: true });
          }
          sendResponse({ ok: true, data: status(msg.tabId) });
          break;
        }

        case 'routeChanged': {
          // The page navigated itself, possibly to where it already was —
          // clicking the sidebar entry you are on. Treated exactly like
          // arriving at that URL: if it has settings of its own, they apply and
          // its countdown starts again from the top.
          const tabId = sender.tab?.id;
          const job = tabId != null && jobs.get(tabId);
          if (!job || !job.running) {
            sendResponse({ ok: true });
            break;
          }
          const url = msg.url || job.url;
          const rules = await getRules();
          const rule = rules.find((r) => ruleMatches(r, url) && scheduleOpen(r.schedule));
          // Same distinction as the onUpdated handler: a bare Autostart-list
          // match is not "settings of its own" — only a rule or a saved
          // profile is, and only those should reset the running countdown.
          if (rule || await hasSavedProfile(url)) {
            job.url = url;
            // docUrl deliberately stays put: a route change is not a document
            // boundary, and the next real load must still be classifiable.
            await applyConfig(tabId, rule?.cfg || await loadProfile(url), { restart: true });
            const live = jobs.get(tabId);
            if (live) {
              if (live.paused) {
                live.remaining = null;
                resumeJob(tabId);
              }
              await baselineHere(live);
            }
            noteAutoStart(url, 'started', 'the page navigated here — timer restarted');
          } else if (url !== job.url) {
            job.url = url;
            await baselineHere(job);
          }
          sendResponse({ ok: true });
          break;
        }

        case 'autoStartLog':
          sendResponse({ ok: true, data: autoStartLog });
          break;

        case 'getRules':
          sendResponse({ ok: true, data: await getRules() });
          break;

        case 'addRule': {
          const rules = await getRules();
          rules.push({
            id: `r${Date.now()}`,
            pattern: String(msg.pattern || '').trim(),
            enabled: true,
            schedule: normaliseSchedule(msg.schedule),
            cfg: normalise(msg.cfg),
          });
          await setRules(rules);
          sendResponse({ ok: true, data: rules });
          break;
        }

        case 'updateRule': {
          const rules = await getRules();
          const r = rules.find((x) => x.id === msg.id);
          if (r) {
            const patch = { ...(msg.patch || {}) };
            if ('schedule' in patch) patch.schedule = normaliseSchedule(patch.schedule);
            if ('cfg' in patch) patch.cfg = normalise(patch.cfg);
            Object.assign(r, patch);
          }
          await setRules(rules);
          sendResponse({ ok: true, data: rules });
          break;
        }

        case 'deleteRule': {
          const rules = (await getRules()).filter((x) => x.id !== msg.id);
          await setRules(rules);
          sendResponse({ ok: true, data: rules });
          break;
        }

        default:
          sendResponse({ ok: false, error: t('bgErrUnknownMessage', 'Unknown message: {type}', { type: msg?.type }) });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message || e) });
    }
  })();
  return true; // response is async
});
