/* ==========================================================================
   core/avatar.js — MIND ARENA 2.5D 아바타 스튜디오 · 의상 상점 · 한정판 해금 (v2.9.0)
   · Gemini 생성 2.5D 일러스트 아바타 12종 (기본 4 · 포인트 상점 4 · 시즌/게임 한정판 4)
   · 의상·장식 레이어 8종 (무료 · 포인트 상점 · 시즌 티어 한정판)
   · 프레임 6종 × 배경 오라 8종 조합 + 비현금 게임 포인트(P) 구매/해금
   · 확장성: 신규 2.5D 캐릭터/의상 WebP를 assets/avatars/에 추가해 카탈로그에 바로 등록 가능
   ========================================================================== */

import { loadState, update } from './store.js';
import { summarize } from './stats.js';
import { openModal, esc, toast } from './ui.js';
import { sfx } from './sfx.js';
import { cachedWallet, loadWallet, spendCoins, formatCoins, formatGems } from './wallet.js';
import { cachedMySeason } from './season.js';
import { ensureFirebase, playerId, serverNow } from './net.js';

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

/**
 * 2.5D 일러스트 아바타 카탈로그
 * kind: 'free' | 'shop' | 'limited'
 * unlock: { type: 'season_peak' | 'game_wins', games?: string[], target: number, label: string }
 */
export const AVATAR_PORTRAITS = [
  // 기본 무료 (4종)
  { id: 'fox_spirit', name: '황금 여우 책사', img: './assets/memory/m01.webp', kind: 'free', price: 0, badge: '기본' },
  { id: 'sapphire_owl', name: '사파이어 올빼미', img: './assets/memory/m02.webp', kind: 'free', price: 0, badge: '기본' },
  { id: 'emerald_cat', name: '에메랄드 캣', img: './assets/memory/m04.webp', kind: 'free', price: 0, badge: '기본' },
  { id: 'lunar_crest', name: '초승달 수호자', img: './assets/memory/m10.webp', kind: 'free', price: 0, badge: '기본' },

  // 코인 상점 (4종 — 아레나 코인 C 구매 · 랭킹 포인트와 분리)
  { id: 'velvet_mask', name: '벨벳 팬텀 가면', img: './assets/memory/m11.webp', kind: 'shop', price: 250, badge: '250C' },
  { id: 'starlight_glass', name: '별빛 시간술사', img: './assets/memory/m07.webp', kind: 'shop', price: 350, badge: '350C' },
  { id: 'ruby_dragon', name: '루비 드래곤 로드', img: './assets/memory/m03.webp', kind: 'shop', price: 450, badge: '450C' },
  { id: 'phoenix_plume', name: '불사조 플레임', img: './assets/memory/m09.webp', kind: 'shop', price: 550, badge: '550C' },

  // 시즌 · 특정 게임 한정판 (4종 — 조건 달성 시 자동 해금)
  {
    id: 's1_crown', name: '시즌 1 다이아 왕관', img: './assets/memory/m05.webp', kind: 'limited', price: 0, badge: '시즌 한정',
    unlock: { type: 'season_peak', target: 600, label: '시즌 피크 600P (다이아) 달성' },
  },
  {
    id: 'vault_key', name: '흑과 백의 황금 열쇠', img: './assets/memory/m12.webp', kind: 'limited', price: 0, badge: '흑과 백 한정',
    unlock: { type: 'game_wins', games: ['blackwhite'], target: 5, label: '흑과 백 누적 5승 달성' },
  },
  {
    id: 'crystal_ace', name: '하이롤러 에이스', img: './assets/memory/m08.webp', kind: 'limited', price: 0, badge: '포커 한정',
    unlock: { type: 'game_wins', games: ['indianpoker', 'twosidepoker'], target: 5, label: '인디언/양면 포커 합산 5승' },
  },
  {
    id: 'celestial_compass', name: '기억의 천체 나침반', img: './assets/memory/m06.webp', kind: 'limited', price: 0, badge: '기억력 한정',
    unlock: { type: 'game_wins', games: ['samepicture', 'memento'], target: 3, label: '같은 그림 찾기/메멘토 합산 3승' },
  },
];

