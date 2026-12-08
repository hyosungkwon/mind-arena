/* ==========================================================================
   games/seedpoker.js — 시드 포커 (SEED POKER · 더 지니어스 S4 · 3~6인)
   · 1~15 숫자 카드 2벌(30장) · 라운드마다 공용 시드 카드 1장 공개 + 각자 비공개 카드 1장(`priv/{seat}`)
   · 족보: 🌟더블(공용과 같은 수) > ⚡시드 스트레이트(공용과 ±1 연속) > 하이 카드(숫자 크기, 단 1은 15에 승리!)
   · 각자 동시 비밀 베팅(포기 0 / 참가 2 / 승부 5 / 올인압박 8) → 최고 족보가 시드 팟 독식!
   · 전원 포기 또는 공동 1위 동률 시 팟의 일부가 다음 라운드 시드 팟으로 이월되어 판이 커진다!
   · AI 대전 / 온라인 최대 6인 실시간 (`priv/{seat}` 비공개 격리 + createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [3, 4, 5, 6];
const ROUND_OPTS = [4, 5, 6];
const CHIP_OPTS = [20, 25, 35];
const TIMER_OPTS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];

const BET_OPTS = [
  { id: 'fold',  label: '포기 (0)',   cost: 0, desc: '앤티만 손실 · 칩 보존' },
  { id: 'call',  label: '참가 (2)',   cost: 2, desc: '기본 쇼다운 진입' },
  { id: 'raise', label: '강승부 (5)', cost: 5, desc: '팟 확대 · 압박' },
  { id: 'all',   label: '올인압박 (8)', cost: 8, desc: '최대 화력 승부' },
];

function buildDeck() {
  const d = [];
  for (let n = 1; n <= 15; n += 1) { d.push(n, n); }
  for (let i = d.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

/** 족보 판정: rank 3=더블, 2=시드 스트레이트(±1, 1↔15 포함), 1=하이카드 */
export function evalSeedHand(card, seed) {
  if (card === seed) return { rank: 3, name: '🌟 시드 더블', power: 300 + card };
  const diff = Math.abs(card - seed);
  if (diff === 1 || (card === 1 && seed === 15) || (card === 15 && seed === 1)) {
    return { rank: 2, name: '⚡ 시드 스트레이트', power: 200 + card };
  }
  return { rank: 1, name: `하이 ${card}`, power: 100 + card };
}

function compareSeedHands(entries, seed) {
  // entries: [{ seat, card, bet }] (포기 제외)
  if (!entries.length) return { winners: [], giantSlay: false };
  const evs = entries.map((e) => ({ ...e, ev: evalSeedHand(e.card, seed) }));
  const maxRank = Math.max(...evs.map((x) => x.ev.rank));
  const topRankGroup = evs.filter((x) => x.ev.rank === maxRank);

  // 하이 카드 대결에서 1과 15가 함께 있으면 1이 15를 제압하는 특수 역전!
  let giantSlay = false;
  if (maxRank === 1 && topRankGroup.some((x) => x.card === 1) && topRankGroup.some((x) => x.card === 15)) {
    giantSlay = true;
    return { winners: topRankGroup.filter((x) => x.card === 1).map((x) => x.seat), giantSlay };
  }
  const bestPower = Math.max(...topRankGroup.map((x) => x.ev.power));
  return { winners: topRankGroup.filter((x) => x.ev.power === bestPower).map((x) => x.seat), giantSlay };
}

function pickBotBet(p, card, seed, persona) {
  const ev = evalSeedHand(card, seed);
  const avail = p.chips;
  if (avail <= 0) return 'fold';
  const bluff = persona === 'bluffer' && Math.random() < 0.25;
  if (ev.rank === 3 || (ev.rank === 2 && (persona === 'aggressive' || Math.random() < 0.55))) {
    return avail >= 8 && Math.random() < 0.55 ? 'all' : (avail >= 5 ? 'raise' : 'call');
  }
  if (ev.rank === 2 || card >= 11 || card === 1 || bluff) {
    return avail >= 5 && (persona === 'aggressive' || Math.random() < 0.45) ? 'raise' : 'call';
  }
  if (card >= 7 || persona !== 'cautious') {
    return Math.random() < 0.65 ? 'call' : 'fold';
  }
  return 'fold';
}

