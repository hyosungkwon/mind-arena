/* ==========================================================================
   games/elevator.js — 엘리베이터 게임 (ELEVATOR · 더 지니어스 S2 11회전 · 3~8인)
   · 1~6층 건물에서 총 7라운드 동안 진행하는 동시 선택 예측 + 혼잡 봉쇄 심리전!
   · 매 라운드 공개 봉쇄 층(blocked) 1곳이 발표되고, 좌석별 비공개 목표 층(target · priv/{seat})이 배정된다.
   · 전원 비공개로 이동할 층(calls)을 동시 선택 → 공개 후 층별 인원 집계:
     - 같은 층에 3인 이상 몰리면 🚫 혼잡 봉쇄(0점)!
     - 혼잡이 아닌 층 중 자신의 목표 층에 정확히 도착한 사람만 득점(단독 +3점 · 2인 동승 +2점 · 도착 횟수 +1)
   · 7라운드 누적 점수 최고 1인 승리 (동점 시 목표 층 도착 횟수 → 공동 우승)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [3, 4, 5, 6, 7, 8];
const FLOORS = [1, 2, 3, 4, 5, 6];
const ROUNDS_TOTAL = 7;
const JAM_LIMIT = 3;
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

function openFloors(blocked) {
  const bSet = new Set(blocked || []);
  return FLOORS.filter((f) => !bSet.has(f));
}

/** AI 휴리스틱: 직전 선택 분포(prevDist)를 보고 과밀 예상 층 회피/견제 + 성향별 잡음 */
function pickBotFloor(target, blocked, prevDist, persona, level) {
  const avail = openFloors(blocked);
  if (!avail.length) return 1;
  const dist = prevDist || {};
  /* 기존 휴리스틱 선택을 최선 후보로 두고, 난이도 계층(botPick)이 잡음·실수율만 얹는다 */
  const h = heuristicFloor(target, avail, dist, persona);
  return botPick(avail, (f) => (f === h ? 10 : 0) + (f === target ? 3 : 0) - (Number(dist[f]) || 0), { level, persona });
}

function heuristicFloor(target, avail, dist, persona) {
  const targetLoad = Number(dist[target]) || 0;

  // 기본은 목표 층 진입. 단, 직전 라운드 과밀(2인+) 층이면 성향별로 회피하거나 견제 선택
  const dodgeProb = persona === 'cautious'
    ? (targetLoad >= 2 ? 0.36 : 0.08)
    : persona === 'aggressive'
      ? (targetLoad >= 3 ? 0.25 : 0.14)
      : (targetLoad >= 2 ? 0.42 : 0.26);

  if (Math.random() < dodgeProb) {
    const others = avail.filter((f) => f !== target);
    if (others.length) {
      if (persona === 'aggressive') {
        // 직전 인기 층에 뛰어들어 3인 혼잡 봉쇄 유발 시도
        others.sort((a, b) => (Number(dist[b]) || 0) - (Number(dist[a]) || 0));
        return others[0];
      }
      // 한산한 층 우선 회피
      others.sort((a, b) => (Number(dist[a]) || 0) - (Number(dist[b]) || 0));
      return others[0];
    }
  }
  return avail.includes(target) ? target : avail[0];
}

