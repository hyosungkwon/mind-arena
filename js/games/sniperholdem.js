/* ==========================================================================
   games/sniperholdem.js — 저격 홀덤 (SNIPER HOLD'EM · 데블스 플랜 S2 · 2~6인)
   · 1~10 숫자 카드 4벌(40장) · 공용 보드 3장 공개 + 각자 비공개 핸드 2장(`priv/{seat}`)
   · 5장(보드3 + 핸드2)으로 족보 판정: 4카드(6) > 풀하우스(5) > 스트레이트(4) > 트리플(3) > 투페어(2) > 원페어(1) > 하이카드(0)
   · 핵심 트위스트 [🎯 족보 저격]: 베팅(포기/참가/강승부/올인압박)과 함께 "상대가 만들 것 같은 족보 1종"을 비밀 저격!
     - 쇼다운에서 참가자 중 누군가가 저격한 족보가 실제 등장하면 해당 족보는 💥저격 무효화(탈락)!
     - 저격에 적중한 참가자는 +2칩 저격 보너스를 얻고, 저격을 피한 최고 족보가 팟 독식!
   · AI 대전 / 온라인 2~6인 실시간 (`priv/{seat}` 비공개 격리 + createActSync + flushPublish)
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

const SEAT_COUNTS = [2, 3, 4, 5, 6];
const ROUND_OPTS = [4, 5, 6];
const CHIP_OPTS = [20, 30, 40];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];

const BET_OPTS = [
  { id: 'fold',  label: '포기 (0)',   cost: 0 },
  { id: 'call',  label: '참가 (2)',   cost: 2 },
  { id: 'raise', label: '강승부 (5)', cost: 5 },
  { id: 'all',   label: '압박 (8)',   cost: 8 },
];

export const SNIPE_RANKS = [
  { id: 'none', name: '저격 안함', rank: -1 },
  { id: 'pair', name: '원페어',    rank: 1 },
  { id: 'two',  name: '투페어',    rank: 2 },
  { id: 'trip', name: '트리플',    rank: 3 },
  { id: 'str',  name: '스트레이트', rank: 4 },
  { id: 'full', name: '풀하우스+', rank: 5 },
];
const SNIPE_MAP = Object.fromEntries(SNIPE_RANKS.map((s) => [s.id, s]));

function buildDeck() {
  const d = [];
  for (let n = 1; n <= 10; n += 1) d.push(n, n, n, n);
  for (let i = d.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

export function evalHoldem5(cards) {
  const counts = {};
  for (const c of cards) counts[c] = (counts[c] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([v, cnt]) => ({ v: Number(v), cnt }))
    .sort((a, b) => b.cnt - a.cnt || b.v - a.v);
  const uniq = [...new Set(cards)].sort((a, b) => a - b);
  let bestRun = 1;
  let curRun = 1;
  let runHigh = uniq[uniq.length - 1] || 0;
  for (let i = 1; i < uniq.length; i += 1) {
    if (uniq[i] === uniq[i - 1] + 1) {
      curRun += 1;
      if (curRun >= bestRun) { bestRun = curRun; runHigh = uniq[i]; }
    } else {
      curRun = 1;
    }
  }
  const hi = Math.max(...cards);
  if (groups[0].cnt >= 4) return { rank: 6, snipeKey: 'full', name: `포카드 (${groups[0].v})`, power: 600 + groups[0].v };
  if (groups[0].cnt === 3 && groups[1] && groups[1].cnt >= 2) return { rank: 5, snipeKey: 'full', name: `풀하우스 (${groups[0].v})`, power: 500 + groups[0].v * 10 + groups[1].v };
  if (bestRun >= 4) return { rank: 4, snipeKey: 'str', name: `스트레이트 (${runHigh}탑)`, power: 400 + runHigh };
  if (groups[0].cnt === 3) return { rank: 3, snipeKey: 'trip', name: `트리플 (${groups[0].v})`, power: 300 + groups[0].v };
  if (groups[0].cnt === 2 && groups[1] && groups[1].cnt === 2) return { rank: 2, snipeKey: 'two', name: `투페어 (${groups[0].v}·${groups[1].v})`, power: 200 + groups[0].v * 10 + groups[1].v };
  if (groups[0].cnt === 2) return { rank: 1, snipeKey: 'pair', name: `원페어 (${groups[0].v})`, power: 100 + groups[0].v };
  return { rank: 0, snipeKey: 'high', name: `하이카드 (${hi})`, power: hi };
}

function pickBotChoice(p, hole, board, persona) {
  const ev = evalHoldem5([...hole, ...board]);
  const avail = p.chips;
  // 보드 3장 보고 흔히 나올 족보 저격 (단 본인 족보는 가급적 피함)
  const bCounts = {};
  board.forEach((c) => { bCounts[c] = (bCounts[c] || 0) + 1; });
  const hasBoardPair = Object.values(bCounts).some((n) => n >= 2);
  let snipeCandidates = hasBoardPair ? ['trip', 'two', 'full'] : ['pair', 'two', 'str'];
  snipeCandidates = snipeCandidates.filter((k) => k !== ev.snipeKey);
  const snipe = snipeCandidates.length
    ? snipeCandidates[Math.floor(Math.random() * snipeCandidates.length)]
    : 'pair';

  let betId = 'call';
  if (avail <= 0) betId = 'fold';
  else if (ev.rank >= 4) betId = avail >= 8 && Math.random() < 0.6 ? 'all' : (avail >= 5 ? 'raise' : 'call');
  else if (ev.rank >= 2) betId = avail >= 5 && (persona === 'aggressive' || Math.random() < 0.45) ? 'raise' : 'call';
  else if (ev.rank === 1) betId = Math.random() < 0.72 ? 'call' : 'fold';
  else betId = persona === 'bluffer' && Math.random() < 0.3 ? 'raise' : (Math.random() < 0.4 ? 'call' : 'fold');

  return { betId, snipe };
}

export function mountSniperHoldem(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('sniperholdem');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'bet' | 'reveal' | 'end'
    seatsCount: Math.max(2, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 5,
    startChips: Number(isOnline ? netSet.chips : prefs.chips) || 30,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, chips }
    hasBots: false,
    round: 1,
    board: [],
    pot: 0,
    carryPot: 0,
    hands: {}, // 호스트 전용 비밀 2장 (`priv/{seat}` 격리)
    picks: {}, // 호스트 전용 { seat: { betId, cost, snipe } }
    pickedSeats: [],
    myPriv: null, // 게스트 전용 { gameId, round, cards }
    selSnipe: 'pair', // 로컬 UI 선택
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, chips: 0 };
  }

  function pushPrivateHands() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (!p.isBot && p.seat !== 'A' && S.hands[p.seat]) {
        publishPrivate(p.seat, { gameId: 'sniperholdem', round: S.round, cards: S.hands[p.seat] });
      }
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'bet' || (isOnline && !isHost)) return;
      S.participants.filter((p) => !p.isBot && !S.picks[p.seat]).forEach((p) => {
        S.picks[p.seat] = { betId: 'call', cost: Math.min(2, p.chips), snipe: 'none' };
        if (!S.pickedSeats.includes(p.seat)) S.pickedSeats.push(p.seat);
      });
      toast('시간 초과 · 미선택 참가자 기본 참가 처리', 1400);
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
    if (dead || S.phase !== 'bet' || !S.timerSec || modalPaused || (isOnline && !isHost)) { timer.stop(); return; }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'bet') timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    const cnt = Math.max(2, Math.min(6, S.seatsCount));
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
      while (list.length < 2) {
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
    S.round = 1;
    S.carryPot = 0;
    S.winner = null;
    S.winners = [];
    S.lastReveal = null;
    beginRound();
  }

  function beginRound() {
    const deck = buildDeck();
    S.board = [deck.pop(), deck.pop(), deck.pop()];
    S.hands = {};
    S.picks = {};
    S.pickedSeats = [];
    S.lastReveal = null;

    let roundPot = S.carryPot;
    S.carryPot = 0;
    for (const p of S.participants) {
      const ante = Math.min(1, p.chips);
      p.chips -= ante;
      roundPot += ante;
      S.hands[p.seat] = [deck.pop(), deck.pop()];
    }
    S.pot = roundPot;
    S.phase = 'bet';

    for (const p of S.participants) {
      if (p.isBot) {
        const bc = pickBotChoice(p, S.hands[p.seat], S.board, S.persona);
        const opt = BET_OPTS.find((x) => x.id === bc.betId) || BET_OPTS[0];
        S.picks[p.seat] = { betId: opt.id, cost: Math.min(opt.cost, p.chips), snipe: bc.snipe };
        S.pickedSeats.push(p.seat);
      }
    }

    pushPrivateHands();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitChoice(seat, betId, snipeId) {
    if (dead || S.phase !== 'bet') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.picks[seat]) return false;
    const opt = BET_OPTS.find((x) => x.id === betId);
    if (!opt) return false;
    const snipe = SNIPE_MAP[snipeId] ? snipeId : 'none';

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pickedSeats = [...new Set([...S.pickedSeats, mySeat])];
      sfx.chip();
      sendAction({ t: 'bet', betId: opt.id, snipe, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.picks[seat] = { betId: opt.id, cost: Math.min(opt.cost, p.chips), snipe };
    if (!S.pickedSeats.includes(seat)) S.pickedSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.picks[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    let roundPot = S.pot;
    const snipedKeys = new Set();
    const details = [];

    for (const p of S.participants) {
      const pk = S.picks[p.seat] || { betId: 'fold', cost: 0, snipe: 'none' };
      const pay = Math.min(pk.cost, p.chips);
      p.chips -= pay;
      roundPot += pay;
      if (pk.betId !== 'fold' && pk.snipe && pk.snipe !== 'none') {
        snipedKeys.add(pk.snipe);
      }
      const hole = S.hands[p.seat] || [1, 2];
      const ev = evalHoldem5([...hole, ...S.board]);
      details.push({
        seat: p.seat,
        name: p.name,
        hole,
        betId: pk.betId,
        pay,
        snipe: pk.snipe,
        ev,
        sniped: false,
        sniperBonus: 0,
        wonChips: 0,
      });
    }

    // 참가(비포기) 중 저격 당한 족보 마킹
    const contenders = details.filter((d) => d.betId !== 'fold');
    const hitSnipeKeys = new Set();
    for (const d of contenders) {
      if (snipedKeys.has(d.ev.snipeKey)) {
        d.sniped = true;
        hitSnipeKeys.add(d.ev.snipeKey);
      }
    }
    // 저격 적중 보너스 (+2칩)
    for (const d of contenders) {
      if (hitSnipeKeys.has(d.snipe)) {
        d.sniperBonus = 2;
        pOf(d.seat).chips += 2;
      }
    }

    const survivors = contenders.filter((d) => !d.sniped);
    let roundWinners = [];
    let headline = '';

    if (!survivors.length) {
      S.carryPot = roundPot;
      headline = hitSnipeKeys.size
        ? `🎯 전원 저격·포기! 팟 ${roundPot}칩이 다음 라운드로 이월됩니다.`
        : `🕊️ 전원 포기! 팟 ${roundPot}칩이 다음 라운드로 이월됩니다.`;
      sfx.draw();
    } else {
      const bestPwr = Math.max(...survivors.map((d) => d.ev.power));
      const tops = survivors.filter((d) => d.ev.power === bestPwr);
      roundWinners = tops.map((d) => d.seat);
      const each = Math.floor(roundPot / tops.length);
      S.carryPot = roundPot - each * tops.length;
      for (const t of tops) {
        t.wonChips = each;
        pOf(t.seat).chips += each;
      }
      const snipeTxt = hitSnipeKeys.size
        ? ` (💥 저격 적중: ${[...hitSnipeKeys].map((k) => SNIPE_MAP[k].name).join('·')})`
        : '';
      headline = `🏆 ${tops.map((t) => t.name).join(' · ')} [${tops[0].ev.name}] 팟 +${each}칩!${snipeTxt}`;
      sfx.point();
    }

    S.lastReveal = {
      round: S.round,
      board: S.board.slice(),
      pot: roundPot,
      carryPot: S.carryPot,
      hitSnipeKeys: [...hitSnipeKeys],
      roundWinners,
      headline,
      details,
    };

    const solvent = S.participants.filter((p) => p.chips > 0);
    if (S.round >= S.roundsTotal || solvent.length <= 1) {
      const top = Math.max(...S.participants.map((p) => p.chips));
      S.winners = S.participants.filter((p) => p.chips === top).map((p) => p.seat);
      S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
      S.phase = 'end';
      recordEnd();
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
    }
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
          gameId: 'sniperholdem',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.round, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => p.chips));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'sniperholdem',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.chips,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.round, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    return {
      gameId: 'sniperholdem',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      board: S.board,
      pot: S.pot,
      carryPot: S.carryPot,
      participants: S.participants,
      hasBots: S.hasBots,
      pickedSeats: S.pickedSeats,
      lastReveal: S.phase === 'bet' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'sniperholdem' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'bet';
    S.roundsTotal = snap.roundsTotal || 5;
    S.round = snap.round || 1;
    S.board = Array.isArray(snap.board) ? snap.board : [];
    S.pot = Number(snap.pot) || 0;
    S.carryPot = Number(snap.carryPot) || 0;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.pickedSeats = Array.isArray(snap.pickedSeats) ? snap.pickedSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'bet') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'sniperholdem',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { rounds: S.round, winners: S.winners },
      });
    }
    paint();
  }

  function myHoleCards() {
    if (!isOnline || isHost) return S.hands[mySeat] || null;
    return S.myPriv && S.myPriv.round === S.round ? S.myPriv.cards : null;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '저격 홀덤 연결 중', '호스트가 공용 보드와 비밀 카드를 분배하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">SNIPER HOLD'EM · 2~6P</div><h1>저격 홀덤</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">RANK SNIPING POKER</span>
            <h2>최강 족보를 저격해 무효화하라</h2>
            <p>공용 카드 3장과 내 비밀 카드 2장으로 홀덤 족보를 만들며, 상대가 완성할 족보를 비밀 저격! 저격당한 족보는 쇼다운에서 무효화되고 저격자는 보너스 칩을 얻습니다.</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">시작 칩</div>
            <div class="seg">${CHIP_OPTS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const isBet = S.phase === 'bet';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const me = pOf(mySeat);
    const hole = myHoleCards();
    const myEv = hole && S.board.length === 3 ? evalHoldem5([...hole, ...S.board]) : null;
    const already = isBet && S.pickedSeats.includes(mySeat);
    const canAct = isBet && !already && !actSync.isLocked();
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => b.chips - a.chips);
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">SNIPER HOLD'EM · R${S.round}/${S.roundsTotal}</div><h1>저격 홀덤</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canAct
        ? { state: 'mine', label: '저격 & 베팅', detail: '저격할 족보 1종을 고른 뒤 베팅을 확정하세요' }
        : { state: 'wait', label: isRev ? '쇼다운 결과' : '제출 완료', detail: isRev ? (rev ? rev.headline : '') : '다른 참가자들의 저격과 베팅을 기다리는 중…' })}

      ${isBet && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">팟 ${S.pot}</span>
      </div>` : ''}

      <div class="sn-board-card">
        <div class="sn-b-row">
          <div>
            <span class="sn-k">공용 보드 (3장)</span>
            <div class="sn-cards">
              ${S.board.map((c) => `<span class="hs-card">${c}</span>`).join('')}
            </div>
          </div>
          <div style="text-align:right">
            <span class="sn-k">내 비밀 핸드 · 팟 🪙${S.pot}</span>
            <div class="sn-cards" style="justify-content:flex-end">
              ${hole ? hole.map((c) => `<span class="hs-card is-hid-open">${c}</span>`).join('') : '<span class="hs-card is-hid">?</span><span class="hs-card is-hid">?</span>'}
            </div>
          </div>
        </div>
        ${myEv ? `<div class="sn-my-rank">내 현재 족보: <b>${esc(myEv.name)}</b></div>` : ''}
      </div>

      ${canAct ? `<div class="pb-panel">
        <div class="pb-sec">
          <span class="pb-lbl">🎯 1) 저격할 족보 선택 (적중 시 상대 무효화 + 보너스 2칩)</span>
          <div class="sn-grid">
            ${SNIPE_RANKS.map((sr) => `<button type="button" class="btn btn-sm ${S.selSnipe === sr.id ? 'btn-gold' : 'btn-ghost'}" data-snipe="${sr.id}">${esc(sr.name)}</button>`).join('')}
          </div>
        </div>
        <div class="pb-sec">
          <span class="pb-lbl">🪙 2) 베팅 확정 (보유 ${me.chips}칩)</span>
          <div class="sn-bets">
            ${BET_OPTS.map((b) => `<button type="button" class="btn btn-sm ${b.id === 'fold' ? 'btn-ghost' : 'btn-gold'}" data-snbet="${b.id}" ${b.cost > me.chips && b.cost > 0 ? 'disabled' : ''}>${esc(b.label)}</button>`).join('')}
          </div>
        </div>
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="sp-rev-list">
          ${rev.details.map((d) => `<div class="sp-rev-row ${d.wonChips > 0 ? 'is-win' : ''}">
            <b>${esc(d.name)} [${d.hole.join('·')}]</b>
            <span>${d.betId === 'fold' ? '포기' : `${esc(d.ev.name)}${d.sniped ? ' 💥저격됨' : ''}`} · 🎯${esc((SNIPE_MAP[d.snipe] || SNIPE_RANKS[0]).name)}</span>
            <em>${d.wonChips + d.sniperBonus > 0 ? `+${d.wonChips + d.sniperBonus}` : `-${d.pay}`}🪙</em>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isBet && S.pickedSeats.includes(p.seat);
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">🪙 ${p.chips}</span>
            </div>
            <div class="soc-p-sub">${isBet ? (done ? '제출 완료 ✓' : '고민 중…') : `보유 ${p.chips}칩`}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 1위`}</h2>
        <p class="rc-sub">${S.round}라운드 종료 · 최다 보유 ${pOf(S.winners[0]).chips}칩</p>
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
      if (a === 'rules') { openRules('sniperholdem'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('sniperholdem', { seats: S.seatsCount, rounds: S.roundsTotal, chips: S.startChips, timer: S.timerSec });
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
    const snBtn = e.target.closest('[data-snipe]');
    if (snBtn) { sfx.tap(); S.selSnipe = snBtn.dataset.snipe; paint(); return; }
    const betBtn = e.target.closest('[data-snbet]');
    if (betBtn && !betBtn.disabled && S.phase === 'bet') {
      submitChoice(mySeat, betBtn.dataset.snbet, S.selSnipe);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushPrivateHands(); flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'bet' && act.seat) ok = submitChoice(act.seat, act.betId, act.snipe);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'sniperholdem' || dead) return;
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
