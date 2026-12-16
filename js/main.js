/* ==========================================================================
   main.js — 부트스트랩 · 해시 라우터 · 상단/설정
   ========================================================================== */

import { $, esc, openModal, toast, icons, closeAllModals, hasOpenModal, closeTopModal } from './core/ui.js';
import { loadState, setPlayers, setPref, hiddenAutoRuleCount, resetAutoRules } from './core/store.js';
import { setSound, soundOn, setBgm, bgmOn, sfx } from './core/sfx.js';
import { initFx } from './core/fx.js';
import { getAccountState, linkOrSignInGoogle, signOutGoogleToAnon, initAuthSync } from './core/auth.js';
import { myAvatar, renderAvatarSVG, openAvatarModal } from './core/avatar.js';
import { SKINS, HATS } from './core/avatar-skins.js';
import { mountGameSocial } from './core/social.js';
import { APP_VERSION } from './data.js';
import { renderLobby, maybeOpenAutoRules } from './views/lobby.js';
import { renderStats } from './views/stats.js';
import { renderOnline, renderRoom } from './views/online.js';
import {
  currentSession, resumeRoomDetailed, readSavedRoomSession, clearSavedRoomSession,
  normalizeCode, closeSession, clearNetStatus,
} from './core/net.js';
import { mountOnlineGuard, abandonOnlineMatch } from './core/online-guard.js';
import { isMatchFinishing, resetOnlineRecord } from './core/netplay.js';
import { rewardMatchCoins, formatCoins } from './core/wallet.js';
import { rewardMatchPassXp } from './core/seasonpass.js';

/** 50종 게임 모듈 동적 로더 — 로비 첫 로드 시 게임 코드를 받지 않고 진입 시에만 import */
const GAME_LOADERS = {
  blackwhite: () => import('./games/blackwhite.js').then((m) => m.mountBlackWhite),
  blackwhite2: () => import('./games/blackwhite2.js').then((m) => m.mountBlackWhite2),
  secretnumber: () => import('./games/secretnumber.js').then((m) => m.mountSecretNumber),
  indianholdem: () => import('./games/indianholdem.js').then((m) => m.mountIndianHoldem),
  gradation: () => import('./games/gradation.js').then((m) => m.mountGradation),
  formula: () => import('./games/formula.js').then((m) => m.mountFormula),
  memorymaze: () => import('./games/memorymaze.js').then((m) => m.mountMemoryMaze),
  doubleplan: () => import('./games/doubleplan.js').then((m) => m.mountDoublePlan),
  mineforget: () => import('./games/mineforget.js').then((m) => m.mountMineForget),
  lovewins: () => import('./games/lovewins.js').then((m) => m.mountLoveWins),
  colorlink: () => import('./games/colorlink.js').then((m) => m.mountColorLink),
  indianpoker: () => import('./games/indianpoker.js').then((m) => m.mountIndianPoker),
  twosidepoker: () => import('./games/twosidepoker.js').then((m) => m.mountTwoSidePoker),
  gyeolhap: () => import('./games/gyeolhap.js').then((m) => m.mountGyeolHap),
  samepicture: () => import('./games/samepicture.js').then((m) => m.mountSamePicture),
  mathpuzzle: () => import('./games/mathpuzzle.js').then((m) => m.mountMathPuzzle),
  twelve: () => import('./games/twelve.js').then((m) => m.mountTwelve),
  betrps: () => import('./games/betrps.js').then((m) => m.mountBetRps),
  monorail: () => import('./games/monorail.js').then((m) => m.mountMonorail),
  quattro: () => import('./games/quattro.js').then((m) => m.mountQuattro),
  minority: () => import('./games/minority.js').then((m) => m.mountMinority),
  yut: () => import('./games/yut.js').then((m) => m.mountYut),
  society: () => import('./games/society.js').then((m) => m.mountSociety),
  memento: () => import('./games/memento.js').then((m) => m.mountMemento),
  wallgo: () => import('./games/wallgo.js').then((m) => m.mountWallGo),
  minusauction: () => import('./games/minusauction.js').then((m) => m.mountMinusAuction),
  gemauction: () => import('./games/gemauction.js').then((m) => m.mountGemAuction),
  auctionbingo: () => import('./games/auctionbingo.js').then((m) => m.mountAuctionBingo),
  constellation: () => import('./games/constellation.js').then((m) => m.mountConstellation),
  fakederby: () => import('./games/fakederby.js').then((m) => m.mountFakeDerby),
  spymafia: () => import('./games/spymafia.js').then((m) => m.mountSpyMafia),
  virusgame: () => import('./games/virusgame.js').then((m) => m.mountVirusGame),
  rulerace: () => import('./games/rulerace.js').then((m) => m.mountRuleRace),
  corruptcops: () => import('./games/corruptcops.js').then((m) => m.mountCorruptCops),
  pointgomoku: () => import('./games/pointgomoku.js').then((m) => m.mountPointGomoku),
  cardjangki: () => import('./games/cardjangki.js').then((m) => m.mountCardJangki),
  yuttactics: () => import('./games/yuttactics.js').then((m) => m.mountYutTactics),
  betblackwhite: () => import('./games/betblackwhite.js').then((m) => m.mountBetBlackWhite),
  secretprop: () => import('./games/secretprop.js').then((m) => m.mountSecretProp),
  formulahighlow: () => import('./games/formulahighlow.js').then((m) => m.mountFormulaHighLow),
  russianroulette: () => import('./games/russianroulette.js').then((m) => m.mountRussianRoulette),
  heavy13: () => import('./games/heavy13.js').then((m) => m.mountHeavy13),
  stormmarket: () => import('./games/stormmarket.js').then((m) => m.mountStormMarket),
  minershare: () => import('./games/minershare.js').then((m) => m.mountMinerShare),
  feastfamine: () => import('./games/feastfamine.js').then((m) => m.mountFeastFamine),
  investdonate: () => import('./games/investdonate.js').then((m) => m.mountInvestDonate),
  zombietag: () => import('./games/zombietag.js').then((m) => m.mountZombieTag),
  identityswap: () => import('./games/identityswap.js').then((m) => m.mountIdentitySwap),
  loyalists: () => import('./games/loyalists.js').then((m) => m.mountLoyalists),
  monsterrace: () => import('./games/monsterrace.js').then((m) => m.mountMonsterRace),
  numberjangki: () => import('./games/numberjangki.js').then((m) => m.mountNumberJangki),
  mancala: () => import('./games/mancala.js').then((m) => m.mountMancala),
  seedpoker: () => import('./games/seedpoker.js').then((m) => m.mountSeedPoker),
  mysteryexchange: () => import('./games/mysteryexchange.js').then((m) => m.mountMysteryExchange),
  mysterysign: () => import('./games/mysterysign.js').then((m) => m.mountMysterySign),
  garnetthief: () => import('./games/garnetthief.js').then((m) => m.mountGarnetThief),
  hiddenword: () => import('./games/hiddenword.js').then((m) => m.mountHiddenWord),
  hitstay: () => import('./games/hitstay.js').then((m) => m.mountHitStay),
  piggybank: () => import('./games/piggybank.js').then((m) => m.mountPiggyBank),
  sniperholdem: () => import('./games/sniperholdem.js').then((m) => m.mountSniperHoldem),
  minusone: () => import('./games/minusone.js').then((m) => m.mountMinusOne),
  foodchain: () => import('./games/foodchain.js').then((m) => m.mountFoodChain),
  wallgo2: () => import('./games/wallgo2.js').then((m) => m.mountWallGo2),
  chainauction: () => import('./games/chainauction.js').then((m) => m.mountChainAuction),
  suspicionbet: () => import('./games/suspicionbet.js').then((m) => m.mountSuspicionBet),
  elevator: () => import('./games/elevator.js').then((m) => m.mountElevator),
  erclinic: () => import('./games/erclinic.js').then((m) => m.mountErClinic),
};