export function mountElevator(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('elevator');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'call' | 'reveal' | 'end'
    seatsCount: Math.max(3, Math.min(8, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 5)),
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 25,
    persona: saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    participants: [], // { seat, pid, name, isBot, score, hits }
    hasBots: false,
    round: 1,
    roundsTotal: ROUNDS_TOTAL,
    floor: {}, // { seat: 1..6 } (공개 현재 층)
    blocked: [], // [blockedFloor] (공개 봉쇄 층)
    prevDist: {}, // 직전 라운드 층별 인원 분포 (공개)
    targets: {}, // 호스트 전용 비공개 목표 층 (`priv/{seat}` 격리!)
    calls: {}, // 호스트 전용 비공개 이동 선택 (`stateB` 절대 미포함!)
    calledSeats: [],
    myPriv: null, // 게스트 전용 { gameId, round, target, myCall }
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, score: 0, hits: 0 };
  }

  function myTargetFloor() {
    if (!isOnline || isHost) return S.targets[mySeat] ?? null;
    return (S.myPriv && S.myPriv.round === S.round && S.myPriv.target != null) ? S.myPriv.target : null;
  }

  function myCalledFloor() {
    if (!isOnline || isHost) return S.calls[mySeat] ?? null;
    return (S.myPriv && S.myPriv.round === S.round && S.myPriv.myCall != null) ? S.myPriv.myCall : null;
  }

  function pushPrivateTargets(targetSeat = null) {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (p.isBot || p.seat === 'A') continue;
      if (targetSeat && p.seat !== targetSeat) continue;
      publishPrivate(p.seat, {
        gameId: 'elevator',
        round: S.round,
        target: S.targets[p.seat],
        myCall: S.calls[p.seat] != null ? S.calls[p.seat] : null,
      });
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'call' || (isOnline && !isHost)) return;
      const avail = openFloors(S.blocked);
      S.participants.filter((p) => !p.isBot && !S.calls[p.seat]).forEach((p) => {
        S.calls[p.seat] = avail.includes(S.targets[p.seat]) ? S.targets[p.seat] : avail[0];
        if (!S.calledSeats.includes(p.seat)) S.calledSeats.push(p.seat);
      });
      toast('시간 초과 · 미선택 참가자 목표 층 자동 호출', 1300);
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
    if (dead || S.phase !== 'call' || !S.timerSec || modalPaused || (isOnline && !isHost)) { timer.stop(); return; }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'call') timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    const cnt = Math.max(3, Math.min(8, S.seatsCount));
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
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, score: 0, hits: 0 });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, score: 0, hits: 0 }); }
      }
      while (list.length < 3) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, score: 0, hits: 0 });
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
      score: 0,
      hits: 0,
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
    S.floor = {};
    S.participants.forEach((p) => { S.floor[p.seat] = 1; });
    S.blocked = [];
    S.prevDist = {};
    S.lastReveal = null;
    S.winner = null;
    S.winners = [];
    beginRound();
  }

  function beginRound() {
    S.phase = 'call';
    S.calls = {};
    S.calledSeats = [];
    S.lastReveal = null;

    // 직전 봉쇄 층과 다른 층 1곳을 공개 봉쇄
    const prevBlock = S.blocked[0] || 0;
    const blockPool = FLOORS.filter((f) => f !== prevBlock);
    const blockedFloor = blockPool[Math.floor(Math.random() * blockPool.length)];
    S.blocked = [blockedFloor];

    // 좌석별 비공개 목표 층 배정 (봉쇄 층 제외 5개 층 중 무작위)
    const avail = openFloors(S.blocked);
    S.targets = {};
    for (const p of S.participants) {
      S.targets[p.seat] = avail[Math.floor(Math.random() * avail.length)];
    }

    // AI 봇 동시 선택 준비
    for (const p of S.participants) {
      if (p.isBot) {
        S.calls[p.seat] = pickBotFloor(S.targets[p.seat], S.blocked, S.prevDist, S.persona, S.botLevel);
        S.calledSeats.push(p.seat);
      }
    }

    pushPrivateTargets();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitCall(seat, rawFloor) {
    if (dead || S.phase !== 'call') return false;
    const fl = Number(rawFloor);
    if (!FLOORS.includes(fl) || S.blocked.includes(fl)) return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.calls[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.calledSeats = [...new Set([...S.calledSeats, mySeat])];
      S.myPriv = { ...(S.myPriv || {}), myCall: fl, round: S.round };
      sfx.place();
      sendAction({ t: 'call', floor: fl, round: S.round, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.calls[seat] = fl;
    if (!S.calledSeats.includes(seat)) S.calledSeats.push(seat);
    if (seat !== 'A') pushPrivateTargets(seat);
    sfx.place();

    if (S.participants.every((x) => !!S.calls[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const byFloor = {};
    for (const f of FLOORS) byFloor[f] = [];
    for (const p of S.participants) {
      const fl = S.calls[p.seat] || openFloors(S.blocked)[0];
      S.floor[p.seat] = fl;
      byFloor[fl].push(p);
    }

    const dist = {};
    const jammedFloors = [];
    for (const f of FLOORS) {
      dist[f] = byFloor[f].length;
      if (byFloor[f].length >= JAM_LIMIT) jammedFloors.push(f);
    }
    S.prevDist = dist;

    const rows = [];
    let scorers = 0;
    for (const p of S.participants) {
      const chosen = S.floor[p.seat];
      const target = S.targets[p.seat];
      const countHere = byFloor[chosen].length;
      const jammed = countHere >= JAM_LIMIT;
      const matched = chosen === target;
      let gain = 0;
      let note = '';
      if (jammed) {
        note = `🚫 ${chosen}F 혼잡 봉쇄 (${countHere}인 · 0점)`;
      } else if (matched) {
        gain = countHere === 1 ? 3 : 2;
        p.score += gain;
        p.hits += 1;
        scorers += 1;
        note = countHere === 1 ? `🎯 ${chosen}F 단독 적중 (+3점)` : `🎯 ${chosen}F 동승 적중 (+2점)`;
      } else {
        note = `${chosen}F 이동 (목표 ${target}F · 0점)`;
      }
      rows.push({ seat: p.seat, name: p.name, chosen, target, jammed, matched, gain, note, score: p.score, hits: p.hits });
    }

    const floorSummary = FLOORS.slice().reverse().map((f) => ({
      floor: f,
      blocked: S.blocked.includes(f),
      jammed: byFloor[f].length >= JAM_LIMIT,
      count: byFloor[f].length,
      riders: byFloor[f].map((x) => x.name),
    }));

    const headline = jammedFloors.length
      ? `🚫 ${jammedFloors.map((f) => `${f}F`).join('·')} 혼잡 봉쇄(3인+)! ${scorers ? `${scorers}명 목표 적중` : '득점자 없음'}`
      : scorers
        ? `🛗 ${scorers}명 목표 층 적중 성공!`
        : '🛗 이번 라운드 목표 층 적중자가 없습니다.';

    if (jammedFloors.length && !scorers) sfx.error();
    else if (scorers) sfx.point();
    else sfx.draw();

    S.lastReveal = { round: S.round, headline, floorSummary, rows };

    if (S.round >= S.roundsTotal) {
      const sorted = S.participants.slice().sort((a, b) => (b.score - a.score) || (b.hits - a.hits));
      const top = sorted[0];
      S.winners = sorted.filter((x) => x.score === top.score && x.hits === top.hits).map((x) => x.seat);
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
          gameId: 'elevator',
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
    const bestOther = others.length ? Math.max(...others.map((p) => p.score)) : 0;
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'elevator',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.score,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function hostStateKey() {
    return (isOnline && isHost && room && room.code) ? `ma_el_host_${room.code}` : '';
  }

  function saveHostPrivateState() {
    const k = hostStateKey();
    if (!k) return;
    try {
      sessionStorage.setItem(k, JSON.stringify({
        round: S.round,
        targets: S.targets,
        calls: S.calls,
      }));
    } catch { /* noop */ }
  }

  function restoreHostFromSnapshot(snap) {
    if (!snap || snap.gameId !== 'elevator' || !snap.phase || snap.phase === 'end' || snap.phase === 'setup') return false;
    actSync.restoreHostFromSnapshot(snap);
    S.phase = snap.phase;
    S.roundsTotal = snap.roundsTotal || ROUNDS_TOTAL;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.floor = snap.floor || {};
    S.blocked = Array.isArray(snap.blocked) ? snap.blocked : [];
    S.prevDist = snap.prevDist || {};
    S.calledSeats = Array.isArray(snap.calledSeats) ? snap.calledSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || S.timerSec;
    S.targets = {};
    S.calls = {};
    const k = hostStateKey();
    if (k) {
      try {
        const raw = sessionStorage.getItem(k);
        const savedPriv = raw ? JSON.parse(raw) : null;
        if (savedPriv && Number(savedPriv.round) === S.round) {
          S.targets = savedPriv.targets || {};
          S.calls = savedPriv.calls || {};
        }
      } catch { /* noop */ }
    }
    const avail = openFloors(S.blocked);
    for (const p of S.participants) {
      if (S.targets[p.seat] == null) S.targets[p.seat] = avail[Math.floor(Math.random() * avail.length)];
      if (p.isBot && S.phase === 'call' && S.calls[p.seat] == null) {
        S.calls[p.seat] = pickBotFloor(S.targets[p.seat], S.blocked, S.prevDist, S.persona, S.botLevel);
        if (!S.calledSeats.includes(p.seat)) S.calledSeats.push(p.seat);
      }
    }
    saveHostPrivateState();
    pushPrivateTargets();
    flushPublish(makeSnapshot());
    syncTimer();
    paint();
    return true;
  }

  function makeSnapshot() {
    // 마스킹 엄수: targets·calls는 절대 stateB에 싣지 않는다!
    saveHostPrivateState();
    return {
      gameId: 'elevator',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      floor: S.floor,
      blocked: S.blocked,
      prevDist: S.prevDist,
      calledSeats: S.calledSeats,
      lastReveal: S.phase === 'call' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'elevator' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'call';
    S.roundsTotal = snap.roundsTotal || ROUNDS_TOTAL;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.floor = snap.floor || {};
    S.blocked = Array.isArray(snap.blocked) ? snap.blocked : [];
    S.prevDist = snap.prevDist || {};
    S.calledSeats = Array.isArray(snap.calledSeats) ? snap.calledSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'call') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'elevator',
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
      renderConnecting(root, '엘리베이터 게임 연결 중', '호스트가 비공개 목표 층과 봉쇄 층을 배정하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">ELEVATOR · 3~8P · 7R</div><h1>엘리베이터 게임</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <h2>혼잡을 피해 비밀 목표 층에 도착하세요</h2>
            <p>7라운드 동안 매 라운드 봉쇄 층을 피해 1~6층 중 1곳을 동시 비밀 선택합니다. 내 비공개 목표 층에 정확히 도착하면 득점(+3 단독 / +2 동승), 같은 층에 3인 이상 몰리면 혼잡 봉쇄로 전원 0점!</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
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

    const isCall = S.phase === 'call';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const target = myTargetFloor();
    const myCall = myCalledFloor();
    const already = isCall && S.calledSeats.includes(mySeat);
    const canCall = isCall && !already && !actSync.isLocked();
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => (b.score - a.score) || (b.hits - a.hits));
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">ELEVATOR · R${S.round}/${S.roundsTotal}</div><h1>엘리베이터 게임</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canCall
        ? { state: 'mine', label: '층 비밀 선택', detail: `목표 ${target ? `${target}F` : '?'} · 3인 이상 모이면 혼잡 0점!` }
        : { state: 'wait', label: isRev ? '층 이동 공개' : '선택 완료', detail: isRev ? (rev ? rev.headline : '') : `${myCall ? `${myCall}F 호출 완료` : '전송 중'} · 다른 탑승자 대기 중…` })}

      ${isCall && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">R${S.round}</span>
      </div>` : ''}

      <div class="el-mission">
        <div class="el-m-box">
          <span>내 비공개 목표 층</span>
          <b>${target ? `${target}F` : '배정 중'}</b>
        </div>
        <div class="el-m-box is-block">
          <span>이번 라운드 봉쇄 층</span>
          <b>${S.blocked.length ? `${S.blocked[0]}F 🚫` : '없음'}</b>
        </div>
      </div>

      ${isCall ? `<div class="el-shaft">
        ${FLOORS.slice().reverse().map((f) => {
          const isBlk = S.blocked.includes(f);
          const isTgt = target === f;
          const isPicked = myCall === f;
          const prevCnt = Number(S.prevDist[f]) || 0;
          return `<button type="button" class="el-floor-btn ${isBlk ? 'is-blocked' : ''} ${isTgt ? 'is-target' : ''} ${isPicked ? 'is-picked' : ''}" data-floor="${f}" ${isBlk || !canCall ? 'disabled' : ''}>
            <span class="el-f-num">${f}F</span>
            <span class="el-f-meta">${isBlk ? '봉쇄 (출입 불가)' : (isTgt ? '★ 내 목표 층 (+3 / +2)' : '이동·견제 가능')}</span>
            <span class="el-f-prev">${S.round > 1 ? `직전 ${prevCnt}명` : '대기'}</span>
          </button>`;
        }).join('')}
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="el-rev-grid">
          ${rev.floorSummary.map((fs) => `<div class="el-rev-row ${fs.blocked ? 'is-blocked' : ''} ${fs.jammed ? 'is-jammed' : ''}">
            <span class="el-rev-fl">${fs.floor}F</span>
            <span class="el-rev-riders">${fs.blocked ? '🚫 봉쇄' : (fs.riders.length ? fs.riders.map(esc).join(', ') : '비어 있음')}</span>
            <span class="el-rev-cnt">${fs.blocked ? '—' : (fs.jammed ? `혼잡 ${fs.count}인` : `${fs.count}인`)}</span>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isCall && S.calledSeats.includes(p.seat);
          const curF = S.floor[p.seat] || 1;
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">⭐ ${p.score}점</span>
            </div>
            <div class="soc-p-sub">${isCall ? `${curF}F 대기 · ${done ? '호출 ✓' : '선택 중…'}` : `현재 ${curF}F · 적중 ${p.hits}회`}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 우승`}</h2>
        <p class="rc-sub">${S.roundsTotal}라운드 종료 · 최다 ${pOf(S.winners[0]).score}점 (적중 ${pOf(S.winners[0]).hits}회)</p>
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
      if (a === 'rules') { openRules('elevator'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setPref('lastBotLevel', S.botLevel);
          setMatchPrefs('elevator', { seats: S.seatsCount, timer: S.timerSec, botLevel: S.botLevel });
        }
        startMatch();
        return;
      }
    }
    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 5; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const lb = e.target.closest('[data-botlevel]');
      if (lb) { sfx.tap(); S.botLevel = botLevelById(lb.dataset.botlevel).id; setPref('lastBotLevel', S.botLevel); setMatchPrefs('elevator', { botLevel: S.botLevel }); paint(); return; }
      return;
    }
    const flBtn = e.target.closest('[data-floor]');
    if (flBtn && S.phase === 'call') {
      submitCall(mySeat, flBtn.dataset.floor);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushPrivateTargets(act.seat || null); flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'call' && act.seat) {
          if (act.round == null || Number(act.round) === S.round) {
            ok = submitCall(act.seat, act.floor);
          }
        } else if (act.t === 'rematch' && S.phase === 'end') {
          startMatch();
          ok = true;
        }
        if (!ok && act.seq) {
          actSync.rejectHost(act, '선택이 마감되었거나 유효하지 않은 층입니다');
          flushPublish(makeSnapshot());
        }
      }));
      if (!(room.isReconnect && restoreHostFromSnapshot(room.restoredSnapshot))) {
        startMatch();
      }
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      if (!room.isSpectator) {
        unsubs.push(room.onPrivate((priv) => {
          if (!priv || priv.gameId !== 'elevator' || dead) return;
          S.myPriv = priv;
          paint();
        }));
      }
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
