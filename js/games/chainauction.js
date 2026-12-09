/* ==========================================================================
   games/chainauction.js — 체인 옥션 (CHAIN AUCTION · 더 지니어스 S3 10회전 · 4~6인)
   · 시작 시 각자 비공개 고유번호(1~12 중 1개 · priv/{seat})와 입찰 칩(30칩)을 지급
   · 5라운드(옵션 6R) 동안 매 라운드 공개되는 연산 체인 타일(+N/-N/×N/÷N)에 동시 비공개 입찰!
   · 단독 최고가만 낙찰해 자기 체인에 연결 (최고가 동률 시 유찰·입찰 칩 절반 손실)
   · 종료 후 체인 수식 결과값이 목표 수 10에 가장 가까운 순으로 점수 산정 (+정확히 10 보너스 +5점)
   · 마스킹: 진행 중 타 좌석 bids·secretNum은 스냅샷(stateB)에 절대 미포함, 낙찰 후 낙찰가만 공개
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [4, 5, 6];
const ROUND_OPTS = [5, 6];
const CHIP_OPTS = [20, 30, 40];
const TIMER_OPTS = [0, 20, 30, 45];
const TARGET_NUM = 10;
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];

const TILE_POOL = [
  { id: 'add2', op: '+', val: 2, label: '+ 2', tag: '미세 가산' },
  { id: 'add3', op: '+', val: 3, label: '+ 3', tag: '안정 가산' },
  { id: 'add4', op: '+', val: 4, label: '+ 4', tag: '도약 가산' },
  { id: 'add5', op: '+', val: 5, label: '+ 5', tag: '대형 가산' },
  { id: 'sub1', op: '-', val: 1, label: '− 1', tag: '정밀 감산' },
  { id: 'sub2', op: '-', val: 2, label: '− 2', tag: '미세 감산' },
  { id: 'sub3', op: '-', val: 3, label: '− 3', tag: '안정 감산' },
  { id: 'sub4', op: '-', val: 4, label: '− 4', tag: '대형 감산' },
  { id: 'mul2', op: '×', val: 2, label: '× 2', tag: '2배 증폭' },
  { id: 'div2', op: '÷', val: 2, label: '÷ 2', tag: '절반 축소' },
  { id: 'add6', op: '+', val: 6, label: '+ 6', tag: '고위험 가산' },
  { id: 'sub5', op: '-', val: 5, label: '− 5', tag: '고위험 감산' },
];

export function evalChain(startNum, chainTiles) {
  let v = Number(startNum) || 0;
  for (const t of (chainTiles || [])) {
    if (t.op === '+') v += t.val;
    else if (t.op === '-') v -= t.val;
    else if (t.op === '×') v *= t.val;
    else if (t.op === '÷') v /= t.val;
  }
  return Math.round(v * 100) / 100;
}

export function formatChainExpr(startNum, chainTiles) {
  let expr = String(startNum);
  for (const t of (chainTiles || [])) {
    expr = chainTiles.length > 1 && (t.op === '×' || t.op === '÷')
      ? `(${expr}) ${t.op} ${t.val}`
      : `${expr} ${t.op} ${t.val}`;
  }
  return expr;
}

export function scoreChainVal(val) {
  const err = Math.round(Math.abs(val - TARGET_NUM) * 100) / 100;
  const exact = err < 0.001;
  const base = Math.max(0, 20 - Math.round(err * 2));
  const bonus = exact ? 5 : 0;
  return { err, exact, base, bonus, total: base + bonus };
}

function buildAuctionTiles(rounds) {
  const pool = TILE_POOL.slice();
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, rounds).map((t, idx) => ({ ...t, round: idx + 1 }));
}

function dealSecretNumbers(count) {
  const nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13];
  for (let i = nums.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [nums[i], nums[j]] = [nums[j], nums[i]];
  }
  return nums.slice(0, count);
}

/** AI 입찰가 = 남은 칩 × (타일 가치 / 목표가) + 성향별 잡음 */
function pickBotBid(p, secretNum, chain, tile, remRounds, persona) {
  const chips = Math.max(0, Number(p.chips) || 0);
  if (chips <= 0 || !tile) return 0;

  const curVal = evalChain(secretNum, chain);
  const nextVal = evalChain(secretNum, [...chain, tile]);
  const curErr = Math.abs(curVal - TARGET_NUM);
  const nextErr = Math.abs(nextVal - TARGET_NUM);
  const errGain = curErr - nextErr;

  if (errGain <= 0 && nextErr > curErr + 1) {
    // 오히려 목표에서 멀어지면 소액 견제(블러핑형) 외에는 패스(0)
    if (persona === 'bluffer' && Math.random() < 0.2) return Math.min(chips, 1 + Math.floor(Math.random() * 3));
    return 0;
  }

  let tileVal = Math.max(0.5, errGain * 1.4);
  if (nextErr < 0.001) tileVal += 5;
  else if (nextErr <= 1) tileVal += 2.5;
  if (remRounds === 1 && errGain > 0) tileVal *= 1.5;

  let raw = chips * Math.min(0.85, tileVal / TARGET_NUM);
  const noise = persona === 'aggressive'
    ? (1 + Math.random() * 4)
    : persona === 'bluffer'
      ? (Math.random() * 8 - 3)
      : (Math.random() * 3 - 1.5);
  raw = Math.round(raw + noise);
  if (remRounds > 1 && raw > Math.ceil(chips * 0.7)) raw = Math.ceil(chips * 0.7);
  return Math.max(0, Math.min(chips, raw));
}

