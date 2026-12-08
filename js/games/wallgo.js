/* ==========================================================================
   games/wallgo.js — 벽바둑 (WALL GO · 2~4인 영역 분할 전략 보드게임)
   · 5×5 / 7×7 보드에서 매 턴 내 말 1개를 0~2칸 이동 후 사방 중 1곳에 벽 설치
   · 모든 플레이어의 말이 벽으로 완전히 분리되면 즉시 종료 → 단독 영토 칸 수 승부!
   · AI 대전(2~4인) / 한 기기 돌려쓰기(커튼) / 온라인 2~4인 실시간(+ 빈 좌석 AI 채우기)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const TIMER_OPTIONS = [0, 15, 30, 60];
const SEAT_COUNTS = [2, 3, 4];
const SIZE_OPTIONS = [
  { v: 5, label: '5×5 (빠름)' },
  { v: 7, label: '7×7 (정통)' },
];

const SEAT_META = {
  A: { cls: 'wg-a', sym: '●', label: '골드', bot: 'AI 알파' },
  B: { cls: 'wg-b', sym: '▲', label: '시안', bot: 'AI 베타' },
  C: { cls: 'wg-c', sym: '■', label: '바이올렛', bot: 'AI 감마' },
  D: { cls: 'wg-d', sym: '◆', label: '코랄', bot: 'AI 델타' },
};

const DIRS = [
  { k: 'N', dr: -1, dc: 0, label: '↑ 위' },
  { k: 'S', dr: 1, dc: 0, label: '↓ 아래' },
  { k: 'W', dr: 0, dc: -1, label: '← 왼쪽' },
  { k: 'E', dr: 0, dc: 1, label: '→ 오른쪽' },
];

function createWalls(n) {
  return {
    h: Array.from({ length: n - 1 }, () => Array(n).fill('')),
    v: Array.from({ length: n }, () => Array(n - 1).fill('')),
  };
}

function initialPieces(n, seatCount) {
  const layout7 = {
    2: { A: [[1, 1], [5, 5]], B: [[1, 5], [5, 1]] },
    3: { A: [[1, 1], [5, 5]], B: [[1, 5], [5, 1]], C: [[3, 1], [3, 5]] },
    4: { A: [[1, 1], [5, 5]], B: [[1, 5], [5, 1]], C: [[1, 3], [5, 3]], D: [[3, 1], [3, 5]] },
  };
  const layout5 = {
    2: { A: [[1, 1], [3, 3]], B: [[1, 3], [3, 1]] },
    3: { A: [[0, 1], [4, 3]], B: [[1, 4], [3, 0]], C: [[1, 1], [3, 3]] },
    4: { A: [[0, 1], [4, 3]], B: [[0, 3], [4, 1]], C: [[1, 0], [3, 4]], D: [[1, 4], [3, 0]] },
  };
  const src = (n === 5 ? layout5 : layout7)[seatCount] || (n === 5 ? layout5[2] : layout7[2]);
  const list = [];
  let pid = 0;
  for (const st of SEAT_ORDER.slice(0, seatCount)) {
    for (const [r, c] of (src[st] || [])) {
      list.push({ id: pid++, seat: st, r, c });
    }
  }
  return list;
}

function inBounds(r, c, n) {
  return r >= 0 && r < n && c >= 0 && c < n;
}

/** (r, c)에서 dir 방향으로 벽이 있는지 여부 (보드 외곽은 항상 true) */
function hasWall(walls, n, r, c, dir) {
  if (dir === 'N') return r <= 0 || !!walls.h[r - 1][c];
  if (dir === 'S') return r >= n - 1 || !!walls.h[r][c];
  if (dir === 'W') return c <= 0 || !!walls.v[r][c - 1];
  if (dir === 'E') return c >= n - 1 || !!walls.v[r][c];
  return true;
}

function setWall(walls, n, r, c, dir, seat) {
  if (dir === 'N' && r > 0) walls.h[r - 1][c] = seat;
  else if (dir === 'S' && r < n - 1) walls.h[r][c] = seat;
  else if (dir === 'W' && c > 0) walls.v[r][c - 1] = seat;
  else if (dir === 'E' && c < n - 1) walls.v[r][c] = seat;
}

function openDirs(walls, n, r, c) {
  return DIRS.filter((d) => !hasWall(walls, n, r, c, d.k)).map((d) => d.k);
}

