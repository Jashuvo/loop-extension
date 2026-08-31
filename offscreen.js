'use strict';

/**
 * MV3 service workers have no Audio and no AudioContext, so alert sounds are
 * produced here. Built-in tones are synthesised with Web Audio rather than
 * shipped as files — no binary assets, any length, volume under our control.
 *
 * An offscreen document is granted only `chrome.runtime`; `chrome.storage` and
 * friends are undefined here. Touching one throws at load and takes the
 * onMessage listener down with it, silently killing every alert. So custom
 * sounds arrive by message: we answer `need: 'data'` the first time we see an
 * id, and cache the decoded buffer after that.
 */

let ctx = null;
/** Decoded custom sounds, keyed by id, so a repeat alert doesn't re-decode. */
const decoded = new Map();

/**
 * Everything currently sounding, so "play until I dismiss it" can be cut off.
 * Web Audio has no global stop: each scheduled node has to be kept and killed
 * individually, and a repeating alert schedules them well ahead of time.
 */
let live = [];
let loopTimer = null;

function stopAll() {
  clearTimeout(loopTimer);
  loopTimer = null;
  for (const node of live) {
    try {
      node.stop();
    } catch {
      /* already finished */
    }
  }
  live = [];
}

const track = (node) => {
  live.push(node);
  node.onended = () => { live = live.filter((n) => n !== node); };
  return node;
};

const TONES = {
  // [frequency Hz, duration s, gap s] per step
  chime: [[880, 0.12, 0.06], [1320, 0.22, 0]],
  alarm: [[1000, 0.14, 0.08], [1000, 0.14, 0.08], [1000, 0.14, 0.3]],
  ping: [[1568, 0.09, 0]],
  buzz: [[220, 0.18, 0.05], [180, 0.28, 0]],
};

function audio() {
  ctx = ctx || new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function playTone(name, volume, repeat) {
  const steps = TONES[name] || TONES.chime;
  const c = audio();
  let at = c.currentTime;
  // A bare oscillator at gain 1.0 is far quieter than a system sound, so the
  // slider's top end drives a small make-up gain rather than unity.
  const peak = Math.min(1, volume * 1.9);

  for (let r = 0; r < Math.max(1, repeat); r++) {
    for (const [freq, dur, gap] of steps) {
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = name === 'buzz' ? 'square' : 'sine';
      osc.frequency.value = freq;

      // Short ramps instead of hard starts/stops, which would click audibly.
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(peak, at + 0.012);
      gain.gain.setValueAtTime(peak, at + dur - 0.03);
      gain.gain.linearRampToValueAtTime(0, at + dur);

      osc.connect(gain).connect(c.destination);
      track(osc);
      osc.start(at);
      osc.stop(at + dur + 0.01);
      at += dur + gap;
    }
    at += 0.18;
  }
  return at - c.currentTime;
}

async function playBuffer(id, dataUrl, volume, repeat) {
  const c = audio();

  if (!decoded.has(id)) {
    if (!dataUrl) return null; // caller must supply it; see `need: 'data'`
    // A remote URL can 404 or serve something that is not audio, and the raw
    // failures ("Failed to fetch", "Unable to decode audio data") say nothing
    // about which of the two went wrong.
    let res;
    try {
      res = await fetch(dataUrl);
    } catch {
      throw new Error('Could not reach that sound URL');
    }
    if (!res.ok) throw new Error(`Sound URL returned ${res.status}`);
    try {
      decoded.set(id, await c.decodeAudioData(await res.arrayBuffer()));
    } catch {
      throw new Error('That URL is not an audio file Chrome can play');
    }
  }

  const buf = decoded.get(id);
  let at = c.currentTime;
  for (let r = 0; r < Math.max(1, repeat); r++) {
    const src = c.createBufferSource();
    const gain = c.createGain();
    src.buffer = buf;
    gain.gain.value = Math.min(1, volume * 1.6);
    src.connect(gain).connect(c.destination);
    track(src);
    src.start(at);
    at += buf.duration + 0.12;
  }
  return at - c.currentTime;
}

/**
 * Scheduling an unbounded number of nodes up front would pin memory and make
 * stopping slow, so a run only ever schedules one pass and re-arms itself just
 * before that pass ends. `until` re-arms forever; `seconds` re-arms until the
 * budget runs out; `once` never re-arms.
 */
const MAX_RUN_S = 600;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'forgetSounds') {
    decoded.clear();
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === 'stopAlert') {
    stopAll();
    // speechSynthesis has its own global cancel — unlike Web Audio, nothing
    // needs tracking in `live` for it to work. Silencing an alert must stop
    // both, or a voice announcement keeps talking after the tone (and the
    // notification it came with) have already been dismissed.
    speechSynthesis.cancel();
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === 'speak') {
    try {
      speechSynthesis.cancel(); // a new announcement supersedes one still being read
      const u = new SpeechSynthesisUtterance(msg.text || '');
      const voice = msg.voice
        && speechSynthesis.getVoices().find((v) => v.name === msg.voice);
      if (voice) u.voice = voice;
      u.rate = Math.min(10, Math.max(0.1, Number(msg.rate) || 1));
      u.volume = Math.min(1, Math.max(0, msg.volume ?? 1));
      speechSynthesis.speak(u);
      sendResponse({ ok: true });
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message || e) });
    }
    return true;
  }
  if (msg?.type !== 'playAlert') return;

  const volume = Math.min(1, Math.max(0, msg.volume ?? 0.5));
  const repeat = msg.repeat || 1;
  const tone = msg.tone || 'chime';
  const length = msg.length || 'once';
  const budget = Math.min(MAX_RUN_S, Math.max(1, Number(msg.seconds) || 30));

  // A new alert supersedes whatever was still sounding from the last one.
  stopAll();

  const once = async () => {
    // A hosted file needs no `need: 'data'` round trip — the audio document can
    // fetch it itself, and playBuffer's cache keys on the URL just as happily
    // as on a sound id, so it is decoded once and replayed from memory.
    if (tone === 'url') return playBuffer(msg.url, msg.url, volume, repeat);
    if (!tone.startsWith('custom:')) return playTone(tone, volume, repeat);
    return playBuffer(tone.slice(7), msg.data, volume, repeat);
  };

  (async () => {
    try {
      const seconds = await once();
      if (seconds === null) {
        sendResponse({ ok: false, need: 'data', id: tone.slice(7) });
        return;
      }

      if (length !== 'once') {
        const deadline = Date.now() + (length === 'until' ? MAX_RUN_S : budget) * 1000;
        const again = async () => {
          if (Date.now() >= deadline) return;
          const took = await once();
          loopTimer = setTimeout(again, Math.max(150, (took || 0.5) * 1000));
        };
        loopTimer = setTimeout(again, Math.max(150, seconds * 1000));
      }
      sendResponse({ ok: true, seconds, length });
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message || e) });
    }
  })();

  return true; // response is async
});
