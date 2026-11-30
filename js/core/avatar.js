/* ==========================================================================
   core/avatar.js — MIND ARENA 전신 SD 2.5D 아바타 v2 · 슬롯 레이어 의상실 (v4.4.0)
   · ROADMAP.md §11 사양 구현:
     - 512×768 고정 캔버스 33종 파츠(무료 15 · 코인 상점 13 · 시즌/게임 한정판 5)
     - z-order 기반 전신 SD 레이어 합성 + 48px 이하 상반신 크롭 뱃지 폴백
     - 4탭 의상실 (캐릭터 / 의상 / 프레임·배경 / 보유·해금) + 220px 전신 미리보기
     - v1 → v2 무손실 마이그레이션 및 Firebase __wardrobe 클라우드 동기화
   ========================================================================== */

import { loadState, update } from './store.js';
import { summarize } from './stats.js';
import { openModal, esc, toast } from './ui.js';
import { sfx } from './sfx.js';
import { cachedWallet, loadWallet, spendCoins, formatCoins, formatGems } from './wallet.js';
import { cachedMySeason } from './season.js';
import { ensureFirebase, playerId, serverNow } from './net.js';
import {
  DEFAULT_AVATAR_V2,
  AVATAR2_SLOTS,
  AVATAR2_PARTS,
  PARTS_BY_ID,
  PARTS_BY_SLOT,
  partById,
  slotMeta,
  normalizeAvatarV2,
  migrateWardrobeV1ToV2,
} from './avatar2-parts.js';

export {
  DEFAULT_AVATAR_V2,
  AVATAR2_SLOTS,
  AVATAR2_PARTS,
  PARTS_BY_SLOT,
  partById,
};

export const AVATAR_BGS = [
  { id: 'gold', name: '골드 오라', a: '#3d2e10', b: '#120e07', ring: '#f6e1a4' },
  { id: 'cyan', name: '시안 네온', a: '#0d3240', b: '#07131a', ring: '#63e6ff' },
  { id: 'violet', name: '바이올렛 성운', a: '#2a1a45', b: '#100a1c', ring: '#b49bff' },
  { id: 'crimson', name: '크림슨 링', a: '#42131c', b: '#17070b', ring: '#ff5f6d' },
  { id: 'emerald', name: '에메랄드', a: '#0f3829', b: '#071712', ring: '#3fe0a1' },
  { id: 'midnight', name: '미드나잇', a: '#1c243a', b: '#0a0d16', ring: '#9fb4e0' },
  { id: 'sunset', name: '선셋 엠버', a: '#4a2112', b: '#180c08', ring: '#ffae5c' },
  { id: 'obsidian', name: '옵시디언', a: '#24252e', b: '#09090d', ring: '#d9b65f' },
];

export const AVATAR_FRAMES = [
  { id: 'ring', name: '골드 링' },
  { id: 'hex', name: '육각 아레나' },
  { id: 'diamond', name: '다이아몬드' },
  { id: 'crown', name: '크라운 림' },
  { id: 'shield', name: '실드 크레스트' },
  { id: 'double', name: '더블 링' },
];

export const AVATAR_AURAS = [
  {
    id: 'none', name: '없음',
    badgeSvg: '',
    backSvg: '',
    frontSvg: '',
  },
  {
    id: 'stars', name: '별빛',
    badgeSvg: '<circle cx="13" cy="15" r="2" fill="#f6e1a4"/><circle cx="51" cy="17" r="1.8" fill="#63e6ff"/><circle cx="49" cy="49" r="2" fill="#f6e1a4"/>',
    backSvg: '<circle cx="100" cy="170" r="18" fill="rgba(246,225,164,.16)"/><circle cx="410" cy="240" r="24" fill="rgba(99,230,255,.14)"/>',
    frontSvg: '<g fill="#f6e1a4"><path d="M88 188l6 14 14 6-14 6-6 14-6-14-14-6 14-6z"/><circle cx="424" cy="210" r="7" fill="#63e6ff"/><path d="M402 520l5 11 11 5-11 5-5 11-5-11-11-5 11-5z" opacity=".9"/></g>',
  },
  {
    id: 'flame', name: '불꽃',
    badgeSvg: '<path d="M50 12c3 3 3 7 0 10-2-2-2-5 0-10zM14 12c-3 3-3 7 0 10 2-2 2-5 0-10z" fill="#ff7383"/>',
    backSvg: '<ellipse cx="256" cy="690" rx="170" ry="62" fill="rgba(255,95,109,.18)"/>',
    frontSvg: '<g fill="#ff7d6b" opacity=".9"><path d="M92 590c16-32 8-58 22-82 14 26 26 52 8 82-8 14-24 14-30 0z"/><path d="M406 560c14-28 6-52 18-72 12 22 22 46 6 72-6 12-20 12-24 0z" fill="#ffae5c"/></g>',
  },
  {
    id: 'bolt', name: '번개',
    badgeSvg: '<path d="M51 10l-4 7h4l-4 7" stroke="#63e6ff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    backSvg: '<path d="M120 140L78 290h56L94 450" stroke="rgba(99,230,255,.35)" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    frontSvg: '<path d="M412 160l-28 74h30l-34 86" stroke="#63e6ff" stroke-width="8" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M104 420l-20 50h22l-24 58" stroke="#c8f7ff" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  {
    id: 'sparkle', name: '프리즘',
    badgeSvg: '<path d="M50 14l1.5 3.5L55 19l-3.5 1.5L50 24l-1.5-3.5L45 19l3.5-1.5z" fill="#fff4cf"/><circle cx="14" cy="48" r="2" fill="#63e6ff"/>',
    backSvg: '<circle cx="256" cy="360" r="195" fill="none" stroke="rgba(180,155,255,.22)" stroke-width="6" stroke-dasharray="14 14"/>',
    frontSvg: '<g><path d="M100 220l8 20 20 8-20 8-8 20-8-20-20-8 20-8z" fill="#fff4cf"/><path d="M410 310l7 16 16 7-16 7-7 16-7-16-16-7 16-7z" fill="#b49bff"/><circle cx="118" cy="540" r="7" fill="#63e6ff"/></g>',
  },
];

