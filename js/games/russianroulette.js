/* ==========================================================================
   games/russianroulette.js — 러시안 룰렛 (RUSSIAN ROULETTE · 데블스 플랜 S3 · 2~5인)
   · 6칸 리볼버 실린더(실탄 2발 + 공포탄 4발 장전, 남은 수만 공개!)
   · 자기 턴 행동: 🔫 나에게 쏘기(공포탄이면 연속 턴!) / 🎯 상대 지목 사격 / 🔍 약실 스캔(2회 · 본인만 확인) / 🔄 실린더 회전(탄창당 1회)
   · 최후의 생존자 1인이 남으면 즉시 승리!
   · AI 대전 / 온라인 2~5인 + 빈 좌석 AI 채우기 (`priv/{seat}` 스캔 결과 완전 격리)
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

const SEAT_COUNTS = [2, 3, 4, 5];
const LIFE_OPTIONS = [2, 3];
const TIMER_OPTIONS = [0, 15, 25, 40];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론'];

function loadCylinder(liveCount = 2, size = 6) {
  const arr = Array.from({ length: size }, (_, i) => (i < liveCount ? 1 : 0));
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function mountRussianRoulette(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('russianroulette');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  let aiTimer = 0;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'play' | 'end'
    seatsCount: Math.max(2, Math.min(5, Number(isOnline ? roomSet.seats : prefs.seats) || 4)),
    startLives: Number(isOnline ? roomSet.lives : prefs.lives) || 2,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 25) : (prefs.timer ?? 25)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, lives, alive, scans, score }
    hasBots: false,
    chambers: [], // host secret! 1=live, 0=blank (index 0 is next)
    chambersLeft: 6,
    liveLeft: 2,
    magNo: 1,
    turnIdx: 0,
    spunThisTurn: false,
    myPeek: null, // { magNo, chambersLeft, isLive } private!
    lastEvent: '',
    feed: [],
    winner: null,
  };

  function currentP() {
    return S.participants[S.turnIdx] || null;
  }

  function aliveList() {
    return S.participants.filter((p) => p.alive);
  }

  function canActNow() {
    if (dead || isSpec || S.phase !== 'play') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    const cur = currentP();
    return !!(cur && cur.alive && cur.seat === mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play') return;
      if (isOnline && !isHost) return;
      const cur = currentP();
      if (!cur) return;
      const opps = aliveList().filter((p) => p.seat !== cur.seat);
      const target = opps[0] ? opps[0].seat : cur.seat;
      toast('시간 초과 — 자동 사격 처리', 1600);
      fireAt(cur.seat, target);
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
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(2, Math.min(5, Number(S.seatsCount) || 4));
    const seats = SEAT_ORDER.slice(0, cnt);
    const lives = Number(S.startLives) || 2;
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, lives, alive: true, scans: 2, score: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, lives, alive: true, scans: 2, score: 0 });
        }
      }
      if (list.length < 2) {
        bots = true;
        list.push({ seat: 'B', pid: 'bot_B', name: BOT_NAMES[1], isBot: true, lives, alive: true, scans: 2, score: 0 });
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
      lives,
      alive: true,
      scans: 2,
      score: 0,
    }));
  }

  function reloadMag() {
    const live = S.magNo === 1 ? 2 : (Math.random() < 0.5 ? 2 : 3);
    S.chambers = loadCylinder(live, 6);
    S.chambersLeft = S.chambers.length;
    S.liveLeft = S.chambers.filter(Boolean).length;
    S.myPeek = null;
    S.feed.push(`🔄 탄창 #${S.magNo} 장전: 총 6칸 중 실탄 ${S.liveLeft}발!`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
  }

  function startMatch() {
    clearTimeout(aiTimer);
    S.participants = buildParticipants();
    S.phase = 'play';
    S.magNo = 1;
    S.turnIdx = 0;
    S.spunThisTurn = false;
    S.lastEvent = '';
    S.winner = null;
    S.feed = [`러시안 룰렛 시작! 각자 라이프 ${S.startLives} · 최후 생존자 승리`];
    reloadMag();
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
    maybeAiTurn();
  }

  function nextAliveIdx(fromIdx) {
    const n = S.participants.length;
    for (let step = 1; step <= n; step += 1) {
      const idx = (fromIdx + step) % n;
      if (S.participants[idx].alive) return idx;
    }
    return fromIdx;
  }

  function doScan(seat) {
    if (dead || S.phase !== 'play') return false;
    const cur = currentP();
    if (!cur || cur.seat !== seat || cur.scans <= 0 || !S.chambers.length) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'scan', seq });
      paint();
      return true;
    }

    cur.scans -= 1;
    const isLive = S.chambers[0] === 1;
    const peek = { magNo: S.magNo, chambersLeft: S.chambersLeft, isLive };
    if (seat === mySeat) S.myPeek = peek;
    if (isOnline && !cur.isBot) {
      publishPrivate(seat, { gameId: 'russianroulette', peek });
    }
    S.feed.push(`🔍 ${cur.name}님이 약실을 비밀 스캔했습니다 (잔여 스캔 ${cur.scans})`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.tap();
    paint();
    if (isOnline && isHost) flushPublish();
    return true;
  }

  function doSpin(seat) {
    if (dead || S.phase !== 'play') return false;
    const cur = currentP();
    if (!cur || cur.seat !== seat || S.spunThisTurn || S.chambers.length <= 1) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.spunThisTurn = true;
      S.myPeek = null;
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'spin', seq });
      paint();
      return true;
    }

    // 남은 탄창을 무작위로 다시 섞음
    for (let i = S.chambers.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [S.chambers[i], S.chambers[j]] = [S.chambers[j], S.chambers[i]];
    }
    S.spunThisTurn = true;
    S.myPeek = null;
    S.feed.push(`🔄 ${cur.name}님이 실린더를 회전시켰습니다!`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.chip();
    paint();
    if (isOnline && isHost) flushPublish();
    return true;
  }

  function fireAt(seat, targetSeat) {
    if (dead || S.phase !== 'play') return false;
    const cur = currentP();
    const target = S.participants.find((p) => p.seat === targetSeat && p.alive);
    if (!cur || cur.seat !== seat || !target) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.myPeek = null;
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'fire', targetSeat, seq });
      paint();
      return true;
    }

    const bullet = S.chambers.shift();
    S.chambersLeft = S.chambers.length;
    S.liveLeft = S.chambers.filter(Boolean).length;
    S.myPeek = null;
    S.spunThisTurn = false;

    const isSelf = target.seat === cur.seat;
    let keepTurn = false;

    if (bullet === 1) {
      target.lives = Math.max(0, target.lives - 1);
      if (target.lives <= 0) target.alive = false;
      if (!isSelf) cur.score += 2;
      S.lastEvent = `💥 탕!! ${target.name} 실탄 피격! (남은 라이프 ${target.lives}${target.alive ? '' : ' · 탈락!'})`;
      sfx.error();
    } else {
      if (isSelf) {
        cur.score += 1;
        keepTurn = true;
        S.lastEvent = `💨 찰칵(공포탄)! ${cur.name} 자기 사격 생존 → 보너스 연속 턴!`;
      } else {
        S.lastEvent = `💨 찰칵(공포탄)! ${cur.name} → ${target.name} 불발, 턴 종료`;
      }
      sfx.point();
    }
    S.feed.push(S.lastEvent);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    const alive = aliveList();
    if (alive.length <= 1) {
      concludeMatch(alive[0] ? alive[0].seat : cur.seat);
      return true;
    }

    if (S.liveLeft <= 0 || S.chambersLeft <= 0) {
      S.magNo += 1;
      reloadMag();
    }

    if (!keepTurn || !cur.alive) {
      S.turnIdx = nextAliveIdx(S.turnIdx);
    }

    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
    maybeAiTurn();
    return true;
  }

  function maybeAiTurn() {
    if (dead || S.phase !== 'play') return;
    if (isOnline && !isHost) return;
    const cur = currentP();
    if (!cur || !cur.isBot) return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const p = currentP();
      if (!p || !p.isBot) return;
      const opps = aliveList().filter((x) => x.seat !== p.seat);
      const target = opps.slice().sort((a, b) => b.lives - a.lives)[0] || p;
      const liveProb = S.chambersLeft ? S.liveLeft / S.chambersLeft : 0.5;
      // 스캔 확률
      if (p.scans > 0 && S.chambersLeft >= 2 && liveProb > 0.25 && liveProb < 0.75 && Math.random() < 0.4) {
        p.scans -= 1;
        const isLive = S.chambers[0] === 1;
        S.feed.push(`🔍 ${p.name}님이 약실을 비밀 스캔했습니다`);
        fireAt(p.seat, isLive ? target.seat : p.seat);
        return;
      }
      const selfThresh = S.persona === 'aggressive' ? 0.42 : S.persona === 'bluffer' ? 0.5 : 0.34;
      if (liveProb <= selfThresh) fireAt(p.seat, p.seat);
      else fireAt(p.seat, target.seat);
    }, 520);
  }

  function concludeMatch(winSeat) {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.winner = winSeat;

    if (winSeat === mySeat || (!isOnline && winSeat === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'russianroulette',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: (p.alive ? 100 : 0) + p.lives * 10 + p.score })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const bestOpp = S.participants.filter((p) => p.seat !== 'A').sort((a, b) => b.lives - a.lives)[0];
      addMatch({
        gameId: 'russianroulette',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : 'B',
        scoreA: me.lives,
        scoreB: bestOpp ? bestOpp.lives : 0,
        names: { A: me.name, B: bestOpp ? bestOpp.name : 'AI' },
        meta: { seats: S.participants.length, mags: S.magNo, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'russianroulette',
      phase: S.phase,
      seatsCount: S.seatsCount,
      startLives: S.startLives,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      chambersLeft: S.chambersLeft,
      liveLeft: S.liveLeft,
      magNo: S.magNo,
      turnIdx: S.turnIdx,
      spunThisTurn: S.spunThisTurn,
      lastEvent: S.lastEvent,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'russianroulette' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.startLives = snap.startLives;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p })) : [];
    S.hasBots = !!snap.hasBots;
    S.chambersLeft = snap.chambersLeft ?? 6;
    S.liveLeft = snap.liveLeft ?? 0;
    S.magNo = snap.magNo || 1;
    S.turnIdx = snap.turnIdx || 0;
    S.spunThisTurn = !!snap.spunThisTurn;
    S.lastEvent = snap.lastEvent || '';
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (S.myPeek && (S.myPeek.magNo !== S.magNo || S.myPeek.chambersLeft !== S.chambersLeft)) {
      S.myPeek = null;
    }
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'russianroulette',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: (p.alive ? 100 : 0) + p.lives * 10 + p.score })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 행동할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '러시안 룰렛 연결 중', '호스트가 리볼버에 실탄을 장전하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">RUSSIAN ROULETTE · 2~5P</div><h1>러시안 룰렛</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">CHAMBER PROBABILITY · SCAN &amp; SPIN PSYCHOLOGY</span>
            <h2>확률과 스캔으로 최후의 1인이 되어라</h2>
            <p>6칸 리볼버에 실탄과 공포탄이 섞여 장전됩니다. <b>나에게 쏴 공포탄이면 보너스 연속 턴!</b><br>🔍약실 스캔(2회)과 🔄실린더 회전으로 상대를 겨냥해 최후의 생존자가 되세요.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참가 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">시작 라이프</div>
            <div class="seg">${LIFE_OPTIONS.map((l) => `<button type="button" data-lives="${l}" class="${S.startLives === l ? 'is-active gold' : ''}">❤️ ${l}칸</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">러시안 룰렛 시작</button>
        </div>
      </div>`;
      return;
    }

    const cur = currentP();
    const myTurn = canActNow();
    const livePct = S.chambersLeft ? Math.round((S.liveLeft / S.chambersLeft) * 100) : 0;

    const tb = S.phase === 'end'
      ? ''
      : myTurn
        ? turnBannerHTML({ state: 'mine', label: '내 차례 — 방아쇠 선택!', detail: `실탄 확률 ${livePct}% (${S.liveLeft}/${S.chambersLeft}) · 나에게 공포탄 시 연속 턴!` })
        : turnBannerHTML({ state: 'opp', label: `${cur ? esc(cur.name) : ''} 차례`, detail: '방아쇠를 겨누는 중…' });

    const cylHtml = `
      <div class="rr-cyl">
        <div class="rr-cmeta">
          <span>탄창 #${S.magNo}</span>
          <b>💥 실탄 ${S.liveLeft} / 남은 ${S.chambersLeft}칸 (${livePct}%)</b>
        </div>
        <div class="rr-slots">
          ${Array.from({ length: 6 }, (_, i) => `<span class="rr-dot ${i < S.chambersLeft ? 'is-in' : 'is-spent'} ${i === 0 && S.chambersLeft > 0 ? 'is-next' : ''}"></span>`).join('')}
        </div>
        ${S.myPeek ? `<div class="rr-peek ${S.myPeek.isLive ? 'is-live' : 'is-blank'}">🔍 스캔 결과(나만 보임): 다음 약실은 <b>${S.myPeek.isLive ? '💥 실탄!' : '💨 공포탄(안전)'}</b></div>` : ''}
        ${S.lastEvent ? `<div class="rr-ev">${esc(S.lastEvent)}</div>` : ''}
      </div>`;

    const seatsHtml = `<div class="fhl-seats">
      ${S.participants.map((p, i) => `
        <div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'play' && i === S.turnIdx ? 'is-done' : ''} ${p.alive ? '' : 'rr-dead'}">
          <span class="fhl-sname">${esc(p.name)}</span>
          <b>${p.alive ? '❤️'.repeat(p.lives) : '💀 탈락'}</b>
          <small>스캔 ${p.scans}</small>
        </div>`).join('')}
    </div>`;

    const actHtml = S.phase === 'play' && myTurn && cur ? (() => {
      const opps = aliveList().filter((p) => p.seat !== mySeat);
      return `<div class="rr-acts">
        <div class="rr-tools">
          <button type="button" class="btn btn-ghost btn-sm" data-act="scan" ${cur.scans > 0 && !S.myPeek ? '' : 'disabled'}>🔍 약실 스캔 (${cur.scans})</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="spin" ${!S.spunThisTurn && S.chambersLeft > 1 ? '' : 'disabled'}>🔄 실린더 회전</button>
        </div>
        <button type="button" class="btn btn-gold btn-block" data-fire="${mySeat}">🔫 나에게 쏘기 (공포탄 시 보너스 턴!)</button>
        <div class="rr-targets">
          ${opps.map((o) => `<button type="button" class="btn btn-ghost" data-fire="${o.seat}">🎯 ${esc(o.name)} 겨냥</button>`).join('')}
        </div>
      </div>`;
    })() : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const winP = S.participants.find((p) => p.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${winP ? esc(winP.name) : ''} 최후 생존 승리!</h2>
        <p>탄창 ${S.magNo}회전 만에 최후의 생존자가 가려졌습니다.</p>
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
        <div class="ghead-title"><div class="k">RUSSIAN ROULETTE · ${S.participants.length}P</div><h1>러시안 룰렛 <small>#${S.magNo}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'play' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">방아쇠 결정</span>
      </div>` : ''}
      ${seatsHtml}
      ${cylHtml}
      ${resultHtml}
      ${actHtml}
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
      if (a === 'rules') { openRules('russianroulette'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('russianroulette', { seats: S.seatsCount, lives: S.startLives, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'scan' && canActNow()) { doScan(mySeat); return; }
      if (a === 'spin' && canActNow()) { doSpin(mySeat); return; }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const lb = e.target.closest('[data-lives]');
      if (lb) { sfx.tap(); S.startLives = Number(lb.dataset.lives) || 2; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const fb = e.target.closest('[data-fire]');
    if (fb && canActNow()) {
      fireAt(mySeat, fb.dataset.fire);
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
        if (act.t === 'scan' && act.seat) {
          const ok = doScan(act.seat);
          if (!ok) { actSync.rejectHost(act, '스캔할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
          return;
        }
        if (act.t === 'spin' && act.seat) {
          const ok = doSpin(act.seat);
          if (!ok) { actSync.rejectHost(act, '회전할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
          return;
        }
        if (act.t === 'fire' && act.seat) {
          const ok = fireAt(act.seat, act.targetSeat);
          if (!ok) { actSync.rejectHost(act, '사격할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'russianroulette' || dead) return;
        S.myPeek = priv.peek || null;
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
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
