/* ==========================================================================
   games/cardjangki.js — 카드 장기 (CARD JANGKI · 데블스 플랜 S3 결승 1:1)
   · 5×5 보드 · 각자 왕(👑)·장(⚔)·상(🐘)·병(♟) 4기물
   · 매 라운드 행마 카드 6종 중 3장을 순서대로 비공개 예약(1수·2수·3수)
   · 공개된 행마 카드의 이동 규칙으로 자기 말 1개를 이동해 상대 왕을 포획!
   · AI 대전 / 온라인 1:1 실시간 (미공개 예약 카드 완벽 마스킹 + actSeq 동기화)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const N = 5;
const ROUND_OPTIONS = [6, 8, 10];
const TIMER_OPTIONS = [0, 25, 40, 60];

const CARDS = [
  { id: 'fwd1',  name: '전진',   ico: '⬆️', desc: '앞 1칸 (대각 앞 포함)' },
  { id: 'line2', name: '돌진 2', ico: '⏫', desc: '상하좌우 1~2칸 직선' },
  { id: 'diag1', name: '대각',   ico: '↗️', desc: '대각 4방향 1칸' },
  { id: 'side1', name: '측면',   ico: '↔️', desc: '좌우·앞 1칸' },
  { id: 'back1', name: '후퇴',   ico: '↩️', desc: '뒤·뒤대각 1칸' },
  { id: 'jump',  name: '마 점프', ico: '⚡', desc: 'L자(2×1) 뛰어넘기' },
];

const CARD_MAP = Object.fromEntries(CARDS.map((c) => [c.id, c]));

const PIECE_INFO = {
  K: { name: '왕', ico: '👑', val: 100 },
  G: { name: '장', ico: '⚔️', val: 4 },
  E: { name: '상', ico: '🐘', val: 3 },
  P: { name: '병', ico: '♟️', val: 2 },
};

function initBoard() {
  // Row 0 = B(상대, 아래로 전진 +1), Row 4 = A(나, 위로 전진 -1)
  const b = Array.from({ length: N * N }, () => null);
  b[0 * N + 1] = { side: 'B', type: 'G' };
  b[0 * N + 2] = { side: 'B', type: 'K' };
  b[0 * N + 3] = { side: 'B', type: 'E' };
  b[1 * N + 2] = { side: 'B', type: 'P' };

  b[4 * N + 1] = { side: 'A', type: 'E' };
  b[4 * N + 2] = { side: 'A', type: 'K' };
  b[4 * N + 3] = { side: 'A', type: 'G' };
  b[3 * N + 2] = { side: 'A', type: 'P' };
  return b;
}

function inside(r, c) {
  return r >= 0 && r < N && c >= 0 && c < N;
}

/** 주어진 행마 카드(cardId)로 fromIdx 기물이 갈 수 있는 모든 합법 도착 칸 */
export function legalTargets(board, fromIdx, cardId, side) {
  const pc = board[fromIdx];
  if (!pc || pc.side !== side) return [];
  const r = Math.floor(fromIdx / N);
  const c = fromIdx % N;
  const fwd = side === 'A' ? -1 : 1;
  const res = [];

  const pushIfOk = (nr, nc) => {
    if (!inside(nr, nc)) return false;
    const t = board[nr * N + nc];
    if (t && t.side === side) return false;
    res.push(nr * N + nc);
    return !t; // true if empty (can continue sliding)
  };

  if (cardId === 'fwd1') {
    pushIfOk(r + fwd, c);
    pushIfOk(r + fwd, c - 1);
    pushIfOk(r + fwd, c + 1);
  } else if (cardId === 'line2') {
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      if (pushIfOk(r + dr, c + dc)) {
        pushIfOk(r + dr * 2, c + dc * 2);
      }
    }
  } else if (cardId === 'diag1') {
    for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) pushIfOk(r + dr, c + dc);
  } else if (cardId === 'side1') {
    pushIfOk(r, c - 1);
    pushIfOk(r, c + 1);
    pushIfOk(r + fwd, c);
  } else if (cardId === 'back1') {
    pushIfOk(r - fwd, c);
    pushIfOk(r - fwd, c - 1);
    pushIfOk(r - fwd, c + 1);
  } else if (cardId === 'jump') {
    for (const [dr, dc] of [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]]) {
      pushIfOk(r + dr, c + dc);
    }
  }
  return res;
}

