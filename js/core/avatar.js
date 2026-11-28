/* ==========================================================================
   core/avatar.js — MIND ARENA 아바타 스튜디오 (커스텀 벡터 아바타 · 저장 · 동기화)
   · 외부 이미지 없이 순수 SVG 레이어(배경 8 × 프레임 6 × 캐릭터/문양 12 × 오라 6) 조합
   · localStorage(mind_arena_v1.players.avatar) 저장 + 온라인 방 meta 동기화
   ========================================================================== */

import { loadState, update } from './store.js';
import { openModal, esc, toast } from './ui.js';
import { sfx } from './sfx.js';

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

export const AVATAR_EMBLEMS = [
  {
    id: 'strategist', name: '전략가 마스크',
    svg: '<path d="M20 26c0-7 5-12 12-12s12 5 12 12v8c0 6-5 13-12 15-7-2-12-9-12-15v-8z" fill="currentColor" opacity=".92"/><path d="M24 29l5 2-5 2zM40 29l-5 2 5 2z" fill="#0b0c12"/><path d="M27 38c3 2 7 2 10 0" stroke="#0b0c12" stroke-width="2" fill="none" stroke-linecap="round"/>',
  },
  {
    id: 'fox', name: '여우 책사',
    svg: '<path d="M18 18l9 7h10l9-7-3 17-11 13-11-13z" fill="currentColor"/><path d="M23 30l4 2-3 2zM41 30l-4 2 3 2z" fill="#0b0c12"/><circle cx="32" cy="39" r="2.2" fill="#0b0c12"/>',
  },
  {
    id: 'owl', name: '심야 올빼미',
    svg: '<path d="M20 18l6 5h12l6-5-1 19c0 6-5 11-11 11s-11-5-11-11z" fill="currentColor"/><circle cx="27" cy="30" r="4.2" fill="#0b0c12"/><circle cx="37" cy="30" r="4.2" fill="#0b0c12"/><circle cx="27" cy="30" r="1.7" fill="#fff"/><circle cx="37" cy="30" r="1.7" fill="#fff"/><path d="M30 35l2 4 2-4z" fill="#0b0c12"/>',
  },
  {
    id: 'king', name: '체스 킹',
    svg: '<path d="M32 13v7M28.5 16.5h7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><path d="M22 25l4 15h12l4-15-6 5-4-6-4 6z" fill="currentColor"/><rect x="22" y="42" width="20" height="4.5" rx="2" fill="currentColor"/>',
  },
  {
    id: 'ace', name: '에이스 스페이드',
    svg: '<path d="M32 14c-8 10-14 15-14 21a7.5 7.5 0 0012 6c-.5 3-2 5-5 6h14c-3-1-4.5-3-5-6a7.5 7.5 0 0012-6c0-6-6-11-14-21z" fill="currentColor"/>',
  },
  {
    id: 'lion', name: '아레나 사자',
    svg: '<path d="M32 14l5 4 6-1 1 6 5 4-3 6 2 6-6 3-3 5-7-2-7 2-3-5-6-3 2-6-3-6 5-4 1-6 6 1z" fill="currentColor" opacity=".88"/><circle cx="27" cy="30" r="2" fill="#0b0c12"/><circle cx="37" cy="30" r="2" fill="#0b0c12"/><path d="M29 36l3 2.5 3-2.5" stroke="#0b0c12" stroke-width="2" fill="none" stroke-linecap="round"/>',
  },
  {
    id: 'cyber', name: '사이버 고글',
    svg: '<circle cx="32" cy="33" r="13" fill="currentColor" opacity=".9"/><rect x="20" y="26" width="24" height="8" rx="4" fill="#0b0c12"/><path d="M23 30h7M34 30h7" stroke="#63e6ff" stroke-width="2.4" stroke-linecap="round"/>',
  },
  {
    id: 'moon', name: '달의 기사',
    svg: '<path d="M38 16a15 15 0 100 32 12 12 0 110-32z" fill="currentColor"/><path d="M39 24l1.5 3.5 3.5 1.5-3.5 1.5L39 34l-1.5-3.5L34 29l3.5-1.5z" fill="#fff"/>',
  },
  {
    id: 'phoenix', name: '불사조 날개',
    svg: '<path d="M32 16l4 10 12-6-6 12 6 6-12-2-4 12-4-12-12 2 6-6-6-12 12 6z" fill="currentColor"/>',
  },
  {
    id: 'wolf', name: '블러프 울프',
    svg: '<path d="M19 16l7 8h12l7-8-2 15-4 11-7 5-7-5-4-11z" fill="currentColor"/><path d="M25 29l4 2-4 1zM39 29l-4 2 4 1z" fill="#0b0c12"/><path d="M28 39h8" stroke="#0b0c12" stroke-width="2.2" stroke-linecap="round"/>',
  },
  {
    id: 'eye', name: '통찰의 눈',
    svg: '<path d="M14 32s7-11 18-11 18 11 18 11-7 11-18 11-18-11-18-11z" fill="none" stroke="currentColor" stroke-width="3.2"/><circle cx="32" cy="32" r="6.5" fill="currentColor"/><circle cx="32" cy="32" r="2.6" fill="#0b0c12"/>',
  },
  {
    id: 'gem', name: '로열 다이아',
    svg: '<path d="M22 18h20l8 11-18 20-18-20z" fill="currentColor"/><path d="M14 29h36M22 18l4 11 6 20 6-20 4-11" fill="none" stroke="#0b0c12" stroke-width="1.6" opacity=".65"/>',
  },
];