// 하위 호환 export
export const AVATAR_PORTRAITS = AVATAR2_PARTS.filter((p) => p.slot === 'top');
export const AVATAR_OUTFITS = AVATAR2_PARTS.filter((p) => p.slot === 'cape' || p.slot === 'hat');
export const AVATAR_EMBLEMS = AVATAR_PORTRAITS;

export const DEFAULT_AVATAR = DEFAULT_AVATAR_V2;

export const AI_AVATARS = {
  cautious: {
    version: 2, body: 'sd_body_a', skin: 'skin_1', hair: 'hair_topknot_ink', face: 'face_sharp',
    top: 'top_dopo_royal', bottom: 'bottom_silk_jade', shoes: 'shoes_straw',
    hat: 'hat_gat', cape: 'cape_none', weapon: 'weapon_fan', accessory: 'acc_none',
    bg: 'cyan', frame: 'hex', aura: 'sparkle',
  },
  aggressive: {
    version: 2, body: 'sd_body_a', skin: 'skin_3', hair: 'hair_short_black', face: 'face_smirk',
    top: 'top_armor_dragon', bottom: 'bottom_royal_gold', shoes: 'shoes_boots_gold',
    hat: 'hat_horns', cape: 'cape_velvet', weapon: 'weapon_sword', accessory: 'acc_none',
    bg: 'crimson', frame: 'diamond', aura: 'flame',
  },
  bluffer: {
    version: 2, body: 'sd_body_b', skin: 'skin_1', hair: 'hair_long_silver', face: 'face_smirk',
    top: 'top_tux_gold', bottom: 'bottom_slacks_navy', shoes: 'shoes_boots_gold',
    hat: 'hat_foxmask', cape: 'cape_none', weapon: 'weapon_none', accessory: 'acc_visor',
    bg: 'violet', frame: 'shield', aura: 'bolt',
  },
  botB: {
    version: 2, body: 'sd_body_b', skin: 'skin_2', hair: 'hair_wave_gold', face: 'face_smile',
    top: 'top_tux_gold', bottom: 'bottom_slacks_navy', shoes: 'shoes_boots_gold',
    hat: 'hat_none', cape: 'cape_jeonseung', weapon: 'weapon_none', accessory: 'acc_visor',
    bg: 'cyan', frame: 'ring', aura: 'bolt',
  },
  botC: {
    version: 2, body: 'sd_body_b', skin: 'skin_1', hair: 'hair_long_silver', face: 'face_mystic',
    top: 'top_dopo_royal', bottom: 'bottom_silk_jade', shoes: 'shoes_straw',
    hat: 'hat_none', cape: 'cape_none', weapon: 'weapon_fan', accessory: 'acc_talisman',
    bg: 'violet', frame: 'hex', aura: 'stars',
  },
  botD: {
    version: 2, body: 'sd_body_a', skin: 'skin_2', hair: 'hair_wave_gold', face: 'face_sharp',
    top: 'top_armor_dragon', bottom: 'bottom_royal_gold', shoes: 'shoes_boots_gold',
    hat: 'hat_crown', cape: 'cape_velvet', weapon: 'weapon_none', accessory: 'acc_none',
    bg: 'crimson', frame: 'diamond', aura: 'flame',
  },
  botE: {
    version: 2, body: 'sd_body_a', skin: 'skin_2', hair: 'hair_short_black', face: 'face_smile',
    top: 'top_gi_basic', bottom: 'bottom_gi_basic', shoes: 'shoes_straw',
    hat: 'hat_foxmask', cape: 'cape_none', weapon: 'weapon_none', accessory: 'acc_none',
    bg: 'emerald', frame: 'shield', aura: 'none',
  },
  botF: {
    version: 2, body: 'sd_body_b', skin: 'skin_3', hair: 'hair_topknot_ink', face: 'face_mystic',
    top: 'top_dopo_royal', bottom: 'bottom_royal_gold', shoes: 'shoes_boots_gold',
    hat: 'hat_gat', cape: 'cape_jeonseung', weapon: 'weapon_sword', accessory: 'acc_talisman',
    bg: 'sunset', frame: 'double', aura: 'sparkle',
  },
};

