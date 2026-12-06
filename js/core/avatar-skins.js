/* ==========================================================================
   core/avatar-skins.js — 아바타 「풀세트 스킨 + 모자」 PNG 매니페스트 (v4.7.1)
   · ROADMAP.md §11.12 · assets/avatar/README.md 규격 그대로
   · 512×512 투명 PNG · 캐릭터 높이 340(머리 y=152 · 발바닥 y=494 · 중심 x=256)
   · v4.7.1: 여성 2등신 SD 스킨 4종 추가 + 스킨×모자 위치·크기 보정 테이블(HAT_FIT)
   · 순수 데이터 + 무의존 정규화/마이그레이션 함수 (store.js / avatar.js 공용)
   · 그림은 여기서 그리지 않는다. 파일 경로만 들고 있는다.
   ========================================================================== */

export const PNG_CANVAS = 512;
export const PNG_CHAR = { top: 152, footY: 494, centerX: 256, height: 340 };

/** 뱃지(≤48px)·모자 카드용 머리 크롭 — 얼굴 중심(256, 212) 기준 230px 정사각 */
export const FACE_CROP = { x: 141, y: 97, size: 230 };

/** 스킨 카드용 상반신 크롭 — 머리 + 상의가 같이 보이게 */
export const TORSO_CROP = { x: 106, y: 118, size: 300 };

/**
 * 스킨 10종(남 6 · 여 4) — 스킨 1장이 몸 + 머리 + 얼굴 + 의상 완성본
 * kind: 'free' | 'shop' | 'limited'  (가격은 ROADMAP §11.12 확정값)
 */
export const SKINS = [
  {
    id: 'dobok', name: '수련 도복', kind: 'free', price: 0, badge: '기본',
    img: './assets/avatar/skins/skin_dobok.png',
    note: '아레나 입문자의 기본 복장',
  },
  {
    id: 'dopo', name: '청옥 도포', kind: 'shop', price: 180, badge: '180C',
    img: './assets/avatar/skins/skin_dopo.png',
    note: '푸른 옥빛 선비 복장',
  },
  {
    id: 'tuxedo', name: '골드 턱시도', kind: 'shop', price: 180, badge: '180C',
    img: './assets/avatar/skins/skin_tuxedo.png',
    note: '결승전을 위한 정장',
  },
  {
    id: 'dragon', name: '용린 갑주', kind: 'limited', price: 0, badge: '시즌 피크 한정', seasonOnly: true,
    img: './assets/avatar/skins/skin_dragon.png',
    note: '황금 용린의 결전 갑주',
    unlock: { type: 'season_peak', target: 600, label: '시즌 피크 600P (다이아) 달성' },
  },
  {
    id: 'detective', name: '명탐정 코트', kind: 'shop', price: 180, badge: '180C',
    img: './assets/avatar/skins/skin_detective.png',
    note: '단서를 읽는 하늘색 코트',
  },
  {
    id: 'strategist', name: '아레나 전략가', kind: 'shop', price: 180, badge: '180C',
    img: './assets/avatar/skins/skin_strategist.png',
    note: '안경 쓴 조끼 차림의 책사',
  },

  /* ---------- 여성 2등신 SD 스킨 4종 (v4.7.1) ---------- */
  {
    id: 'f_dobok', name: '여성 수련 도복', kind: 'free', price: 0, badge: '기본 · 여성', female: true,
    img: './assets/avatar/skins/skin_fdobok.png',
    note: '아레나 입문자의 기본 복장 (여성)',
  },
  {
    id: 'f_strategist', name: '여성 아레나 전략가', kind: 'shop', price: 180, badge: '180C', female: true,
    img: './assets/avatar/skins/skin_fstrategist.png',
    note: '동그란 안경과 조끼 차림의 책사 (여성)',
  },
  {
    id: 'f_detective', name: '여성 명탐정 코트', kind: 'shop', price: 180, badge: '180C', female: true,
    img: './assets/avatar/skins/skin_fdetective.png',
    note: '옆머리 땋은 머리의 하늘빛 코트 (여성)',
  },
  {
    id: 'f_dopo', name: '여성 청옥 도포', kind: 'shop', price: 180, badge: '180C', female: true,
    img: './assets/avatar/skins/skin_fdopo.png',
    note: '긴 생머리의 푸른 옥빛 선비 복장 (여성)',
  },
];