export const AVATAR_AURAS = [
  { id: 'none', name: '없음', svg: '' },
  { id: 'crown', name: '미니 왕관', svg: '<path d="M23 11l3 4 6-5 6 5 3-4-2 7H25z" fill="#f6e1a4"/>' },
  { id: 'stars', name: '별빛', svg: '<circle cx="15" cy="17" r="2" fill="#f6e1a4"/><circle cx="49" cy="19" r="1.7" fill="#63e6ff"/><circle cx="47" cy="47" r="2" fill="#f6e1a4"/>' },
  { id: 'flame', name: '불꽃', svg: '<path d="M47 13c3 3 3 7 0 10-2-2-2-5 0-10zM17 13c-3 3-3 7 0 10 2-2 2-5 0-10z" fill="#ff7383"/>' },
  { id: 'bolt', name: '번개', svg: '<path d="M48 11l-4 7h4l-4 7" stroke="#63e6ff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: 'halo', name: '광륜', svg: '<ellipse cx="32" cy="10" rx="11" ry="2.8" fill="none" stroke="#f6e1a4" stroke-width="2"/>' },
];

export const DEFAULT_AVATAR = { bg: 'gold', frame: 'ring', emblem: 'strategist', aura: 'stars' };

export const AI_AVATARS = {
  cautious: { bg: 'cyan', frame: 'hex', emblem: 'owl', aura: 'halo' },
  aggressive: { bg: 'crimson', frame: 'diamond', emblem: 'lion', aura: 'flame' },
  bluffer: { bg: 'violet', frame: 'shield', emblem: 'fox', aura: 'bolt' },
  botB: { bg: 'cyan', frame: 'ring', emblem: 'cyber', aura: 'bolt' },
  botC: { bg: 'violet', frame: 'hex', emblem: 'moon', aura: 'stars' },
  botD: { bg: 'crimson', frame: 'diamond', emblem: 'phoenix', aura: 'flame' },
  botE: { bg: 'emerald', frame: 'shield', emblem: 'wolf', aura: 'none' },
  botF: { bg: 'sunset', frame: 'double', emblem: 'eye', aura: 'halo' },
};

export function normalizeAvatar(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    bg: AVATAR_BGS.some((x) => x.id === src.bg) ? src.bg : DEFAULT_AVATAR.bg,
    frame: AVATAR_FRAMES.some((x) => x.id === src.frame) ? src.frame : DEFAULT_AVATAR.frame,
    emblem: AVATAR_EMBLEMS.some((x) => x.id === src.emblem) ? src.emblem : DEFAULT_AVATAR.emblem,
    aura: AVATAR_AURAS.some((x) => x.id === src.aura) ? src.aura : DEFAULT_AVATAR.aura,
  };
}

