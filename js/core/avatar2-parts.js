/* ==========================================================================
   core/avatar2-parts.js — 전신 SD 2.5D 아바타 v2 파츠 매니페스트 · z-order · 마이그레이션
   · ROADMAP.md §11 사양 준수: 512×768 고정 캔버스 투명 WebP 33종 (15 무료 · 13 상점 · 5 한정판)
   · 순수 데이터 + 무의존 마이그레이션 함수 (store.js / avatar.js 공용, 순환 참조 없음)
   ========================================================================== */

export const AVATAR2_CANVAS = { width: 512, height: 768, footY: 744 };

export const DEFAULT_AVATAR_V2 = {
  version: 2,
  body: 'sd_body_a',
  skin: 'skin_2',
  hair: 'hair_short_black',
  face: 'face_smile',
  top: 'top_gi_basic',
  bottom: 'bottom_gi_basic',
  shoes: 'shoes_straw',
  hat: 'hat_none',
  cape: 'cape_none',
  weapon: 'weapon_none',
  accessory: 'acc_none',
  aura: 'stars',
  bg: 'gold',
  frame: 'ring',
};

/**
 * 슬롯 메타데이터 (의상실 탭 및 z-order 구성)
 * group: 'character' | 'outfit'
 */
export const AVATAR2_SLOTS = [
  { id: 'body', name: '체형', group: 'character', z: 20, optional: false },
  { id: 'skin', name: '피부', group: 'character', z: 22, optional: false },
  { id: 'hair', name: '헤어', group: 'character', z: 55, backZ: 15, optional: false },
  { id: 'face', name: '표정', group: 'character', z: 50, optional: false },
  { id: 'top', name: '상의', group: 'outfit', z: 35, optional: false },
  { id: 'bottom', name: '하의', group: 'outfit', z: 30, optional: false },
  { id: 'shoes', name: '신발', group: 'outfit', z: 40, optional: true, noneId: 'shoes_none', noneName: '맨발' },
  { id: 'hat', name: '모자', group: 'outfit', z: 60, optional: true, noneId: 'hat_none', noneName: '모자 없음' },
  { id: 'cape', name: '망토', group: 'outfit', z: 10, optional: true, noneId: 'cape_none', noneName: '망토 없음' },
  { id: 'weapon', name: '무기', group: 'outfit', z: 65, optional: true, noneId: 'weapon_none', noneName: '무기 없음' },
  { id: 'accessory', name: '소품', group: 'outfit', z: 70, optional: true, noneId: 'acc_none', noneName: '소품 없음' },
];

/**
 * v4.4.0 첫 릴리스 파츠 33종 (ROADMAP §11.5)
 * kind: 'free' | 'shop' | 'limited'
 */
