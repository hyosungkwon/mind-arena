/* ==========================================================================
   games/gemauction.js — 보석 경매 (GEM AUCTION · 3~5인 비공개 입찰 심리전)
   · 매 라운드 공개되는 보석 매물(💎5 · 🔺4 · 💚3 · 💙3)에 보유 골드로 동시 비밀 입찰!
   · 단독 최고 입찰자만 입찰금을 내고 낙찰 / 최고가 동률 시 경매 충돌(유찰 + 입찰금 절반 손실)!
   · 최종 점수 = 보석 기본점 + 4종 풀세트당 +8점 + 보석별 단독 최다 보유 +4점 + 잔여 10G당 +1점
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
const ROUND_OPTIONS = [6, 8, 10];
const GOLD_OPTIONS = [80, 100, 120];
const TIMER_OPTIONS = [0, 20, 30, 45];

const GEMS = [
  { id: 'diamond', name: '다이아', icon: '💎', pts: 5, cls: 'g-dia' },
  { id: 'ruby', name: '루비', icon: '🔺', pts: 4, cls: 'g-rub' },
  { id: 'emerald', name: '에메랄드', icon: '💚', pts: 3, cls: 'g-eme' },
  { id: 'sapphire', name: '사파이어', icon: '💙', pts: 3, cls: 'g-sap' },
];
const GEM_MAP = Object.fromEntries(GEMS.map((g) => [g.id, g]));
const FULL_SET_BONUS = 8;
const MAJORITY_BONUS = 4;

const SEAT_META = {
  A: { cls: 'ga-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'ga-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'ga-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'ga-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'ga-e', sym: '★', bot: 'AI 엡실론' },
};

function emptyVault() {
  return { diamond: 0, ruby: 0, emerald: 0, sapphire: 0 };
}

function cloneVault(v) {
  return {
    diamond: Number(v && v.diamond) || 0,
    ruby: Number(v && v.ruby) || 0,
    emerald: Number(v && v.emerald) || 0,
    sapphire: Number(v && v.sapphire) || 0,
  };
}

function totalGemCount(v) {
  return (v.diamond || 0) + (v.ruby || 0) + (v.emerald || 0) + (v.sapphire || 0);
}

/** 라운드 수에 맞는 균형 잡힌 경매 매물 덱 생성 */
function buildAuctionDeck(rounds) {
  const templates = [
    { title: '로열 다이아몬드', items: ['diamond'], tag: '고득점' },
    { title: '블러드 루비 ×2', items: ['ruby', 'ruby'], tag: '독점 기회' },
    { title: '에메랄드 · 사파이어', items: ['emerald', 'sapphire'], tag: '세트 핵심' },
    { title: '다이아 · 사파이어', items: ['diamond', 'sapphire'], tag: '프리미엄' },
    { title: '루비 · 에메랄드', items: ['ruby', 'emerald'], tag: '듀오 매물' },
    { title: '에메랄드 ×2', items: ['emerald', 'emerald'], tag: '독점 기회' },
    { title: '사파이어 ×2', items: ['sapphire', 'sapphire'], tag: '독점 기회' },
    { title: '다이아 · 루비', items: ['diamond', 'ruby'], tag: '특급 매물' },
    { title: '에메랄드 · 루비 · 사파이어', items: ['emerald', 'ruby', 'sapphire'], tag: '트리플 세트' },
    { title: '다이아 ×2', items: ['diamond', 'diamond'], tag: '최종 대어' },
  ];
  // 앞부분을 셔플하되 마지막 라운드는 항상 고가 매물 배치
  const pool = templates.slice(0, -1);
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const deck = pool.slice(0, Math.max(1, rounds - 1));
  deck.push(templates[templates.length - 1]);
  return deck.map((lot, idx) => ({
    round: idx + 1,
    title: lot.title,
    items: lot.items.slice(),
    tag: lot.tag,
    basePts: lot.items.reduce((acc, id) => acc + GEM_MAP[id].pts, 0),
  }));
}

