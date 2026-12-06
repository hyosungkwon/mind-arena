/* ==========================================================================
   main.js — 부트스트랩 · 해시 라우터 · 상단/설정
   ========================================================================== */

import { $, esc, openModal, toast, icons, closeAllModals } from './core/ui.js';
import { loadState, setPlayers, setPref, hiddenAutoRuleCount, resetAutoRules } from './core/store.js';
import { setSound, soundOn, setBgm, bgmOn, sfx } from './core/sfx.js';
import { initFx } from './core/fx.js';
import { myAvatar, renderAvatarSVG, openAvatarModal } from './core/avatar.js';
import { SKINS, HATS } from './core/avatar-skins.js';
import { mountGameSocial } from './core/social.js';
import { APP_VERSION } from './data.js';
import { renderLobby, maybeOpenAutoRules } from './views/lobby.js';
import { renderStats } from './views/stats.js';
import { renderOnline, renderRoom } from './views/online.js';
import { currentSession, resumeRoom, normalizeCode, closeSession } from './core/net.js';
import { mountOnlineGuard, abandonOnlineMatch } from './core/online-guard.js';
import { rewardMatchCoins, formatCoins } from './core/wallet.js';
import { rewardMatchPassXp } from './core/seasonpass.js';
import { mountBlackWhite } from './games/blackwhite.js';
import { mountBlackWhite2 } from './games/blackwhite2.js';
import { mountSecretNumber } from './games/secretnumber.js';
import { mountIndianHoldem } from './games/indianholdem.js';
import { mountGradation } from './games/gradation.js';
import { mountFormula } from './games/formula.js';
import { mountMemoryMaze } from './games/memorymaze.js';
import { mountDoublePlan } from './games/doubleplan.js';
import { mountMineForget } from './games/mineforget.js';
import { mountLoveWins } from './games/lovewins.js';
import { mountColorLink } from './games/colorlink.js';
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
import { mountYut } from './games/yut.js';
import { mountSociety } from './games/society.js';
import { mountMemento } from './games/memento.js';
import { mountWallGo } from './games/wallgo.js';
import { mountMinusAuction } from './games/minusauction.js';
import { mountGemAuction } from './games/gemauction.js';
import { mountAuctionBingo } from './games/auctionbingo.js';
import { mountConstellation } from './games/constellation.js';
import { mountFakeDerby } from './games/fakederby.js';
import { mountSpyMafia } from './games/spymafia.js';
import { mountVirusGame } from './games/virusgame.js';
import { mountRuleRace } from './games/rulerace.js';
import { mountCorruptCops } from './games/corruptcops.js';
import { mountPointGomoku } from './games/pointgomoku.js';
import { mountCardJangki } from './games/cardjangki.js';
import { mountYutTactics } from './games/yuttactics.js';
import { mountBetBlackWhite } from './games/betblackwhite.js';
import { mountSecretProp } from './games/secretprop.js';
import { mountFormulaHighLow } from './games/formulahighlow.js';
import { mountRussianRoulette } from './games/russianroulette.js';
import { mountHeavy13 } from './games/heavy13.js';
import { mountStormMarket } from './games/stormmarket.js';
import { mountMinerShare } from './games/minershare.js';
import { mountFeastFamine } from './games/feastfamine.js';
import { mountInvestDonate } from './games/investdonate.js';
import { mountZombieTag } from './games/zombietag.js';
import { mountIdentitySwap } from './games/identityswap.js';
import { mountLoyalists } from './games/loyalists.js';
import { mountMonsterRace } from './games/monsterrace.js';

const screen = $('#screen');
let current = null;
let socialOverlay = null;
let rafPending = false;
let mountedOnline = null; // 진행 중인 온라인 게임(화면을 떠날 때 몰수 처리 판단용)

function parseHash() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean);
  return { segs, params: new URLSearchParams(queryPart || '') };
}