/**
 * 의상 · 액세서리 오버레이 레이어 (무료 · 포인트 상점 · 시즌 한정판)
 */
export const AVATAR_OUTFITS = [
  {
    id: 'none', name: '기본 (장식 없음)', kind: 'free', price: 0, badge: '기본',
    svg: '',
  },
  {
    id: 'collar_tux', name: '골드 턱시도 칼라', kind: 'free', price: 0, badge: '기본',
    svg: '<path d="M13 54c5-5 11-8 19-8s14 3 19 8v6H13z" fill="#131622" opacity=".92"/><path d="M22 48l10 10 10-10" fill="none" stroke="#f6e1a4" stroke-width="2" stroke-linejoin="round"/><polygon points="32,52 28,55 32,58 36,55" fill="#d9b65f"/>',
  },
  {
    id: 'cloak_velvet', name: '로열 벨벳 망토', kind: 'shop', price: 150, badge: '150C',
    svg: '<path d="M9 52c4-7 11-10 23-10s19 3 23 10v8H9z" fill="#5e1424" opacity=".9"/><path d="M12 52c5-5 12-7 20-7s15 2 20 7" fill="none" stroke="#f6e1a4" stroke-width="2"/><circle cx="32" cy="49" r="3" fill="#f6e1a4" stroke="#5e1424" stroke-width="1"/>',
  },
  {
    id: 'crown_mini', name: '미니 로열 왕관', kind: 'shop', price: 200, badge: '200C',
    svg: '<path d="M21 15l3-8 8 5 8-5 3 8z" fill="#f6e1a4" stroke="#8a6318" stroke-width="1.2" stroke-linejoin="round"/><circle cx="32" cy="11.5" r="1.6" fill="#63e6ff"/>',
  },
  {
    id: 'visor_neon', name: '네온 사이버 바이저', kind: 'shop', price: 200, badge: '200C',
    svg: '<rect x="17" y="25" width="30" height="8" rx="4" fill="rgba(7,22,32,0.72)" stroke="#63e6ff" stroke-width="1.8"/><path d="M21 29h8M35 29h8" stroke="#ccf7ff" stroke-width="2" stroke-linecap="round"/>',
  },
  {
    id: 'halo_divine', name: '아레나 황금 광륜', kind: 'shop', price: 300, badge: '300C',
    svg: '<ellipse cx="32" cy="10" rx="14" ry="3.2" fill="none" stroke="#f6e1a4" stroke-width="2.4"/><ellipse cx="32" cy="10" rx="14" ry="3.2" fill="none" stroke="#fff7dc" stroke-width="1" opacity=".8"/>',
  },
  {
    id: 'wings_gold', name: '플래티넘 황금 날개', kind: 'limited', price: 0, badge: '시즌 한정',
    unlock: { type: 'season_peak', target: 350, label: '시즌 피크 350P (플래티넘) 달성' },
    svg: '<path d="M5 36c3-9 8-13 13-14-3 5-3 10-1 15-4 1-8 1-12-1zM59 36c-3-9-8-13-13-14 3 5 3 10 1 15 4 1 8 1 12-1z" fill="#f6e1a4" stroke="#8a6318" stroke-width="1"/>',
  },
  {
    id: 'laurel_champ', name: '챔피언 월계관', kind: 'limited', price: 0, badge: '그랜드마스터 한정',
    unlock: { type: 'season_peak', target: 1000, label: '시즌 피크 1000P (그랜드마스터) 달성' },
    svg: '<path d="M12 46c-5-8-5-20 2-28M52 46c5-8 5-20-2-28" fill="none" stroke="#f6e1a4" stroke-width="2.6" stroke-linecap="round"/><circle cx="11" cy="30" r="2.2" fill="#fff1c2"/><circle cx="53" cy="30" r="2.2" fill="#fff1c2"/><circle cx="13" cy="39" r="2.2" fill="#f6e1a4"/><circle cx="51" cy="39" r="2.2" fill="#f6e1a4"/>',
  },
];

