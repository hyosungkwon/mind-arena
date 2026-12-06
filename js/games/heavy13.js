/* ==========================================================================
   games/heavy13.js — 무거운 13 (HEAVY 13 · 데블스 플랜 S3 감옥매치 · 3~6인)
   · 한계 무게 13kg 저울 위에 순서대로 바위(1·2·3·4kg)를 비밀로 올리는 치킨게임!
   · 자기 턴 행동: 🪨 바위 1개 비밀 투하 / 🚨 "13kg 초과!" 의심(계측) 선언
   · 계측 결과 합 > 13이면 직전 투하자 라이프 -1! 합 ≤ 13이면 의심 선언자 라이프 -1!
   · 합이 16 이상이 되거나 바위 7개 도달 시 저울 과부하 붕괴 → 직전 투하자 라이프 -1!
   · AI 대전 / 온라인 3~6인 + 빈 좌석 AI 채우기 (실제 무게 합 완벽 마스킹 + actSeq)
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

const SEAT_COUNTS = [3, 4, 5, 6];
const LIFE_OPTIONS = [2, 3];
const TIMER_OPTIONS = [0, 15, 25, 40];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];
const WEIGHTS = [1, 2, 3, 4];
const LIMIT = 13;

export function mountHeavy13(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('heavy13');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  let aiTimer = 0;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'play' | 'reveal' | 'end'
    seatsCount: Math.max(3, Math.min(6, Number(isOnline ? roomSet.seats : prefs.seats) || 4)),
    startLives: Number(isOnline ? roomSet.lives : prefs.lives) || 2,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 25) : (prefs.timer ?? 25)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, lives, alive, score }
    hasBots: false,
    round: 1,
    turnIdx: 0,
    stones: [], // host secret: [{ seat, name, w }]
    publicLogs: [], // public: [{ seat, name }] (무게 미공개!)
    lastPlacerSeat: null,
    myDroppedSum: 0, // 내가 이번 라운드 올린 무게 합 (로컬 메모리)
    lastReveal: null, // { stones, total, reason, loserSeat }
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
      toast('시간 초과 — 1kg 자동 투하', 1600);
      dropStone(cur.seat, 1);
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
    const cnt = Math.max(3, Math.min(6, Number(S.seatsCount) || 4));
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, lives, alive: true, score: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, lives, alive: true, score: 0 });
        }
      }
      if (list.length < 3) {
        for (let i = list.length; i < 3; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, lives, alive: true, score: 0 });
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
      lives,
      alive: true,
      score: 0,
    }));
  }

  function nextAliveIdx(fromIdx) {
    const n = S.participants.length;
    for (let step = 1; step <= n; step += 1) {
      const idx = (fromIdx + step) % n;
      if (S.participants[idx].alive) return idx;
    }
    return fromIdx;
  }

  function startMatch() {
    clearTimeout(aiTimer);
    S.participants = buildParticipants();
    S.round = 1;
    S.turnIdx = 0;
    S.lastReveal = null;
    S.winner = null;
    S.feed = [`무거운 13 시작! 한계 ${LIMIT}kg 저울 · 최후 생존자 승리`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound();
  }

  function startRound() {
    clearTimeout(aiTimer);
    S.phase = 'play';
    S.stones = [];
    S.publicLogs = [];
    S.lastPlacerSeat = null;
    S.myDroppedSum = 0;
    if (!S.participants[S.turnIdx]?.alive) S.turnIdx = nextAliveIdx(S.turnIdx);
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
    maybeAiTurn();
  }

  function dropStone(seat, rawW) {
    if (dead || S.phase !== 'play') return false;
    const cur = currentP();
    const w = Number(rawW);
    if (!cur || cur.seat !== seat || !WEIGHTS.includes(w)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.myDroppedSum += w;
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'drop', w, seq });
      paint();
      return true;
    }

    S.stones.push({ seat: cur.seat, name: cur.name, w });
    S.publicLogs.push({ seat: cur.seat, name: cur.name });
    S.lastPlacerSeat = cur.seat;
    if (cur.seat === mySeat) S.myDroppedSum += w;
    cur.score += 1;
    sfx.tap();

    const total = S.stones.reduce((acc, s) => acc + s.w, 0);
    S.feed.push(`🪨 ${cur.name}님이 바위를 비밀 투하했습니다 (총 ${S.stones.length}개)`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    // 과부하 붕괴(합 ≥ 17 또는 7개 도달)
    if (total >= 17 || S.stones.length >= 7) {
      revealScale(cur.seat, `💥 저울 과부하 붕괴! (실제 합 ${total}kg) → ${cur.name} 라이프 -1`);
      return true;
    }

    S.turnIdx = nextAliveIdx(S.turnIdx);
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
    maybeAiTurn();
    return true;
  }

  function callOverload(seat) {
    if (dead || S.phase !== 'play' || !S.lastPlacerSeat || S.stones.length === 0) return false;
    const cur = currentP();
    if (!cur || cur.seat !== seat) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'call', seq });
      paint();
      return true;
    }

    const total = S.stones.reduce((acc, s) => acc + s.w, 0);
    const prevP = S.participants.find((p) => p.seat === S.lastPlacerSeat);
    if (total > LIMIT) {
      cur.score += 2;
      revealScale(S.lastPlacerSeat, `🚨 의심 적중! 실제 합 ${total}kg (>13kg) → ${prevP ? prevP.name : ''} 라이프 -1!`);
    } else {
      revealScale(cur.seat, `❌ 의심 실패! 실제 합 ${total}kg (≤13kg) → 선언자 ${cur.name} 라이프 -1!`);
    }
    return true;
  }

  function revealScale(loserSeat, reason) {
    timer.stop();
    clearTimeout(aiTimer);
    const total = S.stones.reduce((acc, s) => acc + s.w, 0);
    const loser = S.participants.find((p) => p.seat === loserSeat);
    if (loser) {
      loser.lives = Math.max(0, loser.lives - 1);
      if (loser.lives <= 0) loser.alive = false;
    }
    S.lastReveal = {
      round: S.round,
      stones: S.stones.map((s) => ({ ...s })),
      total,
      reason,
      loserSeat,
    };
    S.feed.push(reason);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.error();

    const alive = aliveList();
    if (alive.length <= 1) {
      concludeMatch(alive[0] ? alive[0].seat : loserSeat);
      return;
    }
    S.phase = 'reveal';
    S.turnIdx = nextAliveIdx(S.turnIdx);
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function nextRound() {
    if (dead || S.phase !== 'reveal') return;
    if (isOnline && !isHost) return;
    S.round += 1;
    startRound();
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
      // 공정 AI: 자기 투하분 + 타인 평균(2.4kg)으로 합 추정
      const est = S.stones.reduce((acc, s) => acc + (s.seat === p.seat ? s.w : 2.4), 0);
      const callBias = S.persona === 'cautious' ? 12.2 : S.persona === 'aggressive' ? 13.6 : 12.8;
      if (S.stones.length >= 4 && est + (Math.random() * 2 - 1) > callBias) {
        callOverload(p.seat);
        return;
      }
      // 남은 여유에 따라 무게 선택
      const slack = LIMIT - est;
      let w;
      if (slack >= 6) w = S.persona === 'aggressive' ? 4 : (Math.random() < 0.5 ? 3 : 4);
      else if (slack >= 3) w = Math.random() < 0.5 ? 2 : 3;
      else w = Math.random() < 0.7 ? 1 : 2;
      dropStone(p.seat, w);
    }, 480);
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
        gameId: 'heavy13',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: (p.alive ? 100 : 0) + p.lives * 10 + p.score })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const bestOpp = S.participants.filter((p) => p.seat !== 'A').sort((a, b) => b.lives - a.lives)[0];
      addMatch({
        gameId: 'heavy13',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : 'B',
        scoreA: me.lives,
        scoreB: bestOpp ? bestOpp.lives : 0,
        names: { A: me.name, B: bestOpp ? bestOpp.name : 'AI' },
        meta: { rounds: S.round, seats: S.participants.length, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'heavy13',
      phase: S.phase,
      seatsCount: S.seatsCount,
      startLives: S.startLives,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      turnIdx: S.turnIdx,
      publicLogs: S.publicLogs.slice(),
      lastPlacerSeat: S.lastPlacerSeat,
      lastReveal: S.lastReveal,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'heavy13' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const newRound = snap.round !== S.round || (snap.phase === 'play' && S.phase !== 'play');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.startLives = snap.startLives;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p })) : [];
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.turnIdx = snap.turnIdx || 0;
    S.publicLogs = Array.isArray(snap.publicLogs) ? snap.publicLogs.slice() : [];
    S.lastPlacerSeat = snap.lastPlacerSeat || null;
    S.lastReveal = snap.lastReveal || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (newRound) S.myDroppedSum = 0;
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'heavy13',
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
      renderConnecting(root, '무거운 13 연결 중', '호스트가 13kg 저울을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">HEAVY 13 · 3~6P</div><h1>무거운 13</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SECRET WEIGHT SCALE · CHICKEN GAME</span>
            <h2>13kg을 넘길 것인가, 의심할 것인가</h2>
            <p>순서대로 <b>1~4kg 바위를 저울에 비밀 투하</b>합니다. 총합은 계측 전까지 비공개!<br>이미 <b>13kg 초과</b>라고 판단되면 🚨의심 선언! 맞으면 직전 투하자, 틀리면 선언자가 라이프를 잃습니다.</p>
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
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">무거운 13 시작</button>
        </div>
      </div>`;
      return;
    }

    const cur = currentP();
    const myTurn = canActNow();
    const stoneCnt = S.publicLogs.length;

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 저울 계측 공개!`, detail: isHost ? '결과를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myTurn
          ? turnBannerHTML({ state: 'mine', label: '내 차례 — 바위 투하 또는 의심!', detail: `저울 위 바위 ${stoneCnt}개 (내가 올린 합 ${S.myDroppedSum}kg)` })
          : turnBannerHTML({ state: 'opp', label: `${cur ? esc(cur.name) : ''} 차례`, detail: '저울 눈치를 살피는 중…' });

    const seatsHtml = `<div class="fhl-seats">
      ${S.participants.map((p, i) => `
        <div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'play' && i === S.turnIdx ? 'is-done' : ''} ${p.alive ? '' : 'rr-dead'}">
          <span class="fhl-sname">${esc(p.name)}</span>
          <b>${p.alive ? '❤️'.repeat(p.lives) : '💀 탈락'}</b>
          <small>${p.seat === S.lastPlacerSeat ? '직전 투하' : ''}</small>
        </div>`).join('')}
    </div>`;

    const scaleHtml = `
      <div class="h13-scale">
        <div class="h13-head">
          <span>⚖️ 한계 <b>13kg</b> 저울 (7개 도달·17kg 과부하 자동 붕괴)</span>
          <b>바위 ${stoneCnt}개</b>
        </div>
        <div class="h13-stones">
          ${stoneCnt ? S.publicLogs.map((l) => `<span class="h13-st">🪨 ${esc(l.name)}</span>`).join('') : '<span class="h13-empty">아직 올라간 바위가 없습니다</span>'}
        </div>
      </div>`;

    const actHtml = S.phase === 'play' && myTurn ? `
      <div class="h13-acts">
        <div class="h13-ahead">비밀 투하할 바위 무게 선택 (1~4kg)</div>
        <div class="h13-wbtns">
          ${WEIGHTS.map((w) => `<button type="button" class="btn btn-gold" data-drop="${w}">🪨 +${w}kg</button>`).join('')}
        </div>
        ${stoneCnt > 0 ? `<button type="button" class="btn btn-ghost btn-block" data-act="call-over">🚨 13kg 초과! 의심(계측) 선언</button>` : ''}
      </div>` : '';

    const revealHtml = (S.phase === 'reveal' || S.phase === 'end') && S.lastReveal ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastReveal.round} 계측 결과: 총 <b>${S.lastReveal.total}kg</b> (한계 13kg)</div>
        <div class="h13-rev-msg">${esc(S.lastReveal.reason)}</div>
        <div class="h13-stones">
          ${S.lastReveal.stones.map((s) => `<span class="h13-st is-open">${esc(s.name)} <b>${s.w}kg</b></span>`).join('')}
        </div>
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const winP = S.participants.find((p) => p.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${winP ? esc(winP.name) : ''} 최후 생존 승리!</h2>
        <p>${S.round}라운드 만에 최후의 생존자가 결정되었습니다.</p>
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
        <div class="ghead-title"><div class="k">HEAVY 13 · ${S.participants.length}P</div><h1>무거운 13 <small>R${S.round}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'play' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">투하 / 의심</span>
      </div>` : ''}
      ${seatsHtml}
      ${scaleHtml}
      ${resultHtml}
      ${actHtml}
      ${revealHtml}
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
      if (a === 'rules') { openRules('heavy13'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('heavy13', { seats: S.seatsCount, lives: S.startLives, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'call-over' && canActNow()) { callOverload(mySeat); return; }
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

    const db = e.target.closest('[data-drop]');
    if (db && canActNow()) {
      dropStone(mySeat, Number(db.dataset.drop));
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
        if (act.t === 'drop' && act.seat) {
          const ok = dropStone(act.seat, Number(act.w));
          if (!ok) { actSync.rejectHost(act, '투하할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
          return;
        }
        if (act.t === 'call' && act.seat) {
          const ok = callOverload(act.seat);
          if (!ok) { actSync.rejectHost(act, '의심할 수 없습니다'); publishState(makeSnapshot()); }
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
      clearTimeout(aiTimer);
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
