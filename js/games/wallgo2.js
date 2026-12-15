/* ==========================================================================
   games/wallgo2.js — 벽바둑 2 (WALL GO 2 · 데블스 플랜 S3 감옥 매치 · 3인 전용)
   · wallgo-core.js 공용 보드·벽·Flood-fill 엔진 사용
   · 3인 고정(A·B·C) · 각자 ■ 사각 말(직진 1~2칸) + ● 원형 말(인접 1칸) 2기 운용
   · 플레이어당 최대 벽 수량 제한(7×7 10개 · 5×5 7개) · 벽 소진 후 PASS 가능
   · 모든 말이 벽으로 분리되거나 전원 PASS 시 종료 → 단독 도달 영역 최다 승(동점 시 남은 벽 많은 쪽)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';
import {
  DIRS, createWalls, cloneWalls, hasWall, setWall, openDirs,
  reachableWallGo2Cells, analyzeTerritories, anyWallPlaceable, evaluateCandidate,
} from './wallgo-core.js';

const TIMER_OPTIONS = [0, 15, 30, 60];
const SIZE_OPTIONS = [
  { v: 5, label: '5×5 (빠름 · 벽 7)' },
  { v: 7, label: '7×7 (정통 · 벽 10)' },
];

const SEAT_META = {
  A: { cls: 'wg-a', label: '골드', bot: 'AI 알파' },
  B: { cls: 'wg-b', label: '시안', bot: 'AI 베타' },
  C: { cls: 'wg-c', label: '바이올렛', bot: 'AI 감마' },
};

const SHAPE_SYM = { sq: '■', ci: '●' };
const SHAPE_NAME = { sq: '사각 말(직진 1~2칸)', ci: '원형 말(인접 1칸)' };

function maxWallsForSize(n) {
  return n === 5 ? 7 : 10;
}

function initialWallGo2Pieces(n) {
  const layout7 = {
    A: [{ r: 1, c: 1, shape: 'sq' }, { r: 5, c: 5, shape: 'ci' }],
    B: [{ r: 1, c: 5, shape: 'sq' }, { r: 5, c: 1, shape: 'ci' }],
    C: [{ r: 3, c: 1, shape: 'sq' }, { r: 3, c: 5, shape: 'ci' }],
  };
  const layout5 = {
    A: [{ r: 0, c: 1, shape: 'sq' }, { r: 4, c: 3, shape: 'ci' }],
    B: [{ r: 1, c: 4, shape: 'sq' }, { r: 3, c: 0, shape: 'ci' }],
    C: [{ r: 1, c: 1, shape: 'sq' }, { r: 3, c: 3, shape: 'ci' }],
  };
  const src = n === 5 ? layout5 : layout7;
  const list = [];
  let pid = 0;
  for (const st of ['A', 'B', 'C']) {
    for (const item of src[st]) {
      list.push({ id: pid++, seat: st, r: item.r, c: item.c, shape: item.shape });
    }
  }
  return list;
}

/** 3인 벽바둑 2 전략 AI: 내 영역 − max(상대 영역) + 남은 벽 관리 */
function pickAiAction(pieces, walls, wallsLeft, n, seat, seats, personaId, level) {
  const canPlaceWall = (wallsLeft[seat] || 0) > 0;
  const baseInfo = analyzeTerritories(pieces, walls, n, seats);
  const myBase = baseInfo.scores[seat] || 0;
  const bestOppBase = Math.max(0, ...seats.filter((s) => s !== seat).map((s) => baseInfo.scores[s] || 0));

  if (!canPlaceWall) {
    // 벽을 모두 소진한 상태: 우세하면 패스해 종료 유도, 아니면 자리 이동 탐색
    if (myBase >= bestOppBase) return { pass: true };
  }

  const mine = pieces.filter((p) => p.seat === seat);
  const candidates = [];
  for (const p of mine) {
    const cells = reachableWallGo2Cells(pieces, walls, n, p);
    for (const cell of cells) {
      const dirs = canPlaceWall ? openDirs(walls, n, cell.r, cell.c) : [];
      if (!dirs.length) {
        candidates.push({ pieceId: p.id, r: cell.r, c: cell.c, dir: '' });
      } else {
        for (const dir of dirs) {
          candidates.push({ pieceId: p.id, r: cell.r, c: cell.c, dir });
        }
      }
    }
  }
  if (!candidates.length) return canPlaceWall ? null : { pass: true };

  const pool = candidates.length > 64
    ? candidates.sort(() => Math.random() - 0.5).slice(0, 64)
    : candidates;

  let best = pool[0];
  let bestScore = -1e9;
  const scored = [];
  for (const cand of pool) {
    const simPieces = pieces.map((x) => (x.id === cand.pieceId ? { ...x, r: cand.r, c: cand.c } : x));
    const simWalls = cloneWalls(walls);
    if (cand.dir) setWall(simWalls, n, cand.r, cand.c, cand.dir, seat);
    const sc = evaluateCandidate({
      simPieces, simWalls, n, seat, seats, baseInfo, cand, personaId,
      threePlayerMode: true,
    });
    scored.push({ cand, sc });
    if (sc > bestScore) {
      bestScore = sc;
      best = cand;
    }
  }
  if (!canPlaceWall && bestScore < (myBase - bestOppBase) * 16 + 4) {
    return { pass: true };
  }
  /* 기존 평가점은 그대로, 최종 선택만 난이도 계층(잡음·실수율)에 맡긴다 */
  const picked = botPick(scored, (x) => x.sc, { level, persona: personaId });
  return picked ? picked.cand : best;
}