export function myAvatar() {
  const s = loadState();
  return normalizeAvatar(s.players && s.players.avatar);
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

export function renderAvatarSVG(raw, { size = 40, cls = '' } = {}) {
  const av = normalizeAvatar(raw);
  const bg = AVATAR_BGS.find((x) => x.id === av.bg) || AVATAR_BGS[0];
  const emb = AVATAR_EMBLEMS.find((x) => x.id === av.emblem) || AVATAR_EMBLEMS[0];
  const aura = AVATAR_AURAS.find((x) => x.id === av.aura) || AVATAR_AURAS[0];
  const gid = `av_${av.bg}_${av.frame}_${av.emblem}`;

  let frameSvg = `<circle cx="32" cy="32" r="29" fill="url(#${gid})" stroke="${bg.ring}" stroke-width="2.5"/>`;
  if (av.frame === 'hex') {
    frameSvg = `<polygon points="32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5" fill="url(#${gid})" stroke="${bg.ring}" stroke-width="2.5" stroke-linejoin="round"/>`;
  } else if (av.frame === 'diamond') {
    frameSvg = `<polygon points="32,3 61,32 32,61 3,32" fill="url(#${gid})" stroke="${bg.ring}" stroke-width="2.5" stroke-linejoin="round"/>`;
  } else if (av.frame === 'shield') {
    frameSvg = `<path d="M32 4l24 8v17c0 16-10 26-24 31C18 55 8 45 8 29V12z" fill="url(#${gid})" stroke="${bg.ring}" stroke-width="2.5" stroke-linejoin="round"/>`;
  } else if (av.frame === 'double') {
    frameSvg = `<circle cx="32" cy="32" r="29" fill="url(#${gid})" stroke="${bg.ring}" stroke-width="2.2"/><circle cx="32" cy="32" r="24.5" fill="none" stroke="${bg.ring}" stroke-width="1" stroke-dasharray="3 3" opacity=".7"/>`;
  } else if (av.frame === 'crown') {
    frameSvg = `<circle cx="32" cy="32" r="29" fill="url(#${gid})" stroke="${bg.ring}" stroke-width="2.8"/><path d="M18 11l6 4 8-7 8 7 6-4" fill="none" stroke="#f6e1a4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  return `<svg class="ma-avatar ${cls}" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <radialGradient id="${gid}" cx="35%" cy="25%" r="75%">
        <stop offset="0%" stop-color="${bg.a}"/>
        <stop offset="100%" stop-color="${bg.b}"/>
      </radialGradient>
    </defs>
    ${frameSvg}
    <g color="${bg.ring}">${emb.svg}</g>
    ${aura.svg}
  </svg>`;
}

export function openAvatarModal({ onSave } = {}) {
  let draft = myAvatar();
  const api = openModal({
    kicker: 'AVATAR STUDIO',
    title: '내 아바타 꾸미기',
    body: `<div class="av-studio" id="av-studio-root"></div>`,
    foot: `
      <button class="btn btn-ghost" data-act="rand" type="button">🎲 랜덤</button>
      <button class="btn btn-gold" data-act="save" type="button">저장</button>`,
  });

  const host = api.body.querySelector('#av-studio-root');

  function paint() {
    host.innerHTML = `
      <div class="av-preview-wrap">
        ${renderAvatarSVG(draft, { size: 96, cls: 'av-big' })}
        <span class="av-preview-note">로비 · 온라인 대기실 · 모든 게임에 표시됩니다</span>
      </div>

      <div class="av-sec-k">문양 / 캐릭터</div>
      <div class="av-grid cols-6">
        ${AVATAR_EMBLEMS.map((e) => `
          <button type="button" class="av-opt ${draft.emblem === e.id ? 'is-active' : ''}" data-k="emblem" data-v="${e.id}" title="${esc(e.name)}">
            ${renderAvatarSVG({ ...draft, emblem: e.id, aura: 'none' }, { size: 36 })}
          </button>`).join('')}
      </div>

      <div class="av-sec-k">배경 테마</div>
      <div class="av-grid cols-4">
        ${AVATAR_BGS.map((b) => `
          <button type="button" class="av-pill ${draft.bg === b.id ? 'is-active' : ''}" data-k="bg" data-v="${b.id}">
            <i class="av-dot" style="background:${b.ring}"></i>${esc(b.name)}
          </button>`).join('')}
      </div>

      <div class="av-sec-k">프레임 · 오라</div>
      <div class="av-grid cols-3">
        ${AVATAR_FRAMES.map((f) => `
          <button type="button" class="av-pill ${draft.frame === f.id ? 'is-active' : ''}" data-k="frame" data-v="${f.id}">${esc(f.name)}</button>`).join('')}
      </div>
      <div class="av-grid cols-3" style="margin-top:6px">
        ${AVATAR_AURAS.map((a) => `
          <button type="button" class="av-pill ${draft.aura === a.id ? 'is-active' : ''}" data-k="aura" data-v="${a.id}">${esc(a.name)}</button>`).join('')}
      </div>
    `;
  }

  host.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-k]');
    if (!btn) return;
    sfx.tap();
    draft = { ...draft, [btn.dataset.k]: btn.dataset.v };
    paint();
  });

  api.foot.querySelector('[data-act="rand"]').addEventListener('click', () => {
    sfx.flip();
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)].id;
    draft = { bg: pick(AVATAR_BGS), frame: pick(AVATAR_FRAMES), emblem: pick(AVATAR_EMBLEMS), aura: pick(AVATAR_AURAS) };
    paint();
  });

  api.foot.querySelector('[data-act="save"]').addEventListener('click', () => {
    const saved = saveMyAvatar(draft);
    sfx.point();
    toast('아바타를 저장했습니다!', 1600);
    api.close();
    if (onSave) onSave(saved);
  });

  paint();
}
