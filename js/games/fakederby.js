/* ==========================================================================
   games/fakederby.js — 사기 경마 (FAKE DERBY · 4~6인 단서 추리 & 비밀 경마 베팅)
   · 5마리 경주마(⚡번개 · 🌪질풍 · ☄혜성 · 🌿에메랄드 · 🌙팬텀)의 순위를 추리해 베팅!
   · 매 경주 공개되는 4개 단서 중 3개는 진실, 1개는 🎭 사기 단서(거짓)!
   · 확정 오피셜 1개 + 4개 단서의 모순을 간파해 우승마(1등)와 선택적 2등마에 비밀 베팅!
   · 배당: 1·2등 쌍승 적중 ×4 / 1등 적중 ×2.5 / 선택한 우승마가 2등 ×1.2 / 단독 적중 보너스 +5칩
   · AI 대전(4~6인) / 온라인 4~6인 실시간(+ 빈 좌석 AI 채우기)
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

const SEAT_COUNTS = [4, 5, 6];
const RACE_OPTIONS = [3, 4, 5];
const CHIP_OPTIONS = [40, 60, 80];
const TIMER_OPTIONS = [0, 20, 35, 60];

const HORSES = [
  { id: 1, name: '번개', icon: '⚡', cls: 'h-1' },
  { id: 2, name: '질풍', icon: '🌪', cls: 'h-2' },
  { id: 3, name: '혜성', icon: '☄', cls: 'h-3' },
  { id: 4, name: '에메랄드', icon: '🌿', cls: 'h-4' },
  { id: 5, name: '팬텀', icon: '🌙', cls: 'h-5' },
];
const HORSE_MAP = Object.fromEntries(HORSES.map((h) => [h.id, h]));

const SEAT_META = {
  A: { cls: 'cs-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'cs-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'cs-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'cs-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'cs-e', sym: '★', bot: 'AI 엡실론' },
  F: { cls: 'cs-f', sym: '⬢', bot: 'AI 제타' },
};

function hLabel(id) {
  const h = HORSE_MAP[id];
  return h ? `${h.icon}${id}번 ${h.name}` : `${id}번`;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 1경주 시나리오 생성: 순위 1~5위 + 오피셜 1개 + 진실 단서 3개 + 사기 단서 1개(무작위 섞임) */
export function buildRaceScenario(raceNo) {
  const ranking = shuffle([1, 2, 3, 4, 5]); // [1st, 2nd, 3rd, 4th, 5th]
  const [r1, r2, r3, r4, r5] = ranking;

  // 확정 오피셜 단서 (항상 참 — 추론 기준점)
  const officialPool = [
    `${hLabel(r5)}은(는) 이번 경주 1·2등 안에 들지 못한다.`,
    `${hLabel(r4)}은(는) 우승(1등) 후보에서 탈락했다.`,
    `${hLabel(r1)} 또는 ${hLabel(r2)} 중 한 마리는 반드시 우승(1등)한다.`,
  ];
  const official = officialPool[Math.floor(Math.random() * officialPool.length)];

  // 진실 단서 3개
  const trueClues = [
    { text: `${hLabel(r1)}은(는) ${hLabel(r3)}보다 먼저 결승선을 통과한다.`, isFake: false },
    { text: `${hLabel(r2)}은(는) ${hLabel(r4)}와(과) ${hLabel(r5)}보다 앞선다.`, isFake: false },
    { text: `${hLabel(r3)}과(와) ${hLabel(r5)}은(는) 우승(1등)하지 못한다.`, isFake: false },
  ];

  // 사기 단서 1개 (명백히 거짓)
  const fakePool = [
    `${hLabel(r4)}이(가) 이번 경주 단독 우승(1등)한다.`,
    `${hLabel(r5)}은(는) ${hLabel(r1)}보다 앞선다.`,
    `${hLabel(r3)}이(가) ${hLabel(r1)}과(와) ${hLabel(r2)}를 모두 제치고 우승한다.`,
  ];
  const fakeClue = { text: fakePool[Math.floor(Math.random() * fakePool.length)], isFake: true };

  const clues = shuffle([...trueClues, fakeClue]);
  const fakeIdx = clues.findIndex((c) => c.isFake);

  return {
    raceNo,
    ranking, // 호스트 전용 (진행 중 비공개!)
    official,
    clues: clues.map((c, idx) => ({ idx, text: c.text })), // 공개용 (isFake 미포함!)
    fakeIdx, // 호스트 전용 (개찰 시 폭로!)
  };
}