const screen = $('#screen');
let current = null;
let socialOverlay = null;
let rafPending = false;
let mountedOnline = null; // 진행 중인 온라인 게임(화면을 떠날 때 몰수 처리 판단용)
let renderSeq = 0; // 동적 import 경합 방지 토큰
let activeGame = null; // 현재 마운트된 게임 화면 정보(모바일 뒤로가기 가드용)
let leaveModalOpen = false;
let suppressHashOnce = false;
const BACK_EXIT_WINDOW_MS = 2000;
const BACK_DEBOUNCE_MS = 220;

let navSeq = 0;
let currentNavSeq = 0;
let currentNavDepth = 0;
let lastBackHandledAt = 0;
let lastExitPromptAt = 0;
let exitingApp = false;
let currentRouteHash = '';
let currentRouteHref = '';

function normalizeHash(hash) {
  const raw = String(hash || '').trim();
  if (!raw) return '#/lobby';
  return raw.startsWith('#') ? raw : `#/${raw.replace(/^\/+/, '')}`;
}

function buildHref(hash) {
  return `${location.pathname}${location.search}${normalizeHash(hash)}`;
}

function parseHashString(hashStr) {
  const raw = (hashStr || '').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean);
  return { segs, params: new URLSearchParams(queryPart || '') };
}

function stampHistorySeq() {
  try {
    const st = history.state;
    if (st && typeof st.maSeq === 'number') {
      currentNavSeq = st.maSeq;
      if (typeof st.maDepth === 'number') currentNavDepth = st.maDepth;
      if (st.maSeq > navSeq) navSeq = st.maSeq;
      return;
    }
    const next = ++navSeq;
    const depth = currentNavDepth + (navSeq > 1 ? 1 : 0);
    const guardFlags = depth >= 1 ? { __backGuard: true, maBackGuard: true } : { maBase: true };
    history.replaceState(
      { ...(st && typeof st === 'object' ? st : {}), ...guardFlags, hash: location.hash || '#/lobby', maSeq: next, maDepth: depth },
      '',
      location.href,
    );
    currentNavSeq = next;
    currentNavDepth = depth;
  } catch { /* noop */ }
}

function isScreenOnSetupOrResult() {
  if (!screen) return true;
  if (screen.querySelector('.setup, .online-wait')) return true;
  if (screen.querySelector('.result, .result-screen, .result-card, .result-hero, .res-card, .end-card, [data-act="rematch"], [data-act="again"]')) return true;
  return false;
}

function isActiveMatchPlaying() {
  if (!activeGame) return false;
  if (activeGame.isOnline) {
    if (!mountedOnline || !mountedOnline.room) return false;
    const rm = mountedOnline.room;
    if (rm.isSpectator || rm._closed) return false;
    const st = (rm.meta && rm.meta.status) || '';
    return st === 'playing' && !isMatchFinishing(rm) && !rm.__forfeitSettled;
  }
  return !isScreenOnSetupOrResult();
}

function armBackGuard(hash = location.hash, href = location.href, { force = false } = {}) {
  try {
    if (exitingApp || window.__maAllowLeaveOnce) return;
    const targetHash = normalizeHash(hash || location.hash);
    const targetHref = href || buildHref(targetHash);
    const st = history.state;
    if (!force && st && st.__backGuard && typeof st.maSeq === 'number') {
      currentNavSeq = st.maSeq;
      if (typeof st.maDepth === 'number') currentNavDepth = st.maDepth;
      if (st.hash !== targetHash || location.href !== targetHref) {
        history.replaceState(
          { ...st, __backGuard: true, maBackGuard: true, hash: targetHash, maSeq: st.maSeq, maDepth: currentNavDepth },
          '',
          targetHref,
        );
      }
      return;
    }
    stampHistorySeq();
    const gSeq = ++navSeq;
    const gDepth = currentNavDepth + 1;
    history.pushState(
      { __backGuard: true, maBackGuard: true, hash: targetHash, maSeq: gSeq, maDepth: gDepth },
      '',
      targetHref,
    );
    currentNavSeq = gSeq;
    currentNavDepth = gDepth;
  } catch { /* noop */ }
}