export function normalizeAvatar(raw) {
  return normalizeAvatarV2(raw);
}

export function avatarComboLabel(raw) {
  const av = normalizeAvatar(raw);
  const top = partById(av.top);
  const hat = partById(av.hat);
  const cape = partById(av.cape);
  const weapon = partById(av.weapon);
  const hair = partById(av.hair);
  const picks = [];
  if (top) picks.push(top.name);
  if (hat) picks.push(hat.name);
  else if (cape) picks.push(cape.name);
  else if (weapon) picks.push(weapon.name);
  else if (hair) picks.push(hair.name);
  return picks.join(' · ') || 'SD 2.5D 아바타';
}

export function portraitOf(raw) {
  const av = normalizeAvatar(raw);
  const top = partById(av.top) || AVATAR2_PARTS[0];
  return {
    id: av.top,
    name: avatarComboLabel(av),
    img: top.img,
  };
}

/**
 * z-order(§11.3)에 따라 렌더링할 활성 WebP 레이어 목록 반환
 * 10 cape · 15 hairBack · 20 body · 22 skin · 30 bottom · 35 top · 40 shoes · 50 face · 55 hair · 60 hat · 65 weapon · 70 accessory
 */
export function avatarLayerList(raw) {
  const av = normalizeAvatar(raw);
  const layers = [];
  const push = (z, slot, id, src) => {
    if (src) layers.push({ z, slot, id, src });
  };
  const cape = partById(av.cape);
  const hair = partById(av.hair);
  const body = partById(av.body);
  const skin = partById(av.skin);
  const bottom = partById(av.bottom);
  const top = partById(av.top);
  const shoes = partById(av.shoes);
  const face = partById(av.face);
  const hat = partById(av.hat);
  const weapon = partById(av.weapon);
  const acc = partById(av.accessory);

  if (cape) push(10, 'cape', cape.id, cape.img);
  if (hair && hair.backImg) push(15, 'hairBack', hair.id, hair.backImg);
  if (body) push(20, 'body', body.id, body.img);
  if (skin) push(22, 'skin', skin.id, skin.img);
  if (bottom) push(30, 'bottom', bottom.id, bottom.img);
  if (top) push(35, 'top', top.id, top.img);
  if (shoes) push(40, 'shoes', shoes.id, shoes.img);
  if (face) push(50, 'face', face.id, face.img);
  if (hair) push(55, 'hair', hair.id, hair.img);
  if (hat) push(60, 'hat', hat.id, hat.img);
  if (weapon) push(65, 'weapon', weapon.id, weapon.img);
  if (acc) push(70, 'accessory', acc.id, acc.img);

  return layers.sort((a, b) => a.z - b.z);
}

export function myAvatar() {
  const s = loadState();
  return normalizeAvatar(s.players && s.players.avatar);
}

export function ownedWardrobe() {
  const s = loadState();
  return migrateWardrobeV1ToV2(s.players && s.players.wardrobe);
}

function addOwnedPart(partId) {
  update((s) => {
    const w = migrateWardrobeV1ToV2(s.players && s.players.wardrobe);
    if (!w.parts.includes(partId)) w.parts.push(partId);
    s.players = { ...s.players, wardrobe: w };
    return s;
  });
  pushWardrobeCloud().catch(() => {});
}