export function mountChainAuction(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('chainauction');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'bid' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 5,
    startChips: Number(isOnline ? netSet.chips : prefs.chips) || 30,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, chips }
    hasBots: false,
    numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13],
    tiles: [],
    round: 1,
    chains: {}, // { seat: [tile, ...] } (공개 체인)
    secretNums: {}, // 호스트 전용 비밀 시작 번호 (`priv/{seat}` 격리 · end 때만 공개!)
    bids: {}, // 호스트 전용 비공개 입찰가 (진행 중 stateB 절대 미포함!)
    bidSeats: [],
    myPriv: null, // 게스트 전용 { gameId, secretNum, myBid, round }
    draftBid: 0, // 로컬 UI 입찰 입력값
    lastReveal: null, // 낙찰 결과 (낙찰가만 공개)
    finalStandings: null, // end 때만 채움
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, chips: 0 };
  }

  function mySecretNum() {
    if (!isOnline || isHost) return S.secretNums[mySeat] ?? null;
    return S.myPriv && S.myPriv.secretNum != null ? S.myPriv.secretNum : null;
  }

  function pushPrivateState(targetSeat = null) {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (p.isBot || p.seat === 'A') continue;
      if (targetSeat && p.seat !== targetSeat) continue;
      publishPrivate(p.seat, {
        gameId: 'chainauction',
        round: S.round,
        secretNum: S.secretNums[p.seat],
        myBid: S.bids[p.seat] != null ? S.bids[p.seat] : null,
      });
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'bid' || (isOnline && !isHost)) return;
      S.participants.filter((p) => !p.isBot && S.bids[p.seat] == null).forEach((p) => {
        S.bids[p.seat] = 0;
        if (!S.bidSeats.includes(p.seat)) S.bidSeats.push(p.seat);
      });
      toast('입찰 마감 · 미제출 참가자 0칩(패스) 처리', 1400);
      resolveRound();
    },
  });

  function paintTimerBar() {
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const total = snap.total || S.timerSec * 1000;
    const left = snap.running || snap.paused ? snap.left : total;
    const pct = Math.max(0, Math.min(100, (left / (total || 1)) * 100));
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    host.classList.toggle('danger', (snap.running || snap.paused) && left <= 5000);
  }

  function syncTimer() {
    if (dead || S.phase !== 'bid' || !S.timerSec || modalPaused || (isOnline && !isHost)) { timer.stop(); return; }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'bid') timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    const cnt = Math.max(4, Math.min(6, S.seatsCount));
    const seats = SEAT_ORDER.slice(0, cnt);
    if (isOnline) {
      const m = room.meta || {};
      const sm = m.seats || {};
      const list = [];
      let bots = false;
      for (let i = 0; i < seats.length; i += 1) {
        const st = seats[i];
        const info = sm[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const on = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, chips: S.startChips });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, chips: S.startChips }); }
      }
      while (list.length < 4) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, chips: S.startChips });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    S.participants = seats.map((st, i) => ({
      seat: st,
      pid: '',
      name: i === 0 ? (saved.players.me || '나') : (BOT_NAMES[i] || `AI ${st}`),
      isBot: i > 0,
      chips: S.startChips,
    }));
    S.hasBots = true;
  }

  function startMatch() {
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    S.recorded = false;
    buildParticipants();
    const nums = dealSecretNumbers(S.participants.length);
    S.secretNums = {};
    S.chains = {};
    S.participants.forEach((p, idx) => {
      S.secretNums[p.seat] = nums[idx];
      S.chains[p.seat] = [];
    });
    S.tiles = buildAuctionTiles(S.roundsTotal);
    S.round = 1;
    S.draftBid = 0;
    S.lastReveal = null;
    S.finalStandings = null;
    S.winner = null;
    S.winners = [];
    pushPrivateState();
    beginRound();
  }

  function currentTile() {
    return S.tiles[S.round - 1] || null;
  }

  function beginRound() {
    S.phase = 'bid';
    S.bids = {};
    S.bidSeats = [];
    S.lastReveal = null;
    const me = pOf(mySeat);
    S.draftBid = Math.min(S.draftBid, me.chips);
    const tile = currentTile();
    const remRounds = Math.max(1, S.roundsTotal - S.round + 1);
    for (const p of S.participants) {
      if (p.isBot) {
        S.bids[p.seat] = pickBotBid(p, S.secretNums[p.seat], S.chains[p.seat], tile, remRounds, S.persona);
        S.bidSeats.push(p.seat);
      }
    }
    pushPrivateState();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitBid(seat, rawAmount) {
    if (dead || S.phase !== 'bid') return { ok: false, reason: '이미 입찰이 마감되었습니다' };
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot) return { ok: false, reason: '유효하지 않은 좌석입니다' };
    if (S.bids[seat] != null) return { ok: false, reason: '이미 이번 라운드 입찰을 완료했습니다' };
    const amt = Math.max(0, Math.min(p.chips, Math.round(Number(rawAmount) || 0)));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return { ok: false, reason: '전송 중입니다' };
      S.bidSeats = [...new Set([...S.bidSeats, mySeat])];
      S.myPriv = { ...(S.myPriv || {}), myBid: amt, round: S.round };
      sfx.place();
      sendAction({ t: 'bid', amount: amt, round: S.round, seq: actSync.nextSeq() });
      paint();
      return { ok: true };
    }

    S.bids[seat] = amt;
    if (!S.bidSeats.includes(seat)) S.bidSeats.push(seat);
    if (seat !== 'A') pushPrivateState(seat);
    sfx.place();

    if (S.participants.every((x) => S.bids[x.seat] != null)) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return { ok: true };
  }

  function resolveRound() {
    timer.stop();
    const tile = currentTile();
    let maxBid = 0;
    let topSeats = [];
    for (const p of S.participants) {
      const b = Math.max(0, Math.min(p.chips, Number(S.bids[p.seat]) || 0));
      if (b > maxBid) { maxBid = b; topSeats = [p.seat]; }
      else if (b === maxBid && b > 0) topSeats.push(p.seat);
    }

    let status = 'pass'; // 'won' | 'clash' | 'pass'
    let winnerSeat = null;
    let headline = '';
    if (maxBid <= 0) {
      status = 'pass';
      headline = `전원 0칩 패스 · ${tile.label} 타일 유찰`;
      sfx.draw();
    } else if (topSeats.length === 1) {
      status = 'won';
      winnerSeat = topSeats[0];
      const wp = pOf(winnerSeat);
      wp.chips = Math.max(0, wp.chips - maxBid);
      S.chains[winnerSeat] = [...(S.chains[winnerSeat] || []), tile];
      headline = `${wp.name}님이 ${maxBid}칩으로 [${tile.label}] 단독 낙찰!`;
      sfx.point();
    } else {
      status = 'clash';
      const penalty = Math.ceil(maxBid / 2);
      const clashNames = topSeats.map((st) => {
        const cp = pOf(st);
        cp.chips = Math.max(0, cp.chips - penalty);
        return cp.name;
      }).join(' · ');
      headline = `💥 최고가 ${maxBid}칩 동률 충돌! (${clashNames}) 각 −${penalty}칩 손실 · 유찰`;
      sfx.error();
    }

    // 낙찰가(또는 충돌가)만 공개 — 탈락자 입찰가는 비공개 유지!
    S.lastReveal = {
      round: S.round,
      tile,
      status,
      winnerSeat,
      winningBid: maxBid,
      clashSeats: status === 'clash' ? topSeats : [],
      headline,
    };

    if (S.round >= S.roundsTotal) {
      finalizeMatch();
    } else {
      S.phase = 'reveal';
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
  }

  function finalizeMatch() {
    const standings = S.participants.map((p) => {
      const startNum = S.secretNums[p.seat];
      const chain = S.chains[p.seat] || [];
      const val = evalChain(startNum, chain);
      const expr = formatChainExpr(startNum, chain);
      const sc = scoreChainVal(val);
      return {
        seat: p.seat,
        name: p.name,
        isBot: p.isBot,
        chips: p.chips,
        startNum,
        chain,
        expr,
        val,
        ...sc,
      };
    }).sort((a, b) => (b.total - a.total) || (a.err - b.err) || (b.chips - a.chips));

    const top = standings[0];
    S.finalStandings = standings;
    S.winners = standings.filter((x) => x.total === top.total && Math.abs(x.err - top.err) < 0.001 && x.chips === top.chips).map((x) => x.seat);
    S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
    S.phase = 'end';
    recordEnd();
    if (S.winners.includes(mySeat)) sfx.win();
    else sfx.lose();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'chainauction',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.roundsTotal, winners: S.winners },
        });
      }
      return;
    }
    const me = (S.finalStandings || []).find((x) => x.seat === 'A') || { total: 0, name: '나' };
    const others = (S.finalStandings || []).filter((x) => x.seat !== 'A');
    const bestOther = others.length ? Math.max(...others.map((x) => x.total)) : 0;
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'chainauction',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.total,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    // 마스킹 엄수: secretNums·bids는 절대 stateB에 싣지 않는다!
    return {
      gameId: 'chainauction',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      numbers: S.numbers,
      tiles: S.tiles,
      participants: S.participants,
      hasBots: S.hasBots,
      chains: S.chains,
      bidSeats: S.bidSeats,
      lastReveal: S.phase === 'bid' ? null : S.lastReveal,
      finalStandings: S.phase === 'end' ? S.finalStandings : null,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'chainauction' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '입찰이 마감되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'bid';
    S.roundsTotal = snap.roundsTotal || 5;
    S.round = snap.round || 1;
    S.numbers = Array.isArray(snap.numbers) ? snap.numbers : S.numbers;
    S.tiles = Array.isArray(snap.tiles) ? snap.tiles : [];
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.chains = snap.chains || {};
    S.bidSeats = Array.isArray(snap.bidSeats) ? snap.bidSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.finalStandings = snap.finalStandings || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    const me = pOf(mySeat);
    if (S.draftBid > me.chips) S.draftBid = me.chips;
    if (wasEnd && S.phase === 'bid') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'chainauction',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { rounds: S.roundsTotal, winners: S.winners },
      });
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '체인 옥션 연결 중', '호스트가 비공개 고유번호와 경매 타일을 준비하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">CHAIN AUCTION · 4~6P</div><h1>체인 옥션</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">BLIND FORMULA AUCTION</span>
            <h2>비공개 입찰로 수식 체인을 이어 10을 완성하세요</h2>
            <p>각자 비밀 고유번호(1~13)를 받고 5라운드 동안 연산 타일에 동시 비공개 입찰합니다. 단독 최고가만 타일을 체인에 연결하며, 최종 수식이 목표 10에 가장 가까운 플레이어가 승리합니다!</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">시작 입찰 칩</div>
            <div class="seg">${CHIP_OPTS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">경매 시작</button>
        </div>
      </div>`;
      return;
    }

    const isBid = S.phase === 'bid';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const tile = currentTile();
    const me = pOf(mySeat);
    const myNum = mySecretNum();
    const myChain = S.chains[mySeat] || [];
    const curVal = myNum != null ? evalChain(myNum, myChain) : null;
    const curSc = curVal != null ? scoreChainVal(curVal) : null;
    const simVal = (myNum != null && tile) ? evalChain(myNum, [...myChain, tile]) : null;
    const simSc = simVal != null ? scoreChainVal(simVal) : null;
    const already = isBid && S.bidSeats.includes(mySeat);
    const canBid = isBid && !already && !actSync.isLocked();
    const mySubmittedBid = (!isOnline || isHost)
      ? S.bids[mySeat]
      : (S.myPriv && S.myPriv.round === S.round ? S.myPriv.myBid : null);
    const rev = S.lastReveal;
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    const quickBids = [0, 2, 5, 8, 12].filter((v) => v <= me.chips);

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">CHAIN AUCTION · R${S.round}/${S.roundsTotal} · 목표 10</div><h1>체인 옥션</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canBid
        ? { state: 'mine', label: '비공개 입찰', detail: `이번 경매 타일 [${tile ? tile.label : ''}]에 걸 칩을 비밀 제출하세요` }
        : { state: 'wait', label: isRev ? '경매 정산' : '입찰 완료', detail: isRev ? (rev ? rev.headline : '') : `내 입찰 ${mySubmittedBid != null ? `${mySubmittedBid}칩` : '전송 중'} · 다른 참가자 대기 중…` })}

      ${isBid && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">R${S.round}</span>
      </div>` : ''}

      <div class="ca-my-card">
        <div class="ca-my-head">
          <span>내 비밀 고유번호 &amp; 체인</span>
          <b>🪙 ${me.chips}칩</b>
        </div>
        <div class="ca-expr-row">
          <span class="ca-num-chip">${myNum != null ? myNum : '?'}</span>
          ${myChain.map((t) => `<span class="ca-op-chip">${esc(t.label)}</span>`).join('')}
          <span class="ca-eq">= <b>${curVal != null ? curVal : '?'}</b></span>
          ${curSc ? `<span class="ca-err ${curSc.exact ? 'is-exact' : ''}">${curSc.exact ? '🎯 정확히 10 (+5)' : `오차 ${curSc.err}`}</span>` : ''}
        </div>
      </div>

      ${!isEnd && tile ? `<div class="ca-lot-card">
        <div class="ca-lot-kicker">ROUND ${S.round} 경매 타일 · ${esc(tile.tag)}</div>
        <div class="ca-lot-main">
          <span class="ca-lot-tile">${esc(tile.label)}</span>
          <div class="ca-lot-sim">
            <span>낙찰 시 내 수식 예상</span>
            <b>${simVal != null ? `${curVal} → ${simVal}` : '계산 중'}</b>
            <small>${simSc ? (simSc.exact ? '🎯 목표 10 정확 달성!' : `예상 오차 ${simSc.err} · ${simSc.total}점`) : ''}</small>
          </div>
        </div>
      </div>` : ''}

      ${canBid ? `<div class="ca-bid-box">
        <div class="ca-bid-ctrl">
          <button type="button" class="btn btn-ghost btn-sm" data-bid-step="-1" aria-label="1칩 감소">−1</button>
          <div class="ca-bid-val"><b>${S.draftBid}</b><span>칩 입찰</span></div>
          <button type="button" class="btn btn-ghost btn-sm" data-bid-step="1" aria-label="1칩 증가">+1</button>
        </div>
        <div class="ca-quick-row">
          ${quickBids.map((v) => `<button type="button" class="btn btn-sm ${S.draftBid === v ? 'btn-gold' : 'btn-ghost'}" data-bid-set="${v}">${v === 0 ? '패스(0)' : `${v}칩`}</button>`).join('')}
          ${me.chips > 0 && !quickBids.includes(me.chips) ? `<button type="button" class="btn btn-sm ${S.draftBid === me.chips ? 'btn-gold' : 'btn-ghost'}" data-bid-set="${me.chips}">올인(${me.chips})</button>` : ''}
        </div>
        <button type="button" class="btn btn-gold btn-lg btn-block" data-act="bid">${S.draftBid === 0 ? '0칩 패스 제출' : `${S.draftBid}칩 비공개 입찰 확정`}</button>
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="ca-rev-sub">낙찰가만 공개되며 탈락자의 입찰가는 비공개로 유지됩니다.</div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${S.participants.map((p) => {
          const ch = S.chains[p.seat] || [];
          const done = isBid && S.bidSeats.includes(p.seat);
          const fin = isEnd && S.finalStandings ? S.finalStandings.find((x) => x.seat === p.seat) : null;
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">🪙 ${p.chips}</span>
            </div>
            <div class="soc-p-sub">${fin
              ? `${esc(fin.expr)} = ${fin.val} (<b>${fin.total}점</b>)`
              : `체인: ${ch.length ? ch.map((t) => t.label).join(' ') : '없음'}${isBid ? (done ? ' · 입찰 ✓' : ' · 고민 중') : ''}`}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 경매 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd && S.finalStandings ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 체인 마스터!` : `${esc(winNames)} 공동 우승`}</h2>
        <p class="rc-sub">목표 10 최근접 승부 · 1위 ${S.finalStandings[0].total}점 (수식값 ${S.finalStandings[0].val}, 오차 ${S.finalStandings[0].err})</p>
        <div class="rc-btns">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button>
                 <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
               <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
        </div>
      </div>` : ''}
    </div>`;
    paintTimerBar();
  }

  function onClick(e) {
    if (dead) return;
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') { if (isOnline) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('chainauction'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'bid' && S.phase === 'bid') { submitBid(mySeat, S.draftBid); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('chainauction', { seats: S.seatsCount, rounds: S.roundsTotal, chips: S.startChips, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 5; paint(); return; }
      const cb = e.target.closest('[data-chips]');
      if (cb) { sfx.tap(); S.startChips = Number(cb.dataset.chips) || 30; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }

    if (S.phase === 'bid') {
      const me = pOf(mySeat);
      const stepBtn = e.target.closest('[data-bid-step]');
      if (stepBtn) {
        sfx.tap();
        S.draftBid = Math.max(0, Math.min(me.chips, S.draftBid + Number(stepBtn.dataset.bidStep)));
        paint();
        return;
      }
      const setBtn = e.target.closest('[data-bid-set]');
      if (setBtn) {
        sfx.tap();
        S.draftBid = Math.max(0, Math.min(me.chips, Number(setBtn.dataset.bidSet) || 0));
        paint();
        return;
      }
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushPrivateState(act.seat || null); flushPublish(makeSnapshot()); return; }
        if (act.t === 'bid' && act.seat) {
          if (act.round != null && Number(act.round) !== S.round) {
            actSync.rejectHost(act, '이전 라운드 입찰이 마감되어 반영되지 않았습니다');
            flushPublish(makeSnapshot());
            return;
          }
          const res = submitBid(act.seat, act.amount);
          if (!res.ok) {
            actSync.rejectHost(act, res.reason || '입찰이 거절되었습니다');
            flushPublish(makeSnapshot());
          }
          return;
        }
        if (act.t === 'rematch' && S.phase === 'end') { startMatch(); return; }
        if (act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'chainauction' || dead) return;
        S.myPriv = priv;
        paint();
      }));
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
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
