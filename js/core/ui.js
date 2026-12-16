/* ==========================================================================
   ui.js — 화면 공용 UI (토스트 / 모달 / 확인 / 커튼 / 유틸)
   ========================================================================== */

import { sfx } from './sfx.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

/* ---------- 토스트 ----------
   · 토스트마다 자기 타이머를 따로 갖는다.
     (예전에는 전역 타이머 하나를 공유해서, 뒤에 뜬 토스트가 앞 토스트의 타이머를
      clearTimeout 해 버리는 순간 앞 토스트는 is-out도 못 붙이고 DOM에 영원히 남았다.
      화면을 이동해도 하단에 계속 겹쳐 보이던 버그의 원인)
   · 최대 3개까지만 쌓고, 넘치면 가장 오래된 것을 즉시 정리한다.
   · is-out 애니메이션이 어떤 이유로 끝나지 않아도 강제 제거 타이머가 남아 있다. */
const TOAST_MAX = 3;
const TOAST_OUT_MS = 240;
const toastTimers = new WeakMap();

function dismissToast(node) {
  if (!node || !node.isConnected || node.dataset.out === '1') return;
  node.dataset.out = '1';
  const timer = toastTimers.get(node);
  if (timer) {
    clearTimeout(timer);
    toastTimers.delete(node);
  }
  node.classList.add('is-out');
  const remove = () => { if (node.isConnected) node.remove(); };
  node.addEventListener('animationend', (e) => { if (e.target === node) remove(); }, { once: true });
  window.setTimeout(remove, TOAST_OUT_MS + 200);
}

export function toast(message, ms = 1900) {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const live = Array.from(host.querySelectorAll('.toast:not(.is-out)'));
  while (live.length >= TOAST_MAX) dismissToast(live.shift());
  const node = document.createElement('div');
  node.className = 'toast';
  node.textContent = message;
  node.setAttribute('role', 'status');
  host.appendChild(node);
  toastTimers.set(node, window.setTimeout(() => dismissToast(node), Math.max(600, Number(ms) || 1900)));
}

/* 화면 전환 등에서 남아 있는 토스트를 즉시 정리 */
export function clearToasts() {
  const host = document.getElementById('toast-host');
  if (!host) return;
  Array.from(host.children).forEach((node) => {
    const timer = toastTimers.get(node);
    if (timer) {
      clearTimeout(timer);
      toastTimers.delete(node);
    }
    node.remove();
  });
}

/* ---------- 모달 ---------- */
const stack = [];

/* 모달 열림/닫힘을 게임 쪽에 알린다 (규칙서를 읽는 동안 턴 타이머 일시정지 등) */
function notifyModal(open) {
  try {
    window.dispatchEvent(new CustomEvent('ma:modal', { detail: { open } }));
  } catch {
    /* noop */
  }
}

export function openModal({
  kicker = '',
  title = '',
  body = '',
  foot = '',
  onMount = null,
  dismissable = true,
  className = '',
} = {}) {
  const layer = document.getElementById('layer');
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal ${className}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <div>
          ${kicker ? `<div class="kicker">${esc(kicker)}</div>` : ''}
          <h3>${esc(title)}</h3>
        </div>
        <button class="modal-close" type="button" aria-label="닫기">
          <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <div class="modal-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>`;
  layer.appendChild(back);
  document.body.style.overflow = 'hidden';

  let closed = false;
  function close(opts) {
    if (closed) return;
    closed = true;
    const silent = !!(opts && opts.silent);
    back.style.animation = 'fade-in .18s ease reverse forwards';
    const i = stack.indexOf(close);
    if (i >= 0) stack.splice(i, 1);
    window.setTimeout(() => {
      back.remove();
      if (!stack.length) document.body.style.overflow = '';
    }, 170);
    if (onClose && !silent) onClose();
    notifyModal(stack.length > 0);
  }
  let onClose = null;

  const api = {
    root: back.querySelector('.modal'),
    body: back.querySelector('.modal-body'),
    foot: back.querySelector('.modal-foot'),
    close,
    setOnClose(fn) { onClose = fn; },
  };

  back.querySelector('.modal-close').addEventListener('click', () => { sfx.tap(); close(); });
  if (dismissable) {
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) close();
    });
  }
  stack.push(close);
  notifyModal(true);
  if (onMount) onMount(api);
  return api;
}

/* silent: 화면 전환 시처럼 onClose 콜백(확인 시트 resolve 등)까지 실행하지 않고 DOM만 정리 */
export function closeAllModals(opts = {}) {
  stack.slice().forEach((fn) => fn(opts));
}

