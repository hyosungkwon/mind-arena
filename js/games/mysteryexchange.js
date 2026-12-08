/* ==========================================================================
   games/mysteryexchange.js — 미스터리 거래소 (MYSTERY EXCHANGE · 데블스 플랜 S3 · 4~8인)
   · 4종목(💎루비 · ⚡볼트 · 🌿에코 · 🚀노바)에 매 판 서로 다른 '숨은 주가 법칙 4종'이 비공개 배정!
   · 각 참가자는 시작 시 좌석별 비공개 단서(`priv/{seat}`)로 1개 종목의 법칙만 알고 시작!
   · 매 라운드 거래 결과(순매수 vs 주가 등락)로 나머지 종목 법칙을 추리해 매수/매도(최대 3주)
   · 최종 라운드 종료 시 총자산(현금+주식 평가액) 최다자 우승 + 4종목 숨은 법칙 전체 공개!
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

const SEAT_COUNTS = [4, 5, 6, 7, 8];
const ROUND_OPTS = [5, 6, 8];
const TIMER_OPTS = [0, 25, 40, 60];
const START_CASH = 100;
const START_PRICE = 20;
const MAX_ORDERS_PER_ROUND = 3;
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

const STOCKS = [
  { id: 'ruby', name: '루비', ico: '💎' },
  { id: 'volt', name: '볼트', ico: '⚡' },
  { id: 'eco',  name: '에코', ico: '🌿' },
  { id: 'nova', name: '노바', ico: '🚀' },
];

const MARKET_RULES = {
  momentum:   { id: 'momentum',   ico: '🔥', name: '군중 추종', desc: '순매수(>0)면 급등(+10), 순매도(<0)면 하락(-8), 보합(+2)' },
  contrarian: { id: 'contrarian', ico: '❄️', name: '역행 함정', desc: '순매수(>0)가 몰리면 폭락(-10), 인기 없으면 급등(+10)' },
  wave:       { id: 'wave',       ico: '🌊', name: '교대 파동', desc: '직전 라운드에 내렸으면 급등(+9), 올랐으면 하락(-7) (1R +8)' },
  evenboom:   { id: 'evenboom',   ico: '🌙', name: '짝수 폭등', desc: '짝수 라운드엔 무조건 급등(+11), 홀수 라운드엔 하락(-6)' },
};
const RULE_IDS = Object.keys(MARKET_RULES);

function assignHiddenRules() {
  const pool = RULE_IDS.slice();
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const map = {};
  STOCKS.forEach((s, idx) => { map[s.id] = pool[idx]; });
  return map;
}

/** 숨은 시장 법칙에 따른 주가 변동 계산 */
export function computeDelta(ruleId, netBuy, round, prevDelta) {
  if (ruleId === 'momentum') {
    if (netBuy > 0) return 10;
    if (netBuy < 0) return -8;
    return 2;
  }
  if (ruleId === 'contrarian') {
    if (netBuy > 0) return -10;
    return 10;
  }
  if (ruleId === 'wave') {
    if (round === 1) return 8;
    return prevDelta > 0 ? -7 : 9;
  }
  // evenboom
  return round % 2 === 0 ? 11 : -6;
}

function netWorthOf(p, prices) {
  let v = p.cash;
  for (const s of STOCKS) v += (p.holdings[s.id] || 0) * (prices[s.id] || 0);
  return v;
}

function pickBotOrders(p, prices, secretStockId, secretRuleId, round, prevDeltas, persona) {
  const orders = { ruby: 0, volt: 0, eco: 0, nova: 0 };
  let left = MAX_ORDERS_PER_ROUND;
  let cash = p.cash;

  // 알고 있는 1개 종목 법칙 우선 활용
  const knownExpect = computeDelta(secretRuleId, persona === 'aggressive' ? 1 : 0, round, prevDeltas[secretStockId] || 0);
  if (knownExpect > 0 && cash >= prices[secretStockId] && left > 0) {
    const qty = Math.min(left, Math.floor(cash / prices[secretStockId]), 2);
    if (qty > 0) {
      orders[secretStockId] = qty;
      cash -= qty * prices[secretStockId];
      left -= qty;
    }
  } else if (knownExpect < 0 && (p.holdings[secretStockId] || 0) > 0 && left > 0) {
    const qty = Math.min(left, p.holdings[secretStockId]);
    orders[secretStockId] = -qty;
    left -= qty;
  }

  // 남은 주문은 랜덤/성향 매매
  const otherStocks = STOCKS.filter((s) => s.id !== secretStockId).sort(() => Math.random() - 0.5);
  for (const s of otherStocks) {
    if (left <= 0) break;
    const held = p.holdings[s.id] || 0;
    if (Math.random() < 0.55 && cash >= prices[s.id]) {
      orders[s.id] += 1;
      cash -= prices[s.id];
      left -= 1;
    } else if (held > 0 && Math.random() < 0.45) {
      orders[s.id] -= 1;
      left -= 1;
    }
  }
  return orders;
}