function pickAiBet(p, scenario, racesLeft, persona) {
  if (p.chips <= 0) return { first: 1, second: 0, amt: 0 };
  const [r1, r2, r3, r4, r5] = scenario.ranking;
  // AI 추리 정확도 (완벽 치트가 아닌 현실적 추리 확률)
  const roll = Math.random();
  let first = r1;
  let second = 0;
  if (persona === 'cautious') {
    first = roll < 0.56 ? r1 : roll < 0.85 ? r2 : r3;
    second = Math.random() < 0.35 ? (first === r1 ? r2 : r1) : 0;
  } else if (persona === 'aggressive') {
    first = roll < 0.52 ? r1 : roll < 0.8 ? r2 : r3;
    second = Math.random() < 0.65 ? (first === r1 ? (Math.random() < 0.65 ? r2 : r3) : r1) : 0;
  } else {
    first = roll < 0.45 ? r1 : roll < 0.72 ? r2 : roll < 0.9 ? r3 : r4;
    second = Math.random() < 0.5 ? (first === r1 ? r2 : r3) : 0;
  }
  if (second === first) second = 0;

  const avg = p.chips / Math.max(1, racesLeft);
  const mult = persona === 'aggressive' ? 1.25 : persona === 'cautious' ? 0.72 : 1.05;
  const minBet = Math.min(p.chips, 5);
  const amt = Math.max(minBet, Math.min(p.chips, Math.round(avg * mult * (0.75 + Math.random() * 0.5))));
  return { first, second, amt };
}

