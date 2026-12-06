/* ==========================================================================
   games/monsterrace.js — 호러 레이스 (MONSTER RACE · 더 지니어스 S4 · 4~8인 · 50종 마일스톤!)
   · 5종 몬스터(🧟좀비·🧛뱀파이어·🐺늑대인간·👻유령·🎃호박) 15칸 결승 레이스!
   · 1단계: 시작 코인 3개를 5종 몬스터에게 비밀 투자 (1등 ×5 · 2등 ×3 · 3등 ×1 배당!)
   · 2단계: 매 라운드 [🚀 부스트 +2] 또는 [⛓️ 견제 -1] 몬스터 1마리 비밀 지목!
   · 고유 몬스터 능력 + 부스트/견제 반영 → 3마리 결승 통과(또는 6R 종료) 시 배당 최다 우승!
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

const SEAT_COUNTS = [4, 5, 6, 7, 8];
const TIMER_OPTIONS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];
const GOAL = 15;
const MAX_ROUNDS = 6;
const PAYOUTS = [5, 3, 1, 0, 0];

const MONSTERS = [
  { id: 'zombie',  name: '좀비',     ico: '🧟', ability: '기본 +2 · 최다 부스트 시 +1 추가' },
  { id: 'vampire', name: '뱀파이어', ico: '🧛', ability: '기본 +2 · 단독 1등 아니면 1등 -1 흡혈' },
  { id: 'wolf',    name: '늑대인간', ico: '🐺', ability: '폭발력 +1~+4 무작위 질주' },
  { id: 'ghost',   name: '유령',     ico: '👻', ability: '기본 +2 · 최하위권이면 +2 부스트' },
  { id: 'pumpkin', name: '호박',     ico: '🎃', ability: '안정 +3 · 단, 부스트 0표면 +1' },
];

function emptyCoins() {
  return { zombie: 0, vampire: 0, wolf: 0, ghost: 0, pumpkin: 0 };
}

function randomBet3() {
  const b = emptyCoins();
  for (let i = 0; i < 3; i += 1) {
    const m = MONSTERS[Math.floor(Math.random() * MONSTERS.length)];
    b[m.id] += 1;
  }
  return b;
}

export function mountMonsterRace(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('monsterrace');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'bet' | 'race' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 5)),
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 30) : (prefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, score }
    hasBots: false,
    round: 1,
    pos: { zombie: 0, vampire: 0, wolf: 0, ghost: 0, pumpkin: 0 },
    finishOrder: [], // monster ids crossed GOAL
    bets: {}, // host secret { seat: { zombie..pumpkin } }
    betSeats: [],
    myDraftBet: emptyCoins(),
    myLockedBet: null,
    finalBets: null,
    votes: {}, // host secret { seat: { monster, mode:'boost'|'curse' } }
    voteSeats: [],
    lastResult: null,
    feed: [],
    winner: null,
  };

  function draftCoinsUsed() {
    return Object.values(S.myDraftBet).reduce((a, b) => a + b, 0);
  }

  function canBetNow() {
    if (dead || isSpec || S.phase !== 'bet') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!S.participants.find((p) => p.seat === mySeat) && !S.betSeats.includes(mySeat);
  }

  function canVoteNow() {
    if (dead || isSpec || S.phase !== 'race') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!S.participants.find((p) => p.seat === mySeat) && !S.voteSeats.includes(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'bet' && S.phase !== 'race')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'bet') {
        for (const p of S.participants) {
          if (!S.bets[p.seat]) {
            S.bets[p.seat] = randomBet3();
            if (!S.betSeats.includes(p.seat)) S.betSeats.push(p.seat);
          }
        }
        toast('시간 초과 — 미투자 좌석 자동 배팅', 1600);
        startRaceRound();
      } else if (S.phase === 'race') {
        for (const p of S.participants) {
          if (!S.votes[p.seat]) {
            S.votes[p.seat] = { monster: MONSTERS[0].id, mode: 'boost' };
            if (!S.voteSeats.includes(p.seat)) S.voteSeats.push(p.seat);
          }
        }
        toast('시간 초과 — 자동 부스트 처리', 1600);
        resolveRaceRound();
      }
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
    if (dead || (S.phase !== 'bet' && S.phase !== 'race') || !S.timerSec || (isOnline && !isHost)) {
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, score: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, score: 0 });
        }
      }
      if (list.length < 4) {
        for (let i = list.length; i < 4; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, score: 0 });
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
      score: 0,
    }));
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.phase = 'bet';
    S.round = 1;
    S.pos = emptyCoins();
    S.finishOrder = [];
    S.bets = {};
    S.betSeats = [];
    S.myDraftBet = { zombie: 1, vampire: 1, wolf: 1, ghost: 0, pumpkin: 0 };
    S.myLockedBet = null;
    S.finalBets = null;
    S.lastResult = null;
    S.winner = null;
    S.feed = ['호러 레이스 개막! 코인 3개를 5종 몬스터에게 비밀 투자하세요 (1등×5 · 2등×3 · 3등×1)'];
    for (const p of S.participants) {
      if (p.isBot) {
        S.bets[p.seat] = randomBet3();
        S.betSeats.push(p.seat);
      }
    }
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitBet(seat, rawBet) {
    if (dead || S.phase !== 'bet') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.bets[seat]) return false;
    const clean = emptyCoins();
    let total = 0;
    for (const m of MONSTERS) {
      const v = Math.max(0, Math.min(3, Math.round(Number(rawBet?.[m.id]) || 0)));
      clean[m.id] = v;
      total += v;
    }
    if (total !== 3) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.myLockedBet = { ...clean };
      S.betSeats = [...S.betSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'bet', bet: clean, seq });
      paint();
      return true;
    }

    S.bets[seat] = clean;
    if (seat === mySeat) S.myLockedBet = { ...clean };
    if (!S.betSeats.includes(seat)) S.betSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => !!S.bets[p.seat])) {
      startRaceRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function startRaceRound() {
    S.phase = 'race';
    S.votes = {};
    S.voteSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        const myB = S.bets[p.seat] || emptyCoins();
        const myFav = MONSTERS.slice().sort((a, b) => (myB[b.id] || 0) - (myB[a.id] || 0))[0];
        const leader = MONSTERS.slice().sort((a, b) => S.pos[b.id] - S.pos[a.id])[0];
        if (myB[leader.id] === 0 && S.pos[leader.id] >= 6 && Math.random() < 0.45) {
          S.votes[p.seat] = { monster: leader.id, mode: 'curse' };
        } else {
          S.votes[p.seat] = { monster: myFav.id, mode: 'boost' };
        }
        S.voteSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitVote(seat, monsterId, mode) {
    if (dead || S.phase !== 'race') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.votes[seat]) return false;
    if (!MONSTERS.some((m) => m.id === monsterId)) return false;
    const cleanMode = mode === 'curse' ? 'curse' : 'boost';

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.voteSeats = [...S.voteSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'vote', monster: monsterId, mode: cleanMode, seq });
      paint();
      return true;
    }

    S.votes[seat] = { monster: monsterId, mode: cleanMode };
    if (!S.voteSeats.includes(seat)) S.voteSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => !!S.votes[p.seat])) {
      resolveRaceRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRaceRound() {
    timer.stop();
    const boosts = emptyCoins();
    const curses = emptyCoins();
    for (const v of Object.values(S.votes)) {
      if (v.mode === 'boost') boosts[v.monster] += 1;
      else curses[v.monster] += 1;
    }

    const maxBoost = Math.max(...Object.values(boosts));
    const minPos = Math.min(...Object.values(S.pos));
    const maxPos = Math.max(...Object.values(S.pos));
    const leaders = MONSTERS.filter((m) => S.pos[m.id] === maxPos).map((m) => m.id);

    const moves = {};
    for (const m of MONSTERS) {
      if (S.finishOrder.includes(m.id)) {
        moves[m.id] = 0;
        continue;
      }
      let step = 2;
      if (m.id === 'zombie') step = 2 + (maxBoost > 0 && boosts.zombie === maxBoost ? 1 : 0);
      else if (m.id === 'vampire') step = 2;
      else if (m.id === 'wolf') step = 1 + Math.floor(Math.random() * 4);
      else if (m.id === 'ghost') step = 2 + (S.pos.ghost === minPos ? 2 : 0);
      else if (m.id === 'pumpkin') step = boosts.pumpkin > 0 ? 3 : 1;

      step += boosts[m.id] * 1 - curses[m.id] * 1;
      moves[m.id] = Math.max(0, step);
    }

    // 뱀파이어 흡혈: 단독 1등이 아니면 1등 중 1마리 -1
    if (!S.finishOrder.includes('vampire') && !(leaders.length === 1 && leaders[0] === 'vampire')) {
      const victim = leaders.find((id) => id !== 'vampire' && !S.finishOrder.includes(id));
      if (victim) {
        moves[victim] = Math.max(0, moves[victim] - 1);
        moves.vampire += 1;
      }
    }

    const newlyFinished = [];
    for (const m of MONSTERS) {
      if (S.finishOrder.includes(m.id)) continue;
      S.pos[m.id] = Math.min(GOAL, S.pos[m.id] + moves[m.id]);
      if (S.pos[m.id] >= GOAL) newlyFinished.push({ id: m.id, mv: moves[m.id] });
    }
    newlyFinished.sort((a, b) => b.mv - a.mv);
    for (const f of newlyFinished) S.finishOrder.push(f.id);

    const summary = MONSTERS.map((m) => `${m.ico}+${moves[m.id]}(${S.pos[m.id]}/${GOAL})`).join(' · ');
    S.lastResult = { round: S.round, moves, boosts, curses, summary };
    S.feed.push(`R${S.round}: ${summary}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    if (S.finishOrder.length >= 3 || S.round >= MAX_ROUNDS) {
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
    startRaceRound();
  }

  function finalMonsterRank() {
    const rest = MONSTERS.map((m) => m.id)
      .filter((id) => !S.finishOrder.includes(id))
      .sort((a, b) => S.pos[b] - S.pos[a]);
    return [...S.finishOrder, ...rest];
  }

  function concludeMatch() {
    timer.stop();
    S.phase = 'end';
    const mRank = finalMonsterRank();
    S.finalBets = {};
    for (const p of S.participants) {
      const b = S.bets[p.seat] || emptyCoins();
      S.finalBets[p.seat] = { ...b };
      let pts = 0;
      mRank.forEach((mid, idx) => {
        pts += (b[mid] || 0) * PAYOUTS[idx];
      });
      p.score = pts;
    }

    const sorted = S.participants.slice().sort((a, b) => b.score - a.score);
    const top = sorted[0].score;
    const tops = sorted.filter((p) => p.score === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'monsterrace',
        winner: S.winner,
        participants: sorted.map((p) => ({ ...p })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const opp = sorted.find((p) => p.seat !== 'A') || sorted[0];
      addMatch({
        gameId: 'monsterrace',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.score,
        scoreB: opp.score,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.round, seats: S.participants.length, topMonster: mRank[0] },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'monsterrace',
      phase: S.phase,
      seatsCount: S.seatsCount,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      pos: { ...S.pos },
      finishOrder: S.finishOrder.slice(),
      betSeats: S.betSeats.slice(),
      voteSeats: S.voteSeats.slice(),
      lastResult: S.lastResult,
      finalBets: S.phase === 'end' ? S.finalBets : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'monsterrace' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p })) : [];
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.pos = snap.pos || emptyCoins();
    S.finishOrder = Array.isArray(snap.finishOrder) ? snap.finishOrder.slice() : [];
    S.betSeats = Array.isArray(snap.betSeats) ? snap.betSeats.slice() : [];
    S.voteSeats = Array.isArray(snap.voteSeats) ? snap.voteSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.finalBets = snap.finalBets || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'bet') {
      resetOnlineRecord(S);
      S.myLockedBet = null;
      S.myDraftBet = { zombie: 1, vampire: 1, wolf: 1, ghost: 0, pumpkin: 0 };
    }
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'monsterrace',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '선택할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '호러 레이스 연결 중', '호스트가 5종 몬스터 트랙을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MONSTER RACE · 4~8P</div><h1>호러 레이스</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">5 MONSTERS · SECRET BET &amp; BOOST/CURSE</span>
            <h2>내 몬스터를 밀어주고, 1등의 발목을 잡아라</h2>
            <p>코인 3개를 5종 몬스터에게 비밀 투자(<b>1등 ×5 · 2등 ×3 · 3등 ×1</b>)한 뒤,<br>매 라운드 <b>🚀부스트(+1)</b> 또는 <b>⛓️견제(-1)</b>로 15칸 결승 레이스를 조종하세요!</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참가 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">호러 레이스 시작</button>
        </div>
      </div>`;
      return;
    }

    const used = draftCoinsUsed();
    const myBet = canBetNow();
    const myVote = canVoteNow();
    const mRank = finalMonsterRank();

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'bet'
        ? (myBet
          ? turnBannerHTML({ state: 'mine', label: `코인 3개 비밀 투자 (${used}/3)`, detail: '1등 ×5점 · 2등 ×3점 · 3등 ×1점 배당' })
          : turnBannerHTML({ state: 'wait', label: '투자 완료', detail: '다른 참가자들의 비밀 투자를 기다리는 중…' }))
        : S.phase === 'reveal'
          ? turnBannerHTML({ state: 'mine', label: `R${S.round} 몬스터 질주 완료`, detail: isHost ? '순위를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
          : myVote
            ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${MAX_ROUNDS} 🚀부스트 또는 ⛓️견제 선택`, detail: '내 투자 몬스터를 밀어주거나 선두를 견제하세요!' })
            : turnBannerHTML({ state: 'wait', label: '선택 완료', detail: '다른 참가자들의 선택을 기다리는 중…' });

    const trackHtml = `<div class="mr-tracks">
      ${MONSTERS.map((m) => {
        const pos = S.pos[m.id] || 0;
        const pct = Math.min(100, Math.round((pos / GOAL) * 100));
        const myCoins = !isSpec && S.myLockedBet ? (S.myLockedBet[m.id] || 0) : 0;
        const finIdx = S.finishOrder.indexOf(m.id);
        return `<div class="mr-lane">
          <div class="mr-lhead">
            <span>${m.ico} <b>${m.name}</b> ${myCoins ? `<em class="mr-my">내 🪙${myCoins}</em>` : ''}</span>
            <small>${finIdx >= 0 ? `🏁 ${finIdx + 1}등 완주!` : `${pos}/${GOAL}`}</small>
          </div>
          <div class="mr-bar"><div class="mr-fill" style="width:${pct}%"></div></div>
          <div class="mr-ab">${esc(m.ability)}</div>
        </div>`;
      }).join('')}
    </div>`;

    const betUi = S.phase === 'bet' ? (
      myBet ? `
        <div class="h13-acts">
          <div class="h13-ahead">🪙 코인 3개 배분 (${used}/3)</div>
          ${MONSTERS.map((m) => `
            <div class="mr-brow">
              <span>${m.ico} ${m.name}</span>
              <div class="mr-bctrl">
                <button type="button" class="btn btn-ghost btn-sm" data-mbet="${m.id}:-1" ${S.myDraftBet[m.id] <= 0 ? 'disabled' : ''}>-</button>
                <b>${S.myDraftBet[m.id]}</b>
                <button type="button" class="btn btn-gold btn-sm" data-mbet="${m.id}:1" ${used >= 3 ? 'disabled' : ''}>+</button>
              </div>
            </div>`).join('')}
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="confirm-mbet" ${used === 3 ? '' : 'disabled'}>${used === 3 ? '코인 3개 비밀 투자 확정' : `코인 ${3 - used}개 더 배치`}</button>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 우승 후보에 투자 중입니다…' : '투자를 확정했습니다. 레이스 출발을 기다리는 중…'}</div>`
    ) : '';

    const voteUi = S.phase === 'race' ? (
      myVote ? `
        <div class="h13-acts">
          <div class="h13-ahead">🚀 부스트(+1) 또는 ⛓️ 견제(-1) 선택</div>
          ${MONSTERS.filter((m) => !S.finishOrder.includes(m.id)).map((m) => `
            <div class="mr-brow">
              <span>${m.ico} ${m.name} (${S.pos[m.id]}/${GOAL})</span>
              <div class="mr-bctrl">
                <button type="button" class="btn btn-gold btn-sm" data-mvote="${m.id}:boost">🚀 +1</button>
                <button type="button" class="btn btn-ghost btn-sm" data-mvote="${m.id}:curse">⛓️ -1</button>
              </div>
            </div>`).join('')}
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 부스트·견제를 고르는 중입니다…' : '선택을 마쳤습니다. 이번 라운드 질주를 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 질주 결과</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${MAX_ROUNDS})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const sorted = S.participants.slice().sort((a, b) => b.score - a.score);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      const top3Txt = mRank.slice(0, 3).map((id, i) => `${i + 1}등 ${MONSTERS.find((m) => m.id === id).ico}(×${PAYOUTS[i]})`).join(' · ');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위!' : `${esc(sorted[0].name)} 배당 우승!`}</h2>
        <p>${top3Txt}<br>${sorted.slice(0, 4).map((p, i) => `${i + 1}위 ${esc(p.name)} ${p.score}점`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">MONSTER RACE · ${S.participants.length}P</div><h1>호러 레이스 <small>R${S.round}/${MAX_ROUNDS}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${(S.phase === 'bet' || S.phase === 'race') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'bet' ? '비밀 투자' : '부스트/견제'}</span>
      </div>` : ''}
      ${resultHtml}
      ${trackHtml}
      ${betUi}
      ${voteUi}
      ${revealUi}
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
      if (a === 'rules') { openRules('monsterrace'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('monsterrace', { seats: S.seatsCount, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'confirm-mbet' && canBetNow() && draftCoinsUsed() === 3) {
        submitBet(mySeat, S.myDraftBet);
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 5; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const mb = e.target.closest('[data-mbet]');
    if (mb && !mb.disabled && canBetNow()) {
      const [mid, dStr] = mb.dataset.mbet.split(':');
      const d = Number(dStr) || 0;
      const cur = S.myDraftBet[mid] || 0;
      if (cur + d < 0 || draftCoinsUsed() + d > 3) return;
      S.myDraftBet[mid] = cur + d;
      sfx.tap();
      paint();
      return;
    }

    const mv = e.target.closest('[data-mvote]');
    if (mv && canVoteNow()) {
      const [mid, m] = mv.dataset.mvote.split(':');
      submitVote(mySeat, mid, m);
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
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'bet' && act.seat) {
          const ok = submitBet(act.seat, act.bet);
          if (!ok) { actSync.rejectHost(act, '투자할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
          return;
        }
        if (act.t === 'vote' && act.seat) {
          const ok = submitVote(act.seat, act.monster, act.mode);
          if (!ok) { actSync.rejectHost(act, '선택할 수 없습니다'); publishState(makeSnapshot()); }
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
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
