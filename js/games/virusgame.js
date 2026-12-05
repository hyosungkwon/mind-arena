/* ==========================================================================
   games/virusgame.js — 바이러스 게임 (VIRUS · 5~8인 감염·백신·격리 심리전)
   · 역할(priv/{seat} 비공개): ☣️ 테러리스트(1~2) · 🔬 연구원(1) · 📰 기자(1) · 🧬 시민
   · 매 라운드(최대 4R) 동시 행동:
     - 테러리스트: 대상 1명 감염 살포 (+ 면역)
     - 연구원: 대상 1명 치료제 투여(감염 완치·방어) + 백신 진척 +20%
     - 기자: 대상 1명 혈액 스캔(테러리스트·감염 여부 본인 로그 기록)
     - 시민: 백신 연구(+12%) + 의심자 1명 격리 제보!
   · 제보 최다 득표(2표 이상 단독)는 즉시 격리 & 정체 공개!
   · 승리: 테러리스트 전원 격리 or 백신 100% or 4R 종료 비감염 과반 → 시민 승 / 감염 ≥ 비감염 → 테러리스트 승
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
const MAX_ROUNDS = 4;

const ROLES = {
  terrorist: { id: 'terrorist', name: '테러리스트', team: 'virus', icon: '☣️', desc: '매 라운드 1명을 감염시켜 생존자의 절반 이상을 감염시키세요.' },
  researcher: { id: 'researcher', name: '연구원', team: 'citizen', icon: '🔬', desc: '1명에게 치료제를 투여(완치·방어)하고 백신 연구(+20%)를 진행합니다.' },
  reporter: { id: 'reporter', name: '기자', team: 'citizen', icon: '📰', desc: '1명을 스캔해 테러리스트·감염 여부를 비밀리에 확인합니다.' },
  citizen: { id: 'citizen', name: '시민', team: 'citizen', icon: '🧬', desc: '백신 연구(+12%)에 참여하며 의심되는 테러리스트 1명을 격리 제보합니다.' },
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

export function dealVirusRoles(count) {
  const tCount = count >= 7 ? 2 : 1;
  const deck = [];
  for (let i = 0; i < tCount; i += 1) deck.push('terrorist');
  deck.push('researcher', 'reporter');
  while (deck.length < count) deck.push('citizen');
  return shuffle(deck);
}

export function mountVirusGame(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('virusgame');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'act' | 'reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 6) : (savedP.seats || 6)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 35) : (savedP.timer ?? 35)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // public: [{ seat, pid, name, isBot, quarantined, revealedRole }]
    rolesMap: {}, // host-only
    infectedMap: {}, // host-only { seat: boolean }
    immuneMap: {}, // host-only { seat: boolean }
    scanLogs: {}, // host-only { seat: [{ round, targetName, isTerrorist, infected }] }
    myPriv: null, // guest local private state { role, infected, immune, allies, logs }

    hasBots: false,
    round: 1,
    vaccinePct: 0,
    infectedCount: 0, // public total infected count (without names!)
    actions: {}, // host-only { seat: targetSeat }
    actedSeats: [],
    selectedTarget: '',
    lastRound: null,
    feed: [],
    winTeam: null, // 'citizen' | 'virus'
    winner: null,
  };

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function activeList() {
    return S.participants.filter((p) => !p.quarantined);
  }

  function myRoleId() {
    if (isHost) return S.rolesMap[mySeat] || 'citizen';
    return (S.myPriv && S.myPriv.role) || 'citizen';
  }

  function myInfected() {
    if (isHost) return !!S.infectedMap[mySeat];
    return !!(S.myPriv && S.myPriv.infected);
  }

  function myImmune() {
    if (isHost) return !!S.immuneMap[mySeat];
    return !!(S.myPriv && S.myPriv.immune);
  }

  function myAllies() {
    if (isHost) {
      if (S.rolesMap[mySeat] !== 'terrorist') return [];
      return S.participants.filter((p) => p.seat !== mySeat && S.rolesMap[p.seat] === 'terrorist').map((p) => p.name);
    }
    return (S.myPriv && S.myPriv.allies) || [];
  }

  function myLogs() {
    if (isHost) return S.scanLogs[mySeat] || [];
    return (S.myPriv && S.myPriv.logs) || [];
  }

  function hasActed(seat) {
    return S.actedSeats.includes(seat);
  }

  function canActNow() {
    if (dead || isSpec || S.phase !== 'act') return false;
    const me = myParticipant();
    if (!me || me.isBot || me.quarantined) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasActed(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'act') return;
      if (isOnline && !isHost) return;
      for (const p of activeList()) {
        if (!p.isBot && !S.actions[p.seat]) {
          const others = activeList().filter((o) => o.seat !== p.seat);
          S.actions[p.seat] = others[0] ? others[0].seat : p.seat;
          if (!S.actedSeats.includes(p.seat)) S.actedSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미제출자 자동 행동 처리', 1800);
      resolveRound();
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
    if (dead || S.phase !== 'act' || !S.timerSec || (isOnline && !isHost)) {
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, quarantined: false, revealedRole: null });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, quarantined: false, revealedRole: null });
        }
      }
      while (list.length < 5) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, quarantined: false, revealedRole: null });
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
      quarantined: false,
      revealedRole: null,
    }));
    S.hasBots = true;
  }

  function pushAllPrivates() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (p.isBot || p.seat === 'A') continue;
      const role = S.rolesMap[p.seat] || 'citizen';
      const allies = role === 'terrorist'
        ? S.participants.filter((o) => o.seat !== p.seat && S.rolesMap[o.seat] === 'terrorist').map((o) => o.name)
        : [];
      publishPrivate(p.seat, {
        gameId: 'virusgame',
        role,
        infected: !!S.infectedMap[p.seat],
        immune: !!S.immuneMap[p.seat],
        allies,
        logs: S.scanLogs[p.seat] || [],
      });
    }
  }

  function pickAiTarget(bot) {
    const active = activeList();
    const others = active.filter((o) => o.seat !== bot.seat);
    if (!others.length) return bot.seat;
    const role = S.rolesMap[bot.seat];
    if (role === 'terrorist') {
      const clean = others.filter((o) => S.rolesMap[o.seat] !== 'terrorist' && !S.infectedMap[o.seat] && !S.immuneMap[o.seat]);
      return (clean[Math.floor(Math.random() * clean.length)] || others[0]).seat;
    }
    if (role === 'researcher') {
      const inf = active.filter((o) => S.infectedMap[o.seat]);
      if (inf.length && Math.random() < 0.55) return inf[Math.floor(Math.random() * inf.length)].seat;
      return active[Math.floor(Math.random() * active.length)].seat;
    }
    if (role === 'reporter') {
      const seen = new Set((S.scanLogs[bot.seat] || []).map((l) => l.targetSeat));
      const fresh = others.filter((o) => !seen.has(o.seat));
      return (fresh[Math.floor(Math.random() * fresh.length)] || others[0]).seat;
    }
    // citizen: 격리 제보
    const terrorists = others.filter((o) => S.rolesMap[o.seat] === 'terrorist');
    if (terrorists.length && Math.random() < (S.persona === 'aggressive' ? 0.42 : 0.3)) {
      return terrorists[Math.floor(Math.random() * terrorists.length)].seat;
    }
    return others[Math.floor(Math.random() * others.length)].seat;
  }

  function startRound(roundNo) {
    S.round = roundNo;
    S.phase = 'act';
    S.actions = {};
    S.actedSeats = [];
    S.lastRound = null;

    for (const p of activeList()) {
      if (p.isBot) S.actions[p.seat] = pickAiTarget(p);
    }
    const role = myRoleId();
    const pool = role === 'researcher' ? activeList() : activeList().filter((p) => p.seat !== mySeat);
    S.selectedTarget = pool[0] ? pool[0].seat : mySeat;
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();

    if (isHost && activeList().every((p) => p.isBot)) resolveRound();
  }

  function startMatch() {
    buildParticipants();
    const dealt = dealVirusRoles(S.participants.length);
    S.rolesMap = {};
    S.infectedMap = {};
    S.immuneMap = {};
    S.scanLogs = {};
    S.participants.forEach((p, idx) => {
      S.rolesMap[p.seat] = dealt[idx];
      S.infectedMap[p.seat] = false;
      S.immuneMap[p.seat] = dealt[idx] === 'terrorist';
      S.scanLogs[p.seat] = [];
    });
    S.vaccinePct = 0;
    S.infectedCount = 0;
    S.feed = [`바이러스 경보 발령! ${S.participants.length}명 (테러리스트 ${dealt.filter((r) => r === 'terrorist').length}명 잠복)`];
    S.winTeam = null;
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushAllPrivates();
    startRound(1);
  }

  function submitAction(seat, target) {
    if (dead || S.phase !== 'act') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || p.quarantined || S.actions[seat] != null) return false;
    const t = String(target || '');
    if (!activeList().some((a) => a.seat === t)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.actedSeats = [...S.actedSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'act', target: t, seq });
      paint();
      return true;
    }

    S.actions[seat] = t;
    if (!S.actedSeats.includes(seat)) S.actedSeats.push(seat);
    sfx.chip();

    const activeHumans = activeList().filter((x) => !x.isBot);
    if (activeHumans.every((x) => S.actions[x.seat] != null)) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function checkVictory() {
    const active = activeList();
    const activeTerrorists = active.filter((p) => S.rolesMap[p.seat] === 'terrorist');
    const activeCitizens = active.filter((p) => S.rolesMap[p.seat] !== 'terrorist');
    const infectedCits = activeCitizens.filter((p) => S.infectedMap[p.seat]).length;

    if (activeTerrorists.length === 0) return 'citizen';
    if (S.vaccinePct >= 100) return 'citizen';
    if (activeCitizens.length > 0 && infectedCits >= Math.ceil(activeCitizens.length / 2)) return 'virus';
    if (S.round >= MAX_ROUNDS) {
      return infectedCits * 2 >= activeCitizens.length ? 'virus' : 'citizen';
    }
    return null;
  }

  function resolveRound() {
    timer.stop();
    const active = activeList();
    const curedSet = new Set();
    let newInfections = 0;
    let curedCount = 0;
    let vaccineGain = 0;
    const reportCounts = {};

    // 1) 연구원 치료·방어 + 백신 +20%
    for (const p of active) {
      if (S.rolesMap[p.seat] === 'researcher') {
        const t = S.actions[p.seat];
        curedSet.add(t);
        if (S.infectedMap[t]) {
          S.infectedMap[t] = false;
          curedCount += 1;
        }
        S.immuneMap[t] = true;
        vaccineGain += 20;
      }
    }

    // 2) 테러리스트 바이러스 살포
    for (const p of active) {
      if (S.rolesMap[p.seat] === 'terrorist') {
        const t = S.actions[p.seat];
        if (t && S.rolesMap[t] !== 'terrorist' && !S.immuneMap[t] && !curedSet.has(t)) {
          if (!S.infectedMap[t]) {
            S.infectedMap[t] = true;
            newInfections += 1;
          }
        }
      }
    }

    // 3) 기자 스캔 + 시민 백신 연구 & 격리 제보
    for (const p of active) {
      const role = S.rolesMap[p.seat];
      const t = S.actions[p.seat];
      if (role === 'reporter' && t) {
        const tp = S.participants.find((x) => x.seat === t);
        if (tp) {
          S.scanLogs[p.seat].push({
            round: S.round,
            targetSeat: tp.seat,
            targetName: tp.name,
            isTerrorist: S.rolesMap[tp.seat] === 'terrorist',
            infected: !!S.infectedMap[tp.seat],
          });
        }
      }
      if (role === 'citizen') {
        vaccineGain += 12;
        if (t && t !== p.seat) reportCounts[t] = (reportCounts[t] || 0) + 1;
      }
    }

    S.vaccinePct = Math.min(100, S.vaccinePct + vaccineGain);

    // 4) 격리 제보 집계 (단독 최다 & 2표 이상 시 격리)
    let topV = 0;
    let topSeats = [];
    for (const [st, c] of Object.entries(reportCounts)) {
      if (c > topV) { topV = c; topSeats = [st]; }
      else if (c === topV) topSeats.push(st);
    }
    let quarantinedInfo = null;
    if (topSeats.length === 1 && topV >= 2) {
      const q = S.participants.find((x) => x.seat === topSeats[0]);
      if (q && !q.quarantined) {
        q.quarantined = true;
        q.revealedRole = S.rolesMap[q.seat];
        quarantinedInfo = { seat: q.seat, name: q.name, role: q.revealedRole, votes: topV };
      }
    }

    const activeCits = activeList().filter((p) => S.rolesMap[p.seat] !== 'terrorist');
    S.infectedCount = activeCits.filter((p) => S.infectedMap[p.seat]).length;

    pushAllPrivates();

    S.feed.push(`R${S.round}: 백신 ${S.vaccinePct}% (+${vaccineGain}%) · 누적 감염 ${S.infectedCount}명${quarantinedInfo ? ` · ${quarantinedInfo.name} 격리(${ROLES[quarantinedInfo.role].icon}${ROLES[quarantinedInfo.role].name})` : ''}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    if (quarantinedInfo && quarantinedInfo.role === 'terrorist') sfx.point();
    else if (newInfections > 0) sfx.error();
    else sfx.tap();

    S.lastRound = {
      round: S.round,
      newInfections,
      curedCount,
      vaccineGain,
      vaccinePct: S.vaccinePct,
      infectedCount: S.infectedCount,
      quarantined: quarantinedInfo,
    };
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    const vt = checkVictory();
    if (vt) {
      finishMatch(vt);
      return;
    }
    startRound(S.round + 1);
  }

  function finishMatch(winTeam) {
    timer.stop();
    S.phase = 'end';
    S.winTeam = winTeam;
    S.participants.forEach((p) => { p.revealedRole = S.rolesMap[p.seat]; });

    const myTeam = ROLES[myRoleId()].team;
    const isMeWin = myTeam === winTeam;
    const firstWinSeat = S.participants.find((p) => ROLES[S.rolesMap[p.seat]].team === winTeam)?.seat || 'A';
    S.winner = isMeWin ? mySeat : firstWinSeat;

    if (isMeWin) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'virusgame',
        winner: S.winner,
        participants: S.participants.map((p) => ({
          ...p,
          score: ROLES[S.rolesMap[p.seat]].team === winTeam ? 1 : 0,
        })),
        hasBots: S.hasBots,
        extra: { winTeam, vaccinePct: S.vaccinePct },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'virusgame',
        mode: 'ai',
        winner: isMeWin ? 'A' : 'B',
        scoreA: isMeWin ? 1 : 0,
        scoreB: isMeWin ? 0 : 1,
        names: {
          A: `${S.participants[0].name} (${ROLES[S.rolesMap.A].name})`,
          B: winTeam === 'virus' ? '테러리스트 진영' : '시민·연구원 진영',
        },
        meta: { seats: S.participants.length, winTeam, vaccinePct: S.vaccinePct, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (역할·개별 감염자 명단 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'virusgame',
      phase: S.phase,
      seatsCount: S.seatsCount,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        quarantined: p.quarantined,
        revealedRole: p.revealedRole || null,
      })),
      hasBots: S.hasBots,
      round: S.round,
      vaccinePct: S.vaccinePct,
      infectedCount: S.infectedCount,
      actedSeats: S.actedSeats.slice(),
      lastRound: S.lastRound,
      feed: S.feed.slice(),
      winTeam: S.winTeam,
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'virusgame' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'act' && S.phase !== 'act');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({ ...p }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.vaccinePct = snap.vaccinePct || 0;
    S.infectedCount = snap.infectedCount || 0;
    S.actedSeats = Array.isArray(snap.actedSeats) ? snap.actedSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winTeam = snap.winTeam || null;
    S.winner = snap.winner || null;

    if (roundChanged) {
      const role = myRoleId();
      const pool = role === 'researcher' ? activeList() : activeList().filter((p) => p.seat !== mySeat);
      S.selectedTarget = pool[0] ? pool[0].seat : mySeat;
    }
    if (wasEnd && S.phase === 'act') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const myTeam = ROLES[myRoleId()].team;
      const isMeWin = myTeam === S.winTeam;
      recordMultiOnlineMatchOnce(S, {
        gameId: 'virusgame',
        winner: isMeWin ? mySeat : S.winner,
        mySeat,
        participants: S.participants.map((p) => ({
          ...p,
          score: p.revealedRole && ROLES[p.revealedRole].team === S.winTeam ? 1 : 0,
        })),
        hasBots: S.hasBots,
        code: room.code,
        extra: { winTeam: S.winTeam, vaccinePct: S.vaccinePct },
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
      renderConnecting(root, '바이러스 게임 연결 중', '호스트가 격리 구역을 설정하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">VIRUS GAME · 5~8P</div><h1>바이러스 게임</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">INFECTION · VACCINE · QUARANTINE</span>
            <h2>바이러스 확산을 막고 백신을 완성하라</h2>
            <p>☣️ 테러리스트 · 🔬 연구원 · 📰 기자 · 🧬 시민이 겨루는 4라운드 생존전.<br>개별 감염 상태와 역할은 <b>좌석별 비공개 채널</b>로 본인에게만 통보됩니다.</p>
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
            <div class="rs-label">행동 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바이러스 게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myRole = ROLES[myRoleId()] || ROLES.citizen;
    const inf = myInfected();
    const imm = myImmune();
    const allies = myAllies();
    const logs = myLogs();
    const myCanAct = canActNow();
    const myActed = hasActed(mySeat);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: `R${S.round} 방역 보고`, detail: `백신 ${S.vaccinePct}% · 누적 감염 ${S.infectedCount}명` })
        : myCanAct
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${MAX_ROUNDS} 작전`, detail: `${myRole.icon} ${myRole.name} 대상을 선택하세요` })
          : turnBannerHTML({ state: 'wait', label: me && me.quarantined ? '격리됨' : '행동 완료', detail: '다른 참가자의 행동을 기다리는 중…' });

    const metersHtml = `
      <div class="vg-meters">
        <div class="vg-m">
          <span>🧪 백신 연구</span>
          <b>${S.vaccinePct}%</b>
          <div class="fd-bar"><i style="width:${S.vaccinePct}%;background:var(--green)"></i></div>
        </div>
        <div class="vg-m">
          <span>☣️ 확인된 감염자</span>
          <b class="${S.infectedCount > 0 ? 'is-red' : ''}">${S.infectedCount}명</b>
          <div class="fd-bar"><i style="width:${Math.min(100, S.infectedCount * 28)}%;background:var(--red)"></i></div>
        </div>
      </div>
    `;

    const roleCardHtml = !isSpec ? `
      <div class="sm-role-card team-${myRole.team === 'virus' ? 'spy' : 'citizen'}">
        <div class="sm-rc-top">
          <span class="sm-rc-badge">${myRole.icon} 내 역할 · ${esc(myRole.name)}</span>
          <b>${inf ? '☣ 감염됨!' : imm ? '🛡 항체 면역' : '정상'}</b>
        </div>
        <p>${esc(myRole.desc)}</p>
        ${allies.length ? `<div class="sm-rc-extra">☣️ 동료 테러리스트: <b>${esc(allies.join(', '))}</b></div>` : ''}
        ${logs.length ? `<div class="sm-rc-extra">📰 스캔 로그: ${logs.map((l) => `<span>R${l.round} ${esc(l.targetName)}→<b>${l.isTerrorist ? '☣테러리스트!' : l.infected ? '감염됨' : '정상'}</b></span>`).join(' · ')}</div>` : ''}
      </div>
    ` : '';

    const actBoxHtml = S.phase === 'act' ? (
      myCanAct ? (() => {
        const candidates = myRole.id === 'researcher' ? activeList() : activeList().filter((p) => p.seat !== mySeat);
        const btnText = myRole.id === 'terrorist'
          ? '☣ 바이러스 살포 확정'
          : myRole.id === 'researcher'
            ? '🔬 치료제 투여 & 연구'
            : myRole.id === 'reporter'
              ? '📰 혈액 스캔 실행'
              : '🧬 백신 연구 & 격리 제보';
        return `<div class="sm-act-box">
          <div class="sm-targets">
            ${candidates.map((p) => `<button type="button" class="sm-tbtn ${S.selectedTarget === p.seat ? 'is-sel' : ''}" data-pick="${p.seat}">
              <em>${SEAT_META[p.seat].sym}</em><span>${esc(p.name)}</span>
            </button>`).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit">${btnText}</button>
        </div>`;
      })() : `<div class="ga-wait-box">${me && me.quarantined ? '격리 구역에서 관전 중입니다…' : myActed ? '작전을 제출했습니다. 방역 집계 대기 중…' : '라운드를 준비하는 중…'}</div>`
    ) : '';

    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="cs-reveal ${S.lastRound.newInfections > 0 ? 'is-neg' : 'is-win'}">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">📋 R${S.lastRound.round} 방역 보고서</span>
          <b>백신 ${S.lastRound.vaccinePct}%</b>
        </div>
        <div class="ga-rev-bids">
          <div class="ga-rb"><span>신규 감염 발생</span><b>${S.lastRound.newInfections}명</b></div>
          <div class="ga-rb"><span>치료제 완치</span><b>${S.lastRound.curedCount}명</b></div>
          <div class="ga-rb"><span>백신 연구 진척</span><b>+${S.lastRound.vaccineGain}%</b></div>
          ${S.lastRound.quarantined ? `<div class="ga-rb is-clash"><span>🚨 격리 조치 (${S.lastRound.quarantined.votes}표)</span><b>${esc(S.lastRound.quarantined.name)} (${ROLES[S.lastRound.quarantined.role].icon}${esc(ROLES[S.lastRound.quarantined.role].name)})</b></div>` : ''}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${checkVictory() ? '최종 승리 진영 보기' : `다음 라운드 (R${S.round + 1}/${MAX_ROUNDS})`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 라운드를 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = myRole.team === S.winTeam;
      return `<div class="result-screen">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winTeam === 'virus' ? '☣️ 테러리스트 진영 승리!' : '🧬 시민·연구원 승리!'}</h2>
        <p>백신 ${S.vaccinePct}% · 최종 감염 ${S.infectedCount}명 — 전원 정체가 공개됩니다.</p>
        <div class="ma-rank-list">
          ${S.participants.map((p) => {
            const rm = ROLES[p.revealedRole || 'citizen'];
            const win = rm.team === S.winTeam;
            return `<div class="ma-rk-row ${win ? 'is-win' : ''}">
              <span class="ma-rk-n">${win ? '승' : '패'}</span>
              <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
              <span class="ma-rk-det">${p.quarantined ? '격리' : '활동'}</span>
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
        <div class="ghead-title"><div class="k">VIRUS GAME · ${S.participants.length}P</div><h1>바이러스 게임 <small>R${S.round}/${MAX_ROUNDS}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${S.phase === 'act' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">동시 비밀 작전</span>
      </div>` : ''}

      ${metersHtml}
      ${roleCardHtml}
      ${actBoxHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ga-players">
        ${S.participants.map((p) => {
          const submitted = S.phase === 'act' && !p.quarantined && (p.isBot || hasActed(p.seat));
          const rev = p.revealedRole ? ROLES[p.revealedRole] : null;
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''} ${p.quarantined ? 'is-dead' : ''}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta">${p.quarantined ? `격리${rev ? ` (${rev.icon}${esc(rev.name)})` : ''}` : '활동중'}${S.phase === 'act' && !p.quarantined ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '작전중'}</em>` : ''}</span>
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
      if (a === 'rules') { openRules('virusgame'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('virusgame', { seats: S.seatsCount, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit') {
        submitAction(mySeat, S.selectedTarget);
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
        if (!priv || priv.gameId !== 'virusgame' || dead) return;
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