function openLeaveConfirmModal({ isOnline = false, room = null, targetHash = '' } = {}) {
  if (leaveModalOpen) return;
  leaveModalOpen = true;
  const fallbackTarget = isOnline
    ? (room && room.code ? `#/room/${room.code}` : '#/online')
    : '#/lobby';
  const dest = targetHash || fallbackTarget;

  const api = openModal({
    kicker: isOnline ? 'LEAVE MATCH · 나가기 확인' : 'LEAVE GAME · 나가기 확인',
    title: isOnline ? '대전에서 나갈까요?' : '게임에서 나갈까요?',
    body: isOnline
      ? `<p style="margin:0;color:var(--ink-dim);font-size:14px;line-height:1.68">
          지금 나가면 <b style="color:var(--crimson)">패배(몰수패)</b>로 처리되며,<br>
          상대방은 <b style="color:var(--green)">승리(몰수승)</b>로 즉시 반영됩니다.<br>
          <span style="display:block;margin-top:8px;font-size:12px;color:var(--ink-mute)">※ 네트워크 끊김 등 예기치 않은 이탈은 기존처럼 15초 재접속 유예가 적용됩니다.</span>
        </p>`
      : `<p style="margin:0;color:var(--ink-dim);font-size:14px;line-height:1.68">진행 중인 게임에서 나가면 현재 판이 종료됩니다.<br>정말 나가시겠습니까?</p>`,
    foot: isOnline
      ? `<button class="btn btn-ghost" data-act="stay" type="button">아니오</button>
         <button class="btn btn-danger" data-act="leave" type="button">예 · 나가기 (패배)</button>`
      : `<button class="btn btn-ghost" data-act="stay" type="button">아니오</button>
         <button class="btn btn-gold" data-act="leave" type="button">예 · 나가기</button>`,
  });

  const backEl = api.root && api.root.parentElement;
  if (backEl) {
    backEl.dataset.leaveModal = '1';
    backEl.style.zIndex = '110';
  }
  api.setOnClose(() => { leaveModalOpen = false; });

  api.foot.querySelector('[data-act="stay"]').addEventListener('click', () => {
    sfx.tap();
    api.close();
  });

  const leaveBtn = api.foot.querySelector('[data-act="leave"]');
  leaveBtn.addEventListener('click', async () => {
    sfx.tap();
    leaveBtn.disabled = true;
    if (isOnline && room) {
      try { await abandonOnlineMatch(room, { explicit: true }); } catch { /* noop */ }
    }
    suppressHashOnce = false;
    window.__maAllowLeaveOnce = true;
    api.close();
    go(dest);
  });
}

function parseHash() {
  return parseHashString(location.hash);
}

function teardown() {
  renderSeq += 1;
  document.body.classList.remove('is-spectator');
  /* 화면을 떠날 때 남아 있는 모달·커튼도 함께 정리한다.
     (뒤로가기나 해시 이동으로 화면이 바뀌면 레이어가 덮인 채 남아 조작을 막던 문제) */
  closeAllModals({ silent: true });
  document.querySelectorAll('#layer .modal-back, #layer .curtain').forEach((n) => n.remove());
  document.body.style.overflow = '';
  const specBar = document.getElementById('ma-spec-bar');
  if (specBar) {
    if (typeof specBar._cleanup === 'function') { try { specBar._cleanup(); } catch { /* noop */ } }
    if (typeof specBar._offSpec === 'function') { try { specBar._offSpec(); } catch { /* noop */ } }
    specBar.remove();
  }
  if (socialOverlay && typeof socialOverlay.destroy === 'function') {
    try { socialOverlay.destroy(); } catch { /* noop */ }
  }
  socialOverlay = null;
  if (current && typeof current.destroy === 'function') {
    try { current.destroy(); } catch { /* noop */ }
  }
  if (mountedOnline && mountedOnline.guard) {
    try { mountedOnline.guard.destroy(); } catch { /* noop */ }
  }
  mountedOnline = null;
  activeGame = null;
  current = null;
}

