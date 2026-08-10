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
    const bytes = await (await fetch(dataUrl)).arrayBuffer();
    decoded.set(id, await c.decodeAudioData(bytes));
  }

  const buf = decoded.get(id);
  let at = c.currentTime;
  for (let r = 0; r < Math.max(1, repeat); r++) {
    const src = c.createBufferSource();
    const gain = c.createGain();
    src.buffer = buf;
    gain.gain.value = Math.min(1, volume * 1.6);
    src.connect(gain).connect(c.destination);
    src.start(at);
    at += buf.duration + 0.12;
  }
  return at - c.currentTime;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'forgetSounds') {
    decoded.clear();
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type !== 'playAlert') return;

  const volume = Math.min(1, Math.max(0, msg.volume ?? 0.5));
  const repeat = msg.repeat || 1;
  const tone = msg.tone || 'chime';

  (async () => {
    try {
      if (!tone.startsWith('custom:')) {
        sendResponse({ ok: true, seconds: playTone(tone, volume, repeat) });
        return;
      }
      const id = tone.slice(7);
      const seconds = await playBuffer(id, msg.data, volume, repeat);
      if (seconds === null) {
        sendResponse({ ok: false, need: 'data', id });
        return;
      }
      sendResponse({ ok: true, seconds });
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message || e) });
    }
  })();

  return true; // response is async
});
