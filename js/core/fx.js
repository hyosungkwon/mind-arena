/* ==========================================================================
   core/fx.js — 방송 스튜디오 승리/패배 비주얼 연출 (v2.4.0)
   · 외부 라이브러리 없이 CSS 애니메이션 + 경량 파티클로 60fps 유지
   · sfx.win() / sfx.lose()의 'ma:fx' 이벤트를 수신해 전 게임(11종)에 자동 적용
   ========================================================================== */

const COLORS = ['#f6e1a4', '#d9b65f', '#63e6ff', '#b49bff', '#3fe0a1'];

export function isReducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function celebrate() {
  if (typeof document === 'undefined' || !document.body) return;
  const old = document.getElementById('ma-fx-overlay');
  if (old) old.remove();

  const reduced = isReducedMotion();
  const host = document.createElement('div');
  host.id = 'ma-fx-overlay';
  host.className = reduced ? 'fx-overlay fx-win is-reduced' : 'fx-overlay fx-win';
  host.setAttribute('aria-hidden', 'true');
  host.dataset.reduced = reduced ? '1' : '0';

  if (!reduced) {
    const count = 24;
    for (let i = 0; i < count; i += 1) {
      const p = document.createElement('i');
      p.className = 'fx-conf';
      const left = 10 + Math.random() * 80;
      const dx = (Math.random() - 0.5) * 140;
      const rot = Math.round((Math.random() - 0.5) * 520);
      const delay = (Math.random() * 0.24).toFixed(2);
      const dur = (1.1 + Math.random() * 0.55).toFixed(2);
      p.style.left = `${left}%`;
      p.style.background = COLORS[i % COLORS.length];
      p.style.setProperty('--dx', `${Math.round(dx)}px`);
      p.style.setProperty('--rot', `${rot}deg`);
      p.style.animationDelay = `${delay}s`;
      p.style.animationDuration = `${dur}s`;
      host.appendChild(p);
    }
  }

  document.body.appendChild(host);
  window.setTimeout(() => {
    if (host.parentNode) host.remove();
  }, reduced ? 450 : 1750);
}

export function defeat() {
  if (typeof document === 'undefined' || !document.body) return;
  const old = document.getElementById('ma-fx-overlay');
  if (old) old.remove();

  const reduced = isReducedMotion();
  const host = document.createElement('div');
  host.id = 'ma-fx-overlay';
  host.className = reduced ? 'fx-overlay fx-lose is-reduced' : 'fx-overlay fx-lose';
  host.setAttribute('aria-hidden', 'true');
  host.dataset.reduced = reduced ? '1' : '0';
  document.body.appendChild(host);
  window.setTimeout(() => {
    if (host.parentNode) host.remove();
  }, reduced ? 350 : 950);
}

let wired = false;
export function initFx() {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  window.addEventListener('ma:fx', (e) => {
    const kind = e && e.detail;
    if (kind === 'win') celebrate();
    else if (kind === 'lose') defeat();
  });
}
