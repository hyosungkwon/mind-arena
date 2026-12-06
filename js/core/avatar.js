/* ==========================================================================
   core/avatar.js — MIND ARENA 아바타 v3 · 「풀세트 스킨 + 모자」 PNG (v4.7.1)
   · ROADMAP.md §11.12 사양 구현:
     - assets/avatar/ 의 512×512 투명 PNG 14장(스킨 10 · 모자 4)만 사용한다
     - 스킨 <img> 1장 + 모자 <img> 1장을 겹치고, 스킨별 보정값(HAT_FIT)으로 모자 위치를 다듬는다
     - 48px 이하 작은 자리는 같은 PNG를 머리 크롭한 원형 뱃지로 폴백
     - 4탭 의상실 (스킨 / 모자 / 프레임·배경 / 보유·해금) + 240px 스테이지
     - v2 11슬롯 아바타·보유 파츠는 지우지 않고 스킨·모자로 매핑 (보유 손실 0)
   · 캐릭터 그림을 SVG·캔버스로 그리지 않는다 (AGENTS.md §3.6).
     SVG는 프레임 링·오라 장식만 담당한다.
   ========================================================================== */

import { loadState, update } from './store.js';
import { summarize } from './stats.js';
import { openModal, esc, toast } from './ui.js';
import { sfx } from './sfx.js';
import { cachedWallet, loadWallet, spendCoins, spendGems, formatCoins, formatGems } from './wallet.js';
import { cachedMySeason, cachedSeason, daysLeftLabel, highestArchivedSeasonPeak } from './season.js';
import { ensureFirebase, playerId, serverNow } from './net.js';
import { migrateWardrobeV1ToV2 } from './avatar2-parts.js';
import {
  SKINS,
  HATS,
  SKINS_BY_ID,
  HATS_BY_ID,
  SKIN_ITEMS,
  HAT_ITEMS,
  DEFAULT_LOOK,
  FACE_CROP,
  TORSO_CROP,
  normalizeLook,
  deriveOwnedLooks,
  lookItemByKind,
  lookComboText,
  hatFitStyle,
} from './avatar-skins.js';