/** 구매한 아바타 파츠를 Firebase(mind_arena/leaderboard/__wardrobe/{pid})에 백업·병합 */
export async function syncWardrobeCloud() {
  const pid = playerId();
  if (!pid) return ownedWardrobe();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/leaderboard/__wardrobe/${pid}`);
    const snap = await dbApi.get(ref);
    const cloud = (snap.exists() && snap.val()) || {};
    const local = ownedWardrobe();
    const merged = migrateWardrobeV1ToV2({
      portraits: [...(local.portraits || []), ...(Array.isArray(cloud.portraits) ? cloud.portraits : [])],
      outfits: [...(local.outfits || []), ...(Array.isArray(cloud.outfits) ? cloud.outfits : [])],
      parts: [...(local.parts || []), ...(Array.isArray(cloud.parts) ? cloud.parts : [])],
    });
    update((s) => {
      s.players = { ...s.players, wardrobe: merged };
      return s;
    });
    const cloudParts = Array.isArray(cloud.parts) ? cloud.parts : [];
    if (
      merged.parts.length !== cloudParts.length
      || merged.portraits.length !== (cloud.portraits || []).length
      || merged.outfits.length !== (cloud.outfits || []).length
    ) {
      await dbApi.set(ref, {
        portraits: merged.portraits,
        outfits: merged.outfits,
        parts: merged.parts,
        updatedAt: serverNow(),
      }).catch(() => {});
    }
    return merged;
  } catch {
    return ownedWardrobe();
  }
}

async function pushWardrobeCloud() {
  const pid = playerId();
  if (!pid) return;
  try {
    const { db, dbApi } = await ensureFirebase();
    const cur = ownedWardrobe();
    await dbApi.set(dbApi.ref(db, `mind_arena/leaderboard/__wardrobe/${pid}`), {
      portraits: cur.portraits,
      outfits: cur.outfits,
      parts: cur.parts,
      updatedAt: serverNow(),
    });
  } catch { /* noop */ }
}

/** 파츠 보유·해금 상태 및 달성률 계산 */
export function evaluateItemStatus(item) {
  if (!item || item.kind === 'free') {
    return { unlocked: true, owned: true, kind: 'free', progressText: '무료 기본', pct: 100 };
  }
  const owned = ownedWardrobe().parts.includes(item.id);
  if (item.kind === 'shop') {
    return {
      unlocked: owned,
      owned,
      kind: 'shop',
      price: item.price || 0,
      progressText: owned ? '보유 중' : `${formatCoins(item.price || 0)} 구매`,
      pct: owned ? 100 : 0,
    };
  }
  // limited (시즌 · 특정 게임 한정판)
  const u = item.unlock || {};
  let cur = 0;
  const target = Math.max(1, Number(u.target) || 1);
  if (u.type === 'season_peak') {
    const ms = cachedMySeason();
    cur = Math.max(Number(ms.peak) || 0, Number(ms.points) || 0);
  } else if (u.type === 'game_wins') {
    const sum = summarize();
    const byG = sum.byGame || {};
    cur = (u.games || []).reduce((acc, gid) => acc + ((byG[gid] && byG[gid].wins) || 0), 0);
  }
  const achieved = owned || cur >= target;
  const pct = Math.min(100, Math.round((cur / target) * 100));
  const progressText = achieved
    ? '한정판 해금 완료!'
    : `${u.label || '업적 달성'} (${cur}/${target})`;
  return { unlocked: achieved, owned: achieved, kind: 'limited', progressText, pct, cur, target, label: u.label || '' };
}

export function saveMyAvatar(av) {
  const clean = normalizeAvatar(av);
  update((s) => {
    s.players = { ...s.players, avatar: clean };
    return s;
  });
  try {
    window.dispatchEvent(new CustomEvent('ma:avatar-change', { detail: clean }));
  } catch { /* noop */ }
  return clean;
}

export function avatarForBot(key = 'cautious') {
  return normalizeAvatar(AI_AVATARS[key] || AI_AVATARS.cautious);
}

/* ---------- 렌더러: 48px 이하 상반신 뱃지 vs 전신 SD 레이어 합성 (§11.3, §11.7) ---------- */

function frameOverlaySvg(frame, ring, auraBadgeSvg) {
  let stroke = `<circle cx="32" cy="32" r="30" fill="none" stroke="${ring}" stroke-width="2.6"/>`;
  if (frame === 'hex') {
    stroke = `<polygon points="32,2.5 58,17.2 58,46.8 32,61.5 6,46.8 6,17.2" fill="none" stroke="${ring}" stroke-width="2.6" stroke-linejoin="round"/>`;
  } else if (frame === 'diamond') {
    stroke = `<polygon points="32,2.5 61.5,32 32,61.5 2.5,32" fill="none" stroke="${ring}" stroke-width="2.6" stroke-linejoin="round"/>`;
  } else if (frame === 'shield') {
    stroke = `<path d="M32 3.5l24.5 8v17.5c0 16-10 26.5-24.5 31.5C17.5 55.5 7.5 45 7.5 29V11.5z" fill="none" stroke="${ring}" stroke-width="2.6" stroke-linejoin="round"/>`;
  } else if (frame === 'double') {
    stroke = `<circle cx="32" cy="32" r="30" fill="none" stroke="${ring}" stroke-width="2.2"/><circle cx="32" cy="32" r="25.5" fill="none" stroke="${ring}" stroke-width="1" stroke-dasharray="3 3" opacity=".8"/>`;
  } else if (frame === 'crown') {
    stroke = `<circle cx="32" cy="32" r="30" fill="none" stroke="${ring}" stroke-width="2.6"/><path d="M18 10l6 4 8-7 8 7 6-4" fill="none" stroke="#f6e1a4" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  return `<svg class="av2-frame-svg" viewBox="0 0 64 64" aria-hidden="true">${stroke}${auraBadgeSvg || ''}</svg>`;
}