function render() {
  stampHistorySeq();
  const { segs, params } = parseHash();
  const route = segs[0] || 'lobby';
  currentRouteHash = normalizeHash(location.hash);
  currentRouteHref = location.href;
  if (route !== 'lobby') lastExitPromptAt = 0;
  /* 화면을 떠나는 순간에도 진행 중이던 온라인 판이면 몰수패로 정산한다.
     (뒤로가기·해시 이동처럼 게임 화면의 나가기 버튼을 거치지 않는 경우 포함) */
  if (mountedOnline) {
    const sameGame = route === 'game'
      && segs[1] === mountedOnline.id
      && normalizeCode(params.get('room') || '') === mountedOnline.code;
    if (!sameGame) {
      try { abandonOnlineMatch(mountedOnline.room); } catch { /* noop */ }
    }
  }
  teardown();
  screen.innerHTML = '';

  const isGame = route === 'game';
  document.body.classList.toggle('is-game', isGame);
  updateTabs(route);
  screen.classList.remove('screen-enter');
  void screen.offsetWidth;
  screen.classList.add('screen-enter');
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
      if (params.get('mode') === 'local') params.set('mode', 'ai');
      if (params.get('mode') === 'online') {
        const saved = readSavedRoomSession();
        const code = normalizeCode(params.get('room') || (saved && saved.room) || '');
        const room = currentSession();
        if (!room || (code && room.code !== code)) {
          screen.innerHTML = `<div class="empty-state"><div class="big">🔗</div>방에 연결하는 중…</div>`;
          resumeRoomDetailed(code).then((res) => {
            if (res && res.ok && res.session) {
              clearNetStatus();
              render();
            } else if (res && (res.reason === 'ended' || res.reason === 'closed' || res.reason === 'not_found')) {
              clearSavedRoomSession();
              toast('방이 끝났습니다', 2200);
              go('#/lobby');
            } else {
              go(code ? `#/online?room=${code}` : '#/online');
            }
          }).catch(() => {
            toast('방이 끝났습니다', 2200);
            go('#/lobby');
          });
          return;
        }
      }
      const loader = GAME_LOADERS[id];
      if (!loader) { go('#/lobby'); return; }
      const seq = renderSeq;
      const isOnlineMode = params.get('mode') === 'online';
      const gameGo = (target) => {
        if (window.__maAllowLeaveOnce) {
          go(target);
          return;
        }
        const sameGame = typeof target === 'string' && target.startsWith(`#/game/${id}`);
        if (!sameGame && isActiveMatchPlaying()) {
          openLeaveConfirmModal({
            isOnline: isOnlineMode,
            room: mountedOnline ? mountedOnline.room : null,
            targetHash: target,
          });
          return;
        }
        go(target);
      };
      const gameCtx = {
        go: gameGo,
        confirmLeave: openLeaveConfirmModal,
        room: currentSession(),
      };
      activeGame = {
        id,
        hash: location.hash,
        href: location.href,
        isOnline: isOnlineMode,
        code: normalizeCode(params.get('room') || ''),
      };
      if (isOnlineMode) armBackGuard(location.hash, location.href);
      screen.innerHTML = `<div class="empty-state"><div class="big">⏳</div>게임을 불러오는 중…</div>`;
      loader().then((mountFn) => {
        if (seq !== renderSeq) return;
        if (typeof mountFn !== 'function') { go('#/lobby'); return; }
        screen.innerHTML = '';
        const isSpecGame = params.get('mode') === 'online' && !!(gameCtx.room && gameCtx.room.isSpectator);
        document.body.classList.toggle('is-spectator', isSpecGame);
        if (isSpecGame) {
          const sb = document.createElement('div');
          sb.id = 'ma-spec-bar';
          sb.className = 'spec-bar';
          const paintSpecBar = (cnt = gameCtx.room.spectatorCount || 1) => {
            const span = sb.querySelector('[data-spec-txt]');
            if (span) span.innerHTML = `<b>👁 관전 모드</b> · 실시간 중계 시청 중 (${esc(gameCtx.room.code)} · ${Math.max(1, cnt)}명)`;
          };
          sb.innerHTML = `<span data-spec-txt></span><button type="button" class="btn btn-ghost btn-sm" id="ma-spec-leave">나가기</button>`;
          paintSpecBar();
          sb.querySelector('#ma-spec-leave').addEventListener('click', () => {
            sfx.tap();
            closeSession({ silent: true }).finally(() => go('#/online'));
          });
          const specUnsubs = [];
          let specHostTimer = 0;
          let specLeaving = false;
          const leaveSpecClean = (msg) => {
            if (specLeaving) return;
            specLeaving = true;
            if (specHostTimer) { window.clearTimeout(specHostTimer); specHostTimer = 0; }
            clearNetStatus();
            toast(msg, 2400);
            closeSession({ silent: true }).finally(() => go('#/online'));
          };
          if (typeof gameCtx.room.onSpectators === 'function') {
            specUnsubs.push(gameCtx.room.onSpectators((cnt) => paintSpecBar(cnt)));
          }
          if (typeof gameCtx.room.onClosed === 'function') {
            specUnsubs.push(gameCtx.room.onClosed(() => leaveSpecClean('호스트가 방을 종료했습니다')));
          }
          if (typeof gameCtx.room.onMetaChange === 'function') {
            specUnsubs.push(gameCtx.room.onMetaChange((m) => {
              if (!m) return;
              if (m.status === 'closed') {
                leaveSpecClean('호스트가 방을 종료했습니다');
                return;
              }
              try {
                const ab = m.abandon ? (typeof m.abandon === 'string' ? JSON.parse(m.abandon) : m.abandon) : null;
                if (ab && ab.seat === 'A') {
                  leaveSpecClean('호스트가 방을 떠나 관전을 종료합니다');
                }
              } catch { /* noop */ }
            }));
          }
          if (typeof gameCtx.room.onPresence === 'function') {
            specUnsubs.push(gameCtx.room.onPresence(() => {
              const hostOnline = !!(gameCtx.room.peers && gameCtx.room.peers.A && gameCtx.room.peers.A.online);
              if (hostOnline) {
                if (specHostTimer) { window.clearTimeout(specHostTimer); specHostTimer = 0; }
                clearNetStatus();
                return;
              }
              if (specHostTimer || specLeaving) return;
              specHostTimer = window.setTimeout(() => {
                specHostTimer = 0;
                const stillOnline = !!(gameCtx.room.peers && gameCtx.room.peers.A && gameCtx.room.peers.A.online);
                if (!stillOnline) leaveSpecClean('호스트가 방을 떠나 관전을 종료합니다');
              }, 15000);
            }));
          }
          sb._cleanup = () => {
            if (specHostTimer) { window.clearTimeout(specHostTimer); specHostTimer = 0; }
            specUnsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
          };
          document.body.appendChild(sb);
        }
        current = mountFn(screen, params, gameCtx);
        if (params.get('mode') === 'online' && gameCtx.room && !gameCtx.room.isSpectator) {
          mountedOnline = {
            id,
            code: gameCtx.room.code,
            room: gameCtx.room,
            guard: mountOnlineGuard({ room: gameCtx.room, ctx: { go }, gameId: id }),
          };
        }
        const st = loadState();
        socialOverlay = mountGameSocial({
          mode: params.get('mode') || 'ai',
          room: gameCtx.room,
          persona: (st.prefs && st.prefs.lastPersona) || 'cautious',
        });
        // 게임 진입 시 기본 룰 자동 표시 (다시 보지 않기 미선택 게임 · ?norules=1 테스트 예외)
        if (!new URLSearchParams(location.search).has('norules')) {
          maybeOpenAutoRules(id);
        }
      }).catch((err) => {
        if (seq !== renderSeq) return;
        console.error('[mind-arena] dynamic game load failed', id, err);
        screen.innerHTML = `<div class="empty-state"><div class="big">⚠️</div>게임을 불러오는 중 문제가 발생했습니다.<br><button class="btn btn-ghost" style="margin-top:14px" onclick="location.hash='#/lobby'">로비로</button></div>`;
      });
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
  const targetHash = normalizeHash(hash);
  if (location.hash === targetHash) {
    window.__maAllowLeaveOnce = false;
    render();
    return;
  }
  const targetHref = buildHref(targetHash);
  const st = history.state;
  if (st && st.__backGuard && typeof st.maSeq === 'number') {
    try {
      history.replaceState(
        { ...st, __backGuard: true, maBackGuard: true, hash: targetHash, maSeq: st.maSeq, maDepth: currentNavDepth },
        '',
        targetHref,
      );
      window.__maAllowLeaveOnce = false;
      lastExitPromptAt = 0;
      render();
      return;
    } catch { /* fallback to hash assignment */ }
  }
  lastExitPromptAt = 0;
  location.hash = targetHash;
}

