/* ==========================================================================
   games/loyalists.js — 충신과 역적 (LOYALISTS & REBELS · 더 지니어스 S4 · 5~8인)
   · 비공개 진영(`priv/{seat}`): 🛡️ 충신(다수) vs 🗡️ 역적(1~2명, 동료 인지)
   · 매 라운드 사절단 3명이 비밀 숫자 타일 제출(충신 +1/+2/+3, 역적은 -2/-3 반역 타일 가능!)
   · 대기 신하들은 의심 역적 1명 탄핵 지목 → 최다 지목자는 다음 라운드 사절단 배제!
   · 왕국 게이지 목표: +12 도달 → 🛡️ 충신 승리 / -8 붕괴 → 🗡️ 역적 승리!
   · 5라운드 종료 시 미도달이면 최후 역적 탄핵 투표(적중 시 충신 역전승!)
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

const SEAT_COUNTS = [5, 6, 7, 8];
const TIMER_OPTIONS = [0, 20, 35, 50];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];
const MAX_ROUNDS = 5;
const GOAL_LOYAL = 12;
const GOAL_REBEL = -8;

export function mountLoyalists(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('loyalists');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'round' | 'reveal' | 'finalvote' | 'end'
    seatsCount: Math.max(5, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 6)),
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 35) : (prefs.timer ?? 35)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot }
    hasBots: false,
    round: 1,
    progress: 0, // -8 .. +12
    roles: {}, // host secret { seat: 'loyal'|'rebel' }
    myPriv: null, // { role, allies: [] }
    finalRoles: null,
    bannedSeat: null,
    envoys: [], // 3 seats
    actions: {}, // host secret { seat: { kind:'tile'|'watch', val } }
    actionSeats: [],
    finalVotes: {},
    finalVoteSeats: [],
    lastResult: null,
    feed: [],
    winner: null,
    winFaction: '',
  };

  function canActNow() {
    if (dead || isSpec) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    if (S.phase === 'round') return !!S.participants.find((p) => p.seat === mySeat) && !S.actionSeats.includes(mySeat);
    if (S.phase === 'finalvote') return !!S.participants.find((p) => p.seat === mySeat) && !S.finalVoteSeats.includes(mySeat);
    return false;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'round' && S.phase !== 'finalvote')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'round') {
        for (const p of S.participants) {
          if (!S.actions[p.seat]) {
            if (S.envoys.includes(p.seat)) S.actions[p.seat] = { kind: 'tile', val: 2 };
            else S.actions[p.seat] = { kind: 'watch', val: S.envoys[0] };
            if (!S.actionSeats.includes(p.seat)) S.actionSeats.push(p.seat);
          }
        }
        toast('시간 초과 — 자동 제출 처리', 1600);
        resolveRound();
      } else if (S.phase === 'finalvote') {
        for (const p of S.participants) {
          if (!S.finalVotes[p.seat]) {
            const others = S.participants.filter((x) => x.seat !== p.seat);
            S.finalVotes[p.seat] = others[0].seat;
            if (!S.finalVoteSeats.includes(p.seat)) S.finalVoteSeats.push(p.seat);
          }
        }
        toast('시간 초과 — 자동 탄핵 투표', 1600);
        resolveFinalVote();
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
    if (dead || (S.phase !== 'round' && S.phase !== 'finalvote') || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(5, Math.min(8, Number(S.seatsCount) || 6));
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true });
        }
      }
      if (list.length < 5) {
        for (let i = list.length; i < 5; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true });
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
    }));
  }

  function pushPrivateRoles() {
    if (!isHost) return;
    const rebels = S.participants.filter((p) => S.roles[p.seat] === 'rebel').map((p) => p.name);
    const makePriv = (seat) => ({
      role: S.roles[seat],
      allies: S.roles[seat] === 'rebel' ? rebels : [],
    });
    S.myPriv = makePriv(mySeat);
    if (!isOnline) return;
    for (const p of S.participants) {
      if (!p.isBot) publishPrivate(p.seat, { gameId: 'loyalists', ...makePriv(p.seat) });
    }
  }

  function pickEnvoys() {
    const elig = S.participants.filter((p) => p.seat !== S.bannedSeat).map((p) => p.seat);
    const offset = ((S.round - 1) * 2) % elig.length;
    const out = [];
    for (let i = 0; i < 3 && i < elig.length; i += 1) {
      out.push(elig[(offset + i) % elig.length]);
    }
    return out;
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.progress = 0;
    S.bannedSeat = null;
    S.finalRoles = null;
    S.lastResult = null;
    S.winner = null;
    S.winFaction = '';

    const rCount = S.participants.length >= 6 ? 2 : 1;
    const pool = S.participants.map((p) => p.seat);
    const rSet = new Set();
    while (rSet.size < rCount) rSet.add(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    S.roles = Object.fromEntries(S.participants.map((p) => [p.seat, rSet.has(p.seat) ? 'rebel' : 'loyal']));
    S.feed = [`충신과 역적 개시! 역적 ${rCount}명 잠복 · 충신 목표 +${GOAL_LOYAL} vs 역적 ${GOAL_REBEL}`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushPrivateRoles();
    startRound();
  }

  function startRound() {
    S.phase = 'round';
    S.envoys = pickEnvoys();
    S.actions = {};
    S.actionSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        if (S.envoys.includes(p.seat)) {
          const isR = S.roles[p.seat] === 'rebel';
          const val = isR ? (Math.random() < 0.72 ? -3 : (Math.random() < 0.5 ? -2 : 1)) : (Math.random() < 0.6 ? 3 : 2);
          S.actions[p.seat] = { kind: 'tile', val };
        } else {
          const cand = S.envoys[Math.floor(Math.random() * S.envoys.length)];
          S.actions[p.seat] = { kind: 'watch', val: cand };
        }
        S.actionSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitRoundAction(seat, kind, val) {
    if (dead || S.phase !== 'round') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.actions[seat]) return false;
    const isEnvoy = S.envoys.includes(seat);
    if (isEnvoy && kind !== 'tile') return false;
    if (!isEnvoy && kind !== 'watch') return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.actionSeats = [...S.actionSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'act', kind, val, seq });
      paint();
      return true;
    }

    if (isEnvoy) {
      const allowed = S.roles[seat] === 'rebel' ? [-3, -2, 1, 2, 3] : [1, 2, 3];
      const num = Number(val);
      if (!allowed.includes(num)) return false;
      S.actions[seat] = { kind: 'tile', val: num };
    } else {
      if (!S.participants.find((p) => p.seat === val) || val === seat) return false;
      S.actions[seat] = { kind: 'watch', val };
    }
    if (!S.actionSeats.includes(seat)) S.actionSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => !!S.actions[p.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const tiles = S.envoys.map((st) => S.actions[st].val);
    const shuffled = tiles.slice().sort(() => Math.random() - 0.5);
    const delta = tiles.reduce((a, b) => a + b, 0);
    S.progress = Math.max(GOAL_REBEL, Math.min(GOAL_LOYAL, S.progress + delta));

    // 탄핵 집계
    const counts = {};
    for (const p of S.participants) {
      const a = S.actions[p.seat];
      if (a.kind === 'watch') counts[a.val] = (counts[a.val] || 0) + 1;
    }
    let nextBan = null;
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (entries.length && (entries.length === 1 || entries[0][1] > entries[1][1])) {
      nextBan = entries[0][0];
    }
    S.bannedSeat = nextBan;
    const banName = nextBan ? S.participants.find((p) => p.seat === nextBan)?.name : null;

    const summary = `사절단 제출(익명): [${shuffled.map((v) => (v > 0 ? `+${v}` : `${v}`)).join(', ')}] → 합 ${delta >= 0 ? `+${delta}` : delta} (게이지 ${S.progress})${banName ? ` · 다음 배제: ${banName}` : ''}`;
    S.lastResult = { round: S.round, shuffled, delta, summary };
    S.feed.push(`R${S.round}: ${summary}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    if (S.progress >= GOAL_LOYAL) {
      concludeMatch('loyal', '왕국 게이지 +12 달성! 충신 진영 승리!');
      return;
    }
    if (S.progress <= GOAL_REBEL) {
      concludeMatch('rebel', '왕국 게이지 -8 붕괴! 역적 진영 승리!');
      return;
    }
    if (S.round >= MAX_ROUNDS) {
      startFinalVote();
      return;
    }
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function nextRound() {
    if (dead || S.phase !== 'reveal') return;
    if (isOnline && !isHost) return;
    S.round += 1;
    startRound();
  }

  function startFinalVote() {
    S.phase = 'finalvote';
    S.finalVotes = {};
    S.finalVoteSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        const others = S.participants.filter((x) => x.seat !== p.seat);
        const pick = others[Math.floor(Math.random() * others.length)].seat;
        S.finalVotes[p.seat] = pick;
        S.finalVoteSeats.push(p.seat);
      }
    }
    S.feed.push('⚖️ 5라운드 종료! 최후 역적 탄핵 투표(역적 적발 시 충신 역전승!)');
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitFinalVote(seat, targetSeat) {
    if (dead || S.phase !== 'finalvote') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.finalVotes[seat]) return false;
    if (targetSeat === seat || !S.participants.find((p) => p.seat === targetSeat)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.finalVoteSeats = [...S.finalVoteSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'fvote', target: targetSeat, seq });
      paint();
      return true;
    }

    S.finalVotes[seat] = targetSeat;
    if (!S.finalVoteSeats.includes(seat)) S.finalVoteSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => !!S.finalVotes[p.seat])) {
      resolveFinalVote();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveFinalVote() {
    timer.stop();
    const counts = {};
    for (const st of Object.values(S.finalVotes)) counts[st] = (counts[st] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    const accused = top ? top[0] : null;
    const accusedName = S.participants.find((p) => p.seat === accused)?.name || '';
    const caught = accused && S.roles[accused] === 'rebel';
    if (caught) {
      concludeMatch('loyal', `최후 탄핵 적중! 역적 ${accusedName} 색출 — 충신 역전승!`);
    } else {
      concludeMatch('rebel', `탄핵 빗나감(${accusedName}은 충신) — 역적 진영 승리!`);
    }
  }

  function concludeMatch(faction, reason) {
    timer.stop();
    S.phase = 'end';
    S.finalRoles = { ...S.roles };
    S.winFaction = reason;
    const winners = S.participants.filter((p) => S.roles[p.seat] === faction);
    const myWon = S.roles[mySeat] === faction;
    S.winner = myWon ? mySeat : (winners[0] ? winners[0].seat : 'A');

    if (myWon) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'loyalists',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: S.roles[p.seat] === faction ? 10 : 0 })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'loyalists',
        mode: 'ai',
        winner: S.roles.A === faction ? 'A' : 'B',
        scoreA: S.roles.A === faction ? 1 : 0,
        scoreB: S.roles.A === faction ? 0 : 1,
        names: { A: S.participants[0].name, B: faction === 'loyal' ? '역적 진영' : '충신 진영' },
        meta: { rounds: S.round, progress: S.progress, faction },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'loyalists',
      phase: S.phase,
      seatsCount: S.seatsCount,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      progress: S.progress,
      bannedSeat: S.bannedSeat,
      envoys: S.envoys.slice(),
      actionSeats: S.actionSeats.slice(),
      finalVoteSeats: S.finalVoteSeats.slice(),
      lastResult: S.lastResult,
      finalRoles: S.phase === 'end' ? S.finalRoles : null,
      feed: S.feed.slice(),
      winner: S.winner,
      winFaction: S.winFaction,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'loyalists' || dead) return;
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
    S.progress = snap.progress ?? 0;
    S.bannedSeat = snap.bannedSeat || null;
    S.envoys = Array.isArray(snap.envoys) ? snap.envoys.slice() : [];
    S.actionSeats = Array.isArray(snap.actionSeats) ? snap.actionSeats.slice() : [];
    S.finalVoteSeats = Array.isArray(snap.finalVoteSeats) ? snap.finalVoteSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.finalRoles = snap.finalRoles || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;
    S.winFaction = snap.winFaction || '';

    if (wasEnd && S.phase === 'round') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'loyalists',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.seat === S.winner ? 10 : 0 })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.finalRoles?.[mySeat] && S.winFaction.includes(S.finalRoles[mySeat] === 'loyal' ? '충신' : '역적')) sfx.win();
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
      renderConnecting(root, '충신과 역적 연결 중', '호스트가 충신·역적 진영을 비밀 배정하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">LOYALISTS &amp; REBELS · 5~8P</div><h1>충신과 역적</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HIDDEN FACTION · ROYAL PROGRESS TRACK</span>
            <h2>왕국을 +12로 이끌 것인가, -8로 무너뜨릴 것인가</h2>
            <p>사절단 3명이 비밀 타일(+1~+3 / 역적은 -2·-3 가능)을 제출해 왕국 게이지를 움직입니다.<br>대기 신하는 의심 역적을 탄핵해 다음 사절단에서 배제하고, 5R 미도달 시 최후 투표로 역적을 색출합니다!</p>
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
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">충신과 역적 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCan = canActNow();
    const isMyEnvoy = S.envoys.includes(mySeat);
    const pct = Math.round(((S.progress - GOAL_REBEL) / (GOAL_LOYAL - GOAL_REBEL)) * 100);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 사절단 개찰 완료`, detail: isHost ? '게이지를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : S.phase === 'finalvote'
          ? (myCan
            ? turnBannerHTML({ state: 'mine', label: '⚖️ 최후 역적 탄핵 투표!', detail: '역적을 적발하면 충신 역전승, 빗나가면 역적 승리!' })
            : turnBannerHTML({ state: 'wait', label: '투표 완료', detail: '다른 참가자들의 최후 투표를 기다리는 중…' }))
          : myCan
            ? turnBannerHTML({ state: 'mine', label: isMyEnvoy ? `R${S.round} 사절단! 비밀 숫자 타일 제출` : `R${S.round} 대기 신하 — 의심 역적 탄핵 지목`, detail: isMyEnvoy ? '제출 타일은 익명으로 합산됩니다' : '최다 지목자는 다음 라운드 사절단에서 배제됩니다' })
            : turnBannerHTML({ state: 'wait', label: '제출 완료', detail: isSpec ? '사절단과 신하들이 행동 중…' : '다른 참가자들의 제출을 기다리는 중…' });

    const privHtml = !isSpec && S.myPriv ? `
      <div class="sp-secret">
        <span>🔐 내 비공개 진영: ${S.myPriv.role === 'rebel' ? '🗡️ 역적 (목표 -8 또는 5R 방어)' : '🛡️ 충신 (목표 +12 또는 역적 색출)'}</span>
        <b>${S.myPriv.role === 'rebel' ? `역적 동료: ${S.myPriv.allies.join(', ')}` : '사절단 익명 결과를 추리해 숨은 역적을 찾아내세요!'}</b>
      </div>` : '';

    const trackHtml = `
      <div class="h13-scale">
        <div class="h13-head">
          <span>🗡️ 역적 -8</span>
          <b>왕국 게이지: ${S.progress >= 0 ? `+${S.progress}` : S.progress}</b>
          <span>🛡️ 충신 +12</span>
        </div>
        <div class="tt-track" style="height:10px;border-radius:999px;background:var(--panel);overflow:hidden">
          <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,var(--crimson),var(--gold),var(--green))"></div>
        </div>
      </div>`;

    const seatsHtml = `<div class="fhl-seats">
      ${S.participants.map((p) => {
        const isEnv = S.phase === 'round' && S.envoys.includes(p.seat);
        const finR = S.finalRoles?.[p.seat];
        const tag = finR ? (finR === 'rebel' ? '🗡️역적' : '🛡️충신') : (isEnv ? '📜사절단' : (p.seat === S.bannedSeat ? '🚫배제' : '대기'));
        return `<div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${isEnv ? 'is-done' : ''}">
          <span class="fhl-sname">${esc(p.name)}</span>
          <b>${tag}</b>
          <small>${(S.phase === 'round' && S.actionSeats.includes(p.seat)) || (S.phase === 'finalvote' && S.finalVoteSeats.includes(p.seat)) ? '완료✓' : ''}</small>
        </div>`;
      }).join('')}
    </div>`;

    const actHtml = S.phase === 'round' && myCan ? (
      isMyEnvoy ? (() => {
        const isR = S.myPriv?.role === 'rebel';
        const vals = isR ? [-3, -2, 1, 2, 3] : [1, 2, 3];
        return `<div class="h13-acts">
          <div class="h13-ahead">📜 사절단 비밀 타일 선택</div>
          <div class="h13-wbtns">
            ${vals.map((v) => `<button type="button" class="btn ${v < 0 ? 'btn-ghost' : 'btn-gold'}" data-loy-tile="${v}">${v > 0 ? `+${v}` : `${v} (반역)`}</button>`).join('')}
          </div>
        </div>`;
      })() : `<div class="h13-acts">
        <div class="h13-ahead">👁️ 다음 사절단에서 배제할 의심 역적 지목</div>
        <div class="rr-targets">
          ${S.participants.filter((p) => p.seat !== mySeat).map((o) => `<button type="button" class="btn btn-gold" data-loy-watch="${o.seat}">🚫 ${esc(o.name)}</button>`).join('')}
        </div>
      </div>`
    ) : (S.phase === 'finalvote' && myCan ? `
      <div class="h13-acts">
        <div class="h13-ahead">⚖️ 최후 탄핵: 역적으로 의심되는 인물 1명 지목</div>
        <div class="rr-targets">
          ${S.participants.filter((p) => p.seat !== mySeat).map((o) => `<button type="button" class="btn btn-gold" data-loy-fvote="${o.seat}">⚖️ ${esc(o.name)}</button>`).join('')}
        </div>
      </div>` : '');

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 개찰 보고</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${MAX_ROUNDS})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const myWon = S.finalRoles?.[mySeat] && S.winFaction.includes(S.finalRoles[mySeat] === 'loyal' ? '충신' : '역적');
      return `<div class="result-screen">
        <div class="rs-badge ${myWon ? 'win' : 'lose'}">${myWon ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${esc(S.winFaction)}</h2>
        <p>최종 왕국 게이지 ${S.progress >= 0 ? `+${S.progress}` : S.progress} (전체 진영 공개됨)</p>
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
        <div class="ghead-title"><div class="k">LOYALISTS &amp; REBELS · ${S.participants.length}P</div><h1>충신과 역적 <small>R${S.round}/${MAX_ROUNDS}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${(S.phase === 'round' || S.phase === 'finalvote') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'finalvote' ? '최후 투표' : '사절/탄핵'}</span>
      </div>` : ''}
      ${privHtml}
      ${trackHtml}
      ${seatsHtml}
      ${resultHtml}
      ${actHtml}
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
      if (a === 'rules') { openRules('loyalists'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('loyalists', { seats: S.seatsCount, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 6; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const lt = e.target.closest('[data-loy-tile]');
    if (lt && canActNow()) { submitRoundAction(mySeat, 'tile', Number(lt.dataset.loyTile)); return; }
    const lw = e.target.closest('[data-loy-watch]');
    if (lw && canActNow()) { submitRoundAction(mySeat, 'watch', lw.dataset.loyWatch); return; }
    const fv = e.target.closest('[data-loy-fvote]');
    if (fv && canActNow()) { submitFinalVote(mySeat, fv.dataset.loyFvote); }
  }

  root.addEventListener('click', onRootClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          pushPrivateRoles();
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'act' && act.seat) {
          const ok = submitRoundAction(act.seat, act.kind, act.val);
          if (!ok) { actSync.rejectHost(act, '제출할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
          return;
        }
        if (act.t === 'fvote' && act.seat) {
          const ok = submitFinalVote(act.seat, act.target);
          if (!ok) { actSync.rejectHost(act, '투표할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'loyalists' || dead) return;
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
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
