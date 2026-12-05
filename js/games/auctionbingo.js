/* ==========================================================================
   games/auctionbingo.js — 경매 빙고 (AUCTION BINGO · 3~5인 코인 비밀 입찰 3×3 빙고)
   · 3~5명이 각자 고유 배치된 3×3 숫자판(1~9)과 코인(50·70·90C)으로 대결
   · 매 라운드 공개되는 번호(1~9)에 동시 비밀 입찰 — 단독 최고가만 낙찰·마킹!
   · 최고가 동률 시 충돌(유찰·해당 번호 소멸 + 동률자 입찰금 절반 손실)
   · 목표 빙고(2줄/3줄) 선달성 즉시 우승 · 9라운드 종료 시 빙고 줄 → 마킹 수 → 잔여 코인 순
   · AI 대전(3~5인) / 온라인 3~5인 실시간(+ 빈 좌석 AI 채우기)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [3, 4, 5];
const TARGET_OPTIONS = [2, 3];
const COIN_OPTIONS = [50, 70, 90];
const TIMER_OPTIONS = [0, 20, 30, 45];

const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

const SEAT_META = {
  A: { cls: 'ab-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'ab-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'ab-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'ab-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'ab-e', sym: '★', bot: 'AI 엡실론' },
};

function shuffledNums() {
  const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function bingoStats(board, marked) {
  const set = new Set(marked || []);
  const completedLines = [];
  const winCells = new Set();
  for (let li = 0; li < LINES.length; li += 1) {
    const line = LINES[li];
    if (line.every((idx) => set.has(board[idx]))) {
      completedLines.push(li);
      line.forEach((idx) => winCells.add(idx));
    }
  }
  // 1칸만 더 채우면 완성되는 '리치' 번호 계산
  const reachNums = new Set();
  for (const line of LINES) {
    const missing = line.filter((idx) => !set.has(board[idx]));
    if (missing.length === 1) reachNums.add(board[missing[0]]);
  }
  return {
    lines: completedLines.length,
    marks: set.size,
    winCells,
    reachNums: [...reachNums],
  };
}

/** 특정 번호를 얻었을 때 추가로 완성되는 빙고 줄 수 & 교차 라인 가치 계산 */
function numUtility(board, marked, num) {
  const idx = board.indexOf(num);
  if (idx < 0 || marked.includes(num)) return { addLines: 0, reachBoost: 0, linesThrough: 0 };
  const before = bingoStats(board, marked).lines;
  const after = bingoStats(board, [...marked, num]).lines;
  const addLines = after - before;
  let linesThrough = 0;
  let reachBoost = 0;
  const set = new Set(marked);
  for (const line of LINES) {
    if (!line.includes(idx)) continue;
    linesThrough += 1;
    const hit = line.filter((c) => set.has(board[c])).length;
    if (hit === 1) reachBoost += 1;
  }
  return { addLines, reachBoost, linesThrough };
}

function pickAiBid(p, num, participants, roundsLeft, targetLines, persona) {
  if (p.coins <= 0) return 0;
  const u = numUtility(p.board, p.marked, num);
  const myStat = bingoStats(p.board, p.marked);
  const willWinNow = myStat.lines + u.addLines >= targetLines;

  // 상대 위협도(이 숫자로 누군가 즉시 우승하거나 빙고 줄을 완성하는지)
  let oppWinThreat = false;
  let oppLineThreat = false;
  for (const op of participants) {
    if (op.seat === p.seat) continue;
    const ou = numUtility(op.board, op.marked, num);
    const os = bingoStats(op.board, op.marked);
    if (os.lines + ou.addLines >= targetLines) oppWinThreat = true;
    else if (ou.addLines > 0) oppLineThreat = true;
  }

  const avgBudget = p.coins / Math.max(1, roundsLeft);
  let target = avgBudget * (0.45 + u.linesThrough * 0.16 + u.reachBoost * 0.25 + u.addLines * 0.85);
  if (willWinNow) target = Math.max(target, p.coins * 0.72);
  else if (oppWinThreat) target = Math.max(target, avgBudget * 1.45);
  else if (oppLineThreat) target *= 1.18;

  if (persona === 'cautious') target *= 0.84;
  else if (persona === 'aggressive') target *= 1.2;
  else if (persona === 'bluffer') target *= (Math.random() < 0.28 ? 0.35 : 1.25);

  const jitter = 0.82 + Math.random() * 0.36;
  let bid = Math.round(target * jitter);
  if (!willWinNow && !oppWinThreat && u.addLines === 0 && u.reachBoost === 0 && Math.random() < 0.18) {
    bid = 0;
  }
  return Math.max(0, Math.min(p.coins, bid));
}

