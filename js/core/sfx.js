/* ==========================================================================
   sfx.js — WebAudio 기반 짧은 효과음 (외부 파일 없음)
   ========================================================================== */

let ctx = null;
let enabled = true;

function ac() {
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

export function setSound(on) {
  enabled = !!on;
}

export function soundOn() {
  return enabled;
}

function tone({ freq = 440, to = null, dur = 0.09, type = 'sine', vol = 0.12, delay = 0 }) {
  if (!enabled) return;
  const a = ac();
  if (!a) return;
  try {
    const t0 = a.currentTime + delay;
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(a.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  } catch {
    /* 오디오 실패는 무시 */
  }
}

function noise({ dur = 0.08, vol = 0.08, delay = 0, hp = 900 }) {
  if (!enabled) return;
  const a = ac();
  if (!a) return;
  try {
    const len = Math.floor(a.sampleRate * dur);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = a.createBufferSource();
    src.buffer = buf;
    const filter = a.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = hp;
    const gain = a.createGain();
    gain.gain.value = vol;
    src.connect(filter).connect(gain).connect(a.destination);
    src.start(a.currentTime + delay);
  } catch {
    /* noop */
  }
}

export const sfx = {
  tap() {
    tone({ freq: 620, to: 520, dur: 0.05, type: 'triangle', vol: 0.07 });
  },
  place() {
    noise({ dur: 0.09, vol: 0.1, hp: 1400 });
    tone({ freq: 180, to: 120, dur: 0.1, type: 'sine', vol: 0.12 });
  },
  flip() {
    noise({ dur: 0.06, vol: 0.06, hp: 2200 });
    tone({ freq: 880, to: 1240, dur: 0.07, type: 'triangle', vol: 0.05 });
  },
  chip() {
    noise({ dur: 0.05, vol: 0.07, hp: 3200 });
    tone({ freq: 1320, dur: 0.04, type: 'square', vol: 0.04 });
  },
  deal() {
    noise({ dur: 0.07, vol: 0.07, hp: 1800 });
  },
  win() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone({ freq: f, dur: 0.22, type: 'triangle', vol: 0.09, delay: i * 0.075 }));
  },
  lose() {
    [392, 329.63, 261.63].forEach((f, i) => tone({ freq: f, dur: 0.26, type: 'sine', vol: 0.09, delay: i * 0.09 }));
  },
  draw() {
    tone({ freq: 440, dur: 0.16, type: 'sine', vol: 0.08 });
    tone({ freq: 415, dur: 0.2, type: 'sine', vol: 0.07, delay: 0.1 });
  },
  error() {
    tone({ freq: 200, to: 150, dur: 0.14, type: 'sawtooth', vol: 0.06 });
  },
  point() {
    tone({ freq: 1046, dur: 0.1, type: 'triangle', vol: 0.08 });
    tone({ freq: 1568, dur: 0.12, type: 'triangle', vol: 0.05, delay: 0.06 });
  },
};