function allMovesForCard(board, side, cardId) {
  const moves = [];
  for (let i = 0; i < N * N; i += 1) {
    if (board[i] && board[i].side === side) {
      for (const to of legalTargets(board, i, cardId, side)) {
        moves.push({ from: i, to });
      }
    }
  }
  return moves;
}

function materialScore(board, side) {
  let s = 0;
  for (const pc of board) {
    if (pc && pc.side === side) s += PIECE_INFO[pc.type].val;
  }
  return s;
}

function pickAiPlan(board, persona) {
  const weights = persona === 'aggressive'
    ? ['line2', 'jump', 'fwd1', 'diag1', 'side1', 'back1']
    : persona === 'cautious'
      ? ['fwd1', 'side1', 'diag1', 'line2', 'back1', 'jump']
      : ['jump', 'diag1', 'line2', 'back1', 'fwd1', 'side1'];
  const pool = weights.slice();
  const plan = [];
  while (plan.length < 3) {
    const idx = Math.min(pool.length - 1, Math.floor(Math.random() * Math.min(4, pool.length)));
    plan.push(pool.splice(idx, 1)[0]);
  }
  return plan;
}

function pickAiMove(board, side, cardId, persona) {
  const moves = allMovesForCard(board, side, cardId);
  if (!moves.length) return null;
  const opp = side === 'A' ? 'B' : 'A';
  const fwd = side === 'A' ? -1 : 1;
  let best = moves[0];
  let bestScore = -1e9;
  for (const m of moves) {
    const pc = board[m.from];
    const target = board[m.to];
    let sc = Math.random() * 6;
    if (target) sc += PIECE_INFO[target.type].val * 30;
    const tr = Math.floor(m.to / N);
    const tc = m.to % N;
    // 왕 적진 입성 보너스
    if (pc.type === 'K' && ((side === 'B' && tr === N - 1) || (side === 'A' && tr === 0))) sc += 90;
    // 중앙 및 전진 선호
    sc += (side === 'B' ? tr : (N - 1 - tr)) * (persona === 'aggressive' ? 5 : 2.5);
    sc += (2 - Math.abs(tc - 2)) * 2;
    // 왕 위험도 간단 체크
    if (pc.type === 'K') {
      const oppAdj = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]
        .some(([dr, dc]) => inside(tr + dr, tc + dc) && board[(tr + dr) * N + (tc + dc)]?.side === opp);
      if (oppAdj && (!target || target.type !== 'K')) sc -= 35;
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = m;
    }
  }
  return best;
}