export function mountSeedPoker(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('seedpoker');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'bet' | 'reveal' | 'end'
    seatsCount: Math.max(3, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 5,
    startChips: Number(isOnline ? netSet.chips : prefs.chips) || 25,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, chips }
    hasBots: false,
    round: 1,
    seedCard: 7,
    carryPot: 0,
    pot: 0,
    cards: {}, // 호스트 전용 비밀 카드 (stateB에 commit 중 절대 미전송!)
    bets: {},  // 호스트 전용 비밀 베팅 { seat: { id, cost } }
    betSeats: [],
    myPriv: null, // 게스트 전용 { gameId, round, card }
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, chips: 0 };
  }

  function pushPrivateCards() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (!p.isBot && p.seat !== 'A' && S.cards[p.seat] != null) {
        publishPrivate(p.seat, { gameId: 'seedpoker', round: S.round, card: S.cards[p.seat] });
      }
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'bet' || (isOnline && !isHost)) return;
      S.participants.filter((p) => !p.isBot && !S.bets[p.seat]).forEach((p) => {
        S.bets[p.seat] = { id: 'call', cost: Math.min(2, p.chips) };
        if (!S.betSeats.includes(p.seat)) S.betSeats.push(p.seat);
      });
      toast('시간 초과 · 미선택 참가자 기본 참가 처리', 1500);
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
    if (dead || S.phase !== 'bet' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    if (!timer.running) timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  const onModalEvt = (e) => {
    if (dead) return;
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  };
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    const cnt = Math.max(3, Math.min(6, S.seatsCount));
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
      while (list.length < 3) {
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
    buildParticipants();
    S.round = 1;
    S.carryPot = 0;
    S.winner = null;
    S.winners = [];
    S.recorded = false;
    beginRound();
  }

  function beginRound() {
    const deck = buildDeck();
    S.seedCard = deck.pop();
    S.cards = {};
    S.bets = {};
    S.betSeats = [];
    S.lastReveal = null;

    // 앤티 1칩 자동 투입 (파산자는 0칩 참가)
    let antePot = S.carryPot;
    S.carryPot = 0;
    for (const p of S.participants) {
      const ante = Math.min(1, p.chips);
      p.chips -= ante;
      antePot += ante;
      S.cards[p.seat] = deck.pop();
    }
    S.pot = antePot;
    S.phase = 'bet';

    // AI 봇 베팅 예약
    for (const p of S.participants) {
      if (p.isBot) {
        const bId = pickBotBet(p, S.cards[p.seat], S.seedCard, S.persona);
        const opt = BET_OPTS.find((x) => x.id === bId) || BET_OPTS[0];
        S.bets[p.seat] = { id: opt.id, cost: Math.min(opt.cost, p.chips) };
        S.betSeats.push(p.seat);
      }
    }

    pushPrivateCards();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitBet(seat, betId) {
    if (dead || S.phase !== 'bet') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.bets[seat]) return false;
    const opt = BET_OPTS.find((x) => x.id === betId);
    if (!opt) return false;
    const cost = Math.min(opt.cost, p.chips);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.betSeats = [...new Set([...S.betSeats, mySeat])];
      sfx.chip();
      sendAction({ t: 'bet', betId: opt.id, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.bets[seat] = { id: opt.id, cost };
    if (!S.betSeats.includes(seat)) S.betSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.bets[x.seat])) {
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
    const active = [];
    const details = [];
    for (const p of S.participants) {
      const b = S.bets[p.seat] || { id: 'fold', cost: 0 };
      const pay = Math.min(b.cost, p.chips);
      p.chips -= pay;
      roundPot += pay;
      const card = S.cards[p.seat];
      const ev = evalSeedHand(card, S.seedCard);
      const folded = b.id === 'fold';
      if (!folded) active.push({ seat: p.seat, card, bet: pay });
      details.push({ seat: p.seat, name: p.name, card, handName: ev.name, betId: b.id, pay, folded });
    }

    let rWinners = [];
    let giantSlay = false;
    let carryNext = 0;
    let payoutEach = 0;
    let headline = '';

    if (active.length === 0) {
      carryNext = roundPot;
      headline = `전원 포기! 팟 ${roundPot}칩 전액 다음 라운드 시드로 이월됩니다.`;
      sfx.draw();
    } else {
      const res = compareSeedHands(active, S.seedCard);
      rWinners = res.winners;
      giantSlay = res.giantSlay;
      if (rWinners.length > 1) {
        // 공동 1위: 절반 분배 + 절반 시드 이월!
        const distPool = Math.floor(roundPot / 2);
        payoutEach = Math.floor(distPool / rWinners.length);
        rWinners.forEach((st) => { pOf(st).chips += payoutEach; });
        carryNext = roundPot - payoutEach * rWinners.length;
        headline = `공동 1위(${rWinners.map((st) => pOf(st).name).join('·')}) 각 +${payoutEach}칩 · ${carryNext}칩 시드 이월!`;
        sfx.draw();
      } else {
        const wSeat = rWinners[0];
        payoutEach = roundPot;
        pOf(wSeat).chips += roundPot;
        headline = `${giantSlay ? '⚡ 1>15 대역전! ' : '🏆 '}${pOf(wSeat).name} 팟 ${roundPot}칩 독식!`;
        if (wSeat === mySeat) sfx.win();
        else sfx.point();
      }
    }

    S.carryPot = carryNext;
    S.pot = 0;
    S.lastReveal = {
      round: S.round,
      seedCard: S.seedCard,
      roundPot,
      rWinners,
      payoutEach,
      carryNext,
      giantSlay,
      headline,
      details,
    };

    const richCount = S.participants.filter((p) => p.chips > 0).length;
    if (S.round >= S.roundsTotal || richCount <= 1) {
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
          gameId: 'seedpoker',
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
      gameId: 'seedpoker',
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
      gameId: 'seedpoker',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      seedCard: S.seedCard,
      carryPot: S.carryPot,
      pot: S.pot,
      betSeats: S.betSeats,
      lastReveal: S.phase === 'bet' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'seedpoker' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'bet';
    S.roundsTotal = snap.roundsTotal || 5;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.seedCard = snap.seedCard ?? 7;
    S.carryPot = snap.carryPot || 0;
    S.pot = snap.pot || 0;
    S.betSeats = Array.isArray(snap.betSeats) ? snap.betSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'bet') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'seedpoker',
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

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '시드 포커 연결 중', '호스트가 카드를 분배하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">SEED POKER · 3~6P</div><h1>시드 포커</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">1~15 SEED POT POKER</span>
            <h2>공용 시드와 족보를 맞추고 팟을 독식하라</h2>
            <p>공용 시드 카드 1장과 내 비공개 카드(1~15)로 <b>더블 · 스트레이트(±1) · 하이카드(1&gt;15)</b>를 겨루는 3~6인 심리 포커입니다. 동률이면 팟의 절반이 다음 라운드로 이월됩니다!</p>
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
    const myCard = isHost ? S.cards[mySeat] : (S.myPriv && S.myPriv.round === S.round ? S.myPriv.card : null);
    const myEv = myCard != null ? evalSeedHand(myCard, S.seedCard) : null;
    const alreadyBet = isBet && S.betSeats.includes(mySeat);
    const canBet = isBet && !alreadyBet && !actSync.isLocked();
    const me = pOf(mySeat);
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => b.chips - a.chips);
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">SEED POKER · R${S.round}/${S.roundsTotal}</div><h1>시드 포커</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canBet
        ? { state: 'mine', label: '베팅 선택', detail: '내 카드와 공용 시드를 보고 베팅 강도를 결정하세요' }
        : { state: 'wait', label: isRev ? '쇼다운 결과' : '대기 중', detail: isRev ? (rev ? rev.headline : '') : '다른 참가자들의 선택을 기다리는 중…' })}

      ${isBet && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">R${S.round}</span>
      </div>` : ''}

      <div class="sp-table">
        <div class="sp-card-box is-seed">
          <span>공용 시드</span>
          <b>${S.seedCard}</b>
          <small>팟 ${isBet ? S.pot : (rev ? rev.roundPot : 0)}칩</small>
        </div>
        <div class="sp-card-box is-mine">
          <span>내 비밀 카드</span>
          <b>${myCard != null ? myCard : '?'}</b>
          <small>${myEv ? esc(myEv.name) : '수신 중…'}</small>
        </div>
      </div>

      ${canBet ? `<div class="sp-bets">
        ${BET_OPTS.map((o) => {
          const pay = Math.min(o.cost, me.chips);
          const dis = o.cost > 0 && me.chips <= 0;
          return `<button type="button" class="sp-bet-btn ${o.id === 'fold' ? 'is-fold' : ''}" data-sbet="${o.id}" ${dis ? 'disabled' : ''}>
            <b>${esc(o.cost > 0 && pay < o.cost ? `올인 (${pay})` : o.label)}</b>
            <span>${esc(o.desc)}</span>
          </button>`;
        }).join('')}
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="sp-rev-list">
          ${rev.details.map((d) => `<div class="sp-rev-row ${rev.rWinners.includes(d.seat) ? 'is-win' : ''} ${d.folded ? 'is-fold' : ''}">
            <b>${esc(d.name)}</b>
            <span>카드 ${d.card} · ${esc(d.handName)}</span>
            <em>${d.folded ? '포기' : `베팅 ${d.pay}`}</em>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isBet && S.betSeats.includes(p.seat);
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">🪙 ${p.chips}</span>
            </div>
            <div class="soc-p-sub">${isBet ? (done ? '베팅 완료 ✓' : '고민 중…') : (S.winners.includes(p.seat) ? '🏆 우승' : `보유 ${p.chips}칩`)}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 우승`}</h2>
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
      if (a === 'rules') { openRules('seedpoker'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('seedpoker', { seats: S.seatsCount, rounds: S.roundsTotal, chips: S.startChips, timer: S.timerSec });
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
      if (cb) { sfx.tap(); S.startChips = Number(cb.dataset.chips) || 25; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }

    const betBtn = e.target.closest('[data-sbet]');
    if (betBtn && !betBtn.disabled && S.phase === 'bet') {
      submitBet(mySeat, betBtn.dataset.sbet);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          pushPrivateCards();
          flushPublish(makeSnapshot());
          return;
        }
        let ok = false;
        if (act.t === 'bet' && act.seat) ok = submitBet(act.seat, act.betId);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'seedpoker' || dead) return;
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
