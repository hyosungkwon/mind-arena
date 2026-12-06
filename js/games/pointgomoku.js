/* ==========================================================================
   games/pointgomoku.js — 포인트 오목 (POINT GOMOKU · 1:1 비밀 포인트 베팅 오목)
   · 9×9 오목판 + 각자 100P(80/100/120P) 시작!
   · 매 턴 두 사람이 포인트를 비밀 베팅 → 더 많이 건 쪽이 돌을 놓을 착수권 획득!
   · 양측 모두 건 포인트 소진 / 동률 시 타이브레이커(⚖) 보유자가 착수 후 ⚖ 상대 이동
   · 가로·세로·대각선 5목을 먼저 완성하면 즉시 승리!
   · AI 대전 / 온라인 1:1 실시간 (비밀 베팅 완벽 마스킹 + actSeq 동기화)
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

const N = 9;
const PT_OPTIONS = [80, 100, 120];
const TIMER_OPTIONS = [0, 20, 30, 45];
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

function emptyBoard() {
  return Array.from({ length: N * N }, () => '');
}

/** 5목 완성 여부 & 승리 좌표 반환 */
export function findFive(board, stone) {
  for (let r = 0; r < N; r += 1) {
    for (let c = 0; c < N; c += 1) {
      if (board[r * N + c] !== stone) continue;
      for (const [dr, dc] of DIRS) {
        const line = [r * N + c];
        for (let k = 1; k < 5; k += 1) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (nr < 0 || nr >= N || nc < 0 || nc >= N) break;
          if (board[nr * N + nc] !== stone) break;
          line.push(nr * N + nc);
        }
        if (line.length === 5) return line;
      }
    }
  }
  return null;
}

/** 특정 칸에 stone을 뒀을 때의 공격 점수 평가 */
function scoreCell(board, idx, stone) {
  if (board[idx]) return -1;
  const r = Math.floor(idx / N);
  const c = idx % N;
  let score = 0;
  for (const [dr, dc] of DIRS) {
    let cnt = 1;
    let open = 0;
    for (const sign of [1, -1]) {
      let nr = r + dr * sign;
      let nc = c + dc * sign;
      while (nr >= 0 && nr < N && nc >= 0 && nc < N && board[nr * N + nc] === stone) {
        cnt += 1;
        nr += dr * sign;
        nc += dc * sign;
      }
      if (nr >= 0 && nr < N && nc >= 0 && nc < N && !board[nr * N + nc]) open += 1;
    }
    if (cnt >= 5) score += 100000;
    else if (cnt === 4 && open >= 1) score += open === 2 ? 12000 : 3500;
    else if (cnt === 3 && open === 2) score += 1400;
    else if (cnt === 3 && open === 1) score += 220;
    else if (cnt === 2 && open === 2) score += 110;
    else if (cnt === 2 && open === 1) score += 25;
  }
  // 중앙 선호
  score += Math.max(0, 8 - (Math.abs(r - 4) + Math.abs(c - 4))) * 4;
  return score;
}

function bestCellFor(board, myStone, oppStone) {
  let bestIdx = Math.floor((N * N) / 2);
  let bestScore = -1;
  for (let i = 0; i < N * N; i += 1) {
    if (board[i]) continue;
    const atk = scoreCell(board, i, myStone);
    const def = scoreCell(board, i, oppStone);
    const total = atk >= 100000 ? 500000 : def >= 100000 ? 250000 : atk * 1.12 + def * 0.96;
    if (total > bestScore) {
      bestScore = total;
      bestIdx = i;
    }
  }
  return { idx: bestIdx, score: bestScore };
}

function pickAiBid(S) {
  const aiPts = S.pts.B;
  const oppPts = S.pts.A;
  if (aiPts <= 0) return 0;
  const move = bestCellFor(S.board, 'B', 'A');
  const urgent = move.score >= 100000; // 즉승 또는 상대 4목 방어!
  const strong = move.score >= 1400;

  let target;
  if (urgent) {
    target = Math.min(aiPts, Math.max(Math.round(aiPts * 0.42), Math.min(aiPts, oppPts + 1)));
  } else if (strong) {
    target = Math.round(aiPts * (S.persona === 'aggressive' ? 0.28 : 0.2));
  } else {
    target = Math.round(aiPts * (S.persona === 'cautious' ? 0.08 : S.persona === 'aggressive' ? 0.16 : 0.12));
  }
  if (S.persona === 'bluffer' && !urgent && Math.random() < 0.25) target = 0;
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.max(0, Math.min(aiPts, Math.round(target * jitter)));
}