/** 전체 참가자 점수 집계 (보석 기본점 + 풀세트 + 단독 최다 보유 + 잔여 골드 보너스) */
export function evaluateStandings(participants) {
  // 보석별 단독 최다 보유자 판정
  const majorityWinner = {};
  for (const g of GEMS) {
    let best = 0;
    let holders = [];
    for (const p of participants) {
      const cnt = (p.vault && p.vault[g.id]) || 0;
      if (cnt > best) { best = cnt; holders = [p.seat]; }
      else if (cnt > 0 && cnt === best) holders.push(p.seat);
    }
    majorityWinner[g.id] = best > 0 && holders.length === 1 ? holders[0] : null;
  }

  return participants.map((p) => {
    const v = p.vault || emptyVault();
    const gemPts = GEMS.reduce((acc, g) => acc + (v[g.id] || 0) * g.pts, 0);
    const sets = Math.min(v.diamond || 0, v.ruby || 0, v.emerald || 0, v.sapphire || 0);
    const setPts = sets * FULL_SET_BONUS;
    const majGems = GEMS.filter((g) => majorityWinner[g.id] === p.seat).map((g) => g.id);
    const majPts = majGems.length * MAJORITY_BONUS;
    const goldPts = Math.floor(Math.max(0, Number(p.gold) || 0) / 10);
    const total = gemPts + setPts + majPts + goldPts;
    return {
      seat: p.seat,
      gemPts,
      sets,
      setPts,
      majGems,
      majPts,
      goldPts,
      total,
      gemCount: totalGemCount(v),
      gold: p.gold,
    };
  });
}

/** 성향별 심리 경매 AI 입찰가 계산 */
function pickAiBid(p, lot, allPlayers, round, totalRounds, personaId) {
  const maxGold = Math.max(0, Number(p.gold) || 0);
  if (maxGold <= 0) return 0;

  const remRounds = Math.max(1, totalRounds - round + 1);
  const v = p.vault || emptyVault();

  // 매물 획득 시 순 점수 증가량(기본점 + 세트 완성/접근 + 최다보유 기여)
  const simVault = cloneVault(v);
  lot.items.forEach((id) => { simVault[id] += 1; });
  const beforeSets = Math.min(v.diamond, v.ruby, v.emerald, v.sapphire);
  const afterSets = Math.min(simVault.diamond, simVault.ruby, simVault.emerald, simVault.sapphire);
  const setGain = (afterSets - beforeSets) * FULL_SET_BONUS;

  let majGain = 0;
  for (const id of new Set(lot.items)) {
    const oppMax = Math.max(0, ...allPlayers.filter((o) => o.seat !== p.seat).map((o) => (o.vault && o.vault[id]) || 0));
    if (v[id] <= oppMax && simVault[id] > oppMax) majGain += MAJORITY_BONUS;
  }

  const effectiveVal = lot.basePts + setGain + majGain;
  const avgBudget = maxGold / remRounds;
  let target = Math.round(avgBudget * (0.65 + effectiveVal / 12));

  // 마지막 라운드는 잔여 골드 적극 투자 (단, 10G 단위는 잔여 보너스 고려)
  if (remRounds === 1) {
    target = Math.min(maxGold, Math.round(maxGold * (personaId === 'cautious' ? 0.65 : 0.88)));
  } else if (personaId === 'aggressive') {
    target = Math.round(target * (1.12 + Math.random() * 0.25));
  } else if (personaId === 'bluffer') {
    if (Math.random() < 0.24) return 0; // 가끔 0G 스킵으로 자금 비축
    target = Math.round(target * (0.85 + Math.random() * 0.55));
  } else {
    // cautious
    target = Math.round(target * (0.82 + Math.random() * 0.22));
  }

  // 눈치 싸움: 짝수·5단위 충돌을 살짝 피하는 노이즈
  const jitter = Math.floor(Math.random() * 5) - 2;
  return Math.max(0, Math.min(maxGold, target + jitter));
}

