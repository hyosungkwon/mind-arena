/* ==========================================================================
   sfx.js — WebAudio 기반 방송 스튜디오 효과음 (외부 파일 없음)
   · 마스터 컴프레서 + 하모닉 레이어링으로 입체감·손맛 강화
   ========================================================================== */

let ctx = null;
let master = null;
let enabled = true;

function ac() {
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.14;
      const gain = ctx.createGain();
      gain.gain.value = 0.92;
      comp.connect(gain).connect(ctx.destination);
      master = comp;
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

function tone({
  freq = 440,
  to = null,
  dur = 0.09,
  type = 'sine',
  vol = 0.12,
  delay = 0,
  attack = 0.008,
  lp = 0,
}) {
  if (!enabled) return;
  const a = ac();
  if (!a || !master) return;
  try {
    const t0 = a.currentTime + delay;
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(28, to), t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + Math.min(attack, dur * 0.4));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    if (lp > 0) {
      const flt = a.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.value = lp;
      osc.connect(flt).connect(gain).connect(master);
    } else {
      osc.connect(gain).connect(master);
    }
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  } catch {
    /* 오디오 실패는 무시 */
  }
}

function noise({ dur = 0.08, vol = 0.08, delay = 0, hp = 900, lp = 0 }) {
  if (!enabled) return;
  const a = ac();
  if (!a || !master) return;
  try {
    const len = Math.max(1, Math.floor(a.sampleRate * dur));
    const buf = a.createBuffer(1, len, a.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      const env = Math.pow(1 - i / len, 1.8);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const src = a.createBufferSource();
    src.buffer = buf;
    let tail = src;
    if (hp > 0) {
      const hpf = a.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = hp;
      tail = tail.connect(hpf);
    }
    if (lp > 0) {
      const lpf = a.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = lp;
      tail = tail.connect(lpf);
    }
    const gain = a.createGain();
    gain.gain.value = vol;
    tail.connect(gain).connect(master);
    src.start(a.currentTime + delay);
  } catch {
    /* noop */
  }
}

export const sfx = {
  /* 가벼운 UI 터치 */
  tap() {
    tone({ freq: 720, to: 520, dur: 0.045, type: 'triangle', vol: 0.065, attack: 0.004 });
    tone({ freq: 1440, to: 1120, dur: 0.03, type: 'sine', vol: 0.025, attack: 0.003 });
  },
  /* 타일·장기알 착수 (묵직한 바디 + 딱 어택) */
  place() {
    noise({ dur: 0.065, vol: 0.11, hp: 1100, lp: 4200 });
    tone({ freq: 210, to: 92, dur: 0.11, type: 'sine', vol: 0.16, attack: 0.004 });
    tone({ freq: 480, to: 260, dur: 0.05, type: 'triangle', vol: 0.06, attack: 0.003 });
  },
  /* 카드/타일 뒤집기 */
  flip() {
    noise({ dur: 0.075, vol: 0.07, hp: 2000, lp: 6500 });
    tone({ freq: 640, to: 1180, dur: 0.08, type: 'triangle', vol: 0.055, attack: 0.006 });
  },
  /* 포커 칩 세라믹 더블 클링크 */
  chip() {
    noise({ dur: 0.035, vol: 0.065, hp: 3400 });
    tone({ freq: 2150, to: 1850, dur: 0.045, type: 'triangle', vol: 0.055, attack: 0.003 });
    tone({ freq: 2740, to: 2420, dur: 0.05, type: 'sine', vol: 0.04, delay: 0.035, attack: 0.003 });
  },
  /* 카드 분배 슬라이드 */
  deal() {
    noise({ dur: 0.085, vol: 0.075, hp: 1600, lp: 5200 });
    tone({ freq: 340, to: 260, dur: 0.06, type: 'sine', vol: 0.035 });
  },
  /* 기물 포획(십이장기 등) — 묵직한 타격 + 상승 하모닉 */
  capture() {
    noise({ dur: 0.09, vol: 0.14, hp: 900, lp: 3800 });
    tone({ freq: 170, to: 72, dur: 0.14, type: 'sine', vol: 0.2, attack: 0.004 });
    tone({ freq: 587.33, to: 880, dur: 0.12, type: 'triangle', vol: 0.085, delay: 0.03 });
  },
  /* 승급 · 왕 적진 입성 황금 쉬머 */
  promote() {
    [587.33, 739.99, 880, 1174.66].forEach((f, i) => {
      tone({ freq: f, dur: 0.22, type: 'triangle', vol: 0.08, delay: i * 0.055, lp: 4200 });
    });
  },
  /* 라운드 득점 스튜디오 벨 */
  point() {
    tone({ freq: 880, dur: 0.14, type: 'triangle', vol: 0.085 });
    tone({ freq: 1318.5, dur: 0.18, type: 'sine', vol: 0.075, delay: 0.055 });
    tone({ freq: 1760, dur: 0.16, type: 'sine', vol: 0.04, delay: 0.095 });
  },
  /* 최종 승리 방송 팡파르 */
  win() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      tone({ freq: f, dur: 0.34, type: 'triangle', vol: 0.095, delay: i * 0.08, lp: 3800 });
      tone({ freq: f * 0.5, dur: 0.36, type: 'sine', vol: 0.05, delay: i * 0.08 });
    });
    tone({ freq: 1318.5, dur: 0.42, type: 'sine', vol: 0.055, delay: 0.32 });
  },
  /* 최종 패배 묵직한 하강 코드 */
  lose() {
    [392, 349.23, 293.66, 261.63].forEach((f, i) => {
      tone({ freq: f, dur: 0.3, type: 'sine', vol: 0.09, delay: i * 0.095 });
      tone({ freq: f * 0.5, dur: 0.32, type: 'triangle', vol: 0.045, delay: i * 0.095, lp: 800 });
    });
  },
  /* 무승부 중립 투톤 */
  draw() {
    tone({ freq: 440, dur: 0.18, type: 'triangle', vol: 0.075 });
    tone({ freq: 493.88, dur: 0.24, type: 'sine', vol: 0.065, delay: 0.11 });
  },
  /* 오답·실패 더블 부저 */
  error() {
    tone({ freq: 210, to: 155, dur: 0.11, type: 'sawtooth', vol: 0.055, lp: 1200 });
    tone({ freq: 165, to: 120, dur: 0.14, type: 'sawtooth', vol: 0.055, delay: 0.09, lp: 1000 });
  },
  /* 긴박한 카운트다운 틱 */
  tick() {
    tone({ freq: 980, to: 820, dur: 0.035, type: 'sine', vol: 0.045, attack: 0.003 });
  },
};
