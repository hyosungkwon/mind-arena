/* ==========================================================================
   games/stormmarket.js — 폭풍의 증권시장 (STORM MARKET · 지니어스 S3 · 4~8인)
   · 4종목(⚡테크 · 🧬바이오 · 🛢️에너지 · 🏦금융) · 시작 현금 100G · 6라운드
   · 매 라운드 각 좌석에 서로 다른 2개 종목의 비밀 시세 뉴스(`priv/{seat}`) 개별 배포!
   · 동시 매수/매도 확정 → 실제 뉴스 공개 & 주가 급등락 → 총자산(현금+주식평가액) 최다 우승!
   · AI 대전 / 온라인 4~8인 + 빈 좌석 AI 채우기 (`priv/{seat}` 뉴스 격리 + actSeq)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [4, 5, 6, 7, 8];
const ROUND_OPTIONS = [5, 6, 8];
const TIMER_OPTIONS = [0, 25, 40, 60];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

const STOCKS = [
  { id: 'tech', name: '테크',   ico: '⚡' },
  { id: 'bio',  name: '바이오', ico: '🧬' },
  { id: 'oil',  name: '에너지', ico: '🛢️' },
  { id: 'fin',  name: '금융',   ico: '🏦' },
];

function emptyHoldings() {
  return { tech: 0, bio: 0, oil: 0, fin: 0 };
}

function netWorth(p, prices) {
  let sum = p.cash;
  for (const s of STOCKS) sum += (p.hold[s.id] || 0) * (prices[s.id] || 0);
  return sum;
}

function genRoundDeltas() {
  const pool = [-8, -5, -3, 3, 6, 9];
  const deltas = {};
  for (const s of STOCKS) {
    deltas[s.id] = pool[Math.floor(Math.random() * pool.length)];
  }
  // 최소 1종목 상승, 1종목 하락 보장
  const vals = Object.values(deltas);
  if (vals.every((v) => v > 0)) deltas.oil = -6;
  if (vals.every((v) => v < 0)) deltas.tech = 7;
  return deltas;
}

function tipText(stock, delta) {
  if (delta >= 6) return `${stock.ico} ${stock.name}: 🚀 대형 호재! 급등 예상`;
  if (delta > 0) return `${stock.ico} ${stock.name}: 📈 완만한 상승세`;
  if (delta <= -6) return `${stock.ico} ${stock.name}: 💥 악재 폭탄! 급락 경고`;
  return `${stock.ico} ${stock.name}: 📉 약세 하락 전망`;
}

function pickAiOrders(p, prices, myTips, persona) {
  const orders = { tech: 0, bio: 0, oil: 0, fin: 0 };
  let cash = p.cash;
  // 알고 있는 하락 종목 전량 매도
  for (const tip of myTips) {
    if (tip.delta < 0 && p.hold[tip.id] > 0) {
      orders[tip.id] = -p.hold[tip.id];
      cash += p.hold[tip.id] * prices[tip.id];
    }
  }
  // 알고 있는 상승 종목 중 가장 큰 상승폭에 집중 매수
  const ups = myTips.filter((t) => t.delta > 0).sort((a, b) => b.delta - a.delta);
  if (ups.length) {
    const best = ups[0];
    const unit = prices[best.id];
    const ratio = persona === 'aggressive' ? 0.9 : persona === 'cautious' ? 0.55 : 0.72;
    const buy = Math.floor((cash * ratio) / unit);
    if (buy > 0) orders[best.id] += buy;
  } else if (persona === 'bluffer' && Math.random() < 0.3) {
    const rnd = STOCKS[Math.floor(Math.random() * STOCKS.length)];
    if (cash >= prices[rnd.id]) orders[rnd.id] = 1;
  }
  return orders;
}

export function mountStormMarket(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('stormmarket');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'trade' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 5)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 40) : (prefs.timer ?? 40)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, cash, hold }
    hasBots: false,
    round: 1,
    prices: { tech: 20, bio: 20, oil: 20, fin: 20 },
    deltas: null, // host secret during 'trade'
    tipsBySeat: {}, // host secret { seat: [{ id, text, delta }] }
    myTips: [], // private tips
    orders: {}, // host secret { seat: { tech, bio, oil, fin } }
    orderSeats: [],
    draftOrders: emptyHoldings(),
    lastNews: null, // { round, deltas, prevPrices, newPrices }
    feed: [],
    winner: null,
  };

  function myP() {
    return S.participants.find((p) => p.seat === mySeat) || null;
  }

  function canTradeNow() {
    if (dead || isSpec || S.phase !== 'trade') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!(myP() && !S.orderSeats.includes(mySeat));
  }

  function draftCashAfter() {
    const me = myP();
    if (!me) return 0;
    let c = me.cash;
    for (const s of STOCKS) c -= (S.draftOrders[s.id] || 0) * S.prices[s.id];
    return c;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'trade') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!S.orders[p.seat]) {
          S.orders[p.seat] = emptyHoldings();
          if (!S.orderSeats.includes(p.seat)) S.orderSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미확정 좌석 관망 처리', 1600);
      resolveTradeRound();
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
    if (dead || S.phase !== 'trade' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(4, Math.min(8, Number(S.seatsCount) || 5));
    const seats = SEAT_ORDER.slice(0, cnt);
    if (isOnline) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const list = [];
      let bots = false;
      for (let i = 0; i < seats.length; i += 1) {
        const st = seats[i];
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, cash: 100, hold: emptyHoldings() });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, cash: 100, hold: emptyHoldings() });
        }
      }
      if (list.length < 4) {
        for (let i = list.length; i < 4; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, cash: 100, hold: emptyHoldings() });
        }
      }
      S.hasBots = bots;
      return list;
    }
    S.hasBots = true;
    return seats.map((st, idx) => ({
      seat: st,
      pid: idx === 0 ? 'local_A' : `bot_${st}`,
      name: idx === 0 ? (saved.players.me || '나') : (idx === 1 ? `AI ${personaById(S.persona).name}` : BOT_NAMES[idx]),
      isBot: idx !== 0,
      cash: 100,
      hold: emptyHoldings(),
    }));
  }

  function pushPrivTips() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (!p.isBot && S.tipsBySeat[p.seat]) {
        publishPrivate(p.seat, { gameId: 'stormmarket', round: S.round, tips: S.tipsBySeat[p.seat].map((t) => ({ id: t.id, text: t.text })) });
      }
    }
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.prices = { tech: 20, bio: 20, oil: 20, fin: 20 };
    S.lastNews = null;
    S.winner = null;
    S.feed = [`폭풍의 증권시장 개장! 각자 100G · ${S.roundsTotal}라운드 총자산 승부`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startTradeRound();
  }

  function startTradeRound() {
    S.phase = 'trade';
    S.deltas = genRoundDeltas();
    S.tipsBySeat = {};
    S.orders = {};
    S.orderSeats = [];
    S.draftOrders = emptyHoldings();

    for (let idx = 0; idx < S.participants.length; idx += 1) {
      const p = S.participants[idx];
      const s1 = STOCKS[idx % STOCKS.length];
      const s2 = STOCKS[(idx + 1 + (S.round % 3)) % STOCKS.length];
      const pair = s1.id === s2.id ? [s1, STOCKS[(idx + 1) % STOCKS.length]] : [s1, s2];
      S.tipsBySeat[p.seat] = pair.map((s) => ({ id: s.id, text: tipText(s, S.deltas[s.id]), delta: S.deltas[s.id] }));
      if (p.isBot) {
        S.orders[p.seat] = pickAiOrders(p, S.prices, S.tipsBySeat[p.seat], S.persona);
        S.orderSeats.push(p.seat);
      }
    }
    S.myTips = (S.tipsBySeat[mySeat] || []).map((t) => ({ id: t.id, text: t.text }));
    pushPrivTips();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function sanitizeOrders(p, raw) {
    const out = emptyHoldings();
    let cash = p.cash;
    // 먼저 매도 처리
    for (const s of STOCKS) {
      const req = Math.round(Number(raw?.[s.id]) || 0);
      if (req < 0) {
        const sell = Math.min(p.hold[s.id] || 0, -req);
        out[s.id] = -sell;
        cash += sell * S.prices[s.id];
      }
    }
    // 다음 매수 처리
    for (const s of STOCKS) {
      const req = Math.round(Number(raw?.[s.id]) || 0);
      if (req > 0) {
        const maxBuy = Math.floor(cash / S.prices[s.id]);
        const buy = Math.min(maxBuy, req);
        out[s.id] = buy;
        cash -= buy * S.prices[s.id];
      }
    }
    return out;
  }

  function submitOrders(seat, rawOrders) {
    if (dead || S.phase !== 'trade') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || S.orders[seat]) return false;
    const clean = sanitizeOrders(p, rawOrders);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.orderSeats = [...S.orderSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'order', orders: clean, seq });
      paint();
      return true;
    }

    S.orders[seat] = clean;
    if (!S.orderSeats.includes(seat)) S.orderSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.orders[x.seat])) {
      resolveTradeRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveTradeRound() {
    timer.stop();
    // 1) 체결
    for (const p of S.participants) {
      const ord = S.orders[p.seat] || emptyHoldings();
      for (const s of STOCKS) {
        const q = ord[s.id] || 0;
        p.hold[s.id] = Math.max(0, (p.hold[s.id] || 0) + q);
        p.cash -= q * S.prices[s.id];
      }
    }
    // 2) 시세 변동 반영
    const prevPrices = { ...S.prices };
    const newPrices = {};
    for (const s of STOCKS) {
      newPrices[s.id] = Math.max(4, prevPrices[s.id] + S.deltas[s.id]);
    }
    S.prices = newPrices;
    S.lastNews = { round: S.round, deltas: { ...S.deltas }, prevPrices, newPrices };
    S.feed.push(`R${S.round} 마감: ${STOCKS.map((s) => `${s.ico}${S.deltas[s.id] > 0 ? `+${S.deltas[s.id]}` : S.deltas[s.id]}`).join(' ')}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    if (S.round >= S.roundsTotal) {
      concludeMatch();
    } else {
      S.phase = 'reveal';
      paint();
      if (isOnline && isHost) flushPublish();
    }
  }

  function nextRound() {
    if (dead || S.phase !== 'reveal') return;
    if (isOnline && !isHost) return;
    S.round += 1;
    startTradeRound();
  }

  function concludeMatch() {
    timer.stop();
    S.phase = 'end';
    const ranked = S.participants.map((p) => ({ ...p, worth: netWorth(p, S.prices) })).sort((a, b) => b.worth - a.worth);
    const top = ranked[0].worth;
    const tops = ranked.filter((x) => x.worth === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'stormmarket',
        winner: S.winner,
        participants: ranked.map((p) => ({ ...p, score: p.worth })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = ranked.find((x) => x.seat === 'A') || ranked[0];
      const opp = ranked.find((x) => x.seat !== 'A') || ranked[0];
      addMatch({
        gameId: 'stormmarket',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.worth,
        scoreB: opp.worth,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.roundsTotal, seats: S.participants.length, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'stormmarket',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p, hold: { ...p.hold } })),
      hasBots: S.hasBots,
      round: S.round,
      prices: { ...S.prices },
      orderSeats: S.orderSeats.slice(),
      lastNews: S.lastNews,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'stormmarket' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const newRound = snap.round !== S.round || (snap.phase === 'trade' && S.phase !== 'trade');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.roundsTotal = snap.roundsTotal;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p, hold: { ...(p.hold || emptyHoldings()) } })) : [];
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.prices = snap.prices || S.prices;
    S.orderSeats = Array.isArray(snap.orderSeats) ? snap.orderSeats.slice() : [];
    S.lastNews = snap.lastNews || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (newRound) S.draftOrders = emptyHoldings();
    if (wasEnd && S.phase === 'trade') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'stormmarket',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: netWorth(p, S.prices) })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '거래를 처리할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '폭풍의 증권시장 연결 중', '호스트가 비밀 시세 뉴스를 배포하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">STORM MARKET · 4~8P</div><h1>폭풍의 증권시장</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">PRIVATE INSIDER NEWS · 4~8P STOCK TRADING</span>
            <h2>나만의 비밀 뉴스로 폭풍 장세를 선점하라</h2>
            <p>매 라운드 각 참가자에게 <b>서로 다른 2종목의 비밀 뉴스</b>가 전달됩니다.<br>현금 100G로 4종목(테크·바이오·에너지·금융)을 매매해 <b>최종 총자산 1위</b>에 오르세요!</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참가 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">거래 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">증권시장 개장</button>
        </div>
      </div>`;
      return;
    }

    const me = myP();
    const myCan = canTradeNow();
    const cashLeft = draftCashAfter();

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 장 마감 & 시세 발표`, detail: isHost ? '변동된 주가를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 장을 열 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 비밀 뉴스 확인 & 매매`, detail: `예상 잔여 현금 ${cashLeft}G · 매수/매도 조정 후 거래 확정` })
          : turnBannerHTML({ state: 'wait', label: '거래 확정 완료', detail: isSpec ? '참가자들이 주식을 매매 중입니다…' : '다른 투자자들의 거래 확정을 기다리는 중…' });

    const tipsHtml = !isSpec && S.phase === 'trade' && S.myTips.length ? `
      <div class="sp-secret">
        <span>📰 내 비밀 시세 찌라시 (나만 보임!)</span>
        ${S.myTips.map((t) => `<b>${esc(t.text)}</b>`).join('')}
      </div>` : '';

    const ranked = S.participants.map((p) => ({ ...p, worth: netWorth(p, S.prices) })).sort((a, b) => b.worth - a.worth);
    const boardHtml = `<div class="fhl-seats">
      ${ranked.map((p, i) => `
        <div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'trade' && S.orderSeats.includes(p.seat) ? 'is-done' : ''}">
          <span class="fhl-sname">${i + 1}. ${esc(p.name)}</span>
          <b>${p.worth}G</b>
          <small>현금 ${p.cash}G</small>
        </div>`).join('')}
    </div>`;

    const marketHtml = `<div class="sm-grid">
      ${STOCKS.map((s) => {
        const pr = S.prices[s.id];
        const prev = S.lastNews?.deltas?.[s.id];
        const held = me ? (me.hold[s.id] || 0) : 0;
        const d = S.draftOrders[s.id] || 0;
        return `<div class="sm-card">
          <div class="sm-top"><span>${s.ico} ${s.name}</span><b>${pr}G</b></div>
          <div class="sm-sub">
            <span>보유 ${held}주${d !== 0 ? ` (${d > 0 ? `+${d}` : d})` : ''}</span>
            ${prev != null ? `<i class="${prev > 0 ? 'is-up' : 'is-dn'}">${prev > 0 ? `▲+${prev}` : `▼${prev}`}</i>` : ''}
          </div>
          ${S.phase === 'trade' && myCan ? `<div class="sm-btns">
            <button type="button" class="btn btn-ghost btn-sm" data-ord="${s.id}:-1" ${held + d <= 0 ? 'disabled' : ''}>-1</button>
            <button type="button" class="btn btn-gold btn-sm" data-ord="${s.id}:1" ${cashLeft < pr ? 'disabled' : ''}>+1</button>
          </div>` : ''}
        </div>`;
      }).join('')}
    </div>`;

    const confirmBtn = S.phase === 'trade' ? (
      myCan
        ? `<button type="button" class="btn btn-gold btn-lg btn-block sm-go" data-act="submit-trade">거래 확정 (잔여 현금 ${cashLeft}G)</button>`
        : `<div class="ga-wait-box">${isSpec ? '참가자들이 주식을 매매 중입니다…' : '거래를 확정했습니다. 장 마감을 기다리는 중…'}</div>`
    ) : (S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-lg btn-block sm-go" data-act="next-round">다음 라운드 개장 (R${S.round + 1}/${S.roundsTotal})</button>` : '');

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위!' : `${esc(ranked[0].name)} 총자산 우승!`}</h2>
        <p>${ranked.slice(0, 4).map((p, i) => `${i + 1}위 ${esc(p.name)} ${p.worth}G`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">STORM MARKET · ${S.participants.length}P</div><h1>폭풍의 증권시장 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'trade' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">매수·매도</span>
      </div>` : ''}
      ${tipsHtml}
      ${boardHtml}
      ${resultHtml}
      ${marketHtml}
      ${confirmBtn}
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
      if (a === 'rules') { openRules('stormmarket'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('stormmarket', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit-trade' && canTradeNow()) {
        submitOrders(mySeat, S.draftOrders);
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
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const ob = e.target.closest('[data-ord]');
    if (ob && !ob.disabled && canTradeNow()) {
      const [sid, deltaStr] = ob.dataset.ord.split(':');
      const delta = Number(deltaStr) || 0;
      const me = myP();
      if (!me) return;
      const next = (S.draftOrders[sid] || 0) + delta;
      if (me.hold[sid] + next < 0) return;
      if (delta > 0 && draftCashAfter() < S.prices[sid]) return;
      S.draftOrders[sid] = next;
      sfx.tap();
      paint();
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
          pushPrivTips();
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'order' && act.seat) {
          const ok = submitOrders(act.seat, act.orders);
          if (!ok) { actSync.rejectHost(act, '거래를 확정할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'stormmarket' || dead) return;
        S.myTips = Array.isArray(priv.tips) ? priv.tips : [];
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
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
