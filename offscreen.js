'use strict';

/**
 * MV3 service workers have no Audio and no AudioContext, so alert tones are
 * synthesised here in an offscreen document. Tones are generated with Web
 * Audio rather than shipped as files — no binary assets, any length, and the
 * volume is ours to control.
 */

let ctx = null;

const TONES = {
  // [frequency Hz, duration s, gap s] per step
  chime: [[880, 0.12, 0.06], [1320, 0.22, 0]],
  alarm: [[1000, 0.14, 0.08], [1000, 0.14, 0.08], [1000, 0.14, 0.3]],
  ping: [[1568, 0.09, 0]],
  buzz: [[220, 0.18, 0.05], [180, 0.28, 0]],
};

function play(name, volume, repeat) {
  const steps = TONES[name] || TONES.chime;
  ctx = ctx || new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();

  let at = ctx.currentTime;
  for (let r = 0; r < Math.max(1, repeat); r++) {
    for (const [freq, dur, gap] of steps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = name === 'buzz' ? 'square' : 'sine';
      osc.frequency.value = freq;

      // Short ramps instead of hard starts/stops, which would click audibly.
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume, at + 0.012);
      gain.gain.setValueAtTime(volume, at + dur - 0.03);
      gain.gain.linearRampToValueAtTime(0, at + dur);

      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + dur + 0.01);
      at += dur + gap;
    }
    at += 0.18;
  }
  return at - ctx.currentTime;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'playAlert') return;
  try {
    const secs = play(msg.tone || 'chime',
                      Math.min(1, Math.max(0, msg.volume ?? 0.5)),
                      msg.repeat || 1);
    sendResponse({ ok: true, seconds: secs });
  } catch (e) {
    sendResponse({ ok: false, error: String(e?.message || e) });
  }
  return true;
});