function suppressNextHashChangeIfNeeded(prevHash) {
  if (location.hash !== prevHash) {
    suppressHashOnce = true;
    window.setTimeout(() => { suppressHashOnce = false; }, 80);
  }
}

function onPopState(e) {
  if (exitingApp) return;

  const st = e && e.state;
  const stSeq = st && typeof st.maSeq === 'number' ? st.maSeq : null;
  const stDepth = st && typeof st.maDepth === 'number' ? st.maDepth : 0;
  const isBackward = stSeq !== null && stSeq < currentNavSeq;
  if (stSeq !== null) {
    currentNavSeq = stSeq;
    currentNavDepth = stDepth;
  }

  if (window.__maAllowLeaveOnce) {
    window.__maAllowLeaveOnce = false;
    return;
  }
  // 프로그래밍 방식의 location.hash 변경(stSeq === null)이나 앞으로가기는 onHashChange에 맡긴다
  if (!isBackward) return;

  const now = Date.now();
  const prevHash = currentRouteHash || '#/lobby';
  const prevHref = currentRouteHref || buildHref(prevHash);

  // 220ms 내 연속 뒤로가기 중복 처리 방지 (가드는 복구해 이탈 차단)
  if (now - lastBackHandledAt < BACK_DEBOUNCE_MS) {
    suppressNextHashChangeIfNeeded(prevHash);
    armBackGuard(prevHash, prevHref, { force: true });
    return;
  }
  lastBackHandledAt = now;

  // [우선순위 1] 열려 있는 모달·팝업·바텀시트·드로어가 있으면 최상단 1개만 닫는다
  if (hasOpenModal()) {
    suppressNextHashChangeIfNeeded(prevHash);
    closeTopModal();
    armBackGuard(prevHash, prevHref, { force: true });
    return;
  }
  if (socialOverlay && typeof socialOverlay.isOpen === 'function' && socialOverlay.isOpen()) {
    suppressNextHashChangeIfNeeded(prevHash);
    socialOverlay.close();
    armBackGuard(prevHash, prevHref, { force: true });
    return;
  }

  // [우선순위 2] 게임 화면
  if (activeGame) {
    if (isActiveMatchPlaying()) {
      // 진행 중인 게임(온라인·AI)은 화면을 유지하고 나가기 확인 모달을 띄운다
      const fallbackDest = activeGame.isOnline
        ? (activeGame.code ? `#/room/${activeGame.code}` : '#/online')
        : '#/lobby';
      const targetHash = location.hash && location.hash !== activeGame.hash
        ? location.hash
        : fallbackDest;
      suppressNextHashChangeIfNeeded(activeGame.hash);
      armBackGuard(activeGame.hash, activeGame.href, { force: true });
      openLeaveConfirmModal({
        isOnline: activeGame.isOnline,
        room: mountedOnline ? mountedOnline.room : null,
        targetHash,
      });
      return;
    }
    // 설정·결과·관전 화면에서는 확인 팝업 없이 뒤로가기 1회로 복귀한다
    const isSpec = activeGame.isOnline && currentSession() && currentSession().isSpectator;
    const dest = activeGame.isOnline
      ? (isSpec ? '#/online' : (activeGame.code ? `#/room/${activeGame.code}` : '#/online'))
      : '#/lobby';
    suppressNextHashChangeIfNeeded(prevHash);
    if (isSpec) closeSession({ silent: true }).catch(() => {});
    lastExitPromptAt = 0;
    armBackGuard(dest, buildHref(dest), { force: true });
    render();
    return;
  }

  // [우선순위 2b] 서브 화면(#/stats, #/online, #/room/...)에서는 기본 화면(#/lobby 또는 #/online)으로 복귀
  const { segs } = parseHashString(prevHash);
  const prevRoute = segs[0] || 'lobby';
  if (prevRoute !== 'lobby') {
    const dest = prevRoute === 'room' ? '#/online' : '#/lobby';
    suppressNextHashChangeIfNeeded(prevHash);
    lastExitPromptAt = 0;
    armBackGuard(dest, buildHref(dest), { force: true });
    render();
    return;
  }

  // [우선순위 3] 메인(#/lobby) 초기 상태:
  // 2초 이내 재입력 시 가드·베이스 엔트리를 소진하며 실제 이탈, 아니면 토스트 후 가드 재장착
  if (lastExitPromptAt > 0 && (now - lastExitPromptAt) <= BACK_EXIT_WINDOW_MS) {
    exitingApp = true;
    lastExitPromptAt = 0;
    const steps = -(currentNavDepth + 1);
    try {
      if (steps === -1) history.back();
      else history.go(steps);
    } catch {
      try { history.back(); } catch { /* noop */ }
    }
    return;
  }

  lastExitPromptAt = now;
  suppressNextHashChangeIfNeeded(prevHash);
  armBackGuard(prevHash, prevHref, { force: true });
  toast('한 번 더 누르면 나갑니다', BACK_EXIT_WINDOW_MS);
}