/**
 * 48px 이하 작은 프로필 슬롯용: 실제 v2 SD 캐릭터 상반신(얼굴·헤어·모자·칼라)을
 * 프레임 뱃지 안에 선명하게 크롭해 렌더링
 */
export function renderAvatarBadge(raw, { size = 40, cls = '' } = {}) {
  const av = normalizeAvatar(raw);
  const bg = AVATAR_BGS.find((x) => x.id === av.bg) || AVATAR_BGS[0];
  const aura = AVATAR_AURAS.find((x) => x.id === av.aura) || AVATAR_AURAS[0];
  const layers = avatarLayerList(av).filter((l) => l.slot !== 'shoes' && l.slot !== 'bottom');

  return `<span class="ma-avatar av2-badge frame-${av.frame} ${cls}" style="--av-size:${size}px;--av-a:${bg.a};--av-b:${bg.b};--av-ring:${bg.ring}" aria-hidden="true">
    <span class="av2-badge-clip">
      <span class="av2-badge-stack">
        ${layers.map((l) => `<img class="av-layer" src="${l.src}" data-z="${l.z}" alt="" draggable="false" onerror="this.style.display='none'">`).join('')}
      </span>
    </span>
    ${frameOverlaySvg(av.frame, bg.ring, aura.badgeSvg)}
  </span>`;
}

/**
 * 전신 SD 2.5D 아바타 렌더러 (기존 시그니처 완전 호환)
 * · size <= 48 && !full → 작은 프로필 뱃지(renderAvatarBadge)
 * · size > 48 || full   → 2:3 비율 전신 SD 레이어 합성
 */
export function renderAvatarSVG(raw, { size = 40, height = 0, cls = '', full = false } = {}) {
  if (!full && !height && size <= 48) {
    return renderAvatarBadge(raw, { size, cls });
  }
  const av = normalizeAvatar(raw);
  const bg = AVATAR_BGS.find((x) => x.id === av.bg) || AVATAR_BGS[0];
  const aura = AVATAR_AURAS.find((x) => x.id === av.aura) || AVATAR_AURAS[0];
  const layers = avatarLayerList(av);
  const h = height > 0 ? Math.round(height) : Math.round(size * 1.5);
  const w = height > 0 ? Math.round((height * 2) / 3) : Math.round(size);

  return `<span class="ma-avatar av2 ${cls}" style="--av-w:${w}px;--av-h:${h}px;--av-a:${bg.a};--av-b:${bg.b};--av-ring:${bg.ring}" aria-hidden="true">
    <span class="av2-bg"></span>
    ${aura.backSvg ? `<svg class="av-layer av2-aura" data-z="5" viewBox="0 0 512 768" aria-hidden="true">${aura.backSvg}</svg>` : ''}
    ${layers.map((l) => `<img class="av-layer" src="${l.src}" data-z="${l.z}" alt="" draggable="false" onerror="this.style.display='none'">`).join('')}
    ${aura.frontSvg ? `<svg class="av-layer av2-aura" data-z="75" viewBox="0 0 512 768" aria-hidden="true">${aura.frontSvg}</svg>` : ''}
  </span>`;
}

/* ---------- 4탭 전신 SD 의상실 모달 (§11.9) ---------- */

const CHARACTER_SLOTS = AVATAR2_SLOTS.filter((s) => s.group === 'character');
const OUTFIT_SLOTS = AVATAR2_SLOTS.filter((s) => s.group === 'outfit');

function lockedPartsInDraft(draft) {
  const list = [];
  for (const sl of AVATAR2_SLOTS) {
    const pid = draft[sl.id];
    const part = partById(pid);
    if (!part) continue;
    const st = evaluateItemStatus(part);
    if (!st.unlocked) list.push({ slot: sl, part, status: st });
  }
  return list;
}

function renderPartThumb(part) {
  const slotCls = `slot-${part.slot}`;
  return `<div class="av2-thumb ${slotCls}">
    ${part.backImg ? `<img class="av2-thumb-img is-back" src="${part.backImg}" alt="" draggable="false" onerror="this.style.display='none'">` : ''}
    <img class="av2-thumb-img" src="${part.img}" alt="" draggable="false" onerror="this.style.display='none'">
  </div>`;
}

