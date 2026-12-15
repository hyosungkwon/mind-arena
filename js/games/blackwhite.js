/* ==========================================================================
   games/blackwhite.js — 흑과 백 (Black & White)
   0~8 타일 9장 · 선공은 색만 공개 · 상대 숫자는 경기 종료까지 비공개
   ========================================================================== */

import { TILES, colorOf, COLOR_KO, TileBelief } from '../core/belief.js';
import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { bwCrest, cardBackOrnament } from '../core/art.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';
import { leaveOnline } from '../views/online.js';

const MATCH_ROUNDS = 9;
const TIMER_OPTIONS = [0, 15, 30, 60];

const TUNING = {
  cautious: { cost: 0.44, noise: 0.05, bluff: 0 },
  aggressive: { cost: 0.15, noise: 0.07, bluff: 0 },
  bluffer: { cost: 0.27, noise: 0.2, bluff: 0.14 },
};

export function mountBlackWhite(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('blackwhite');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    revealOpp: !!prefs.reveal,
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    remaining: { A: [], B: [] },
    score: { A: 0, B: 0 },
    round: 1,
    leader: 'A',
    overtime: false,
    picks: { A: null, B: null },
    history: [],
    phase: 'leader-pick',
    viewer: 'A',
    busy: false,
    thinking: false,
    settle: false,
    lastResult: null,
    beliefA: new TileBelief(),
    beliefB: new TileBelief(),
  };

  // 게스트는 첫 스냅샷이 도착할 때까지 턴 타이머를 돌리지 않는다(방 설정이 진실)
  if (online && room.seat === 'B') { S.timerSec = 0; }

  let dead = false;
  let advanceTimer = 0;
  let setupApi = null;

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);

  function wait(ms) {
    return new Promise((res) => {
      const t = window.setTimeout(() => {
        if (!dead) res();
      }, ms);
      timers.add(t);
    });
  }
  const timers = new Set();
  function clearTimers() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
    clearTimeout(advanceTimer);
  }

  /* ======================================================================
     매 턴 제한시간
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTurnTimeout(),
  });

  function needsHumanNow() {
    if (dead || S.screen !== 'play') return false;
    if (!(S.timerSec > 0)) return false;
    return canPickNow(S.viewer);
  }

  /* 상태에 맞춰 타이머를 켜고 끈다 (이미 돌고 있으면 건드리지 않는다) */
  function syncTimer() {
    if (dead) return;
    if (timer.paused) return;
    if (needsHumanNow()) {
      if (!timer.running) timer.start(S.timerSec);
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
    if (S.phase === 'reveal') return '결과 확인';
    if (S.phase === 'round-end' || S.phase === 'match-end') return '라운드 종료';
    if (S.thinking) return '상대 사고 중';
    if (canPickNow(S.viewer)) return S.mode === 'local' ? `${nameOf(S.viewer)} 선택` : '타일 선택';
    return '대기';
  }

  function timerHTML() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return '';
    return `<div class="turn-timer" data-tt>
      <span class="tt-ico" aria-hidden="true">⏱</span>
      <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
      <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
      <span class="tt-cap">${esc(timerCap())}</span>
    </div>`;
  }

  /* 카운트다운은 DOM만 갱신한다 (화면 전체 다시 그리지 않음) */
  function paintTimer() {
    if (dead) return;
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const active = snap.running || snap.paused;
    const totalMs = snap.total || S.timerSec * 1000;
    const left = active ? snap.left : totalMs;
    const pct = active ? Math.max(0, Math.min(1, left / (totalMs || 1))) : 1;
    host.classList.toggle('is-idle', !active);
    host.classList.toggle('warn', active && left <= 10000 && left > 5000);
    host.classList.toggle('danger', active && left <= 5000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTurnTimeout() {
    if (dead || !canPickNow(S.viewer)) {
      syncTimer();
      return;
    }
    const hand = S.remaining[S.viewer];
    if (!hand.length) return;
    const tile = hand[Math.floor(Math.random() * hand.length)];
    toast('시간 초과 · 자동 제출', 2200);
    sfx.tap();
    onTilePick(S.viewer, tile);
  }

  /* 규칙서·설정 모달을 읽는 동안은 제한시간을 멈춘다 */
  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     매치 생명주기
     ====================================================================== */
  function beginMatch() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('blackwhite', { timer: S.timerSec, reveal: S.revealOpp });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.remaining = { A: [...TILES], B: [...TILES] };
    S.score = { A: 0, B: 0 };
    S.round = 1;
    S.overtime = false;
    S.history = [];
    S.picks = { A: null, B: null };
    S.beliefA = new TileBelief(9);
    S.beliefB = new TileBelief(9);
    S.settle = false;
    S.busy = false;
    S.thinking = false;
    S.lastResult = null;
    S.forcedEnd = false;
    S.pendingReset = false;
    S.finalWinner = null;
    if (online && isHost) {
      actSync.clearRejectHost();
      resetOnlineRecord(S);
    }
    S.screen = 'play';
    S.leader = Math.random() < 0.5 ? 'A' : 'B';
    startRound();
  }

  async function startRound() {
    S.picks = { A: null, B: null };
    S.phase = 'leader-pick';
    S.lastResult = null;
    S.viewer = online ? seat : (S.mode === 'local' ? S.leader : 'A');
    S.busy = S.mode === 'local';
    S.thinking = false;
    paint();

    if (S.mode === 'local') {
      await showCurtain({
        name: nameOf(S.leader),
        tag: `ROUND ${S.round} · 선공`,
        text: '선공입니다. 타일 1장을 뒤집어 내세요.<br>상대에게는 <b>색만</b> 공개됩니다.',
        hint: '화면을 터치해 패를 확인하세요',
      });
      if (dead) return;
      S.busy = false;
      paint();
    }
    if (S.mode === 'ai' && S.leader === 'B') {
      aiLead();
    }
  }

  /* ======================================================================
     타일 배치 / 라운드 진행
     ====================================================================== */
  function canPickNow(viewer) {
    if (S.busy || S.thinking || S.settle) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.phase === 'leader-pick') return viewer === S.leader;
    if (S.phase === 'follower-pick') return viewer === other(S.leader);
    return false;
  }

  function place(player, tile) {
    const i = S.remaining[player].indexOf(tile);
    if (i < 0) return false;
    S.remaining[player].splice(i, 1);
    S.picks[player] = tile;
    return true;
  }

  async function onTilePick(player, tile) {
    if (dead) return;
    if (S.mode === 'ai' && player !== 'A') return;
    if (!canPickNow(player)) return;
    if (online && !isHost) {
      if (player !== seat || actSync.isLocked()) return;
      if (!place(player, tile)) return;
      if (player === S.leader) S.phase = 'follower-pick';
      const seq = actSync.nextSeq();
      sfx.place();
      sendAction({ t: 'pick', d: { tile }, seq });
      paint(false);
      return;
    }
    if (!place(player, tile)) return;

    sfx.place();

    if (player === S.leader) {
      S.phase = 'follower-pick';
      const f = other(player);
      if (S.mode === 'local') {
        S.busy = true;
        paint();
        const col = COLOR_KO[colorOf(tile)];
        await showCurtain({
          name: nameOf(f),
          tag: '후공 차례',
          text: `상대가 낸 타일의 색은 <b>${col}</b>입니다.<br>${colorHint(colorOf(tile))}`,
          hint: '화면을 터치해 패를 확인하세요',
        });
        if (dead) return;
        S.busy = false;
        S.viewer = f;
        paint();
      } else {
        paint();
        if (S.mode === 'ai' && f === 'B') aiFollow();
      }
    } else {
      resolveRound();
    }
  }

  function colorHint(color) {
    return color === 'black'
      ? '흑은 0 · 2 · 4 · 6 · 8 중 하나입니다.'
      : '백은 1 · 3 · 5 · 7 중 하나입니다.';
  }

  /* ======================================================================
     라운드 판정
     ====================================================================== */
  async function resolveRound() {
    const l = S.leader;
    const f = other(l);
    const lt = S.picks[l];
    const ft = S.picks[f];
    const winner = lt > ft ? l : lt < ft ? f : 'D';

    // ── 추리 엔진 갱신
    if (S.revealOpp) {
      S.beliefA.observeExact(S.picks.A);
      S.beliefB.observeExact(S.picks.B);
    } else if (l === 'A') {
      S.beliefA.observeLead(colorOf(lt));
      S.beliefB.observeConstraint(lt, winner === 'A' ? 'lt' : winner === 'B' ? 'gt' : 'eq');
    } else {
      S.beliefB.observeLead(colorOf(lt));
      S.beliefA.observeConstraint(lt, winner === 'B' ? 'lt' : winner === 'A' ? 'gt' : 'eq');
    }

    if (winner !== 'D') S.score[winner] += 1;

    S.history.push({
      round: S.round,
      leader: l,
      aTile: S.picks.A,
      bTile: S.picks.B,
      leaderTile: lt,
      winner,
    });

    S.lastResult = { winner, leader: l, lt, ft };
    S.phase = 'reveal';
    S.viewer = online ? seat : (S.mode === 'local' ? f : 'A');
    paint();

    if (winner === 'D') sfx.draw();
    else if (S.mode === 'ai') (winner === 'A' ? sfx.point() : sfx.lose());
    else sfx.point();

    await sleep(980);
    if (dead) return;

    S.phase = 'round-end';
    decideEnd();
    paint();
    if (S.mode === 'ai' && !S.settle && !S.forcedEnd) {
      advanceTimer = window.setTimeout(() => {
        if (!dead && S.phase === 'round-end' && !S.settle && !S.forcedEnd) nextRound();
      }, 2000);
    }
  }

  function decideEnd() {
    const played = S.history.length;
    const winner = S.lastResult.winner;
    const diff = Math.abs(S.score.A - S.score.B);

    if (S.overtime) {
      if (winner !== 'D') {
        S.settle = true;
        S.phase = 'match-end';
        return;
      }
      if (S.remaining.A.length === 0) S.pendingReset = true;
      return;
    }

    const left = MATCH_ROUNDS - played;
    if (left <= 0) {
      if (diff === 0) {
        S.overtime = true;
        S.pendingReset = true;
        toast('동점 — 연장전을 시작합니다', 2200);
      } else {
        S.settle = true;
        S.phase = 'match-end';
      }
      return;
    }
    if (diff > left) {
      // 승부 확정: 계속/끝내기 선택
      S.forcedEnd = true;
    }
  }

  function nextRound() {
    clearTimeout(advanceTimer);
    if (S.phase === 'match-end') return;
    if (S.pendingReset) {
      S.remaining = { A: [...TILES], B: [...TILES] };
      S.beliefA = new TileBelief(9);
      S.beliefB = new TileBelief(9);
      S.pendingReset = false;
    }
    S.leader = S.lastResult && S.lastResult.winner !== 'D'
      ? S.lastResult.winner
      : S.leader;
    S.round = S.history.length + 1;
    S.forcedEnd = false;
    S.extendNotice = false;
    startRound();
  }

  function endMatch() {
    if (S.screen === 'result') return;
    clearTimers();
    S.screen = 'result';
    S.settle = true;
    const w = S.score.A > S.score.B ? 'A' : S.score.B > S.score.A ? 'B' : 'draw';
    S.finalWinner = w;
    const rec = {
      gameId: 'blackwhite',
      mode: S.mode,
      winner: w,
      scoreA: S.score.A,
      scoreB: S.score.B,
      names: { ...S.names },
      meta: {
        persona: S.persona,
        personaName: persona().name,
        rounds: S.history.length,
        overtime: S.overtime,
        revealOpp: S.revealOpp,
      },
    };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'blackwhite',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { rounds: S.history.length, overtime: S.overtime },
      });
    } else {
      addMatch(rec);
    }
    if (w === 'A' || (S.mode === 'local' && w !== 'draw')) sfx.win();
    else if (w === 'draw') sfx.draw();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     AI
     ====================================================================== */
  function evalTile(x, dist, tune) {
    let ev = 0;
    for (let t = 0; t < 9; t += 1) {
      const p = dist[t];
      if (!p) continue;
      ev += p * (t > x ? -1 : t === x ? 0 : 1);
    }
    const cost = tune.cost * Math.pow(x / 8, 1.6);
    return ev - cost + (Math.random() - 0.5) * tune.noise;
  }

  function aiChooseLead() {
    const tune = TUNING[S.persona] || TUNING.cautious;
    const dist = S.beliefA.predict();
    const hand = S.remaining.B;
    if (tune.bluff && Math.random() < tune.bluff) {
      const low = hand.filter((t) => t <= 2);
      if (low.length) return low[Math.floor(Math.random() * low.length)];
    }
    let best = hand[0];
    let bestV = -Infinity;
    for (const t of hand) {
      const v = evalTile(t, dist, tune);
      if (v > bestV) { bestV = v; best = t; }
    }
    return best;
  }

  function aiChooseFollow() {
    const tune = TUNING[S.persona] || TUNING.cautious;
    const leadTile = S.picks.A;
    const dist = S.beliefA.predict(colorOf(leadTile));
    const hand = S.remaining.B;
    // 확실히 이기는 가장 작은 타일이 있으면 그것부터 검토
    let best = hand[0];
    let bestV = -Infinity;
    for (const t of hand) {
      let v = evalTile(t, dist, tune);
      if (t > leadTile) v += 0.06; // 승리 확정 라운드 보너스
      if (v > bestV) { bestV = v; best = t; }
    }
    return best;
  }

  async function aiLead() {
    if (dead) return;
    S.thinking = true;
    paint();
    await wait(760 + Math.random() * 620);
    if (dead) return;
    const tile = aiChooseLead();
    S.thinking = false;
    place('B', tile);
    S.phase = 'follower-pick';
    S.viewer = 'A';
    sfx.place();
    paint();
  }

  async function aiFollow() {
    if (dead) return;
    S.thinking = true;
    paint();
    await wait(700 + Math.random() * 640);
    if (dead) return;
    const tile = aiChooseFollow();
    S.thinking = false;
    place('B', tile);
    resolveRound();
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function maskTile(t) {
    if (t == null) return null;
    return colorOf(t) === 'black' ? 0 : 1;
  }

  function guestSnapshot() {
    const reveal = S.revealOpp || S.screen === 'result' || S.phase === 'match-end';
    const lr = S.lastResult;
    return {
      gameId: 'blackwhite',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      overtime: S.overtime,
      leader: S.leader,
      phase: S.phase,
      score: { ...S.score },
      picks: {
        A: S.picks.A == null ? null : (reveal ? S.picks.A : (S.leader === 'A' ? maskTile(S.picks.A) : -1)),
        B: S.picks.B,
      },
      remaining: { A: [], B: [...S.remaining.B] },
      history: S.history.map((h) => ({
        round: h.round,
        leader: h.leader,
        aTile: reveal ? h.aTile : (h.leader === 'A' ? maskTile(h.aTile) : -1),
        bTile: h.bTile,
        leaderTile: reveal || h.leader === 'B' ? h.leaderTile : maskTile(h.leaderTile),
        winner: h.winner,
      })),
      lastResult: lr ? {
        winner: lr.winner,
        leader: lr.leader,
        lt: reveal || lr.leader === 'B' ? lr.lt : maskTile(lr.lt),
        ft: reveal || lr.leader === 'A' ? lr.ft : -1,
      } : null,
      names: { ...S.names },
      thinking: !!S.thinking,
      busy: !!S.busy,
      settle: S.settle,
      forcedEnd: S.forcedEnd,
      finalWinner: S.finalWinner,
      revealOpp: S.revealOpp,
      timerSec: S.timerSec,
      inferProbs: TILES.map((t) => S.beliefA.hasProbability(t)),
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'blackwhite') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    Object.assign(S, snap);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && !(snap.history || []).length) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'blackwhite',
        winner: snap.finalWinner,
        scoreA: snap.score.A,
        scoreB: snap.score.B,
        names: snap.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 선택할 수 없습니다 — 판이 갱신되었습니다', 2200);
    }
    paint(false);
  }

  function paint(publish = true) {
    if (dead) return;
    if (S.screen === 'wait') {
      renderConnecting(root, `${nameOf('A')}님과 연결 중`, '경기가 시작되면 화면이 바뀝니다');
      return;
    }
    if (S.screen === 'setup') renderSetup();
    else if (S.screen === 'result') renderResult();
    else renderGame();
    syncTimer();
    paintTimer();
    if (publish && online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(title, sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">BLACK &amp; WHITE</div>
        <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 화면 ---------- */
  function setupRows() {
    const st = loadState();
    const local = S.mode === 'local';
    return [
      ['대전 방식', local ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['상대 숫자 공개', S.revealOpp ? '매 라운드 공개' : '끝까지 비공개'],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('흑과 백', '9라운드 · 2인')}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>어떻게 겨룰까요?</h2>
          <p>0~8 타일 9장. 상대 숫자는 끝까지 보이지 않습니다.<br>색과 승패만으로 남은 패를 읽어내세요.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <div style="height:6px"></div>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </div>
    `);
  }

  /* ---------- 경기 설정 시트 ---------- */
  function sheetBodyHTML() {
    const local = S.mode === 'local';
    const st = loadState();
    const p = matchPrefs('blackwhite');
    return `
      <div class="ms-quick-note">
        지난 경기 설정 — <b>${p.timer > 0 ? `${p.timer}초` : '무제한'}</b> ·
        <b>${p.reveal ? '매 라운드 공개' : '끝까지 비공개'}</b>
      </div>

      <div class="setup-block">
        <div class="lbl">대전 방식</div>
        <div class="seg seg-2">
          <button type="button" data-mode="ai" class="is-active gold">AI 대전</button>
          <button type="button" data-mode="online" class="">온라인 방</button>
        </div>
      </div>

      <div class="setup-block ${local ? 'hide' : ''}">
        <div class="lbl">AI 성향</div>
        <div class="persona-grid">
          ${PERSONAS.map((p2) => `
            <button class="persona ${p2.id === S.persona ? 'is-active' : ''}" data-persona="${p2.id}" type="button">
              <span class="p-ico">${p2.icon}</span>
              <span class="p-name">${esc(p2.name)}</span>
              <span class="p-desc">${esc(p2.desc)}</span>
            </button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">매 턴 제한시간</div>
        <div class="seg seg-4">
          ${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
        </div>
        <p class="seg-note">차례가 오면 카운트다운이 시작됩니다. 시간이 끝나면 남은 타일에서 자동으로 한 장 냅니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">상대 숫자 공개</div>
        <div class="seg">
          <button type="button" data-reveal="off" class="${S.revealOpp ? '' : 'is-active gold'}">끝까지 비공개 (원작)</button>
          <button type="button" data-reveal="on" class="${S.revealOpp ? 'is-active gold' : ''}">매 라운드 공개 (연습)</button>
        </div>
        <p class="seg-note">원작 규칙은 경기 종료까지 상대 숫자를 숨깁니다. 처음이라면 &lsquo;매 라운드 공개&rsquo;가 이해하기 쉽습니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 한 기기를 번갈아 사용합니다. 차례마다 커튼이 뜹니다.`
            : `<b>${esc(st.players.me)}</b> vs <b>AI · ${esc(persona().name)}</b>`}
          <br>이름은 상단 ⚙ 설정에서 바꿀 수 있습니다.
        </div>
      </div>`;
  }

  function closeSetupSheet() {
    const api = setupApi;
    setupApi = null;
    if (api) api.close();
  }

  function openSetupSheet() {
    if (setupApi || dead) return;
    const api = openModal({
      kicker: 'MATCH SETUP',
      title: '흑과 백 · 경기 설정',
      className: 'setup-sheet',
      body: sheetBodyHTML(),
      foot: `<button class="btn btn-ghost" data-sheet="quick" type="button">바로 시작</button>
             <button class="btn btn-gold" data-sheet="start" type="button">대전 시작</button>`,
    });
    setupApi = api;
    api.setOnClose(() => {
      if (setupApi === api) setupApi = null;
      if (!dead && S.screen === 'setup') paint();
    });

    api.body.addEventListener('click', (e) => {
      const modeEl = e.target.closest('[data-mode]');
      if (modeEl) {
        sfx.tap();
        if (modeEl.dataset.mode === 'online') {
          api.close();
          ctx.go('#/online?game=blackwhite');
          return;
        }
        S.mode = modeEl.dataset.mode === 'local' ? 'local' : 'ai';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const pEl = e.target.closest('[data-persona]');
      if (pEl) {
        sfx.tap();
        S.persona = pEl.dataset.persona;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const tEl = e.target.closest('[data-timer]');
      if (tEl) {
        sfx.tap();
        S.timerSec = Number(tEl.dataset.timer) || 0;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const rEl = e.target.closest('[data-reveal]');
      if (rEl) {
        sfx.tap();
        S.revealOpp = rEl.dataset.reveal === 'on';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('blackwhite');
      S.timerSec = Number(p.timer) || 0;
      S.revealOpp = !!p.reveal;
      beginMatch();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      beginMatch();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function slotHTML(v, p) {
    const tile = S.picks[p];
    if (tile == null) return `<div class="slot empty">?</div>`;
    const isMe = p === v;
    const isLeader = S.leader === p;
    const showNumber = isMe || S.revealOpp || S.screen === 'result';
    const col = colorOf(tile);
    if (showNumber) {
      return `<div class="slot"><div class="tile ${col} has-art flip">
        ${bwCrest(col === 'black')}
        <span class="t-corn">${COLOR_KO[col]}</span>
        <span class="t-num">${tile}</span>
        <span class="t-corn-br">${tile}</span>
      </div></div>`;
    }
    /* 선공 타일은 색만 공개 — 카드 전체를 흑/백 문양 테마로 보여준다 */
    if (isLeader) {
      return `<div class="slot is-${col}"><div class="tile facedown ${col} has-art flip">
        ${bwCrest(col === 'black')}
        <span class="fc-pill">${COLOR_KO[col]}</span>
        <span class="q">?</span>
        <span class="fc-cap">숫자 비공개</span>
      </div></div>`;
    }
    return `<div class="slot"><div class="tile back has-art flip">
      ${cardBackOrnament('gold')}
      <span class="q">?</span>
    </div></div>`;
  }

  function trackHTML(v = 'A') {
    const live = S.phase === 'leader-pick' || S.phase === 'follower-pick';
    const total = Math.max(MATCH_ROUNDS, S.history.length + (live ? 1 : 0));
    const me = online ? seat : (S.mode === 'local' ? 'A' : v);
    const dots = [];
    for (let i = 0; i < total; i += 1) {
      const h = S.history[i];
      let cls = 'rt-dot';
      const label = String(i + 1);
      if (h) {
        cls += h.winner === 'D' ? ' is-draw' : h.winner === me ? ' is-win' : ' is-loss';
      } else if (i === S.history.length && live) {
        cls += ' is-now';
      }
      dots.push(`<span class="${cls}">${label}</span>`);
    }
    return `<div class="round-track">${dots.join('')}</div>`;
  }

  function handHTML(v) {
    const hand = S.remaining[v];
    const can = canPickNow(v);
    return `<div class="hand">
      ${TILES.map((t) => {
        const used = !hand.includes(t);
        const col = colorOf(t);
        return `<button class="tile ${col} has-art ${used ? 'used' : ''} ${!used && !can ? 'dim' : ''}"
          type="button" data-tile="${t}" ${used || !can ? 'disabled' : ''}>
          ${bwCrest(col === 'black')}
          <span class="t-corn">${COLOR_KO[col]}</span>
          <span class="t-num">${t}</span>
        </button>`;
      }).join('')}
    </div>`;
  }

  function hintHTML(v) {
    if (S.phase === 'reveal') {
      return `<div class="hint cyan"><span class="h-ico">✦</span><span>결과를 확인하는 중…</span></div>`;
    }
    if (S.phase === 'round-end' || S.phase === 'match-end') {
      const r = S.lastResult;
      if (!r) return '';
      const mineWon = r.winner === v;
      const isDraw = r.winner === 'D';
      const cls = isDraw ? '' : mineWon ? 'win' : 'lose';
      const ico = isDraw ? '—' : mineWon ? '▲' : '▼';
      const txt = isDraw
        ? '무승부 — 점수는 그대로입니다'
        : mineWon ? '<b>라운드 승리</b> — 1점을 가져갔습니다' : '<b>라운드 패배</b> — 상대가 1점을 가져갔습니다';
      return `<div class="hint ${cls}"><span class="h-ico">${ico}</span><span>${txt}</span></div>`;
    }
    if (S.thinking) {
      return `<div class="hint"><span class="h-ico">…</span><span>${S.mode === 'ai' ? '상대가 타일을 고르는 중입니다' : ''}</span></div>`;
    }
    if (S.phase === 'leader-pick') {
      if (v === S.leader) {
        return `<div class="hint gold"><span class="h-ico">선</span><span><b>선공</b>입니다. 낼 타일을 고르면 상대에게는 <b>색만</b> 보입니다.</span></div>`;
      }
      return `<div class="hint"><span class="h-ico">…</span><span>상대(선공)가 타일을 고르는 중입니다</span></div>`;
    }
    if (S.phase === 'follower-pick') {
      if (v === other(S.leader)) {
        const lt = S.picks[S.leader];
        const col = COLOR_KO[colorOf(lt)];
        return `<div class="hint gold"><span class="h-ico">${col}</span><span>상대 타일은 <b>${col}</b> — ${colorHint(colorOf(lt))}</span></div>`;
      }
      return `<div class="hint"><span class="h-ico">…</span><span>상대(후공)가 타일을 고르는 중입니다</span></div>`;
    }
    return '';
  }

  function logHTML(v) {
    if (!S.history.length) return '';
    const rows = S.history.slice().reverse().map((h) => {
      const myTile = v === 'A' ? h.aTile : h.bTile;
      const oppTile = v === 'A' ? h.bTile : h.aTile;
      const myLeader = h.leader === v;
      const showOpp = S.revealOpp;
      const res = h.winner === 'D' ? 'd' : h.winner === v ? 'w' : 'l';
      const resTxt = res === 'd' ? '무' : res === 'w' ? '승' : '패';
      const oppColor = h.leader === (v === 'A' ? 'B' : 'A') ? COLOR_KO[colorOf(oppTile)] : '';
      return `<div class="log-row">
        <span class="lr-r">R${h.round}</span>
        <span class="mini-tile">
          <span class="mini-t ${colorOf(myTile)}">${myTile}</span>
          <span style="opacity:.55;font-size:11px">vs</span>
          <span class="mini-t ${showOpp ? colorOf(oppTile) : 'hidden'}">${showOpp ? oppTile : '?'}</span>
          <span style="font-size:11px;color:var(--ink-mute)">${oppColor}${myLeader ? '·선' : ''}</span>
        </span>
        <span class="lr-res ${res}">${resTxt}</span>
      </div>`;
    }).join('');
    return `<details class="log-box">
      <summary>관측 기록 · ${S.history.length}라운드<span class="chev">▾</span></summary>
      <div class="log-rows">${rows}</div>
    </details>`;
  }

  function inferHTML(v) {
    const probs = (online && !isHost)
      ? TILES.map((t, i) => (S.inferProbs ? S.inferProbs[i] : 0))
      : (() => {
        const belief = v === 'A' ? S.beliefB : S.beliefA;
        return TILES.map((t) => belief.hasProbability(t));
      })();
    return `<details class="log-box">
      <summary>추리 노트 · 상대 남은 패<span class="chev">▾</span></summary>
      <div class="infer-wrap">
        <div class="infer-grid">
          ${TILES.map((t, i) => `
            <div class="inf-cell ${colorOf(t)}" aria-label="${t} ${COLOR_KO[colorOf(t)]} ${Math.round(probs[i] * 100)}%">
              <span class="inf-bar" style="height:${Math.round(probs[i] * 100)}%"></span>
              <em class="inf-col">${COLOR_KO[colorOf(t)]}</em>
              <b>${t}</b>
            </div>`).join('')}
        </div>
        <p class="infer-note">공개된 정보(선공 색·승패)만으로 계산한 확률입니다. 막대가 높을수록 상대가 그 타일을 아직 들고 있을 가능성이 큽니다.</p>
      </div>
    </details>`;
  }

  function renderGame() {
    const v = S.viewer;
    const forced = S.forcedEnd && S.phase === 'round-end';

    const myTurn = canPickNow(v);
    const isRoundRes = S.phase === 'round-end' || S.phase === 'match-end' || S.phase === 'reveal';
    const tb = isRoundRes
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 라운드로 진행하세요' })
      : myTurn
        ? turnBannerHTML({ state: 'mine', detail: S.phase === 'leader-pick' ? '선공 · 낼 타일 1장을 선택하세요' : '후공 · 대응할 타일 1장을 선택하세요' })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(other(v))}님이 타일을 고르는 중…` });

    shell(`
      ${head('흑과 백', `R${S.round}${S.overtime ? ' · 연장' : ''}`)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      <div class="scoreboard">
        <div class="sb-player ${v === 'A' ? 'is-mine' : 'is-opp'}">
          <div class="sb-name">${esc(nameOf('A'))}${S.leader === 'A' ? '<span class="sb-leader">선</span>' : ''}</div>
          <div class="sb-score">${S.score.A}</div>
        </div>
        <div class="sb-vs">:</div>
        <div class="sb-player right ${v === 'B' ? 'is-mine' : 'is-opp'}">
          <div class="sb-name">${esc(nameOf('B'))}${S.leader === 'B' ? '<span class="sb-leader">선</span>' : ''}</div>
          <div class="sb-score">${S.score.B}</div>
        </div>
      </div>

      ${trackHTML(v)}

      <div class="arena">
        <div class="arena-label">
          <span class="who">선공 · ${esc(nameOf(S.leader))}</span>
          <span class="round-pill">ROUND ${S.round}${S.overtime ? ' · OT' : ''}</span>
        </div>
        <div class="slots">
          <div class="slot-wrap">
            <div class="slot-cap ${v === 'A' ? 'mine' : ''}">${esc(nameOf('A'))}${S.leader === 'A' ? '<span class="lead-tag">선공</span>' : ''}</div>
            ${slotHTML(v, 'A')}
          </div>
          <div class="vs-mark">VS</div>
          <div class="slot-wrap">
            <div class="slot-cap ${v === 'B' ? 'mine' : ''}">${esc(nameOf('B'))}${S.leader === 'B' ? '<span class="lead-tag">선공</span>' : ''}</div>
            ${slotHTML(v, 'B')}
          </div>
        </div>
      </div>

      ${hintHTML(v)}

      <div class="hand-area">
        <div class="hand-head">
          <span class="hl">${esc(nameOf(v))}의 패</span>
          <span class="hr">남은 타일 <b>${S.remaining[v].length}</b>장</span>
        </div>
        ${handHTML(v)}
      </div>

      ${forced ? `
        <div class="hint gold" style="margin-top:14px">
          <span class="h-ico">✓</span>
          <span>승부가 확정되었습니다 — 남은 라운드를 마저 진행하거나 지금 끝낼 수 있습니다.</span>
        </div>
        <div class="rs-actions" style="margin-top:10px">
          <div class="row">
            <button class="btn btn-ghost" data-act="finish-now" type="button">지금 끝내기</button>
            <button class="btn btn-gold" data-act="next-round" type="button">남은 라운드 진행</button>
          </div>
        </div>
      ` : ''}

      ${(S.phase === 'round-end' || S.phase === 'match-end') && !forced ? `
        <div class="rs-actions" style="margin-top:14px">
          <button class="btn btn-gold btn-block" data-act="next-round" type="button">
            ${S.phase === 'match-end' ? '결과 보기' : '다음 라운드'}
          </button>
        </div>
      ` : ''}

      ${logHTML(v)}
      ${inferHTML(v)}
    `);
  }

  /* ---------- 결과 화면 ---------- */
  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    const me = online ? seat : 'A';
    const myWin = online ? w === seat : w === 'A';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : myWin ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && !myWin) ? 'lose' : 'win';
    const sub = w === 'draw'
      ? '점수가 같습니다. 다시 한 번 겨뤄보세요.'
      : local
        ? `${nameOf(w)}님이 ${S.score[w]} : ${S.score[other(w)]}로 이겼습니다.`
        : myWin
          ? `${S.score.A} : ${S.score.B} — 남은 패를 읽어내며 승부를 가져왔습니다.`
          : `${S.score.A} : ${S.score.B} — 상대가 한 수 위였습니다. 관측 기록을 복기해 보세요.`;

    const rows = S.history.map((h) => {
      const res = h.winner === 'D' ? 'd' : h.winner === me ? 'w' : 'l';
      const resTxt = h.winner === 'D' ? '무' : h.winner === me ? '승' : '패';
      return `<div class="rc-row">
        <span class="rc-n">R${h.round}</span>
        <span class="rc-tiles">
          <span class="mini-t ${colorOf(h.aTile)}">${h.aTile}</span>
          <span style="opacity:.55;font-size:11px">vs</span>
          <span class="mini-t ${colorOf(h.bTile)}">${h.bTile}</span>
          <span style="font-size:11px;color:var(--ink-mute);margin-left:2px">${esc(nameOf(h.leader))} 선</span>
        </span>
        <span class="rc-res ${res}">${resTxt}</span>
      </div>`;
    }).join('');

    shell(`
      ${head('경기 결과', `${S.history.length}라운드${S.overtime ? ' · 연장' : ''}`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 14 }).map((_, i) => `<i style="--dx:${(Math.random() * 240 - 120).toFixed(0)}px;--dy:${(120 + Math.random() * 180).toFixed(0)}px;animation-delay:${(i * 0.04).toFixed(2)}s;background:${['#d9b65f', '#f6e1a4', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>

        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.score.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.score.B}</span><span class="l">${esc(nameOf('B'))}</span></div>
        </div>

        <div class="rs-recap">
          <div class="rc-head">라운드 복기 · 모든 타일 공개</div>
          <div class="rc-rows">${rows}</div>
        </div>

        <div class="rs-actions">
          <button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 겨루기</button>
          <div class="row">
            <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
            <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>
          </div>
        </div>
      </div>
    `);
  }

  /* ======================================================================
     이벤트
     ====================================================================== */
  function doNext() {
    clearTimeout(advanceTimer);
    if (S.phase === 'match-end') { endMatch(); return; }
    if (S.history.length >= MATCH_ROUNDS && !S.overtime) { endMatch(); return; }
    nextRound();
  }

  function onClick(e) {
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const act = actEl.dataset.act;
      if (act === 'back' || act === 'lobby') {
        sfx.tap();
        if (online) { backToRoom(ctx, room); return; }
        ctx.go('#/lobby');
        return;
      }
      if (act === 'rules') {
        sfx.tap();
        openRules('blackwhite');
        return;
      }
      if (act === 'start') {
        sfx.tap();
        if (online) return;
        beginMatch();
        return;
      }
      if (act === 'options') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        openSetupSheet();
        return;
      }
      if (act === 'next-round') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'next', seq: actSync.nextSeq() }); paint(false); return; }
        doNext();
        return;
      }
      if (act === 'finish-now') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'finish', seq: actSync.nextSeq() }); paint(false); return; }
        endMatch();
        return;
      }
      if (act === 'rematch') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'rematch', seq: actSync.nextSeq() }); paint(false); return; }
        beginMatch();
        return;
      }
      if (act === 'setup') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        S.screen = 'setup';
        paint();
        openSetupSheet();
        return;
      }
    }

    const tileEl = e.target.closest('[data-tile]');
    if (tileEl && !tileEl.disabled) {
      onTilePick(S.viewer, Number(tileEl.dataset.tile));
    }
  }

  root.addEventListener('click', onClick);
  const netUnsubs = [];

  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'pick') onTilePick('B', Number(a.d && a.d.tile));
        else if (a.t === 'next' && (S.phase === 'round-end' || S.phase === 'match-end')) doNext();
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); beginMatch(); }
        else if (a.t === 'finish' && S.forcedEnd && S.phase === 'round-end') endMatch();
        else if (!a.seq) return;
        publishState(guestSnapshot());
        flushPublish();
      }));
      beginMatch();
    } else {
      S.screen = 'wait';
      S.viewer = 'B';
      netUnsubs.push(room.onSnapshot(applySnapshot));
      paint();
    }
  } else {
    paint();
    if (S.screen === 'setup') openSetupSheet();
  }

  return {
    destroy() {
      dead = true;
      netUnsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
      clearTimers();
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvent);
      closeSetupSheet();
      root.removeEventListener('click', onClick);
    },
  };
}
