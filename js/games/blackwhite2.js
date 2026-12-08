/* ==========================================================================
   games/blackwhite2.js — 흑과 백 II (BLACK & WHITE: 99)
   · 각자 99포인트 · 9라운드 · 매 라운드 원하는 만큼 비공개 승부
   · 낸 포인트는 자릿수만 색으로 공개 (0~9 흑 / 10 이상 백)
   · 남은 포인트는 5칸 표시등(0~19 / 20~39 / 40~59 / 60~79 / 80~99)으로 공개
   · 선이 확정하는 순간 표시등이 갱신 → 후는 그 변화를 보고 낸다
   · 먼저 5점(연장 2점) 승리 · 9라운드 종료 시 승점 비교 · 동점이면 33P·3R 연장
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const POINTS = 99;
const ROUNDS = 9;
const WIN_TARGET = 5;
const OT_POINTS = 33;
const OT_ROUNDS = 3;
const OT_TARGET = 2;
const TIMER_OPTIONS = [0, 15, 30, 60];

/* 성향별 승부 성향 */
const TUNING = {
  cautious: { push: 0.34, sacrifice: 0.34, read: 0.62, bluff: 0.04 },
  aggressive: { push: 0.62, sacrifice: 0.14, read: 0.8, bluff: 0.14 },
  bluffer: { push: 0.48, sacrifice: 0.26, read: 0.55, bluff: 0.3 },
};

const colorOfBid = (v) => (Number(v) <= 9 ? 'black' : 'white');
const COLOR_KO = { black: '흑', white: '백' };

/** 남은 포인트 → 켜진 표시등 칸 수 (0포인트여도 1칸은 켜진다) */
function lampCount(rem) {
  const r = Math.max(0, Math.min(POINTS, Number(rem) || 0));
  return Math.max(1, Math.min(5, Math.ceil(r / 20)));
}/** 표시등 칸 수 → 남은 포인트 범위 */
function lampRange(c) {
  const n = Math.max(1, Math.min(5, c));
  if (n >= 5) return [80, 99];
  return [20 * (n - 1), 20 * n - 1];
}
/** 이번 라운드 상대가 낸 포인트 범위 추정 (표시등 변화 + 색) */
function readBidRange(beforeRem, afterRem, color) {
  const [lo0, hi0] = lampRange(lampCount(beforeRem));
  const [lo1, hi1] = lampRange(lampCount(afterRem));
  let lo = Math.max(0, lo0 - hi1);
  let hi = Math.min(POINTS, hi0 - lo1);
  if (color === 'black') { lo = Math.max(lo, 0); hi = Math.min(hi, 9); }
  else { lo = Math.max(lo, 10); hi = Math.min(hi, 99); }
  if (hi < lo) { hi = lo; }
  return [lo, hi];
}