export function openAvatarModal({ onSave } = {}) {
  let draft = myAvatar();
  let tab = 'outfit'; // 'character' | 'outfit' | 'style' | 'collection'
  let charSlot = 'hair';
  let outfitSlot = 'top';
  let wallet = cachedWallet();
  let busy = false;
  let inlineAlert = '';

  const api = openModal({
    kicker: 'SD 2.5D AVATAR STUDIO',
    title: '전신 아바타 · 의상실',
    body: `<div class="av-studio av2-studio" id="av-studio-root"></div>`,
    foot: `
      <button class="btn btn-ghost" data-act="rand" type="button">🎲 랜덤</button>
      <button class="btn btn-gold" data-act="save" type="button">장착 · 저장</button>`,
  });

  const host = api.body.querySelector('#av-studio-root');
  Promise.all([loadWallet(), syncWardrobeCloud()]).then(([w]) => {
    wallet = w || wallet;
    if (host.isConnected) paint();
  }).catch(() => {});

  function renderPartCard(part, activeId) {
    const st = evaluateItemStatus(part);
    const isAct = activeId === part.id;
    const badgeCls = part.kind === 'limited' ? 'is-lim' : part.kind === 'shop' ? 'is-shop' : 'is-free';
    const tagText = st.unlocked ? (part.kind === 'free' ? '기본' : '보유') : part.badge;
    return `<button type="button" class="av-card av2-part-card ${isAct ? 'is-active' : ''} ${st.unlocked ? '' : 'is-locked'}"
      data-pick-slot="${part.slot}" data-pick-id="${part.id}">
      <div class="av-card-thumb">
        ${renderPartThumb(part)}
        ${!st.unlocked ? `<span class="av-lock-ico" aria-hidden="true">🔒</span>` : ''}
      </div>
      <span class="av-card-name">${esc(part.name)}</span>
      <span class="av-card-tag ${badgeCls}">${esc(tagText)}</span>
    </button>`;
  }

  function renderNoneCard(sl, activeId) {
    const isAct = activeId === sl.noneId;
    return `<button type="button" class="av-card av2-part-card ${isAct ? 'is-active' : ''}"
      data-pick-slot="${sl.id}" data-pick-id="${sl.noneId}">
      <div class="av-card-thumb">
        <div class="av2-thumb is-none"><span>✕</span></div>
      </div>
      <span class="av-card-name">${esc(sl.noneName || '해제')}</span>
      <span class="av-card-tag is-free">기본</span>
    </button>`;
  }

  function renderSlotSection(slots, activeSlotId) {
    const sl = slotMeta(activeSlotId);
    const items = PARTS_BY_SLOT[sl.id] || [];
    const activeVal = draft[sl.id];
    const chips = slots.map((s) => {
      const curPart = partById(draft[s.id]);
      const locked = curPart && !evaluateItemStatus(curPart).unlocked;
      return `<button type="button" class="av2-slot-chip ${s.id === activeSlotId ? 'is-active' : ''} ${locked ? 'has-lock' : ''}"
        data-slot-chip="${s.id}">${esc(s.name)}${locked ? '🔒' : ''}</button>`;
    }).join('');

    return `
      <div class="av2-slot-chips" role="tablist">${chips}</div>
      <div class="av-card-grid av2-part-grid">
        ${sl.optional ? renderNoneCard(sl, activeVal) : ''}
        ${items.map((p) => renderPartCard(p, activeVal)).join('')}
      </div>`;
  }

  function paint() {
    const lockedList = lockedPartsInDraft(draft);
    // 현재 열려 있는 탭/슬롯에서 선택한 잠긴 파츠를 우선 표시
    const focusSlot = tab === 'character' ? charSlot : tab === 'outfit' ? outfitSlot : '';
    const locked = lockedList.find((x) => x.slot.id === focusSlot) || lockedList[0] || null;

    let lockBar = '';
    if (locked) {
      const extraCnt = lockedList.length > 1 ? ` (미보유 ${lockedList.length}종)` : '';
      if (locked.status.kind === 'shop') {
        const coins = Number(wallet.coins) || 0;
        const need = locked.status.price;
        const canAfford = coins >= need;
        const deficit = Math.max(0, need - coins);
        lockBar = `<div class="av-lock-bar is-shop">
          <div class="alb-info">
            <b>🔒 ${esc(locked.part.name)} <small>${esc(locked.slot.name)}${extraCnt}</small></b>
            <span>${canAfford
              ? `아레나 코인 <b>${formatCoins(need)}</b>로 영구 해금 (랭킹 포인트 변동 없음)`
              : `<em class="alb-short">코인 ${formatCoins(deficit)} 부족</em> · 일일 미션·출석·시즌 패스로 획득`}</span>
          </div>
          <button type="button" class="btn btn-gold btn-sm" data-buy-part="${locked.part.id}" ${busy ? 'disabled' : ''}>
            ${canAfford ? `🪙 ${formatCoins(need)} 구매` : '코인 부족'}
          </button>
        </div>`;
      } else {
        lockBar = `<div class="av-lock-bar is-lim">
          <div class="alb-info">
            <b>🏆 ${esc(locked.part.name)} (한정판${extraCnt})</b>
            <span>${esc(locked.status.progressText)}</span>
            <div class="alb-track"><i style="width:${locked.status.pct}%"></i></div>
          </div>
        </div>`;
      }
    }

    const alertBar = inlineAlert
      ? `<div class="av2-inline-warn" role="status">${esc(inlineAlert)}</div>`
      : '';

    let tabBody = '';
    if (tab === 'character') {
      tabBody = renderSlotSection(CHARACTER_SLOTS, charSlot);
    } else if (tab === 'outfit') {
      tabBody = renderSlotSection(OUTFIT_SLOTS, outfitSlot);
    } else if (tab === 'style') {
      tabBody = `
        <div class="av-sec-k">프로필 뱃지 프레임</div>
        <div class="av-grid cols-3">
          ${AVATAR_FRAMES.map((f) => `
            <button type="button" class="av-pill ${draft.frame === f.id ? 'is-active' : ''}" data-k="frame" data-v="${f.id}">${esc(f.name)}</button>`).join('')}
        </div>
        <div class="av-sec-k">스튜디오 배경 · 링 테마</div>
        <div class="av-grid cols-4">
          ${AVATAR_BGS.map((b) => `
            <button type="button" class="av-pill ${draft.bg === b.id ? 'is-active' : ''}" data-k="bg" data-v="${b.id}">
              <i class="av-dot" style="background:${b.ring}"></i>${esc(b.name)}
            </button>`).join('')}
        </div>
        <div class="av-sec-k">오라 이펙트</div>
        <div class="av-grid cols-3">
          ${AVATAR_AURAS.map((a) => `
            <button type="button" class="av-pill ${draft.aura === a.id ? 'is-active' : ''}" data-k="aura" data-v="${a.id}">${esc(a.name)}</button>`).join('')}
        </div>`;
    } else {
      const unlockedCnt = AVATAR2_PARTS.filter((p) => evaluateItemStatus(p).unlocked).length;
      const limitedParts = AVATAR2_PARTS.filter((p) => p.kind === 'limited');
      const shopOwned = AVATAR2_PARTS.filter((p) => p.kind === 'shop' && evaluateItemStatus(p).unlocked);
      tabBody = `
        <div class="av2-col-summary">
          <div>
            <b>보유 파츠 ${unlockedCnt} / ${AVATAR2_PARTS.length}종</b>
            <span>기본 15 · 상점 보유 ${shopOwned.length}/13 · 한정판 해금 ${limitedParts.filter((p) => evaluateItemStatus(p).unlocked).length}/5</span>
          </div>
          <span class="av2-col-pct">${Math.round((unlockedCnt / AVATAR2_PARTS.length) * 100)}%</span>
        </div>
        <div class="av-sec-k">시즌 · 특정 게임 한정판 해금 현황</div>
        <div class="av2-lim-list">
          ${limitedParts.map((p) => {
            const st = evaluateItemStatus(p);
            const sl = slotMeta(p.slot);
            const eq = draft[p.slot] === p.id;
            return `<div class="av2-lim-row ${st.unlocked ? 'is-open' : ''}">
              ${renderPartThumb(p)}
              <div class="av2-lim-info">
                <b>${esc(p.name)} <small>${esc(sl.name)}</small></b>
                <span>${esc(st.progressText)}</span>
                <div class="alb-track"><i style="width:${st.pct}%"></i></div>
              </div>
              <button type="button" class="btn ${eq ? 'btn-ghost' : 'btn-gold'} btn-sm" data-pick-slot="${p.slot}" data-pick-id="${p.id}">
                ${eq ? '착용 중' : (st.unlocked ? '착용' : '미리보기')}
              </button>
            </div>`;
          }).join('')}
        </div>`;
    }

    host.innerHTML = `
      <div class="av2-stage">
        <div class="av-cur-pills">
          <div class="av-wallet-bar"><span>🪙 코인</span><b id="av-coin-val">${formatCoins(wallet.coins)}</b></div>
          <div class="av-wallet-bar is-gem"><span>💎 젬</span><b>${formatGems(wallet.gems)}</b></div>
        </div>
        <div class="av2-stage-row">
          <div class="av2-stage-main">
            ${renderAvatarSVG(draft, { height: 220, full: true, cls: 'av2-stage-char' })}
          </div>
          <div class="av2-stage-side">
            ${renderAvatarBadge(draft, { size: 46, cls: 'av2-mini-badge' })}
            <span class="av2-mini-cap">프로필 뱃지</span>
          </div>
        </div>
        <div class="av-cur-label"><b>${esc(avatarComboLabel(draft))}</b></div>
        <span class="av-preview-note">파츠는 아레나 코인(C)으로 구매하며, 랭킹 포인트(P)는 차감되지 않습니다</span>
      </div>
      ${lockBar}
      ${alertBar}
      <div class="av-tabs av2-tabs" role="tablist">
        <button type="button" data-avtab="character" class="${tab === 'character' ? 'is-active' : ''}">캐릭터</button>
        <button type="button" data-avtab="outfit" class="${tab === 'outfit' ? 'is-active' : ''}">의상</button>
        <button type="button" data-avtab="style" class="${tab === 'style' ? 'is-active' : ''}">프레임·배경</button>
        <button type="button" data-avtab="collection" class="${tab === 'collection' ? 'is-active' : ''}">보유·해금</button>
      </div>
      ${tabBody}
    `;
  }

  host.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-avtab]');
    if (tabBtn) {
      sfx.tap();
      tab = tabBtn.dataset.avtab;
      inlineAlert = '';
      paint();
      return;
    }
    const chipBtn = e.target.closest('[data-slot-chip]');
    if (chipBtn) {
      sfx.tap();
      if (tab === 'character') charSlot = chipBtn.dataset.slotChip;
      else outfitSlot = chipBtn.dataset.slotChip;
      inlineAlert = '';
      paint();
      return;
    }
    const buyBtn = e.target.closest('[data-buy-part]');
    if (buyBtn && !busy) {
      const id = buyBtn.dataset.buyPart;
      const part = partById(id);
      if (!part || part.kind !== 'shop') return;
      const coins = Number(wallet.coins) || 0;
      if (coins < part.price) {
        sfx.lose();
        const deficit = part.price - coins;
        inlineAlert = `🪙 ${part.name} 구매에 코인이 ${formatCoins(deficit)} 부족합니다. 일일 미션·출석·시즌 패스에서 코인을 모아보세요.`;
        toast(`코인이 ${formatCoins(deficit)} 부족합니다`, 2000);
        paint();
        return;
      }
      busy = true;
      inlineAlert = '';
      paint();
      const res = await spendCoins(part.price, `avatar2_part_${id}`);
      wallet = res.wallet || wallet;
      busy = false;
      if (!res.ok) {
        sfx.lose();
        inlineAlert = '코인이 부족해 구매하지 못했습니다. 잔액을 확인해 주세요.';
        paint();
        return;
      }
      addOwnedPart(id);
      sfx.win();
      inlineAlert = '';
      toast(`✨ ${part.name} 구매 완료! (-${formatCoins(part.price)})`, 2200);
      paint();
      return;
    }
    const pickBtn = e.target.closest('[data-pick-slot]');
    if (pickBtn) {
      sfx.tap();
      const sl = pickBtn.dataset.pickSlot;
      const id = pickBtn.dataset.pickId;
      draft = { ...draft, [sl]: id };
      inlineAlert = '';
      paint();
      return;
    }
    const btn = e.target.closest('[data-k]');
    if (btn) {
      sfx.tap();
      draft = { ...draft, [btn.dataset.k]: btn.dataset.v };
      inlineAlert = '';
      paint();
    }
  });

  api.foot.querySelector('[data-act="rand"]').addEventListener('click', () => {
    sfx.flip();
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const next = { ...draft, version: 2 };
    for (const sl of AVATAR2_SLOTS) {
      const unlocked = (PARTS_BY_SLOT[sl.id] || []).filter((p) => evaluateItemStatus(p).unlocked).map((p) => p.id);
      if (sl.optional) unlocked.push(sl.noneId);
      if (unlocked.length) next[sl.id] = pick(unlocked);
    }
    next.bg = pick(AVATAR_BGS).id;
    next.frame = pick(AVATAR_FRAMES).id;
    next.aura = pick(AVATAR_AURAS).id;
    draft = normalizeAvatar(next);
    inlineAlert = '';
    paint();
  });

  api.foot.querySelector('[data-act="save"]').addEventListener('click', () => {
    const lockedList = lockedPartsInDraft(draft);
    if (lockedList.length > 0) {
      const first = lockedList[0];
      sfx.tap();
      inlineAlert = first.status.kind === 'shop'
        ? `🔒 먼저 "${first.part.name}"(${first.slot.name})을(를) 구매하거나 보유 중인 파츠로 변경해 주세요.`
        : `🏆 "${first.part.name}"은(는) ${first.status.progressText} 조건 달성 후 장착할 수 있습니다.`;
      tab = first.slot.group === 'character' ? 'character' : 'outfit';
      if (tab === 'character') charSlot = first.slot.id;
      else outfitSlot = first.slot.id;
      paint();
      return;
    }
    const saved = saveMyAvatar(draft);
    sfx.point();
    toast('전신 SD 아바타를 장착했습니다!', 1600);
    api.close();
    if (onSave) onSave(saved);
  });

  paint();
}
