'use strict';
/**
 * Shared UI-text resolver — popup.html and settings.html load this via
 * <script src="i18n.js">, background.js pulls it in with importScripts().
 *
 * English never touches a fetched file. The fallback argument to t() *is*
 * the English text already sitting in the markup or in the calling code, so
 * a slow/failed fetch, a key missing from a translation, or prefs.uiLanguage
 * left on 'auto' in an English browser all degrade to exactly what shipped
 * before this file existed — never a blank string, never "undefined". That
 * is deliberate: a partial translation must never look more broken than no
 * translation at all.
 *
 * Static HTML text is *not* duplicated into _locales/en — data-i18n's
 * fallback is read straight off the live DOM node (i18nApplyDom), so the
 * only thing a translator ever has to produce is the translated string.
 */

// Keep in step with the folders under _locales/ as languages are added.
const I18N_SUPPORTED = ['es', 'pt_BR', 'fr', 'de', 'it', 'ja', 'ko', 'zh_CN', 'ru'];

let _i18nDict = null;   // null = English fallbacks stand as-is
let _i18nLang = 'en';
let _i18nReady = null;  // the in-flight/most recent i18nInit() promise

function i18nResolveLang(pref) {
  if (pref && pref !== 'auto') return I18N_SUPPORTED.includes(pref) ? pref : 'en';
  const raw = (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getUILanguage
    ? chrome.i18n.getUILanguage() : '') || '';
  const norm = raw.replace(/-/g, '_');
  if (I18N_SUPPORTED.includes(norm)) return norm;
  const base = norm.split('_')[0];
  const match = I18N_SUPPORTED.find((l) => l.split('_')[0] === base);
  return match || 'en';
}

/** Loads the resolved locale's messages.json. Safe to call again on pref change. */
function i18nInit(pref) {
  _i18nReady = (async () => {
    const lang = i18nResolveLang(pref);
    if (lang === 'en') {
      _i18nDict = null;
      _i18nLang = 'en';
      return 'en';
    }
    try {
      const url = chrome.runtime.getURL(`_locales/${lang}/messages.json`);
      const res = await fetch(url);
      const raw = await res.json();
      const dict = {};
      for (const k in raw) dict[k] = raw[k].message;
      _i18nDict = dict;
      _i18nLang = lang;
    } catch (e) {
      // A missing/broken locale file must fall back to English, not throw.
      _i18nDict = null;
      _i18nLang = 'en';
    }
    return _i18nLang;
  })();
  return _i18nReady;
}

/** `subs` does simple `{name}` substitution — no ICU plural rules needed here. */
function t(key, fallback, subs) {
  let str = (_i18nDict && _i18nDict[key]) || fallback;
  if (subs) for (const k in subs) str = str.split(`{${k}}`).join(subs[k]);
  return str;
}

/**
 * Applies translated text to every tagged static element under `root`.
 * A no-op on English, by construction — the markup already says the right
 * thing and this function never has to know what that is.
 */
function i18nApplyDom(root) {
  if (!_i18nDict) return;
  const scope = root || document;
  scope.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'), el.textContent);
  });
  // A handful of notes carry real markup (a <code> sample, a bold word) that
  // textContent would silently flatten. Their translated string is allowed to
  // contain the same tags — these are our own authored strings, never
  // user input, so setting innerHTML from them is not an injection risk.
  scope.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.getAttribute('data-i18n-html'), el.innerHTML);
  });
  scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.getAttribute('data-i18n-title'), el.title);
  });
  scope.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'), el.getAttribute('aria-label')));
  });
  scope.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.getAttribute('data-i18n-placeholder'), el.placeholder);
  });
}

if (typeof module !== 'undefined') module.exports = { i18nInit, i18nApplyDom, t, i18nResolveLang };
