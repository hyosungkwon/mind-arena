/* ==========================================================================
   games/spymafia.js — 스파이/마피아 (SPY / MAFIA · 5~8인 역할 은닉·낮/밤 심리전)
   · 역할: 🕵️ 스파이(5~6인 1명 / 7~8인 2명) · 🔍 탐정 1명 · 🛡 의사 1명 · 👤 시민
   · 낮(DAY): 생존자 전원 의심 인물 처형 투표 (최다 득표 처형 · 동률/기권 시 무처형)
   · 밤(NIGHT): 스파이 제거 지목 · 탐정 진영 조사 · 의사 보호 · 시민 경계
   · 승리: 스파이 전원 처형 → 시민 진영 승 / 생존 스파이 ≥ 생존 시민 측 → 스파이 진영 승
   · 온라인 좌석별 비공개 채널(priv/{seat})로 역할·조사 로그 완벽 격리!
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
const TIMER_OPTIONS = [0, 20, 35, 60];

const ROLES = {
  spy: { id: 'spy', name: '스파이', team: 'spy', icon: '🕵️', desc: '밤에 시민 측을 제거하고 낮 투표를 교란하세요.' },
  detective: { id: 'detective', name: '탐정', team: 'citizen', icon: '🔍', desc: '매일 밤 1명을 조사해 스파이 여부를 확인합니다.' },
  doctor: { id: 'doctor', name: '의사', team: 'citizen', icon: '🛡', desc: '매일 밤 1명을 보호해 스파이 습격을 막습니다.' },
  citizen: { id: 'citizen', name: '시민', team: 'citizen', icon: '👤', desc: '낮 투표와 발언 단서로 스파이를 색출하세요.' },
};

const SEAT_META = {
  A: { cls: 'cs-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'cs-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'cs-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'cs-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'cs-e', sym: '★', bot: 'AI 엡실론' },
  F: { cls: 'cs-f', sym: '⬢', bot: 'AI 제타' },
  G: { cls: 'cs-g', sym: '✦', bot: 'AI 에타' },
  H: { cls: 'cs-h', sym: '❖', bot: 'AI 세타' },
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function dealRoles(count) {
  const spyCount = count >= 7 ? 2 : 1;
  const deck = [];
  for (let i = 0; i < spyCount; i += 1) deck.push('spy');
  deck.push('detective', 'doctor');
  while (deck.length < count) deck.push('citizen');
  return shuffle(deck);
}

export function mountSpyMafia(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('spymafia');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'day' | 'day_reveal' | 'night' | 'night_reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 6) : (savedP.seats || 6)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 35) : (savedP.timer ?? 35)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // public: [{ seat, pid, name, isBot, alive, revealedRole }]
    rolesMap: {}, // host-only secret { seat: 'spy'|'detective'|'doctor'|'citizen' }
    detLogs: {}, // host-only { seat: [{ day, targetSeat, targetName, isSpy }] }
    myPriv: null, // local private info { role, allies:[], logs:[] }

    hasBots: false,
    day: 1,
    actions: {}, // host-only { seat: targetSeat|'SKIP' }
    actedSeats: [], // public submitted seats
    selectedTarget: '', // local UI selection
    whispers: [], // AI 추리 단서 발언(낮)
    lastEvent: null,
    feed: [],
    winTeam: null, // 'citizen' | 'spy'
    winner: null, // seat or 'draw' (multi online record)
  };

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function aliveList() {
    return S.participants.filter((p) => p.alive);
  }

  function myRoleId() {
    if (isHost) return S.rolesMap[mySeat] || 'citizen';
    return (S.myPriv && S.myPriv.role) || 'citizen';
  }

  function myAllies() {
    if (isHost) {
      if (S.rolesMap[mySeat] !== 'spy') return [];
      return S.participants.filter((p) => p.seat !== mySeat && S.rolesMap[p.seat] === 'spy').map((p) => p.name);
    }
    return (S.myPriv && S.myPriv.allies) || [];
  }

  function myDetLogs() {
    if (isHost) return S.detLogs[mySeat] || [];
    return (S.myPriv && S.myPriv.logs) || [];
  }

  function hasActed(seat) {
    return S.actedSeats.includes(seat);
  }

  function canActNow() {
    if (dead || isSpec) return false;
    if (S.phase !== 'day' && S.phase !== 'night') return false;
    const me = myParticipant();
    if (!me || me.isBot || !me.alive) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasActed(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'day' && S.phase !== 'night')) return;
      if (isOnline && !isHost) return;
      for (const p of aliveList()) {
        if (!p.isBot && !S.actions[p.seat]) {
          S.actions[p.seat] = 'SKIP';
          if (!S.actedSeats.includes(p.seat)) S.actedSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미제출자는 기권으로 자동 처리', 1800);
      if (S.phase === 'day') resolveDay();
      else resolveNight();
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
    if (dead || (S.phase !== 'day' && S.phase !== 'night') || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    if (!timer.running) timer.start(S.timerSec);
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
      for (const st of seats) {
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, alive: true, revealedRole: null });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, alive: true, revealedRole: null });
        }
      }
      while (list.length < 5) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, alive: true, revealedRole: null });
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
      alive: true,
      revealedRole: null,
    }));
    S.hasBots = true;
  }

  function pushAllPrivates() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (p.isBot || p.seat === 'A') continue;
      const role = S.rolesMap[p.seat] || 'citizen';
      const allies = role === 'spy'
        ? S.participants.filter((o) => o.seat !== p.seat && S.rolesMap[o.seat] === 'spy').map((o) => o.name)
        : [];
      publishPrivate(p.seat, {
        gameId: 'spymafia',
        role,
        allies,
        logs: S.detLogs[p.seat] || [],
      });
    }
  }

  function generateWhispers() {
    const alive = aliveList();
    const bots = alive.filter((p) => p.isBot);
    const lines = [];
    for (const b of bots.slice(0, 3)) {
      const role = S.rolesMap[b.seat];
      const others = alive.filter((o) => o.seat !== b.seat);
      if (!others.length) continue;
      if (role === 'detective' && (S.detLogs[b.seat] || []).length) {
        const foundSpy = S.detLogs[b.seat].find((l) => l.isSpy && alive.some((a) => a.seat === l.targetSeat));
        if (foundSpy) {
          lines.push(`${b.name}: "${foundSpy.targetName}님이 매우 수상합니다! 강하게 의심합니다."`);
          continue;
        }
      }
      if (role === 'spy') {
        const civs = others.filter((o) => S.rolesMap[o.seat] !== 'spy');
        const pick = civs[Math.floor(Math.random() * civs.length)] || others[0];
        lines.push(`${b.name}: "${pick.name}님의 행적이 조금 미심쩍네요…"`);
      } else {
        const spies = others.filter((o) => S.rolesMap[o.seat] === 'spy');
        const pick = (Math.random() < 0.45 && spies.length)
          ? spies[Math.floor(Math.random() * spies.length)]
          : others[Math.floor(Math.random() * others.length)];
        lines.push(`${b.name}: "${pick.name}님을 주시하고 있습니다."`);
      }
    }
    S.whispers = lines;
  }

  function pickAiDayVote(bot) {
    const alive = aliveList();
    const others = alive.filter((o) => o.seat !== bot.seat);
    if (!others.length) return 'SKIP';
    const role = S.rolesMap[bot.seat];
    if (role === 'detective') {
      const hit = (S.detLogs[bot.seat] || []).find((l) => l.isSpy && alive.some((a) => a.seat === l.targetSeat));
      if (hit) return hit.targetSeat;
    }
    if (role === 'spy') {
      const civs = others.filter((o) => S.rolesMap[o.seat] !== 'spy');
      return (civs[Math.floor(Math.random() * civs.length)] || others[0]).seat;
    }
    const spies = others.filter((o) => S.rolesMap[o.seat] === 'spy');
    if (spies.length && Math.random() < (S.persona === 'aggressive' ? 0.48 : 0.36)) {
      return spies[Math.floor(Math.random() * spies.length)].seat;
    }
    return others[Math.floor(Math.random() * others.length)].seat;
  }

  function pickAiNightAction(bot) {
    const alive = aliveList();
    const role = S.rolesMap[bot.seat];
    const others = alive.filter((o) => o.seat !== bot.seat);
    if (role === 'spy') {
      const civs = others.filter((o) => S.rolesMap[o.seat] !== 'spy');
      return (civs[Math.floor(Math.random() * civs.length)] || others[0] || bot).seat;
    }
    if (role === 'detective') {
      const checked = new Set((S.detLogs[bot.seat] || []).map((l) => l.targetSeat));
      const pool = others.filter((o) => !checked.has(o.seat));
      return (pool[Math.floor(Math.random() * pool.length)] || others[0] || bot).seat;
    }
    if (role === 'doctor') {
      return alive[Math.floor(Math.random() * alive.length)].seat;
    }
    return 'SKIP';
  }

  function startDay(dayNo) {
    S.day = dayNo;
    S.phase = 'day';
    S.actions = {};
    S.actedSeats = [];
    S.lastEvent = null;
    generateWhispers();

    for (const p of aliveList()) {
      if (p.isBot) S.actions[p.seat] = pickAiDayVote(p);
    }
    const others = aliveList().filter((p) => p.seat !== mySeat);
    S.selectedTarget = others.length ? others[0].seat : 'SKIP';
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();

    // 살아있는 인간 참가자가 없으면 자동 정산
    if (isHost && aliveList().every((p) => p.isBot)) {
      resolveDay();
    }
  }

  function startNight() {
    S.phase = 'night';
    S.actions = {};
    S.actedSeats = [];
    S.lastEvent = null;

    for (const p of aliveList()) {
      if (p.isBot) S.actions[p.seat] = pickAiNightAction(p);
    }
    const role = myRoleId();
    const pool = role === 'doctor'
      ? aliveList()
      : aliveList().filter((p) => p.seat !== mySeat && !(role === 'spy' && S.rolesMap[p.seat] === 'spy'));
    S.selectedTarget = role === 'citizen' ? 'SKIP' : (pool[0] ? pool[0].seat : 'SKIP');
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();

    if (isHost && aliveList().every((p) => p.isBot)) {
      resolveNight();
    }
  }

  function startMatch() {
    buildParticipants();
    const dealt = dealRoles(S.participants.length);
    S.rolesMap = {};
    S.detLogs = {};
    S.participants.forEach((p, idx) => {
      S.rolesMap[p.seat] = dealt[idx];
      S.detLogs[p.seat] = [];
    });
    S.feed = [`스파이/마피아 시작! ${S.participants.length}명 (스파이 ${dealt.filter((r) => r === 'spy').length}명 잠복)`];
    S.winTeam = null;
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushAllPrivates();
    startDay(1);
  }

  function submitAction(seat, target) {
    if (dead || (S.phase !== 'day' && S.phase !== 'night')) return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || !p.alive || S.actions[seat] != null) return false;
    const val = String(target || 'SKIP');

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.actedSeats = [...S.actedSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'act', target: val, seq });
      paint();
      return true;
    }

    S.actions[seat] = val;
    if (!S.actedSeats.includes(seat)) S.actedSeats.push(seat);
    sfx.chip();

    const aliveHumans = aliveList().filter((x) => !x.isBot);
    const allDone = aliveHumans.every((x) => S.actions[x.seat] != null);
    if (allDone) {
      if (S.phase === 'day') resolveDay();
      else resolveNight();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function checkVictory() {
    const alive = aliveList();
    const spies = alive.filter((p) => S.rolesMap[p.seat] === 'spy').length;
    const cits = alive.length - spies;
    if (spies === 0) return 'citizen';
    if (spies >= cits) return 'spy';
    return null;
  }

  function resolveDay() {
    timer.stop();
    const alive = aliveList();
    const counts = {};
    const voteRows = alive.map((p) => {
      const target = S.actions[p.seat] || 'SKIP';
      if (target !== 'SKIP') counts[target] = (counts[target] || 0) + 1;
      const tp = S.participants.find((x) => x.seat === target);
      return { seat: p.seat, name: p.name, target, targetName: tp ? tp.name : '기권' };
    });

    let topCount = 0;
    let topSeats = [];
    for (const [st, cnt] of Object.entries(counts)) {
      if (cnt > topCount) { topCount = cnt; topSeats = [st]; }
      else if (cnt === topCount) topSeats.push(st);
    }

    let executed = null;
    if (topSeats.length === 1 && topCount > 0) {
      const victim = S.participants.find((x) => x.seat === topSeats[0]);
      if (victim) {
        victim.alive = false;
        victim.revealedRole = S.rolesMap[victim.seat];
        executed = { seat: victim.seat, name: victim.name, role: victim.revealedRole, votes: topCount };
        const rMeta = ROLES[victim.revealedRole];
        S.feed.push(`DAY ${S.day}: ${victim.name} 처형 (${topCount}표) — 정체는 ${rMeta.icon}${rMeta.name}!`);
      }
      sfx.error();
    } else {
      S.feed.push(`DAY ${S.day}: 투표 동률·기권 — 아무도 처형되지 않았습니다.`);
      sfx.tap();
    }
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    S.lastEvent = { kind: 'day', day: S.day, executed, voteRows };
    S.phase = 'day_reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function resolveNight() {
    timer.stop();
    const alive = aliveList();

    // 스파이 지목 (다수 스파이면 첫 유효 타겟)
    let spyTarget = null;
    for (const p of alive) {
      if (S.rolesMap[p.seat] === 'spy') {
        const t = S.actions[p.seat];
        if (t && t !== 'SKIP' && alive.some((a) => a.seat === t)) {
          spyTarget = t;
          break;
        }
      }
    }

    // 의사 보호
    let docSave = null;
    for (const p of alive) {
      if (S.rolesMap[p.seat] === 'doctor') {
        const t = S.actions[p.seat];
        if (t && t !== 'SKIP') docSave = t;
      }
    }

    // 탐정 조사 → 본인 개인 로그에 기록!
    for (const p of alive) {
      if (S.rolesMap[p.seat] === 'detective') {
        const t = S.actions[p.seat];
        const tp = S.participants.find((x) => x.seat === t);
        if (tp) {
          S.detLogs[p.seat].push({
            day: S.day,
            targetSeat: tp.seat,
            targetName: tp.name,
            isSpy: S.rolesMap[tp.seat] === 'spy',
          });
        }
      }
    }
    pushAllPrivates();

    let killed = null;
    let saved = false;
    if (spyTarget && spyTarget === docSave) {
      saved = true;
      S.feed.push(`NIGHT ${S.day}: 🛡 의사의 극적 보호! 밤사이 희생자가 없습니다.`);
      sfx.point();
    } else if (spyTarget) {
      const victim = S.participants.find((x) => x.seat === spyTarget);
      if (victim && victim.alive) {
        victim.alive = false;
        victim.revealedRole = S.rolesMap[victim.seat];
        killed = { seat: victim.seat, name: victim.name, role: victim.revealedRole };
        const rMeta = ROLES[victim.revealedRole];
        S.feed.push(`NIGHT ${S.day}: 🕵️ 스파이 습격으로 ${victim.name}(${rMeta.icon}${rMeta.name}) 탈락!`);
        sfx.error();
      }
    } else {
      S.feed.push(`NIGHT ${S.day}: 조용한 밤이 지나갔습니다.`);
    }
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    S.lastEvent = { kind: 'night', day: S.day, killed, saved };
    S.phase = 'night_reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function advanceAfterReveal() {
    if (dead) return;
    const vt = checkVictory();
    if (vt) {
      finishMatch(vt);
      return;
    }
    if (S.phase === 'day_reveal') {
      startNight();
    } else if (S.phase === 'night_reveal') {
      startDay(S.day + 1);
    }
  }

  function finishMatch(winTeam) {
    timer.stop();
    S.phase = 'end';
    S.winTeam = winTeam;
    // 종료 시 전원 역할 공개!
    S.participants.forEach((p) => { p.revealedRole = S.rolesMap[p.seat]; });

    const myTeam = ROLES[myRoleId()].team;
    const isMeWin = myTeam === winTeam;
    const firstWinnerSeat = S.participants.find((p) => ROLES[S.rolesMap[p.seat]].team === winTeam)?.seat || 'A';
    S.winner = isMeWin ? mySeat : firstWinnerSeat;

    if (isMeWin) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'spymafia',
        winner: S.winner,
        participants: S.participants.map((p) => ({
          ...p,
          score: ROLES[S.rolesMap[p.seat]].team === winTeam ? 1 : 0,
        })),
        hasBots: S.hasBots,
        extra: { winTeam, days: S.day },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'spymafia',
        mode: 'ai',
        winner: isMeWin ? 'A' : 'B',
        scoreA: isMeWin ? 1 : 0,
        scoreB: isMeWin ? 0 : 1,
        names: {
          A: `${S.participants[0].name} (${ROLES[S.rolesMap.A].name})`,
          B: winTeam === 'spy' ? '스파이 진영' : '시민 진영',
        },
        meta: { seats: S.participants.length, winTeam, days: S.day, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (생존자 비밀 역할 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'spymafia',
      phase: S.phase,
      seatsCount: S.seatsCount,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        alive: p.alive,
        revealedRole: p.revealedRole || null,
      })),
      hasBots: S.hasBots,
      day: S.day,
      actedSeats: S.actedSeats.slice(),
      whispers: S.whispers.slice(),
      lastEvent: S.lastEvent,
      feed: S.feed.slice(),
      winTeam: S.winTeam,
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'spymafia' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const phaseChanged = snap.phase !== S.phase || snap.day !== S.day;

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({ ...p }));
    S.hasBots = !!snap.hasBots;
    S.day = snap.day || 1;
    S.actedSeats = Array.isArray(snap.actedSeats) ? snap.actedSeats.slice() : [];
    S.whispers = Array.isArray(snap.whispers) ? snap.whispers.slice() : [];
    S.lastEvent = snap.lastEvent || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winTeam = snap.winTeam || null;
    S.winner = snap.winner || null;

    if (phaseChanged) {
      const role = myRoleId();
      const others = aliveList().filter((p) => p.seat !== mySeat);
      if (S.phase === 'night' && role === 'citizen') S.selectedTarget = 'SKIP';
      else S.selectedTarget = others[0] ? others[0].seat : 'SKIP';
    }
    if (wasEnd && S.phase === 'day') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const myTeam = ROLES[myRoleId()].team;
      const isMeWin = myTeam === S.winTeam;
      recordMultiOnlineMatchOnce(S, {
        gameId: 'spymafia',
        winner: isMeWin ? mySeat : S.winner,
        mySeat,
        participants: S.participants.map((p) => ({
          ...p,
          score: p.revealedRole && ROLES[p.revealedRole].team === S.winTeam ? 1 : 0,
        })),
        hasBots: S.hasBots,
        code: room.code,
        extra: { winTeam: S.winTeam, days: S.day },
      });
      if (isMeWin) sfx.win();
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
      renderConnecting(root, '스파이/마피아 연결 중', '호스트가 비밀 역할을 배정하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">SPY / MAFIA · 5~8P</div><h1>스파이 / 마피아</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HIDDEN ROLES · DAY &amp; NIGHT</span>
            <h2>낮에는 처형 투표, 밤에는 은밀한 작전</h2>
            <p>🕵️ 스파이 · 🔍 탐정 · 🛡 의사 · 👤 시민이 섞인 5~8인 심리 추리전.<br>온라인에서는 <b>좌석별 비공개 채널</b>로 내 역할과 조사 결과만 전달됩니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">단계 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myRole = ROLES[myRoleId()] || ROLES.citizen;
    const allies = myAllies();
    const detLogs = myDetLogs();
    const myCanAct = canActNow();
    const myActed = hasActed(mySeat);

    const tb = S.phase === 'end'
      ? ''
      : (S.phase === 'day_reveal' || S.phase === 'night_reveal')
        ? turnBannerHTML({ state: 'wait', label: S.phase === 'day_reveal' ? '낮 투표 결과' : '밤 작전 결과', detail: '결과를 확인하고 다음 단계로 넘어가세요' })
        : myCanAct
          ? turnBannerHTML({
            state: 'mine',
            label: S.phase === 'day' ? `☀ DAY ${S.day} 투표` : `🌙 NIGHT ${S.day} 행동`,
            detail: S.phase === 'day' ? '처형할 의심 인물을 지목하세요' : `${myRole.icon} ${myRole.name} 밤 행동을 선택하세요`,
          })
          : turnBannerHTML({ state: 'wait', label: me && !me.alive ? '탈락 관전' : '제출 완료', detail: '다른 생존자들의 선택을 기다리는 중…' });

    const roleCardHtml = !isSpec ? `
      <div class="sm-role-card team-${myRole.team}">
        <div class="sm-rc-top">
          <span class="sm-rc-badge">${myRole.icon} 내 비밀 역할 · ${esc(myRole.name)}</span>
          <b>${myRole.team === 'spy' ? '스파이 진영' : '시민 진영'}</b>
        </div>
        <p>${esc(myRole.desc)}</p>
        ${allies.length ? `<div class="sm-rc-extra">🕵️ 동료 스파이: <b>${esc(allies.join(', '))}</b></div>` : ''}
        ${detLogs.length ? `<div class="sm-rc-extra">🔍 조사 기록: ${detLogs.map((l) => `<span>D${l.day} ${esc(l.targetName)}→<b>${l.isSpy ? '스파이!' : '시민'}</b></span>`).join(' · ')}</div>` : ''}
      </div>
    ` : '';

    const whispersHtml = S.phase === 'day' && S.whispers.length ? `
      <div class="sm-whispers">
        <div class="sm-wh-k">💬 현장 발언 단서</div>
        ${S.whispers.map((w) => `<p>${esc(w)}</p>`).join('')}
      </div>
    ` : '';

    const actionHtml = (S.phase === 'day' || S.phase === 'night') ? (
      myCanAct ? (() => {
        const isNightCit = S.phase === 'night' && myRole.id === 'citizen';
        const candidates = aliveList().filter((p) => {
          if (S.phase === 'day') return p.seat !== mySeat;
          if (myRole.id === 'doctor') return true;
          return p.seat !== mySeat;
        });
        const actLabel = S.phase === 'day'
          ? '처형 투표 제출'
          : myRole.id === 'spy'
            ? '제거 대상 확정'
            : myRole.id === 'detective'
              ? '대상 조사 실행'
              : myRole.id === 'doctor'
                ? '보호 대상 확정'
                : '밤 경계 완료';
        return `<div class="sm-act-box">
          ${isNightCit
            ? `<p class="sm-cit-msg">🌙 시민은 밤에 주변을 경계하며 아침을 기다립니다.</p>`
            : `<div class="sm-targets">
                ${candidates.map((p) => `<button type="button" class="sm-tbtn ${S.selectedTarget === p.seat ? 'is-sel' : ''}" data-pick="${p.seat}">
                  <em>${SEAT_META[p.seat].sym}</em><span>${esc(p.name)}</span>
                </button>`).join('')}
                ${S.phase === 'day' ? `<button type="button" class="sm-tbtn ${S.selectedTarget === 'SKIP' ? 'is-sel' : ''}" data-pick="SKIP"><em>➖</em><span>기권</span></button>` : ''}
              </div>`}
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit">${actLabel}</button>
        </div>`;
      })() : `<div class="ga-wait-box">${me && !me.alive ? '탈락하여 관전 중입니다…' : myActed ? '선택을 완료했습니다. 다른 참가자를 기다리는 중…' : '단계를 준비하는 중…'}</div>`
    ) : '';

    const revealHtml = (S.phase === 'day_reveal' || S.phase === 'night_reveal') && S.lastEvent ? `
      <div class="cs-reveal ${S.lastEvent.kind === 'day' ? (S.lastEvent.executed ? 'is-clash' : 'is-win') : (S.lastEvent.killed ? 'is-neg' : 'is-win')}">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">${S.lastEvent.kind === 'day'
            ? (S.lastEvent.executed ? `⚖ ${esc(S.lastEvent.executed.name)} 처형!` : '⚖ 처형 없음')
            : (S.lastEvent.saved ? '🛡 의사 보호 성공!' : S.lastEvent.killed ? `🕵️ ${esc(S.lastEvent.killed.name)} 탈락!` : '🌙 평온한 밤')}</span>
          <b>DAY ${S.lastEvent.day}</b>
        </div>
        ${S.lastEvent.kind === 'day' ? `
          <div class="ga-rev-bids">
            ${S.lastEvent.voteRows.map((v) => `<div class="ga-rb">
              <span>${SEAT_META[v.seat].sym} ${esc(v.name)}</span>
              <b>→ ${esc(v.targetName)}</b>
            </div>`).join('')}
          </div>` : ''}
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${checkVictory() ? '최종 승리 진영 보기' : S.phase === 'day_reveal' ? `🌙 밤 단계로 (NIGHT ${S.day})` : `☀ 다음 날로 (DAY ${S.day + 1})`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 단계로 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = myRole.team === S.winTeam;
      return `<div class="result-screen">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winTeam === 'spy' ? '🕵️ 스파이 진영 승리!' : '🛡 시민 진영 승리!'}</h2>
        <p>${S.day}일간의 심리전이 종료되었습니다. 모든 참가자의 정체가 공개됩니다.</p>
        <div class="ma-rank-list">
          ${S.participants.map((p) => {
            const rm = ROLES[p.revealedRole || 'citizen'];
            const win = rm.team === S.winTeam;
            return `<div class="ma-rk-row ${win ? 'is-win' : ''}">
              <span class="ma-rk-n">${win ? '승' : '패'}</span>
              <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
              <span class="ma-rk-det">${p.alive ? '생존' : '탈락'}</span>
              <b class="ma-rk-sc">${rm.icon} ${esc(rm.name)}</b>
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
        <div class="ghead-title"><div class="k">SPY / MAFIA · ${S.participants.length}P</div><h1>스파이/마피아 <small>R${S.day} · 생존 ${aliveList().length}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${(S.phase === 'day' || S.phase === 'night') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'day' ? '낮 처형 투표' : '밤 비밀 작전'}</span>
      </div>` : ''}

      ${roleCardHtml}
      ${whispersHtml}
      ${actionHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ga-players">
        ${S.participants.map((p) => {
          const submitted = (S.phase === 'day' || S.phase === 'night') && p.alive && (p.isBot || hasActed(p.seat));
          const rev = p.revealedRole ? ROLES[p.revealedRole] : null;
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''} ${p.alive ? '' : 'is-dead'}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta">${p.alive ? '생존' : `탈락${rev ? ` (${rev.icon}${esc(rev.name)})` : ''}`}${(S.phase === 'day' || S.phase === 'night') && p.alive ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '고민중'}</em>` : ''}</span>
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
      if (a === 'rules') { openRules('spymafia'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('spymafia', { seats: S.seatsCount, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit') {
        submitAction(mySeat, S.selectedTarget || 'SKIP');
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
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 6; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const pk = e.target.closest('[data-pick]');
    if (pk && canActNow()) {
      sfx.tap();
      S.selectedTarget = pk.dataset.pick;
      paint();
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
          pushAllPrivates();
          flushPublish();
          return;
        }
        if (act.t === 'act' && act.seat) {
          const ok = submitAction(act.seat, act.target);
          if (!ok) {
            actSync.rejectHost(act, '지금은 행동할 수 없습니다');
            publishState(makeSnapshot());
          }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'spymafia' || dead) return;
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
