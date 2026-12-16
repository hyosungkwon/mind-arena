/* ==========================================================================
   core/social.js — 인게임 아바타 매치업 · 이모티콘 감정표현 · 실시간 채팅 (v2.6.0)
   · 라우터(main.js)가 모든 게임 화면에 자동 마운트해 14종 전체에 일괄 적용
   · 온라인: Firebase rooms/{code}/chat 실시간 텍스트 채팅 + 이모티콘 버블 동기화
   · AI 대전: 내 아바타 vs AI 성향 아바타 + AI 이모티콘 자동 반응
   ========================================================================== */

import { esc, toast } from './ui.js';
import { sfx } from './sfx.js';
import { loadState } from './store.js';
import { myAvatar, avatarForBot, normalizeAvatar, renderAvatarSVG } from './avatar.js';
import { SEAT_ORDER, sendRoomChat, watchRoomChat, nickname } from './net.js';

export const EMOTES = [
  { id: 'fire', ico: '🔥', txt: '승부다!' },
  { id: 'think', ico: '🤔', txt: '고민중…' },
  { id: 'cool', ico: '😎', txt: '여유~' },
  { id: 'shock', ico: '😱', txt: '헐!' },
  { id: 'clap', ico: '👏', txt: '나이스!' },
  { id: 'bluff', ico: '🎭', txt: '블러핑?' },
  { id: 'lol', ico: '😂', txt: 'ㅋㅋㅋ' },
  { id: 'fast', ico: '⚡', txt: '빨리요!' },
];

const AI_REPLIES = {
  fire: ['😎 받아주지!', '🔥 기대되는군'],
  think: ['⚡ 천천히 해', '🎭 읽고 있지?'],
  cool: ['🤔 정말 자신 있나?', '🔥 두고 보자'],
  shock: ['😎 예상했어', '😂 당황했군!'],
  clap: ['😎 고마워', '👏 너도 잘하는데?'],
  bluff: ['🎭 글쎄, 진실일까?', '😎 판단은 네 몫'],
  lol: ['😂 재밌네', '🔥 집중해!'],
  fast: ['🤔 신중하게 두는 중', '⚡ 바로 간다!'],
};