/**
 * 모자 4종 + 없음 — 스킨과 같은 512 좌표계를 쓰고, 아래 HAT_FIT 이 스킨별로 다듬는다
 */
export const HATS = [
  {
    id: 'none', name: '모자 없음', kind: 'free', price: 0, badge: '기본',
    img: null, note: '맨머리',
  },
  {
    id: 'crown', name: '미니 골드 왕관', kind: 'shop', price: 150, badge: '150C',
    img: './assets/avatar/hats/hat_crown.png',
    note: '아레나 챔피언의 왕관',
  },
  {
    id: 'beret', name: '탐정 베레모', kind: 'shop', price: 120, badge: '120C',
    img: './assets/avatar/hats/hat_beret.png',
    note: '추리극의 남색 베레모',
  },
  {
    id: 'wizard', name: '별빛 마법사 모자', kind: 'shop', price: 200, badge: '200C',
    img: './assets/avatar/hats/hat_wizard.png',
    note: '달과 별이 수놓인 뾰족 모자',
  },
  {
    id: 'headphones', name: '게이밍 헤드셋', kind: 'limited', price: 0, badge: '기억 한정',
    img: './assets/avatar/hats/hat_headphones.png',
    note: '결전용 블루투스 헤드셋',
    unlock: { type: 'game_wins', games: ['memorymaze', 'samepicture', 'memento'], target: 5, label: '기억 계열 3종 합산 5승' },
  },
];

/* --------------------------------------------------------------------------
   스킨 × 모자 위치·크기 보정 (v4.7.1)
   · 값은 512 캔버스 픽셀 단위 — dx/dy 이동, rot 회전(도), s 배율
   · 회전·확대 기준점은 캔버스 중심(256,256) → CSS transform-origin 50% 50%
   · 남성 스킨 6종은 실루엣이 거의 같아 공통값(HAT_FIT_BASE)을 쓰고,
     여성 스킨은 머리 폭이 조금 작아 HAT_FIT_BY_SKIN 으로 덮어쓴다.
   · 게이밍 헤드셋은 PNG 자체의 밴드를 머리 곡선에 맞게 좁혀 두어(dy 0) 그대로 얹힌다.
   -------------------------------------------------------------------------- */
export const HAT_FIT_BASE = {
  crown: { s: 1.03, rot: 0, dx: 0, dy: 2 },
  beret: { s: 1.0, rot: 3, dx: 2, dy: 8 },
  wizard: { s: 1.0, rot: 0, dx: 0, dy: -22 },
  headphones: { s: 1.0, rot: 0, dx: 0, dy: 0 },
};

const FEMALE_FIT = {
  crown: { s: 0.99, rot: 0, dx: 0, dy: 4 },
  beret: { s: 0.97, rot: 3, dx: 2, dy: 10 },
  wizard: { s: 0.97, rot: 0, dx: 0, dy: -18 },
  headphones: { s: 0.97, rot: 0, dx: 0, dy: 2 },
};

export const HAT_FIT_BY_SKIN = {
  f_dobok: FEMALE_FIT,
  f_strategist: FEMALE_FIT,
  f_detective: FEMALE_FIT,
  f_dopo: FEMALE_FIT,
};

/** 스킨·모자 조합의 보정값 (없으면 null) */
export function hatFitFor(skinId, hatId) {
  const base = HAT_FIT_BASE[hatId];
  if (!base) return null;
  const per = (HAT_FIT_BY_SKIN[skinId] || {})[hatId];
  return per ? { ...base, ...per } : base;
}

/** <img class="av-hat"> 에 그대로 넣는 인라인 transform (512 → % 환산) */
export function hatFitStyle(skinId, hatId) {
  const f = hatFitFor(skinId, hatId);
  if (!f) return '';
  const pct = (v) => `${(((v || 0) / PNG_CANVAS) * 100).toFixed(3)}%`;
  return `transform-origin:50% 50%;transform:translate(${pct(f.dx)}, ${pct(f.dy)}) rotate(${f.rot || 0}deg) scale(${f.s || 1})`;
}

export const SKINS_BY_ID = Object.fromEntries(SKINS.map((s) => [s.id, s]));
export const HATS_BY_ID = Object.fromEntries(HATS.map((h) => [h.id, h]));
export const SKIN_ITEMS = SKINS;
export const HAT_ITEMS = HATS;

/** 기본 룩 — v2 객체와 섞이지 않도록 version 3 */
export const DEFAULT_LOOK = {
  version: 3,
  skin: 'dobok',
  hat: 'none',
  bg: 'gold',
  frame: 'ring',
  aura: 'stars',
};