function teardown() {
  document.body.classList.remove('is-spectator');
  /* 화면을 떠날 때 남아 있는 모달·커튼도 함께 정리한다.
     (뒤로가기나 해시 이동으로 화면이 바뀌면 레이어가 덮인 채 남아 조작을 막던 문제) */
  closeAllModals({ silent: true });
  document.querySelectorAll('#layer .modal-back, #layer .curtain').forEach((n) => n.remove());
  document.body.style.overflow = '';
  const specBar = document.getElementById('ma-spec-bar');
  if (specBar) {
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
  current = null;
}

function render() {
  const { segs, params } = parseHash();
  const route = segs[0] || 'lobby';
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
        if (typeof gameCtx.room.onSpectators === 'function') {
          const offSpec = gameCtx.room.onSpectators((cnt) => paintSpecBar(cnt));
          sb._offSpec = offSpec;
        }
        document.body.appendChild(sb);
      }
      if (id === 'blackwhite') current = mountBlackWhite(screen, params, gameCtx);
      else if (id === 'blackwhite2') current = mountBlackWhite2(screen, params, gameCtx);
      else if (id === 'secretnumber') current = mountSecretNumber(screen, params, gameCtx);
      else if (id === 'indianholdem') current = mountIndianHoldem(screen, params, gameCtx);
      else if (id === 'gradation') current = mountGradation(screen, params, gameCtx);
      else if (id === 'formula') current = mountFormula(screen, params, gameCtx);
      else if (id === 'memorymaze') current = mountMemoryMaze(screen, params, gameCtx);
      else if (id === 'doubleplan') current = mountDoublePlan(screen, params, gameCtx);
      else if (id === 'mineforget') current = mountMineForget(screen, params, gameCtx);
      else if (id === 'lovewins') current = mountLoveWins(screen, params, gameCtx);
      else if (id === 'colorlink') current = mountColorLink(screen, params, gameCtx);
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
      else if (id === 'yut') current = mountYut(screen, params, gameCtx);
      else if (id === 'society') current = mountSociety(screen, params, gameCtx);
      else if (id === 'memento') current = mountMemento(screen, params, gameCtx);
      else if (id === 'wallgo') current = mountWallGo(screen, params, gameCtx);
      else if (id === 'minusauction') current = mountMinusAuction(screen, params, gameCtx);
      else if (id === 'gemauction') current = mountGemAuction(screen, params, gameCtx);
      else if (id === 'auctionbingo') current = mountAuctionBingo(screen, params, gameCtx);
      else if (id === 'constellation') current = mountConstellation(screen, params, gameCtx);
      else if (id === 'fakederby') current = mountFakeDerby(screen, params, gameCtx);
      else if (id === 'spymafia') current = mountSpyMafia(screen, params, gameCtx);
      else if (id === 'virusgame') current = mountVirusGame(screen, params, gameCtx);
      else if (id === 'rulerace') current = mountRuleRace(screen, params, gameCtx);
      else if (id === 'corruptcops') current = mountCorruptCops(screen, params, gameCtx);
      else if (id === 'pointgomoku') current = mountPointGomoku(screen, params, gameCtx);
      else if (id === 'cardjangki') current = mountCardJangki(screen, params, gameCtx);
      else if (id === 'yuttactics') current = mountYutTactics(screen, params, gameCtx);
      else if (id === 'betblackwhite') current = mountBetBlackWhite(screen, params, gameCtx);
      else if (id === 'secretprop') current = mountSecretProp(screen, params, gameCtx);
      else if (id === 'formulahighlow') current = mountFormulaHighLow(screen, params, gameCtx);
      else if (id === 'russianroulette') current = mountRussianRoulette(screen, params, gameCtx);
      else if (id === 'heavy13') current = mountHeavy13(screen, params, gameCtx);
      else if (id === 'stormmarket') current = mountStormMarket(screen, params, gameCtx);
      else if (id === 'minershare') current = mountMinerShare(screen, params, gameCtx);
      else if (id === 'feastfamine') current = mountFeastFamine(screen, params, gameCtx);
      else if (id === 'investdonate') current = mountInvestDonate(screen, params, gameCtx);
      else if (id === 'zombietag') current = mountZombieTag(screen, params, gameCtx);
      else if (id === 'identityswap') current = mountIdentitySwap(screen, params, gameCtx);
      else if (id === 'loyalists') current = mountLoyalists(screen, params, gameCtx);
      else if (id === 'monsterrace') current = mountMonsterRace(screen, params, gameCtx);
      else { go('#/lobby'); return; }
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

function openTermsModal() {
  const api = openModal({
    kicker: 'POLICY & NOTICE',
    title: '이용안내 · 비현금 포인트 고지',
    body: `<div class="rulebook">
      <h4>비현금 게임 전용 포인트</h4>
      <p>MIND ARENA의 모든 포인트(P)와 칩은 <b>게임 진행과 랭킹 재미를 위한 비현금 가상 재화</b>입니다. 어떠한 형태로도 현금 환전·외부 거래·타인 양도를 지원하지 않습니다.</p>
      <h4>데이터 및 개인정보</h4>
      <ul>
        <li>별도 이메일·비밀번호 회원가입 없이 Firebase 익명 인증과 기기 내 저장소(<code>localStorage</code>)만 사용합니다.</li>
        <li>닉네임, 포인트 잔액, 시즌 랭킹, 온라인 매치 원장은 실시간 대전을 위해 Firebase Realtime Database에 저장됩니다.</li>
        <li>브라우저 데이터를 삭제하면 로컬 전적과 익명 신원 연결이 초기화될 수 있습니다.</li>
      </ul>
      <h4>PWA 홈 화면 설치</h4>
      <p>모바일 브라우저 메뉴에서 &lsquo;홈 화면에 추가&rsquo;를 선택하면 앱처럼 전체 화면으로 빠르게 실행할 수 있습니다.</p>
    </div>`,
    foot: `<button class="btn btn-gold btn-block" data-act="close" type="button">확인</button>`,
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
  const api = openModal({
    kicker: 'SETTINGS',
    title: '플레이어 설정',
    body: `
      <div style="display:flex;flex-direction:column;gap:12px">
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
          <button class="btn btn-ghost btn-sm" id="st-terms" type="button">이용안내 · 고지</button>
        </div>
        ${hiddenAutoRuleCount() > 0 ? `<button class="btn btn-ghost btn-sm" id="st-reset-rules" type="button">📖 숨긴 게임 규칙 팝업 다시 켜기 (${hiddenAutoRuleCount()}종)</button>` : ''}
      </div>`,
    foot: `<button class="btn btn-ghost" data-act="close" type="button">닫기</button>
           <button class="btn btn-gold" data-act="save" type="button">저장</button>`,
  });

  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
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
    openTermsModal();
  });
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
  const state = loadState();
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

  window.addEventListener('hashchange', onHashChange);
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