function aiReplyFor(emoteId) {
  const pool = AI_REPLIES[emoteId] || ['😎 흥미롭군', '🔥 좋은 승부야'];
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * 게임 화면(#screen)에 아바타 스트립 + 이모티콘/채팅 플로팅 도크를 부착한다.
 */
export function mountGameSocial({ mode = 'ai', room = null, persona = 'cautious' } = {}) {
  if (typeof document === 'undefined') return { destroy() {} };
  const isOnline = mode === 'online' && !!room;
  const isLocal = mode === 'local';
  const state = loadState();
  const myName = isOnline ? (nickname() || '플레이어') : (state.players.me || '나');
  const myAv = myAvatar();

  let dead = false;
  let open = false;
  let unread = 0;
  let lastSendAt = 0;
  let aiReplyTimer = 0;
  const messages = [];
  const unsubs = [];

  // 1) 상단 인게임 아바타 매치업 플로팅 필 + 버블 호스트
  const bar = document.createElement('div');
  bar.id = 'ma-social-bar';
  bar.className = 'soc-hud';

  // 2) 하단 플로팅 이모티콘/채팅 도크 + 드로어
  const dock = document.createElement('div');
  dock.id = 'ma-social-dock';
  dock.className = 'soc-dock';

  document.body.appendChild(bar);
  document.body.appendChild(dock);

  function peersList() {
    if (isOnline && room) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const maxSeats = Number(m.maxSeats) || 2;
      const out = [];
      for (const st of SEAT_ORDER.slice(0, maxSeats)) {
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName, avatar: m.hostAvatar } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName, avatar: m.guestAvatar } : null);
        if (info && info.pid) {
          out.push({
            seat: st,
            name: info.name || `플레이어 ${st}`,
            avatar: st === room.seat ? myAv : normalizeAvatar(info.avatar),
            isMe: st === room.seat,
          });
        }
      }
      if (out.length) return out;
    }
    if (isLocal) {
      return [
        { seat: 'A', name: state.players.p1 || '플레이어 1', avatar: myAv, isMe: true },
        { seat: 'B', name: state.players.p2 || '플레이어 2', avatar: avatarForBot('botB'), isMe: false },
      ];
    }
    return [
      { seat: 'A', name: myName, avatar: myAv, isMe: true },
      { seat: 'B', name: 'AI', avatar: avatarForBot(persona), isMe: false },
    ];
  }

  function paintBar() {
    if (dead) return;
    const list = peersList();
    const isSpec = !!(isOnline && room && room.isSpectator);
    bar.innerHTML = `
      <div class="soc-avatars">
        ${isSpec ? `<span class="soc-spec-pill">👁 관전</span>` : ''}
        ${list.map((p) => `
          <div class="soc-av-chip ${p.isMe ? 'is-me' : ''}" data-soc-seat="${p.seat}">
            ${renderAvatarSVG(p.avatar, { size: 26 })}
            <span>${esc(p.name)}</span>
            <div class="soc-bubble-slot" data-bubble="${p.seat}"></div>
          </div>`).join('')}
      </div>`;
  }

  function showBubble(seat, text) {
    if (dead) return;
    const slot = bar.querySelector(`[data-bubble="${seat}"]`) || bar.querySelector('[data-bubble]');
    if (!slot) return;
    const b = document.createElement('div');
    b.className = 'soc-bubble';
    b.textContent = text;
    slot.innerHTML = '';
    slot.appendChild(b);
    window.setTimeout(() => {
      if (b.parentNode) b.remove();
    }, 2600);
  }

  function paintDock() {
    if (dead) return;
    const listHtml = messages.slice(-24).map((m) => `
      <div class="sc-msg ${m.isMe ? 'is-me' : ''}">
        ${renderAvatarSVG(m.avatar, { size: 22 })}
        <div class="sc-msg-body">
          <b>${esc(m.name)}</b>
          <span>${esc(m.text)}</span>
        </div>
      </div>`).join('') || `<div class="sc-empty">${isOnline ? '이모티콘이나 메시지로 인사해 보세요!' : '이모티콘을 보내면 AI가 반응합니다!'}</div>`;

    dock.innerHTML = `
      ${open ? `
        <div class="soc-drawer" role="dialog" aria-label="이모티콘 및 채팅">
          <div class="soc-dr-head">
            <b>${isOnline ? '실시간 채팅 · 이모티콘' : '이모티콘 리액션'}</b>
            <button type="button" class="soc-dr-close" data-soc="toggle" aria-label="닫기">✕</button>
          </div>
          <div class="soc-emotes">
            ${EMOTES.map((em) => `<button type="button" class="soc-em-btn" data-emote="${em.id}"><i>${em.ico}</i><span>${esc(em.txt)}</span></button>`).join('')}
          </div>
          ${isOnline ? `<div class="soc-quicks">
            <button type="button" class="soc-quick-btn" data-quick="rematch">🔁 한 판 더 요청</button>
            <button type="button" class="soc-quick-btn" data-quick="switch">🎮 다른 게임 제안</button>
          </div>` : ''}
          <div class="soc-chat-log" id="soc-log">${listHtml}</div>
          ${isOnline ? `
            <form class="soc-chat-form" id="soc-form">
              <input class="input soc-chat-in" id="soc-input" maxlength="60" placeholder="메시지 입력 (최대 60자)" autocomplete="off">
              <button class="btn btn-gold btn-sm" type="submit">전송</button>
            </form>` : ''}
        </div>` : ''}
      <button type="button" class="soc-fab ${open ? 'is-open' : ''}" data-soc="toggle" aria-label="채팅 및 이모티콘 열기">
        <span>💬</span>
        <small>${isOnline ? '채팅' : '이모티콘'}</small>
        ${!open && unread > 0 ? `<i class="soc-unread">${unread > 9 ? '9+' : unread}</i>` : ''}
      </button>
    `;

    const logEl = dock.querySelector('#soc-log');
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }

  function pushLocalMessage(msg) {
    messages.push(msg);
    if (messages.length > 40) messages.splice(0, messages.length - 40);
    showBubble(msg.seat, msg.text);
    if (!open && !msg.isMe) unread += 1;
    paintDock();
  }

  function sendEmote(emId) {
    const now = Date.now();
    if (now - lastSendAt < 700) return;
    lastSendAt = now;
    const em = EMOTES.find((x) => x.id === emId);
    if (!em) return;
    const text = `${em.ico} ${em.txt}`;
    sfx.tap();
    if (isOnline) {
      sendRoomChat({ kind: 'emote', text, avatar: myAv });
      return;
    }
    pushLocalMessage({ seat: 'A', name: myName, avatar: myAv, text, isMe: true });
    if (!isLocal) {
      if (aiReplyTimer) window.clearTimeout(aiReplyTimer);
      aiReplyTimer = window.setTimeout(() => {
        if (dead) return;
        sfx.tap();
        pushLocalMessage({ seat: 'B', name: 'AI', avatar: avatarForBot(persona), text: aiReplyFor(emId), isMe: false });
      }, 650);
    }
  }

  function onDockClick(e) {
    const tBtn = e.target.closest('[data-soc="toggle"]');
    if (tBtn) {
      sfx.tap();
      open = !open;
      if (open) unread = 0;
      paintDock();
      return;
    }
    const emBtn = e.target.closest('[data-emote]');
    if (emBtn) {
      sendEmote(emBtn.dataset.emote);
      return;
    }
    const qBtn = e.target.closest('[data-quick]');
    if (qBtn && isOnline) {
      const now = Date.now();
      if (now - lastSendAt < 1200) { toast('잠시 후 다시 요청해 주세요', 1200); return; }
      lastSendAt = now;
      const q = qBtn.dataset.quick;
      const txt = q === 'rematch' ? '🔁 한 판 더 해요!' : '🎮 대기실에서 다른 게임 골라요!';
      sfx.point();
      sendRoomChat({ kind: 'quick', quick: q, text: txt, avatar: myAv });
      toast(q === 'rematch' ? '상대에게 한 판 더를 요청했습니다' : '상대에게 다른 게임을 제안했습니다', 1800);
    }
  }

  function onDockSubmit(e) {
    if (!e.target || e.target.id !== 'soc-form') return;
    e.preventDefault();
    const inp = dock.querySelector('#soc-input');
    const txt = (inp && inp.value || '').trim();
    if (!txt) return;
    const now = Date.now();
    if (now - lastSendAt < 450) { toast('잠시 후 다시 보내주세요', 1200); return; }
    lastSendAt = now;
    inp.value = '';
    sfx.tap();
    sendRoomChat({ kind: 'text', text: txt.slice(0, 60), avatar: myAv });
  }

  dock.addEventListener('click', onDockClick);
  dock.addEventListener('submit', onDockSubmit);

  if (isOnline && room) {
    if (typeof room.onMetaChange === 'function') {
      unsubs.push(room.onMetaChange(() => paintBar()));
    }
    const seenKeys = new Set();
    const mountedAt = Date.now() - 2500;
    unsubs.push(watchRoomChat((msg, key) => {
      if (dead || !msg || (key && seenKeys.has(key))) return;
      if (key) seenKeys.add(key);
      const isMe = msg.pid ? (msg.pid === room.pid) : (msg.seat === room.seat);
      const fromSpec = msg.seat === 'SPEC' || !!msg.isSpectator;
      const entry = {
        seat: msg.seat || 'A',
        name: fromSpec ? `[관전] ${msg.name || '관전자'}` : (msg.name || '플레이어'),
        avatar: normalizeAvatar(msg.avatar),
        text: String(msg.text || '').slice(0, 60),
        isMe,
      };
      messages.push(entry);
      if (messages.length > 40) messages.splice(0, messages.length - 40);
      if (!msg.ts || msg.ts >= mountedAt) {
        showBubble(entry.seat, entry.text);
        if (!isMe && msg.kind === 'quick') {
          sfx.point();
          toast(`${entry.name}: ${entry.text}`, 2600);
        } else if (!open && !isMe) {
          unread += 1;
          sfx.tap();
        }
      }
      paintDock();
    }));
  }

  paintBar();
  paintDock();

  return {
    isOpen() {
      return !dead && open;
    },
    close() {
      if (dead || !open) return false;
      open = false;
      paintDock();
      return true;
    },
    destroy() {
      dead = true;
      if (aiReplyTimer) window.clearTimeout(aiReplyTimer);
      dock.removeEventListener('click', onDockClick);
      dock.removeEventListener('submit', onDockSubmit);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
      if (bar.parentNode) bar.remove();
      if (dock.parentNode) dock.remove();
    },
  };
}
