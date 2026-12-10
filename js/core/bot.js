/* ==========================================================================
   bot.js — AI 봇 난이도 3단계 공통 계층 (순수 ES 모듈 · DOM/전역 의존 0)
   ========================================================================== */

export const BOT_LEVELS = [
  { id: 'easy', label: '쉬움', icon: '🌱', desc: '가끔 최선이 아닌 수를 둔다' },
  { id: 'normal', label: '보통', icon: '⚔️', desc: '기본 실력' },
  { id: 'hard', label: '어려움', icon: '🔥', desc: '실수가 거의 없고 도박을 덜 한다' },
];

export const BOT_LEVEL_DEFAULT = 'normal';

const LEVEL_PROFILES = {
  easy: { noise: 0.45, mistakeRate: 0.28, exploreRate: 0.18, bluffBias: 0.15, delayMs: 520 },
  normal: { noise: 0.20, mistakeRate: 0.08, exploreRate: 0.06, bluffBias: 0, delayMs: 360 },
  hard: { noise: 0.06, mistakeRate: 0.01, exploreRate: 0.01, bluffBias: -0.12, delayMs: 260 },
};

/* 성향(PERSONAS)은 레벨 기본값에 배율·편향으로만 반영한다(성향 체계 유지). */
const PERSONA_MODS = {
  cautious: { noise: 0.80, mistakeRate: 0.90, exploreRate: 0.70, bluffDelta: -0.10, delayMs: 1.05 },
  aggressive: { noise: 1.05, mistakeRate: 1.00, exploreRate: 1.15, bluffDelta: 0.05, delayMs: 0.90 },
  bluffer: { noise: 1.15, mistakeRate: 1.05, exploreRate: 1.25, bluffDelta: 0.20, delayMs: 0.95 },
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function resolveRng(rng) {
  return typeof rng === 'function' ? rng : Math.random;
}

function gaussian(rand) {
  let u1 = rand();
  const u2 = rand();
  if (u1 <= 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * 난이도 ID로 메타 객체를 조회한다. 잘못된 값·미지정은 'normal' 반환.
 */
export function botLevelById(id) {
  const key = typeof id === 'string' ? id : (id && id.id);
  return BOT_LEVELS.find((l) => l.id === key)
    || BOT_LEVELS.find((l) => l.id === BOT_LEVEL_DEFAULT);
}

/**
 * 난이도와 성향(persona)을 결합한 행동 프로파일을 반환한다.
 * @returns {{ noise: number, mistakeRate: number, exploreRate: number, bluffBias: number, delayMs: number }}
 */
export function botProfile(level, persona) {
  const lv = botLevelById(level);
  const base = LEVEL_PROFILES[lv.id];
  const mod = PERSONA_MODS[persona];
  if (!mod) {
    return { ...base };
  }
  return {
    noise: Number((base.noise * mod.noise).toFixed(4)),
    mistakeRate: clamp(Number((base.mistakeRate * mod.mistakeRate).toFixed(4)), 0, 0.95),
    exploreRate: clamp(Number((base.exploreRate * mod.exploreRate).toFixed(4)), 0, 0.95),
    bluffBias: clamp(Number((base.bluffBias + mod.bluffDelta).toFixed(4)), -0.45, 0.55),
    delayMs: Math.round(base.delayMs * mod.delayMs),
  };
}

/**
 * 32bit 결정론 PRNG (mulberry32). [0, 1) 균일 난수 반환.
 */
export function seededRng(seed = 1) {
  let a = 0;
  if (typeof seed === 'string') {
    for (let i = 0; i < seed.length; i += 1) {
      a = (Math.imul(31, a) + seed.charCodeAt(i)) >>> 0;
    }
  } else {
    a = Number(seed) >>> 0;
  }
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rankOptions(options, scoreFn, profile, rand) {
  const scored = options.map((opt, idx) => {
    const raw = Number(typeof scoreFn === 'function' ? scoreFn(opt, idx) : opt);
    return { opt, idx, raw: Number.isFinite(raw) ? raw : 0 };
  });
  const meanAbs = scored.reduce((acc, s) => acc + Math.abs(s.raw), 0) / scored.length;
  const baseErr = meanAbs > 0 ? meanAbs : 1;

  const noisy = scored.map((s) => {
    const jitter = (Math.abs(s.raw) * profile.noise * gaussian(rand))
      + (baseErr * profile.noise * 0.25 * gaussian(rand));
    return { ...s, eff: s.raw + jitter };
  });

  noisy.sort((a, b) => (b.eff - a.eff) || (a.idx - b.idx));
  return noisy;
}

/**
 * 후보 목록에서 난이도·성향에 따라 하나를 선택한다.
 * scoreFn(opt) → 클수록 좋은 점수. mistakeRate 확률로 '최선이 아닌 상위권'을 선택한다.
 */
export function botPick(options, scoreFn, opts = {}) {
  if (!Array.isArray(options) || options.length === 0) return null;
  if (options.length === 1) return options[0];

  const { level, persona, rng } = opts || {};
  const rand = resolveRng(rng);
  const profile = botProfile(level, persona);
  const ranked = rankOptions(options, scoreFn, profile, rand);

  if (rand() < profile.mistakeRate) {
    const pool = ranked.slice(1, Math.min(ranked.length, 4));
    const pick = pool[Math.floor(rand() * pool.length)];
    return pick.opt;
  }

  if (rand() < profile.exploreRate) {
    const pick = ranked[Math.floor(rand() * ranked.length)];
    return pick.opt;
  }

  return ranked[0].opt;
}

/**
 * 정답형 게임용 선택: mistakeRate·exploreRate를 적용하지 않고 잡음만 반영해 최상위를 고른다.
 */
export function botBest(options, scoreFn, opts = {}) {
  if (!Array.isArray(options) || options.length === 0) return null;
  if (options.length === 1) return options[0];

  const { level, persona, rng } = opts || {};
  const rand = resolveRng(rng);
  const profile = botProfile(level, persona);
  const ranked = rankOptions(options, scoreFn, profile, rand);
  return ranked[0].opt;
}

/**
 * 블러핑 선택 게임용 true/false 판정.
 * base 확률(기본 0.25)에 난이도·성향의 bluffBias를 더해 판정한다.
 */
export function botBluff(opts = {}) {
  const { level, persona, rng, base = 0.25 } = opts || {};
  const rand = resolveRng(rng);
  const profile = botProfile(level, persona);
  const prob = clamp(Number(base) + profile.bluffBias, 0.02, 0.95);
  return rand() < prob;
}