export const AVATAR2_PARTS = [
  // 체형 body (2)
  { id: 'sd_body_a', slot: 'body', name: '스탠다드 SD', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/body/sd_body_a.webp' },
  { id: 'sd_body_b', slot: 'body', name: '슬림 SD', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/body/sd_body_b.webp' },

  // 피부 skin (3)
  { id: 'skin_1', slot: 'skin', name: '밝은 피부', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/skin/skin_1.webp' },
  { id: 'skin_2', slot: 'skin', name: '자연 피부', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/skin/skin_2.webp' },
  { id: 'skin_3', slot: 'skin', name: '건강한 구릿빛', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/skin/skin_3.webp' },

  // 헤어 hair (4 — 장발/웨이브는 hairBack 레이어 포함)
  { id: 'hair_short_black', slot: 'hair', name: '흑단 단발', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/hair/hair_short_black.webp' },
  { id: 'hair_topknot_ink', slot: 'hair', name: '먹빛 상투', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/hair/hair_topknot_ink.webp' },
  {
    id: 'hair_long_silver', slot: 'hair', name: '은빛 장발', kind: 'shop', price: 120, badge: '120C',
    img: './assets/avatar2/hair/hair_long_silver.webp',
    backImg: './assets/avatar2/hair/hair_long_silver_back.webp',
  },
  {
    id: 'hair_wave_gold', slot: 'hair', name: '황금 웨이브', kind: 'shop', price: 150, badge: '150C',
    img: './assets/avatar2/hair/hair_wave_gold.webp',
    backImg: './assets/avatar2/hair/hair_wave_gold_back.webp',
  },

  // 표정 face (4)
  { id: 'face_smile', slot: 'face', name: '여유로운 미소', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/face/face_smile.webp' },
  { id: 'face_sharp', slot: 'face', name: '날카로운 시선', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/face/face_sharp.webp' },
  { id: 'face_smirk', slot: 'face', name: '승부사의 미소', kind: 'shop', price: 100, badge: '100C', img: './assets/avatar2/face/face_smirk.webp' },
  {
    id: 'face_mystic', slot: 'face', name: '신비로운 금안', kind: 'limited', price: 0, badge: '흑과 백 한정',
    img: './assets/avatar2/face/face_mystic.webp',
    unlock: { type: 'game_wins', games: ['blackwhite', 'blackwhite2'], target: 5, label: '흑과 백(I/II) 누적 5승 달성' },
  },

  // 상의 top (4)
  { id: 'top_gi_basic', slot: 'top', name: '수련 도복 상의', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/top/top_gi_basic.webp' },
  { id: 'top_dopo_royal', slot: 'top', name: '청옥 도포', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/top/top_dopo_royal.webp' },
  { id: 'top_tux_gold', slot: 'top', name: '골드 턱시도', kind: 'shop', price: 200, badge: '200C', img: './assets/avatar2/top/top_tux_gold.webp' },
  {
    id: 'top_armor_dragon', slot: 'top', name: '용린 갑주', kind: 'limited', price: 0, badge: '다이아 한정',
    img: './assets/avatar2/top/top_armor_dragon.webp',
    unlock: { type: 'season_peak', target: 600, label: '시즌 피크 600P (다이아) 달성' },
  },

  // 하의 bottom (4)
  { id: 'bottom_gi_basic', slot: 'bottom', name: '수련 도복 바지', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/bottom/bottom_gi_basic.webp' },
  { id: 'bottom_silk_jade', slot: 'bottom', name: '옥빛 비단 바지', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/bottom/bottom_silk_jade.webp' },
  { id: 'bottom_slacks_navy', slot: 'bottom', name: '네이비 슬랙스', kind: 'shop', price: 120, badge: '120C', img: './assets/avatar2/bottom/bottom_slacks_navy.webp' },
  { id: 'bottom_royal_gold', slot: 'bottom', name: '황금 어사 하의', kind: 'shop', price: 180, badge: '180C', img: './assets/avatar2/bottom/bottom_royal_gold.webp' },

  // 신발 shoes (2)
  { id: 'shoes_straw', slot: 'shoes', name: '짚신', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/shoes/shoes_straw.webp' },
  { id: 'shoes_boots_gold', slot: 'shoes', name: '황금 장식 부츠', kind: 'shop', price: 140, badge: '140C', img: './assets/avatar2/shoes/shoes_boots_gold.webp' },

  // 모자·머리 장식 hat (4)
  { id: 'hat_foxmask', slot: 'hat', name: '여우 가면', kind: 'free', price: 0, badge: '기본', img: './assets/avatar2/hat/hat_foxmask.webp' },
  { id: 'hat_gat', slot: 'hat', name: '흑립 갓', kind: 'shop', price: 180, badge: '180C', img: './assets/avatar2/hat/hat_gat.webp' },
  { id: 'hat_horns', slot: 'hat', name: '도깨비 뿔', kind: 'shop', price: 220, badge: '220C', img: './assets/avatar2/hat/hat_horns.webp' },
  {
    id: 'hat_crown', slot: 'hat', name: '로열 왕관', kind: 'limited', price: 0, badge: '포커 한정',
    img: './assets/avatar2/hat/hat_crown.webp',
    unlock: { type: 'game_wins', games: ['indianpoker', 'twosidepoker', 'indianholdem'], target: 5, label: '인디언/양면 포커·홀덤 합산 5승' },
  },

  // 망토 cape (2)
  { id: 'cape_velvet', slot: 'cape', name: '로열 벨벳 망토', kind: 'shop', price: 200, badge: '200C', img: './assets/avatar2/cape/cape_velvet.webp' },
  {
    id: 'cape_jeonseung', slot: 'cape', name: '전승의 푸른 망토', kind: 'limited', price: 0, badge: '플래티넘 한정',
    img: './assets/avatar2/cape/cape_jeonseung.webp',
    unlock: { type: 'season_peak', target: 350, label: '시즌 피크 350P (플래티넘) 달성' },
  },

  // 무기 weapon (2)
  { id: 'weapon_fan', slot: 'weapon', name: '황금 접선', kind: 'shop', price: 160, badge: '160C', img: './assets/avatar2/weapon/weapon_fan.webp' },
  {
    id: 'weapon_sword', slot: 'weapon', name: '청룡 검', kind: 'limited', price: 0, badge: '기억력 한정',
    img: './assets/avatar2/weapon/weapon_sword.webp',
    unlock: { type: 'game_wins', games: ['samepicture', 'memento'], target: 3, label: '같은 그림 찾기/메멘토 합산 3승' },
  },

  // 소품 accessory (2)
  { id: 'acc_talisman', slot: 'accessory', name: '황금 부적', kind: 'shop', price: 150, badge: '150C', img: './assets/avatar2/accessory/acc_talisman.webp' },
  { id: 'acc_visor', slot: 'accessory', name: '네온 사이버 바이저', kind: 'shop', price: 180, badge: '180C', img: './assets/avatar2/accessory/acc_visor.webp' },
];

export const PARTS_BY_ID = Object.fromEntries(AVATAR2_PARTS.map((p) => [p.id, p]));

export const PARTS_BY_SLOT = AVATAR2_SLOTS.reduce((acc, s) => {
  acc[s.id] = AVATAR2_PARTS.filter((p) => p.slot === s.id);
  return acc;
}, {});

export function partById(id) {
  return (id && PARTS_BY_ID[id]) || null;
}

export function slotMeta(slotId) {
  return AVATAR2_SLOTS.find((s) => s.id === slotId) || AVATAR2_SLOTS[0];
}

/* ---------- v1 → v2 무손실 마이그레이션 매핑 (§11.8) ---------- */

const V1_PORTRAIT_TO_V2_PRESET = {
  fox_spirit: { body: 'sd_body_a', skin: 'skin_2', hair: 'hair_short_black', face: 'face_smile', top: 'top_dopo_royal', bottom: 'bottom_silk_jade', hat: 'hat_foxmask' },
  sapphire_owl: { body: 'sd_body_a', skin: 'skin_1', hair: 'hair_topknot_ink', face: 'face_sharp', top: 'top_dopo_royal', bottom: 'bottom_silk_jade' },
  emerald_cat: { body: 'sd_body_b', skin: 'skin_2', hair: 'hair_short_black', face: 'face_smile', top: 'top_gi_basic', bottom: 'bottom_silk_jade' },
  lunar_crest: { body: 'sd_body_b', skin: 'skin_1', hair: 'hair_topknot_ink', face: 'face_sharp', top: 'top_gi_basic', bottom: 'bottom_gi_basic' },
  velvet_mask: { body: 'sd_body_a', skin: 'skin_1', hair: 'hair_short_black', face: 'face_smirk', top: 'top_dopo_royal', bottom: 'bottom_silk_jade', hat: 'hat_gat' },
  starlight_glass: { body: 'sd_body_b', skin: 'skin_1', hair: 'hair_long_silver', face: 'face_smile', top: 'top_dopo_royal', bottom: 'bottom_silk_jade', accessory: 'acc_talisman' },
  ruby_dragon: { body: 'sd_body_a', skin: 'skin_3', hair: 'hair_topknot_ink', face: 'face_sharp', top: 'top_dopo_royal', bottom: 'bottom_royal_gold', hat: 'hat_horns' },
  phoenix_plume: { body: 'sd_body_b', skin: 'skin_2', hair: 'hair_wave_gold', face: 'face_smile', top: 'top_dopo_royal', bottom: 'bottom_silk_jade', shoes: 'shoes_boots_gold', weapon: 'weapon_fan' },
  s1_crown: { body: 'sd_body_a', skin: 'skin_2', hair: 'hair_topknot_ink', face: 'face_sharp', top: 'top_armor_dragon', bottom: 'bottom_silk_jade' },
  vault_key: { body: 'sd_body_a', skin: 'skin_1', hair: 'hair_short_black', face: 'face_mystic', top: 'top_dopo_royal', bottom: 'bottom_silk_jade' },
  crystal_ace: { body: 'sd_body_a', skin: 'skin_2', hair: 'hair_short_black', face: 'face_sharp', top: 'top_dopo_royal', bottom: 'bottom_silk_jade', hat: 'hat_crown' },
  celestial_compass: { body: 'sd_body_b', skin: 'skin_1', hair: 'hair_short_black', face: 'face_smile', top: 'top_dopo_royal', bottom: 'bottom_silk_jade', weapon: 'weapon_sword' },
};

const V1_OUTFIT_TO_V2_PATCH = {
  none: {},
  collar_tux: { top: 'top_dopo_royal' },
  cloak_velvet: { cape: 'cape_velvet' },
  crown_mini: { hat: 'hat_crown' },
  visor_neon: { accessory: 'acc_visor' },
  halo_divine: { top: 'top_tux_gold', bottom: 'bottom_slacks_navy', aura: 'sparkle' },
  wings_gold: { cape: 'cape_jeonseung' },
  laurel_champ: { cape: 'cape_jeonseung', aura: 'stars' },
};

export const V1_PORTRAIT_TO_OWNED_PARTS = {
  velvet_mask: ['hat_gat', 'face_smirk'],
  starlight_glass: ['hair_long_silver', 'acc_talisman'],
  ruby_dragon: ['hat_horns', 'bottom_royal_gold'],
  phoenix_plume: ['hair_wave_gold', 'weapon_fan', 'shoes_boots_gold'],
  s1_crown: ['top_armor_dragon'],
  vault_key: ['face_mystic'],
  crystal_ace: ['hat_crown'],
  celestial_compass: ['weapon_sword'],
};

export const V1_OUTFIT_TO_OWNED_PARTS = {
  cloak_velvet: ['cape_velvet'],
  crown_mini: ['hat_crown'],
  visor_neon: ['acc_visor'],
  halo_divine: ['top_tux_gold', 'bottom_slacks_navy'],
  wings_gold: ['cape_jeonseung'],
  laurel_champ: ['cape_jeonseung', 'hat_crown'],
};

const VALID_BGS = new Set(['gold', 'cyan', 'violet', 'crimson', 'emerald', 'midnight', 'sunset', 'obsidian']);
const VALID_FRAMES = new Set(['ring', 'hex', 'diamond', 'crown', 'shield', 'double']);
const VALID_AURAS = new Set(['none', 'stars', 'flame', 'bolt', 'sparkle']);

function cleanSlotId(slotId, val) {
  const meta = slotMeta(slotId);
  if (meta.optional && (val === meta.noneId || val === 'none' || !val)) return meta.noneId;
  const found = PARTS_BY_ID[val];
  if (found && found.slot === slotId) return found.id;
  return DEFAULT_AVATAR_V2[slotId];
}

function cleanBg(v) {
  const s = typeof v === 'string' ? v.replace(/^bg_/, '') : '';
  return VALID_BGS.has(s) ? s : DEFAULT_AVATAR_V2.bg;
}

function cleanAura(v) {
  const s = typeof v === 'string' ? v.replace(/^aura_/, '') : '';
  return VALID_AURAS.has(s) ? s : DEFAULT_AVATAR_V2.aura;
}

/**
 * 어떤 구버전(v0 emblem / v1 portrait+outfit) 또는 v2 객체를 받아도 안전한 v2 아바타로 정규화
 */
export function normalizeAvatarV2(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let base;
  if (src.version === 2 || (src.body && PARTS_BY_ID[src.body])) {
    base = { ...DEFAULT_AVATAR_V2, ...src };
  } else {
    const preset = V1_PORTRAIT_TO_V2_PRESET[src.portrait] || {};
    const patch = V1_OUTFIT_TO_V2_PATCH[src.outfit] || {};
    base = {
      ...DEFAULT_AVATAR_V2,
      ...preset,
      ...patch,
      bg: src.bg || DEFAULT_AVATAR_V2.bg,
      frame: src.frame || DEFAULT_AVATAR_V2.frame,
      aura: patch.aura || src.aura || DEFAULT_AVATAR_V2.aura,
    };
  }
  return {
    version: 2,
    body: cleanSlotId('body', base.body),
    skin: cleanSlotId('skin', base.skin),
    hair: cleanSlotId('hair', base.hair),
    face: cleanSlotId('face', base.face),
    top: cleanSlotId('top', base.top),
    bottom: cleanSlotId('bottom', base.bottom),
    shoes: cleanSlotId('shoes', base.shoes),
    hat: cleanSlotId('hat', base.hat),
    cape: cleanSlotId('cape', base.cape),
    weapon: cleanSlotId('weapon', base.weapon),
    accessory: cleanSlotId('accessory', base.accessory),
    bg: cleanBg(base.bg),
    frame: VALID_FRAMES.has(base.frame) ? base.frame : DEFAULT_AVATAR_V2.frame,
    aura: cleanAura(base.aura),
  };
}

/**
 * 구버전 wardrobe({ portraits, outfits })를 무손실로 { portraits, outfits, parts }로 승격
 * 기존 portraits / outfits 배열은 보존하여 구버전·클라우드 호환성을 유지한다.
 */
export function migrateWardrobeV1ToV2(w) {
  const src = w && typeof w === 'object' ? w : {};
  const portraits = Array.isArray(src.portraits) ? Array.from(new Set(src.portraits)) : [];
  const outfits = Array.isArray(src.outfits) ? Array.from(new Set(src.outfits)) : [];
  const partSet = new Set(Array.isArray(src.parts) ? src.parts.filter((id) => !!PARTS_BY_ID[id]) : []);

  for (const pid of portraits) {
    const mapped = V1_PORTRAIT_TO_OWNED_PARTS[pid];
    if (mapped) mapped.forEach((id) => partSet.add(id));
  }
  for (const oid of outfits) {
    const mapped = V1_OUTFIT_TO_OWNED_PARTS[oid];
    if (mapped) mapped.forEach((id) => partSet.add(id));
  }

  return {
    portraits,
    outfits,
    parts: Array.from(partSet),
  };
}