export function mountCardJangki(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('cardjangki');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  let aiTimer = 0;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'plan' | 'exec' | 'end'
    maxRounds: Number(isOnline ? (netSet.rounds || 8) : (savedP.rounds || 8)),
    timerSec: Number(isOnline ? (netSet.timer ?? 40) : (savedP.timer ?? 40)),
    persona: saved.prefs.lastPersona || 'cautious',

    names: { A: saved.players.me || '나', B: 'AI' },
    board: initBoard(),
    round: 1,
    stepIdx: 0, // 0, 1, 2
    firstSeat: 'A',
    turnSeat: 'A', // current mover during 'exec'
    subTurn: 0, // 0 = firstSeat, 1 = secondSeat within stepIdx
    plans: { A: null, B: null }, // host secret 3-card arrays
    planSeats: [],
    myDraftPlan: [],
    myConfirmedPlan: null, // guest local/revealed own plan
    revealedPlans: { A: [null, null, null], B: [null, null, null] },
    selectedFrom: -1,
    lastMove: null, // { from, to, side, cardId }
    kingGoal: { A: false, B: false }, // 적진 끝줄 입성 후 1수 버티기
    feed: [],
    winner: null,
    winReason: '',
  };

  function hasPlanned(seat) {
    return S.planSeats.includes(seat);
  }

  function canPlanNow() {
    if (dead || isSpec || S.phase !== 'plan') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasPlanned(mySeat);
  }

  function canExecNow() {
    if (dead || isSpec || S.phase !== 'exec') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return S.turnSeat === mySeat;
  }

  function currentCardFor(seat) {
    if (S.phase !== 'exec') return null;
    if (isHost) return S.plans[seat]?.[S.stepIdx] || null;
    return S.revealedPlans[seat]?.[S.stepIdx] || null;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'plan' && S.phase !== 'exec')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'plan') {
        for (const st of ['A', 'B']) {
          if (!S.plans[st]) {
            S.plans[st] = pickAiPlan(S.board, 'cautious');
            if (!S.planSeats.includes(st)) S.planSeats.push(st);
          }
        }
        toast('시간 초과 — 미예약 측 자동 예약', 1800);
        beginExec();
      } else if (S.phase === 'exec') {
        const cid = S.plans[S.turnSeat]?.[S.stepIdx];
        const mv = pickAiMove(S.board, S.turnSeat, cid, 'cautious');
        toast('시간 초과 — 자동 이동 처리', 1800);
        if (mv) executeMove(S.turnSeat, mv.from, mv.to);
        else passExecTurn(S.turnSeat);
      }
    },
  });

  function onModalEvt(e) {
    modalPaused = !!(e && e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function paintTimerBar() {
    if (dead) return;
    const el = root.querySelector('[data-tt-sec]');
    const fill = root.querySelector('[data-tt-fill]');
    if (!el || !fill) return;
    const snap = timer.snapshot();
    const totalMs = snap.total || S.timerSec * 1000;
    const left = (snap.running || snap.paused) ? snap.left : totalMs;
    const pct = totalMs ? Math.max(0, Math.min(100, (left / totalMs) * 100)) : 0;
    el.textContent = String(secLeft(left));
    fill.style.width = `${pct}%`;
  }

  function syncTurnTimer() {
    if (dead || (S.phase !== 'plan' && S.phase !== 'exec') || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function startMatch() {
    clearTimeout(aiTimer);
    if (isOnline) {
      const m = room.meta || {};
      S.names = { A: m.hostName || '호스트', B: m.guestName || '게스트' };
    } else {
      S.names = { A: saved.players.me || '나', B: `AI ${personaById(S.persona).name}` };
    }
    S.board = initBoard();
    S.round = 1;
    S.stepIdx = 0;
    S.firstSeat = 'A';
    S.turnSeat = 'A';
    S.subTurn = 0;
    S.lastMove = null;
    S.selectedFrom = -1;
    S.kingGoal = { A: false, B: false };
    S.winner = null;
    S.winReason = '';
    S.feed = [`카드 장기 개시! 매 라운드 행마 카드 3장을 순서대로 예약하세요 (최대 ${S.maxRounds}R)`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startPlanRound();
  }

  function startPlanRound() {
    clearTimeout(aiTimer);
    S.phase = 'plan';
    S.firstSeat = S.round % 2 === 1 ? 'A' : 'B';
    S.stepIdx = 0;
    S.subTurn = 0;
    S.plans = { A: null, B: null };
    S.planSeats = [];
    S.myDraftPlan = [];
    S.myConfirmedPlan = null;
    S.revealedPlans = { A: [null, null, null], B: [null, null, null] };
    S.selectedFrom = -1;
    if (!isOnline) {
      S.plans.B = pickAiPlan(S.board, S.persona);
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitPlan(seat, rawPlan) {
    if (dead || S.phase !== 'plan') return false;
    if (seat !== 'A' && seat !== 'B') return false;
    if (!Array.isArray(rawPlan) || rawPlan.length !== 3) return false;
    const uniq = new Set(rawPlan);
    if (uniq.size !== 3 || rawPlan.some((id) => !CARD_MAP[id])) return false;
    if (S.plans[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.myConfirmedPlan = rawPlan.slice();
      S.planSeats = [...S.planSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'plan', plan: rawPlan.slice(), seq });
      paint();
      return true;
    }

    S.plans[seat] = rawPlan.slice();
    if (seat === mySeat) S.myConfirmedPlan = rawPlan.slice();
    if (!S.planSeats.includes(seat)) S.planSeats.push(seat);
    sfx.chip();

    if (S.plans.A && S.plans.B) {
      beginExec();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function updateRevealedPlans() {
    const rev = { A: [null, null, null], B: [null, null, null] };
    for (let i = 0; i < 3; i += 1) {
      if (i < S.stepIdx) {
        rev.A[i] = S.plans.A?.[i] || null;
        rev.B[i] = S.plans.B?.[i] || null;
      } else if (i === S.stepIdx) {
        const second = S.firstSeat === 'A' ? 'B' : 'A';
        rev[S.firstSeat][i] = S.plans[S.firstSeat]?.[i] || null;
        if (S.subTurn >= 1) rev[second][i] = S.plans[second]?.[i] || null;
      }
    }
    S.revealedPlans = rev;
  }

  function beginExec() {
    S.phase = 'exec';
    S.stepIdx = 0;
    S.subTurn = 0;
    S.turnSeat = S.firstSeat;
    S.selectedFrom = -1;
    updateRevealedPlans();
    S.feed.push(`R${S.round} 예약 완료 · 선공 ${S.names[S.firstSeat]} 1수 공개!`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();
    advanceOrPromptExec();
  }

  function advanceOrPromptExec() {
    if (dead || S.phase !== 'exec') return;
    updateRevealedPlans();
    const seat = S.turnSeat;
    // 왕 적진 입성 1턴 생존 체크
    if (S.kingGoal[seat]) {
      const stillIn = S.board.some((pc, idx) => pc && pc.side === seat && pc.type === 'K' && ((seat === 'A' && Math.floor(idx / N) === 0) || (seat === 'B' && Math.floor(idx / N) === N - 1)));
      if (stillIn) {
        finishMatch(seat, '왕 적진 입성 1턴 생존 승리!');
        return;
      }
      S.kingGoal[seat] = false;
    }

    const cid = S.plans[seat]?.[S.stepIdx];
    const moves = allMovesForCard(S.board, seat, cid);
    if (!moves.length) {
      S.feed.push(`R${S.round}-${S.stepIdx + 1} ${S.names[seat]} [${CARD_MAP[cid].name}] 이동 불가 → 패스`);
      if (S.feed.length > 8) S.feed = S.feed.slice(-8);
      nextSubTurn();
      return;
    }

    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();

    if (!isOnline && seat === 'B') {
      aiTimer = window.setTimeout(() => {
        if (dead || S.phase !== 'exec' || S.turnSeat !== 'B') return;
        const mv = pickAiMove(S.board, 'B', cid, S.persona);
        if (mv) executeMove('B', mv.from, mv.to);
        else passExecTurn('B');
      }, 450);
    }
  }

  function executeMove(seat, fromIdx, toIdx) {
    if (dead || S.phase !== 'exec' || S.turnSeat !== seat) return false;
    const cid = currentCardFor(seat);
    if (!cid) return false;
    const targets = legalTargets(S.board, fromIdx, cid, seat);
    if (!targets.includes(toIdx)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      const pc = S.board[fromIdx];
      S.board[toIdx] = pc;
      S.board[fromIdx] = null;
      S.lastMove = { from: fromIdx, to: toIdx, side: seat, cardId: cid };
      S.selectedFrom = -1;
      S.turnSeat = seat === 'A' ? 'B' : 'A';
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'move', from: fromIdx, to: toIdx, seq });
      paint();
      return true;
    }

    const pc = S.board[fromIdx];
    const captured = S.board[toIdx];
    S.board[toIdx] = pc;
    S.board[fromIdx] = null;
    S.lastMove = { from: fromIdx, to: toIdx, side: seat, cardId: cid };
    S.selectedFrom = -1;
    sfx.tap();

    const cardName = CARD_MAP[cid].name;
    const capTxt = captured ? ` (${PIECE_INFO[captured.type].ico}${PIECE_INFO[captured.type].name} 포획!)` : '';
    S.feed.push(`R${S.round}-${S.stepIdx + 1} ${S.names[seat]} [${cardName}] ${PIECE_INFO[pc.type].name} 이동${capTxt}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    if (captured && captured.type === 'K') {
      finishMatch(seat, '상대 왕(👑) 포획 승리!');
      return true;
    }

    // 적진 끝줄 왕 입성 여부 기록
    const tr = Math.floor(toIdx / N);
    if (pc.type === 'K' && ((seat === 'A' && tr === 0) || (seat === 'B' && tr === N - 1))) {
      S.kingGoal[seat] = true;
      S.feed.push(`⚡ ${S.names[seat]} 왕이 적진 끝줄에 입성했습니다! 1턴 버티면 승리!`);
    }

    nextSubTurn();
    return true;
  }

  function passExecTurn(seat) {
    if (dead || S.phase !== 'exec' || S.turnSeat !== seat) return;
    nextSubTurn();
  }

  function nextSubTurn() {
    if (S.subTurn === 0) {
      S.subTurn = 1;
      S.turnSeat = S.firstSeat === 'A' ? 'B' : 'A';
      advanceOrPromptExec();
      return;
    }
    if (S.stepIdx < 2) {
      S.stepIdx += 1;
      S.subTurn = 0;
      S.turnSeat = S.firstSeat;
      advanceOrPromptExec();
      return;
    }
    // 라운드 종료
    if (S.round >= S.maxRounds) {
      const scA = materialScore(S.board, 'A');
      const scB = materialScore(S.board, 'B');
      const w = scA > scB ? 'A' : scB > scA ? 'B' : 'draw';
      finishMatch(w, `${S.maxRounds}라운드 종료 · 잔여 기물 점수 판정 (${scA - 100} vs ${scB - 100})`);
      return;
    }
    S.round += 1;
    startPlanRound();
  }

  function finishMatch(winner, reason) {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.winner = winner;
    S.winReason = reason || '';
    S.selectedFrom = -1;
    if (isHost && S.plans.A && S.plans.B) {
      S.revealedPlans = { A: S.plans.A.slice(), B: S.plans.B.slice() };
    }
    if (winner === 'draw') sfx.draw();
    else if (winner === mySeat || (!isOnline && winner === 'A')) sfx.win();
    else sfx.lose();

    const pA = S.board.filter((p) => p && p.side === 'A').length;
    const pB = S.board.filter((p) => p && p.side === 'B').length;

    if (isOnline && isHost) {
      finishOnlineMatch({
        room,
        gameId: 'cardjangki',
        winner,
        scoreA: pA,
        scoreB: pB,
        names: S.names,
        extra: { round: S.round, reason },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'cardjangki',
        mode: 'ai',
        winner,
        scoreA: pA,
        scoreB: pB,
        names: S.names,
        meta: { round: S.round, reason, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (미공개 예약 카드는 절대 전송하지 않음!) ---------- */
  function makeSnapshot() {
    // 게스트(B) 전용 마스킹: A의 미공개 예약은 revealedPlans로만 전송, B 본인 예약은 전송하지 않아도 로컬 보유
    return {
      gameId: 'cardjangki',
      phase: S.phase,
      maxRounds: S.maxRounds,
      timerSec: S.timerSec,
      names: { ...S.names },
      board: S.board.map((p) => (p ? { ...p } : null)),
      round: S.round,
      stepIdx: S.stepIdx,
      firstSeat: S.firstSeat,
      turnSeat: S.turnSeat,
      subTurn: S.subTurn,
      planSeats: S.planSeats.slice(),
      revealedPlans: { A: S.revealedPlans.A.slice(), B: S.revealedPlans.B.slice() },
      lastMove: S.lastMove ? { ...S.lastMove } : null,
      kingGoal: { ...S.kingGoal },
      feed: S.feed.slice(),
      winner: S.winner,
      winReason: S.winReason,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'cardjangki' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const newRound = snap.round !== S.round || (snap.phase === 'plan' && S.phase !== 'plan');

    S.phase = snap.phase;
    S.maxRounds = snap.maxRounds;
    S.timerSec = snap.timerSec;
    S.names = snap.names || S.names;
    S.board = Array.isArray(snap.board) ? snap.board.map((p) => (p ? { ...p } : null)) : initBoard();
    S.round = snap.round || 1;
    S.stepIdx = snap.stepIdx || 0;
    S.firstSeat = snap.firstSeat || 'A';
    S.turnSeat = snap.turnSeat || 'A';
    S.subTurn = snap.subTurn || 0;
    S.planSeats = Array.isArray(snap.planSeats) ? snap.planSeats.slice() : [];
    S.revealedPlans = snap.revealedPlans || { A: [null, null, null], B: [null, null, null] };
    S.lastMove = snap.lastMove || null;
    S.kingGoal = snap.kingGoal || { A: false, B: false };
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;
    S.winReason = snap.winReason || '';

    if (newRound) {
      S.myDraftPlan = [];
      S.myConfirmedPlan = null;
      S.selectedFrom = -1;
    }
    if (wasEnd && S.phase === 'plan') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const pA = S.board.filter((p) => p && p.side === 'A').length;
      const pB = S.board.filter((p) => p && p.side === 'B').length;
      recordOnlineMatchOnce(S, {
        gameId: 'cardjangki',
        winner: S.winner,
        mySeat,
        scoreA: pA,
        scoreB: pB,
        names: S.names,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 이동할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '카드 장기 연결 중', '호스트가 5×5 장기판을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">CARD JANGKI · 1:1</div><h1>카드 장기</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">PROGRAMMING STRATEGY · 5×5 BOARD</span>
            <h2>세 수 앞을 예약해 상대의 왕을 잡아라</h2>
            <p>매 라운드 행마 카드 6장 중 <b>3장을 순서대로 비공개 예약</b>합니다.<br>공개된 행마 카드의 이동 규칙으로 내 말을 움직여 상대 👑 왕을 잡거나 적진 끝줄에서 1턴 버티면 승리!</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">최대 라운드</div>
            <div class="seg">${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.maxRounds === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">카드 장기 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCanPlan = canPlanNow();
    const myCanExec = canExecNow();
    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const activeCardId = S.phase === 'exec' ? currentCardFor(S.turnSeat) : null;
    const activeCard = activeCardId ? CARD_MAP[activeCardId] : null;
    const legalDest = (myCanExec && S.selectedFrom >= 0 && activeCardId)
      ? new Set(legalTargets(S.board, S.selectedFrom, activeCardId, mySeat))
      : new Set();

    // 게스트 시점(B)일 때 보드를 뒤집어 내 말이 아래에 오도록 렌더
    const flip = mySeat === 'B';
    const indices = Array.from({ length: N * N }, (_, i) => (flip ? (N * N - 1 - i) : i));

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'plan'
        ? (myCanPlan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round} 행마 3장 예약`, detail: `1수→2수→3수 순서로 카드 3장을 고르세요 (${S.myDraftPlan.length}/3)` })
          : turnBannerHTML({ state: 'wait', label: '예약 완료', detail: isSpec ? '두 플레이어가 행마 카드를 예약 중…' : '상대의 행마 예약을 기다리는 중…' }))
        : myCanExec
          ? turnBannerHTML({ state: 'mine', label: `${S.stepIdx + 1}수 실행 · ${activeCard ? `${activeCard.ico} ${activeCard.name}` : ''}`, detail: activeCard ? `${activeCard.desc} — 내 말을 고른 뒤 목적지를 탭하세요` : '' })
          : turnBannerHTML({ state: 'opp', label: '상대 이동 중', detail: `${S.names[S.turnSeat]}님이 ${activeCard ? `[${activeCard.name}]` : ''} 카드로 이동 중…` });

    const myShownPlan = isSpec
      ? S.revealedPlans.A
      : (S.myConfirmedPlan || S.revealedPlans[mySeat]);
    const oppShownPlan = S.revealedPlans[oppSeat];

    const slotRow = (label, arr, side) => `
      <div class="cj-plan-row ${S.phase === 'exec' && S.turnSeat === side ? 'is-turn' : ''}">
        <span class="cj-pname">${esc(label)}</span>
        <div class="cj-slots">
          ${[0, 1, 2].map((i) => {
            const cid = arr?.[i];
            const c = cid ? CARD_MAP[cid] : null;
            const cur = S.phase === 'exec' && S.stepIdx === i && S.turnSeat === side;
            const past = S.phase === 'exec' && i < S.stepIdx;
            return `<span class="cj-slot ${cur ? 'is-cur' : ''} ${past ? 'is-past' : ''}">${c ? `${c.ico} ${c.name}` : `${i + 1}수 ?`}</span>`;
          }).join('')}
        </div>
      </div>`;

    const boardHtml = `
      <div class="cj-board-wrap">
        <div class="cj-board">
          ${indices.map((idx) => {
            const pc = S.board[idx];
            const isSel = idx === S.selectedFrom;
            const isDest = legalDest.has(idx);
            const isLast = S.lastMove && (S.lastMove.from === idx || S.lastMove.to === idx);
            const isMinePiece = myCanExec && pc && pc.side === mySeat && activeCardId && legalTargets(S.board, idx, activeCardId, mySeat).length > 0;
            const clickable = isDest || isMinePiece;
            const row = Math.floor(idx / N);
            const isGoalRow = (mySeat === 'A' && row === 0) || (mySeat === 'B' && row === N - 1);
            return `<button type="button" class="cj-cell ${isGoalRow ? 'is-goal' : ''} ${isSel ? 'is-sel' : ''} ${isDest ? 'is-dest' : ''} ${isLast ? 'is-last' : ''} ${isMinePiece ? 'is-pick' : ''}" data-cell="${idx}" ${clickable ? '' : 'disabled'}>
              ${pc ? `<span class="cj-piece side-${pc.side} ${pc.side === mySeat ? 'is-me' : 'is-opp'}"><i>${PIECE_INFO[pc.type].ico}</i><b>${PIECE_INFO[pc.type].name}</b></span>` : (isDest ? '<span class="cj-dot"></span>' : '')}
            </button>`;
          }).join('')}
        </div>
      </div>`;

    const planUi = S.phase === 'plan' ? (
      myCanPlan ? `
        <div class="cj-deck-box">
          <div class="cj-deck-head">
            <span>행마 카드 3장을 순서대로 선택 (${S.myDraftPlan.length}/3)</span>
            <button type="button" class="btn btn-ghost btn-sm" data-act="clear-plan" ${S.myDraftPlan.length ? '' : 'disabled'}>초기화</button>
          </div>
          <div class="cj-cards">
            ${CARDS.map((c) => {
              const ord = S.myDraftPlan.indexOf(c.id);
              return `<button type="button" class="cj-card ${ord >= 0 ? 'is-picked' : ''}" data-card="${c.id}">
                ${ord >= 0 ? `<span class="cj-ord">${ord + 1}수</span>` : ''}
                <span class="cj-ico">${c.ico}</span>
                <b>${c.name}</b>
                <small>${c.desc}</small>
              </button>`;
            }).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit-plan" ${S.myDraftPlan.length === 3 ? '' : 'disabled'}>${S.myDraftPlan.length === 3 ? '3수 예약 확정' : `카드 ${3 - S.myDraftPlan.length}장 더 선택`}</button>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '두 플레이어가 행마 카드를 예약 중입니다…' : '행마 3장을 예약했습니다. 상대를 기다리는 중…'}</div>`
    ) : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '무승부!' : `${esc(S.names[S.winner])} 승리!`}</h2>
        <p>${esc(S.winReason)}</p>
        <div class="rs-actions">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button><button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button><button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>`}
        </div>
      </div>`;
    })() : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">CARD JANGKI · 5×5</div><h1>카드 장기 <small>R${S.round}/${S.maxRounds}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${(S.phase === 'plan' || S.phase === 'exec') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'plan' ? '3수 비공개 예약' : `${S.stepIdx + 1}수 실행`}</span>
      </div>` : ''}
      ${resultHtml}
      <div class="cj-plans">
        ${slotRow(S.names[oppSeat], oppShownPlan, oppSeat)}
        ${slotRow(S.names[isSpec ? 'A' : mySeat], myShownPlan, isSpec ? 'A' : mySeat)}
      </div>
      ${boardHtml}
      ${planUi}
      <div class="feed">
        ${S.feed.slice().reverse().map((txt) => `<div class="feed-row"><span class="fr-t">${esc(txt)}</span></div>`).join('')}
      </div>
    </div>`;
    paintTimerBar();
  }

  function onRootClick(e) {
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') {
        if (isOnline) backToRoom(ctx, room);
        else ctx.go('#/lobby');
        return;
      }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('cardjangki'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('cardjangki', { rounds: S.maxRounds, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'clear-plan' && canPlanNow()) {
        S.myDraftPlan = [];
        paint();
        return;
      }
      if (a === 'submit-plan' && canPlanNow() && S.myDraftPlan.length === 3) {
        submitPlan(mySeat, S.myDraftPlan);
        return;
      }
    }

    if (S.phase === 'setup') {
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.maxRounds = Number(rb.dataset.rounds) || 8; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const cardEl = e.target.closest('[data-card]');
    if (cardEl && canPlanNow()) {
      const cid = cardEl.dataset.card;
      const idx = S.myDraftPlan.indexOf(cid);
      if (idx >= 0) S.myDraftPlan.splice(idx, 1);
      else if (S.myDraftPlan.length < 3) S.myDraftPlan.push(cid);
      sfx.tap();
      paint();
      return;
    }

    const cellEl = e.target.closest('[data-cell]');
    if (cellEl && !cellEl.disabled && canExecNow()) {
      const idx = Number(cellEl.dataset.cell);
      const cid = currentCardFor(mySeat);
      if (S.selectedFrom >= 0 && legalTargets(S.board, S.selectedFrom, cid, mySeat).includes(idx)) {
        executeMove(mySeat, S.selectedFrom, idx);
        return;
      }
      if (S.board[idx] && S.board[idx].side === mySeat) {
        S.selectedFrom = (S.selectedFrom === idx) ? -1 : idx;
        sfx.tap();
        paint();
      }
    }
  }

  root.addEventListener('click', onRootClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'plan' && act.seat) {
          const ok = submitPlan(act.seat, act.plan);
          if (!ok) {
            actSync.rejectHost(act, '예약할 수 없는 상태입니다');
            publishState(makeSnapshot());
          }
          flushPublish();
          return;
        }
        if (act.t === 'move' && act.seat) {
          const ok = executeMove(act.seat, Number(act.from), Number(act.to));
          if (!ok) {
            actSync.rejectHost(act, '합법적인 이동이 아닙니다');
            publishState(makeSnapshot());
          }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      sendAction({ t: 'sync' });
      paint();
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      timer.destroy();
      clearTimeout(aiTimer);
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