export function hasOpenModal() {
  return stack.length > 0;
}

export function closeTopModal(opts = {}) {
  if (!stack.length) return false;
  const top = stack[stack.length - 1];
  top(opts);
  return true;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && stack.length) stack[stack.length - 1]();
});

/* ---------- 확인 시트 ---------- */
export function confirmSheet({
  title = '확인',
  text = '',
  confirmLabel = '확인',
  cancelLabel = '취소',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const api = openModal({
      kicker: 'CHECK',
      title,
      body: `<p class="dim" style="font-size:14.5px;line-height:1.7;word-break:keep-all">${text}</p>`,
      foot: `
        <button class="btn btn-ghost" data-act="cancel" type="button">${esc(cancelLabel)}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-gold'}" data-act="ok" type="button">${esc(confirmLabel)}</button>`,
    });
    api.setOnClose(() => { if (!settled) { settled = true; resolve(false); } });
    api.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => {
      settled = true; resolve(false); api.close();
    });
    api.foot.querySelector('[data-act="ok"]').addEventListener('click', () => {
      settled = true; sfx.tap(); resolve(true); api.close();
    });
  });
}

/* ---------- 커튼(한 기기 돌려쓰기 화면 넘김) ---------- */
export function showCurtain({ name = '', text = '', hint = '화면을 터치하면 계속합니다', tag = 'PASS THE DEVICE' } = {}) {
  return new Promise((resolve) => {
    const layer = document.getElementById('layer');
    const node = document.createElement('div');
    node.className = 'curtain';
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-modal', 'true');
    node.setAttribute('aria-label', name ? `${name} 차례 전환` : tag);
    node.innerHTML = `
      <div class="curtain-rings"></div>
      <div class="curtain-inner">
        <div class="curtain-eye">
          <svg viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/></svg>
        </div>
        <div class="eyebrow">${esc(tag)}</div>
        <div class="curtain-name">${name ? `<em>${esc(name)}</em>` : ''}</div>
        <div class="curtain-text">${text}</div>
        <div class="curtain-hint">${esc(hint)}</div>
      </div>`;
    layer.appendChild(node);
    document.body.style.overflow = 'hidden';

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      sfx.tap();
      node.style.transition = 'opacity .18s ease';
      node.style.opacity = '0';
      window.setTimeout(() => {
        node.remove();
        if (!stack.length) document.body.style.overflow = '';
        resolve();
      }, 170);
    };
    node.addEventListener('click', finish, { once: true });
    node.addEventListener('touchstart', (e) => { e.preventDefault(); finish(); }, { once: true, passive: false });
  });
}

/* ---------- 공용 턴 배너 (내 차례 / 상대 차례 / 대기) ---------- */
export function turnBannerHTML({ state = 'opp', label = '', detail = '' } = {}) {
  const isMine = state === 'mine' || state === 'solo';
  const isOpp = state === 'opp';
  const cls = isMine ? 'is-mine' : isOpp ? 'is-opp' : 'is-wait';
  const tag = label || (state === 'solo' ? '진행 중' : isMine ? '내 차례' : isOpp ? '상대 차례' : '대기 · 확인');
  const icon = isMine
    ? '<i class="tb-dot" aria-hidden="true"></i>'
    : (isOpp ? '<span class="tb-ico" aria-hidden="true">⏳</span>' : '<span class="tb-ico" aria-hidden="true">✓</span>');
  return `<div class="ma-turn-banner ${cls}" role="status" aria-live="polite">
    <span class="tb-pill">${icon}<b>${esc(tag)}</b></span>
    ${detail ? `<span class="tb-detail">${esc(detail)}</span>` : ''}
  </div>`;
}

/* ---------- 아이콘 ---------- */
export const icons = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  book: '<svg viewBox="0 0 24 24"><path d="M12 6.6C10.2 5.3 7.8 4.6 5 4.6v13.2c2.8 0 5.2.7 7 2 1.8-1.3 4.2-2 7-2V4.6c-2.8 0-5.2.7-7 2z"/><path d="M12 6.6v13.2"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4z"/><path d="M16 9a4.2 4.2 0 010 6"/><path d="M18.6 6.4a8 8 0 010 11.2"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4z"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H21a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 10-2.3 6.4"/><path d="M20 4v7h-7"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5l12 7.5-12 7.5z"/></svg>',
  users: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><path d="M16.5 5.5a3 3 0 010 5.4"/><path d="M18 14.6c1.9.7 3 2.4 3 4.6"/></svg>',
  device: '<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.4"/><path d="M11 18.5h2"/></svg>',
};
