/* ==========================================================================
   main.js — 부트스트랩 · 해시 라우터 · 상단/설정
   ========================================================================== */

import { $, esc, openModal, toast, icons } from './core/ui.js';
import { loadState, setPlayers, setPref } from './core/store.js';
import { setSound, soundOn, sfx } from './core/sfx.js';
import { APP_VERSION } from './data.js';
import { renderLobby } from './views/lobby.js';
import { renderStats } from './views/stats.js';
import { renderOnline, renderRoom } from './views/online.js';
import { currentSession, resumeRoom, normalizeCode } from './core/net.js';
import { mountBlackWhite } from './games/blackwhite.js';
import { mountIndianPoker } from './games/indianpoker.js';
import { mountTwoSidePoker } from './games/twosidepoker.js';
import { mountGyeolHap } from './games/gyeolhap.js';
import { mountSamePicture } from './games/samepicture.js';
import { mountMathPuzzle } from './games/mathpuzzle.js';
import { mountTwelve } from './games/twelve.js';
import { mountBetRps } from './games/betrps.js';
import { mountMonorail } from './games/monorail.js';
import { mountQuattro } from './games/quattro.js';
import { mountMinority } from './games/minority.js';

const screen = $('#screen');
let current = null;
let rafPending = false;

function parseHash() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean);
  return { segs, params: new URLSearchParams(queryPart || '') };
}

function teardown() {
  if (current && typeof current.destroy === 'function') {
    try { current.destroy(); } catch { /* noop */ }
  }
  current = null;
}

function render() {
  const { segs, params } = parseHash();
  const route = segs[0] || 'lobby';
  teardown();
  screen.innerHTML = '';

  const isGame = route === 'game';
  document.body.classList.toggle('is-game', isGame);
  updateTabs(route);
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });

  try {
    if (route === 'stats') {
      current = renderStats(screen, params);
    } else if (route === 'online') {
      current = renderOnline(screen, params, { go });
    } else if (route === 'room') {
      current = renderRoom(screen, params, { go });
    } else if (route === 'game') {
      const id = segs[1];
      if (params.get('mode') === 'online') {
        const code = normalizeCode(params.get('room') || '');
        const room = currentSession();
        if (!room || (code && room.code !== code)) {
          screen.innerHTML = `<div class="empty-state"><div class="big">🔗</div>방에 연결하는 중…</div>`;
          resumeRoom(code).then((s) => {
            if (s) render();
            else go(code ? `#/online?room=${code}` : '#/online');
          }).catch(() => go('#/online'));
          return;
        }
      }
      const gameCtx = { go, room: currentSession() };
      if (id === 'blackwhite') current = mountBlackWhite(screen, params, gameCtx);
      else if (id === 'indianpoker') current = mountIndianPoker(screen, params, gameCtx);
      else if (id === 'twosidepoker') current = mountTwoSidePoker(screen, params, gameCtx);
      else if (id === 'gyeolhap') current = mountGyeolHap(screen, params, gameCtx);
      else if (id === 'samepicture') current = mountSamePicture(screen, params, gameCtx);
      else if (id === 'mathpuzzle') current = mountMathPuzzle(screen, params, gameCtx);
      else if (id === 'twelve') current = mountTwelve(screen, params, gameCtx);
      else if (id === 'betrps') current = mountBetRps(screen, params, gameCtx);
      else if (id === 'monorail') current = mountMonorail(screen, params, gameCtx);
      else if (id === 'quattro') current = mountQuattro(screen, params, gameCtx);
      else if (id === 'minority') current = mountMinority(screen, params, gameCtx);
      else { go('#/lobby'); return; }
    } else {
      current = renderLobby(screen, params, { go, room: currentSession() });
    }
  } catch (err) {
    console.error('[mind-arena] render failed', err);
    screen.innerHTML = `<div class="empty-state"><div class="big">⚠️</div>화면을 여는 중 문제가 발생했습니다.<br><button class="btn btn-ghost" style="margin-top:14px" onclick="location.hash='#/lobby'">로비로</button></div>`;
  }
}