export const AVATAR_AURAS = [
  { id: 'none', name: '없음', svg: '' },
  { id: 'stars', name: '별빛', svg: '<circle cx="13" cy="15" r="2" fill="#f6e1a4"/><circle cx="51" cy="17" r="1.8" fill="#63e6ff"/><circle cx="49" cy="49" r="2" fill="#f6e1a4"/>' },
  { id: 'flame', name: '불꽃', svg: '<path d="M50 12c3 3 3 7 0 10-2-2-2-5 0-10zM14 12c-3 3-3 7 0 10 2-2 2-5 0-10z" fill="#ff7383"/>' },
  { id: 'bolt', name: '번개', svg: '<path d="M51 10l-4 7h4l-4 7" stroke="#63e6ff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: 'sparkle', name: '프리즘', svg: '<path d="M50 14l1.5 3.5L55 19l-3.5 1.5L50 24l-1.5-3.5L45 19l3.5-1.5z" fill="#fff4cf"/><circle cx="14" cy="48" r="2" fill="#63e6ff"/>' },
];

// 하위 호환 export
export const AVATAR_EMBLEMS = AVATAR_PORTRAITS;

export const DEFAULT_AVATAR = {
  portrait: 'fox_spirit',
  outfit: 'collar_tux',
  bg: 'gold',
  frame: 'ring',
  aura: 'stars',
};

export const AI_AVATARS = {
  cautious: { portrait: 'sapphire_owl', outfit: 'collar_tux', bg: 'cyan', frame: 'hex', aura: 'sparkle' },
  aggressive: { portrait: 'ruby_dragon', outfit: 'cloak_velvet', bg: 'crimson', frame: 'diamond', aura: 'flame' },
  bluffer: { portrait: 'velvet_mask', outfit: 'visor_neon', bg: 'violet', frame: 'shield', aura: 'bolt' },
  botB: { portrait: 'lunar_crest', outfit: 'visor_neon', bg: 'cyan', frame: 'ring', aura: 'bolt' },
  botC: { portrait: 'starlight_glass', outfit: 'halo_divine', bg: 'violet', frame: 'hex', aura: 'stars' },
  botD: { portrait: 'phoenix_plume', outfit: 'crown_mini', bg: 'crimson', frame: 'diamond', aura: 'flame' },
  botE: { portrait: 'emerald_cat', outfit: 'collar_tux', bg: 'emerald', frame: 'shield', aura: 'none' },
  botF: { portrait: 'celestial_compass', outfit: 'wings_gold', bg: 'sunset', frame: 'double', aura: 'sparkle' },
};

const LEGACY_EMBLEM_MAP = {
  strategist: 'fox_spirit',
  fox: 'fox_spirit',
  owl: 'sapphire_owl',
  king: 'fox_spirit',
  ace: 'lunar_crest',
  lion: 'fox_spirit',
  cyber: 'sapphire_owl',
  moon: 'lunar_crest',
  phoenix: 'emerald_cat',
  wolf: 'fox_spirit',
  eye: 'sapphire_owl',
  gem: 'emerald_cat',
};

export function normalizeAvatar(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let portrait = src.portrait || LEGACY_EMBLEM_MAP[src.emblem] || DEFAULT_AVATAR.portrait;
  if (!AVATAR_PORTRAITS.some((x) => x.id === portrait)) portrait = DEFAULT_AVATAR.portrait;
  const outfit = AVATAR_OUTFITS.some((x) => x.id === src.outfit) ? src.outfit : 'none';
  return {
    portrait,
    outfit,
    bg: AVATAR_BGS.some((x) => x.id === src.bg) ? src.bg : DEFAULT_AVATAR.bg,
    frame: AVATAR_FRAMES.some((x) => x.id === src.frame) ? src.frame : DEFAULT_AVATAR.frame,
    aura: AVATAR_AURAS.some((x) => x.id === src.aura) ? src.aura : DEFAULT_AVATAR.aura,
  };
}

export function portraitOf(raw) {
  const av = normalizeAvatar(raw);
  return AVATAR_PORTRAITS.find((x) => x.id === av.portrait) || AVATAR_PORTRAITS[0];
}

export function myAvatar() {
  const s = loadState();
  return normalizeAvatar(s.players && s.players.avatar);
}

export function ownedWardrobe() {
  const s = loadState();
  const w = (s.players && s.players.wardrobe) || {};
  return {
    portraits: Array.isArray(w.portraits) ? w.portraits : [],
    outfits: Array.isArray(w.outfits) ? w.outfits : [],
  };
}

function addOwnedItem(slot, id) {
  update((s) => {
    const w = (s.players && s.players.wardrobe) || { portraits: [], outfits: [] };
    const list = Array.isArray(w[slot]) ? w[slot].slice() : [];
    if (!list.includes(id)) list.push(id);
    s.players = { ...s.players, wardrobe: { ...w, [slot]: list } };
    return s;
  });
  pushWardrobeCloud().catch(() => {});
}

/** 구매한 아바타·의상을 Firebase(mind_arena/leaderboard/__wardrobe/{pid})에 백업·병합 */
export async function syncWardrobeCloud() {
  const pid = playerId();
  if (!pid) return ownedWardrobe();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/leaderboard/__wardrobe/${pid}`);
    const snap = await dbApi.get(ref);
    const cloud = (snap.exists() && snap.val()) || {};
    const local = ownedWardrobe();
    const mergedP = Array.from(new Set([...(local.portraits || []), ...(Array.isArray(cloud.portraits) ? cloud.portraits : [])]));
    const mergedO = Array.from(new Set([...(local.outfits || []), ...(Array.isArray(cloud.outfits) ? cloud.outfits : [])]));
    update((s) => {
      s.players = { ...s.players, wardrobe: { portraits: mergedP, outfits: mergedO } };
      return s;
    });
    if (mergedP.length !== (cloud.portraits || []).length || mergedO.length !== (cloud.outfits || []).length) {
      await dbApi.set(ref, { portraits: mergedP, outfits: mergedO, updatedAt: serverNow() }).catch(() => {});
    }
    return { portraits: mergedP, outfits: mergedO };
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
      updatedAt: serverNow(),
    });
  } catch { /* noop */ }
}

/** 아이템 보유·해금 상태 및 달성률 계산 */
export function evaluateItemStatus(item, slot = 'portraits') {
  if (!item || item.kind === 'free') {
    return { unlocked: true, owned: true, kind: 'free', progressText: '무료 기본', pct: 100 };
  }
  const owned = ownedWardrobe()[slot].includes(item.id);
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

let avSeq = 0;

function clipShapeFor(frame) {
  if (frame === 'hex') return '<polygon points="32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5"/>';
  if (frame === 'diamond') return '<polygon points="32,3 61,32 32,61 3,32"/>';
  if (frame === 'shield') return '<path d="M32 4l24 8v17c0 16-10 26-24 31C18 55 8 45 8 29V12z"/>';
  return '<circle cx="32" cy="32" r="29"/>';
}

function frameStrokeFor(frame, ring) {
  if (frame === 'hex') {
    return `<polygon points="32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5" fill="none" stroke="${ring}" stroke-width="2.6" stroke-linejoin="round"/>`;
  }
  if (frame === 'diamond') {
    return `<polygon points="32,3 61,32 32,61 3,32" fill="none" stroke="${ring}" stroke-width="2.6" stroke-linejoin="round"/>`;
  }
  if (frame === 'shield') {
    return `<path d="M32 4l24 8v17c0 16-10 26-24 31C18 55 8 45 8 29V12z" fill="none" stroke="${ring}" stroke-width="2.6" stroke-linejoin="round"/>`;
  }
  if (frame === 'double') {
    return `<circle cx="32" cy="32" r="29" fill="none" stroke="${ring}" stroke-width="2.3"/><circle cx="32" cy="32" r="24.5" fill="none" stroke="${ring}" stroke-width="1" stroke-dasharray="3 3" opacity=".75"/>`;
  }
  if (frame === 'crown') {
    return `<circle cx="32" cy="32" r="29" fill="none" stroke="${ring}" stroke-width="2.8"/><path d="M18 11l6 4 8-7 8 7 6-4" fill="none" stroke="#f6e1a4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  return `<circle cx="32" cy="32" r="29" fill="none" stroke="${ring}" stroke-width="2.6"/>`;
}

export function renderAvatarSVG(raw, { size = 40, cls = '' } = {}) {
  const av = normalizeAvatar(raw);
  const bg = AVATAR_BGS.find((x) => x.id === av.bg) || AVATAR_BGS[0];
  const por = AVATAR_PORTRAITS.find((x) => x.id === av.portrait) || AVATAR_PORTRAITS[0];
  const outfit = AVATAR_OUTFITS.find((x) => x.id === av.outfit) || AVATAR_OUTFITS[0];
  const aura = AVATAR_AURAS.find((x) => x.id === av.aura) || AVATAR_AURAS[0];
  avSeq += 1;
  const gid = `avg_${avSeq}`;
  const cid = `avc_${avSeq}`;

  return `<svg class="ma-avatar ${cls}" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <radialGradient id="${gid}" cx="35%" cy="25%" r="75%">
        <stop offset="0%" stop-color="${bg.a}"/>
        <stop offset="100%" stop-color="${bg.b}"/>
      </radialGradient>
      <clipPath id="${cid}">${clipShapeFor(av.frame)}</clipPath>
    </defs>
    <g clip-path="url(#${cid})">
      <rect x="0" y="0" width="64" height="64" fill="url(#${gid})"/>
      <image href="${por.img}" x="2" y="2" width="60" height="60" preserveAspectRatio="xMidYMid slice"/>
      <rect x="0" y="0" width="64" height="64" fill="url(#${gid})" opacity=".14"/>
      ${outfit.svg}
    </g>
    ${frameStrokeFor(av.frame, bg.ring)}
    ${aura.svg}
  </svg>`;
}

export function openAvatarModal({ onSave } = {}) {
  let draft = myAvatar();
  let tab = 'portraits'; // 'portraits' | 'outfits' | 'style'
  let wallet = cachedWallet();
  let busy = false;

  const api = openModal({
    kicker: 'AVATAR STUDIO & SHOP',
    title: '2.5D 아바타 · 의상실',
    body: `<div class="av-studio" id="av-studio-root"></div>`,
    foot: `
      <button class="btn btn-ghost" data-act="rand" type="button">🎲 랜덤</button>
      <button class="btn btn-gold" data-act="save" type="button">장착 · 저장</button>`,
  });

  const host = api.body.querySelector('#av-studio-root');
  Promise.all([loadWallet(), syncWardrobeCloud()]).then(([w]) => {
    wallet = w || wallet;
    if (host.isConnected) paint();
  }).catch(() => {});

  function currentSelectedLockInfo() {
    const por = AVATAR_PORTRAITS.find((x) => x.id === draft.portrait);
    const out = AVATAR_OUTFITS.find((x) => x.id === draft.outfit);
    const ps = evaluateItemStatus(por, 'portraits');
    if (!ps.unlocked) return { slot: 'portraits', item: por, status: ps };
    const os = evaluateItemStatus(out, 'outfits');
    if (!os.unlocked) return { slot: 'outfits', item: out, status: os };
    return null;
  }

  function renderItemCard(item, slot, activeId) {
    const st = evaluateItemStatus(item, slot);
    const isAct = activeId === item.id;
    const previewAv = slot === 'portraits'
      ? { ...draft, portrait: item.id, aura: 'none' }
      : { ...draft, outfit: item.id, aura: 'none' };
    const badgeCls = item.kind === 'limited' ? 'is-lim' : item.kind === 'shop' ? 'is-shop' : 'is-free';
    return `<button type="button" class="av-card ${isAct ? 'is-active' : ''} ${st.unlocked ? '' : 'is-locked'}"
      data-slot="${slot}" data-id="${item.id}">
      <div class="av-card-thumb">
        ${renderAvatarSVG(previewAv, { size: 48 })}
        ${!st.unlocked ? `<span class="av-lock-ico" aria-hidden="true">🔒</span>` : ''}
      </div>
      <span class="av-card-name">${esc(item.name)}</span>
      <span class="av-card-tag ${badgeCls}">${st.unlocked ? (item.kind === 'free' ? '기본' : '보유') : esc(item.badge)}</span>
    </button>`;
  }

  function paint() {
    const locked = currentSelectedLockInfo();
    const por = portraitOf(draft);
    const out = AVATAR_OUTFITS.find((x) => x.id === draft.outfit) || AVATAR_OUTFITS[0];

    let lockBar = '';
    if (locked) {
      if (locked.status.kind === 'shop') {
        const canAfford = (wallet.coins || 0) >= locked.status.price;
        lockBar = `<div class="av-lock-bar is-shop">
          <div class="alb-info">
            <b>🔒 ${esc(locked.item.name)}</b>
            <span>아레나 코인 <b>${formatCoins(locked.status.price)}</b>로 영구 해금 (랭킹 포인트 변동 없음)</span>
          </div>
          <button type="button" class="btn btn-gold btn-sm" data-buy-slot="${locked.slot}" data-buy-id="${locked.item.id}" ${busy ? 'disabled' : ''}>
            ${canAfford ? `🪙 ${formatCoins(locked.status.price)} 구매` : '코인 부족'}
          </button>
        </div>`;
      } else {
        lockBar = `<div class="av-lock-bar is-lim">
          <div class="alb-info">
            <b>🏆 ${esc(locked.item.name)} (한정판)</b>
            <span>${esc(locked.status.progressText)}</span>
            <div class="alb-track"><i style="width:${locked.status.pct}%"></i></div>
          </div>
        </div>`;
      }
    }

    let tabBody = '';
    if (tab === 'portraits') {
      const freeItems = AVATAR_PORTRAITS.filter((x) => x.kind === 'free');
      const shopItems = AVATAR_PORTRAITS.filter((x) => x.kind === 'shop');
      const limItems = AVATAR_PORTRAITS.filter((x) => x.kind === 'limited');
      tabBody = `
        <div class="av-sec-k">기본 2.5D 아바타</div>
        <div class="av-card-grid">${freeItems.map((x) => renderItemCard(x, 'portraits', draft.portrait)).join('')}</div>
        <div class="av-sec-k">코인 상점 · 프리미엄 2.5D (🪙 C)</div>
        <div class="av-card-grid">${shopItems.map((x) => renderItemCard(x, 'portraits', draft.portrait)).join('')}</div>
        <div class="av-sec-k">시즌 · 특정 게임 한정판</div>
        <div class="av-card-grid">${limItems.map((x) => renderItemCard(x, 'portraits', draft.portrait)).join('')}</div>`;
    } else if (tab === 'outfits') {
      tabBody = `
        <div class="av-sec-k">의상 · 액세서리 꾸미기 (기본 · 상점 · 시즌 한정)</div>
        <div class="av-card-grid">${AVATAR_OUTFITS.map((x) => renderItemCard(x, 'outfits', draft.outfit)).join('')}</div>`;
    } else {
      tabBody = `
        <div class="av-sec-k">프레임</div>
        <div class="av-grid cols-3">
          ${AVATAR_FRAMES.map((f) => `
            <button type="button" class="av-pill ${draft.frame === f.id ? 'is-active' : ''}" data-k="frame" data-v="${f.id}">${esc(f.name)}</button>`).join('')}
        </div>
        <div class="av-sec-k">링 · 배경 테마</div>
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

    host.innerHTML = `
      <div class="av-preview-wrap">
        <div class="av-cur-pills">
          <div class="av-wallet-bar"><span>🪙 코인</span><b id="av-coin-val">${formatCoins(wallet.coins)}</b></div>
          <div class="av-wallet-bar is-gem"><span>💎 젬</span><b>${formatGems(wallet.gems)}</b></div>
        </div>
        ${renderAvatarSVG(draft, { size: 108, cls: 'av-big' })}
        <div class="av-cur-label"><b>${esc(por.name)}</b> · ${esc(out.name)}</div>
        <span class="av-preview-note">의상은 아레나 코인(C)으로 구매하며, 랭킹 포인트(P)는 차감되지 않습니다</span>
      </div>
      ${lockBar}
      <div class="av-tabs" role="tablist">
        <button type="button" data-avtab="portraits" class="${tab === 'portraits' ? 'is-active' : ''}">2.5D 아바타</button>
        <button type="button" data-avtab="outfits" class="${tab === 'outfits' ? 'is-active' : ''}">의상·장식</button>
        <button type="button" data-avtab="style" class="${tab === 'style' ? 'is-active' : ''}">프레임·테마</button>
      </div>
      ${tabBody}
    `;
  }

  host.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-avtab]');
    if (tabBtn) {
      sfx.tap();
      tab = tabBtn.dataset.avtab;
      paint();
      return;
    }
    const buyBtn = e.target.closest('[data-buy-slot]');
    if (buyBtn && !busy) {
      const slot = buyBtn.dataset.buySlot;
      const id = buyBtn.dataset.buyId;
      const list = slot === 'portraits' ? AVATAR_PORTRAITS : AVATAR_OUTFITS;
      const item = list.find((x) => x.id === id);
      if (!item || item.kind !== 'shop') return;
      if ((wallet.coins || 0) < item.price) {
        sfx.lose();
        toast(`아레나 코인이 부족합니다 (필요 ${formatCoins(item.price)})`, 2200);
        return;
      }
      busy = true;
      paint();
      const res = await spendCoins(item.price, `avatar_${slot}_${id}`);
      wallet = res.wallet || wallet;
      busy = false;
      if (!res.ok) {
        sfx.lose();
        toast('코인이 부족해 구매하지 못했습니다', 2200);
        paint();
        return;
      }
      addOwnedItem(slot, id);
      sfx.win();
      toast(`✨ ${item.name} 구매 완료! (-${formatCoins(item.price)})`, 2200);
      paint();
      return;
    }
    const cardBtn = e.target.closest('[data-slot]');
    if (cardBtn) {
      sfx.tap();
      if (cardBtn.dataset.slot === 'portraits') draft = { ...draft, portrait: cardBtn.dataset.id };
      else draft = { ...draft, outfit: cardBtn.dataset.id };
      paint();
      return;
    }
    const btn = e.target.closest('[data-k]');
    if (btn) {
      sfx.tap();
      draft = { ...draft, [btn.dataset.k]: btn.dataset.v };
      paint();
    }
  });

  api.foot.querySelector('[data-act="rand"]').addEventListener('click', () => {
    sfx.flip();
    const unlockedP = AVATAR_PORTRAITS.filter((x) => evaluateItemStatus(x, 'portraits').unlocked);
    const unlockedO = AVATAR_OUTFITS.filter((x) => evaluateItemStatus(x, 'outfits').unlocked);
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)].id;
    draft = {
      portrait: pick(unlockedP.length ? unlockedP : AVATAR_PORTRAITS.slice(0, 4)),
      outfit: pick(unlockedO.length ? unlockedO : AVATAR_OUTFITS.slice(0, 2)),
      bg: pick(AVATAR_BGS),
      frame: pick(AVATAR_FRAMES),
      aura: pick(AVATAR_AURAS),
    };
    paint();
  });

  api.foot.querySelector('[data-act="save"]').addEventListener('click', () => {
    const locked = currentSelectedLockInfo();
    if (locked) {
      sfx.tap();
      toast(locked.status.kind === 'shop'
        ? `먼저 ${locked.item.name}을(를) 구매하거나 보유 중인 아바타를 선택해 주세요`
        : `${locked.item.name}은(는) ${locked.status.progressText}`, 2600);
      return;
    }
    const saved = saveMyAvatar(draft);
    sfx.point();
    toast('2.5D 아바타를 장착했습니다!', 1600);
    api.close();
    if (onSave) onSave(saved);
  });

  paint();
}
