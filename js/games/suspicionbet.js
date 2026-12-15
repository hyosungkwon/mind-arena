/* ==========================================================================
   games/suspicionbet.js — 의심 베팅 (SUSPICION BET · 데블스 플랜 S2 · 2~6인)
   · lovewins.js의 9단계 가위·바위·보·러브 족보표(CARD_META·HAND_RANKS·evaluateHand·rpsCompare) 재사용
   · 공용 카드 2장 공개 + 각자 비공개 손패 2장(`priv/{seat}` 격리 · 타 좌석 손패 절대 미포함)
   · 3페이즈: ① 베팅 라운드(체크/콜/레이즈/다이) → ② 족보 선언(거짓 가능) → ③ 쇼다운
   · 판정: 선언과 실제 족보가 일치(정직)하면 선언 우선 승, 거짓이면 상대 승 + 벌칙 칩 1!
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick, botBluff } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';
import { CARD_META, HAND_RANKS, evaluateHand, rpsCompare } from './lovewins.js';

const SEAT_COUNTS = [2, 3, 4, 5, 6];
const ROUND_OPTS = [4, 5, 6];
const CHIP_OPTS = [20, 30, 40];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];
const RAISE_STEP = 2;
const MAX_RAISES_PER_ROUND = 2;
const BLUFF_PENALTY = 1;

const RANK_MAP = Object.fromEntries(HAND_RANKS.map((h) => [h.rank, h]));

function buildSuspicionDeck() {
  const deck = [
    ...Array(14).fill('S'),
    ...Array(12).fill('R'),
    ...Array(12).fill('P'),
    ...Array(8).fill('L'),
  ];
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** 두 평가 결과(a, b) 비교: >0 a승, <0 b승, 0 무승부 */
function compareEvals(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.rank === 4 && a.pairs && b.pairs) {
    const diffA = a.pairs.find((s) => !b.pairs.includes(s));
    const diffB = b.pairs.find((s) => !a.pairs.includes(s));
    if (diffA && diffB) return rpsCompare(diffA, diffB);
    return 0;
  }
  if (a.keySym && b.keySym) return rpsCompare(a.keySym, b.keySym);
  return 0;
}

/** AI 베팅: 팟 오즈 + 족보 강도 + 성향 */
function pickBotBet(p, hand, board, currentBet, myRoundBet, pot, raisesUsed, persona, level) {
  const toCall = Math.max(0, currentBet - myRoundBet);
  const canRaise = raisesUsed < MAX_RAISES_PER_ROUND && p.chips >= toCall + RAISE_STEP;
  const h = heuristicBet(p, hand, board, currentBet, myRoundBet, pot, raisesUsed, persona);
  if (toCall > 0 && p.chips <= 0) return h;
  /* 기존 휴리스틱 결정을 최선 후보로, 난이도 계층이 잡음·실수율만 얹는다(합법 액션만 후보) */
  const legal = toCall === 0 ? ['check'] : ['call', 'fold'];
  if (canRaise) legal.push('raise');
  if (!legal.includes(h)) return h;
  return botPick(legal, (a) => (a === h ? 10 : 1), { level, persona });
}

function heuristicBet(p, hand, board, currentBet, myRoundBet, pot, raisesUsed, persona) {
  const ev = evaluateHand([...board, ...hand]);
  const toCall = Math.max(0, currentBet - myRoundBet);
  const potOdds = toCall > 0 ? toCall / Math.max(1, pot + toCall) : 0;
  const strength = ev.rank / 9; // 0.11 ~ 1.0
  const canRaise = raisesUsed < MAX_RAISES_PER_ROUND && p.chips >= toCall + RAISE_STEP;

  if (toCall === 0) {
    if (canRaise && (ev.rank >= 5 || (persona === 'aggressive' && ev.rank >= 3 && Math.random() < 0.45) || (persona === 'bluffer' && Math.random() < 0.35))) {
      return 'raise';
    }
    return 'check';
  }
  if (p.chips <= 0) return 'call';
  if (canRaise && ev.rank >= 6 && Math.random() < 0.55) return 'raise';
  const bluffCall = persona === 'bluffer' ? 0.35 : persona === 'aggressive' ? 0.2 : 0.08;
  if (strength + 0.12 >= potOdds || Math.random() < bluffCall) return 'call';
  return 'fold';
}