export function mountGemAuction(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('gemauction');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'bid' | 'reveal' | 'end'
    seatsCount: Math.max(3, Math.min(5, Number(isOnline ? roomSet.seats : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 8,
    startGold: Number(isOnline ? roomSet.gold : prefs.gold) || 100,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? roomSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, gold, vault }
    hasBots: false,
    deck: [],
    round: 1,
    currentLot: null,
    carryBonus: 0, // 직전 유찰 시 다음 매물 보너스 점수 (+2점)
    bids: {},      // 호스트 내부 전용 — 'bid' 단계에서는 스냅샷에 절대 노출 X!
    bidSeats: [],  // 제출 완료한 좌석 목록만 공개
    draftBid: 10,
    lastRound: null,
    feed: [],
    winner: null,
  };

  let dead = false;
  let nextTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function clampDraft() {
    const me = myParticipant();
    const maxG = me ? Math.max(0, Number(me.gold) || 0) : 0;
    S.draftBid = Math.max(0, Math.min(maxG, Math.round(Number(S.draftBid) || 0)));
  }

  function hasBid(seat) {
    return S.bidSeats.includes(seat);
  }

  function canBidNow() {
    if (dead || S.phase !== 'bid') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    const me = myParticipant();
    if (!me || me.isBot) return false;
    return !hasBid(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'bid') return;
      if (isOnline && !isHost) return;
      // 미제출 사람 참가자 0G 자동 입찰 후 개찰
      for (const p of S.participants) {
        if (!p.isBot && S.bids[p.seat] == null) {
          S.bids[p.seat] = 0;
          if (!S.bidSeats.includes(p.seat)) S.bidSeats.push(p.seat);
        }
      }
      toast('시간 초과 · 미입찰자 0G 자동 제출', 1500);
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
    const gold = Number(S.startGold) || 100;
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, gold, vault: emptyVault() });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, gold, vault: emptyVault() });
        }
      }
      while (list.length < 3) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, gold, vault: emptyVault() });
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
      gold,
      vault: emptyVault(),
    }));
    S.hasBots = true;
  }

  function startRound(roundNo) {
    clearTimeout(nextTimer);
    S.round = roundNo;
    S.currentLot = S.deck[roundNo - 1] || S.deck[S.deck.length - 1];
    S.bids = {};
    S.bidSeats = [];
    S.lastRound = null;
    S.phase = 'bid';
    // AI 봇들은 라운드 시작 시 비밀 입찰가 미리 결정 (표시에는 미노출)
    for (const p of S.participants) {
      if (p.isBot) {
        S.bids[p.seat] = pickAiBid(p, S.currentLot, S.participants, S.round, S.roundsTotal, S.persona);
      }
    }
    const me = myParticipant();
    S.draftBid = me ? Math.min(me.gold, Math.max(5, Math.round((me.gold / Math.max(1, S.roundsTotal - S.round + 1)) * 0.8))) : 0;
    clampDraft();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function startMatch() {
    clearTimeout(nextTimer);
    buildParticipants();
    S.deck = buildAuctionDeck(S.roundsTotal);
    S.carryBonus = 0;
    S.feed = [`보석 경매 개장! ${S.participants.length}명 · 자금 ${S.startGold}G · ${S.roundsTotal}라운드`];
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound(1);
  }

  function submitBid(seat, rawAmt) {
    if (dead || S.phase !== 'bid') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.bids[seat] != null) return false;
    const amt = Math.max(0, Math.min(p.gold, Math.round(Number(rawAmt) || 0)));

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

    const allHumansSubmitted = S.participants.filter((x) => !x.isBot).every((x) => S.bids[x.seat] != null);
    if (allHumansSubmitted) {
      resolveAuction();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveAuction() {
    timer.stop();
    const lot = S.currentLot;
    const bidRows = S.participants.map((p) => ({
      seat: p.seat,
      name: p.name,
      amt: Math.max(0, Math.min(p.gold, Number(S.bids[p.seat]) || 0)),
    }));
    const maxAmt = Math.max(...bidRows.map((b) => b.amt));
    const topBidders = bidRows.filter((b) => b.amt === maxAmt);

    let outcome = 'zero'; // 'won' | 'clash' | 'zero'
    let winSeat = null;
    let penaltyPaid = 0;

    if (maxAmt === 0) {
      outcome = 'zero';
      S.feed.push(`R${S.round} ${lot.title}: 전원 0G — 유찰`);
    } else if (topBidders.length > 1) {
      outcome = 'clash';
      penaltyPaid = Math.floor(maxAmt / 2);
      for (const tb of topBidders) {
        const p = S.participants.find((x) => x.seat === tb.seat);
        if (p) p.gold = Math.max(0, p.gold - penaltyPaid);
      }
      S.carryBonus += 2;
      S.feed.push(`R${S.round} ${lot.title}: ${maxAmt}G 동률 충돌! (${topBidders.map((x) => x.name).join('·')} 각 -${penaltyPaid}G · 유찰)`);
      sfx.error();
    } else {
      outcome = 'won';
      winSeat = topBidders[0].seat;
      const wp = S.participants.find((x) => x.seat === winSeat);
      if (wp) {
        wp.gold = Math.max(0, wp.gold - maxAmt);
        lot.items.forEach((id) => { wp.vault[id] = (wp.vault[id] || 0) + 1; });
        if (S.carryBonus > 0) {
          // 이월 보너스는 골드 환급(+10G당 1점 → carryBonus*10G 대신 보석 보너스로 사파이어/골드)
          wp.gold += S.carryBonus * 5;
        }
      }
      S.feed.push(`R${S.round} ${lot.title}: ${topBidders[0].name} ${maxAmt}G 낙찰!${S.carryBonus > 0 ? ` (+이월 ${S.carryBonus * 5}G)` : ''}`);
      S.carryBonus = 0;
      sfx.point();
    }
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    S.lastRound = {
      round: S.round,
      lotTitle: lot.title,
      items: lot.items.slice(),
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

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    if (S.round >= S.roundsTotal) {
      finishMatch();
      return;
    }
    startRound(S.round + 1);
  }

  function finishMatch() {
    timer.stop();
    clearTimeout(nextTimer);
    S.phase = 'end';
    const scores = evaluateStandings(S.participants);
    const ranked = scores.slice().sort((a, b) => (b.total - a.total) || (b.gold - a.gold) || (b.gemCount - a.gemCount));
    const top = ranked[0];
    const second = ranked[1];
    const isDraw = !!(second && top.total === second.total && top.gold === second.gold && top.gemCount === second.gemCount);
    S.winner = isDraw ? 'draw' : top.seat;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'gemauction',
        winner: S.winner,
        participants: S.participants.map((p) => {
          const sc = scores.find((x) => x.seat === p.seat);
          return { ...p, score: sc ? sc.total : 0 };
        }),
        hasBots: S.hasBots,
        extra: { rounds: S.roundsTotal },
      });
    } else if (!isOnline) {
      const mySc = scores.find((x) => x.seat === 'A')?.total || 0;
      const bestOpp = Math.max(...scores.filter((x) => x.seat !== 'A').map((x) => x.total));
      addMatch({
        gameId: 'gemauction',
        mode: 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: mySc,
        scoreB: bestOpp,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { seats: S.participants.length, rounds: S.roundsTotal, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (진행 중 비밀 입찰가 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'gemauction',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      startGold: S.startGold,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        gold: p.gold,
        vault: cloneVault(p.vault),
      })),
      hasBots: S.hasBots,
      round: S.round,
      currentLot: S.currentLot ? { ...S.currentLot, items: S.currentLot.items.slice() } : null,
      carryBonus: S.carryBonus,
      // 진행 중(bid)에는 금액 없이 제출 완료 좌석만 전달 (완벽 마스킹)
      bidSeats: S.bidSeats.slice(),
      lastRound: S.phase === 'reveal' || S.phase === 'end' ? S.lastRound : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'gemauction' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'bid' && S.phase !== 'bid');
    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.roundsTotal = snap.roundsTotal;
    S.startGold = snap.startGold;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({ ...p, vault: cloneVault(p.vault) }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.currentLot = snap.currentLot || null;
    S.carryBonus = snap.carryBonus || 0;
    S.bidSeats = Array.isArray(snap.bidSeats) ? snap.bidSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (roundChanged) {
      const me = myParticipant();
      S.draftBid = me ? Math.min(me.gold, Math.max(5, Math.round((me.gold / Math.max(1, S.roundsTotal - S.round + 1)) * 0.8))) : 0;
    }
    clampDraft();
    if (wasEnd && S.phase === 'bid') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const scores = evaluateStandings(S.participants);
      recordMultiOnlineMatchOnce(S, {
        gameId: 'gemauction',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => {
          const sc = scores.find((x) => x.seat === p.seat);
          return { ...p, score: sc ? sc.total : 0 };
        }),
        hasBots: S.hasBots,
        code: room.code,
        extra: { rounds: S.roundsTotal },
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
  function renderGemBadges(items) {
    return items.map((id) => {
      const g = GEM_MAP[id];
      return `<span class="ga-gem ${g.cls}">${g.icon} <b>${esc(g.name)}</b><i>+${g.pts}</i></span>`;
    }).join('');
  }

  function renderVaultInline(v) {
    return GEMS.map((g) => `<span class="ga-vc ${v[g.id] ? 'has' : ''}">${g.icon}${v[g.id] || 0}</span>`).join('');
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '보석 경매 연결 중', '호스트가 경매장을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">GEM AUCTION · 3~5P</div><h1>보석 경매</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SECRET BIDDING · COLLECTION</span>
            <h2>최고가로 낙찰하거나, 동률 충돌을 노려라</h2>
            <p>보석 4종에 동시 비공개 입찰합니다. <b>단독 최고가만 낙찰</b>, 최고가 동률이면 <b>입찰금 절반 손실 · 유찰!</b><br>4종 풀세트(+8)와 보석별 최다 보유(+4)로 승부하세요.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}라운드</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">시작 자금</div>
            <div class="seg">${GOLD_OPTIONS.map((g) => `<button type="button" data-gold="${g}" class="${S.startGold === g ? 'is-active gold' : ''}">${g}G</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">입찰 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">경매 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myGold = me ? me.gold : 0;
    const myCanBid = canBidNow();
    const myBidDone = hasBid(mySeat);
    const scores = evaluateStandings(S.participants);
    const scoreBySeat = Object.fromEntries(scores.map((s) => [s.seat, s]));

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: '개찰 결과', detail: S.lastRound && S.lastRound.outcome === 'clash' ? '최고가 동률 충돌 · 유찰!' : '입찰 결과를 확인하세요' })
        : myCanBid
          ? turnBannerHTML({ state: 'mine', label: '입찰 차례', detail: `보유 ${myGold}G · 비밀 입찰가를 제출하세요` })
          : turnBannerHTML({ state: 'wait', label: '입찰 완료', detail: '다른 참가자의 입찰을 기다리는 중…' });

    const lot = S.currentLot;
    const bidStageHtml = S.phase === 'bid' && lot ? `
      <div class="ga-lot">
        <div class="ga-lot-top">
          <span class="ga-lot-k">LOT #${S.round}/${S.roundsTotal} · ${esc(lot.tag)}</span>
          <span class="ga-lot-pts">기본 <b>+${lot.basePts}점</b>${S.carryBonus > 0 ? ` · 이월 +${S.carryBonus * 5}G` : ''}</span>
        </div>
        <h2 class="ga-lot-title">${esc(lot.title)}</h2>
        <div class="ga-lot-gems">${renderGemBadges(lot.items)}</div>
      </div>
      ${myCanBid ? `
        <div class="ga-bid-box">
          <div class="ga-bid-head">
            <span>내 비밀 입찰가</span>
            <b data-ga-val>${S.draftBid}G</b>
          </div>
          <input type="range" class="ga-range" data-ga-range min="0" max="${myGold}" step="1" value="${S.draftBid}" aria-label="비밀 입찰가">
          <div class="ga-presets">
            ${[0, Math.round(myGold * 0.15), Math.round(myGold * 0.3), Math.round(myGold * 0.5), myGold]
              .filter((v, i, arr) => arr.indexOf(v) === i)
              .map((v) => `<button type="button" class="btn btn-ghost btn-sm ${S.draftBid === v ? 'is-active' : ''}" data-preset="${v}">${v === 0 ? '0G 패스' : (v === myGold ? `올인 ${v}G` : `${v}G`)}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit-bid">${S.draftBid}G 비밀 입찰 제출</button>
        </div>`
      : `<div class="ga-wait-box">${myBidDone ? '비밀 입찰을 제출했습니다. 다른 참가자를 기다리는 중…' : '개찰을 준비하는 중…'}</div>`}
    ` : '';

    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="ga-reveal ${S.lastRound.outcome}">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">${S.lastRound.outcome === 'won' ? '낙찰 성공' : S.lastRound.outcome === 'clash' ? '⚠ 동률 충돌 · 유찰' : '전원 0G · 유찰'}</span>
          <b>${esc(S.lastRound.lotTitle)}</b>
        </div>
        <div class="ga-lot-gems" style="justify-content:center;margin:6px 0 10px">${renderGemBadges(S.lastRound.items)}</div>
        <div class="ga-rev-bids">
          ${S.lastRound.bids.map((b) => {
            const isWin = S.lastRound.outcome === 'won' && b.seat === S.lastRound.winSeat;
            const isClash = S.lastRound.outcome === 'clash' && b.amt === S.lastRound.maxAmt;
            return `<div class="ga-rb ${isWin ? 'is-win' : isClash ? 'is-clash' : ''}">
              <span>${SEAT_META[b.seat].sym} ${esc(b.name)}</span>
              <b>${b.amt}G${isWin ? ' · 낙찰' : isClash ? ` · 충돌(-${S.lastRound.penaltyPaid}G)` : ''}</b>
            </div>`;
          }).join('')}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${S.round >= S.roundsTotal ? '최종 정산 보기' : `다음 라운드 (R${S.round + 1}/${S.roundsTotal})`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 라운드를 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = scores.slice().sort((a, b) => (b.total - a.total) || (b.gold - a.gold) || (b.gemCount - a.gemCount));
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 우승!' : `${esc(winP ? winP.name : S.winner)} 우승!`}</h2>
        <p>보석 기본점 + 풀세트(+8) + 보석별 최다보유(+4) + 잔여 10G(+1) 정산 결과입니다.</p>
        <div class="ma-rank-list">
          ${ranked.map((sc, idx) => {
            const p = S.participants.find((x) => x.seat === sc.seat);
            return `<div class="ma-rk-row ${idx === 0 ? 'is-win' : ''}">
              <span class="ma-rk-n">${idx + 1}위</span>
              <span class="ma-rk-name">${SEAT_META[sc.seat].sym} ${esc(p ? p.name : sc.seat)}</span>
              <span class="ma-rk-det">보석${sc.gemPts}·세트${sc.setPts}·독점${sc.majPts}·금${sc.goldPts}</span>
              <b class="ma-rk-sc">${sc.total}점</b>
            </div>`;
          }).join('')}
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
        <div class="ghead-title"><div class="k">GEM AUCTION · ${S.participants.length}P</div><h1>보석 경매 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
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

      <div class="ga-players">
        ${S.participants.map((p) => {
          const sc = scoreBySeat[p.seat];
          const submitted = S.phase === 'bid' && (p.isBot || hasBid(p.seat));
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'bid' && !submitted && p.seat === mySeat ? 'is-turn' : ''}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta">💰 <b>${p.gold}G</b> · <strong>${sc ? sc.total : 0}점</strong>${S.phase === 'bid' ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '입찰중'}</em>` : ''}</span>
            </div>
            <div class="ga-p-vault">${renderVaultInline(p.vault)}</div>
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
      if (a === 'rules') { openRules('gemauction'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('gemauction', { seats: S.seatsCount, rounds: S.roundsTotal, gold: S.startGold, timer: S.timerSec });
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
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 8; paint(); return; }
      const gb = e.target.closest('[data-gold]');
      if (gb) { sfx.tap(); S.startGold = Number(gb.dataset.gold) || 100; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tb = e.target.closest('[data-timer]');
      if (tb) { sfx.tap(); S.timerSec = Number(tb.dataset.timer) || 0; paint(); return; }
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
    const rng = e.target.closest('[data-ga-range]');
    if (!rng) return;
    S.draftBid = Number(rng.value) || 0;
    clampDraft();
    const valEl = root.querySelector('[data-ga-val]');
    if (valEl) valEl.textContent = `${S.draftBid}G`;
    const btn = root.querySelector('[data-act="submit-bid"]');
    if (btn) btn.textContent = `${S.draftBid}G 비밀 입찰 제출`;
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
      clearTimeout(nextTimer);
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      root.removeEventListener('input', onRootInput);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