function onHashChange() {
  if (exitingApp) return;
  if (suppressHashOnce) {
    suppressHashOnce = false;
    return;
  }
  if (window.__maAllowLeaveOnce) {
    window.__maAllowLeaveOnce = false;
  } else if (activeGame && activeGame.isOnline && isActiveMatchPlaying() && location.hash !== activeGame.hash) {
    const dest = location.hash || (activeGame.code ? `#/room/${activeGame.code}` : '#/online');
    suppressHashOnce = true;
    window.setTimeout(() => { suppressHashOnce = false; }, 80);
    armBackGuard(activeGame.hash, activeGame.href, { force: true });
    openLeaveConfirmModal({
      isOnline: true,
      room: mountedOnline ? mountedOnline.room : null,
      targetHash: dest,
    });
    return;
  }
  if (rafPending) return;
  rafPending = true;
  Promise.resolve().then(() => {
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

export function openTermsModal(initialTab = 'terms') {
  const api = openModal({
    kicker: 'POLICY & PRIVACY',
    title: '이용약관 · 개인정보처리방침',
    body: `<div class="rulebook">
      <div class="av-tabs" role="tablist" style="margin-bottom:12px">
        <button type="button" data-ptab="terms" class="${initialTab === 'terms' ? 'is-active' : ''}">이용약관</button>
        <button type="button" data-ptab="privacy" class="${initialTab === 'privacy' ? 'is-active' : ''}">개인정보처리방침</button>
        <button type="button" data-ptab="pwa" class="${initialTab === 'pwa' ? 'is-active' : ''}">앱 설치</button>
      </div>
      <div data-ppane="terms" ${initialTab === 'terms' ? '' : 'hidden'}>
        <h4>1. 서비스 성격</h4>
        <p>MIND ARENA는 두뇌·추리·심리전 기반의 비상업/엔터테인먼트 웹 게임 아케이드입니다.</p>
        <h4>2. 비현금 가상 재화 고지 (불변 원칙)</h4>
        <ul>
          <li>앱 내 모든 재화 — <b>대전 포인트(P), 아레나 코인(C), 스타 젬(💎), 게임 내 칩·골드</b> — 는 게임 진행, 랭킹, 순수 치장(아바타·의상) 목적의 <b>비현금 가상 재화</b>입니다.</li>
          <li>어떠한 경우에도 <b>현금 환전, 외부 거래, 타인 양도, 경품 교환</b>을 지원하지 않으며 재산적 가치를 가지지 않습니다.</li>
        </ul>
        <h4>3. 공정 플레이 및 시즌 운영</h4>
        <ul>
          <li>비정상 스크립트, 데이터 변조, 반복 고의 패배(어뷰징)가 확인되면 사전 통보 없이 랭킹 제외·기록 초기화 조치를 할 수 있습니다.</li>
          <li>시즌 종료 시 시즌 포인트는 초기화되며, 보유 지갑(P·C·💎)과 아바타 보유 목록은 이월됩니다.</li>
        </ul>
      </div>
      <div data-ppane="privacy" ${initialTab === 'privacy' ? '' : 'hidden'}>
        <h4>1. 수집 항목</h4>
        <ul>
          <li><b>익명 모드(기본)</b>: 사용자가 직접 입력한 닉네임, Firebase 익명 인증 식별자(UID), 게임 전적·포인트·시즌 랭킹·아바타 설정. (이메일·전화번호·실명 등 개인식별정보 미수집)</li>
          <li><b>Google 계정 연동 선택 시</b>: Google 인증 식별자(UID) 및 이메일 주소(계정 복구·다기기 동기화 확인 외 마케팅·제3자 제공 일절 미사용).</li>
        </ul>
        <h4>2. 보관 및 이용 목적</h4>
        <p>실시간 온라인 방 매칭, 랭킹·시즌 집계, 지갑·의상실 클라우드 동기화 및 부정 이용 방지를 위해 기기 로컬 저장소(<code>localStorage</code>)와 Google Firebase Realtime Database / Authentication에 보관합니다.</p>
        <h4>3. 이용자 권리 및 데이터 삭제</h4>
        <ul>
          <li>로컬 전적은 앱 내 <b>전적 &gt; 전적 초기화</b> 또는 브라우저 데이터 삭제로 즉시 제거할 수 있습니다.</li>
          <li>Google 연동 해제 및 온라인 랭킹·계정 데이터 삭제는 설정 메뉴 또는 운영자 문의 채널을 통해 지체 없이 파기할 수 있습니다.</li>
          <li><b>광고 추적 쿠키 및 제3자 마케팅 SDK를 일절 사용하지 않습니다.</b></li>
        </ul>
      </div>
      <div data-ppane="pwa" ${initialTab === 'pwa' ? '' : 'hidden'}>
        <h4>PWA 홈 화면 설치 안내</h4>
        <p>모바일 브라우저 메뉴에서 &lsquo;홈 화면에 추가&rsquo;를 선택하면 앱처럼 전체 화면으로 빠르게 실행할 수 있으며, 최신 게임 패치가 자동으로 반영됩니다.</p>
      </div>
    </div>`,
    foot: `<button class="btn btn-gold btn-block" data-act="close" type="button">확인</button>`,
  });
  api.body.addEventListener('click', (e) => {
    const tb = e.target.closest('[data-ptab]');
    if (!tb) return;
    sfx.tap();
    const k = tb.dataset.ptab;
    api.body.querySelectorAll('[data-ptab]').forEach((b) => b.classList.toggle('is-active', b === tb));
    api.body.querySelectorAll('[data-ppane]').forEach((p) => { p.hidden = p.dataset.ppane !== k; });
  });
  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
}

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  window.__MA_CAN_INSTALL = true;
  window.dispatchEvent(new CustomEvent('ma:install-ready'));
});

export async function promptInstallApp() {
  if (!deferredInstall) {
    toast('브라우저 메뉴에서 "홈 화면에 추가"를 눌러 설치하세요', 2600);
    return false;
  }
  deferredInstall.prompt();
  const res = await deferredInstall.userChoice.catch(() => ({ outcome: 'dismissed' }));
  deferredInstall = null;
  window.__MA_CAN_INSTALL = false;
  if (res && res.outcome === 'accepted') {
    toast('홈 화면에 MIND ARENA가 설치됩니다!', 2200);
    return true;
  }
  return false;
}

function openSettings() {
  const state = loadState();
  const acc = getAccountState();
  const api = openModal({
    kicker: 'SETTINGS',
    title: '플레이어 설정',
    body: `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="auth-card ${acc.linked ? 'is-linked' : ''}" id="st-auth-card">
          <div class="auth-top">
            <span class="auth-ico">${acc.linked ? '☁️' : '🔒'}</span>
            <div class="auth-info">
              <b>${acc.linked ? 'Google 계정 연동됨' : '익명 모드 (이 기기 전용)'}</b>
              <small>${acc.linked
                ? `${esc(acc.email || acc.displayName || '클라우드 동기화 활성')}`
                : '기기 변경·캐시 삭제 시 기록 보호를 위해 Google 연동 가능'}</small>
            </div>
          </div>
          <div class="auth-acts">
            <button class="btn ${acc.linked ? 'btn-ghost' : 'btn-gold'} btn-sm" id="st-google" type="button">
              ${acc.linked ? '☁️ 지금 동기화' : 'G Google 계정 연동 (무손실)'}
            </button>
            ${acc.linked ? `<button class="btn btn-ghost btn-sm" id="st-google-out" type="button">해제</button>` : ''}
          </div>
        </div>
        <button class="av-settings-btn" id="st-avatar" type="button">
          ${renderAvatarSVG(myAvatar(), { height: 66, full: true })}
          <span><b>아바타 · 의상실</b><i>2등신 SD 스킨 ${SKINS.length}종 · 모자 ${HATS.length - 1}종으로 갈아입기</i></span>
          <em>변경 ›</em>
        </button>
        <div class="field">
          <label for="st-me">AI 대전에서 부를 이름</label>
          <input class="input" id="st-me" maxlength="10" value="${esc(state.players.me)}" placeholder="나">
        </div>
        <div class="setup-note">
          이름은 이 기기에만 저장됩니다. 전적·연승 기록도 함께 남습니다.
        </div>
        <div class="name-row">
          <button class="btn btn-ghost" id="st-sound" type="button">효과음: ${soundOn() ? '켜짐' : '꺼짐'}</button>
          <button class="btn btn-ghost" id="st-bgm" type="button">스튜디오 BGM: ${bgmOn() ? '켜짐' : '꺼짐'}</button>
        </div>
        <div class="name-row">
          <button class="btn btn-ghost btn-sm" id="st-install" type="button">📲 앱 설치</button>
          <button class="btn btn-ghost btn-sm" id="st-terms" type="button">📜 약관 · 개인정보</button>
        </div>
        <button class="btn btn-ghost btn-sm" id="st-orig-names" type="button">🏷 오리지널 명칭 (공개판): ${state.prefs.originalNames ? '켜짐' : '꺼짐'}</button>
        ${hiddenAutoRuleCount() > 0 ? `<button class="btn btn-ghost btn-sm" id="st-reset-rules" type="button">📖 숨긴 게임 규칙 팝업 다시 켜기 (${hiddenAutoRuleCount()}종)</button>` : ''}
      </div>`,
    foot: `<button class="btn btn-ghost" data-act="close" type="button">닫기</button>
           <button class="btn btn-gold" data-act="save" type="button">저장</button>`,
  });

  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
  const gBtn = api.body.querySelector('#st-google');
  if (gBtn) {
    gBtn.addEventListener('click', async () => {
      sfx.tap();
      gBtn.disabled = true;
      const res = await linkOrSignInGoogle();
      gBtn.disabled = false;
      if (res && res.ok) {
        api.close();
        render();
      }
    });
  }
  const gOut = api.body.querySelector('#st-google-out');
  if (gOut) {
    gOut.addEventListener('click', async () => {
      sfx.tap();
      await signOutGoogleToAnon();
      api.close();
    });
  }
  api.body.querySelector('#st-avatar').addEventListener('click', () => {
    sfx.tap();
    api.close();
    openAvatarModal();
  });
  api.body.querySelector('#st-sound').addEventListener('click', (e) => {
    const next = !soundOn();
    setSound(next);
    setPref('sound', next);
    e.currentTarget.textContent = `효과음: ${next ? '켜짐' : '꺼짐'}`;
    paintSoundBtn();
    if (next) sfx.tap();
  });
  api.body.querySelector('#st-bgm').addEventListener('click', (e) => {
    const next = !bgmOn();
    setBgm(next);
    setPref('bgm', next);
    e.currentTarget.textContent = `스튜디오 BGM: ${next ? '켜짐' : '꺼짐'}`;
    toast(next ? '스튜디오 BGM 켜짐' : '스튜디오 BGM 꺼짐', 1400);
  });
  api.body.querySelector('#st-install').addEventListener('click', () => {
    sfx.tap();
    promptInstallApp();
  });
  api.body.querySelector('#st-terms').addEventListener('click', () => {
    sfx.tap();
    api.close();
    openTermsModal('terms');
  });
  const origBtn = api.body.querySelector('#st-orig-names');
  if (origBtn) {
    origBtn.addEventListener('click', () => {
      const next = !window.__MA_ORIGINAL_NAMES;
      window.__MA_ORIGINAL_NAMES = next;
      setPref('originalNames', next);
      origBtn.textContent = `🏷 오리지널 명칭 (공개판): ${next ? '켜짐' : '꺼짐'}`;
      sfx.tap();
      toast(next ? '공개판 오리지널 명칭 모드를 켰습니다' : '기본 명칭 모드로 돌아왔습니다', 1600);
      render();
    });
  }
  const rrBtn = api.body.querySelector('#st-reset-rules');
  if (rrBtn) {
    rrBtn.addEventListener('click', () => {
      sfx.tap();
      resetAutoRules();
      rrBtn.remove();
      toast('게임 시작 시 규칙 팝업을 다시 표시합니다', 2000);
    });
  }
  api.foot.querySelector('[data-act="save"]').addEventListener('click', () => {
    const me = (api.body.querySelector('#st-me').value || '').trim() || '나';
    setPlayers({ me });
    api.close();
    toast('이름을 저장했습니다');
    sfx.tap();
  });
}

/* ---------- 부트 ---------- */
function boot() {
  initFx();
  initAuthSync();
  const state = loadState();
  window.__MA_ORIGINAL_NAMES = !!(state.prefs && state.prefs.originalNames);
  window.addEventListener('ma:open-terms', (e) => {
    openTermsModal((e && e.detail && e.detail.tab) || 'terms');
  });
  setSound(state.prefs.sound !== false);
  if (state.prefs.bgm === true) {
    // 브라우저 자동재생 정책상 첫 사용자 제스처에서 부드럽게 시작
    const unlockBgm = () => { setBgm(true); };
    window.addEventListener('pointerdown', unlockBgm, { once: true });
  }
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

  window.addEventListener('popstate', onPopState);
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('ma:modal', (e) => {
    if (e && e.detail && e.detail.open) {
      armBackGuard(currentRouteHash || location.hash, currentRouteHref || location.href);
    }
  });
  // 내부 해시 링크(하단 탭·브랜드 홈)는 중복 히스토리 누적 없이 go()로 전환하고,
  // 실제 사용자 제스처 시점에 뒤로가기 가드를 보강한다.
  document.addEventListener('click', (e) => {
    const link = e.target && e.target.closest ? e.target.closest('a[href^="#/"]') : null;
    if (link && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !link.target) {
      const href = link.getAttribute('href');
      if (href) {
        e.preventDefault();
        if (activeGame && isActiveMatchPlaying() && !window.__maAllowLeaveOnce) {
          const sameGame = href.startsWith(`#/game/${activeGame.id}`);
          if (!sameGame) {
            openLeaveConfirmModal({
              isOnline: activeGame.isOnline,
              room: mountedOnline ? mountedOnline.room : null,
              targetHash: href,
            });
            return;
          }
        }
        go(href);
        return;
      }
    }
    if (e.target && e.target.closest) {
      if (e.target.closest('[data-leave-modal="1"]')) return;
      if (mountedOnline && mountedOnline.room && mountedOnline.room.isHost
        && e.target.closest('[data-act="rematch"], [data-act="again"]')) {
        resetOnlineRecord(null);
      }
    }
    window.setTimeout(() => {
      if (exitingApp || window.__maAllowLeaveOnce) return;
      if (activeGame && location.hash === activeGame.hash && isActiveMatchPlaying()) {
        armBackGuard(activeGame.hash, activeGame.href);
      } else {
        armBackGuard(currentRouteHash || location.hash, currentRouteHref || location.href);
      }
    }, 0);
  }, true);
  window.addEventListener('beforeunload', (e) => {
    if (activeGame && activeGame.isOnline && isActiveMatchPlaying()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('ma:match-recorded', (e) => {
    const m = (e && e.detail) || {};
    rewardMatchPassXp({ winner: m.winner, mode: m.mode });
    rewardMatchCoins({ winner: m.winner, gameId: m.gameId }).then((res) => {
      if (res && res.ok && res.amount > 0) {
        toast(`🪙 ${m.winner === 'A' ? '승리' : '완주'} 보상 +${formatCoins(res.amount)}!`, 1800);
      }
    }).catch(() => {});
  });
  window.addEventListener('ma:room-closed', () => {
    toast('방이 종료되었습니다', 2200);
    window.__maAllowLeaveOnce = true;
    if (/^#\/(game|room)/.test(location.hash)) location.hash = '#/online';
  });
  // 초대 링크(https://…/mind-arena/?room=ABC123)로 들어온 경우
  const deepRoom = normalizeCode(new URLSearchParams(location.search).get('room') || '');
  if (deepRoom) {
    location.replace(`#/online?room=${deepRoom}`);
  } else if (!location.hash) {
    location.replace('#/lobby');
  }
  // 앱 진입 기본 엔트리(depth 0)를 정규화한 뒤 첫 렌더 직후 가드 엔트리 1개를 쌓는다
  try {
    navSeq = 1;
    currentNavSeq = 1;
    currentNavDepth = 0;
    history.replaceState({ maBase: true, maSeq: 1, maDepth: 0, hash: normalizeHash(location.hash) }, '', location.href);
  } catch { /* noop */ }
  render();
  armBackGuard(location.hash, location.href);

  // 새로고침 시 해시가 로비/빈 상태라도 sessionStorage 'ma_room'에 활성 방이 있으면 자동 재입장
  const savedRoom = !deepRoom ? readSavedRoomSession() : null;
  if (savedRoom && savedRoom.room && (!location.hash || location.hash === '#/lobby')) {
    resumeRoomDetailed(savedRoom.room).then((res) => {
      if (res && res.ok && res.session) {
        const m = res.meta || {};
        clearNetStatus();
        if (m.status === 'playing' && m.gameId) {
          go(`#/game/${m.gameId}?mode=online&room=${savedRoom.room}`);
        } else {
          go(`#/room/${savedRoom.room}`);
        }
      } else if (res && (res.reason === 'ended' || res.reason === 'closed' || res.reason === 'not_found')) {
        clearSavedRoomSession();
        toast('방이 끝났습니다', 2200);
      }
    }).catch(() => {});
  }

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
