/* ==========================================================================
   games/piggybank.js — 돼지 저금통 (PIGGY BANK · 데블스 플랜 S3 · 2~4인)
   · 매 라운드 시작 동전 수와 한계치(12~16)가 공개된다.
   · 자기 차례에 0~3개의 동전을 비밀 투입하고, 새로운 누적 합계를 공개 선언한다(정직 또는 블러핑!).
   · 다음 차례는 ① 동전 투입+선언을 이어가거나 ② 🔨 저금통 깨기(의심)를 선택!
     - 깨서 실제 합계 ≠ 직전 선언(거짓말 적발) 또는 한계 초과 → 직전 선언자 목숨 -1!
     - 실제 합계 === 직전 선언(정직) → 깨기 도전자 목숨 -1!
   · 최후 생존자 또는 지정 라운드 종료 시 최다 목숨/점수 우승!
   · AI 대전 / 온라인 2~4인 실시간 (실제 동전 호스트 마스킹 + createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [2, 3, 4];
const LIFE_OPTS = [2, 3];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타'];

function decideBotMove(S, cur, persona) {
  const mustSmash = S.lastDecl != null && S.lastDecl >= S.cap;
  if (mustSmash) return { t: 'smash' };
  if (S.lastDecl != null) {
    const gap = S.lastDecl - S.startCoins;
    const suspectProb = S.lastDecl >= S.cap - 2
      ? 0.58
      : (gap >= 5 ? (persona === 'aggressive' ? 0.42 : 0.28) : 0.14);
    if (Math.random() < suspectProb) return { t: 'smash' };
  }
  const baseDecl = S.lastDecl != null ? S.lastDecl : S.startCoins;
  const maxStep = Math.min(3, Math.max(1, S.cap - baseDecl));
  const add = Math.floor(Math.random() * 4); // 0~3
  // 정직 vs 블러핑
  const bluffChance = persona === 'bluffer' ? 0.55 : (persona === 'aggressive' ? 0.4 : 0.2);
  let decl = baseDecl + Math.max(1, Math.min(maxStep, add || 1));
  if (Math.random() < bluffChance) {
    decl = baseDecl + 1 + Math.floor(Math.random() * maxStep);
  }
  return { t: 'drop', add, decl };
}

export function mountPiggyBank(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('piggybank');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  let botTimer = null;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'reveal' | 'end'
    seatsCount: Math.max(2, Math.min(4, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 3)),
    startLives: Number(isOnline ? netSet.lives : prefs.lives) || 2,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 25,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, lives, catches }
    hasBots: false,
    round: 1,
    maxRounds: 8,
    startCoins: 3,
    cap: 13,
    trueCoins: 3, // 호스트 전용 비밀 실제 동전 수 (play 중 절대 스냅샷 미전송!)
    lastDecl: null,
    lastActor: null,
    turnIdx: 0,
    logs: [],
    selAdd: 1, // 로컬 UI 선택 (0~3)
    selDecl: 4, // 로컬 UI 선택
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, lives: 0, catches: 0 };
  }
  function alivePlayers() {
    return S.participants.filter((p) => p.lives > 0);
  }
  function curPlayer() {
    return S.participants[S.turnIdx] || null;
  }
  function syncLocalDefaults() {
    const base = S.lastDecl != null ? S.lastDecl : S.startCoins;
    const minD = base + 1;
    const maxD = Math.min(S.cap, base + 3);
    if (S.selDecl < minD || S.selDecl > maxD) S.selDecl = minD;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      const cur = curPlayer();
      if (!cur || cur.isBot || cur.lives <= 0) return;
      toast(`${cur.name} 시간 초과 · 자동 진행`, 1300);
      if (S.lastDecl != null && S.lastDecl >= S.cap) handleSmash(cur.seat);
      else handleDrop(cur.seat, 1, (S.lastDecl != null ? S.lastDecl : S.startCoins) + 1);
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
    if (!cur || cur.isBot || cur.lives <= 0) { timer.stop(); return; }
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
    const cnt = Math.max(2, Math.min(4, S.seatsCount));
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
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, lives: S.startLives, catches: 0 });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, lives: S.startLives, catches: 0 }); }
      }
      while (list.length < 2) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, lives: S.startLives, catches: 0 });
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
      lives: S.startLives,
      catches: 0,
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
    S.winner = null;
    S.winners = [];
    S.lastReveal = null;
    beginRound();
  }

  function nextAliveIndex(fromIdx) {
    for (let step = 1; step <= S.participants.length; step += 1) {
      const idx = (fromIdx + step) % S.participants.length;
      if (S.participants[idx].lives > 0) return idx;
    }
    return 0;
  }

  function beginRound() {
    clearTimeout(botTimer);
    S.startCoins = 2 + Math.floor(Math.random() * 4); // 2~5
    S.cap = S.startCoins + 8 + Math.floor(Math.random() * 4); // +8~11
    S.trueCoins = S.startCoins;
    S.lastDecl = null;
    S.lastActor = null;
    S.logs = [`🐷 시작 동전 ${S.startCoins}개 · 한계 ${S.cap}개`];
    S.lastReveal = null;
    S.phase = 'play';
    const first = (S.round - 1) % S.participants.length;
    S.turnIdx = S.participants[first].lives > 0 ? first : nextAliveIndex(first);
    S.selAdd = 1;
    syncLocalDefaults();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleBotIfNeeded();
  }

  function scheduleBotIfNeeded() {
    clearTimeout(botTimer);
    if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
    const cur = curPlayer();
    if (!cur || !cur.isBot || cur.lives <= 0) return;
    botTimer = setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const mv = decideBotMove(S, cur, S.persona);
      if (mv.t === 'smash') handleSmash(cur.seat);
      else handleDrop(cur.seat, mv.add, mv.decl);
    }, isOnline ? 320 : 480);
  }

  function handleDrop(seat, addRaw, declRaw) {
    if (dead || S.phase !== 'play') return false;
    const cur = curPlayer();
    if (!cur || cur.seat !== seat || cur.lives <= 0) return false;
    if (S.lastDecl != null && S.lastDecl >= S.cap) return false;
    const add = Math.max(0, Math.min(3, Number(addRaw) || 0));
    const base = S.lastDecl != null ? S.lastDecl : S.startCoins;
    const decl = Math.max(base + 1, Math.min(S.cap, Number(declRaw) || (base + 1)));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      sfx.chip();
      sendAction({ t: 'drop', add, decl, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.trueCoins += add;
    S.lastDecl = decl;
    S.lastActor = cur.seat;
    S.logs.push(`🪙 ${cur.name}: 동전 투입 후 "${decl}개!" 선언`);
    if (S.logs.length > 6) S.logs = S.logs.slice(-6);
    S.turnIdx = nextAliveIndex(S.turnIdx);
    syncLocalDefaults();
    sfx.chip();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleBotIfNeeded();
    return true;
  }

  function handleSmash(seat) {
    if (dead || S.phase !== 'play' || S.lastDecl == null || !S.lastActor) return false;
    const cur = curPlayer();
    if (!cur || cur.seat !== seat || cur.lives <= 0) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      sfx.place();
      sendAction({ t: 'smash', seq: actSync.nextSeq() });
      paint();
      return true;
    }

    clearTimeout(botTimer);
    timer.stop();
    const accused = pOf(S.lastActor);
    const liar = S.trueCoins !== S.lastDecl || S.trueCoins > S.cap;
    let loserSeat = cur.seat;
    let headline = '';
    if (liar) {
      accused.lives = Math.max(0, accused.lives - 1);
      cur.catches += 1;
      loserSeat = accused.seat;
      headline = `🔨 적발 성공! 선언 ${S.lastDecl}개 vs 실제 ${S.trueCoins}개 — ${accused.name} 목숨 −1 ❤️`;
      sfx.point();
    } else {
      cur.lives = Math.max(0, cur.lives - 1);
      loserSeat = cur.seat;
      headline = `🐷 정직했습니다! 실제 동전 정확히 ${S.trueCoins}개 — 도전자 ${cur.name} 목숨 −1 ❤️`;
      sfx.error();
    }

    S.lastReveal = {
      round: S.round,
      declared: S.lastDecl,
      actual: S.trueCoins,
      cap: S.cap,
      challenger: cur.name,
      accused: accused.name,
      liar,
      loserSeat,
      headline,
    };

    const survivors = alivePlayers();
    if (survivors.length <= 1 || S.round >= S.maxRounds) {
      const topLife = Math.max(...S.participants.map((p) => p.lives * 10 + p.catches));
      S.winners = S.participants.filter((p) => (p.lives * 10 + p.catches) === topLife).map((p) => p.seat);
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
    return true;
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'piggybank',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.round, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => p.lives));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'piggybank',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.lives,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.round, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    return {
      gameId: 'piggybank',
      phase: S.phase,
      round: S.round,
      maxRounds: S.maxRounds,
      startCoins: S.startCoins,
      cap: S.cap,
      lastDecl: S.lastDecl,
      lastActor: S.lastActor,
      turnIdx: S.turnIdx,
      logs: S.logs,
      participants: S.participants,
      hasBots: S.hasBots,
      lastReveal: S.phase === 'play' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'piggybank' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'play';
    S.round = snap.round || 1;
    S.maxRounds = snap.maxRounds || 8;
    S.startCoins = snap.startCoins || 3;
    S.cap = snap.cap || 13;
    S.lastDecl = snap.lastDecl != null ? snap.lastDecl : null;
    S.lastActor = snap.lastActor || null;
    S.turnIdx = Number(snap.turnIdx) || 0;
    S.logs = Array.isArray(snap.logs) ? snap.logs : [];
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    syncLocalDefaults();
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'piggybank',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { rounds: S.round, winners: S.winners },
      });
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '돼지 저금통 연결 중', '호스트가 저금통에 초기 동전을 넣고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">PIGGY BANK · 2~4P</div><h1>돼지 저금통</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">COUNT &amp; DOUBT BLUFFING</span>
            <h2>동전을 몰래 넣고, 진짜 개수를 의심하라</h2>
            <p>0~3개의 동전을 저금통에 비밀 투입하고 누적 합계를 선언합니다. 정직하게 셀 것인가, 거짓 선언으로 상대를 속여 저금통을 깨게 만들 것인가!</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">시작 목숨</div>
            <div class="seg">${LIFE_OPTS.map((l) => `<button type="button" data-lives="${l}" class="${S.startLives === l ? 'is-active gold' : ''}">❤️ ${l}목숨</button>`).join('')}</div>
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
    const myTurn = isPlay && cur && cur.seat === mySeat && me.lives > 0 && !actSync.isLocked();
    const baseDecl = S.lastDecl != null ? S.lastDecl : S.startCoins;
    const mustSmash = S.lastDecl != null && S.lastDecl >= S.cap;
    const declOpts = [];
    for (let d = baseDecl + 1; d <= Math.min(S.cap, baseDecl + 3); d += 1) declOpts.push(d);
    const rev = S.lastReveal;
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">PIGGY BANK · R${S.round}</div><h1>돼지 저금통</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', label: '내 차례', detail: mustSmash ? '한계 도달! 저금통을 깨서 진위를 확인하세요' : '동전 투입+선언 또는 저금통 깨기(의심)를 선택하세요' }
        : { state: 'wait', label: isRev ? '저금통 개봉' : `${cur ? esc(cur.name) : ''} 고민 중`, detail: isRev ? (rev ? rev.headline : '') : `현재 선언: ${S.lastDecl != null ? `${S.lastDecl}개` : `시작 ${S.startCoins}개`}` })}

      ${isPlay && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">한계 ${S.cap}</span>
      </div>` : ''}

      <div class="pb-jar">
        <div class="pb-jar-ico">🐷</div>
        <div class="pb-jar-info">
          <span>현재 선언 합계 (한계 ${S.cap}개)</span>
          <b>${S.lastDecl != null ? `${S.lastDecl}개` : `시작 ${S.startCoins}개`}</b>
          <small>${S.lastActor ? `직전 선언: ${esc(pOf(S.lastActor).name)}` : '첫 투입 차례'}</small>
        </div>
      </div>

      ${myTurn ? `<div class="pb-panel">
        ${!mustSmash ? `
          <div class="pb-sec">
            <span class="pb-lbl">1) 비밀 투입 동전 (상대 비공개)</span>
            <div class="pb-row4">
              ${[0, 1, 2, 3].map((n) => `<button type="button" class="btn btn-sm ${S.selAdd === n ? 'btn-gold' : 'btn-ghost'}" data-padd="${n}">+${n}개</button>`).join('')}
            </div>
          </div>
          <div class="pb-sec">
            <span class="pb-lbl">2) 공개 누적 선언 (정직 또는 블러핑)</span>
            <div class="pb-row3">
              ${declOpts.map((d) => `<button type="button" class="btn btn-sm ${S.selDecl === d ? 'btn-gold' : 'btn-ghost'}" data-pdecl="${d}">${d}개 선언</button>`).join('')}
            </div>
          </div>
          <div class="pb-acts">
            <button type="button" class="btn btn-gold btn-lg" data-pact="drop">🪙 투입 &amp; ${S.selDecl}개 선언</button>
            ${S.lastDecl != null ? `<button type="button" class="btn btn-danger btn-lg" data-pact="smash">🔨 깨기 (의심!)</button>` : ''}
          </div>
        ` : `
          <button type="button" class="btn btn-danger btn-lg btn-block" data-pact="smash">🔨 한계 도달 · 저금통 깨기!</button>
        `}
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <p class="rc-note" style="margin:6px 0 0;text-align:center">직전 선언 <b>${rev.declared}개</b> · 실제 저금통 <b style="color:var(--gold-hi)">${rev.actual}개</b> (한계 ${rev.cap}개)</p>
      </div>` : ''}

      <div class="msy-log">
        <div class="msy-log-h">진행 로그</div>
        ${S.logs.slice(-4).map((l) => `<div style="font-size:12px;color:var(--ink-dim);padding:3px 0">${esc(l)}</div>`).join('')}
      </div>

      <div class="mn-grid" style="margin-top:10px">
        ${S.participants.map((p) => `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isPlay && cur && cur.seat === p.seat ? 'is-turn' : ''} ${p.lives <= 0 ? 'is-out' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
          <div class="mn-p-top">
            <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
            <span class="soc-coin">${p.lives > 0 ? '❤️'.repeat(p.lives) : '💀 탈락'}</span>
          </div>
          <div class="soc-p-sub">적발 ${p.catches}회</div>
        </div>`).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 새 저금통을 준비하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 생존 우승!` : `${esc(winNames)} 공동 우승`}</h2>
        <p class="rc-sub">${S.round}라운드 종료</p>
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
      if (a === 'rules') { openRules('piggybank'); return; }
      if (a === 'setup') { clearTimeout(botTimer); timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('piggybank', { seats: S.seatsCount, lives: S.startLives, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }
    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 3; paint(); return; }
      const lb = e.target.closest('[data-lives]');
      if (lb) { sfx.tap(); S.startLives = Number(lb.dataset.lives) || 2; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }
    const addB = e.target.closest('[data-padd]');
    if (addB) { sfx.tap(); S.selAdd = Number(addB.dataset.padd) || 0; paint(); return; }
    const decB = e.target.closest('[data-pdecl]');
    if (decB) { sfx.tap(); S.selDecl = Number(decB.dataset.pdecl) || 1; paint(); return; }
    const pAct = e.target.closest('[data-pact]');
    if (pAct && S.phase === 'play') {
      if (pAct.dataset.pact === 'drop') handleDrop(mySeat, S.selAdd, S.selDecl);
      else if (pAct.dataset.pact === 'smash') handleSmash(mySeat);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'drop' && act.seat) ok = handleDrop(act.seat, act.add, act.decl);
        else if (act.t === 'smash' && act.seat) ok = handleSmash(act.seat);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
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
      clearTimeout(botTimer);
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