/** piece가 0~2칸 이동 가능한 좌표 목록 (벽·다른 말 통과 불가) */
function reachableCells(pieces, walls, n, piece) {
  const occ = new Set();
  for (const p of pieces) {
    if (p.id !== piece.id) occ.add(`${p.r},${p.c}`);
  }
  const visited = new Map();
  const startKey = `${piece.r},${piece.c}`;
  visited.set(startKey, 0);
  const q = [[piece.r, piece.c, 0]];
  while (q.length) {
    const [r, c, dist] = q.shift();
    if (dist >= 2) continue;
    for (const d of DIRS) {
      if (hasWall(walls, n, r, c, d.k)) continue;
      const nr = r + d.dr;
      const nc = c + d.dc;
      if (!inBounds(nr, nc, n)) continue;
      const key = `${nr},${nc}`;
      if (occ.has(key)) continue;
      if (!visited.has(key)) {
        visited.set(key, dist + 1);
        q.push([nr, nc, dist + 1]);
      }
    }
  }
  const out = [];
  visited.forEach((dist, key) => {
    const [r, c] = key.split(',').map(Number);
    out.push({ r, c, dist });
  });
  return out;
}

/**
 * Flood-fill 영역 분석:
 * · cellOwner[r][c]: 단독 점유 시 'A'..'D', 혼재/빈 영역이면 ''
 * · scores: { A: n, B: n, ... }
 * · maxRegion: { A: n, ... } (동점 타이브레이커)
 * · separated: 어떤 컴포넌트에도 2명 이상의 플레이어 말이 공존하지 않으면 true
 */
function analyzeTerritories(pieces, walls, n, seats) {
  const seen = Array.from({ length: n }, () => Array(n).fill(false));
  const cellOwner = Array.from({ length: n }, () => Array(n).fill(''));
  const pieceMap = new Map();
  for (const p of pieces) pieceMap.set(`${p.r},${p.c}`, p.seat);

  const scores = {};
  const maxRegion = {};
  for (const st of seats) { scores[st] = 0; maxRegion[st] = 0; }
  let separated = true;

  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (seen[r][c]) continue;
      const comp = [];
      const owners = new Set();
      const q = [[r, c]];
      seen[r][c] = true;
      while (q.length) {
        const [cr, cc] = q.shift();
        comp.push([cr, cc]);
        const ps = pieceMap.get(`${cr},${cc}`);
        if (ps) owners.add(ps);
        for (const d of DIRS) {
          if (hasWall(walls, n, cr, cc, d.k)) continue;
          const nr = cr + d.dr;
          const nc = cc + d.dc;
          if (inBounds(nr, nc, n) && !seen[nr][nc]) {
            seen[nr][nc] = true;
            q.push([nr, nc]);
          }
        }
      }
      if (owners.size === 1) {
        const [only] = owners;
        scores[only] = (scores[only] || 0) + comp.length;
        maxRegion[only] = Math.max(maxRegion[only] || 0, comp.length);
        for (const [cr, cc] of comp) cellOwner[cr][cc] = only;
      } else if (owners.size > 1) {
        separated = false;
      }
    }
  }
  return { cellOwner, scores, maxRegion, separated };
}

function anyWallPlaceable(pieces, walls, n) {
  for (const p of pieces) {
    const cells = reachableCells(pieces, walls, n, p);
    for (const cell of cells) {
      if (openDirs(walls, n, cell.r, cell.c).length > 0) return true;
    }
  }
  return false;
}

