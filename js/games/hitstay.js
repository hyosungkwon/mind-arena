/* ==========================================================================
   games/hitstay.js — HIT, STAY (데블스 플랜 S3 · 3~6인)
   · 매 라운드 목표 한계 숫자(19~24)가 공개되고, 각자 비공개 카드 1장(`priv/{seat}`) + 공개 카드 1장을 받는다.
   · 자기 차례에 🃏 HIT(1장 추가 드로우) 또는 ✋ STAY(핸드 잠금 + 추가 베팅 0/2/4칩) 선택!
   · 덱에는 1~10 숫자 카드 외에 특수 음수 카드(-1, -2)도 섞여 있어 극적인 역전이 일어난다.
   · 한계 숫자를 초과하면 즉시 💥 BUST(탈락), 버스트하지 않은 참가자 중 한계 숫자에 가장 가까운 쪽이 팟 독식!
   · 정확히 한계 숫자에 맞추면 🎯 PERFECT STAY 자동 잠금 + 보너스 2칩!
   · AI 대전 / 온라인 3~6인 실시간 (`priv/{seat}` 비공개 격리 + createActSync + flushPublish)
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

const SEAT_COUNTS = [3, 4, 5, 6];
const ROUND_OPTS = [4, 5, 6];
const CHIP_OPTS = [20, 30, 40];
const MAX_HAND_OPEN = 5; // 비공개 1장 + 공개 최대 5장 = 총 6장
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];

function buildDeck() {
  const d = [];
  for (let n = 1; n <= 10; n += 1) d.push(n, n, n, n);
  d.push(-1, -1, -2, -2);
  for (let i = d.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function fmtCard(v) {
  return v < 0 ? String(v) : String(v);
}

function sumCards(hidden, opens) {
  let s = Number(hidden) || 0;
  for (const c of (opens || [])) s += Number(c) || 0;
  return s;
}

function decideBotAction(p, total, target, openCount, persona) {
  const gap = target - total;
  if (openCount >= MAX_HAND_OPEN || gap <= 0) return { t: 'stay', bet: Math.min(4, p.chips) };
  if (gap >= 8) return { t: 'hit' };
  if (gap >= 5) {
    if (persona === 'aggressive' || Math.random() < 0.72) return { t: 'hit' };
  }
  if (gap >= 3) {
    if (persona === 'aggressive' && Math.random() < 0.55) return { t: 'hit' };
    if (persona === 'bluffer' && Math.random() < 0.38) return { t: 'hit' };
  }
  // Stay + 베팅 규모 결정
  let bet = 0;
  if (gap <= 2 && p.chips >= 4) bet = 4;
  else if (gap <= 4 && p.chips >= 2) bet = 2;
  else if (persona === 'bluffer' && p.chips >= 2 && Math.random() < 0.35) bet = 2;
  return { t: 'stay', bet: Math.min(bet, p.chips) };
}

export function mountHitStay(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('hitstay');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  let botTimer = null;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'reveal' | 'end'
    seatsCount: Math.max(3, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 5,
    startChips: Number(isOnline ? netSet.chips : prefs.chips) || 30,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 25,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, chips, openCards, status:'active'|'stay'|'bust'|'perfect', roundBet }
    hasBots: false,
    round: 1,
    target: 21,
    pot: 0,
    carryPot: 0,
    deck: [], // 호스트 전용
    hiddenCards: {}, // 호스트 전용 비밀 카드 (play 중 stateB 미전송!)
    myPriv: null, // 게스트 전용 { gameId, round, hiddenCard }
    turnIdx: 0,
    lastLog: '',
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, chips: 0, openCards: [], status: 'stay', roundBet: 0 };
  }
  function curPlayer() {
    return S.participants[S.turnIdx] || null;
  }

  function pushPrivateCards() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (!p.isBot && p.seat !== 'A' && S.hiddenCards[p.seat] != null) {
        publishPrivate(p.seat, { gameId: 'hitstay', round: S.round, hiddenCard: S.hiddenCards[p.seat] });
      }
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      const cur = curPlayer();
      if (!cur || cur.isBot || cur.status !== 'active') return;
      toast(`${cur.name} 시간 초과 · 자동 STAY`, 1300);
      handleStay(cur.seat, 0);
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
    if (dead || S.phase !== 'play' || !S.timerSec || modalPaused) { timer.stop(); return; }
    const cur = curPlayer();
    if (!cur || cur.isBot || cur.status !== 'active') { timer.stop(); return; }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'play') timer.resume();
  }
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
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, chips: S.startChips, openCards: [], status: 'active', roundBet: 0 });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, chips: S.startChips, openCards: [], status: 'active', roundBet: 0 }); }
      }
      while (list.length < 3) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, chips: S.startChips, openCards: [], status: 'active', roundBet: 0 });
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
      openCards: [],
      status: 'active',
      roundBet: 0,
    }));
    S.hasBots = true;
  }

  function startMatch() {
    clearTimeout(botTimer);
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
    clearTimeout(botTimer);
    S.deck = buildDeck();
    S.target = 19 + Math.floor(Math.random() * 6); // 19~24
    S.hiddenCards = {};
    S.lastReveal = null;

    let roundPot = S.carryPot;
    S.carryPot = 0;
    for (const p of S.participants) {
      const ante = Math.min(2, p.chips);
      p.chips -= ante;
      roundPot += ante;
      p.roundBet = ante;
      // 비공개 카드는 1~10 범위에서 뽑기 (초반 음수 혼란 방지)
      const hIdx = S.deck.findIndex((c) => c > 0);
      const hCard = hIdx >= 0 ? S.deck.splice(hIdx, 1)[0] : 5;
      S.hiddenCards[p.seat] = hCard;
      p.openCards = [S.deck.pop()];
      p.status = 'active';
    }
    S.pot = roundPot;
    S.phase = 'play';
    S.turnIdx = (S.round - 1) % S.participants.length;
    S.lastLog = `R${S.round} 시작 · 목표 한계 ${S.target} · 팟 ${S.pot}칩`;

    pushPrivateCards();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleBotIfNeeded();
  }

  function advanceTurnOrFinish() {
    const activeIndices = [];
    S.participants.forEach((p, idx) => {
      if (p.status === 'active') activeIndices.push(idx);
    });
    if (!activeIndices.length) {
      resolveRound();
      return;
    }
    for (let step = 1; step <= S.participants.length; step += 1) {
      const nxt = (S.turnIdx + step) % S.participants.length;
      if (S.participants[nxt].status === 'active') {
        S.turnIdx = nxt;
        break;
      }
    }
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleBotIfNeeded();
  }

  function scheduleBotIfNeeded() {
    clearTimeout(botTimer);
    if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
    const cur = curPlayer();
    if (!cur || !cur.isBot || cur.status !== 'active') return;
    botTimer = setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const tot = sumCards(S.hiddenCards[cur.seat], cur.openCards);
      const act = decideBotAction(cur, tot, S.target, cur.openCards.length, S.persona);
      if (act.t === 'hit') handleHit(cur.seat);
      else handleStay(cur.seat, act.bet);
    }, isOnline ? 320 : 450);
  }

  function handleHit(seat) {
    if (dead || S.phase !== 'play') return false;
    const cur = curPlayer();
    if (!cur || cur.seat !== seat || cur.status !== 'active') return false;
    if (cur.openCards.length >= MAX_HAND_OPEN) return handleStay(seat, 0);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      sfx.place();
      sendAction({ t: 'hit', seq: actSync.nextSeq() });
      paint();
      return true;
    }

    if (!S.deck.length) S.deck = buildDeck();
    const card = S.deck.pop();
    cur.openCards.push(card);
    const total = sumCards(S.hiddenCards[cur.seat], cur.openCards);

    if (total > S.target) {
      cur.status = 'bust';
      S.lastLog = `💥 ${cur.name} HIT(${fmtCard(card)}) → 합 ${total} (한계 ${S.target} 초과 BUST!)`;
      sfx.error();
    } else if (total === S.target) {
      cur.status = 'perfect';
      S.lastLog = `🎯 ${cur.name} HIT(${fmtCard(card)}) → 정확히 ${S.target} PERFECT STAY!`;
      sfx.point();
    } else {
      S.lastLog = `🃏 ${cur.name} HIT → 공개 카드 [${fmtCard(card)}] 획득`;
      sfx.place();
    }
    advanceTurnOrFinish();
    return true;
  }

  function handleStay(seat, extraBetRaw) {
    if (dead || S.phase !== 'play') return false;
    const cur = curPlayer();
    if (!cur || cur.seat !== seat || cur.status !== 'active') return false;
    const extraBet = Math.max(0, Math.min(4, Number(extraBetRaw) || 0));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      sfx.chip();
      sendAction({ t: 'stay', bet: extraBet, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    const pay = Math.min(extraBet, cur.chips);
    cur.chips -= pay;
    cur.roundBet += pay;
    S.pot += pay;
    cur.status = 'stay';
    S.lastLog = `✋ ${cur.name} STAY 확정${pay > 0 ? ` (+${pay}칩 추가 베팅)` : ''}`;
    sfx.chip();
    advanceTurnOrFinish();
    return true;
  }

  function resolveRound() {
    clearTimeout(botTimer);
    timer.stop();

    const entries = S.participants.map((p) => {
      const hidden = S.hiddenCards[p.seat];
      const total = sumCards(hidden, p.openCards);
      const busted = total > S.target;
      return {
        seat: p.seat,
        name: p.name,
        hidden,
        openCards: p.openCards.slice(),
        total,
        busted,
        perfect: total === S.target,
        roundBet: p.roundBet,
        wonChips: 0,
      };
    });

    const alive = entries.filter((e) => !e.busted);
    let headline = '';
    let roundWinners = [];

    if (!alive.length) {
      S.carryPot = S.pot;
      headline = `💥 전원 BUST! 팟 ${S.pot}칩이 다음 라운드로 이월됩니다.`;
      sfx.draw();
    } else {
      const bestTotal = Math.max(...alive.map((e) => e.total));
      const tops = alive.filter((e) => e.total === bestTotal);
      roundWinners = tops.map((e) => e.seat);
      const each = Math.floor(S.pot / tops.length);
      const rem = S.pot - each * tops.length;
      S.carryPot = rem;
      for (const t of tops) {
        const bonus = t.perfect ? 2 : 0;
        const gain = each + bonus;
        t.wonChips = gain;
        const pl = pOf(t.seat);
        pl.chips += gain;
      }
      const wNames = tops.map((t) => t.name).join(' · ');
      headline = bestTotal === S.target
        ? `🎯 PERFECT ${S.target}! ${wNames} 팟 +${each}칩 (+2 보너스) 획득!`
        : `🏆 한계 ${S.target} 근접(합 ${bestTotal}) · ${wNames} 팟 +${each}칩 획득!`;
      sfx.point();
    }

    S.lastReveal = {
      round: S.round,
      target: S.target,
      pot: S.pot,
      carryPot: S.carryPot,
      headline,
      roundWinners,
      entries,
    };

    const solvent = S.participants.filter((p) => p.chips > 0);
    if (S.round >= S.roundsTotal || solvent.length <= 1) {
      const topChips = Math.max(...S.participants.map((p) => p.chips));
      S.winners = S.participants.filter((p) => p.chips === topChips).map((p) => p.seat);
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
          gameId: 'hitstay',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.roundsTotal, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => p.chips));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'hitstay',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.chips,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    return {
      gameId: 'hitstay',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      target: S.target,
      pot: S.pot,
      carryPot: S.carryPot,
      participants: S.participants,
      hasBots: S.hasBots,
      turnIdx: S.turnIdx,
      lastLog: S.lastLog,
      lastReveal: S.phase === 'play' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'hitstay' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'play';
    S.roundsTotal = snap.roundsTotal || 5;
    S.round = snap.round || 1;
    S.target = snap.target || 21;
    S.pot = Number(snap.pot) || 0;
    S.carryPot = Number(snap.carryPot) || 0;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.turnIdx = Number(snap.turnIdx) || 0;
    S.lastLog = snap.lastLog || '';
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'hitstay',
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

  function myHiddenCard() {
    if (!isOnline || isHost) return S.hiddenCards[mySeat];
    return S.myPriv && S.myPriv.round === S.round ? S.myPriv.hiddenCard : null;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, 'HIT, STAY 연결 중', '호스트가 목표 한계 숫자와 카드를 분배하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">HIT, STAY · 3~6P</div><h1>HIT, STAY</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">LIMIT NUMBER CARD BETTING</span>
            <h2>한계 숫자 직전까지, 멈출 것인가 더 뽑을 것인가</h2>
            <p>비공개 카드 1장과 공개 카드를 합해 목표 한계 숫자(19~24)에 가장 가깝게 맞추세요! 초과하면 즉시 BUST, 덱에는 역전 음수(-1·-2) 카드도 숨어 있습니다.</p>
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

    const isPlay = S.phase === 'play';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const cur = curPlayer();
    const me = pOf(mySeat);
    const myTurn = isPlay && cur && cur.seat === mySeat && me.status === 'active' && !actSync.isLocked();
    const myHid = myHiddenCard();
    const myTot = myHid != null ? sumCards(myHid, me.openCards) : null;
    const rev = S.lastReveal;
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">HIT, STAY · R${S.round}/${S.roundsTotal}</div><h1>HIT, STAY</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', label: '내 선택 차례', detail: '카드를 1장 더 뽑거나(HIT), 핸드를 잠그고 베팅(STAY)하세요' }
        : { state: 'wait', label: isRev ? '쇼다운 결과' : `${cur ? esc(cur.name) : ''} 고민 중`, detail: S.lastLog || `목표 한계 ${S.target}` })}

      ${isPlay && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">한계 ${S.target}</span>
      </div>` : ''}

      <div class="hs-hero">
        <div class="hs-metric"><span>목표 한계</span><b>≤ ${S.target}</b></div>
        <div class="hs-metric"><span>현재 팟</span><b>🪙 ${S.pot}</b></div>
        <div class="hs-metric"><span>내 합계</span><b class="${myTot != null && myTot > S.target ? 'is-bust' : ''}">${myTot != null ? myTot : '?'}</b></div>
      </div>

      <div class="hs-table">
        ${S.participants.map((p) => {
          const isMe = p.seat === mySeat;
          const revEntry = rev && rev.entries ? rev.entries.find((e) => e.seat === p.seat) : null;
          const hidVal = revEntry ? revEntry.hidden : (isMe ? myHid : null);
          const showSum = revEntry ? revEntry.total : (isMe && myTot != null ? myTot : null);
          const openSum = sumCards(0, p.openCards);
          const stLabel = p.status === 'bust' ? '💥 BUST'
            : (p.status === 'perfect' ? '🎯 PERFECT'
              : (p.status === 'stay' ? '✋ STAY' : (isPlay && cur && cur.seat === p.seat ? '▶ 차례' : '대기')));
          return `<div class="hs-row ${isMe ? 'is-me' : ''} ${isPlay && cur && cur.seat === p.seat ? 'is-turn' : ''} ${p.status === 'bust' ? 'is-bust' : ''} ${rev && rev.roundWinners && rev.roundWinners.includes(p.seat) ? 'is-win' : ''}">
            <div class="hs-r-top">
              <span class="hs-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="hs-st">${stLabel}</span>
              <span class="soc-coin">🪙 ${p.chips}</span>
            </div>
            <div class="hs-cards">
              <span class="hs-card ${hidVal != null ? 'is-hid-open' : 'is-hid'}">${hidVal != null ? fmtCard(hidVal) : '?'}</span>
              ${(p.openCards || []).map((c) => `<span class="hs-card ${c < 0 ? 'is-neg' : ''}">${fmtCard(c)}</span>`).join('')}
              <span class="hs-sum">${showSum != null ? `합 ${showSum}` : `공개 ${openSum}+?`}</span>
            </div>
          </div>`;
        }).join('')}
      </div>

      ${myTurn ? `<div class="hs-actions">
        <button type="button" class="btn btn-gold btn-lg hs-hit-btn" data-hs="hit" ${me.openCards.length >= MAX_HAND_OPEN ? 'disabled' : ''}>🃏 HIT (+1장)</button>
        <div class="hs-stay-row">
          <button type="button" class="btn btn-ghost" data-hs="stay:0">✋ STAY (+0)</button>
          <button type="button" class="btn btn-ghost" data-hs="stay:2" ${me.chips < 2 ? 'disabled' : ''}>✋ STAY (+2칩)</button>
          <button type="button" class="btn btn-ghost" data-hs="stay:4" ${me.chips < 4 ? 'disabled' : ''}>✋ STAY (+4칩)</button>
        </div>
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        ${rev.carryPot > 0 ? `<p class="rc-note" style="margin:4px 0 0;text-align:center">잔여 ${rev.carryPot}칩 다음 라운드 이월</p>` : ''}
      </div>` : ''}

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
      if (a === 'rules') { openRules('hitstay'); return; }
      if (a === 'setup') { clearTimeout(botTimer); timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('hitstay', { seats: S.seatsCount, rounds: S.roundsTotal, chips: S.startChips, timer: S.timerSec });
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
    const hsBtn = e.target.closest('[data-hs]');
    if (hsBtn && !hsBtn.disabled && S.phase === 'play') {
      const val = hsBtn.dataset.hs;
      if (val === 'hit') handleHit(mySeat);
      else if (val.startsWith('stay:')) handleStay(mySeat, Number(val.split(':')[1]) || 0);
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
        if (act.t === 'hit' && act.seat) ok = handleHit(act.seat);
        else if (act.t === 'stay' && act.seat) ok = handleStay(act.seat, act.bet);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'hitstay' || dead) return;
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
      clearTimeout(botTimer);
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