export function mountAuctionBingo(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('auctionbingo');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'bid' | 'reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 4) : (savedP.seats || 4)),
    targetLines: Number(isOnline ? (netSet.targetLines || 2) : (savedP.targetLines || 2)),
    startCoins: Number(isOnline ? (netSet.coins || 70) : (savedP.coins || 70)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedP.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // [{ seat, pid, name, isBot, coins, board:[9], marked:[num] }]
    hasBots: false,
    deck: [], // 1..9 shuffled
    round: 0,
    currentNum: null,
    bids: {}, // host-only secret map { seat: amt }
    bidSeats: [], // seats who submitted (public)
    burnedNums: [], // numbers lost to clash / 0-bid
    draftBid: 10,
    lastRound: null, // { round, num, outcome:'won'|'clash'|'zero', winSeat, maxAmt, penaltyPaid, bids:[{seat,name,amt}] }
    feed: [],
    winner: null,
  };

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function hasBid(seat) {
    return S.bidSeats.includes(seat);
  }

  function canBidNow() {
    if (dead || isSpec || S.phase !== 'bid') return false;
    const me = myParticipant();
    if (!me || me.isBot) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasBid(mySeat);
  }

  function clampDraft() {
    const me = myParticipant();
    const maxC = me ? me.coins : 0;
    S.draftBid = Math.max(0, Math.min(maxC, Math.round(Number(S.draftBid) || 0)));
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'bid') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!p.isBot && S.bids[p.seat] == null) {
          S.bids[p.seat] = 0;
          if (!S.bidSeats.includes(p.seat)) S.bidSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미입찰자는 0C 자동 제출', 1800);
      resolveAuction();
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
    if (dead || S.phase !== 'bid' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    if (!timer.running) timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(3, Math.min(5, Number(S.seatsCount) || 4));
    const seats = SEAT_ORDER.slice(0, cnt);
    const coins = Number(S.startCoins) || 70;
    if (isOnline) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const list = [];
      let bots = false;
      for (const st of seats) {
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, coins, board: shuffledNums(), marked: [] });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, coins, board: shuffledNums(), marked: [] });
        }
      }
      while (list.length < 3) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, coins, board: shuffledNums(), marked: [] });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    const me = saved.players.me || '나';
    S.participants = seats.map((st, idx) => ({
      seat: st,
      pid: '',
      name: idx === 0 ? me : SEAT_META[st].bot,
      isBot: idx > 0,
      coins,
      board: shuffledNums(),
      marked: [],
    }));
    S.hasBots = true;
  }

  function startRound(roundNo) {
    S.round = roundNo;
    S.currentNum = S.deck[roundNo - 1];
    S.bids = {};
    S.bidSeats = [];
    S.lastRound = null;
    S.phase = 'bid';
    const roundsLeft = Math.max(1, 9 - S.round + 1);
    for (const p of S.participants) {
      if (p.isBot) {
        S.bids[p.seat] = pickAiBid(p, S.currentNum, S.participants, roundsLeft, S.targetLines, S.persona);
      }
    }
    const me = myParticipant();
    S.draftBid = me ? Math.min(me.coins, Math.max(5, Math.round((me.coins / roundsLeft) * 0.75))) : 0;
    clampDraft();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function startMatch() {
    buildParticipants();
    S.deck = shuffledNums();
    S.burnedNums = [];
    S.feed = [`경매 빙고 개장! ${S.participants.length}명 · 목표 ${S.targetLines}줄 · 자금 ${S.startCoins}C`];
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound(1);
  }

  function submitBid(seat, rawAmt) {
    if (dead || S.phase !== 'bid') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.bids[seat] != null) return false;
    const amt = Math.max(0, Math.min(p.coins, Math.round(Number(rawAmt) || 0)));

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

    const allHumans = S.participants.filter((x) => !x.isBot).every((x) => S.bids[x.seat] != null);
    if (allHumans) {
      resolveAuction();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveAuction() {
    timer.stop();
    const num = S.currentNum;
    const bidRows = S.participants.map((p) => ({
      seat: p.seat,
      name: p.name,
      amt: Math.max(0, Math.min(p.coins, Number(S.bids[p.seat]) || 0)),
    }));
    const maxAmt = Math.max(...bidRows.map((b) => b.amt));
    const topBidders = bidRows.filter((b) => b.amt === maxAmt);

    let outcome = 'zero';
    let winSeat = null;
    let penaltyPaid = 0;

    if (maxAmt === 0) {
      outcome = 'zero';
      S.burnedNums.push(num);
      S.feed.push(`R${S.round} 번호 [${num}]: 전원 0C — 유찰 소멸`);
    } else if (topBidders.length > 1) {
      outcome = 'clash';
      penaltyPaid = Math.floor(maxAmt / 2);
      for (const tb of topBidders) {
        const p = S.participants.find((x) => x.seat === tb.seat);
        if (p) p.coins = Math.max(0, p.coins - penaltyPaid);
      }
      S.burnedNums.push(num);
      S.feed.push(`R${S.round} 번호 [${num}]: ${maxAmt}C 동률 충돌! (${topBidders.map((x) => x.name).join('·')} 각 -${penaltyPaid}C · 번호 소멸)`);
      sfx.error();
    } else {
      outcome = 'won';
      winSeat = topBidders[0].seat;
      const wp = S.participants.find((x) => x.seat === winSeat);
      if (wp) {
        wp.coins = Math.max(0, wp.coins - maxAmt);
        if (!wp.marked.includes(num)) wp.marked.push(num);
      }
      const st = wp ? bingoStats(wp.board, wp.marked) : { lines: 0 };
      S.feed.push(`R${S.round} 번호 [${num}]: ${topBidders[0].name} ${maxAmt}C 낙찰! (${st.lines}줄 빙고)`);
      sfx.point();
    }
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    S.lastRound = {
      round: S.round,
      num,
      outcome,
      winSeat,
      maxAmt,
      penaltyPaid,
      bids: bidRows.sort((a, b) => b.amt - a.amt),
    };
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function hasImmediateWinner() {
    return S.participants.some((p) => bingoStats(p.board, p.marked).lines >= S.targetLines);
  }

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    if (hasImmediateWinner() || S.round >= 9) {
      finishMatch();
      return;
    }
    startRound(S.round + 1);
  }

  function rankedStandings() {
    return S.participants.map((p) => {
      const st = bingoStats(p.board, p.marked);
      return {
        seat: p.seat,
        name: p.name,
        lines: st.lines,
        marks: st.marks,
        coins: p.coins,
        score: st.lines * 100 + st.marks * 10 + Math.min(9, Math.floor(p.coins / 10)),
      };
    }).sort((a, b) => (b.lines - a.lines) || (b.marks - a.marks) || (b.coins - a.coins));
  }

  function finishMatch() {
    timer.stop();
    S.phase = 'end';
    const ranked = rankedStandings();
    const top = ranked[0];
    const second = ranked[1];
    const isDraw = !!(second && top.lines === second.lines && top.marks === second.marks && top.coins === second.coins);
    S.winner = isDraw ? 'draw' : top.seat;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'auctionbingo',
        winner: S.winner,
        participants: S.participants.map((p) => {
          const rk = ranked.find((x) => x.seat === p.seat);
          return { ...p, score: rk ? rk.lines : 0 };
        }),
        hasBots: S.hasBots,
        extra: { targetLines: S.targetLines },
      });
    } else if (!isOnline) {
      const myRk = ranked.find((x) => x.seat === 'A');
      const bestOpp = Math.max(...ranked.filter((x) => x.seat !== 'A').map((x) => x.lines));
      addMatch({
        gameId: 'auctionbingo',
        mode: 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: myRk ? myRk.lines : 0,
        scoreB: bestOpp,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { seats: S.participants.length, targetLines: S.targetLines, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (진행 중 비밀 입찰가 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'auctionbingo',
      phase: S.phase,
      seatsCount: S.seatsCount,
      targetLines: S.targetLines,
      startCoins: S.startCoins,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        coins: p.coins,
        board: p.board.slice(),
        marked: p.marked.slice(),
      })),
      hasBots: S.hasBots,
      round: S.round,
      currentNum: S.currentNum,
      burnedNums: S.burnedNums.slice(),
      // 진행 중(bid)에는 금액 없이 제출 완료 좌석만 전달 (완벽 마스킹)
      bidSeats: S.bidSeats.slice(),
      lastRound: S.phase === 'reveal' || S.phase === 'end' ? S.lastRound : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'auctionbingo' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'bid' && S.phase !== 'bid');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.targetLines = snap.targetLines;
    S.startCoins = snap.startCoins;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({
      ...p,
      board: Array.isArray(p.board) ? p.board.slice() : [],
      marked: Array.isArray(p.marked) ? p.marked.slice() : [],
    }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.currentNum = snap.currentNum ?? null;
    S.burnedNums = Array.isArray(snap.burnedNums) ? snap.burnedNums.slice() : [];
    S.bidSeats = Array.isArray(snap.bidSeats) ? snap.bidSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (roundChanged) {
      const me = myParticipant();
      const roundsLeft = Math.max(1, 9 - S.round + 1);
      S.draftBid = me ? Math.min(me.coins, Math.max(5, Math.round((me.coins / roundsLeft) * 0.75))) : 0;
    }
    clampDraft();
    if (wasEnd && S.phase === 'bid') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const ranked = rankedStandings();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'auctionbingo',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => {
          const rk = ranked.find((x) => x.seat === p.seat);
          return { ...p, score: rk ? rk.lines : 0 };
        }),
        hasBots: S.hasBots,
        code: room.code,
        extra: { targetLines: S.targetLines },
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 입찰할 수 없습니다', 2200);
    }
    paint();
  }

  /* ---------- 렌더 ---------- */
  function renderGrid(p, highlightNum, mini = false) {
    const st = bingoStats(p.board, p.marked);
    const markedSet = new Set(p.marked);
    const burnedSet = new Set(S.burnedNums);
    return `<div class="ab-grid ${mini ? 'is-mini' : ''}">
      ${p.board.map((n, idx) => {
        const isMark = markedSet.has(n);
        const isWin = st.winCells.has(idx);
        const isCur = S.phase === 'bid' && n === highlightNum;
        const isBurn = burnedSet.has(n);
        const isReach = !isMark && !isBurn && st.reachNums.includes(n);
        return `<span class="ab-cell ${isMark ? 'is-mark' : ''} ${isWin ? 'is-win' : ''} ${isCur ? 'is-cur' : ''} ${isBurn ? 'is-burn' : ''} ${isReach ? 'is-reach' : ''}">${n}</span>`;
      }).join('')}
    </div>`;
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '경매 빙고 연결 중', '호스트가 빙고 경매장을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">AUCTION BINGO · 3~5P</div><h1>경매 빙고</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SECRET BIDDING · 3×3 BINGO</span>
            <h2>원하는 번호를 낙찰하고, 상대의 빙고를 끊어라</h2>
            <p>1~9 번호가 매 라운드 경매됩니다. <b>단독 최고가만 내 3×3 판에 마킹!</b><br>최고가 동률이면 <b>입찰금 절반 손실 · 해당 번호 소멸</b>. 목표 줄을 먼저 완성하세요.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">목표 빙고</div>
            <div class="seg">${TARGET_OPTIONS.map((t) => `<button type="button" data-target="${t}" class="${S.targetLines === t ? 'is-active gold' : ''}">${t}줄 선달성</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">시작 코인</div>
            <div class="seg">${COIN_OPTIONS.map((c) => `<button type="button" data-coins="${c}" class="${S.startCoins === c ? 'is-active gold' : ''}">${c}C</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">입찰 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">경매 빙고 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myCoins = me ? me.coins : 0;
    const myCanBid = canBidNow();
    const myBidDone = hasBid(mySeat);
    const myStat = me ? bingoStats(me.board, me.marked) : { lines: 0, marks: 0, reachNums: [] };
    const myU = (me && S.currentNum != null) ? numUtility(me.board, me.marked, S.currentNum) : { addLines: 0, reachBoost: 0 };

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: '개찰 결과', detail: S.lastRound && S.lastRound.outcome === 'clash' ? '동률 충돌 · 번호 소멸!' : '개찰 결과를 확인하세요' })
        : myCanBid
          ? turnBannerHTML({ state: 'mine', label: '입찰 차례', detail: `보유 ${myCoins}C · [${S.currentNum}]번에 비밀 입찰하세요` })
          : turnBannerHTML({ state: 'wait', label: '입찰 완료', detail: '다른 참가자의 입찰을 기다리는 중…' });

    const bidStageHtml = S.phase === 'bid' && S.currentNum != null ? `
      <div class="ab-stage">
        <div class="ab-lot-card">
          <div class="ab-lot-k">ROUND ${S.round}/9 · 경매 번호</div>
          <div class="ab-lot-num">${S.currentNum}</div>
          <div class="ab-lot-hint">
            ${myU.addLines > 0
              ? `<span class="ab-tag is-hot">✨ 낙찰 시 +${myU.addLines}줄 빙고!</span>`
              : myU.reachBoost > 0
                ? `<span class="ab-tag is-warm">⚡ 리치 ${myU.reachBoost}줄 형성</span>`
                : `<span class="ab-tag">내 판에서 연결 준비</span>`}
          </div>
        </div>
        ${me ? `<div class="ab-my-board">
          <div class="ab-mb-head">
            <span>내 3×3 빙고판</span>
            <b>${myStat.lines}/${S.targetLines}줄 · 💰${myCoins}C</b>
          </div>
          ${renderGrid(me, S.currentNum, false)}
        </div>` : ''}
      </div>
      ${myCanBid ? `
        <div class="ga-bid-box">
          <div class="ga-bid-head">
            <span>[${S.currentNum}]번 비밀 입찰가</span>
            <b data-ab-val>${S.draftBid}C</b>
          </div>
          <input type="range" class="ga-range" data-ab-range min="0" max="${myCoins}" step="1" value="${S.draftBid}" aria-label="비밀 입찰 코인">
          <div class="ga-presets">
            ${[0, Math.round(myCoins * 0.2), Math.round(myCoins * 0.4), Math.round(myCoins * 0.65), myCoins]
              .filter((v, i, arr) => arr.indexOf(v) === i)
              .map((v) => `<button type="button" class="btn btn-ghost btn-sm ${S.draftBid === v ? 'is-active' : ''}" data-preset="${v}">${v === 0 ? '0C 패스' : (v === myCoins ? `올인 ${v}C` : `${v}C`)}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit-bid">${S.draftBid}C 비밀 입찰 제출</button>
        </div>`
      : `<div class="ga-wait-box">${myBidDone ? '비밀 입찰을 제출했습니다. 다른 참가자를 기다리는 중…' : '개찰을 준비하는 중…'}</div>`}
    ` : '';

    const willEndAfterReveal = S.phase === 'reveal' && (hasImmediateWinner() || S.round >= 9);
    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="ga-reveal ${S.lastRound.outcome}">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">${S.lastRound.outcome === 'won' ? `[${S.lastRound.num}]번 낙찰` : S.lastRound.outcome === 'clash' ? `⚠ [${S.lastRound.num}]번 충돌 · 소멸` : `[${S.lastRound.num}]번 전원 0C · 소멸`}</span>
          <b>목표 ${S.targetLines}줄 빙고</b>
        </div>
        <div class="ga-rev-bids">
          ${S.lastRound.bids.map((b) => {
            const isWin = S.lastRound.outcome === 'won' && b.seat === S.lastRound.winSeat;
            const isClash = S.lastRound.outcome === 'clash' && b.amt === S.lastRound.maxAmt;
            return `<div class="ga-rb ${isWin ? 'is-win' : isClash ? 'is-clash' : ''}">
              <span>${SEAT_META[b.seat].sym} ${esc(b.name)}</span>
              <b>${b.amt}C${isWin ? ' · 마킹!' : isClash ? ` · 충돌(-${S.lastRound.penaltyPaid}C)` : ''}</b>
            </div>`;
          }).join('')}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${willEndAfterReveal ? '최종 순위 보기' : `다음 번호 경매 (R${S.round + 1}/9)`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 라운드를 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = rankedStandings();
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 우승!' : `${esc(winP ? winP.name : S.winner)} 빙고 우승!`}</h2>
        <p>완성 빙고 줄 수 → 마킹 칸 수 → 잔여 코인 순으로 정산했습니다.</p>
        <div class="ma-rank-list">
          ${ranked.map((rk, idx) => `<div class="ma-rk-row ${idx === 0 ? 'is-win' : ''}">
            <span class="ma-rk-n">${idx + 1}위</span>
            <span class="ma-rk-name">${SEAT_META[rk.seat].sym} ${esc(rk.name)}</span>
            <span class="ma-rk-det">마킹 ${rk.marks}칸 · 💰${rk.coins}C</span>
            <b class="ma-rk-sc">${rk.lines}줄</b>
          </div>`).join('')}
        </div>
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
        <div class="ghead-title"><div class="k">AUCTION BINGO · ${S.participants.length}P</div><h1>경매 빙고 <small>R${S.round}/9 · ${S.targetLines}줄</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${S.phase === 'bid' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">동시 비밀 입찰</span>
      </div>` : ''}

      ${bidStageHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ab-opps">
        ${S.participants.map((p) => {
          const st = bingoStats(p.board, p.marked);
          const submitted = S.phase === 'bid' && (p.isBot || hasBid(p.seat));
          const isThreat = S.phase === 'bid' && S.currentNum != null && st.reachNums.includes(S.currentNum);
          return `<div class="ab-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''} ${isThreat ? 'is-threat' : ''}">
            <div class="ab-p-info">
              <div class="ga-p-top">
                <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
                <span class="ga-p-meta">💰<b>${p.coins}C</b> · <strong>${st.lines}줄</strong></span>
              </div>
              <div class="ab-p-sub">
                <span>마킹 ${st.marks}칸${isThreat ? ' · 🔥리치!' : ''}</span>
                ${S.phase === 'bid' ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '입찰중'}</em>` : ''}
              </div>
            </div>
            ${renderGrid(p, S.currentNum, true)}
          </div>`;
        }).join('')}
      </div>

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
      if (a === 'rules') { openRules('auctionbingo'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('auctionbingo', { seats: S.seatsCount, targetLines: S.targetLines, coins: S.startCoins, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit-bid') {
        submitBid(mySeat, S.draftBid);
        return;
      }
      if (a === 'next-round') {
        if (isOnline && !isHost) return;
        advanceAfterReveal();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const tb = e.target.closest('[data-target]');
      if (tb) { sfx.tap(); S.targetLines = Number(tb.dataset.target) || 2; paint(); return; }
      const cb = e.target.closest('[data-coins]');
      if (cb) { sfx.tap(); S.startCoins = Number(cb.dataset.coins) || 70; paint(); return; }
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
    }
  }

  function onRootInput(e) {
    const rng = e.target.closest('[data-ab-range]');
    if (!rng) return;
    S.draftBid = Number(rng.value) || 0;
    clampDraft();
    const valEl = root.querySelector('[data-ab-val]');
    if (valEl) valEl.textContent = `${S.draftBid}C`;
    const btn = root.querySelector('[data-act="submit-bid"]');
    if (btn) btn.textContent = `${S.draftBid}C 비밀 입찰 제출`;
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
            actSync.rejectHost(act, '이미 입찰했거나 입찰 단계가 아닙니다');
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
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      root.removeEventListener('input', onRootInput);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