/* ---------- 전략 AI (신중형 / 공격형 / 블러핑형) ---------- */
function pickAiAction(pieces, walls, n, seat, seats, personaId) {
  const mine = pieces.filter((p) => p.seat === seat);
  const candidates = [];
  for (const p of mine) {
    const cells = reachableCells(pieces, walls, n, p);
    for (const cell of cells) {
      const dirs = openDirs(walls, n, cell.r, cell.c);
      if (!dirs.length) {
        candidates.push({ pieceId: p.id, r: cell.r, c: cell.c, dir: '' });
      } else {
        for (const dir of dirs) {
          candidates.push({ pieceId: p.id, r: cell.r, c: cell.c, dir });
        }
      }
    }
  }
  if (!candidates.length) return null;

  // 후보가 많으면 랜덤 섞어 상위 60개만 평가해 빠른 반응 유지
  const pool = candidates.length > 64
    ? candidates.sort(() => Math.random() - 0.5).slice(0, 64)
    : candidates;

  const baseInfo = analyzeTerritories(pieces, walls, n, seats);
  let best = pool[0];
  let bestScore = -1e9;

  for (const cand of pool) {
    const simPieces = pieces.map((x) => (x.id === cand.pieceId ? { ...x, r: cand.r, c: cand.c } : x));
    const simWalls = {
      h: walls.h.map((row) => row.slice()),
      v: walls.v.map((row) => row.slice()),
    };
    if (cand.dir) setWall(simWalls, n, cand.r, cand.c, cand.dir, seat);
    const info = analyzeTerritories(simPieces, simWalls, n, seats);

    const myScore = info.scores[seat] || 0;
    const bestOpp = Math.max(0, ...seats.filter((s) => s !== seat).map((s) => info.scores[s] || 0));
    const oppDelta = bestOpp - Math.max(0, ...seats.filter((s) => s !== seat).map((s) => baseInfo.scores[s] || 0));

    // 즉시 분리 승리면 최우선!
    let sc = 0;
    if (info.separated) {
      if (myScore > bestOpp) sc += 5000 + (myScore - bestOpp) * 20;
      else if (myScore === bestOpp) sc += 100;
      else sc -= 3000 - (myScore - bestOpp) * 10;
    }

    // 내 영토 확보 vs 상대 견제
    const centerBias = -Math.abs(cand.r - (n - 1) / 2) - Math.abs(cand.c - (n - 1) / 2);
    // 상대 말과 가까이에 벽을 세우면 보너스
    let blockBonus = 0;
    for (const op of simPieces) {
      if (op.seat === seat) continue;
      const md = Math.abs(op.r - cand.r) + Math.abs(op.c - cand.c);
      if (md === 1) blockBonus += 6;
      else if (md === 2) blockBonus += 2.5;
    }

    if (personaId === 'aggressive') {
      sc += myScore * 14 - bestOpp * 18 - oppDelta * 12 + blockBonus * 2.2 + centerBias * 0.6;
    } else if (personaId === 'bluffer') {
      sc += myScore * 12 - bestOpp * 12 + blockBonus * 1.3 + centerBias * 0.8 + (Math.random() * 8 - 4);
    } else {
      sc += myScore * 18 - bestOpp * 13 + (info.maxRegion[seat] || 0) * 3 + blockBonus * 1.0 + centerBias * 1.1;
    }
    sc += Math.random() * 0.6;

    if (sc > bestScore) {
      bestScore = sc;
      best = cand;
    }
  }
  return best;
}

