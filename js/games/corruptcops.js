/* ==========================================================================
   games/corruptcops.js — 부패 경찰 (CORRUPT COPS · 5~8인 수사팀 작전 & 방해 추리전)
   · 역할(priv/{seat} 비공개): 🕶 부패 경찰(5~7인 2명 / 8인 3명, 동료 인지) vs 🚓 청렴 경찰
   · 5번의 수사 작전 중 먼저 3승을 거둔 진영이 승리!
   · 매 라운드 2~3명의 수사팀 파견:
     - 수사팀원: [🚓 작전 성공] 또는 (부패 경찰만 선택 가능) [🕶 비밀 방해] 카드 비밀 제출
     - 비팀원: 의심되는 부패 경찰 1명 감시 지목 (최다 지목자는 다음 라운드 수사팀 배제!)
   · 개찰 시 방해 카드가 1장이라도 나오면 작전 실패(부패 1승), 전원 성공이면 청렴 1승!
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
const MAX_OPS = 5;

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

export function dealCopRoles(count) {
  const corruptCount = count >= 8 ? 3 : 2;
  const deck = [];
  for (let i = 0; i < corruptCount; i += 1) deck.push('corrupt');
  while (deck.length < count) deck.push('clean');
  return shuffle(deck);
}

function teamSizeFor(seatsCount, round) {
  if (seatsCount <= 5) return round === 1 || round === 3 ? 2 : 3;
  return round === 1 ? 2 : 3;
}

export function mountCorruptCops(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('corruptcops');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'op' | 'reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 6) : (savedP.seats || 6)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 35) : (savedP.timer ?? 35)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // public: [{ seat, pid, name, isBot, revealedRole }]
    rolesMap: {}, // host-only { seat: 'clean' | 'corrupt' }
    myPriv: null, // guest private { role, allies:[] }

    hasBots: false,
    round: 1,
    cleanWins: 0,
    corruptWins: 0,
    opHistory: [], // [{ round, teamSeats:[], fails, success }]
    teamSeats: [], // current round mission team
    watchedSeat: null, // excluded from current team due to suspicion
    actions: {}, // host-only { seat: { kind:'card'|'suspect', val } }
    actedSeats: [],
    selectedVal: '',
    lastRound: null,
    feed: [],
    winTeam: null, // 'clean' | 'corrupt'
    winner: null,
  };

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function myRole() {
    if (isHost) return S.rolesMap[mySeat] || 'clean';
    return (S.myPriv && S.myPriv.role) || 'clean';
  }

  function myAllies() {
    if (isHost) {
      if (S.rolesMap[mySeat] !== 'corrupt') return [];
      return S.participants.filter((p) => p.seat !== mySeat && S.rolesMap[p.seat] === 'corrupt').map((p) => p.name);
    }
    return (S.myPriv && S.myPriv.allies) || [];
  }

  function amOnTeam() {
    return S.teamSeats.includes(mySeat);
  }

  function hasActed(seat) {
    return S.actedSeats.includes(seat);
  }

  function canActNow() {
    if (dead || isSpec || S.phase !== 'op') return false;
    const me = myParticipant();
    if (!me || me.isBot) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasActed(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'op') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!p.isBot && !S.actions[p.seat]) {
          const onT = S.teamSeats.includes(p.seat);
          S.actions[p.seat] = onT
            ? { kind: 'card', val: 'PASS' }
            : { kind: 'suspect', val: S.teamSeats[0] || p.seat };
          if (!S.actedSeats.includes(p.seat)) S.actedSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미제출자 자동 처리', 1800);
      resolveOp();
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
    if (dead || S.phase !== 'op' || !S.timerSec || (isOnline && !isHost)) {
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, revealedRole: null });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, revealedRole: null });
        }
      }
      while (list.length < 5) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, revealedRole: null });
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
      revealedRole: null,
    }));
    S.hasBots = true;
  }

  function pushAllPrivates() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (p.isBot || p.seat === 'A') continue;
      const role = S.rolesMap[p.seat] || 'clean';
      const allies = role === 'corrupt'
        ? S.participants.filter((o) => o.seat !== p.seat && S.rolesMap[o.seat] === 'corrupt').map((o) => o.name)
        : [];
      publishPrivate(p.seat, { gameId: 'corruptcops', role, allies });
    }
  }

  function pickTeamForRound(roundNo) {
    const size = teamSizeFor(S.participants.length, roundNo);
    const eligible = S.participants.filter((p) => p.seat !== S.watchedSeat);
    const pool = eligible.length >= size ? eligible : S.participants;
    return shuffle(pool.map((p) => p.seat)).slice(0, size);
  }

  function pickAiAction(bot) {
    const role = S.rolesMap[bot.seat];
    const onT = S.teamSeats.includes(bot.seat);
    if (onT) {
      if (role === 'corrupt') {
        // 부패 경찰: 때때로 방해, 신중형은 첫 라운드에 가끔 위장 성공
        const sabProb = S.corruptWins === 2 ? 0.95 : S.persona === 'cautious' && S.round === 1 ? 0.55 : 0.82;
        return { kind: 'card', val: Math.random() < sabProb ? 'SABOTAGE' : 'PASS' };
      }
      return { kind: 'card', val: 'PASS' };
    }
    // 비팀원: 감시 지목
    const others = S.participants.filter((p) => p.seat !== bot.seat);
    if (role === 'corrupt') {
      const cleans = others.filter((o) => S.rolesMap[o.seat] === 'clean');
      return { kind: 'suspect', val: (cleans[Math.floor(Math.random() * cleans.length)] || others[0]).seat };
    }
    // 청렴 경찰은 실패했던 과거 작전 팀원 중 의심 가중치 부여
    const failedSeats = new Set();
    S.opHistory.filter((h) => !h.success).forEach((h) => h.teamSeats.forEach((st) => failedSeats.add(st)));
    const suspects = others.filter((o) => failedSeats.has(o.seat));
    const pool = suspects.length ? suspects : others;
    return { kind: 'suspect', val: pool[Math.floor(Math.random() * pool.length)].seat };
  }

  function defaultDraftForMe() {
    if (amOnTeam()) return 'PASS';
    const others = S.participants.filter((p) => p.seat !== mySeat);
    return others[0] ? others[0].seat : mySeat;
  }

  function startOp(roundNo) {
    S.round = roundNo;
    S.teamSeats = pickTeamForRound(roundNo);
    S.actions = {};
    S.actedSeats = [];
    S.lastRound = null;
    S.phase = 'op';

    for (const p of S.participants) {
      if (p.isBot) S.actions[p.seat] = pickAiAction(p);
    }
    S.selectedVal = defaultDraftForMe();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function startMatch() {
    buildParticipants();
    const dealt = dealCopRoles(S.participants.length);
    S.rolesMap = {};
    S.participants.forEach((p, idx) => { S.rolesMap[p.seat] = dealt[idx]; });
    S.cleanWins = 0;
    S.corruptWins = 0;
    S.opHistory = [];
    S.watchedSeat = null;
    S.feed = [`부패 경찰 수사 개시! ${S.participants.length}명 (부패 경찰 ${dealt.filter((r) => r === 'corrupt').length}명 잠복)`];
    S.winTeam = null;
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushAllPrivates();
    startOp(1);
  }

  function submitOpAction(seat, rawVal) {
    if (dead || S.phase !== 'op') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.actions[seat]) return false;
    const onT = S.teamSeats.includes(seat);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.actedSeats = [...S.actedSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'op', val: String(rawVal || ''), seq });
      paint();
      return true;
    }

    if (onT) {
      const canSab = S.rolesMap[seat] === 'corrupt';
      const val = (canSab && rawVal === 'SABOTAGE') ? 'SABOTAGE' : 'PASS';
      S.actions[seat] = { kind: 'card', val };
    } else {
      const target = S.participants.some((x) => x.seat === rawVal) ? rawVal : S.teamSeats[0];
      S.actions[seat] = { kind: 'suspect', val: target };
    }
    if (!S.actedSeats.includes(seat)) S.actedSeats.push(seat);
    sfx.chip();

    const allHumans = S.participants.filter((x) => !x.isBot).every((x) => !!S.actions[x.seat]);
    if (allHumans) {
      resolveOp();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveOp() {
    timer.stop();
    let passes = 0;
    let fails = 0;
    for (const st of S.teamSeats) {
      const act = S.actions[st];
      if (act && act.val === 'SABOTAGE') fails += 1;
      else passes += 1;
    }
    const success = fails === 0;
    if (success) S.cleanWins += 1;
    else S.corruptWins += 1;

    // 비팀원 감시 지목 집계 → 최다 지목자 다음 라운드 배제
    const susCounts = {};
    for (const p of S.participants) {
      if (S.teamSeats.includes(p.seat)) continue;
      const act = S.actions[p.seat];
      if (act && act.val) susCounts[act.val] = (susCounts[act.val] || 0) + 1;
    }
    let topSus = 0;
    let topSeats = [];
    for (const [st, c] of Object.entries(susCounts)) {
      if (c > topSus) { topSus = c; topSeats = [st]; }
      else if (c === topSus) topSeats.push(st);
    }
    const nextWatched = topSeats.length === 1 ? topSeats[0] : null;
    S.watchedSeat = nextWatched;

    const teamNames = S.teamSeats.map((st) => S.participants.find((p) => p.seat === st)?.name || st);
    const watchedName = nextWatched ? (S.participants.find((p) => p.seat === nextWatched)?.name || nextWatched) : null;

    S.opHistory.push({ round: S.round, teamSeats: S.teamSeats.slice(), fails, passes, success });
    S.feed.push(`작전 ${S.round} [${teamNames.join('·')}]: ${success ? '🚓 성공!' : `🕶 방해 ${fails}표로 실패!`}${watchedName ? ` · 감시 배제: ${watchedName}` : ''}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    if (success) sfx.point();
    else sfx.error();

    S.lastRound = {
      round: S.round,
      teamSeats: S.teamSeats.slice(),
      teamNames,
      passes,
      fails,
      success,
      watchedSeat: nextWatched,
      watchedName,
    };
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function winnerTeamNow() {
    if (S.cleanWins >= 3) return 'clean';
    if (S.corruptWins >= 3) return 'corrupt';
    if (S.round >= MAX_OPS) return S.cleanWins >= S.corruptWins ? 'clean' : 'corrupt';
    return null;
  }

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    const wt = winnerTeamNow();
    if (wt) {
      finishMatch(wt);
      return;
    }
    startOp(S.round + 1);
  }

  function finishMatch(winTeam) {
    timer.stop();
    S.phase = 'end';
    S.winTeam = winTeam;
    S.participants.forEach((p) => { p.revealedRole = S.rolesMap[p.seat]; });

    const isMeWin = myRole() === winTeam;
    const firstWinSeat = S.participants.find((p) => S.rolesMap[p.seat] === winTeam)?.seat || 'A';
    S.winner = isMeWin ? mySeat : firstWinSeat;

    if (isMeWin) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'corruptcops',
        winner: S.winner,
        participants: S.participants.map((p) => ({
          ...p,
          score: S.rolesMap[p.seat] === winTeam ? 1 : 0,
        })),
        hasBots: S.hasBots,
        extra: { winTeam, cleanWins: S.cleanWins, corruptWins: S.corruptWins },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'corruptcops',
        mode: 'ai',
        winner: isMeWin ? 'A' : 'B',
        scoreA: myRole() === 'clean' ? S.cleanWins : S.corruptWins,
        scoreB: myRole() === 'clean' ? S.corruptWins : S.cleanWins,
        names: {
          A: `${S.participants[0].name} (${S.rolesMap.A === 'corrupt' ? '부패' : '청렴'})`,
          B: S.rolesMap.A === 'corrupt' ? '청렴 경찰' : '부패 경찰',
        },
        meta: { seats: S.participants.length, winTeam, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (비밀 역할·개별 방해자 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'corruptcops',
      phase: S.phase,
      seatsCount: S.seatsCount,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        revealedRole: p.revealedRole || null,
      })),
      hasBots: S.hasBots,
      round: S.round,
      cleanWins: S.cleanWins,
      corruptWins: S.corruptWins,
      opHistory: S.opHistory.slice(),
      teamSeats: S.teamSeats.slice(),
      watchedSeat: S.watchedSeat,
      actedSeats: S.actedSeats.slice(),
      lastRound: S.lastRound,
      feed: S.feed.slice(),
      winTeam: S.winTeam,
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'corruptcops' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'op' && S.phase !== 'op');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({ ...p }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.cleanWins = snap.cleanWins || 0;
    S.corruptWins = snap.corruptWins || 0;
    S.opHistory = Array.isArray(snap.opHistory) ? snap.opHistory.slice() : [];
    S.teamSeats = Array.isArray(snap.teamSeats) ? snap.teamSeats.slice() : [];
    S.watchedSeat = snap.watchedSeat || null;
    S.actedSeats = Array.isArray(snap.actedSeats) ? snap.actedSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winTeam = snap.winTeam || null;
    S.winner = snap.winner || null;

    if (roundChanged) S.selectedVal = defaultDraftForMe();
    if (wasEnd && S.phase === 'op') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      const isMeWin = myRole() === S.winTeam;
      recordMultiOnlineMatchOnce(S, {
        gameId: 'corruptcops',
        winner: isMeWin ? mySeat : S.winner,
        mySeat,
        participants: S.participants.map((p) => ({
          ...p,
          score: p.revealedRole === S.winTeam ? 1 : 0,
        })),
        hasBots: S.hasBots,
        code: room.code,
        extra: { winTeam: S.winTeam, cleanWins: S.cleanWins, corruptWins: S.corruptWins },
      });
      if (isMeWin) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 제출할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '부패 경찰 연결 중', '호스트가 수사팀을 편성하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">CORRUPT COPS · 5~8P</div><h1>부패 경찰</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SECRET SABOTAGE · 5 OPERATIONS</span>
            <h2>수사팀 속 숨은 부패 경찰을 가려내라</h2>
            <p>5번의 수사 작전 중 <b>3승 선취!</b> 수사팀에 방해 카드가 1장이라도 섞이면 작전 실패.<br>과거 수사팀 교집합으로 부패 경찰을 추리해 감시 배제로 몰아내세요.</p>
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
            <div class="rs-label">작전 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">수사 개시</button>
        </div>
      </div>`;
      return;
    }

    const role = myRole();
    const isCorrupt = role === 'corrupt';
    const allies = myAllies();
    const onTeam = amOnTeam();
    const myCanAct = canActNow();
    const myActed = hasActed(mySeat);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: `작전 ${S.round} 결과`, detail: S.lastRound && S.lastRound.success ? '🚓 수사 작전 성공!' : '🕶 비밀 방해 발생 · 작전 실패!' })
        : myCanAct
          ? turnBannerHTML({
            state: 'mine',
            label: onTeam ? `🚓 작전 ${S.round} 파견됨` : `🔍 작전 ${S.round} 감시`,
            detail: onTeam ? '수사팀 작전 카드를 비밀 제출하세요' : '의심되는 부패 경찰 1명을 감시 지목하세요',
          })
          : turnBannerHTML({ state: 'wait', label: '제출 완료', detail: '다른 경찰들의 선택을 기다리는 중…' });

    const scoreBarHtml = `
      <div class="cc-scorebar">
        <div class="cc-sb is-clean"><span>🚓 청렴 경찰</span><b>${S.cleanWins} / 3</b></div>
        <div class="cc-ops">
          ${[1, 2, 3, 4, 5].map((n) => {
            const h = S.opHistory.find((x) => x.round === n);
            return `<i class="${h ? (h.success ? 'ok' : 'fail') : n === S.round ? 'now' : ''}">${n}</i>`;
          }).join('')}
        </div>
        <div class="cc-sb is-corrupt"><span>🕶 부패 경찰</span><b>${S.corruptWins} / 3</b></div>
      </div>
    `;

    const roleCardHtml = !isSpec ? `
      <div class="sm-role-card team-${isCorrupt ? 'spy' : 'citizen'}">
        <div class="sm-rc-top">
          <span class="sm-rc-badge">${isCorrupt ? '🕶 내 비밀 정체 · 부패 경찰' : '🚓 내 비밀 정체 · 청렴 경찰'}</span>
          <b>${isCorrupt ? '작전 3회 방해 목표' : '작전 3회 성공 목표'}</b>
        </div>
        <p>${isCorrupt ? '수사팀에 합류했을 때 [비밀 방해] 카드를 내 작전을 무산시키세요.' : '수사 기록에서 방해가 나온 팀원 조합을 비교해 부패 경찰을 감시 배제하세요.'}</p>
        ${allies.length ? `<div class="sm-rc-extra">🕶 동료 부패 경찰: <b>${esc(allies.join(', '))}</b></div>` : ''}
      </div>
    ` : '';

    const teamBoxHtml = S.phase === 'op' ? `
      <div class="cc-team">
        <div class="cc-team-k">🚨 작전 ${S.round} 파견 수사팀 (${S.teamSeats.length}명)</div>
        <div class="cc-team-list">
          ${S.teamSeats.map((st) => {
            const p = S.participants.find((x) => x.seat === st);
            return `<span class="cc-member ${st === mySeat ? 'is-me' : ''}">${SEAT_META[st].sym} ${esc(p ? p.name : st)}</span>`;
          }).join('')}
        </div>
      </div>
    ` : '';

    const actBoxHtml = S.phase === 'op' ? (
      myCanAct ? (
        onTeam ? `
          <div class="sm-act-box">
            <div class="sm-targets">
              <button type="button" class="sm-tbtn ${S.selectedVal === 'PASS' ? 'is-sel' : ''}" data-pick="PASS"><em>🚓</em><span>작전 성공</span></button>
              ${isCorrupt
                ? `<button type="button" class="sm-tbtn ${S.selectedVal === 'SABOTAGE' ? 'is-sel' : ''}" data-pick="SABOTAGE"><em>🕶</em><span>비밀 방해!</span></button>`
                : `<button type="button" class="sm-tbtn" disabled><em>🔒</em><span>청렴(성공만 가능)</span></button>`}
            </div>
            <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit">작전 카드 비밀 제출</button>
          </div>`
        : `
          <div class="sm-act-box">
            <div class="sm-targets">
              ${S.participants.filter((p) => p.seat !== mySeat).map((p) => `<button type="button" class="sm-tbtn ${S.selectedVal === p.seat ? 'is-sel' : ''}" data-pick="${p.seat}">
                <em>${SEAT_META[p.seat].sym}</em><span>${esc(p.name)}</span>
              </button>`).join('')}
            </div>
            <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit">의심 인물 감시 지목</button>
          </div>`
      ) : `<div class="ga-wait-box">${myActed ? '선택을 제출했습니다. 작전 개찰 대기 중…' : '작전을 준비하는 중…'}</div>`
    ) : '';

    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="cs-reveal ${S.lastRound.success ? 'is-win' : 'is-neg'}">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">${S.lastRound.success ? '🚓 작전 성공! (청렴 +1승)' : `🕶 비밀 방해 ${S.lastRound.fails}표 · 작전 실패!`}</span>
          <b>작전 ${S.lastRound.round}/5</b>
        </div>
        <div class="ga-rev-bids">
          <div class="ga-rb"><span>파견 수사팀</span><b>${esc(S.lastRound.teamNames.join(' · '))}</b></div>
          <div class="ga-rb ${S.lastRound.fails > 0 ? 'is-clash' : 'is-win'}"><span>개찰 결과 (익명)</span><b>성공 ${S.lastRound.passes}장 · 방해 ${S.lastRound.fails}장</b></div>
          ${S.lastRound.watchedName ? `<div class="ga-rb"><span>🔍 다음 라운드 감시 배제</span><b>${esc(S.lastRound.watchedName)}</b></div>` : ''}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${winnerTeamNow() ? '최종 진영 정산 보기' : `다음 작전 (R${S.round + 1}/5)`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 작전을 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = role === S.winTeam;
      return `<div class="result-screen">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winTeam === 'corrupt' ? '🕶 부패 경찰 진영 승리!' : '🚓 청렴 경찰 진영 승리!'}</h2>
        <p>최종 스코어 청렴 ${S.cleanWins} : ${S.corruptWins} 부패 — 전원 정체가 공개됩니다.</p>
        <div class="ma-rank-list">
          ${S.participants.map((p) => {
            const c = p.revealedRole === 'corrupt';
            const win = p.revealedRole === S.winTeam;
            return `<div class="ma-rk-row ${win ? 'is-win' : ''}">
              <span class="ma-rk-n">${win ? '승' : '패'}</span>
              <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
              <span class="ma-rk-det">${c ? '내부 방해자' : '수사대'}</span>
              <b class="ma-rk-sc">${c ? '🕶 부패' : '🚓 청렴'}</b>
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
        <div class="ghead-title"><div class="k">CORRUPT COPS · ${S.participants.length}P</div><h1>부패 경찰 <small>R${S.round}/${MAX_OPS}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${S.phase === 'op' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">작전 · 감시 제출</span>
      </div>` : ''}

      ${scoreBarHtml}
      ${roleCardHtml}
      ${teamBoxHtml}
      ${actBoxHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ga-players">
        ${S.participants.map((p) => {
          const submitted = S.phase === 'op' && (p.isBot || hasActed(p.seat));
          const inT = S.phase === 'op' && S.teamSeats.includes(p.seat);
          const watched = S.watchedSeat === p.seat;
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta">${inT ? '🚓팀원' : watched ? '🔍감시배제' : '대기'}${S.phase === 'op' ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '선택중'}</em>` : ''}</span>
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
      if (a === 'rules') { openRules('corruptcops'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('corruptcops', { seats: S.seatsCount, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit') {
        submitOpAction(mySeat, S.selectedVal || defaultDraftForMe());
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
    if (pk && !pk.disabled && canActNow()) {
      sfx.tap();
      S.selectedVal = pk.dataset.pick;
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
        if (act.t === 'op' && act.seat) {
          const ok = submitOpAction(act.seat, act.val);
          if (!ok) {
            actSync.rejectHost(act, '지금은 제출할 수 없습니다');
            publishState(makeSnapshot());
          }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'corruptcops' || dead) return;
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