export function mountPointGomoku(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('pointgomoku');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  let aiTimer = 0;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'bid' | 'place' | 'end'
    startPts: Number(isOnline ? (netSet.pts || 100) : (savedP.pts || 100)),
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedP.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    names: { A: saved.players.me || '나', B: 'AI' },
    board: emptyBoard(),
    winLine: null,
    lastCell: -1,
    pts: { A: 100, B: 100 },
    tiebreak: 'A', // 동률 시 착수권 보유자 (사용 후 교대)
    turn: 1,
    bids: { A: null, B: null }, // host-only secret
    bidSeats: [], // public submitted seats
    lastBidResult: null, // { a, b, winner, wasTie }
    placer: null, // 'A' | 'B' during 'place'
    draftBid: 8,
    feed: [],
    winner: null,
  };

  function myPts() {
    return Number(S.pts[mySeat]) || 0;
  }

  function hasBid(seat) {
    return S.bidSeats.includes(seat);
  }

  function canBidNow() {
    if (dead || isSpec || S.phase !== 'bid') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasBid(mySeat);
  }

  function canPlaceNow() {
    if (dead || isSpec || S.phase !== 'place') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return S.placer === mySeat;
  }

  function clampDraft() {
    S.draftBid = Math.max(0, Math.min(myPts(), Math.round(Number(S.draftBid) || 0)));
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'bid' && S.phase !== 'place')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'bid') {
        if (S.bids.A == null) { S.bids.A = 0; if (!S.bidSeats.includes('A')) S.bidSeats.push('A'); }
        if (S.bids.B == null) { S.bids.B = 0; if (!S.bidSeats.includes('B')) S.bidSeats.push('B'); }
        toast('시간 초과 — 미입찰 측 0P 자동 제출', 1800);
        resolveBids();
      } else if (S.phase === 'place' && S.placer) {
        const opp = S.placer === 'A' ? 'B' : 'A';
        const pick = bestCellFor(S.board, S.placer, opp);
        toast('시간 초과 — 자동 착수 처리', 1800);
        placeStone(S.placer, pick.idx);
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
    if (dead || (S.phase !== 'bid' && S.phase !== 'place') || !S.timerSec || (isOnline && !isHost)) {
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
    S.board = emptyBoard();
    S.winLine = null;
    S.lastCell = -1;
    S.pts = { A: S.startPts, B: S.startPts };
    S.tiebreak = Math.random() < 0.5 ? 'A' : 'B';
    S.turn = 1;
    S.lastBidResult = null;
    S.winner = null;
    S.feed = [`포인트 오목 시작! 각 ${S.startPts}P · 초기 타이브레이커(⚖) ${S.names[S.tiebreak]}`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startBidTurn();
  }

  function startBidTurn() {
    clearTimeout(aiTimer);
    S.phase = 'bid';
    S.placer = null;
    S.bids = { A: null, B: null };
    S.bidSeats = [];
    if (!isOnline) {
      S.bids.B = pickAiBid(S);
    }
    S.draftBid = Math.min(myPts(), Math.max(0, Math.min(10, Math.round(myPts() * 0.12))));
    clampDraft();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitBid(seat, rawAmt) {
    if (dead || S.phase !== 'bid') return false;
    if (seat !== 'A' && seat !== 'B') return false;
    if (S.bids[seat] != null) return false;
    const amt = Math.max(0, Math.min(S.pts[seat], Math.round(Number(rawAmt) || 0)));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.bidSeats = [...S.bidSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'bid', amt, seq });
      paint();
      return true;
    }

    S.bids[seat] = amt;
    if (!S.bidSeats.includes(seat)) S.bidSeats.push(seat);
    sfx.chip();

    if (S.bids.A != null && S.bids.B != null) {
      resolveBids();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveBids() {
    timer.stop();
    const a = Math.max(0, Math.min(S.pts.A, Number(S.bids.A) || 0));
    const b = Math.max(0, Math.min(S.pts.B, Number(S.bids.B) || 0));
    S.pts.A -= a;
    S.pts.B -= b;

    let winSeat;
    let wasTie = false;
    if (a > b) winSeat = 'A';
    else if (b > a) winSeat = 'B';
    else {
      wasTie = true;
      winSeat = S.tiebreak;
      S.tiebreak = S.tiebreak === 'A' ? 'B' : 'A';
    }

    S.lastBidResult = { a, b, winner: winSeat, wasTie };
    S.placer = winSeat;
    S.phase = 'place';
    S.feed.push(`T${S.turn}: ${S.names.A} ${a}P vs ${S.names.B} ${b}P → ${S.names[winSeat]} 착수권${wasTie ? ' (⚖동률)' : ''}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();

    if (!isOnline && winSeat === 'B') {
      aiTimer = window.setTimeout(() => {
        if (dead || S.phase !== 'place' || S.placer !== 'B') return;
        const pick = bestCellFor(S.board, 'B', 'A');
        placeStone('B', pick.idx);
      }, 420);
    }
  }

  function placeStone(seat, rawIdx) {
    if (dead || S.phase !== 'place' || S.placer !== seat) return false;
    const idx = Number(rawIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= N * N || S.board[idx]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.board[idx] = seat;
      S.lastCell = idx;
      S.placer = null;
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'place', idx, seq });
      paint();
      return true;
    }

    S.board[idx] = seat;
    S.lastCell = idx;
    sfx.tap();

    const five = findFive(S.board, seat);
    if (five) {
      S.winLine = five;
      finishMatch(seat);
      return true;
    }
    if (S.board.every((c) => !!c)) {
      const w = S.pts.A > S.pts.B ? 'A' : S.pts.B > S.pts.A ? 'B' : 'draw';
      finishMatch(w);
      return true;
    }
    S.turn += 1;
    startBidTurn();
    return true;
  }

  function finishMatch(winner) {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.placer = null;
    S.winner = winner;

    if (winner === 'draw') sfx.draw();
    else if (winner === mySeat || (!isOnline && winner === 'A')) sfx.win();
    else sfx.lose();

    const stonesA = S.board.filter((x) => x === 'A').length;
    const stonesB = S.board.filter((x) => x === 'B').length;

    if (isOnline && isHost) {
      finishOnlineMatch({
        room,
        gameId: 'pointgomoku',
        winner,
        scoreA: stonesA,
        scoreB: stonesB,
        names: S.names,
        extra: { turns: S.turn, ptsA: S.pts.A, ptsB: S.pts.B },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'pointgomoku',
        mode: 'ai',
        winner,
        scoreA: stonesA,
        scoreB: stonesB,
        names: S.names,
        meta: { turns: S.turn, ptsA: S.pts.A, ptsB: S.pts.B, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (진행 중 비밀 베팅 금액 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'pointgomoku',
      phase: S.phase,
      startPts: S.startPts,
      timerSec: S.timerSec,
      names: { ...S.names },
      board: S.board.slice(),
      winLine: S.winLine ? S.winLine.slice() : null,
      lastCell: S.lastCell,
      pts: { ...S.pts },
      tiebreak: S.tiebreak,
      turn: S.turn,
      bidSeats: S.bidSeats.slice(),
      lastBidResult: S.lastBidResult,
      placer: S.placer,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'pointgomoku' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const turnChanged = snap.turn !== S.turn || (snap.phase === 'bid' && S.phase !== 'bid');

    S.phase = snap.phase;
    S.startPts = snap.startPts;
    S.timerSec = snap.timerSec;
    S.names = snap.names || S.names;
    S.board = Array.isArray(snap.board) ? snap.board.slice() : emptyBoard();
    S.winLine = Array.isArray(snap.winLine) ? snap.winLine.slice() : null;
    S.lastCell = snap.lastCell ?? -1;
    S.pts = snap.pts || S.pts;
    S.tiebreak = snap.tiebreak || 'A';
    S.turn = snap.turn || 1;
    S.bidSeats = Array.isArray(snap.bidSeats) ? snap.bidSeats.slice() : [];
    S.lastBidResult = snap.lastBidResult || null;
    S.placer = snap.placer || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (turnChanged) {
      S.draftBid = Math.min(myPts(), Math.max(0, Math.min(10, Math.round(myPts() * 0.12))));
    }
    clampDraft();
    if (wasEnd && S.phase === 'bid') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const stonesA = S.board.filter((x) => x === 'A').length;
      const stonesB = S.board.filter((x) => x === 'B').length;
      recordOnlineMatchOnce(S, {
        gameId: 'pointgomoku',
        winner: S.winner,
        mySeat,
        scoreA: stonesA,
        scoreB: stonesB,
        names: S.names,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 행동할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '포인트 오목 연결 중', '호스트가 오목판을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">POINT GOMOKU · 1:1</div><h1>포인트 오목</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SECRET BIDDING · 9×9 FIVE IN A ROW</span>
            <h2>더 많은 포인트를 걸어 착수권을 쟁취하라</h2>
            <p>매 턴 두 사람이 포인트를 비밀 베팅합니다. <b>더 많이 건 쪽이 9×9 보드에 돌 1개를 착수!</b><br>양측 모두 건 포인트는 소진됩니다. 결정적인 순간에 올인해 5목을 완성하세요.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">시작 포인트</div>
            <div class="seg">${PT_OPTIONS.map((p) => `<button type="button" data-pts="${p}" class="${S.startPts === p ? 'is-active gold' : ''}">${p}P</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">포인트 오목 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCanBid = canBidNow();
    const myCanPlace = canPlaceNow();
    const myP = myPts();
    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const winSet = new Set(S.winLine || []);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'place'
        ? (myCanPlace
          ? turnBannerHTML({ state: 'mine', label: '돌 놓기 차례!', detail: `베팅 승리! 9×9 보드의 빈 칸을 눌러 ${mySeat === 'A' ? '● 흑돌' : '○ 백돌'}을 놓으세요` })
          : turnBannerHTML({ state: 'opp', label: '상대 착수 중', detail: `${S.names[S.placer]}님이 돌을 놓는 중…` }))
        : myCanBid
          ? turnBannerHTML({ state: 'mine', label: '비밀 베팅 차례', detail: `보유 ${myP}P · 착수권에 걸 포인트를 제출하세요` })
          : turnBannerHTML({ state: 'wait', label: '베팅 완료', detail: '상대의 비밀 베팅을 기다리는 중…' });

    const hudHtml = `
      <div class="pg-hud">
        <div class="pg-side ${S.placer === 'A' ? 'is-turn' : ''}">
          <span>● ${esc(S.names.A)}${S.tiebreak === 'A' ? ' ⚖' : ''}</span>
          <b>${S.pts.A}P</b>
        </div>
        <div class="pg-mid"><span>TURN</span><b>${S.turn}</b></div>
        <div class="pg-side is-r ${S.placer === 'B' ? 'is-turn' : ''}">
          <span>${S.tiebreak === 'B' ? '⚖ ' : ''}${esc(S.names.B)} ○</span>
          <b>${S.pts.B}P</b>
        </div>
      </div>
      ${S.lastBidResult ? `<div class="pg-last">직전 베팅: ● ${S.lastBidResult.a}P vs ○ ${S.lastBidResult.b}P → <b>${esc(S.names[S.lastBidResult.winner])} 착수${S.lastBidResult.wasTie ? '(⚖)' : ''}</b></div>` : ''}
    `;

    const boardHtml = `
      <div class="pg-board-wrap">
        <div class="pg-board">
          ${S.board.map((cell, idx) => {
            const isWin = winSet.has(idx);
            const isLast = idx === S.lastCell;
            const clickable = myCanPlace && !cell;
            return `<button type="button" class="pg-cell ${cell ? `has-${cell}` : ''} ${isWin ? 'is-win' : ''} ${isLast ? 'is-last' : ''} ${clickable ? 'can-tap' : ''}" data-cell="${idx}" ${clickable ? '' : 'disabled'} aria-label="${Math.floor(idx / N) + 1}행 ${(idx % N) + 1}열">
              ${cell ? `<i class="pg-stone s-${cell}"></i>` : ''}
            </button>`;
          }).join('')}
        </div>
      </div>
    `;

    const bidHtml = S.phase === 'bid' ? (
      myCanBid ? `
        <div class="ga-bid-box">
          <div class="ga-bid-head">
            <span>착수권 비밀 베팅 (보유 ${myP}P · 상대 ${S.pts[oppSeat]}P)</span>
            <b data-pg-val>${S.draftBid}P</b>
          </div>
          <input type="range" class="ga-range" data-pg-range min="0" max="${myP}" step="1" value="${S.draftBid}" aria-label="베팅 포인트">
          <div class="ga-presets">
            ${[0, Math.min(myP, 5), Math.min(myP, 15), Math.min(myP, 30), myP]
              .filter((v, i, arr) => arr.indexOf(v) === i)
              .map((v) => `<button type="button" class="btn btn-ghost btn-sm ${S.draftBid === v ? 'is-active' : ''}" data-preset="${v}">${v === 0 ? '0P 패스' : (v === myP ? `올인 ${v}P` : `${v}P`)}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit-bid">${S.draftBid}P 비밀 베팅 제출</button>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '두 플레이어가 비밀 베팅 중입니다…' : '비밀 베팅을 제출했습니다. 상대 베팅을 기다리는 중…'}</div>`
    ) : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '무승부!' : `${esc(S.names[S.winner])} ${S.winLine ? '5목 승리!' : '포인트 판정승!'}`}</h2>
        <p>${S.turn}턴 만에 승부가 결정되었습니다. (잔여 ● ${S.pts.A}P · ○ ${S.pts.B}P)</p>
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
        <div class="ghead-title"><div class="k">POINT GOMOKU · 9×9</div><h1>포인트 오목 <small>T${S.turn}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${(S.phase === 'bid' || S.phase === 'place') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'bid' ? '비밀 포인트 베팅' : '9×9 착수'}</span>
      </div>` : ''}

      ${hudHtml}
      ${resultHtml}
      ${boardHtml}
      ${bidHtml}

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
      if (a === 'rules') { openRules('pointgomoku'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('pointgomoku', { pts: S.startPts, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit-bid') {
        submitBid(mySeat, S.draftBid);
        return;
      }
    }

    if (S.phase === 'setup') {
      const pt = e.target.closest('[data-pts]');
      if (pt) { sfx.tap(); S.startPts = Number(pt.dataset.pts) || 100; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const pre = e.target.closest('[data-preset]');
    if (pre && canBidNow()) {
      sfx.tap();
      S.draftBid = Number(pre.dataset.preset) || 0;
      clampDraft();
      paint();
      return;
    }

    const cell = e.target.closest('[data-cell]');
    if (cell && !cell.disabled && canPlaceNow()) {
      placeStone(mySeat, Number(cell.dataset.cell));
    }
  }

  function onRootInput(e) {
    const rng = e.target.closest('[data-pg-range]');
    if (!rng) return;
    S.draftBid = Number(rng.value) || 0;
    clampDraft();
    const valEl = root.querySelector('[data-pg-val]');
    if (valEl) valEl.textContent = `${S.draftBid}P`;
    const btn = root.querySelector('[data-act="submit-bid"]');
    if (btn) btn.textContent = `${S.draftBid}P 비밀 베팅 제출`;
  }

  root.addEventListener('click', onRootClick);
  root.addEventListener('input', onRootInput);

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
        if (act.t === 'bid' && act.seat) {
          const ok = submitBid(act.seat, Number(act.amt));
          if (!ok) {
            actSync.rejectHost(act, '이미 베팅했거나 베팅 단계가 아닙니다');
            publishState(makeSnapshot());
          }
          flushPublish();
          return;
        }
        if (act.t === 'place' && act.seat) {
          const ok = placeStone(act.seat, Number(act.idx));
          if (!ok) {
            actSync.rejectHost(act, '지금은 그 칸에 놓을 수 없습니다');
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
      root.removeEventListener('input', onRootInput);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