export function mountWallGo2(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('wallgo2');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'end'
    step: 'move', // 'move' | 'wall'
    size: Number(isOnline ? roomSet.size : prefs.size) || 7,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? roomSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    participants: [],
    hasBots: false,
    pieces: [],
    walls: createWalls(7),
    wallsLeft: { A: 10, B: 10, C: 10 },
    passStreak: 0,
    turnIdx: 0,
    turnCount: 0,
    selectedId: null,
    movedFrom: null,
    lastWall: null,
    lastEvent: '',
    winner: null,
    winners: [],
    scores: {},
    maxRegion: {},
  };

  let dead = false;
  let aiTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      const cur = currentP();
      if (!cur || cur.isBot) return;
      const act = pickAiAction(S.pieces, S.walls, S.wallsLeft, S.size, cur.seat, activeSeats(), 'cautious');
      if (act && act.pass) {
        toast(`${cur.name} 시간 초과 · 자동 패스`, 1400);
        commitPass(cur.seat);
      } else if (act) {
        toast(`${cur.name} 시간 초과 · 자동 배치`, 1400);
        commitFullTurn(act);
      }
    },
  });

  function onModalEvt(e) {
    modalPaused = !!(e && e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function activeSeats() {
    return S.participants.map((p) => p.seat);
  }
  function currentP() {
    return S.participants[S.turnIdx] || S.participants[0];
  }
  function canActNow() {
    if (S.phase !== 'play') return false;
    const cur = currentP();
    if (!cur || cur.isBot) return false;
    if (isOnline) return cur.seat === mySeat && !actSync.isLocked();
    return true;
  }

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
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost) || currentP()?.isBot) {
      timer.stop();
      return;
    }
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const seats = SEAT_ORDER.slice(0, 3);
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false });
        } else {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true });
        }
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
    }));
    S.hasBots = true;
  }

  function startMatch() {
    clearTimeout(aiTimer);
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    buildParticipants();
    const n = S.size === 5 ? 5 : 7;
    S.size = n;
    const mw = maxWallsForSize(n);
    S.pieces = initialWallGo2Pieces(n);
    S.walls = createWalls(n);
    S.wallsLeft = { A: mw, B: mw, C: mw };
    S.passStreak = 0;
    S.turnIdx = 0;
    S.turnCount = 0;
    S.step = 'move';
    S.selectedId = S.pieces.find((p) => p.seat === 'A')?.id ?? null;
    S.movedFrom = null;
    S.lastWall = null;
    S.lastEvent = '';
    S.winner = null;
    S.winners = [];
    const info = analyzeTerritories(S.pieces, S.walls, n, activeSeats());
    S.scores = info.scores;
    S.maxRegion = info.maxRegion;
    S.phase = 'play';
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTurnTimer();
    maybeScheduleAi();
  }

  function finishMatch(info, reasonText = '') {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.step = 'move';
    S.selectedId = null;
    S.movedFrom = null;
    S.scores = info.scores;
    S.maxRegion = info.maxRegion;
    if (reasonText) S.lastEvent = reasonText;

    const seats = activeSeats();
    const sorted = seats.slice().sort((a, b) => (
      (info.scores[b] - info.scores[a])
      || ((S.wallsLeft[b] || 0) - (S.wallsLeft[a] || 0))
    ));
    const top = sorted[0];
    const topSc = info.scores[top] || 0;
    const topW = S.wallsLeft[top] || 0;
    S.winners = sorted.filter((st) => (info.scores[st] || 0) === topSc && (S.wallsLeft[st] || 0) === topW);
    S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'wallgo2',
        winner: S.winner,
        participants: S.participants,
        hasBots: S.hasBots,
        extra: { scores: info.scores, wallsLeft: S.wallsLeft, size: S.size },
      });
    } else if (!isOnline) {
      const mySc = info.scores.A || 0;
      const oppMax = Math.max(0, ...seats.filter((s) => s !== 'A').map((s) => info.scores[s] || 0));
      addMatch({
        gameId: 'wallgo2',
        mode: 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: mySc,
        scoreB: oppMax,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { size: S.size, seats: 3, wallsLeft: S.wallsLeft.A },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function advanceTurn(didPass = false) {
    const seats = activeSeats();
    const info = analyzeTerritories(S.pieces, S.walls, S.size, seats);
    S.scores = info.scores;
    S.maxRegion = info.maxRegion;
    S.turnCount += 1;
    S.passStreak = didPass ? S.passStreak + 1 : 0;

    const allOutOfWalls = seats.every((st) => (S.wallsLeft[st] || 0) <= 0);
    if (info.separated) {
      finishMatch(info, '모든 말이 벽으로 완전히 분리되었습니다.');
      return;
    }
    if (S.passStreak >= seats.length) {
      finishMatch(info, '3인 전원 패스로 경기가 종료되었습니다.');
      return;
    }
    if (!anyWallPlaceable(S.pieces, S.walls, S.size, reachableWallGo2Cells) || S.turnCount >= S.size * S.size * 3) {
      finishMatch(info, '더 이상 영역을 가를 수 없어 종료되었습니다.');
      return;
    }
    if (allOutOfWalls && S.turnCount >= seats.length * maxWallsForSize(S.size) + 6) {
      finishMatch(info, '전원 벽을 모두 소진해 영역 정산으로 종료되었습니다.');
      return;
    }

    S.turnIdx = (S.turnIdx + 1) % S.participants.length;
    S.step = 'move';
    S.movedFrom = null;
    const nextSeat = currentP().seat;
    S.selectedId = S.pieces.find((p) => p.seat === nextSeat)?.id ?? null;

    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTurnTimer();
    maybeScheduleAi();
  }

  function commitPass(seat) {
    if (S.phase !== 'play') return false;
    const cur = currentP();
    if (!cur || cur.seat !== seat) return false;
    if ((S.wallsLeft[seat] || 0) > 0) return false;
    S.lastEvent = `${cur.name} 패스 선언 (연속 ${S.passStreak + 1}/3)`;
    sfx.tap();
    advanceTurn(true);
    return true;
  }

  function commitFullTurn({ pieceId, r, c, dir }) {
    if (S.phase !== 'play') return false;
    const cur = currentP();
    const p = S.pieces.find((x) => x.id === pieceId && x.seat === cur.seat);
    if (!p) return false;
    const reach = reachableWallGo2Cells(S.pieces, S.walls, S.size, p);
    if (!reach.some((x) => x.r === r && x.c === c)) return false;

    const hasBudget = (S.wallsLeft[cur.seat] || 0) > 0;
    const availDirs = openDirs(S.walls, S.size, r, c);
    if (hasBudget && availDirs.length > 0 && (!dir || !availDirs.includes(dir))) return false;

    p.r = r;
    p.c = c;
    if (hasBudget && dir && !hasWall(S.walls, S.size, r, c, dir)) {
      setWall(S.walls, S.size, r, c, dir, cur.seat);
      S.wallsLeft[cur.seat] = Math.max(0, (S.wallsLeft[cur.seat] || 0) - 1);
      S.lastWall = { r, c, dir, seat: cur.seat };
      S.lastEvent = `${cur.name} · ${SHAPE_SYM[p.shape]} 이동 + 벽 설치 (잔여 ${S.wallsLeft[cur.seat]})`;
    } else {
      S.lastEvent = `${cur.name} · ${SHAPE_SYM[p.shape]} 이동 (벽 소진)`;
    }
    sfx.place();
    advanceTurn(false);
    return true;
  }

  function maybeScheduleAi() {
    clearTimeout(aiTimer);
    if (dead || S.phase !== 'play') return;
    if (isOnline && !isHost) return;
    const cur = currentP();
    if (!cur || !cur.isBot) return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const act = pickAiAction(S.pieces, S.walls, S.wallsLeft, S.size, cur.seat, activeSeats(), S.persona, S.botLevel);
      if (act && act.pass) commitPass(cur.seat);
      else if (act) commitFullTurn(act);
      else advanceTurn(true);
    }, 560);
  }

  /* ---------- 온라인 동기화 ---------- */
  function makeSnapshot() {
    return {
      gameId: 'wallgo2',
      phase: S.phase,
      step: S.step,
      size: S.size,
      timerSec: S.timerSec,
      participants: S.participants,
      hasBots: S.hasBots,
      pieces: S.pieces,
      walls: S.walls,
      wallsLeft: S.wallsLeft,
      passStreak: S.passStreak,
      turnIdx: S.turnIdx,
      turnCount: S.turnCount,
      selectedId: S.selectedId,
      movedFrom: S.movedFrom,
      lastWall: S.lastWall,
      lastEvent: S.lastEvent,
      winner: S.winner,
      winners: S.winners,
      scores: S.scores,
      maxRegion: S.maxRegion,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'wallgo2' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    Object.assign(S, snap);
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'wallgo2',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { scores: S.scores, wallsLeft: S.wallsLeft, size: S.size },
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    paint();
  }

  /* ---------- 렌더 ---------- */
  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '벽바둑 2 연결 중', '호스트가 3인 보드를 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">WALL GO 2 · 3P</div><h1>벽바둑 2</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <h2>■ 직진 말과 ● 원형 말로 3인 영토를 가두세요</h2>
            <p>3인 고정 대결! 사각 말(■)은 직진 1~2칸, 원형 말(●)은 인접 1칸 이동 후 한정된 벽을 세웁니다. 벽을 모두 쓰면 PASS 선언이 가능하며, 단독 도달 영역이 가장 넓은 플레이어가 승리합니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">보드 크기 · 벽 수량</div>
            <div class="seg">${SIZE_OPTIONS.map((o) => `<button type="button" data-size="${o.v}" class="${S.size === o.v ? 'is-active gold' : ''}">${esc(o.label)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 난이도</div>
            <div class="seg">${BOT_LEVELS.map((l) => `<button type="button" data-botlevel="${l.id}" class="${S.botLevel === l.id ? 'is-active gold' : ''}" title="${esc(l.desc)}">${l.icon} ${esc(l.label)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">매 턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const n = S.size;
    const seats = activeSeats();
    const info = analyzeTerritories(S.pieces, S.walls, n, seats);
    const cur = currentP();
    const myTurn = canActNow();
    const curWallsLeft = S.wallsLeft[cur.seat] || 0;
    const selPiece = S.pieces.find((p) => p.id === S.selectedId) || null;
    const reachSet = new Set();
    if (myTurn && S.step === 'move' && selPiece && selPiece.seat === cur.seat) {
      for (const rc of reachableWallGo2Cells(S.pieces, S.walls, n, selPiece)) {
        reachSet.add(`${rc.r},${rc.c}`);
      }
    }
    const wallDirs = (myTurn && S.step === 'wall' && selPiece && curWallsLeft > 0)
      ? openDirs(S.walls, n, selPiece.r, selPiece.c)
      : [];

    const pieceAt = new Map();
    for (const p of S.pieces) pieceAt.set(`${p.r},${p.c}`, p);

    let cellsHtml = '';
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        const key = `${r},${c}`;
        const p = pieceAt.get(key);
        const owner = info.cellOwner[r][c];
        const isSel = !!(p && selPiece && p.id === selPiece.id);
        const isReach = reachSet.has(key);
        const wN = r > 0 ? S.walls.h[r - 1][c] : '';
        const wS = r < n - 1 ? S.walls.h[r][c] : '';
        const wW = c > 0 ? S.walls.v[r][c - 1] : '';
        const wE = c < n - 1 ? S.walls.v[r][c] : '';
        const canN = isSel && wallDirs.includes('N');
        const canS = isSel && wallDirs.includes('S');
        const canW = isSel && wallDirs.includes('W');
        const canE = isSel && wallDirs.includes('E');

        cellsHtml += `<div class="wg-cell ${owner ? `own-${owner.toLowerCase()}` : ''} ${isReach ? 'is-reach' : ''} ${isSel ? 'is-sel' : ''}" data-cell="${r},${c}">
          ${p ? `<span class="wg-piece wg2-piece ${SEAT_META[p.seat].cls} sh-${p.shape} ${isSel ? 'is-sel' : ''}" data-piece="${p.id}" title="${SHAPE_NAME[p.shape]}">${SHAPE_SYM[p.shape]}</span>` : ''}
          ${wN ? `<i class="wg-w w-n ${SEAT_META[wN].cls}"></i>` : (canN ? `<button type="button" class="wg-w-slot w-n" data-wdir="N" aria-label="위쪽 벽 설치"></button>` : '')}
          ${wS ? `<i class="wg-w w-s ${SEAT_META[wS].cls}"></i>` : (canS ? `<button type="button" class="wg-w-slot w-s" data-wdir="S" aria-label="아래쪽 벽 설치"></button>` : '')}
          ${wW ? `<i class="wg-w w-w ${SEAT_META[wW].cls}"></i>` : (canW ? `<button type="button" class="wg-w-slot w-w" data-wdir="W" aria-label="왼쪽 벽 설치"></button>` : '')}
          ${wE ? `<i class="wg-w w-e ${SEAT_META[wE].cls}"></i>` : (canE ? `<button type="button" class="wg-w-slot w-e" data-wdir="E" aria-label="오른쪽 벽 설치"></button>` : '')}
        </div>`;
      }
    }

    const resultBanner = S.phase === 'end' ? (() => {
      const winNames = S.winners.map((st) => (S.participants.find((x) => x.seat === st)?.name || st)).join(' · ');
      const isMeWin = S.winners.includes(mySeat) || (!isOnline && S.winners.includes('A'));
      const title = S.winner === 'draw' ? `공동 우승 (${winNames})` : `${winNames} 승리!`;
      return `<div class="result-screen wg-result">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${esc(title)}</h2>
        <p>${esc(S.lastEvent || '단독 도달 영역 칸 수(동점 시 남은 벽 수)로 승패가 결정되었습니다.')}</p>
        <div class="wg-final-scores">
          ${S.participants.map((p) => `<div class="wg-fs ${S.winners.includes(p.seat) ? 'is-win' : ''}">
            <span class="${SEAT_META[p.seat].cls}">${esc(p.name)} (벽 ${S.wallsLeft[p.seat] || 0})</span>
            <b>${info.scores[p.seat] || 0}칸</b>
          </div>`).join('')}
        </div>
        <div class="rs-actions">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button><button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button><button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>`}
        </div>
      </div>`;
    })() : '';

    const statusLine = S.phase === 'end'
      ? (S.lastEvent || '경기 종료 · 영역 분할 완료')
      : !myTurn
        ? `${cur.name}님이 수를 고민하는 중…`
        : S.step === 'move'
          ? (selPiece
            ? `${SHAPE_SYM[selPiece.shape]} ${SHAPE_NAME[selPiece.shape]} 선택됨 · 밝은 칸으로 이동하세요${curWallsLeft <= 0 ? ' (또는 패스 가능)' : ''}`
            : '내 말(■ 사각 / ● 원형)을 선택해 이동하세요')
          : '2단계: 이동한 말 주변의 빛나는 변(또는 아래 버튼)을 눌러 벽을 세우세요';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">WALL GO 2 · 3P · ${n}×${n}</div><h1>벽바둑 2 <small>${S.turnCount}턴</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${S.phase === 'end' ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', detail: S.step === 'move' ? '■ 직진 1~2칸 / ● 인접 1칸 이동' : `벽 1개 설치 (남은 벽 ${curWallsLeft}개)` }
        : { state: 'opp', detail: `${cur.name}님이 수를 고민하는 중…` })}

      ${S.phase === 'play' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${esc(cur.name)}</span>
      </div>` : ''}

      <div class="wg-players cols-3">
        ${S.participants.map((p, idx) => `
          <div class="wg-p ${SEAT_META[p.seat].cls} ${S.phase === 'play' && idx === S.turnIdx ? 'is-turn' : ''}">
            <div class="wg2-p-col">
              <span class="wg-p-name"><em>■●</em>${esc(p.name)}</span>
              <span class="wg2-wleft">벽 ${S.wallsLeft[p.seat] || 0}개</span>
            </div>
            <b class="wg-p-sc">${info.scores[p.seat] || 0}칸</b>
          </div>`).join('')}
      </div>

      <div class="wg-status">${esc(statusLine)}</div>

      <div class="wg-board-wrap">
        <div class="wg-board" style="--wg-n:${n}">${cellsHtml}</div>
      </div>

      ${S.phase === 'play' && myTurn && S.step === 'move' && curWallsLeft <= 0 ? `
        <div class="wg2-pass-bar">
          <span>남은 벽 0개 · 이동하거나 패스할 수 있습니다 (연속 패스 ${S.passStreak}/3)</span>
          <button type="button" class="btn btn-gold btn-sm" data-act="pass">패스 (PASS)</button>
        </div>` : ''}

      ${S.phase === 'play' && myTurn && S.step === 'wall' ? `
        <div class="wg-wall-bar">
          <div class="wg-dir-btns">
            ${DIRS.map((d) => `<button type="button" class="btn btn-sm ${wallDirs.includes(d.k) ? 'btn-gold' : 'btn-ghost'}"
              data-wdir="${d.k}" ${wallDirs.includes(d.k) ? '' : 'disabled'}>${d.label}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-act="undo-move">↩ 이동 취소</button>
        </div>` : ''}

      ${resultBanner}
    </div>`;
    paintTimerBar();
  }

  /* ---------- 인터랙션 ---------- */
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
      if (a === 'rules') { openRules('wallgo2'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setPref('lastBotLevel', S.botLevel);
          setMatchPrefs('wallgo2', { size: S.size, timer: S.timerSec, botLevel: S.botLevel });
        }
        startMatch();
        return;
      }
      if (a === 'pass' && canActNow() && S.step === 'move') {
        const cur = currentP();
        if ((S.wallsLeft[cur.seat] || 0) > 0) return;
        if (isOnline && !isHost) {
          sendAction({ t: 'pass', seq: actSync.nextSeq() });
          paint();
          return;
        }
        commitPass(cur.seat);
        return;
      }
      if (a === 'undo-move' && S.step === 'wall' && S.movedFrom) {
        const p = S.pieces.find((x) => x.id === S.movedFrom.id);
        if (p) { p.r = S.movedFrom.r; p.c = S.movedFrom.c; }
        S.step = 'move';
        S.movedFrom = null;
        paint();
        return;
      }
    }

    if (S.phase === 'setup') {
      const zb = e.target.closest('[data-size]');
      if (zb) { sfx.tap(); S.size = Number(zb.dataset.size) || 7; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const lb = e.target.closest('[data-botlevel]');
      if (lb) { sfx.tap(); S.botLevel = botLevelById(lb.dataset.botlevel).id; setPref('lastBotLevel', S.botLevel); setMatchPrefs('wallgo2', { botLevel: S.botLevel }); paint(); return; }
      const tb = e.target.closest('[data-timer]');
      if (tb) { sfx.tap(); S.timerSec = Number(tb.dataset.timer) || 0; paint(); return; }
      return;
    }

    if (!canActNow()) return;
    const cur = currentP();

    // Step 2: 벽 설치 클릭
    const wb = e.target.closest('[data-wdir]');
    if (wb && S.step === 'wall' && S.selectedId != null) {
      const dir = wb.dataset.wdir;
      const p = S.pieces.find((x) => x.id === S.selectedId);
      if (!p || hasWall(S.walls, S.size, p.r, p.c, dir) || (S.wallsLeft[cur.seat] || 0) <= 0) return;
      if (isOnline && !isHost) {
        const orig = S.movedFrom || { id: p.id, r: p.r, c: p.c };
        setWall(S.walls, S.size, p.r, p.c, dir, cur.seat);
        S.wallsLeft[cur.seat] = Math.max(0, (S.wallsLeft[cur.seat] || 0) - 1);
        S.step = 'move';
        S.movedFrom = null;
        sendAction({ t: 'turn', pieceId: orig.id, r: p.r, c: p.c, dir, seq: actSync.nextSeq() });
        sfx.place();
        paint();
        return;
      }
      setWall(S.walls, S.size, p.r, p.c, dir, cur.seat);
      S.wallsLeft[cur.seat] = Math.max(0, (S.wallsLeft[cur.seat] || 0) - 1);
      S.lastWall = { r: p.r, c: p.c, dir, seat: cur.seat };
      S.lastEvent = `${cur.name} · ${SHAPE_SYM[p.shape]} 이동 + 벽 설치 (잔여 ${S.wallsLeft[cur.seat]})`;
      sfx.place();
      advanceTurn(false);
      return;
    }

    // Step 1: 내 말 선택 또는 이동 칸 선택
    if (S.step === 'move') {
      const cellEl = e.target.closest('[data-cell]');
      if (!cellEl) return;
      const [r, c] = cellEl.dataset.cell.split(',').map(Number);
      const clickedPiece = S.pieces.find((x) => x.r === r && x.c === c);
      const selPiece = S.pieces.find((x) => x.id === S.selectedId && x.seat === cur.seat);

      if (clickedPiece && clickedPiece.seat === cur.seat && (!selPiece || clickedPiece.id !== selPiece.id)) {
        sfx.tap();
        S.selectedId = clickedPiece.id;
        paint();
        return;
      }

      if (!selPiece) return;
      const reach = reachableWallGo2Cells(S.pieces, S.walls, S.size, selPiece);
      if (!reach.some((x) => x.r === r && x.c === c)) return;

      const prevR = selPiece.r;
      const prevC = selPiece.c;
      S.movedFrom = { id: selPiece.id, r: prevR, c: prevC };
      selPiece.r = r;
      selPiece.c = c;
      sfx.tap();

      const hasBudget = (S.wallsLeft[cur.seat] || 0) > 0;
      const dirs = hasBudget ? openDirs(S.walls, S.size, r, c) : [];
      if (!dirs.length) {
        if (isOnline && !isHost) {
          sendAction({ t: 'turn', pieceId: selPiece.id, r, c, dir: '', seq: actSync.nextSeq() });
          S.movedFrom = null;
          paint();
        } else {
          S.lastEvent = `${cur.name} · ${SHAPE_SYM[selPiece.shape]} 이동`;
          advanceTurn(false);
        }
        return;
      }
      S.step = 'wall';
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
        if (act.t === 'sync') { flushPublish(makeSnapshot()); return; }
        if (S.phase !== 'play') { if (act.seq) flushPublish(makeSnapshot()); return; }
        const cur = currentP();
        if (!cur || act.seat !== cur.seat) {
          actSync.rejectHost(act, '내 차례가 아닙니다');
          flushPublish(makeSnapshot());
          return;
        }
        let ok = false;
        if (act.t === 'turn') {
          ok = commitFullTurn({ pieceId: Number(act.pieceId), r: Number(act.r), c: Number(act.c), dir: String(act.dir || '') });
        } else if (act.t === 'pass') {
          ok = commitPass(act.seat);
        }
        if (!ok) {
          actSync.rejectHost(act, '유효하지 않은 수입니다 — 판이 갱신되었습니다');
          flushPublish(makeSnapshot());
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
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