export function mountMysteryExchange(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('mysteryexchange');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'trade' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(8, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 5)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 40,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, cash, holdings: {ruby,volt,eco,nova} }
    hasBots: false,
    round: 1,
    prices: { ruby: START_PRICE, volt: START_PRICE, eco: START_PRICE, nova: START_PRICE },
    prevDeltas: { ruby: 0, volt: 0, eco: 0, nova: 0 },
    hiddenRules: {}, // 호스트 전용! end 전까지 stateB 절대 미포함!
    clueBySeat: {},  // 호스트 전용! { seat: { stockId, ruleId } }
    orders: {},      // 호스트 전용! { seat: { ruby: -1|0|1.. } }
    orderSeats: [],
    draft: { ruby: 0, volt: 0, eco: 0, nova: 0 },
    myPriv: null,    // 게스트 전용 { gameId, stockId, ruleId }
    history: [],     // [{ round, netBuys, deltas, prices }]
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, cash: 0, holdings: {} };
  }

  function pushPrivateClues() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      const cl = S.clueBySeat[p.seat];
      if (!p.isBot && p.seat !== 'A' && cl) {
        publishPrivate(p.seat, { gameId: 'mysteryexchange', stockId: cl.stockId, ruleId: cl.ruleId });
      }
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'trade' || (isOnline && !isHost)) return;
      S.participants.filter((p) => !p.isBot && !S.orders[p.seat]).forEach((p) => {
        S.orders[p.seat] = { ruby: 0, volt: 0, eco: 0, nova: 0 };
        if (!S.orderSeats.includes(p.seat)) S.orderSeats.push(p.seat);
      });
      toast('거래 시간 종료 · 미제출 참가자 관망 처리', 1500);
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
    if (dead || S.phase !== 'trade' || !S.timerSec || (isOnline && !isHost)) {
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
    const cnt = Math.max(4, Math.min(8, S.seatsCount));
    const seats = SEAT_ORDER.slice(0, cnt);
    const initHold = () => ({ ruby: 0, volt: 0, eco: 0, nova: 0 });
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
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, cash: START_CASH, holdings: initHold() });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, cash: START_CASH, holdings: initHold() }); }
      }
      while (list.length < 4) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, cash: START_CASH, holdings: initHold() });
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
      cash: START_CASH,
      holdings: initHold(),
    }));
    S.hasBots = true;
  }

  function startMatch() {
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    buildParticipants();
    S.round = 1;
    S.prices = { ruby: START_PRICE, volt: START_PRICE, eco: START_PRICE, nova: START_PRICE };
    S.prevDeltas = { ruby: 0, volt: 0, eco: 0, nova: 0 };
    S.hiddenRules = assignHiddenRules();
    S.clueBySeat = {};
    S.participants.forEach((p, idx) => {
      const s = STOCKS[idx % STOCKS.length];
      S.clueBySeat[p.seat] = { stockId: s.id, ruleId: S.hiddenRules[s.id] };
    });
    S.history = [];
    S.winner = null;
    S.winners = [];
    S.recorded = false;
    pushPrivateClues();
    beginRound();
  }

  function beginRound() {
    S.orders = {};
    S.orderSeats = [];
    S.draft = { ruby: 0, volt: 0, eco: 0, nova: 0 };
    S.lastReveal = null;
    S.phase = 'trade';

    for (const p of S.participants) {
      if (p.isBot) {
        const cl = S.clueBySeat[p.seat] || { stockId: 'ruby', ruleId: S.hiddenRules.ruby };
        S.orders[p.seat] = pickBotOrders(p, S.prices, cl.stockId, cl.ruleId, S.round, S.prevDeltas, S.persona);
        S.orderSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function sanitizeOrders(p, raw) {
    const clean = { ruby: 0, volt: 0, eco: 0, nova: 0 };
    let used = 0;
    let cash = p.cash;
    for (const s of STOCKS) {
      let q = Math.round(Number(raw && raw[s.id]) || 0);
      if (q > 0) {
        const maxBuy = Math.min(MAX_ORDERS_PER_ROUND - used, Math.floor(cash / S.prices[s.id]));
        q = Math.max(0, Math.min(q, maxBuy));
        cash -= q * S.prices[s.id];
      } else if (q < 0) {
        const maxSell = Math.min(MAX_ORDERS_PER_ROUND - used, p.holdings[s.id] || 0);
        q = -Math.max(0, Math.min(-q, maxSell));
      }
      clean[s.id] = q;
      used += Math.abs(q);
    }
    return clean;
  }

  function submitOrders(seat, rawOrders) {
    if (dead || S.phase !== 'trade') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.orders[seat]) return false;
    const clean = sanitizeOrders(p, rawOrders);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.orderSeats = [...new Set([...S.orderSeats, mySeat])];
      sfx.chip();
      sendAction({ t: 'trade', orders: clean, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.orders[seat] = clean;
    if (!S.orderSeats.includes(seat)) S.orderSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.orders[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const netBuys = { ruby: 0, volt: 0, eco: 0, nova: 0 };
    for (const p of S.participants) {
      const ord = sanitizeOrders(p, S.orders[p.seat]);
      for (const s of STOCKS) {
        const q = ord[s.id];
        if (q !== 0) {
          p.cash -= q * S.prices[s.id];
          p.holdings[s.id] = Math.max(0, (p.holdings[s.id] || 0) + q);
          netBuys[s.id] += q;
        }
      }
    }

    const deltas = {};
    const nextPrices = {};
    for (const s of STOCKS) {
      const d = computeDelta(S.hiddenRules[s.id], netBuys[s.id], S.round, S.prevDeltas[s.id] || 0);
      deltas[s.id] = d;
      nextPrices[s.id] = Math.max(5, Math.min(80, S.prices[s.id] + d));
    }
    S.prices = nextPrices;
    S.prevDeltas = deltas;
    const rec = { round: S.round, netBuys, deltas, prices: { ...nextPrices } };
    S.history.push(rec);
    S.lastReveal = rec;

    if (S.round >= S.roundsTotal) {
      const worths = S.participants.map((p) => ({ seat: p.seat, w: netWorthOf(p, S.prices) }));
      const top = Math.max(...worths.map((x) => x.w));
      S.winners = worths.filter((x) => x.w === top).map((x) => x.seat);
      S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
      S.phase = 'end';
      recordEnd();
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
      sfx.point();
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
          gameId: 'mysteryexchange',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.roundsTotal, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const myW = netWorthOf(me, S.prices);
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => netWorthOf(p, S.prices)));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'mysteryexchange',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: myW,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    const revealRules = S.phase === 'end';
    return {
      gameId: 'mysteryexchange',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      prices: S.prices,
      orderSeats: S.orderSeats,
      history: S.history.slice(-6),
      lastReveal: S.phase === 'trade' ? null : S.lastReveal,
      revealedRules: revealRules ? S.hiddenRules : null,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'mysteryexchange' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    const prevRound = S.round;
    S.phase = snap.phase || 'trade';
    S.roundsTotal = snap.roundsTotal || 6;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.prices = snap.prices || S.prices;
    S.orderSeats = Array.isArray(snap.orderSeats) ? snap.orderSeats : [];
    S.history = Array.isArray(snap.history) ? snap.history : [];
    S.lastReveal = snap.lastReveal || null;
    S.hiddenRules = snap.revealedRules || {};
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (prevRound !== S.round || (wasEnd && S.phase === 'trade')) {
      S.draft = { ruby: 0, volt: 0, eco: 0, nova: 0 };
    }
    if (wasEnd && S.phase === 'trade') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'mysteryexchange',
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
      renderConnecting(root, '미스터리 거래소 연결 중', '호스트가 시장을 개장하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MYSTERY EXCHANGE · 4~8P</div><h1>미스터리 거래소</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HIDDEN ALGORITHM MARKET</span>
            <h2>숨겨진 주가 법칙을 간파해 시장을 지배하라</h2>
            <p>4개 종목에 서로 다른 <b>숨은 주가 법칙</b>(군중추종·역행함정·교대파동·짝수폭등)이 배정됩니다. 나만의 비밀 단서 1개와 라운드별 순매수/등락 기록으로 나머지 법칙을 추리해 매매하세요!</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const isTrade = S.phase === 'trade';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const me = pOf(mySeat);
    const alreadyDone = isTrade && S.orderSeats.includes(mySeat);
    const canTrade = isTrade && !alreadyDone && !actSync.isLocked();
    const myClue = isHost ? S.clueBySeat[mySeat] : S.myPriv;
    const myClueStock = myClue ? STOCKS.find((s) => s.id === myClue.stockId) : null;
    const myClueRule = myClue ? MARKET_RULES[myClue.ruleId] : null;
    const usedOrders = STOCKS.reduce((acc, s) => acc + Math.abs(S.draft[s.id] || 0), 0);
    const estCost = STOCKS.reduce((acc, s) => acc + (S.draft[s.id] || 0) * S.prices[s.id], 0);
    const remCash = me.cash - estCost;
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => netWorthOf(b, S.prices) - netWorthOf(a, S.prices));
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">MYSTERY EXCHANGE · R${S.round}/${S.roundsTotal}</div><h1>미스터리 거래소</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canTrade
        ? { state: 'mine', label: '비밀 주문', detail: `이번 라운드 최대 ${MAX_ORDERS_PER_ROUND}주까지 매수/매도 후 주문 확정` }
        : { state: 'wait', label: isRev ? '장 마감 결과' : '주문 완료', detail: isRev ? '순매수량과 주가 변동을 보고 숨은 법칙을 추리하세요' : '다른 투자자들의 주문을 기다리는 중…' })}

      ${isTrade && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">R${S.round}</span>
      </div>` : ''}

      <div class="mx-clue">
        <span class="mx-clue-k">🔒 나만의 비밀 법칙 단서</span>
        ${myClueStock && myClueRule
          ? `<b>${myClueStock.ico} ${esc(myClueStock.name)} = ${myClueRule.ico} ${esc(myClueRule.name)}</b><small>${esc(myClueRule.desc)}</small>`
          : `<small>비밀 단서 수신 중…</small>`}
      </div>

      <div class="mx-wallet">
        <span>현금 <b>${remCash}G</b></span>
        <span>총자산 <b>${netWorthOf(me, S.prices)}G</b></span>
        <span>주문 <b>${usedOrders}/${MAX_ORDERS_PER_ROUND}주</b></span>
      </div>

      <div class="mx-stocks">
        ${STOCKS.map((s) => {
          const pr = S.prices[s.id];
          const held = (me.holdings && me.holdings[s.id]) || 0;
          const q = S.draft[s.id] || 0;
          const lastD = rev ? rev.deltas[s.id] : (S.history.length ? S.history[S.history.length - 1].deltas[s.id] : null);
          const lastNet = rev ? rev.netBuys[s.id] : (S.history.length ? S.history[S.history.length - 1].netBuys[s.id] : null);
          const revRule = isEnd && S.hiddenRules[s.id] ? MARKET_RULES[S.hiddenRules[s.id]] : null;
          const canSell = canTrade && (held + q > 0) && (q > 0 || usedOrders < MAX_ORDERS_PER_ROUND);
          const canBuy = canTrade && (remCash >= pr || q < 0) && (q < 0 || usedOrders < MAX_ORDERS_PER_ROUND);
          return `<div class="mx-row">
            <div class="mx-info">
              <b>${s.ico} ${esc(s.name)} <em>${pr}G</em></b>
              <small>보유 ${held}주${lastD != null ? ` · 직전 순매수 ${lastNet >= 0 ? `+${lastNet}` : lastNet} → <i class="${lastD >= 0 ? 'up' : 'dn'}">${lastD >= 0 ? `+${lastD}` : lastD}G</i>` : ''}${revRule ? ` · ${revRule.ico}${revRule.name}` : ''}</small>
            </div>
            ${canTrade ? `<div class="mx-ctrl">
              <button type="button" class="btn btn-ghost btn-sm" data-mx="${s.id}:-1" ${canSell ? '' : 'disabled'}>-</button>
              <b class="${q > 0 ? 'up' : (q < 0 ? 'dn' : '')}">${q > 0 ? `+${q}` : q}</b>
              <button type="button" class="btn btn-gold btn-sm" data-mx="${s.id}:1" ${canBuy ? '' : 'disabled'}>+</button>
            </div>` : ''}
          </div>`;
        }).join('')}
      </div>

      ${canTrade ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="submit-mx" type="button">거래 주문 확정 (${usedOrders}주)</button>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isTrade && S.orderSeats.includes(p.seat);
          const nw = netWorthOf(p, S.prices);
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">💰 ${nw}G</span>
            </div>
            <div class="soc-p-sub">${isTrade ? (done ? '주문 완료 ✓' : '분석 중…') : `현금 ${p.cash}G`}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 개장하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'MARKET CLOSED'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 1위`}</h2>
        <p class="rc-sub">${S.roundsTotal}라운드 마감 · 최고 총자산 ${netWorthOf(pOf(S.winners[0]), S.prices)}G · 4종목 숨은 법칙 공개 완료</p>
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
      if (a === 'rules') { openRules('mysteryexchange'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'submit-mx' && S.phase === 'trade') { submitOrders(mySeat, S.draft); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('mysteryexchange', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 5; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 6; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }

    const mxBtn = e.target.closest('[data-mx]');
    if (mxBtn && !mxBtn.disabled && S.phase === 'trade') {
      const [sid, dStr] = mxBtn.dataset.mx.split(':');
      const delta = Number(dStr) || 0;
      const next = { ...S.draft, [sid]: (S.draft[sid] || 0) + delta };
      S.draft = sanitizeOrders(pOf(mySeat), next);
      sfx.tap();
      paint();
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
          pushPrivateClues();
          flushPublish(makeSnapshot());
          return;
        }
        let ok = false;
        if (act.t === 'trade' && act.seat) ok = submitOrders(act.seat, act.orders);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'mysteryexchange' || dead) return;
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