/**
 * 이전 11슬롯 파츠 → 가장 가까운 스킨
 * (v2 에서 상의가 곧 의상 완성본이었으므로 1:1 대응)
 */
export const LEGACY_TOP_TO_SKIN = {
  top_gi_basic: 'dobok',
  top_dopo_royal: 'dopo',
  top_tux_gold: 'tuxedo',
  top_armor_dragon: 'dragon',
};

/**
 * 이전 모자 파츠 → 가장 가까운 PNG 모자
 * · 갓(180C) → 별빛 마법사 모자(200C) : 넓은 챙 실루엣
 * · 도깨비 뿔(220C) → 미니 골드 왕관(150C) : 머리 위 장식
 * · 여우 가면(무료) → 모자 없음
 */
export const LEGACY_HAT_TO_HAT = {
  hat_crown: 'crown',
  hat_gat: 'wizard',
  hat_horns: 'crown',
  hat_foxmask: 'none',
};

const VALID_BGS = new Set(['gold', 'cyan', 'violet', 'crimson', 'emerald', 'midnight', 'sunset', 'obsidian']);
const VALID_FRAMES = new Set(['ring', 'hex', 'diamond', 'crown', 'shield', 'double']);
const VALID_AURAS = new Set(['none', 'stars', 'flame', 'bolt', 'sparkle']);

function cleanBg(v) {
  const s = typeof v === 'string' ? v.replace(/^bg_/, '') : '';
  return VALID_BGS.has(s) ? s : DEFAULT_LOOK.bg;
}

function cleanAura(v) {
  const s = typeof v === 'string' ? v.replace(/^aura_/, '') : '';
  return VALID_AURAS.has(s) ? s : DEFAULT_LOOK.aura;
}

function cleanSkin(v, legacyTop) {
  if (SKINS_BY_ID[v]) return v;
  if (legacyTop && LEGACY_TOP_TO_SKIN[legacyTop]) return LEGACY_TOP_TO_SKIN[legacyTop];
  return DEFAULT_LOOK.skin;
}

function cleanHat(v) {
  if (HATS_BY_ID[v]) return v;
  if (LEGACY_HAT_TO_HAT[v]) return LEGACY_HAT_TO_HAT[v];
  return DEFAULT_LOOK.hat;
}

/**
 * 어떤 모양이 들어와도 안전한 look 으로 정규화
 * · look(v3) / v2 11슬롯 avatar / v1 portrait·outfit / 비어 있음 모두 허용
 */
export function normalizeLook(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    version: 3,
    skin: cleanSkin(src.skin, src.top),
    hat: cleanHat(src.hat),
    bg: cleanBg(src.bg),
    frame: VALID_FRAMES.has(src.frame) ? src.frame : DEFAULT_LOOK.frame,
    aura: cleanAura(src.aura),
  };
}

/** 저장된 wardrobe(구버전 포함) → 보유 스킨·모자 id 집합 (보유 손실 0) */
export function deriveOwnedLooks(wardrobe) {
  const src = wardrobe && typeof wardrobe === 'object' ? wardrobe : {};
  const skins = new Set(Array.isArray(src.skins) ? src.skins.filter((id) => !!SKINS_BY_ID[id]) : []);
  const hats = new Set(Array.isArray(src.hats) ? src.hats.filter((id) => !!HATS_BY_ID[id]) : []);
  const parts = Array.isArray(src.parts) ? src.parts : [];
  for (const pid of parts) {
    const skin = LEGACY_TOP_TO_SKIN[pid];
    if (skin) skins.add(skin);
    const hat = LEGACY_HAT_TO_HAT[pid];
    if (hat && hat !== 'none') hats.add(hat);
  }
  return { skins, hats };
}

export function lookItemByKind(kind, id) {
  return kind === 'hat' ? HATS_BY_ID[id] : SKINS_BY_ID[id];
}

export function lookItemsOf(kind) {
  return kind === 'hat' ? HATS : SKINS;
}

export function lookComboText(skinId, hatId) {
  const skin = SKINS_BY_ID[skinId] || SKINS_BY_ID[DEFAULT_LOOK.skin];
  const hat = HATS_BY_ID[hatId];
  const parts = [skin.name];
  if (hat && hat.id !== 'none') parts.push(hat.name);
  return parts.join(' · ');
}