export function mountBlackWhite2(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('blackwhite2');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    remaining: { A: POINTS, B: POINTS },
    score: { A: 0, B: 0 },
    round: 1,
    overtime: false,
    leader: 'A',
    bids: { A: null, B: null },
    lampBefore: { A: POINTS, B: POINTS },
    phase: 'leader-bid',
    viewer: 'A',
    history: [],
    busy: false,
    thinking: false,
    settle: false,
    pendingOT: false,
    oppRange: null,
    lamps: { A: 5, B: 5 },
    draft: 10,
    lastResult: null,
    finalWinner: null,
  };

  // 게스트는 첫 스냅샷 전까지 타이머를 돌리지 않는다(방 설정이 진실)
  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  let advanceTimer = 0;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);
  const targetScore = () => (S.overtime ? OT_TARGET : WIN_TARGET);
  const roundsTotal = () => (S.overtime ? OT_ROUNDS : ROUNDS);

  function wait(ms) {
    return new Promise((res) => {
      const t = window.setTimeout(() => { if (!dead) res(); }, ms);
      timers.add(t);
    });
  }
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

  function canBidNow(viewer) {
    if (S.busy || S.thinking || S.settle) return false;
    if (S.screen !== 'play') return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.phase === 'leader-bid') return viewer === S.leader;
    if (S.phase === 'follower-bid') return viewer === other(S.leader);
    return false;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play') return false;
    if (!(S.timerSec > 0)) return false;
    return canBidNow(S.viewer);
  }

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
    if (S.phase === 'match-end') return '경기 종료';
    if (S.thinking) return '상대 사고 중';
    if (canBidNow(S.viewer)) return S.mode === 'local' ? `${nameOf(S.viewer)} 승부` : '포인트 선택';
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
    if (dead || !canBidNow(S.viewer)) { syncTimer(); return; }
    const p = S.viewer;
    const amt = S.phase === 'follower-bid' ? 0 : Math.min(5, S.remaining[p]);
    toast(`시간 초과 · ${amt}P 자동 제출`, 2200);
    submitBid(p, amt);
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     매치 생명주기
     ====================================================================== */
  function newMatch() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('blackwhite2', { timer: S.timerSec });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);

    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.remaining = { A: POINTS, B: POINTS };
    S.score = { A: 0, B: 0 };
    S.round = 1;
    S.overtime = false;
    S.history = [];
    S.settle = false;
    S.pendingOT = false;
    S.finalWinner = null;
    S.lastResult = null;
    S.busy = false;
    S.thinking = false;
    S.screen = 'play';
    S.leader = Math.random() < 0.5 ? 'A' : 'B';
    S.draft = 10;
    startRound();
  }

  async function startRound() {
    S.bids = { A: null, B: null };
    S.lampBefore = { ...S.remaining };
    S.oppRange = null;
    S.phase = 'leader-bid';
    S.lastResult = null;
    S.draft = Math.min(10, S.remaining.A);
    S.viewer = online ? seat : (S.mode === 'local' ? S.leader : 'A');
    S.busy = S.mode === 'local';
    S.thinking = false;
    paint();

    if (S.mode === 'local') {
      await showCurtain({
        name: nameOf(S.leader),
        tag: `${S.overtime ? '연장 ' : ''}ROUND ${S.round} · 선공`,
        text: '상대에게 보이지 않게 <b>포인트를 정해</b> 제출하세요.<br>0~9는 흑, 10 이상은 백으로만 공개됩니다.',
        hint: '화면을 터치해 승부를 거세요',
      });
      if (dead) return;
      S.busy = false;
      paint();
    }
    if (S.mode === 'ai' && S.leader === 'B') aiLead();
  }

  /* ======================================================================
     승부
     ====================================================================== */
  function submitBid(player, amount) {
    if (dead || !canBidNow(player)) return;
    if (online && !isHost) {
      if (player !== seat || actSync.isLocked()) return;
      const amt = clampAmount(player, amount);
      if (amt == null) return;
      S.myBid = amt;
      S.remaining.B = Math.max(0, S.remaining.B - amt);
      S.lamps = { ...(S.lamps || {}), B: lampCount(S.remaining.B) };
      if (player === S.leader) S.phase = 'follower-bid';
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'bid', amt, seq });
      paint(false);
      return;
    }
    const amt = clampAmount(player, amount);
    if (amt == null) return;
    if (S.bids[player] != null) return;

    S.bids[player] = amt;
    S.remaining[player] -= amt;
    S.oppRange = null;
    sfx.chip();

    if (player === S.leader) {
      S.phase = 'follower-bid';
      const f = other(player);
      S.oppRange = readBidRange(S.lampBefore[player], S.remaining[player], colorOfBid(amt));
      if (S.mode === 'local') {
        showFollowerCurtain(f);
      } else if (S.mode === 'ai' && f === 'B') {
        S.viewer = 'A';
        paint();
        aiFollow();
      } else {
        S.viewer = 'A';
        paint();
      }
      return;
    }
    resolveRound();
  }

  function clampAmount(player, raw) {
    const rem = S.remaining[player];
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(rem, n));
  }

  async function showFollowerCurtain(f) {
    S.busy = true;
    S.viewer = f;
    paint();
    const leaderBid = S.bids[S.leader];
    const col = COLOR_KO[colorOfBid(leaderBid)];
    const [lo, hi] = readBidRange(S.lampBefore[S.leader], S.remaining[S.leader], colorOfBid(leaderBid));
    const lampTxt = lampCount(S.lampBefore[S.leader]) === lampCount(S.remaining[S.leader])
      ? '변화 없음'
      : `${lampCount(S.lampBefore[S.leader])}칸 → ${lampCount(S.remaining[S.leader])}칸`;
    await showCurtain({
      name: nameOf(f),
      tag: `${S.overtime ? '연장 ' : ''}ROUND ${S.round} · 후공`,
      text: `상대(선공)는 <b>${col}</b>을 냈습니다.<br>상대 표시등 ${lampTxt} · 추정 <b>${lo}~${hi}P</b>`,
      hint: '화면을 터치해 승부를 거세요',
    });
    if (dead) return;
    S.busy = false;
    paint();
  }

  async function resolveRound() {
    const l = S.leader;
    const f = other(l);
    const lb = S.bids[l];
    const fb = S.bids[f];
    const winner = lb > fb ? l : fb > lb ? f : 'D';

    if (winner !== 'D') S.score[winner] += 1;

    S.lastResult = {
      winner,
      leader: l,
      aBid: S.bids.A,
      bBid: S.bids.B,
      aColor: colorOfBid(S.bids.A),
      bColor: colorOfBid(S.bids.B),
      aRemain: S.remaining.A,
      bRemain: S.remaining.B,
    };
    S.history.push({
      round: S.round,
      ot: S.overtime,
      leader: l,
      aBid: S.bids.A,
      bBid: S.bids.B,
      aColor: colorOfBid(S.bids.A),
      bColor: colorOfBid(S.bids.B),
      winner,
    });

    S.phase = 'reveal';
    S.viewer = online ? seat : (S.mode === 'local' ? f : 'A');
    paint();

    if (winner === 'D') sfx.draw();
    else if (S.mode === 'ai') (winner === 'A' ? sfx.point() : sfx.lose());
    else sfx.point();

    await sleep(1050);
    if (dead) return;

    S.phase = 'round-end';
    evaluate();
    paint();

    if (S.mode === 'ai' && !S.settle) {
      advanceTimer = window.setTimeout(() => {
        if (!dead && S.phase === 'round-end' && !S.settle) nextRound();
      }, 2100);
    }
  }

  function evaluate() {
    const target = targetScore();
    if (S.score.A >= target || S.score.B >= target) {
      S.settle = true;
      S.phase = 'match-end';
      return;
    }
    if (S.overtime) {
      if (S.round >= OT_ROUNDS) {
        S.settle = true;
        S.phase = 'match-end';
      }
      return;
    }
    if (S.round >= ROUNDS) {
      if (S.score.A === S.score.B) {
        S.pendingOT = true;
        toast('동점 — 33포인트 연장전을 시작합니다', 2400);
      } else {
        S.settle = true;
        S.phase = 'match-end';
      }
      return;
    }
    const left = ROUNDS - S.round;
    if (Math.abs(S.score.A - S.score.B) > left) {
      S.settle = true;
      S.phase = 'match-end';
    }
  }

  function nextRound() {
    clearTimeout(advanceTimer);
    if (S.phase === 'match-end') return;
    if (S.pendingOT) {
      S.pendingOT = false;
      S.overtime = true;
      S.remaining = { A: OT_POINTS, B: OT_POINTS };
      S.score = { A: 0, B: 0 };
      S.round = 1;
      S.leader = S.lastResult && S.lastResult.winner !== 'D' ? S.lastResult.winner : S.leader;
      startRound();
      return;
    }
    S.leader = S.lastResult && S.lastResult.winner !== 'D' ? S.lastResult.winner : S.leader;
    S.round += 1;
    startRound();
  }

  function endMatch() {
    if (S.screen === 'result') return;
    clearTimers();
    S.screen = 'result';
    S.settle = true;
    const w = S.score.A > S.score.B ? 'A' : S.score.B > S.score.A ? 'B' : 'draw';
    S.finalWinner = w;
    const meta = { persona: S.persona, personaName: persona().name, rounds: S.history.length, overtime: S.overtime };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'blackwhite2',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { rounds: S.history.length, overtime: S.overtime },
      });
    } else {
      addMatch({
        gameId: 'blackwhite2',
        mode: S.mode,
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        meta,
      });
    }
    if (w === 'A' || (S.mode === 'local' && w !== 'draw')) sfx.win();
    else if (w === 'draw') sfx.draw();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     AI
     ====================================================================== */
  function aiLead() {
    if (dead) return;
    S.thinking = true;
    paint();
    wait(700 + Math.random() * 650).then(() => {
      if (dead || S.phase !== 'leader-bid') return;
      S.thinking = false;
      const amt = aiLeadAmount();
      S.bids.B = amt;
      S.remaining.B -= amt;
      sfx.chip();
      S.phase = 'follower-bid';
      S.viewer = 'A';
      paint();
    });
  }

  function aiLeadAmount() {
    const tune = TUNING[S.persona] || TUNING.cautious;
    const rem = S.remaining.B;
    const my = S.score.B;
    const opp = S.score.A;
    const target = targetScore();
    const roundsLeft = Math.max(1, roundsTotal() - S.round + 1);
    const rnd = Math.random();

    if (rem <= 0) return 0;
    if (opp >= target - 1 && rnd < 0.85) {
      // 상대 매치 포인트 — 크게 간다
      return Math.min(rem, Math.round(rem * (0.42 + rnd * 0.4)));
    }
    if (my >= target - 1 && rnd < 0.8) {
      return Math.min(rem, Math.round(rem * (0.3 + rnd * 0.35)));
    }
    if (rnd < tune.sacrifice) {
      // 버리는 판 — 0~9 사이 작은 흑
      return Math.min(rem, [0, 0, 1, 2, 3, 5, 7, 9][Math.floor(Math.random() * 8)]);
    }
    const share = rem / roundsLeft;
    const factor = tune.push * (0.6 + Math.random() * 0.9);
    let amt = Math.round(share * factor);
    if (tune.bluff > 0 && Math.random() < tune.bluff) {
      amt = amt < 10 ? amt + 10 + Math.floor(Math.random() * 15) : Math.max(0, amt - 9);
    }
    return Math.max(0, Math.min(rem, amt));
  }

  async function aiFollow() {
    if (dead || S.phase !== 'follower-bid') return;
    S.thinking = true;
    paint();
    await wait(680 + Math.random() * 620);
    if (dead || S.phase !== 'follower-bid') return;
    S.thinking = false;
    const amt = aiFollowAmount();
    S.bids.B = amt;
    S.remaining.B -= amt;
    sfx.chip();
    resolveRound();
  }

  function aiFollowAmount() {
    const tune = TUNING[S.persona] || TUNING.cautious;
    const rem = S.remaining.B;
    if (rem <= 0) return 0;
    const leaderBid = S.bids[S.leader];
    const [lo, hi] = readBidRange(S.lampBefore[S.leader], S.remaining[S.leader], colorOfBid(leaderBid));
    const my = S.score.B;
    const opp = S.score.A;
    const target = targetScore();
    const roundsLeft = Math.max(1, roundsTotal() - S.round);
    const canWin = hi < rem;
    const rnd = Math.random();

    // 이미 크게 앞서고 남은 판이 적으면 굳이 사지 않는다
    if (my - opp > roundsLeft && rnd < 0.7) return Math.min(rem, 0);
    // 상대 매치 포인트면 반드시 이겨야 한다
    const mustWin = opp >= target - 1 || my >= target - 1;

    if (!canWin) {
      if (tune.bluff > 0 && rnd < tune.bluff * 0.4) return Math.min(rem, hi + 1 + Math.floor(Math.random() * 8));
      return 0;
    }
    if (mustWin) return Math.min(rem, hi + 1);
    if (rnd > tune.read) {
      // 읽기를 포기하고 버리는 선택
      return Math.min(rem, rnd < tune.sacrifice ? 0 : Math.max(0, lo - 1));
    }
    const cheapWin = Math.min(rem, hi + 1);
    // 아껴 이기기: 상대 범위의 위쪽에 걸치지 않게
    return cheapWin;
  }

  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  const revealAll = () => S.screen === 'result' || S.phase === 'match-end';

  function guestSnapshot() {
    const reveal = revealAll();
    return {
      gameId: 'blackwhite2',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      overtime: S.overtime,
      leader: S.leader,
      phase: S.phase,
      score: { ...S.score },
      remainingSelf: S.remaining.B,
      lamps: { A: lampCount(S.remaining.A), B: lampCount(S.remaining.B) },
      oppRange: S.oppRange,
      myBid: S.bids.B,
      oppColor: S.bids.A == null ? null : colorOfBid(S.bids.A),
      oppBid: reveal ? S.bids.A : null,
      history: S.history.map((h) => ({
        round: h.round,
        ot: h.ot,
        leader: h.leader,
        aColor: h.aColor,
        bColor: h.bColor,
        bBid: h.bBid,
        aBid: reveal ? h.aBid : null,
        winner: h.winner,
      })),
      lastResult: S.lastResult ? {
        winner: S.lastResult.winner,
        leader: S.lastResult.leader,
        aColor: S.lastResult.aColor,
        bColor: S.lastResult.bColor,
        aBid: reveal ? S.lastResult.aBid : null,
        bBid: S.lastResult.bBid,
        aRemain: reveal ? S.lastResult.aRemain : null,
        bRemain: S.lastResult.bRemain,
      } : null,
      names: { ...S.names },
      thinking: !!S.thinking,
      busy: !!S.busy,
      settle: S.settle,
      pendingOT: S.pendingOT,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'blackwhite2') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const draft = S.draft;
    Object.assign(S, snap);
    S.draft = draft;
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    // 게스트 화면용 남은 포인트 복원
    if (typeof snap.remainingSelf === 'number') S.remaining = { A: 0, B: snap.remainingSelf };
    if (snap.screen === 'play' && snap.round === 1 && !(snap.history || []).length) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'blackwhite2',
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
      toast(rejected.reason || '지금은 제출할 수 없습니다 — 화면이 갱신되었습니다', 2200);
    }
    paint(false);
  }

  /* ======================================================================
     렌더
     ====================================================================== */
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

  function head(sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">BLACK &amp; WHITE: 99</div>
        <h1>흑과 백 II${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 ---------- */
  function setupRows() {
    const st = loadState();
    const local = S.mode === 'local';
    return [
      ['대전 방식', local ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['포인트', `각 ${POINTS}P · ${ROUNDS}라운드`],
      ['승리', `먼저 ${WIN_TARGET}점`],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head(`${POINTS}P · ${ROUNDS}라운드`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>얼마를 걸까요?</h2>
          <p>99포인트를 아홉 판에 나눠 겁니다.<br>상대가 낸 숫자는 <b>자릿수 색</b>과 <b>남은 포인트 표시등</b>으로만 보입니다.</p>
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

  function sheetBodyHTML() {
    const local = S.mode === 'local';
    const st = loadState();
    return `
      <div class="ms-quick-note">지난 설정 — <b>${matchPrefs('blackwhite2').timer > 0 ? `${matchPrefs('blackwhite2').timer}초` : '무제한'}</b></div>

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
        <p class="seg-note">차례가 오면 카운트다운이 시작됩니다. 시간이 끝나면 선공은 5P, 후공은 0P가 자동 제출됩니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 승부마다 커튼이 뜹니다.`
            : `<b>${esc(st.players.me)}</b> vs <b>AI · ${esc(persona().name)}</b>`}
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
      title: '흑과 백 II · 경기 설정',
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
          ctx.go('#/online?game=blackwhite2');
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
      }
    });
    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      S.timerSec = Number(matchPrefs('blackwhite2').timer) || 0;
      newMatch();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newMatch();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function lampLit(p) {
    if (online && !isHost && p !== seat) {
      const l = S.lamps && S.lamps[p];
      return Math.max(1, Math.min(5, Number(l) || 5));
    }
    return lampCount(S.remaining[p]);
  }

  function lampLabel(p) {
    const known = p === S.viewer || revealAll();
    if (known) return `${S.remaining[p]}P`;
    const [lo, hi] = lampRange(lampLit(p));
    return `${lo}~${hi}P <i>추정</i>`;
  }

  function lampsHTML(p) {
    const lit = lampLit(p);
    const cells = [];
    for (let i = 5; i >= 1; i -= 1) {
      cells.push(`<span class="bw2-lamp ${i <= lit ? 'is-on' : ''}"></span>`);
    }
    return `<div class="bw2-lamps" title="남은 포인트">
      <span class="bw2-lamp-row">${cells.join('')}</span>
      <span class="bw2-rem">${lampLabel(p)}</span>
    </div>`;
  }

  function bidCardHTML(p) {
    const v = S.viewer;
    const isMe = p === v;
    const bid = S.bids[p];
    const revealed = revealAll();
    const showNum = isMe || revealed;
    const color = bid == null ? null : colorOfBid(bid);
    let body;
    if (bid == null) {
      body = `<div class="bw2-bid-empty">—</div>`;
    } else if (showNum) {
      body = `<div class="bw2-bid-num ${color}">${bid}<small>P</small></div>`;
    } else {
      body = `<div class="bw2-bid-token ${color}">${COLOR_KO[color]}<small>${color === 'black' ? '0~9' : '10+'}</small></div>`;
    }
    const badge = bid == null ? '' : `<span class="bw2-color ${color}">${COLOR_KO[color]}</span>`;
    return `<div class="bw2-side ${isMe ? 'is-mine' : 'is-opp'} ${S.leader === p && S.phase !== 'match-end' ? 'is-leader' : ''}">
      <div class="bw2-side-top">
        <span class="bw2-name">${esc(nameOf(p))}${S.leader === p ? '<i class="bw2-lead">선</i>' : ''}</span>
        ${badge}
      </div>
      ${body}
      <div class="bw2-side-bot">
        <span class="bw2-stack">${lampsHTML(p)}</span>
        <span class="bw2-score">${S.score[p]}<i>점</i></span>
      </div>
    </div>`;
  }

  function trackHTML() {
    const me = S.viewer;
    const total = roundsTotal();
    const dots = [];
    for (let i = 0; i < total; i += 1) {
      const h = S.history.filter((x) => x.ot === S.overtime)[i];
      let cls = 'rt-dot';
      if (h) cls += h.winner === 'D' ? ' is-draw' : h.winner === me ? ' is-win' : ' is-loss';
      else if (i === S.history.filter((x) => x.ot === S.overtime).length && (S.phase === 'leader-bid' || S.phase === 'follower-bid')) cls += ' is-now';
      dots.push(`<span class="${cls}">${i + 1}</span>`);
    }
    return `<div class="round-track">${dots.join('')}</div>`;
  }

  function readHintHTML() {
    if (S.phase !== 'follower-bid') return '';
    if (S.viewer !== other(S.leader)) return '';
    const lb = S.bids[S.leader];
    if (lb == null) return '';
    const color = colorOfBid(lb);
    let range = S.oppRange;
    if (!range) range = readBidRange(S.lampBefore[S.leader], S.remaining[S.leader], color);
    const [lo, hi] = range;
    return `<div class="hint gold"><span class="h-ico">${COLOR_KO[color]}</span>
      <span>선공은 <b>${COLOR_KO[color]}</b>. 남은 포인트 표시등 <b>${lampLit(S.leader)}칸</b>.
      이번에 낸 포인트는 <b>${lo}~${hi}P</b> 사이입니다.</span></div>`;
  }

  function bidPanelHTML() {
    if (S.phase === 'reveal') {
      return `<div class="bw2-wait">결과를 확인하는 중…</div>`;
    }
    if (S.phase === 'round-end' || S.phase === 'match-end') {
      const r = S.lastResult;
      if (!r) return '';
      const v = S.viewer;
      const mine = v === 'A' ? r.aBid : r.bBid;
      const oppCol = v === 'A' ? r.bColor : r.aColor;
      const res = r.winner === 'D' ? '무승부 — 승점 없이 선공이 유지됩니다'
        : r.winner === v ? '<b>라운드 승리</b> — 1점을 가져갔습니다' : '<b>라운드 패배</b> — 상대가 1점을 가져갔습니다';
      return `<div class="hint ${r.winner === 'D' ? '' : r.winner === v ? 'win' : 'lose'}">
        <span class="h-ico">${r.winner === 'D' ? '—' : r.winner === v ? '▲' : '▼'}</span>
        <span>${res}<br><span style="color:var(--ink-mute);font-size:12.5px">내 ${mine}P · 상대 ${COLOR_KO[oppCol]}</span></span>
      </div>
      <div class="rs-actions" style="margin-top:12px">
        <button class="btn btn-gold btn-block" data-act="next-round" type="button">
          ${S.settle ? '경기 결과 보기' : S.pendingOT ? '연장전 시작' : '다음 라운드'}
        </button>
      </div>`;
    }
    if (S.thinking) {
      return `<div class="bw2-wait">상대가 포인트를 고르는 중입니다…</div>`;
    }
    if (!canBidNow(S.viewer)) {
      return `<div class="bw2-wait">${esc(nameOf(S.leader === S.viewer ? other(S.viewer) : S.leader))}님이 포인트를 정하는 중입니다…</div>`;
    }

    const p = S.viewer;
    const rem = S.remaining[p];
    const draft = Math.min(S.draft, rem);
    const presets = [0, 1, 5, 10, 20, 33, 50, 99].filter((v) => v <= rem);
    if (!presets.includes(rem)) presets.push(rem);
    const uniq = [...new Set(presets)].sort((a, b) => a - b);
    return `<div class="bw2-bidbox">
      <div class="bw2-bidbox-head">
        <span>${esc(nameOf(p))} · 포인트 제출</span>
        <span class="bw2-bid-val"><b data-bid-val>${draft}</b><i>P</i></span>
      </div>
      <input class="bw2-range" type="range" min="0" max="${rem}" step="1" value="${draft}" data-act="range" aria-label="걸 포인트">
      <div class="bw2-presets">
        ${uniq.map((v) => `<button type="button" class="bw2-preset ${v === draft ? 'is-active' : ''}" data-amt="${v}">${v === rem ? `전부 ${v}` : v}</button>`).join('')}
      </div>
      <div class="bw2-bidbox-foot">
        <span class="bw2-color-preview">${COLOR_KO[colorOfBid(draft)]} · ${colorOfBid(draft) === 'black' ? '0~9' : '10 이상'}</span>
        <button class="btn btn-gold" data-act="bid" type="button">${draft}P 제출</button>
      </div>
      <p class="seg-note">제출하면 상대에게 <b>색</b>과 <b>남은 포인트 표시등 변화</b>가 즉시 보입니다. 숫자는 끝까지 비공개입니다.</p>
    </div>`;
  }

  function logHTML() {
    if (!S.history.length) return '';
    const v = S.viewer;
    const rows = S.history.slice().reverse().map((h) => {
      const mine = v === 'A' ? h.aBid : h.bBid;
      const oppColor = v === 'A' ? h.bColor : h.aColor;
      const res = h.winner === 'D' ? 'd' : h.winner === v ? 'w' : 'l';
      const resTxt = res === 'd' ? '무' : res === 'w' ? '승' : '패';
      return `<div class="log-row">
        <span class="lr-r">${h.ot ? 'OT' : 'R'}${h.round}</span>
        <span style="display:flex;gap:6px;align-items:center">
          <b style="font-family:var(--font-num);font-size:13px">${mine}P</b>
          <span style="opacity:.5;font-size:11px">vs</span>
          <b class="bw2-mini-color ${oppColor}">${COLOR_KO[oppColor]}</b>
          <span style="font-size:11px;color:var(--ink-mute)">${h.leader === v ? '내 선' : '상대 선'}</span>
        </span>
        <span class="lr-res ${res}">${resTxt}</span>
      </div>`;
    }).join('');
    return `<details class="log-box">
      <summary>관측 기록 · ${S.history.length}라운드<span class="chev">▾</span></summary>
      <div class="log-rows">${rows}</div>
    </details>`;
  }

  function renderGame() {
    const v = S.viewer;
    const myTurn = canBidNow(v);
    const isEnd = S.phase === 'round-end' || S.phase === 'match-end' || S.phase === 'reveal';
    const tb = isEnd
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하세요' })
      : myTurn
        ? turnBannerHTML({ state: 'mine', detail: S.phase === 'leader-bid' ? '선공 · 걸 포인트를 선택하세요' : '후공 · 대응할 포인트를 선택하세요' })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(other(v))}님이 포인트를 고르는 중…` });
    shell(`
      ${head(`${S.overtime ? '연장 ' : ''}R${S.round}/${roundsTotal()}`)}
      ${onlineBanner()}
      ${tb}
      ${timerHTML()}

      <div class="bw2-board">
        <div class="bw2-vs-row">
          ${bidCardHTML('A')}
          <div class="bw2-vs">VS</div>
          ${bidCardHTML('B')}
        </div>
      </div>

      ${trackHTML()}
      ${readHintHTML()}
      ${bidPanelHTML()}
      ${logHTML()}

      <div class="bw2-goal">
        <span>먼저 <b>${targetScore()}점</b> · ${S.overtime ? `연장 ${OT_ROUNDS}라운드` : `${ROUNDS}라운드`} ·
        승점 동점 시 ${S.overtime ? '무승부' : `${OT_POINTS}P · ${OT_ROUNDS}R 연장`}</span>
      </div>
    `);
  }

  /* ---------- 결과 ---------- */
  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    const myWin = online ? w === seat : w === 'A';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : myWin ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && !myWin) ? 'lose' : 'win';
    const sub = w === 'draw'
      ? '연장전까지 승점이 같습니다. 다시 겨뤄보세요.'
      : `${nameOf(w)}님이 ${S.score[w]} : ${S.score[other(w)]}로 이겼습니다.${S.overtime ? ' (연장)' : ''}`;

    const rows = S.history.map((h) => {
      const res = h.winner === 'D' ? 'd' : h.winner === S.viewer ? 'w' : 'l';
      const resTxt = h.winner === 'D' ? '무' : h.winner === S.viewer ? '승' : '패';
      return `<div class="rc-row">
        <span class="rc-n">${h.ot ? 'OT' : 'R'}${h.round}</span>
        <span class="rc-tiles">
          <span class="mini-t ${h.aColor}">${h.aBid}</span>
          <span style="opacity:.55;font-size:11px">vs</span>
          <span class="mini-t ${h.bColor}">${h.bBid}</span>
          <span style="font-size:11px;color:var(--ink-mute);margin-left:2px">${h.aBid > h.bBid ? esc(nameOf('A')) : h.bBid > h.aBid ? esc(nameOf('B')) : '무'} 선</span>
        </span>
        <span class="rc-res ${res}">${resTxt}</span>
      </div>`;
    }).join('');

    shell(`
      ${head(`${S.history.length}라운드${S.overtime ? ' · 연장' : ''}`)}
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
          <div class="rc-head">라운드 복기 · 모든 포인트 공개</div>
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
  function onClick(e) {
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const a = actEl.dataset.act;
      if (a === 'back' || a === 'lobby') {
        sfx.tap();
        if (online) { backToRoom(ctx, room); return; }
        ctx.go('#/lobby');
        return;
      }
      if (a === 'rules') { sfx.tap(); openRules('blackwhite2'); return; }
      if (a === 'start') {
        sfx.tap();
        if (online) return;
        newMatch();
        return;
      }
      if (a === 'options') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        openSetupSheet();
        return;
      }
      if (a === 'bid') {
        if (!canBidNow(S.viewer)) return;
        sfx.tap();
        submitBid(S.viewer, S.draft);
        return;
      }
      if (a === 'next-round') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'next', seq: actSync.nextSeq() }); paint(false); return; }
        if (S.settle || S.phase === 'match-end') endMatch();
        else nextRound();
        return;
      }
      if (a === 'rematch') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'rematch', seq: actSync.nextSeq() }); paint(false); return; }
        newMatch();
        return;
      }
      if (a === 'setup') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        S.screen = 'setup';
        paint();
        openSetupSheet();
        return;
      }
    }

    const amtEl = e.target.closest('[data-amt]');
    if (amtEl) {
      sfx.tap();
      S.draft = Number(amtEl.dataset.amt) || 0;
      paint();
    }
  }

  function onInput(e) {
    const range = e.target.closest('input[data-act="range"]');
    if (!range) return;
    S.draft = Math.max(0, Math.min(S.remaining[S.viewer], Number(range.value) || 0));
    const valEl = root.querySelector('[data-bid-val]');
    if (valEl) valEl.textContent = String(S.draft);
    const prev = root.querySelector('.bw2-color-preview');
    if (prev) {
      const c = colorOfBid(S.draft);
      prev.textContent = `${COLOR_KO[c]} · ${c === 'black' ? '0~9' : '10 이상'}`;
    }
    const btn = root.querySelector('[data-act="bid"]');
    if (btn) btn.textContent = `${S.draft}P 제출`;
    root.querySelectorAll('.bw2-preset').forEach((b) => {
      b.classList.toggle('is-active', Number(b.dataset.amt) === S.draft);
    });
  }

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  const netUnsubs = [];

  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'bid') submitBid('B', Number(a.amt));
        else if (a.t === 'next' && (S.phase === 'round-end' || S.phase === 'match-end')) {
          if (S.settle || S.phase === 'match-end') endMatch();
          else nextRound();
        } else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        else if (!a.seq) return;
        publishState(guestSnapshot());
        flushPublish();
      }));
      newMatch();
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
      root.removeEventListener('input', onInput);
    },
  };
}