export {
  SKINS,
  HATS,
  SKIN_ITEMS,
  HAT_ITEMS,
  DEFAULT_LOOK,
  SKINS_BY_ID,
  HATS_BY_ID,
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

/** 오라 — 캐릭터가 아니라 뱃지·스테이지 장식 장식물이다 */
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

export const DEFAULT_AVATAR = DEFAULT_LOOK;

/** AI 상대 룩 — 전부 실제 PNG 스킨·모자 조합 */
export const AI_AVATARS = {
  cautious: { skin: 'dopo', hat: 'none', bg: 'cyan', frame: 'hex', aura: 'sparkle' },
  aggressive: { skin: 'dragon', hat: 'crown', bg: 'crimson', frame: 'diamond', aura: 'flame' },
  bluffer: { skin: 'tuxedo', hat: 'beret', bg: 'violet', frame: 'shield', aura: 'bolt' },
  botB: { skin: 'tuxedo', hat: 'headphones', bg: 'cyan', frame: 'ring', aura: 'bolt' },
  botC: { skin: 'dopo', hat: 'wizard', bg: 'violet', frame: 'hex', aura: 'stars' },
  botD: { skin: 'dragon', hat: 'crown', bg: 'crimson', frame: 'double', aura: 'flame' },
  botE: { skin: 'dobok', hat: 'none', bg: 'emerald', frame: 'shield', aura: 'none' },
  botF: { skin: 'detective', hat: 'beret', bg: 'sunset', frame: 'double', aura: 'sparkle' },
};

function bgOf(look) {
  return AVATAR_BGS.find((x) => x.id === look.bg) || AVATAR_BGS[0];
}

function auraOf(look) {
  return AVATAR_AURAS.find((x) => x.id === look.aura) || AVATAR_AURAS[0];
}

function skinOf(look) {
  return SKINS_BY_ID[look.skin] || SKINS_BY_ID[DEFAULT_LOOK.skin];
}

function hatOf(look) {
  return HATS_BY_ID[look.hat] || HATS_BY_ID.none;
}

export function normalizeAvatar(raw) {
  return normalizeLook(raw);
}

export function avatarComboLabel(raw) {
  const look = normalizeLook(raw);
  return lookComboText(look.skin, look.hat);
}

/** 공유 카드 등에서 그릴 이미지 경로 목록 (아래 → 위 순서) */
export function avatarImageList(raw) {
  const look = normalizeLook(raw);
  const list = [{ slot: 'skin', src: skinOf(look).img }];
  const hat = hatOf(look);
  if (hat.img) list.push({ slot: 'hat', src: hat.img });
  return list;
}

/** 하위 호환: 예전 이름 (파츠 레이어 → 스킨·모자 2장) */
export const avatarLayerList = avatarImageList;

export function myAvatar() {
  const s = loadState();
  return normalizeLook((s.players && s.players.look) || (s.players && s.players.avatar));
}

export function ownedWardrobe() {
  const s = loadState();
  const base = migrateWardrobeV1ToV2(s.players && s.players.wardrobe);
  const own = deriveOwnedLooks(base);
  return {
    portraits: base.portraits,
    outfits: base.outfits,
    parts: base.parts,
    skins: Array.from(own.skins).filter((id) => id !== DEFAULT_LOOK.skin),
    hats: Array.from(own.hats).filter((id) => id !== 'none'),
  };
}

function addOwnedLook(kind, id) {
  update((s) => {
    const w = migrateWardrobeV1ToV2(s.players && s.players.wardrobe);
    const key = kind === 'hat' ? 'hats' : 'skins';
    const arr = Array.isArray(w[key]) ? w[key].slice() : [];
    if (!arr.includes(id)) arr.push(id);
    s.players = { ...s.players, wardrobe: { ...w, [key]: arr } };
    return s;
  });
  pushWardrobeCloud().catch(() => {});
}

/** 구매한 스킨·모자를 Firebase(mind_arena/leaderboard/__wardrobe/{pid})에 백업·병합 */
export async function syncWardrobeCloud() {
  const pid = playerId();
  if (!pid) return ownedWardrobe();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/leaderboard/__wardrobe/${pid}`);
    const snap = await dbApi.get(ref);
    const cloud = (snap.exists() && snap.val()) || {};
    const local = ownedWardrobe();
    const unionArr = (a, b) => Array.from(new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]));
    update((s) => {
      s.players = {
        ...s.players,
        wardrobe: migrateWardrobeV1ToV2({
          portraits: unionArr(local.portraits, cloud.portraits),
          outfits: unionArr(local.outfits, cloud.outfits),
          parts: unionArr(local.parts, cloud.parts),
          skins: unionArr(local.skins, cloud.skins),
          hats: unionArr(local.hats, cloud.hats),
        }),
      };
      return s;
    });
    const merged = ownedWardrobe();
    if (
      merged.parts.length !== (Array.isArray(cloud.parts) ? cloud.parts.length : 0)
      || merged.skins.length !== (Array.isArray(cloud.skins) ? cloud.skins.length : 0)
      || merged.hats.length !== (Array.isArray(cloud.hats) ? cloud.hats.length : 0)
    ) {
      await dbApi.set(ref, {
        portraits: merged.portraits,
        outfits: merged.outfits,
        parts: merged.parts,
        skins: merged.skins,
        hats: merged.hats,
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
      skins: cur.skins,
      hats: cur.hats,
      updatedAt: serverNow(),
    });
  } catch { /* noop */ }
}

/** 스킨·모자 보유·해금 상태 (기존 evaluateItemStatus 규칙 그대로) */
export function evaluateLookStatus(item) {
  if (!item || item.kind === 'free') {
    return { unlocked: true, owned: true, kind: 'free', progressText: '무료 기본', pct: 100 };
  }
  const kind = item.img && item.img.indexOf('/hats/') >= 0 ? 'hat' : 'skin';
  const own = deriveOwnedLooks(ownedWardrobe());
  const owned = kind === 'hat' ? own.hats.has(item.id) : own.skins.has(item.id);
  if (item.kind === 'shop') {
    const currency = item.currency === 'gems' ? 'gems' : 'coins';
    const priceLabel = currency === 'gems' ? formatGems(item.price || 0) : formatCoins(item.price || 0);
    return {
      unlocked: owned,
      owned,
      kind: 'shop',
      currency,
      price: item.price || 0,
      seasonOnly: !!item.seasonOnly,
      progressText: owned ? '보유 중' : `${priceLabel} 구매`,
      pct: owned ? 100 : 0,
    };
  }
  // limited — 시즌 피크 · 특정 게임 승수
  const u = item.unlock || {};
  let cur = 0;
  const target = Math.max(1, Number(u.target) || 1);
  if (u.type === 'season_peak') {
    const ms = cachedMySeason();
    cur = Math.max(Number(ms.peak) || 0, Number(ms.points) || 0, highestArchivedSeasonPeak());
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
  return {
    unlocked: achieved,
    owned: achieved,
    kind: 'limited',
    seasonOnly: !!item.seasonOnly,
    progressText,
    pct,
    cur,
    target,
    label: u.label || '',
  };
}

export function saveMyAvatar(raw) {
  const clean = normalizeLook(raw);
  update((s) => {
    s.players = { ...s.players, look: clean };
    return s;
  });
  try {
    window.dispatchEvent(new CustomEvent('ma:avatar-change', { detail: clean }));
  } catch { /* noop */ }
  return clean;
}

export function avatarForBot(key = 'cautious') {
  return normalizeLook(AI_AVATARS[key] || AI_AVATARS.cautious);
}

/* ---------- 렌더러: 스킨 + 모자 PNG 합성 ---------- */

function cropVars(crop) {
  return `--crop-x:${crop.x};--crop-y:${crop.y};--crop-s:${crop.size}`;
}

/** 크롭 영역(512 캔버스 기준)을 박스 대비 %로 환산 */
function cropImgStyle(crop) {
  const scale = (512 / crop.size) * 100;
  return `width:${scale.toFixed(3)}%;left:${(-(crop.x / crop.size) * 100).toFixed(3)}%;top:${(-(crop.y / crop.size) * 100).toFixed(3)}%`;
}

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

/** 스킨 + 모자 두 장을 crop 영역에 맞춰 겹친다 */
function renderLookCrop(raw, { crop = FACE_CROP, skinOverride = '', hatOverride, cls = '' } = {}) {
  const look = normalizeLook(raw);
  const skin = skinOverride ? (SKINS_BY_ID[skinOverride] || skinOf(look)) : skinOf(look);
  const hat = hatOverride === undefined ? hatOf(look) : (HATS_BY_ID[hatOverride] || { id: 'none', img: null });
  const imgStyle = cropImgStyle(crop);
  const hatStyle = hat && hat.img ? `${imgStyle};${hatFitStyle(skin.id, hat.id)}` : '';
  return `<span class="av-crop ${cls}" style="${cropVars(crop)}">
      <img class="av-skin" src="${skin.img}" style="${imgStyle}" alt="" draggable="false" onerror="this.style.display='none'">
      ${hat && hat.img ? `<img class="av-hat" src="${hat.img}" style="${hatStyle}" alt="" draggable="false" onerror="this.style.display='none'">` : ''}
    </span>`;
}

/**
 * 48px 이하 작은 자리용 프로필 뱃지 — 같은 PNG를 머리 크롭해 원형 프레임에 담는다
 */
export function renderAvatarBadge(raw, { size = 40, cls = '' } = {}) {
  const look = normalizeLook(raw);
  const bg = bgOf(look);
  const aura = auraOf(look);
  return `<span class="ma-avatar av2-badge av-png-badge frame-${look.frame} ${cls}" style="--av-size:${size}px;--av-a:${bg.a};--av-b:${bg.b};--av-ring:${bg.ring}" aria-hidden="true">
    <span class="av2-badge-clip">
      ${renderLookCrop(look, { crop: FACE_CROP, cls: 'av-badge-crop' })}
    </span>
    ${frameOverlaySvg(look.frame, bg.ring, aura.badgeSvg)}
  </span>`;
}

/**
 * 아바타 렌더러 (기존 시그니처 호환)
 * · size <= 48 && !full → 작은 프로필 뱃지(renderAvatarBadge)
 * · size > 48 || full   → 512×512 캔버스 그대로의 정사각 스테이지
 */
export function renderAvatarSVG(raw, { size = 40, height = 0, cls = '', full = false } = {}) {
  if (!full && !height && size <= 48) {
    return renderAvatarBadge(raw, { size, cls });
  }
  const look = normalizeLook(raw);
  const bg = bgOf(look);
  const aura = auraOf(look);
  const h = height > 0 ? Math.round(height) : Math.max(49, Math.round(size));
  const w = h;
  const skin = skinOf(look);
  const hat = hatOf(look);

  return `<span class="ma-avatar av2 av-png ${cls}" style="--av-w:${w}px;--av-h:${h}px;--av-a:${bg.a};--av-b:${bg.b};--av-ring:${bg.ring}" aria-hidden="true">
    <span class="av2-bg"></span>
    ${aura.backSvg ? `<svg class="av2-aura is-back" viewBox="0 0 512 768" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${aura.backSvg}</svg>` : ''}
    <span class="av-png-stack">
      <img class="av-skin" src="${skin.img}" alt="" draggable="false" onerror="this.style.display='none'">
      ${hat && hat.img ? `<img class="av-hat" src="${hat.img}" style="${hatFitStyle(skin.id, hat.id)}" alt="" draggable="false" onerror="this.style.display='none'">` : ''}
    </span>
    ${aura.frontSvg ? `<svg class="av2-aura is-front" viewBox="0 0 512 768" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${aura.frontSvg}</svg>` : ''}
  </span>`;
}

/* ---------- 4탭 의상실 모달 (§11.9 → v4.7.0 스킨·모자) ---------- */

function renderItemCard(kind, item, look, { activeId, status, crop, seasonLeft = '' }) {
  const isAct = activeId === item.id;
  const badgeCls = status.unlocked
    ? (item.kind === 'free' ? 'is-free' : 'is-owned')
    : (item.kind === 'limited' ? 'is-lim' : 'is-shop');
  const tagText = status.unlocked ? (item.kind === 'free' ? '기본' : '보유') : item.badge;
  const skinOverride = kind === 'skin' ? item.id : look.skin;
  const hatOverride = kind === 'hat' ? item.id : look.hat;
  const none = kind === 'hat' && item.id === 'none';
  const showCountdown = !!item.seasonOnly && !status.unlocked && seasonLeft;
  return `<button type="button" class="av-card av2-part-card ${isAct ? 'is-active' : ''} ${status.unlocked ? 'is-unlocked' : 'is-locked'}"
    data-pick-kind="${kind}" data-pick-id="${item.id}">
    <div class="av-card-thumb">
      ${renderLookCrop(look, { crop, skinOverride, hatOverride })}
      ${none ? '<span class="av-none-ico" aria-hidden="true">✕</span>' : ''}
      ${!status.unlocked ? '<span class="av-lock-ico" aria-hidden="true">🔒</span>' : ''}
      ${showCountdown ? `<span class="av-season-cd">⏳ ${esc(seasonLeft)}</span>` : ''}
    </div>
    <span class="av-card-name">${esc(item.name)}</span>
    <span class="av-card-tag ${badgeCls}">${esc(tagText)}</span>
  </button>`;
}

export function openAvatarModal({ onSave } = {}) {
  let draft = myAvatar();
  let tab = 'skin'; // 'skin' | 'hat' | 'style' | 'collection'
  let ownFilter = 'all'; // 'all' | 'owned' | 'unowned'
  let wallet = cachedWallet();
  let busy = false;
  let inlineAlert = '';
  let pendingBuy = null; // { kind, id } — 1단계 구매 확인용

  const api = openModal({
    kicker: 'SD AVATAR STUDIO',
    title: '아바타 · 의상실',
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

  function lockedInDraft() {
    const list = [];
    for (const kind of ['skin', 'hat']) {
      const item = lookItemByKind(kind, draft[kind]);
      if (!item) continue;
      const st = evaluateLookStatus(item);
      if (!st.unlocked) list.push({ kind, item, status: st });
    }
    return list;
  }

  function renderLockBar(lockedList, seasonLeft) {
    const focusKind = tab === 'hat' ? 'hat' : 'skin';
    const locked = lockedList.find((x) => x.kind === focusKind) || lockedList[0] || null;
    if (!locked) return '';
    const extraCnt = lockedList.length > 1 ? ` (미보유 ${lockedList.length}종)` : '';
    if (locked.status.kind === 'shop') {
      const isGem = locked.status.currency === 'gems';
      const bal = isGem ? (Number(wallet.gems) || 0) : (Number(wallet.coins) || 0);
      const need = locked.status.price;
      const canAfford = bal >= need;
      const deficit = Math.max(0, need - bal);
      const priceFmt = isGem ? formatGems(need) : formatCoins(need);
      const curName = isGem ? '젬' : '코인';
      const curIco = isGem ? '💎' : '🪙';
      const remainFmt = isGem ? formatGems(Math.max(0, bal - need)) : formatCoins(Math.max(0, bal - need));
      const isConfirming = !!(pendingBuy && pendingBuy.kind === locked.kind && pendingBuy.id === locked.item.id);

      if (isConfirming && canAfford) {
        return `<div class="av-lock-bar is-confirm" role="region" aria-label="구매 확인">
          <div class="alb-info">
            <b>⚠️ ${esc(locked.item.name)} 구매 확인</b>
            <span><b>${priceFmt}</b>을(를) 사용해 영구 해금합니다 (구매 후 잔액 ${remainFmt} · 되돌릴 수 없음)</span>
          </div>
          <div class="alb-confirm-btns">
            <button type="button" class="btn btn-ghost btn-sm" data-buy-cancel="1" ${busy ? 'disabled' : ''}>취소</button>
            <button type="button" class="btn btn-gold btn-sm" data-buy-confirm="1" ${busy ? 'disabled' : ''}>${curIco} ${priceFmt} 확정</button>
          </div>
        </div>`;
      }

      return `<div class="av-lock-bar is-shop">
        <div class="alb-info">
          <b>🔒 ${esc(locked.item.name)} <small>${locked.kind === 'hat' ? '모자' : '스킨'}${extraCnt}${locked.item.seasonOnly && seasonLeft ? ` · ⏳ ${esc(seasonLeft)}` : ''}</small></b>
          <span>${canAfford
            ? `${isGem ? '스타 젬' : '아레나 코인'} <b>${priceFmt}</b>로 영구 해금 (랭킹 포인트 변동 없음)`
            : `<em class="alb-short">${curName} ${isGem ? formatGems(deficit) : formatCoins(deficit)} 부족</em> · 일일 미션·출석·시즌 패스로 획득`}</span>
        </div>
        <button type="button" class="btn btn-gold btn-sm" data-buy-kind="${locked.kind}" data-buy-id="${locked.item.id}" ${busy ? 'disabled' : ''}>
          ${canAfford ? `${curIco} ${priceFmt} 구매` : `${curName} 부족`}
        </button>
      </div>`;
    }
    return `<div class="av-lock-bar is-lim">
      <div class="alb-info">
        <b>🏆 ${esc(locked.item.name)} (한정판${extraCnt}${locked.item.seasonOnly && seasonLeft ? ` · ⏳ ${esc(seasonLeft)}` : ''})</b>
        <span>${esc(locked.status.progressText)}</span>
        <div class="alb-track"><i style="width:${locked.status.pct}%"></i></div>
      </div>
    </div>`;
  }

  function renderStyleTab() {
    return `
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
  }

  function renderCollectionTab(seasonLeft) {
    const ownedSkins = SKIN_ITEMS.filter((s) => evaluateLookStatus(s).unlocked).length;
    const ownedHats = HAT_ITEMS.filter((h) => evaluateLookStatus(h).unlocked).length;
    const total = SKIN_ITEMS.length + HAT_ITEMS.length;
    const lim = [...SKIN_ITEMS, ...HAT_ITEMS].filter((x) => x.kind === 'limited' || x.seasonOnly);
    const legacyParts = ownedWardrobe().parts.length;
    return `
      <div class="av2-col-summary">
        <div>
          <b>보유 ${ownedSkins + ownedHats} / ${total}종</b>
          <span>스킨 ${ownedSkins}/${SKIN_ITEMS.length} · 모자 ${ownedHats}/${HAT_ITEMS.length}</span>
        </div>
        <span class="av2-col-pct">${Math.round(((ownedSkins + ownedHats) / total) * 100)}%</span>
      </div>
      <div class="av-sec-k">한정판 · 시즌 한정 해금 현황</div>
      <div class="av2-lim-list">
        ${lim.map((item) => {
          const st = evaluateLookStatus(item);
          const kind = item.img && item.img.indexOf('/hats/') >= 0 ? 'hat' : 'skin';
          const eq = draft[kind] === item.id;
          return `<div class="av2-lim-row ${st.unlocked ? 'is-open' : ''}">
            ${renderLookCrop(draft, {
              crop: kind === 'hat' ? FACE_CROP : TORSO_CROP,
              skinOverride: kind === 'skin' ? item.id : draft.skin,
              hatOverride: kind === 'hat' ? item.id : draft.hat,
              cls: 'av2-lim-thumb',
            })}
            <div class="av2-lim-info">
              <b>${esc(item.name)} <small>${kind === 'hat' ? '모자' : '스킨'}${item.seasonOnly && !st.unlocked && seasonLeft ? ` · ⏳ ${esc(seasonLeft)}` : ''}</small></b>
              <span>${esc(st.progressText)}</span>
              <div class="alb-track"><i style="width:${st.pct}%"></i></div>
            </div>
            <button type="button" class="btn ${eq ? 'btn-ghost' : 'btn-gold'} btn-sm" data-pick-kind="${kind}" data-pick-id="${item.id}">
              ${eq ? '착용 중' : (st.unlocked ? '착용' : '미리보기')}
            </button>
          </div>`;
        }).join('')}
      </div>
      ${legacyParts ? `<div class="av2-legacy-note">이전 의상실 파츠 <b>${legacyParts}종</b>이 그대로 보관되어 있습니다. v4.7.0부터는 스킨·모자로 한 번에 갈아입습니다.</div>` : ''}
      <div class="av2-legacy-note is-dim">산 스킨·모자는 계정에 백업되고, 해금 조건은 <b>시즌 피크</b>와 <b>기억 계열 승수</b>를 그대로 씁니다.</div>`;
  }

  function renderFilterRow(items) {
    const ownedCnt = items.filter((x) => evaluateLookStatus(x).unlocked).length;
    const unownedCnt = items.length - ownedCnt;
    return `<div class="av-own-filter" role="tablist" aria-label="보유 필터">
      <button type="button" data-avflt="all" class="${ownFilter === 'all' ? 'is-active' : ''}">전체 (${items.length})</button>
      <button type="button" data-avflt="owned" class="${ownFilter === 'owned' ? 'is-active' : ''}">보유 (${ownedCnt})</button>
      <button type="button" data-avflt="unowned" class="${ownFilter === 'unowned' ? 'is-active' : ''}">미보유 (${unownedCnt})</button>
    </div>`;
  }

  function applyOwnFilter(items) {
    if (ownFilter === 'owned') return items.filter((x) => evaluateLookStatus(x).unlocked);
    if (ownFilter === 'unowned') return items.filter((x) => !evaluateLookStatus(x).unlocked);
    return items;
  }

  function paint() {
    const seasonLeft = daysLeftLabel(cachedSeason());
    const lockedList = lockedInDraft();
    const alertBar = inlineAlert
      ? `<div class="av2-inline-warn" role="status">${esc(inlineAlert)}</div>`
      : '';

    let tabBody = '';
    if (tab === 'skin') {
      const shown = applyOwnFilter(SKIN_ITEMS);
      tabBody = `${renderFilterRow(SKIN_ITEMS)}${shown.length
        ? `<div class="av-card-grid av2-part-grid">
          ${shown.map((item) => renderItemCard('skin', item, draft, {
            activeId: draft.skin,
            status: evaluateLookStatus(item),
            crop: TORSO_CROP,
            seasonLeft,
          })).join('')}
        </div>`
        : `<div class="av-empty-flt">해당 조건의 스킨이 없습니다.</div>`}`;
    } else if (tab === 'hat') {
      const shown = applyOwnFilter(HAT_ITEMS);
      tabBody = `${renderFilterRow(HAT_ITEMS)}${shown.length
        ? `<div class="av-card-grid av2-part-grid">
          ${shown.map((item) => renderItemCard('hat', item, draft, {
            activeId: draft.hat,
            status: evaluateLookStatus(item),
            crop: FACE_CROP,
            seasonLeft,
          })).join('')}
        </div>`
        : `<div class="av-empty-flt">해당 조건의 모자가 없습니다.</div>`}`;
    } else if (tab === 'style') {
      tabBody = renderStyleTab();
    } else {
      tabBody = renderCollectionTab(seasonLeft);
    }

    host.innerHTML = `
      <div class="av2-stage">
        <div class="av-cur-pills">
          <div class="av-wallet-bar"><span>🪙 코인</span><b id="av-coin-val">${formatCoins(wallet.coins)}</b></div>
          <div class="av-wallet-bar is-gem"><span>💎 젬</span><b id="av-gem-val">${formatGems(wallet.gems)}</b></div>
        </div>
        <div class="av2-stage-row">
          <div class="av2-stage-main">
            ${renderAvatarSVG(draft, { height: 236, full: true, cls: 'av2-stage-char' })}
          </div>
          <div class="av2-stage-side">
            ${renderAvatarBadge(draft, { size: 46, cls: 'av2-mini-badge' })}
            <span class="av2-mini-cap">프로필 뱃지</span>
          </div>
        </div>
        <div class="av-cur-label"><b>${esc(avatarComboLabel(draft))}</b></div>
        <span class="av-preview-note">스킨 1장 + 모자 1장으로 갈아입습니다 · 아레나 코인(C) 전용, 랭킹 포인트(P)는 차감되지 않습니다</span>
      </div>
      ${renderLockBar(lockedList, seasonLeft)}
      ${alertBar}
      <div class="av-tabs av2-tabs" role="tablist">
        <button type="button" data-avtab="skin" class="${tab === 'skin' ? 'is-active' : ''}">스킨</button>
        <button type="button" data-avtab="hat" class="${tab === 'hat' ? 'is-active' : ''}">모자</button>
        <button type="button" data-avtab="style" class="${tab === 'style' ? 'is-active' : ''}">프레임·배경</button>
        <button type="button" data-avtab="collection" class="${tab === 'collection' ? 'is-active' : ''}">보유·해금</button>
      </div>
      ${tabBody}
    `;
  }

  host.addEventListener('click', async (e) => {
    const fltBtn = e.target.closest('[data-avflt]');
    if (fltBtn) {
      sfx.tap();
      ownFilter = fltBtn.dataset.avflt || 'all';
      paint();
      return;
    }
    const tabBtn = e.target.closest('[data-avtab]');
    if (tabBtn) {
      sfx.tap();
      tab = tabBtn.dataset.avtab;
      pendingBuy = null;
      inlineAlert = '';
      paint();
      return;
    }
    const cancelBuyBtn = e.target.closest('[data-buy-cancel]');
    if (cancelBuyBtn && !busy) {
      sfx.tap();
      pendingBuy = null;
      paint();
      return;
    }
    const confirmBuyBtn = e.target.closest('[data-buy-confirm]');
    if (confirmBuyBtn && !busy && pendingBuy) {
      const { kind, id } = pendingBuy;
      const item = lookItemByKind(kind, id);
      if (!item || item.kind !== 'shop') { pendingBuy = null; paint(); return; }
      const isGem = item.currency === 'gems';
      const bal = isGem ? (Number(wallet.gems) || 0) : (Number(wallet.coins) || 0);
      if (bal < item.price) {
        sfx.lose();
        pendingBuy = null;
        inlineAlert = `${isGem ? '💎 젬' : '🪙 코인'}이 부족해 구매하지 못했습니다. 잔액을 확인해 주세요.`;
        paint();
        return;
      }
      busy = true;
      inlineAlert = '';
      paint();
      const res = isGem
        ? await spendGems(item.price, `avatar_${kind}_${id}`)
        : await spendCoins(item.price, `avatar_${kind}_${id}`);
      wallet = res.wallet || wallet;
      busy = false;
      pendingBuy = null;
      if (!res.ok) {
        sfx.lose();
        inlineAlert = `${isGem ? '젬' : '코인'}이 부족해 구매하지 못했습니다. 잔액을 확인해 주세요.`;
        paint();
        return;
      }
      addOwnedLook(kind, id);
      sfx.win();
      const priceFmt = isGem ? formatGems(item.price) : formatCoins(item.price);
      toast(`✨ ${item.name} 구매 완료! (-${priceFmt})`, 2200);
      paint();
      return;
    }
    const buyBtn = e.target.closest('[data-buy-kind]');
    if (buyBtn && !busy) {
      const kind = buyBtn.dataset.buyKind;
      const id = buyBtn.dataset.buyId;
      const item = lookItemByKind(kind, id);
      if (!item || item.kind !== 'shop') return;
      const isGem = item.currency === 'gems';
      const bal = isGem ? (Number(wallet.gems) || 0) : (Number(wallet.coins) || 0);
      if (bal < item.price) {
        sfx.lose();
        const deficit = item.price - bal;
        const defFmt = isGem ? formatGems(deficit) : formatCoins(deficit);
        inlineAlert = `${isGem ? '💎' : '🪙'} ${item.name} 구매에 ${isGem ? '젬' : '코인'}이 ${defFmt} 부족합니다. 일일 미션·출석·시즌 패스에서 모아보세요.`;
        toast(`${isGem ? '젬' : '코인'}이 ${defFmt} 부족합니다`, 2000);
        paint();
        return;
      }
      // 1단계 구매 확인 진입 (실수 방지)
      sfx.tap();
      pendingBuy = { kind, id };
      inlineAlert = '';
      paint();
      return;
    }
    const pickBtn = e.target.closest('[data-pick-kind]');
    if (pickBtn) {
      sfx.tap();
      const kind = pickBtn.dataset.pickKind;
      const id = pickBtn.dataset.pickId;
      draft = normalizeLook({ ...draft, [kind === 'hat' ? 'hat' : 'skin']: id });
      pendingBuy = null;
      inlineAlert = '';
      paint();
      return;
    }
    const btn = e.target.closest('[data-k]');
    if (btn) {
      sfx.tap();
      draft = normalizeLook({ ...draft, [btn.dataset.k]: btn.dataset.v });
      inlineAlert = '';
      paint();
    }
  });

  api.foot.querySelector('[data-act="rand"]').addEventListener('click', () => {
    sfx.flip();
    const own = deriveOwnedLooks(ownedWardrobe());
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const skins = SKIN_ITEMS.filter((s) => s.kind === 'free' || own.skins.has(s.id)).map((s) => s.id);
    const hats = ['none', ...HAT_ITEMS.filter((h) => own.hats.has(h.id)).map((h) => h.id)];
    draft = normalizeLook({
      ...draft,
      skin: pick(skins.length ? skins : [DEFAULT_LOOK.skin]),
      hat: pick(hats),
      bg: pick(AVATAR_BGS).id,
      frame: pick(AVATAR_FRAMES).id,
      aura: pick(AVATAR_AURAS).id,
    });
    inlineAlert = '';
    paint();
  });

  api.foot.querySelector('[data-act="save"]').addEventListener('click', () => {
    const lockedList = lockedInDraft();
    if (lockedList.length > 0) {
      const first = lockedList[0];
      sfx.tap();
      inlineAlert = first.status.kind === 'shop'
        ? `🔒 먼저 "${first.item.name}"(${first.kind === 'hat' ? '모자' : '스킨'})을(를) 구매하거나 보유 중인 아이템으로 변경해 주세요.`
        : `🏆 "${first.item.name}"은(는) ${first.status.progressText} 조건 달성 후 장착할 수 있습니다.`;
      tab = first.kind;
      paint();
      return;
    }
    const saved = saveMyAvatar(draft);
    sfx.point();
    toast('아바타를 장착했습니다!', 1600);
    api.close();
    if (onSave) onSave(saved);
  });

  paint();
}