function updateTabs(route) {
  const tab = route === 'stats' ? 'stats' : route === 'game' || route === 'room' ? '' : route === 'online' ? 'online' : 'lobby';
  document.querySelectorAll('.tabbar a').forEach((a) => {
    a.classList.toggle('is-active', a.dataset.tab === tab);
  });
  document.getElementById('tabbar').style.display = route === 'game' || route === 'room' ? 'none' : '';
}

export function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function onHashChange() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    render();
  });
}

/* ---------- 상단 버튼 ---------- */
function paintSoundBtn() {
  const btn = $('#btn-sound');
  if (!btn) return;
  const on = soundOn();
  btn.innerHTML = on ? icons.sound : icons.mute;
  btn.classList.toggle('is-on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.setAttribute('aria-label', on ? '효과음 끄기' : '효과음 켜기');
}

function openSettings() {
  const state = loadState();
  const api = openModal({
    kicker: 'SETTINGS',
    title: '플레이어 설정',
    body: `
      <div style="display:flex;flex-direction:column;gap:14px">
        <div class="field">
          <label for="st-me">AI 대전에서 부를 이름</label>
          <input class="input" id="st-me" maxlength="10" value="${esc(state.players.me)}" placeholder="나">
        </div>
        <div class="name-row">
          <div class="field">
            <label for="st-p1">돌려쓰기 · 플레이어 1</label>
            <input class="input" id="st-p1" maxlength="10" value="${esc(state.players.p1)}">
          </div>
          <div class="field">
            <label for="st-p2">돌려쓰기 · 플레이어 2</label>
            <input class="input" id="st-p2" maxlength="10" value="${esc(state.players.p2)}">
          </div>
        </div>
        <div class="setup-note">
          이름은 이 기기에만 저장됩니다. 전적·연승 기록도 함께 남습니다.
        </div>
        <button class="btn btn-ghost btn-block" id="st-sound" type="button">효과음: ${soundOn() ? '켜짐' : '꺼짐'}</button>
      </div>`,
    foot: `<button class="btn btn-ghost" data-act="close" type="button">닫기</button>
           <button class="btn btn-gold" data-act="save" type="button">저장</button>`,
  });

  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
  api.body.querySelector('#st-sound').addEventListener('click', (e) => {
    const next = !soundOn();
    setSound(next);
    setPref('sound', next);
    e.currentTarget.textContent = `효과음: ${next ? '켜짐' : '꺼짐'}`;
    paintSoundBtn();
    if (next) sfx.tap();
  });
  api.foot.querySelector('[data-act="save"]').addEventListener('click', () => {
    const me = (api.body.querySelector('#st-me').value || '').trim() || '나';
    const p1 = (api.body.querySelector('#st-p1').value || '').trim() || '플레이어 1';
    const p2 = (api.body.querySelector('#st-p2').value || '').trim() || '플레이어 2';
    setPlayers({ me, p1, p2 });
    api.close();
    toast('이름을 저장했습니다');
    sfx.tap();
  });
}

/* ---------- 부트 ---------- */
function boot() {
  const state = loadState();
  setSound(state.prefs.sound !== false);
  paintSoundBtn();
  $('#btn-settings').innerHTML = icons.gear;

  $('#btn-sound').addEventListener('click', () => {
    const next = !soundOn();
    setSound(next);
    setPref('sound', next);
    paintSoundBtn();
    if (next) sfx.tap();
    toast(next ? '효과음 켜짐' : '효과음 꺼짐', 1200);
  });
  $('#btn-settings').addEventListener('click', () => { sfx.tap(); openSettings(); });

  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('ma:room-closed', () => {
    toast('방이 종료되었습니다', 2200);
    if (/^#\/(game|room)/.test(location.hash)) location.hash = '#/online';
  });
  // 초대 링크(https://…/mind-arena/?room=ABC123)로 들어온 경우
  const deepRoom = normalizeCode(new URLSearchParams(location.search).get('room') || '');
  if (deepRoom) {
    location.replace(`#/online?room=${deepRoom}`);
  } else if (!location.hash) location.replace('#/lobby');
  render();

  // PWA 서비스 워커 (https 에서만)
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) paintSoundBtn();
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