/** AI 족보 선언: 난이도/성향별 블러프 빈도 (신중 10% · 공격 25% · 블러핑 40%) */
function pickBotDeclare(hand, board, persona, level) {
  const ev = evaluateHand([...board, ...hand]);
  const bluffRate = persona === 'bluffer' ? 0.40 : persona === 'aggressive' ? 0.25 : 0.10;
  /* 성향은 이미 bluffRate에 반영돼 있으므로 난이도 보정(bluffBias)만 더한다 — normal은 기존과 동일 */
  if (botBluff({ level, base: bluffRate })) {
    const higher = HAND_RANKS.filter((h) => h.rank > ev.rank);
    const pool = higher.length ? higher : HAND_RANKS.filter((h) => h.rank !== ev.rank);
    return pool[Math.floor(Math.random() * pool.length)].rank;
  }
  return ev.rank;
}

export function mountSuspicionBet(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('suspicionbet');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let aiTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'bet' | 'declare' | 'showdown' | 'end'
    seatsCount: Math.max(2, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 5,
    startChips: Number(isOnline ? netSet.chips : prefs.chips) || 30,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    participants: [], // { seat, pid, name, isBot, chips, honestWins }
    hasBots: false,
    round: 1,
    board: [],
    pot: 0,
    carryPot: 0,
    currentBet: 0,
    raisesUsed: 0,
    roundBets: {},
    folded: {},
    actedInBet: {},
    turnIdx: 0,
    hands: {}, // 호스트 전용 비공개 손패 2장 (`priv/{seat}` 격리!)
    declares: {}, // 호스트 전용 비공개 족보 선언 (showdown 때만 공개)
    declaredSeats: [],
    myPriv: null, // 게스트 전용 { gameId, round, cards }
    draftRank: null, // 로컬 UI 선택 선언 족보 rank
    betLog: [],
    lastShowdown: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, chips: 0, honestWins: 0 };
  }

  function myCards() {
    if (!isOnline || isHost) return S.hands[mySeat] || [];
    return (S.myPriv && S.myPriv.round === S.round && Array.isArray(S.myPriv.cards)) ? S.myPriv.cards : [];
  }

  function aliveParticipants() {
    return S.participants.filter((p) => !S.folded[p.seat]);
  }

  function currentBetP() {
    return S.participants[S.turnIdx] || null;
  }

  function pushPrivateHands(targetSeat = null) {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (p.isBot || p.seat === 'A' || !S.hands[p.seat]) continue;
      if (targetSeat && p.seat !== targetSeat) continue;
      publishPrivate(p.seat, { gameId: 'suspicionbet', round: S.round, cards: S.hands[p.seat] });
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (isOnline && !isHost)) return;
      if (S.phase === 'bet') {
        const cur = currentBetP();
        if (!cur || cur.isBot) return;
        const toCall = Math.max(0, S.currentBet - (S.roundBets[cur.seat] || 0));
        toast(`${cur.name} 시간 초과 · 자동 ${toCall === 0 ? '체크' : '콜'}`, 1300);
        handleBetAction(cur.seat, toCall === 0 ? 'check' : 'call');
      } else if (S.phase === 'declare') {
        aliveParticipants().filter((p) => !p.isBot && !S.declares[p.seat]).forEach((p) => {
          const ev = evaluateHand([...S.board, ...(S.hands[p.seat] || [])]);
          S.declares[p.seat] = ev.rank;
          if (!S.declaredSeats.includes(p.seat)) S.declaredSeats.push(p.seat);
        });
        toast('시간 초과 · 미선언 참가자 정직 선언 처리', 1300);
        resolveShowdown();
      }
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
    if (dead || !S.timerSec || modalPaused || (isOnline && !isHost)) { timer.stop(); return; }
    if (S.phase === 'bet' && currentBetP() && !currentBetP().isBot) {
      timer.start(S.timerSec);
      paintTimerBar();
      return;
    }
    if (S.phase === 'declare') {
      timer.start(S.timerSec);
      paintTimerBar();
      return;
    }
    timer.stop();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'bet' || S.phase === 'declare') timer.resume();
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
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, chips: S.startChips, honestWins: 0 });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, chips: S.startChips, honestWins: 0 }); }
      }
      while (list.length < 2) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, chips: S.startChips, honestWins: 0 });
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
      honestWins: 0,
    }));
    S.hasBots = true;
  }

  function startMatch() {
    timer.stop();
    clearTimeout(aiTimer);
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    S.recorded = false;
    buildParticipants();
    S.round = 1;
    S.carryPot = 0;
    S.winner = null;
    S.winners = [];
    S.lastShowdown = null;
    beginRound();
  }

  function beginRound() {
    clearTimeout(aiTimer);
    const deck = buildSuspicionDeck();
    S.board = [deck.pop(), deck.pop()];
    S.hands = {};
    S.declares = {};
    S.declaredSeats = [];
    S.roundBets = {};
    S.folded = {};
    S.actedInBet = {};
    S.betLog = [];
    S.lastShowdown = null;
    S.currentBet = 0;
    S.raisesUsed = 0;
    S.draftRank = null;

    let pot = S.carryPot;
    S.carryPot = 0;
    for (const p of S.participants) {
      S.hands[p.seat] = [deck.pop(), deck.pop()];
      S.roundBets[p.seat] = 0;
      if (p.chips <= 0) {
        S.folded[p.seat] = true;
      } else {
        const ante = Math.min(1, p.chips);
        p.chips -= ante;
        pot += ante;
      }
    }
    S.pot = pot;
    S.phase = 'bet';
    S.turnIdx = (S.round - 1) % S.participants.length;
    if (S.folded[S.participants[S.turnIdx].seat]) {
      const firstAlive = S.participants.findIndex((p) => !S.folded[p.seat]);
      S.turnIdx = firstAlive >= 0 ? firstAlive : 0;
    }

    pushPrivateHands();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    maybeScheduleBotBet();
  }

  function advanceBetTurn() {
    const alive = aliveParticipants();
    if (alive.length <= 1) {
      // 1명만 생존 → 즉시 팟 독식
      resolveWalkover(alive[0] || S.participants[0]);
      return;
    }
    const bettingDone = alive.every((p) => (
      S.actedInBet[p.seat] && ((S.roundBets[p.seat] || 0) >= S.currentBet || p.chips <= 0)
    ));
    if (bettingDone) {
      enterDeclarePhase();
      return;
    }

    for (let step = 1; step <= S.participants.length; step += 1) {
      const idx = (S.turnIdx + step) % S.participants.length;
      const cand = S.participants[idx];
      if (!S.folded[cand.seat]) {
        S.turnIdx = idx;
        break;
      }
    }
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    maybeScheduleBotBet();
  }

  function handleBetAction(seat, action) {
    if (dead || S.phase !== 'bet') return false;
    const cur = currentBetP();
    if (!cur || cur.seat !== seat || S.folded[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      sfx.tap();
      sendAction({ t: 'bet', bet: action, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    const myBet = S.roundBets[seat] || 0;
    const toCall = Math.max(0, S.currentBet - myBet);

    if (action === 'fold') {
      S.folded[seat] = true;
      S.actedInBet[seat] = true;
      S.betLog.push(`${cur.name} 다이(포기)`);
      sfx.tap();
    } else if (action === 'raise' && S.raisesUsed < MAX_RAISES_PER_ROUND && cur.chips >= toCall + RAISE_STEP) {
      const pay = toCall + RAISE_STEP;
      cur.chips -= pay;
      S.roundBets[seat] = myBet + pay;
      S.currentBet = S.roundBets[seat];
      S.pot += pay;
      S.raisesUsed += 1;
      S.actedInBet = { [seat]: true };
      S.betLog.push(`${cur.name} 레이즈 (+${pay}칩 → ${S.currentBet})`);
      sfx.place();
    } else if (toCall === 0) {
      S.actedInBet[seat] = true;
      S.betLog.push(`${cur.name} 체크`);
      sfx.tap();
    } else {
      const pay = Math.min(cur.chips, toCall);
      cur.chips -= pay;
      S.roundBets[seat] = myBet + pay;
      S.pot += pay;
      S.actedInBet[seat] = true;
      S.betLog.push(`${cur.name} 콜 (${pay}칩)`);
      sfx.place();
    }

    advanceBetTurn();
    return true;
  }

  function maybeScheduleBotBet() {
    clearTimeout(aiTimer);
    if (dead || S.phase !== 'bet' || (isOnline && !isHost)) return;
    const cur = currentBetP();
    if (!cur || !cur.isBot) return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'bet') return;
      const act = pickBotBet(
        cur, S.hands[cur.seat], S.board,
        S.currentBet, S.roundBets[cur.seat] || 0,
        S.pot, S.raisesUsed, S.persona, S.botLevel,
      );
      handleBetAction(cur.seat, act);
    }, 460);
  }

  function enterDeclarePhase() {
    clearTimeout(aiTimer);
    S.phase = 'declare';
    S.declares = {};
    S.declaredSeats = [];
    for (const p of aliveParticipants()) {
      if (p.isBot) {
        S.declares[p.seat] = pickBotDeclare(S.hands[p.seat], S.board, S.persona, S.botLevel);
        S.declaredSeats.push(p.seat);
      }
    }
    sfx.deal();
    if (aliveParticipants().every((p) => !!S.declares[p.seat])) {
      resolveShowdown();
      return;
    }
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitDeclare(seat, rawRank) {
    if (dead || S.phase !== 'declare') return false;
    const rank = Number(rawRank);
    if (!RANK_MAP[rank]) return false;
    if (S.folded[seat] || S.declares[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.declaredSeats = [...new Set([...S.declaredSeats, mySeat])];
      sfx.place();
      sendAction({ t: 'declare', rank, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.declares[seat] = rank;
    if (!S.declaredSeats.includes(seat)) S.declaredSeats.push(seat);
    sfx.place();

    if (aliveParticipants().every((p) => !!S.declares[p.seat])) {
      resolveShowdown();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveWalkover(sole) {
    timer.stop();
    clearTimeout(aiTimer);
    sole.chips += S.pot;
    S.lastShowdown = {
      round: S.round,
      walkover: true,
      pot: S.pot,
      headline: `${sole.name}님 단독 생존 · ${S.pot}칩 획득!`,
      rows: S.participants.map((p) => ({
        seat: p.seat,
        name: p.name,
        folded: !!S.folded[p.seat],
        cards: p.seat === sole.seat ? S.hands[p.seat] : null,
        actualName: p.seat === sole.seat ? evaluateHand([...S.board, ...S.hands[p.seat]]).name : '다이',
        declaredName: '—',
        honest: null,
        penalty: 0,
        won: p.seat === sole.seat,
      })),
    };
    sfx.point();
    finishRoundOrMatch();
  }

  function resolveShowdown() {
    timer.stop();
    clearTimeout(aiTimer);
    const alive = aliveParticipants();
    let totalPot = S.pot;

    const evaluated = alive.map((p) => {
      const cards = S.hands[p.seat];
      const ev = evaluateHand([...S.board, ...cards]);
      const declRank = S.declares[p.seat] || ev.rank;
      const honest = declRank === ev.rank;
      let penalty = 0;
      if (!honest) {
        penalty = Math.min(BLUFF_PENALTY, p.chips);
        p.chips -= penalty;
        totalPot += penalty;
      }
      return { p, cards, ev, declRank, honest, penalty };
    });

    const honestList = evaluated.filter((x) => x.honest);
    const pool = honestList.length ? honestList : evaluated;
    let bestGroup = [pool[0]];
    for (let i = 1; i < pool.length; i += 1) {
      const cmp = compareEvals(pool[i].ev, bestGroup[0].ev);
      if (cmp > 0) bestGroup = [pool[i]];
      else if (cmp === 0) bestGroup.push(pool[i]);
    }

    const share = Math.floor(totalPot / bestGroup.length);
    const rem = totalPot - share * bestGroup.length;
    bestGroup.forEach((w, idx) => {
      w.p.chips += share + (idx === 0 ? rem : 0);
      if (w.honest) w.p.honestWins += 1;
    });

    const winSeatSet = new Set(bestGroup.map((w) => w.p.seat));
    const liars = evaluated.filter((x) => !x.honest);
    const winNames = bestGroup.map((w) => w.p.name).join(' · ');
    let headline = '';
    if (honestList.length && liars.length) {
      headline = `🎭 거짓 선언 적발(−1칩)! 정직 선언 ${winNames}님 ${totalPot}칩 획득!`;
    } else if (!honestList.length) {
      headline = `💥 전원 거짓 선언(각 −1칩)! 실제 최고 족보 ${winNames}님 ${totalPot}칩 획득!`;
    } else {
      headline = `✅ 전원 정직 선언 · ${winNames}님(${bestGroup[0].ev.name}) ${totalPot}칩 획득!`;
    }

    S.lastShowdown = {
      round: S.round,
      walkover: false,
      pot: totalPot,
      headline,
      rows: S.participants.map((p) => {
        const entry = evaluated.find((x) => x.p.seat === p.seat);
        if (!entry) {
          return { seat: p.seat, name: p.name, folded: true, cards: null, actualName: '다이', declaredName: '—', honest: null, penalty: 0, won: false };
        }
        return {
          seat: p.seat,
          name: p.name,
          folded: false,
          cards: entry.cards,
          actualName: entry.ev.name,
          declaredName: RANK_MAP[entry.declRank]?.name || `${entry.declRank}`,
          honest: entry.honest,
          penalty: entry.penalty,
          won: winSeatSet.has(p.seat),
        };
      }),
    };

    if (winSeatSet.has(mySeat)) sfx.point();
    else sfx.draw();
    finishRoundOrMatch();
  }

  function finishRoundOrMatch() {
    const withChips = S.participants.filter((p) => p.chips > 0);
    if (S.round >= S.roundsTotal || withChips.length <= 1) {
      const sorted = S.participants.slice().sort((a, b) => (b.chips - a.chips) || (b.honestWins - a.honestWins));
      const top = sorted[0];
      S.winners = sorted.filter((x) => x.chips === top.chips && x.honestWins === top.honestWins).map((x) => x.seat);
      S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
      S.phase = 'end';
      recordEnd();
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'showdown';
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
          gameId: 'suspicionbet',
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
    const bestOther = others.length ? Math.max(...others.map((p) => p.chips)) : 0;
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'suspicionbet',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.chips,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    // 마스킹 엄수: bet·declare 중에는 hands·declares 절대 미포함!
    return {
      gameId: 'suspicionbet',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      board: S.board,
      pot: S.pot,
      currentBet: S.currentBet,
      raisesUsed: S.raisesUsed,
      roundBets: S.roundBets,
      folded: S.folded,
      turnIdx: S.turnIdx,
      participants: S.participants,
      hasBots: S.hasBots,
      declaredSeats: S.declaredSeats,
      betLog: S.betLog.slice(-4),
      lastShowdown: (S.phase === 'showdown' || S.phase === 'end') ? S.lastShowdown : null,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'suspicionbet' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'bet';
    S.roundsTotal = snap.roundsTotal || 5;
    S.round = snap.round || 1;
    S.board = Array.isArray(snap.board) ? snap.board : [];
    S.pot = snap.pot || 0;
    S.currentBet = snap.currentBet || 0;
    S.raisesUsed = snap.raisesUsed || 0;
    S.roundBets = snap.roundBets || {};
    S.folded = snap.folded || {};
    S.turnIdx = snap.turnIdx || 0;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.declaredSeats = Array.isArray(snap.declaredSeats) ? snap.declaredSeats : [];
    S.betLog = Array.isArray(snap.betLog) ? snap.betLog : [];
    S.lastShowdown = snap.lastShowdown || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'bet') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'suspicionbet',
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

  function renderMiniCard(code) {
    const m = CARD_META[code];
    if (!m) return '<span class="sb-card">?</span>';
    return `<span class="sb-card ${m.cls}"><i>${m.ico}</i><b>${esc(m.name)}</b></span>`;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '의심 베팅 연결 중', '호스트가 비공개 패를 배분하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">SUSPICION BET · 2~6P</div><h1>의심 베팅</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <h2>정직하게 승부할 것인가, 거짓 선언으로 흔들 것인가</h2>
            <p>공용 2장 + 내 비밀 손패 2장으로 가위·바위·보·러브 9단계 족보를 만듭니다. 베팅 뒤 족보를 선언(거짓 가능)하고 쇼다운! 정직한 선언은 우선 승리하며, 거짓이 들통나면 패배 + 벌칙 칩 1을 잃습니다.</p>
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
          <div class="rs-block"><div class="rs-label">AI 성향 (블러프 빈도)</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 난이도</div>
            <div class="seg">${BOT_LEVELS.map((l) => `<button type="button" data-botlevel="${l.id}" class="${S.botLevel === l.id ? 'is-active gold' : ''}" title="${esc(l.desc)}">${l.icon} ${esc(l.label)}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const isBet = S.phase === 'bet';
    const isDecl = S.phase === 'declare';
    const isShow = S.phase === 'showdown';
    const isEnd = S.phase === 'end';
    const me = pOf(mySeat);
    const cards = myCards();
    const myEval = cards.length === 2 && S.board.length === 2 ? evaluateHand([...S.board, ...cards]) : null;
    if (isDecl && S.draftRank == null && myEval) S.draftRank = myEval.rank;

    const cur = currentBetP();
    const myBetTurn = isBet && cur && cur.seat === mySeat && !S.folded[mySeat] && !actSync.isLocked();
    const toCall = Math.max(0, S.currentBet - (S.roundBets[mySeat] || 0));
    const canRaise = myBetTurn && S.raisesUsed < MAX_RAISES_PER_ROUND && me.chips >= toCall + RAISE_STEP;
    const myDeclDone = isDecl && (S.folded[mySeat] || S.declaredSeats.includes(mySeat));
    const canDecl = isDecl && !myDeclDone && !actSync.isLocked();
    const show = S.lastShowdown;
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    const bannerInfo = isBet
      ? (myBetTurn
        ? { state: 'mine', label: '베팅 차례', detail: toCall > 0 ? `콜(${Math.min(me.chips, toCall)}칩) · 레이즈 · 다이 중 선택하세요` : '체크 · 레이즈(+2칩) · 다이 중 선택하세요' }
        : { state: 'opp', label: '상대 베팅', detail: `${cur ? cur.name : ''}님이 베팅을 고민하는 중…` })
      : isDecl
        ? (canDecl
          ? { state: 'mine', label: '족보 선언', detail: '실제 족보(정직 우선 승) 또는 거짓 족보(발각 시 −1칩)를 선언하세요' }
          : { state: 'wait', label: S.folded[mySeat] ? '다이 완료' : '선언 완료', detail: '생존자들의 족보 선언을 기다리는 중…' })
        : { state: 'wait', label: '쇼다운', detail: show ? show.headline : '' };

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">SUSPICION BET · R${S.round}/${S.roundsTotal} · POT ${S.pot}</div><h1>의심 베팅</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(bannerInfo)}

      ${(isBet || isDecl) && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${isBet ? (cur ? esc(cur.name) : '') : '선언'}</span>
      </div>` : ''}

      <div class="sb-table">
        <div class="sb-row-group">
          <div class="sb-label">공용 보드 (2장) · 팟 <b>🪙 ${S.pot}칩</b></div>
          <div class="sb-cards">${S.board.map(renderMiniCard).join('')}</div>
        </div>
        <div class="sb-row-group">
          <div class="sb-label">내 비밀 손패 (2장) · ${myEval ? `<b class="sb-eval">${esc(myEval.name)}</b>` : '배분 중'}</div>
          <div class="sb-cards">${cards.length ? cards.map(renderMiniCard).join('') : '<span class="sb-card">?</span><span class="sb-card">?</span>'}</div>
        </div>
      </div>

      ${myBetTurn ? `<div class="sb-bet-bar">
        ${toCall === 0
          ? `<button type="button" class="btn btn-gold" data-bet="check">체크 (0)</button>`
          : `<button type="button" class="btn btn-gold" data-bet="call">콜 (${Math.min(me.chips, toCall)}칩)</button>`}
        <button type="button" class="btn btn-ghost" data-bet="raise" ${canRaise ? '' : 'disabled'}>레이즈 (+${toCall + RAISE_STEP})</button>
        <button type="button" class="btn btn-danger" data-bet="fold">다이</button>
      </div>` : ''}

      ${canDecl ? `<div class="sb-decl-box">
        <div class="sb-decl-head">선언할 족보 선택 ${myEval ? `(내 실제: <b>${esc(myEval.name)}</b>)` : ''}</div>
        <div class="sb-rank-grid">
          ${HAND_RANKS.map((h) => {
            const isReal = myEval && myEval.rank === h.rank;
            const isSel = S.draftRank === h.rank;
            return `<button type="button" class="sb-rank-btn ${isSel ? 'is-sel' : ''} ${isReal ? 'is-real' : ''}" data-pick-rank="${h.rank}">
              <b>${esc(h.name)}</b>
              <span>${isReal ? '★ 실제 족보' : esc(h.desc)}</span>
            </button>`;
          }).join('')}
        </div>
        <button type="button" class="btn btn-gold btn-lg btn-block" data-act="declare" ${S.draftRank ? '' : 'disabled'}>
          ${S.draftRank && myEval ? (S.draftRank === myEval.rank ? `✅ 정직 선언 확정 (${RANK_MAP[S.draftRank].name})` : `🎭 거짓 선언 확정 (${RANK_MAP[S.draftRank].name})`) : '족보 선언 확정'}
        </button>
      </div>` : ''}

      ${(isShow || isEnd) && show ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(show.headline)}</div>
        <div class="sb-show-list">
          ${show.rows.map((row) => `<div class="sb-show-row ${row.won ? 'is-won' : ''}">
            <div class="sb-show-top">
              <b>${esc(row.name)}</b>
              <span>${row.folded ? '다이' : (row.honest === true ? '✅ 정직' : row.honest === false ? `🎭 거짓 (−${row.penalty}칩)` : '단독 승')}</span>
            </div>
            <div class="sb-show-sub">
              ${row.cards ? `패: ${row.cards.map((c) => CARD_META[c]?.ico || c).join('')} · ` : ''}실제: <b>${esc(row.actualName)}</b>${!row.folded && !show.walkover ? ` / 선언: ${esc(row.declaredName)}` : ''}
            </div>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${S.participants.map((p, idx) => {
          const isTurn = isBet && idx === S.turnIdx && !S.folded[p.seat];
          const stText = S.folded[p.seat]
            ? '다이'
            : isBet
              ? `베팅 ${S.roundBets[p.seat] || 0}칩${isTurn ? ' · 차례' : ''}`
              : isDecl
                ? (S.declaredSeats.includes(p.seat) ? '선언 완료 ✓' : '선언 고민 중…')
                : `정직 승 ${p.honestWins}회`;
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isTurn ? 'is-turn' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">🪙 ${p.chips}</span>
            </div>
            <div class="soc-p-sub">${esc(stText)}</div>
          </div>`;
        }).join('')}
      </div>

      ${isShow && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isShow && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 의심 베팅 우승!` : `${esc(winNames)} 공동 우승`}</h2>
        <p class="rc-sub">${S.round}라운드 종료 · 최다 ${pOf(S.winners[0]).chips}칩</p>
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
      if (a === 'rules') { openRules('suspicionbet'); return; }
      if (a === 'setup') { timer.stop(); clearTimeout(aiTimer); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'showdown' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'declare' && S.phase === 'declare' && S.draftRank) { submitDeclare(mySeat, S.draftRank); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setPref('lastBotLevel', S.botLevel);
          setMatchPrefs('suspicionbet', { seats: S.seatsCount, rounds: S.roundsTotal, chips: S.startChips, timer: S.timerSec, botLevel: S.botLevel });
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
      const lb = e.target.closest('[data-botlevel]');
      if (lb) { sfx.tap(); S.botLevel = botLevelById(lb.dataset.botlevel).id; setPref('lastBotLevel', S.botLevel); setMatchPrefs('suspicionbet', { botLevel: S.botLevel }); paint(); return; }
      return;
    }

    const betBtn = e.target.closest('[data-bet]');
    if (betBtn && S.phase === 'bet') {
      handleBetAction(mySeat, betBtn.dataset.bet);
      return;
    }

    const rankBtn = e.target.closest('[data-pick-rank]');
    if (rankBtn && S.phase === 'declare') {
      sfx.tap();
      S.draftRank = Number(rankBtn.dataset.pickRank) || null;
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
        if (act.t === 'sync') { pushPrivateHands(act.seat || null); flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'bet' && act.seat) ok = handleBetAction(act.seat, act.bet);
        else if (act.t === 'declare' && act.seat) ok = submitDeclare(act.seat, act.rank);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) {
          actSync.rejectHost(act, '지금은 처리할 수 없는 요청입니다');
          flushPublish(makeSnapshot());
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'suspicionbet' || dead) return;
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
      clearTimeout(aiTimer);
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