export function mountWallGo(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const isLocal = modeParam === 'local';

  const saved = loadState();
  const prefs = matchPrefs('wallgo');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'end'
    step: 'move', // 'move' | 'wall'
    size: Number(isOnline ? roomSet.size : prefs.size) || 7,
    seatsCount: Number(isOnline ? roomSet.seats : prefs.seats) || 2,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? roomSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [],
    hasBots: false,
    pieces: [],
    walls: createWalls(7),
    turnIdx: 0,
    turnCount: 0,
    selectedId: null,
    movedFrom: null, // { id, r, c }
    lastWall: null,  // { r, c, dir, seat }
    winner: null,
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
      const act = pickAiAction(S.pieces, S.walls, S.size, cur.seat, activeSeats(), 'cautious');
      if (act) {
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
    if (isOnline) return cur.seat === mySeat;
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
    const cnt = Math.max(2, Math.min(4, Number(S.seatsCount) || 2));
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true });
        }
      }
      if (list.length < 2) {
        bots = true;
        list.push({ seat: 'B', pid: '', name: SEAT_META.B.bot, isBot: true });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    const me = saved.players.me || '나';
    if (isLocal) {
      S.participants = seats.map((st, idx) => ({
        seat: st,
        pid: '',
        name: idx === 0 ? (saved.players.p1 || '플레이어 1') : (idx === 1 ? (saved.players.p2 || '플레이어 2') : `플레이어 ${idx + 1}`),
        isBot: false,
      }));
      S.hasBots = false;
      return;
    }
    S.participants = seats.map((st, idx) => ({
      seat: st,
      pid: '',
      name: idx === 0 ? me : `${SEAT_META[st].bot}`,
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
    S.pieces = initialPieces(n, S.participants.length);
    S.walls = createWalls(n);
    S.turnIdx = 0;
    S.turnCount = 0;
    S.step = 'move';
    S.selectedId = S.pieces.find((p) => p.seat === S.participants[0].seat)?.id ?? null;
    S.movedFrom = null;
    S.lastWall = null;
    S.winner = null;
    const info = analyzeTerritories(S.pieces, S.walls, n, activeSeats());
    S.scores = info.scores;
    S.maxRegion = info.maxRegion;
    S.phase = 'play';
    resetOnlineRecord(S);
    sfx.deal();
    paint();
    syncTurnTimer();
    maybeScheduleAi();
  }

  function finishMatch(info) {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.step = 'move';
    S.selectedId = null;
    S.movedFrom = null;
    S.scores = info.scores;
    S.maxRegion = info.maxRegion;

    const seats = activeSeats();
    const sorted = seats.slice().sort((a, b) => (info.scores[b] - info.scores[a]) || (info.maxRegion[b] - info.maxRegion[a]));
    const top = sorted[0];
    const second = sorted[1];
    const isDraw = second && info.scores[top] === info.scores[second] && info.maxRegion[top] === info.maxRegion[second];
    S.winner = isDraw ? 'draw' : top;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && !isLocal && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'wallgo',
        winner: S.winner,
        participants: S.participants,
        hasBots: S.hasBots,
        extra: { scores: info.scores, size: S.size },
      });
    } else if (!isOnline) {
      const mySc = info.scores.A || 0;
      const oppMax = Math.max(0, ...seats.filter((s) => s !== 'A').map((s) => info.scores[s] || 0));
      addMatch({
        gameId: 'wallgo',
        mode: isLocal ? 'local' : 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: mySc,
        scoreB: oppMax,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { size: S.size, seats: S.participants.length },
      });
    }
    paint();
  }

  function advanceAfterWall() {
    const seats = activeSeats();
    const info = analyzeTerritories(S.pieces, S.walls, S.size, seats);
    S.scores = info.scores;
    S.maxRegion = info.maxRegion;
    S.turnCount += 1;

    if (info.separated || !anyWallPlaceable(S.pieces, S.walls, S.size) || S.turnCount >= S.size * S.size * 3) {
      finishMatch(info);
      return;
    }

    S.turnIdx = (S.turnIdx + 1) % S.participants.length;
    S.step = 'move';
    S.movedFrom = null;
    const nextSeat = currentP().seat;
    S.selectedId = S.pieces.find((p) => p.seat === nextSeat)?.id ?? null;

    if (isLocal && !isOnline) {
      const nxt = currentP();
      showCurtain({
        name: nxt.name,
        tag: `WALL GO · ${SEAT_META[nxt.seat].sym} ${SEAT_META[nxt.seat].label}`,
        text: '이동할 말을 고르고 벽을 세워 영토를 확보하세요.',
      }).then(() => {
        if (dead) return;
        paint();
        syncTurnTimer();
      });
      return;
    }
    paint();
    syncTurnTimer();
    maybeScheduleAi();
  }

  function commitFullTurn({ pieceId, r, c, dir }) {
    if (S.phase !== 'play') return;
    const cur = currentP();
    const p = S.pieces.find((x) => x.id === pieceId && x.seat === cur.seat);
    if (!p) return;
    const reach = reachableCells(S.pieces, S.walls, S.size, p);
    if (!reach.some((x) => x.r === r && x.c === c)) return;
    p.r = r;
    p.c = c;
    if (dir && !hasWall(S.walls, S.size, r, c, dir)) {
      setWall(S.walls, S.size, r, c, dir, cur.seat);
      S.lastWall = { r, c, dir, seat: cur.seat };
    }
    sfx.place();
    advanceAfterWall();
  }

  function maybeScheduleAi() {
    clearTimeout(aiTimer);
    if (dead || S.phase !== 'play') return;
    if (isOnline && !isHost) return;
    const cur = currentP();
    if (!cur || !cur.isBot) return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const act = pickAiAction(S.pieces, S.walls, S.size, cur.seat, activeSeats(), S.persona);
      if (act) commitFullTurn(act);
      else advanceAfterWall();
    }, 620);
  }

  /* ---------- 온라인 동기화 ---------- */
  function makeSnapshot() {
    return {
      gameId: 'wallgo',
      phase: S.phase,
      step: S.step,
      size: S.size,
      seatsCount: S.seatsCount,
      timerSec: S.timerSec,
      participants: S.participants,
      hasBots: S.hasBots,
      pieces: S.pieces,
      walls: S.walls,
      turnIdx: S.turnIdx,
      turnCount: S.turnCount,
      selectedId: S.selectedId,
      movedFrom: S.movedFrom,
      lastWall: S.lastWall,
      winner: S.winner,
      scores: S.scores,
      maxRegion: S.maxRegion,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'wallgo' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    Object.assign(S, snap);
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'wallgo',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { scores: S.scores, size: S.size },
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
      renderConnecting(root, '벽바둑 연결 중', '호스트가 보드를 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">WALL GO · 2~4P</div><h1>벽바둑</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">TERRITORY STRATEGY</span>
            <h2>벽을 세워 영토를 가두세요</h2>
            <p>매 턴 내 말을 0~2칸 이동한 뒤, 사방 중 한 곳에 벽을 세웁니다.<br>모든 말이 벽으로 분리되면 단독 영토가 가장 넓은 쪽이 승리합니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">보드 크기</div>
            <div class="seg">${SIZE_OPTIONS.map((o) => `<button type="button" data-size="${o.v}" class="${S.size === o.v ? 'is-active gold' : ''}">${esc(o.label)}</button>`).join('')}</div>
          </div>
          ${!isLocal ? `<div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>` : ''}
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
    const selPiece = S.pieces.find((p) => p.id === S.selectedId) || null;
    const reachSet = new Set();
    if (myTurn && S.step === 'move' && selPiece && selPiece.seat === cur.seat) {
      for (const rc of reachableCells(S.pieces, S.walls, n, selPiece)) {
        reachSet.add(`${rc.r},${rc.c}`);
      }
    }
    const wallDirs = (myTurn && S.step === 'wall' && selPiece)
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
          ${p ? `<span class="wg-piece ${SEAT_META[p.seat].cls} ${isSel ? 'is-sel' : ''}" data-piece="${p.id}">${SEAT_META[p.seat].sym}</span>` : ''}
          ${wN ? `<i class="wg-w w-n ${SEAT_META[wN].cls}"></i>` : (canN ? `<button type="button" class="wg-w-slot w-n" data-wdir="N" aria-label="위쪽 벽 설치"></button>` : '')}
          ${wS ? `<i class="wg-w w-s ${SEAT_META[wS].cls}"></i>` : (canS ? `<button type="button" class="wg-w-slot w-s" data-wdir="S" aria-label="아래쪽 벽 설치"></button>` : '')}
          ${wW ? `<i class="wg-w w-w ${SEAT_META[wW].cls}"></i>` : (canW ? `<button type="button" class="wg-w-slot w-w" data-wdir="W" aria-label="왼쪽 벽 설치"></button>` : '')}
          ${wE ? `<i class="wg-w w-e ${SEAT_META[wE].cls}"></i>` : (canE ? `<button type="button" class="wg-w-slot w-e" data-wdir="E" aria-label="오른쪽 벽 설치"></button>` : '')}
        </div>`;
      }
    }

    const resultBanner = S.phase === 'end' ? (() => {
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && !isLocal && S.winner === 'A');
      const title = S.winner === 'draw' ? '무승부!' : `${winP ? winP.name : S.winner} 승리!`;
      return `<div class="result-screen wg-result">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${esc(title)}</h2>
        <p>모든 영역이 벽으로 분리되었습니다. 확정 영토 칸 수로 승패가 결정되었습니다.</p>
        <div class="wg-final-scores">
          ${S.participants.map((p) => `<div class="wg-fs ${S.winner === p.seat ? 'is-win' : ''}">
            <span class="${SEAT_META[p.seat].cls}">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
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
      ? '경기 종료 · 영역 분할 완료'
      : !myTurn
        ? `${cur.name}님이 수를 고민하는 중…`
        : S.step === 'move'
          ? `1단계: 내 말(${SEAT_META[cur.seat].sym})을 고르고 밝은 칸(0~2칸)으로 이동하세요`
          : `2단계: 이동한 말 주변의 빛나는 변(또는 아래 버튼)을 눌러 벽을 세우세요`;

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">WALL GO · ${n}×${n}</div><h1>벽바둑 <small>${S.turnCount}턴</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${S.phase === 'end' ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', detail: S.step === 'move' ? '내 말을 0~2칸 이동하세요' : '이동한 말 주변에 벽을 세우세요' }
        : { state: 'opp', detail: `${cur.name}님이 수를 고민하는 중…` })}

      ${S.phase === 'play' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${esc(cur.name)}</span>
      </div>` : ''}

      <div class="wg-players cols-${S.participants.length}">
        ${S.participants.map((p, idx) => `
          <div class="wg-p ${SEAT_META[p.seat].cls} ${S.phase === 'play' && idx === S.turnIdx ? 'is-turn' : ''}">
            <span class="wg-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}</span>
            <b class="wg-p-sc">${info.scores[p.seat] || 0}칸</b>
          </div>`).join('')}
      </div>

      <div class="wg-status">${esc(statusLine)}</div>

      <div class="wg-board-wrap">
        <div class="wg-board" style="--wg-n:${n}">${cellsHtml}</div>
      </div>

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
      if (a === 'rules') { openRules('wallgo'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('wallgo', { seats: S.seatsCount, size: S.size, timer: S.timerSec });
        }
        startMatch();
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
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 2; paint(); return; }
      const zb = e.target.closest('[data-size]');
      if (zb) { sfx.tap(); S.size = Number(zb.dataset.size) || 7; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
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
      if (!p || hasWall(S.walls, S.size, p.r, p.c, dir)) return;
      if (isOnline && !isHost) {
        if (actSync.isLocked()) return;
        const orig = S.movedFrom || { id: p.id, r: p.r, c: p.c };
        // 게스트: 이동+벽을 단일 액션으로 호스트에 전달
        sendAction({ t: 'turn', pieceId: orig.id, r: p.r, c: p.c, dir, seq: actSync.nextSeq() });
        // 로컬 임시 이동은 스냅샷으로 확정
        S.step = 'move';
        S.movedFrom = null;
        sfx.place();
        paint();
        return;
      }
      setWall(S.walls, S.size, p.r, p.c, dir, cur.seat);
      S.lastWall = { r: p.r, c: p.c, dir, seat: cur.seat };
      sfx.place();
      advanceAfterWall();
      return;
    }

    // Step 1: 내 말 선택 또는 이동 칸 선택
    if (S.step === 'move') {
      const cellEl = e.target.closest('[data-cell]');
      if (!cellEl) return;
      const [r, c] = cellEl.dataset.cell.split(',').map(Number);
      const clickedPiece = S.pieces.find((x) => x.r === r && x.c === c);
      const selPiece = S.pieces.find((x) => x.id === S.selectedId && x.seat === cur.seat);

      // 다른 내 말을 탭하면 그 말로 선택 전환 (단, 이미 선택된 내 말을 다시 탭하면 0칸 제자리 이동!)
      if (clickedPiece && clickedPiece.seat === cur.seat && (!selPiece || clickedPiece.id !== selPiece.id)) {
        sfx.tap();
        S.selectedId = clickedPiece.id;
        paint();
        return;
      }

      if (!selPiece) return;
      const reach = reachableCells(S.pieces, S.walls, S.size, selPiece);
      if (!reach.some((x) => x.r === r && x.c === c)) return;

      const prevR = selPiece.r;
      const prevC = selPiece.c;
      S.movedFrom = { id: selPiece.id, r: prevR, c: prevC };
      selPiece.r = r;
      selPiece.c = c;
      sfx.tap();

      const dirs = openDirs(S.walls, S.size, r, c);
      if (!dirs.length) {
        // 4면 모두 막혀있으면 벽 없이 턴 종료
        if (isOnline && !isHost) {
          if (actSync.isLocked()) return;
          sendAction({ t: 'turn', pieceId: selPiece.id, r, c, dir: '', seq: actSync.nextSeq() });
          S.movedFrom = null;
          paint();
        } else {
          advanceAfterWall();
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
        if (!cur || act.seat !== cur.seat) { if (act.seq) flushPublish(makeSnapshot()); return; }
        if (act.t === 'turn') {
          commitFullTurn({ pieceId: Number(act.pieceId), r: Number(act.r), c: Number(act.c), dir: String(act.dir || '') });
          flushPublish(makeSnapshot());
        } else if (act.seq) {
          flushPublish(makeSnapshot());
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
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