export function mountFakeDerby(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('fakederby');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'bet' | 'reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 5) : (savedP.seats || 5)),
    racesTotal: Number(isOnline ? (netSet.races || 4) : (savedP.races || 4)),
    startChips: Number(isOnline ? (netSet.chips || 60) : (savedP.chips || 60)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 35) : (savedP.timer ?? 35)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // [{ seat, pid, name, isBot, chips, hits }]
    hasBots: false,
    round: 0,
    scenario: null, // host holds full scenario; guest holds { raceNo, official, clues }
    bets: {}, // host-only secret { seat: { first, second, amt } }
    betSeats: [], // public submitted seats

    draftFirst: 1,
    draftSecond: 0, // 0 = 미지정(단승), 1..5 = 쌍승 도전
    draftAmt: 15,

    lastRound: null,
    feed: [],
    winner: null,
  };

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function hasBet(seat) {
    return S.betSeats.includes(seat);
  }

  function canBetNow() {
    if (dead || isSpec || S.phase !== 'bet') return false;
    const me = myParticipant();
    if (!me || me.isBot) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasBet(mySeat);
  }

  function clampDraft() {
    const me = myParticipant();
    const maxC = me ? me.chips : 0;
    const minC = Math.min(maxC, 5);
    S.draftAmt = maxC <= 0 ? 0 : Math.max(minC, Math.min(maxC, Math.round(Number(S.draftAmt) || minC)));
    if (S.draftSecond === S.draftFirst) S.draftSecond = 0;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'bet') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!p.isBot && !S.bets[p.seat]) {
          S.bets[p.seat] = { first: 1, second: 0, amt: Math.min(p.chips, 5) };
          if (!S.betSeats.includes(p.seat)) S.betSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미베팅자는 기본 베팅으로 자동 마감', 1800);
      resolveRace();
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
    if (dead || S.phase !== 'bet' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    if (!timer.running) timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(4, Math.min(6, Number(S.seatsCount) || 5));
    const seats = SEAT_ORDER.slice(0, cnt);
    const chips = Number(S.startChips) || 60;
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, chips, hits: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, chips, hits: 0 });
        }
      }
      while (list.length < 4) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, chips, hits: 0 });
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
      chips,
      hits: 0,
    }));
    S.hasBots = true;
  }

  function startRace(raceNo) {
    S.round = raceNo;
    S.scenario = buildRaceScenario(raceNo);
    S.bets = {};
    S.betSeats = [];
    S.lastRound = null;
    S.phase = 'bet';

    const racesLeft = Math.max(1, S.racesTotal - S.round + 1);
    for (const p of S.participants) {
      if (p.isBot) {
        S.bets[p.seat] = pickAiBet(p, S.scenario, racesLeft, S.persona);
      }
    }
    const me = myParticipant();
    S.draftFirst = 1;
    S.draftSecond = 0;
    S.draftAmt = me ? Math.min(me.chips, Math.max(5, Math.round(me.chips / racesLeft))) : 0;
    clampDraft();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function startMatch() {
    buildParticipants();
    S.feed = [`사기 경마 개장! ${S.participants.length}명 · ${S.racesTotal}경주 · 시작 ${S.startChips}칩`];
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRace(1);
  }

  function submitBet(seat, first, second, rawAmt) {
    if (dead || S.phase !== 'bet') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.bets[seat]) return false;
    const f = Math.max(1, Math.min(5, Math.round(Number(first) || 1)));
    let s = Math.max(0, Math.min(5, Math.round(Number(second) || 0)));
    if (s === f) s = 0;
    const minC = Math.min(p.chips, 5);
    const amt = p.chips <= 0 ? 0 : Math.max(minC, Math.min(p.chips, Math.round(Number(rawAmt) || minC)));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.betSeats = [...S.betSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'bet', first: f, second: s, amt, seq });
      paint();
      return true;
    }

    S.bets[seat] = { first: f, second: s, amt };
    if (!S.betSeats.includes(seat)) S.betSeats.push(seat);
    sfx.chip();

    const allHumans = S.participants.filter((x) => !x.isBot).every((x) => !!S.bets[x.seat]);
    if (allHumans) {
      resolveRace();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRace() {
    timer.stop();
    const sc = S.scenario;
    const [r1, r2] = sc.ranking;

    // 1등마 적중자 수 (단독 적중 +5칩 보너스 판정)
    const firstHitSeats = S.participants.filter((p) => {
      const b = S.bets[p.seat];
      return b && b.amt > 0 && b.first === r1;
    }).map((p) => p.seat);
    const soloFirst = firstHitSeats.length === 1 ? firstHitSeats[0] : null;

    const rows = S.participants.map((p) => {
      const b = S.bets[p.seat] || { first: 1, second: 0, amt: 0 };
      const amt = Math.max(0, Math.min(p.chips, b.amt));
      let mult = 0;
      let grade = 'miss'; // 'exacta' | 'win' | 'place' | 'miss'
      if (amt > 0) {
        if (b.first === r1 && b.second === r2) { mult = 4.0; grade = 'exacta'; }
        else if (b.first === r1 && b.second === 0) { mult = 2.5; grade = 'win'; }
        else if (b.first === r1 && b.second > 0) { mult = 2.0; grade = 'win'; }
        else if (b.first === r2) { mult = 1.2; grade = 'place'; }
      }
      const soloBonus = (soloFirst === p.seat && amt > 0) ? 5 : 0;
      const payout = Math.round(amt * mult) + soloBonus;
      const delta = payout - amt;
      p.chips = Math.max(0, p.chips + delta);
      if (grade === 'exacta' || grade === 'win') p.hits += 1;
      return {
        seat: p.seat,
        name: p.name,
        first: b.first,
        second: b.second,
        amt,
        grade,
        soloBonus,
        delta,
        chipsAfter: p.chips,
      };
    });

    const hitNames = rows.filter((r) => r.grade === 'exacta' || r.grade === 'win').map((r) => r.name);
    S.feed.push(`R${S.round} 결승: 🥇${hLabel(r1)} · 🥈${hLabel(r2)} (${hitNames.length ? `${hitNames.join('·')} 적중!` : '적중자 없음'})`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    const myRow = rows.find((r) => r.seat === mySeat);
    if (myRow && myRow.delta > 0) sfx.point();
    else sfx.tap();

    S.lastRound = {
      round: S.round,
      ranking: sc.ranking.slice(),
      fakeIdx: sc.fakeIdx,
      fakeText: sc.clues[sc.fakeIdx] ? sc.clues[sc.fakeIdx].text : '',
      rows: rows.sort((a, b) => b.delta - a.delta),
    };
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    if (S.round >= S.racesTotal) {
      finishMatch();
      return;
    }
    startRace(S.round + 1);
  }

  function rankedStandings() {
    return S.participants.slice().sort((a, b) => (b.chips - a.chips) || (b.hits - a.hits));
  }

  function finishMatch() {
    timer.stop();
    S.phase = 'end';
    const ranked = rankedStandings();
    const top = ranked[0];
    const second = ranked[1];
    const isDraw = !!(second && top.chips === second.chips && top.hits === second.hits);
    S.winner = isDraw ? 'draw' : top.seat;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'fakederby',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: p.chips })),
        hasBots: S.hasBots,
        extra: { races: S.racesTotal },
      });
    } else if (!isOnline) {
      const myP = S.participants.find((x) => x.seat === 'A');
      const bestOpp = Math.max(...S.participants.filter((x) => x.seat !== 'A').map((x) => x.chips));
      addMatch({
        gameId: 'fakederby',
        mode: 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: myP ? myP.chips : 0,
        scoreB: bestOpp,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { seats: S.participants.length, races: S.racesTotal, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (진행 중 순위·사기단서·비밀베팅 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'fakederby',
      phase: S.phase,
      seatsCount: S.seatsCount,
      racesTotal: S.racesTotal,
      startChips: S.startChips,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        chips: p.chips,
        hits: p.hits,
      })),
      hasBots: S.hasBots,
      round: S.round,
      // 진행 중(bet)에는 오피셜 + 단서 텍스트만 전달 (ranking/fakeIdx/bets 미전송!)
      publicScenario: S.scenario ? {
        raceNo: S.scenario.raceNo,
        official: S.scenario.official,
        clues: S.scenario.clues.map((c) => ({ idx: c.idx, text: c.text })),
      } : null,
      betSeats: S.betSeats.slice(),
      lastRound: S.phase === 'reveal' || S.phase === 'end' ? S.lastRound : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'fakederby' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'bet' && S.phase !== 'bet');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.racesTotal = snap.racesTotal;
    S.startChips = snap.startChips;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({ ...p }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.scenario = snap.publicScenario || null;
    S.betSeats = Array.isArray(snap.betSeats) ? snap.betSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (roundChanged) {
      const me = myParticipant();
      const racesLeft = Math.max(1, S.racesTotal - S.round + 1);
      S.draftFirst = 1;
      S.draftSecond = 0;
      S.draftAmt = me ? Math.min(me.chips, Math.max(5, Math.round(me.chips / racesLeft))) : 0;
    }
    clampDraft();
    if (wasEnd && S.phase === 'bet') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'fakederby',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.chips })),
        hasBots: S.hasBots,
        code: room.code,
        extra: { races: S.racesTotal },
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 베팅할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '사기 경마 연결 중', '호스트가 경주 단서를 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">FAKE DERBY · 4~6P</div><h1>사기 경마</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">DEDUCTION · BLUFF CLUES · BETTING</span>
            <h2>가짜 단서 1개를 걸러내고 우승마에 걸어라</h2>
            <p>4개 단서 중 <b>3개는 진실, 1개는 🎭 사기 단서!</b><br>확정 오피셜과 모순을 대조해 1등(×2.5) · 1·2등 쌍승(×4)을 맞히세요.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">경주 수</div>
            <div class="seg">${RACE_OPTIONS.map((r) => `<button type="button" data-races="${r}" class="${S.racesTotal === r ? 'is-active gold' : ''}">${r}경주</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">시작 칩</div>
            <div class="seg">${CHIP_OPTIONS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">베팅 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">사기 경마 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myChips = me ? me.chips : 0;
    const myCanBet = canBetNow();
    const myBetDone = hasBet(mySeat);
    const sc = S.scenario;

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: '결승 결과', detail: '1~5위 결승 순위와 사기 단서를 확인하세요' })
        : myCanBet
          ? turnBannerHTML({ state: 'mine', label: '추리 · 베팅', detail: `보유 ${myChips}칩 · 단서 4개 중 가짜 1개를 걸러 베팅하세요` })
          : turnBannerHTML({ state: 'wait', label: '베팅 완료', detail: '다른 참가자의 베팅을 기다리는 중…' });

    const betStageHtml = S.phase === 'bet' && sc ? `
      <div class="fd-board">
        <div class="fd-official">
          <span class="fd-off-tag">✅ 확정 오피셜</span>
          <p>${esc(sc.official)}</p>
        </div>
        <div class="fd-clues-head">
          <span>📋 단서 보드 (진실 3 · 🎭 사기 1)</span>
          <i>모순을 찾으세요</i>
        </div>
        <div class="fd-clues">
          ${sc.clues.map((c, idx) => `<div class="fd-clue"><em>#${idx + 1}</em><span>${esc(c.text)}</span></div>`).join('')}
        </div>
      </div>
      ${myCanBet ? `
        <div class="fd-bet-box">
          <div class="fd-pick-block">
            <div class="fd-pick-label">🥇 우승마(1등) 선택 <i>×2.5</i></div>
            <div class="fd-horses">
              ${HORSES.map((h) => `<button type="button" class="fd-horse ${h.cls} ${S.draftFirst === h.id ? 'is-sel' : ''}" data-horse="${h.id}">
                <span>${h.icon}</span><b>${h.id}번</b><i>${esc(h.name)}</i>
              </button>`).join('')}
            </div>
          </div>
          <div class="fd-pick-block">
            <div class="fd-pick-label">🥈 2등마 추가 예측 (선택 · 쌍승 <i>×4.0</i>)</div>
            <div class="fd-horses is-sec">
              <button type="button" class="fd-sec-btn ${S.draftSecond === 0 ? 'is-sel' : ''}" data-sec="0">안 찍음</button>
              ${HORSES.filter((h) => h.id !== S.draftFirst).map((h) => `<button type="button" class="fd-sec-btn ${S.draftSecond === h.id ? 'is-sel' : ''}" data-sec="${h.id}">${h.icon}${h.id}번</button>`).join('')}
            </div>
          </div>
          <div class="ga-bid-head">
            <span>베팅 칩 (최소 ${Math.min(myChips, 5)}칩)</span>
            <b data-fd-val>${S.draftAmt}칩</b>
          </div>
          <input type="range" class="ga-range" data-fd-range min="${Math.min(myChips, 5)}" max="${myChips}" step="1" value="${S.draftAmt}" aria-label="베팅 칩" ${myChips <= 0 ? 'disabled' : ''}>
          <div class="ga-presets">
            ${[Math.min(myChips, 5), Math.round(myChips * 0.25), Math.round(myChips * 0.5), myChips]
              .filter((v, i, arr) => arr.indexOf(v) === i)
              .map((v) => `<button type="button" class="btn btn-ghost btn-sm ${S.draftAmt === v ? 'is-active' : ''}" data-preset="${v}">${v === myChips && v > 0 ? `올인 ${v}` : `${v}칩`}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="bet">${hLabel(S.draftFirst)}${S.draftSecond ? ` + 🥈${S.draftSecond}번` : ''} · ${S.draftAmt}칩 베팅</button>
        </div>`
      : `<div class="ga-wait-box">${myBetDone ? '비밀 베팅을 제출했습니다. 경주 출발 대기 중…' : '경주 결과를 집계하는 중…'}</div>`}
    ` : '';

    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="fd-reveal">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">🏁 R${S.lastRound.round} 결승 결과</span>
          <b>🥇 ${hLabel(S.lastRound.ranking[0])}</b>
        </div>
        <div class="fd-track">
          ${S.lastRound.ranking.map((hid, idx) => {
            const h = HORSE_MAP[hid];
            const pct = [100, 84, 68, 52, 36][idx];
            return `<div class="fd-lane ${idx === 0 ? 'is-first' : idx === 1 ? 'is-second' : ''}">
              <span class="fd-rk">${idx === 0 ? '🥇' : idx === 1 ? '🥈' : `${idx + 1}위`}</span>
              <span class="fd-hname">${h.icon} ${hid}번 ${esc(h.name)}</span>
              <span class="fd-bar"><i style="width:${pct}%"></i></span>
            </div>`;
          }).join('')}
        </div>
        <div class="fd-fake-box">
          <span>🎭 사기 단서(거짓) 폭로 · #${S.lastRound.fakeIdx + 1}</span>
          <p>${esc(S.lastRound.fakeText)}</p>
        </div>
        <div class="ga-rev-bids">
          ${S.lastRound.rows.map((r) => `<div class="ga-rb ${r.delta > 0 ? 'is-win' : r.delta < 0 ? 'is-clash' : ''}">
            <span>${SEAT_META[r.seat].sym} ${esc(r.name)} (${HORSE_MAP[r.first].icon}${r.first}번${r.second ? `→${r.second}번` : ''})</span>
            <b>${r.delta >= 0 ? `+${r.delta}` : r.delta}칩${r.grade === 'exacta' ? ' · 쌍승×4!' : r.grade === 'win' ? ' · 적중' : r.grade === 'place' ? ' · 복승' : ''}${r.soloBonus ? ' (+5단독)' : ''}</b>
          </div>`).join('')}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${S.round >= S.racesTotal ? '최종 우승 정산' : `다음 경주 (R${S.round + 1}/${S.racesTotal})`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 경주를 시작하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = rankedStandings();
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 우승!' : `${esc(winP ? winP.name : S.winner)} 우승!`}</h2>
        <p>${S.racesTotal}경주 누적 보유 칩 정산 결과입니다.</p>
        <div class="ma-rank-list">
          ${ranked.map((p, idx) => `<div class="ma-rk-row ${idx === 0 ? 'is-win' : ''}">
            <span class="ma-rk-n">${idx + 1}위</span>
            <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
            <span class="ma-rk-det">우승 적중 ${p.hits}회</span>
            <b class="ma-rk-sc">${p.chips}칩</b>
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
        <div class="ghead-title"><div class="k">FAKE DERBY · ${S.participants.length}P</div><h1>사기 경마 <small>R${S.round}/${S.racesTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${S.phase === 'bet' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">추리 · 비밀 베팅</span>
      </div>` : ''}

      ${betStageHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ga-players">
        ${S.participants.map((p) => {
          const submitted = S.phase === 'bet' && (p.isBot || hasBet(p.seat));
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta">🪙 <b>${p.chips}칩</b> · 적중 ${p.hits}회${S.phase === 'bet' ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '베팅중'}</em>` : ''}</span>
            </div>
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
      if (a === 'rules') { openRules('fakederby'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('fakederby', { seats: S.seatsCount, races: S.racesTotal, chips: S.startChips, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'bet') {
        submitBet(mySeat, S.draftFirst, S.draftSecond, S.draftAmt);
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
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 5; paint(); return; }
      const rb = e.target.closest('[data-races]');
      if (rb) { sfx.tap(); S.racesTotal = Number(rb.dataset.races) || 4; paint(); return; }
      const cb = e.target.closest('[data-chips]');
      if (cb) { sfx.tap(); S.startChips = Number(cb.dataset.chips) || 60; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    if (!canBetNow()) return;
    const hb = e.target.closest('[data-horse]');
    if (hb) {
      sfx.tap();
      S.draftFirst = Number(hb.dataset.horse) || 1;
      if (S.draftSecond === S.draftFirst) S.draftSecond = 0;
      paint();
      return;
    }
    const secB = e.target.closest('[data-sec]');
    if (secB) {
      sfx.tap();
      S.draftSecond = Number(secB.dataset.sec) || 0;
      paint();
      return;
    }
    const pre = e.target.closest('[data-preset]');
    if (pre) {
      sfx.tap();
      S.draftAmt = Number(pre.dataset.preset) || 0;
      clampDraft();
      paint();
    }
  }

  function onRootInput(e) {
    const rng = e.target.closest('[data-fd-range]');
    if (!rng) return;
    S.draftAmt = Number(rng.value) || 0;
    clampDraft();
    const valEl = root.querySelector('[data-fd-val]');
    if (valEl) valEl.textContent = `${S.draftAmt}칩`;
    const btn = root.querySelector('[data-act="bet"]');
    if (btn) btn.textContent = `${hLabel(S.draftFirst)}${S.draftSecond ? ` + 🥈${S.draftSecond}번` : ''} · ${S.draftAmt}칩 베팅`;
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
        if (act.t === 'bet' && act.seat) {
          const ok = submitBet(act.seat, act.first, act.second, act.amt);
          if (!ok) {
            actSync.rejectHost(act, '이미 베팅했거나 베팅 단계가 아닙니다');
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
