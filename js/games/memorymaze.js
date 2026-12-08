/* ==========================================================================
   games/memorymaze.js — 기억의 미로 (MEMORY MAZE · 1:1 보이지 않는 벽 추리)
   · ROADMAP.md §7.3.1 ⑥ 사양 구현 (더 지니어스 S3 8·9회전 데스매치)
   · 7×7 미로판, 보이지 않는 벽 32개 (양쪽 출발→도착 최단 거리 동일)
   · 매 턴 가로·세로 정확히 3칸 이동 (대각선 불가, 목표 도착 시 즉시 승리)
   · 벽에 부딪히면 충돌 위치가 양쪽에 잠시 드러난 뒤 즉시 출발점으로 복귀 (바닥 영구 표시 없음)
   · 각자 더블찬스 2회 (턴 시작 전 발동 → 그 턴 정확히 6칸 이동)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const N = 7;
const WALL_COUNT = 32;
const MAX_TURNS = 60;
const TIMER_OPTS = [0, 20, 30, 45];

const START = { A: { r: 6, c: 0 }, B: { r: 0, c: 0 } };
const GOAL = { A: { r: 0, c: 6 }, B: { r: 6, c: 6 } };
const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

const DIRS = [
  { dr: -1, dc: 0, label: '위', ico: '▲' },
  { dr: 1, dc: 0, label: '아래', ico: '▼' },
  { dr: 0, dc: -1, label: '왼쪽', ico: '◀' },
  { dr: 0, dc: 1, label: '오른쪽', ico: '▶' },
];

export function edgeKey(r1, c1, r2, c2) {
  if (r1 < r2 || (r1 === r2 && c1 < c2)) return `${r1},${c1}-${r2},${c2}`;
  return `${r2},${c2}-${r1},${c1}`;
}

export function cellLabel(r, c) {
  return `${COLS[c]}${N - r}`;
}

function inBounds(r, c) {
  return r >= 0 && r < N && c >= 0 && c < N;
}

function allInternalEdges() {
  const list = [];
  for (let r = 0; r < N; r += 1) {
    for (let c = 0; c < N; c += 1) {
      if (r + 1 < N) list.push(edgeKey(r, c, r + 1, c));
      if (c + 1 < N) list.push(edgeKey(r, c, r, c + 1));
    }
  }
  return list;
}

function bfsDistances(start, wallSet) {
  const dist = Array.from({ length: N }, () => new Array(N).fill(-1));
  dist[start.r][start.c] = 0;
  const q = [[start.r, start.c]];
  let head = 0;
  while (head < q.length) {
    const [r, c] = q[head];
    head += 1;
    for (let i = 0; i < DIRS.length; i += 1) {
      const nr = r + DIRS[i].dr;
      const nc = c + DIRS[i].dc;
      if (!inBounds(nr, nc) || dist[nr][nc] !== -1) continue;
      if (wallSet.has(edgeKey(r, c, nr, nc))) continue;
      dist[nr][nc] = dist[r][c] + 1;
      q.push([nr, nc]);
    }
  }
  return { dist, visited: q.length };
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

/**
 * 7×7 미로판에 정확히 32개의 벽 배치:
 * 1) 49칸 전부 연결 (고립 구역 0)
 * 2) A 출발→도착 최단 거리 === B 출발→도착 최단 거리 (>= 14)
 */
export function generateMaze() {
  const edges = allInternalEdges(); // 84개

  // 1차: 비대칭 랜덤 스패닝 트리 + 4개 벽 제거(= 32벽)로 공정 거리 탐색
  for (let attempt = 0; attempt < 260; attempt += 1) {
    // 랜덤 DFS 스패닝 트리 (48개 열림 → 36개 벽)
    const open = new Set();
    const seen = Array.from({ length: N }, () => new Array(N).fill(false));
    const stack = [[3, 3]];
    seen[3][3] = true;
    while (stack.length) {
      const [r, c] = stack[stack.length - 1];
      const nexts = shuffle(DIRS)
        .map((d) => [r + d.dr, c + d.dc])
        .filter(([nr, nc]) => inBounds(nr, nc) && !seen[nr][nc]);
      if (!nexts.length) {
        stack.pop();
      } else {
        const [nr, nc] = nexts[0];
        seen[nr][nc] = true;
        open.add(edgeKey(r, c, nr, nc));
        stack.push([nr, nc]);
      }
    }
    const closed = shuffle(edges.filter((e) => !open.has(e))); // 36개
    const wallList = closed.slice(0, WALL_COUNT); // 32개
    const wallSet = new Set(wallList);

    const bA = bfsDistances(START.A, wallSet);
    if (bA.visited !== N * N) continue;
    const dA = bA.dist[GOAL.A.r][GOAL.A.c];
    if (dA < 14 || dA > 24) continue;
    const bB = bfsDistances(START.B, wallSet);
    const dB = bB.dist[GOAL.B.r][GOAL.B.c];
    if (dA === dB) {
      return { walls: wallList, shortestDist: dA };
    }
  }

  // 2차 폴백: 상하 대칭 32벽 (수학적으로 dA === dB 100% 보장)
  const mirrorEdge = (ek) => {
    const [p1, p2] = ek.split('-');
    const [r1, c1] = p1.split(',').map(Number);
    const [r2, c2] = p2.split(',').map(Number);
    return edgeKey(N - 1 - r1, c1, N - 1 - r2, c2);
  };
  const pairSet = new Set();
  const pairs = [];
  for (const e of edges) {
    if (pairSet.has(e)) continue;
    const m = mirrorEdge(e);
    if (m === e) continue; // 중앙 가로축 자체는 제외하고 짝으로 16쌍 = 32개
    pairSet.add(e);
    pairSet.add(m);
    pairs.push([e, m]);
  }
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const chosen = shuffle(pairs).slice(0, WALL_COUNT / 2);
    const wallList = chosen.flat();
    const wallSet = new Set(wallList);
    const bA = bfsDistances(START.A, wallSet);
    if (bA.visited === N * N) {
      const dA = bA.dist[GOAL.A.r][GOAL.A.c];
      if (dA >= 12) return { walls: wallList, shortestDist: dA };
    }
  }
  // 최후 안전 폴백 (확정 32벽)
  const safe = pairs.slice(0, WALL_COUNT / 2).flat();
  const bA = bfsDistances(START.A, new Set(safe));
  return { walls: safe, shortestDist: Math.max(12, bA.dist[GOAL.A.r][GOAL.A.c]) };
}

/** AI 경로 탐색 (발견된 벽만 인지 — 치팅 0) */
function findPath(from, goal, knownWalls) {
  const prev = Array.from({ length: N }, () => new Array(N).fill(null));
  const dist = Array.from({ length: N }, () => new Array(N).fill(-1));
  dist[from.r][from.c] = 0;
  const q = [[from.r, from.c]];
  let head = 0;
  while (head < q.length) {
    const [r, c] = q[head];
    head += 1;
    if (r === goal.r && c === goal.c) break;
    const dirs = shuffle(DIRS);
    for (let i = 0; i < dirs.length; i += 1) {
      const nr = r + dirs[i].dr;
      const nc = c + dirs[i].dc;
      if (!inBounds(nr, nc) || dist[nr][nc] !== -1) continue;
      if (knownWalls.has(edgeKey(r, c, nr, nc))) continue;
      dist[nr][nc] = dist[r][c] + 1;
      prev[nr][nc] = [r, c];
      q.push([nr, nc]);
    }
  }
  if (dist[goal.r][goal.c] === -1) return [];
  const path = [];
  let cur = [goal.r, goal.c];
  while (cur && !(cur[0] === from.r && cur[1] === from.c)) {
    path.push(cur);
    cur = prev[cur[0]][cur[1]];
  }
  path.reverse();
  return path;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountMemoryMaze(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('memorymaze');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    walls: [], // 호스트/로컬만 보유, 온라인 게스트는 result 시에만 수신
    wallSet: new Set(),
    shortestDist: 14,
    pos: { A: { ...START.A }, B: { ...START.B } },
    turn: 'A',
    turnCount: 1,
    doubleLeft: { A: 2, B: 2 },
    stepsTarget: 3,
    stepsTaken: 0,
    doubleUsedThisTurn: false,
    turnTrail: [], // 현재 턴에 지나온 칸 [{r,c}]
    lastHit: null, // { r1, c1, r2, c2, by, seq }
    hitSeq: 0,
    flashHit: null, // 잠시 빨간 벽 표시 후 사라짐 (바닥 영구 표시 금지)
    hitsCount: { A: 0, B: 0 },
    aiMemory: new Set(), // AI가 관측한 충돌 벽
    lastNotice: '',
    finalWinner: null,
    score: { A: 0, B: 0 },
    thinking: false,
    busy: false,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  let flashTimer = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);

  function wait(ms) {
    return new Promise((res) => {
      const t = window.setTimeout(() => { if (!dead) res(); }, ms);
      timers.add(t);
    });
  }
  function clearTimers() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
    if (flashTimer) { clearTimeout(flashTimer); flashTimer = null; }
  }

  function triggerHitFlash(hit) {
    if (!hit) return;
    S.flashHit = hit;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      flashTimer = null;
      if (dead) return;
      S.flashHit = null;
      paint(false);
    }, 1700);
  }

  /* ---------- 제한시간 ---------- */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function isMyTurn() {
    if (S.screen !== 'play' || S.thinking || S.busy) return false;
    if (online) return S.turn === seat;
    if (S.mode === 'ai') return S.turn === 'A';
    return true;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return isMyTurn();
  }

  function syncTimer() {
    if (dead || timer.paused) return;
    if (needsHumanNow()) {
      if (!timer.running) timer.start(S.timerSec);
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
    if (S.thinking) return 'AI 이동 중';
    if (!isMyTurn()) return `${nameOf(S.turn)} 차례`;
    return `남은 이동 ${S.stepsTarget - S.stepsTaken}칸`;
  }

  function timerHTML() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return '';
    return `<div class="turn-timer" data-tt>
      <span class="tt-ico" aria-hidden="true">⏱</span>
      <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
      <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
      <span class="tt-cap">${esc(timerCap())}</span>
    </div>`;
  }

  function paintTimer() {
    if (dead) return;
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const active = snap.running || snap.paused;
    const totalMs = snap.total || S.timerSec * 1000;
    const left = active ? snap.left : totalMs;
    const pct = active ? Math.max(0, Math.min(1, left / (totalMs || 1))) : 1;
    host.classList.toggle('is-idle', !active);
    host.classList.toggle('danger', active && left <= 5000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTimeout() {
    if (dead || !isMyTurn()) return;
    const cur = S.pos[S.turn];
    const valid = DIRS.filter((d) => inBounds(cur.r + d.dr, cur.c + d.dc));
    if (!valid.length) return;
    const pick = valid[Math.floor(Math.random() * valid.length)];
    toast('시간 초과 · 자동 이동', 1800);
    doStep(S.turn, pick.dr, pick.dc);
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     매치 생명주기
     ====================================================================== */
  function newMatch() {
    clearTimers();
    timer.stop();
    const st = loadState();
    if (online) {
      S.names = { A: room.meta.hostName || '호스트', B: room.meta.guestName || '게스트' };
      resetOnlineRecord(S);
    } else if (S.mode === 'ai') {
      S.names = { A: st.players.me || '나', B: `AI · ${persona().name}` };
    } else {
      S.names = { A: st.players.p1 || '플레이어 1', B: st.players.p2 || '플레이어 2' };
    }

    const maze = generateMaze();
    S.walls = maze.walls;
    S.wallSet = new Set(maze.walls);
    S.shortestDist = maze.shortestDist;
    S.pos = { A: { ...START.A }, B: { ...START.B } };
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.turnCount = 1;
    S.doubleLeft = { A: 2, B: 2 };
    S.stepsTarget = 3;
    S.stepsTaken = 0;
    S.doubleUsedThisTurn = false;
    S.turnTrail = [{ ...S.pos[S.turn] }];
    S.lastHit = null;
    S.flashHit = null;
    S.hitsCount = { A: 0, B: 0 };
    S.aiMemory = new Set();
    S.finalWinner = null;
    S.score = { A: 0, B: 0 };
    S.thinking = false;
    S.busy = false;
    S.screen = 'play';
    S.lastNotice = `${nameOf(S.turn)}님 선공! 보이지 않는 벽 32개를 피해 대각선 도착점으로 이동하세요.`;
    paint();

    if (S.mode === 'ai' && S.turn === 'B') {
      runAiTurn();
    }
  }

  function activateDouble(p) {
    if (dead || S.screen !== 'play' || S.turn !== p) return;
    if (S.stepsTaken > 0 || S.doubleUsedThisTurn || S.doubleLeft[p] <= 0) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      sfx.point();
      sendAction({ t: 'double', seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    S.doubleLeft[p] -= 1;
    S.doubleUsedThisTurn = true;
    S.stepsTarget = 6;
    S.lastNotice = `⚡ ${nameOf(p)}님이 더블찬스 발동! 이번 턴 6칸을 이동합니다.`;
    sfx.point();
    paint();
  }

  async function doStep(p, dr, dc) {
    if (dead || S.screen !== 'play' || S.turn !== p || S.busy) return;
    if (Math.abs(dr) + Math.abs(dc) !== 1) return;
    const cur = S.pos[p];
    const nr = cur.r + dr;
    const nc = cur.c + dc;
    if (!inBounds(nr, nc)) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.busy = true;
      sfx.tap();
      sendAction({ t: 'step', dr, dc, seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    const ek = edgeKey(cur.r, cur.c, nr, nc);
    if (S.wallSet.has(ek)) {
      // 벽 충돌! 위치 공개 + 출발점 즉시 복귀 + 턴 종료
      S.hitSeq += 1;
      const hit = { r1: cur.r, c1: cur.c, r2: nr, c2: nc, by: p, seq: S.hitSeq };
      S.lastHit = hit;
      S.hitsCount[p] += 1;
      // AI도 양쪽 충돌 위치를 기억 (신중형 100%, 공격형 97%, 블러핑형 92%)
      if (S.persona === 'cautious' || Math.random() < (S.persona === 'aggressive' ? 0.97 : 0.92)) {
        S.aiMemory.add(ek);
      }
      S.pos[p] = { ...START[p] };
      S.lastNotice = `💥 ${nameOf(p)}님이 ${cellLabel(cur.r, cur.c)}↔${cellLabel(nr, nc)} 벽에 충돌! 출발점으로 복귀합니다.`;
      sfx.lose();
      triggerHitFlash(hit);
      await endTurn(p);
      return;
    }

    // 이동 성공
    S.pos[p] = { r: nr, c: nc };
    S.stepsTaken += 1;
    S.turnTrail.push({ r: nr, c: nc });
    sfx.place();

    // 도착점 도달 즉시 승리!
    if (nr === GOAL[p].r && nc === GOAL[p].c) {
      finishMatch(p, `🏆 ${nameOf(p)}님이 ${S.turnCount}턴 만에 미로를 돌파해 도착점에 닿았습니다!`);
      return;
    }

    // 이번 턴 이동 완료 → 턴 교대
    if (S.stepsTaken >= S.stepsTarget) {
      S.lastNotice = `${nameOf(p)}님 ${S.stepsTarget}칸 이동 완료 (${cellLabel(nr, nc)})`;
      await endTurn(p);
      return;
    }

    paint();
  }

  async function endTurn(prevPlayer) {
    timer.stop();
    if (S.turnCount >= MAX_TURNS) {
      const bA = bfsDistances(S.pos.A, S.wallSet).dist[GOAL.A.r][GOAL.A.c];
      const bB = bfsDistances(S.pos.B, S.wallSet).dist[GOAL.B.r][GOAL.B.c];
      const w = bA < bB ? 'A' : (bB < bA ? 'B' : 'draw');
      finishMatch(w, `${MAX_TURNS}턴 종료 — 도착점 잔여 거리 판정 (A ${bA}칸 · B ${bB}칸)`);
      return;
    }

    const next = other(prevPlayer);
    S.turn = next;
    S.turnCount += 1;
    S.stepsTarget = 3;
    S.stepsTaken = 0;
    S.doubleUsedThisTurn = false;
    S.turnTrail = [{ ...S.pos[next] }];
    S.busy = false;
    paint();

    if (S.mode === 'local') {
      await wait(350);
      if (dead || S.screen !== 'play') return;
      await showCurtain({
        name: nameOf(next),
        tag: `TURN ${S.turnCount}`,
        text: `${esc(S.lastNotice)}<br>화면을 넘겨 <b>${esc(nameOf(next))}</b>님 차례(3칸 이동)를 진행하세요.`,
      });
      if (dead) return;
      paint();
      return;
    }

    if (S.mode === 'ai' && next === 'B') {
      runAiTurn();
    }
  }

  async function runAiTurn() {
    if (dead || S.screen !== 'play' || S.turn !== 'B') return;
    S.thinking = true;
    paint();
    await wait(520);
    if (dead || S.screen !== 'play' || S.turn !== 'B') return;

    // 더블찬스 발동 여부 판단
    const path0 = findPath(S.pos.B, GOAL.B, S.aiMemory);
    const shouldDouble = S.doubleLeft.B > 0 && path0.length > 0 && (
      (path0.length <= 6 && path0.length > 3)
      || (S.persona === 'aggressive' && S.turnCount <= 8 && Math.random() < 0.45)
      || (S.persona === 'cautious' && path0.length <= 9 && S.aiMemory.size >= 5 && Math.random() < 0.4)
      || (S.persona === 'bluffer' && Math.random() < 0.3)
    );
    if (shouldDouble) {
      activateDouble('B');
      await wait(420);
      if (dead || S.screen !== 'play' || S.turn !== 'B') return;
    }

    while (!dead && S.screen === 'play' && S.turn === 'B') {
      const path = findPath(S.pos.B, GOAL.B, S.aiMemory);
      let dr = 0;
      let dc = 0;
      if (path.length > 0) {
        dr = path[0][0] - S.pos.B.r;
        dc = path[0][1] - S.pos.B.c;
      } else {
        const valid = DIRS.filter((d) => inBounds(S.pos.B.r + d.dr, S.pos.B.c + d.dc));
        const pick = valid[Math.floor(Math.random() * valid.length)];
        dr = pick.dr;
        dc = pick.dc;
      }
      S.thinking = false;
      await doStep('B', dr, dc);
      if (dead || S.screen !== 'play' || S.turn !== 'B') break;
      S.thinking = true;
      paint();
      await wait(300);
    }
    S.thinking = false;
    if (!dead && S.screen === 'play') paint();
  }

  function finishMatch(w, reason) {
    if (S.screen === 'result') return;
    const dA = bfsDistances(S.pos.A, S.wallSet).dist[GOAL.A.r][GOAL.A.c];
    const dB = bfsDistances(S.pos.B, S.wallSet).dist[GOAL.B.r][GOAL.B.c];
    S.score = { A: Math.max(0, S.shortestDist - dA), B: Math.max(0, S.shortestDist - dB) };
    S.finalWinner = w;
    S.lastNotice = reason;
    S.screen = 'result';
    S.thinking = false;
    S.busy = false;
    clearTimers();
    timer.stop();

    const meta = {
      persona: S.persona,
      personaName: persona().name,
      turns: S.turnCount,
      hits: { ...S.hitsCount },
    };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'memorymaze',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { turns: S.turnCount, hits: { ...S.hitsCount } },
      });
    } else {
      addMatch({
        gameId: 'memorymaze',
        mode: S.mode,
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        meta,
      });
    }
    if (w === 'A' || (S.mode === 'local' && w !== 'draw')) sfx.win();
    else if (w === 'draw') sfx.draw();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     온라인 마스킹 스냅샷 (벽 배열은 게임 종료 전까지 절대 전송 금지!)
     ====================================================================== */
  function guestSnapshot() {
    const reveal = S.screen === 'result';
    return {
      gameId: 'memorymaze',
      screen: S.screen,
      mode: 'online',
      names: { ...S.names },
      shortestDist: S.shortestDist,
      pos: { A: { ...S.pos.A }, B: { ...S.pos.B } },
      turn: S.turn,
      turnCount: S.turnCount,
      doubleLeft: { ...S.doubleLeft },
      stepsTarget: S.stepsTarget,
      stepsTaken: S.stepsTaken,
      doubleUsedThisTurn: S.doubleUsedThisTurn,
      turnTrail: S.turnTrail.slice(),
      lastHit: S.lastHit ? { ...S.lastHit } : null,
      hitsCount: { ...S.hitsCount },
      lastNotice: S.lastNotice,
      reveal,
      walls: reveal ? S.walls.slice() : null,
      score: reveal ? { ...S.score } : null,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'memorymaze') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasResult = S.screen === 'result';
    const prevHitSeq = S.hitSeq;

    S.screen = snap.screen;
    S.names = snap.names || S.names;
    S.shortestDist = snap.shortestDist || 14;
    S.pos = snap.pos || S.pos;
    S.turn = snap.turn || 'A';
    S.turnCount = snap.turnCount || 1;
    S.doubleLeft = snap.doubleLeft || { A: 2, B: 2 };
    S.stepsTarget = snap.stepsTarget || 3;
    S.stepsTaken = snap.stepsTaken || 0;
    S.doubleUsedThisTurn = !!snap.doubleUsedThisTurn;
    S.turnTrail = snap.turnTrail || [];
    S.hitsCount = snap.hitsCount || { A: 0, B: 0 };
    S.lastNotice = snap.lastNotice || '';
    S.finalWinner = snap.finalWinner || null;
    S.score = snap.score || S.score;
    S.timerSec = snap.timerSec || 0;
    S.busy = false;

    if (snap.lastHit && snap.lastHit.seq && snap.lastHit.seq !== prevHitSeq) {
      S.hitSeq = snap.lastHit.seq;
      S.lastHit = snap.lastHit;
      sfx.lose();
      triggerHitFlash(snap.lastHit);
    }
    if (snap.reveal && Array.isArray(snap.walls)) {
      S.walls = snap.walls.slice();
      S.wallSet = new Set(S.walls);
    } else {
      S.walls = [];
      S.wallSet = new Set();
    }

    if (snap.screen === 'play' && snap.turnCount === 1 && snap.stepsTaken === 0) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'memorymaze',
        winner: snap.finalWinner,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: S.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    paint(false);
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  function paint(doPublish = true) {
    if (dead) return;
    if (S.screen === 'wait') {
      renderConnecting(root, `${nameOf('A')}님과 연결 중`, '경기가 시작되면 화면이 바뀝니다');
      return;
    }
    if (S.screen === 'setup') renderSetup();
    else if (S.screen === 'result') renderResult();
    else renderGame();
    syncTimer();
    paintTimer();
    if (doPublish && online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">MEMORY MAZE</div>
        <h1>기억의 미로${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function setupRows() {
    const st = loadState();
    return [
      { k: '대전 방식', v: S.mode === 'ai' ? `AI 대전 · ${persona().name}` : `돌려쓰기 (${st.players.p1} vs ${st.players.p2})` },
      { k: '매 턴 제한시간', v: S.timerSec > 0 ? `${S.timerSec}초` : '무제한' },
      { k: '규칙', v: '7×7 · 보이지 않는 벽 32개 · 3칸 이동 · 더블찬스 2회' },
    ].map((r) => `<div class="ms-row"><span>${r.k}</span><b>${esc(r.v)}</b></div>`).join('');
  }

  function renderSetup() {
    shell(`
      ${head('경기 설정')}
      <section class="setup">
        <div class="setup-intro">
          <div class="k">INVISIBLE 32-WALL LABYRINTH</div>
          <h2>보이지 않는 벽 32개를 기억해 돌파하라</h2>
          <p>매 차례 <b>정확히 3칸</b>(더블찬스 시 6칸)을 이동해 대각선 반대편 모서리에 먼저 닿으면 승리합니다. 벽에 부딪히면 <b>즉시 출발점으로 복귀</b>하며, 충돌 위치는 양쪽 모두에게 공개됩니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-head"><span>경기 설정</span><em>변경 ›</em></div>
          <div class="ms-rows">${setupRows()}</div>
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </section>
    `);
  }

  function openOptions() {
    const api = openModal({
      kicker: 'MATCH OPTIONS',
      title: '경기 설정',
      body: `<div id="mmz-opt-body"></div>`,
      foot: `<button class="btn btn-gold btn-block" data-act="done" type="button">적용</button>`,
    });
    setupApi = api;
    const host = api.body.querySelector('#mmz-opt-body');

    function draw() {
      host.innerHTML = `
        <div class="opt-group">
          <label>대전 방식</label>
          <div class="seg">
            <button type="button" data-omode="ai" class="is-active gold">AI 대전</button>
            <button type="button" data-omode="online" class="">온라인 방</button>
          </div>
        </div>
        ${S.mode === 'ai' ? `
          <div class="opt-group">
            <label>AI 성향</label>
            <div class="seg">
              ${PERSONAS.map((p) => `<button type="button" data-op="${p.id}" class="${S.persona === p.id ? 'is-active' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="opt-group">
          <label>매 턴 제한시간</label>
          <div class="seg">
            ${TIMER_OPTS.map((s) => `<button type="button" data-ot="${s}" class="${S.timerSec === s ? 'is-active' : ''}">${s === 0 ? '무제한' : `${s}초`}</button>`).join('')}
          </div>
        </div>
      `;
    }

    host.addEventListener('click', (e) => {
      const mBtn = e.target.closest('[data-omode]');
      if (mBtn) { sfx.tap(); if (mBtn.dataset.omode === 'online') { api.close(); ctx.go('#/online?game=memorymaze'); return; } S.mode = 'ai'; draw(); return; }
      const pBtn = e.target.closest('[data-op]');
      if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.op; setPref('lastPersona', S.persona); draw(); return; }
      const tBtn = e.target.closest('[data-ot]');
      if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.ot) || 0; setMatchPrefs('memorymaze', { timer: S.timerSec }); draw(); }
    });

    api.foot.querySelector('[data-act="done"]').addEventListener('click', () => {
      sfx.tap();
      api.close();
      setupApi = null;
      paint();
    });
    draw();
  }

  function renderMazeGrid({ revealWalls = false, interactive = true } = {}) {
    const active = S.turn;
    const cur = S.pos[active];
    const canMove = interactive && isMyTurn();
    const trailSet = new Set(S.turnTrail.map((p) => `${p.r},${p.c}`));
    const flash = S.flashHit;

    let cells = '';
    for (let r = 0; r < N; r += 1) {
      for (let c = 0; c < N; c += 1) {
        const isStartA = r === START.A.r && c === START.A.c;
        const isGoalA = r === GOAL.A.r && c === GOAL.A.c;
        const isStartB = r === START.B.r && c === START.B.c;
        const isGoalB = r === GOAL.B.r && c === GOAL.B.c;
        const hasA = S.pos.A.r === r && S.pos.A.c === c;
        const hasB = S.pos.B.r === r && S.pos.B.c === c;
        const isAdj = canMove && (Math.abs(cur.r - r) + Math.abs(cur.c - c) === 1);
        const inTrail = !revealWalls && trailSet.has(`${r},${c}`);

        // 벽 스타일 클래스 (revealWalls 시 32개 전체 표시, 플레이 중엔 flashHit 1개만 1.7초 점멸!)
        let wCls = '';
        if (revealWalls) {
          if (r + 1 < N && S.wallSet.has(edgeKey(r, c, r + 1, c))) wCls += ' wr-b';
          if (c + 1 < N && S.wallSet.has(edgeKey(r, c, r, c + 1))) wCls += ' wr-r';
        } else if (flash) {
          const fk = edgeKey(flash.r1, flash.c1, flash.r2, flash.c2);
          if (r + 1 < N && edgeKey(r, c, r + 1, c) === fk) wCls += ' wh-b';
          if (c + 1 < N && edgeKey(r, c, r, c + 1) === fk) wCls += ' wh-r';
        }

        const cornerBadge = isStartA ? '<i class="mmz-tag a">A출발</i>'
          : isGoalA ? '<i class="mmz-tag ga">A도착</i>'
          : isStartB ? '<i class="mmz-tag b">B출발</i>'
          : isGoalB ? '<i class="mmz-tag gb">B도착</i>' : '';

        const pieces = `${hasA ? `<span class="mmz-pc a ${active === 'A' ? 'is-turn' : ''}">A</span>` : ''}${hasB ? `<span class="mmz-pc b ${active === 'B' ? 'is-turn' : ''}">B</span>` : ''}`;

        cells += `<button type="button" class="mmz-cell ${isAdj ? 'is-adj' : ''} ${inTrail ? 'is-trail' : ''} ${wCls}"
          data-rc="${r},${c}" ${isAdj ? '' : 'tabindex="-1"'} aria-label="${cellLabel(r, c)}">
          <span class="mmz-coord">${cellLabel(r, c)}</span>
          ${cornerBadge}
          ${pieces ? `<span class="mmz-pcs">${pieces}</span>` : ''}
        </button>`;
      }
    }
    return `<div class="mmz-grid ${revealWalls ? 'is-reveal' : ''}">${cells}</div>`;
  }

  function renderGame() {
    const canMove = isMyTurn();
    const rem = S.stepsTarget - S.stepsTaken;
    const active = S.turn;
    const canDouble = canMove && S.stepsTaken === 0 && !S.doubleUsedThisTurn && S.doubleLeft[active] > 0;
    const cur = S.pos[active];

    shell(`
      ${head(`T${S.turnCount}`)}
      ${online ? onlineBanner(room) : ''}
      ${canMove
        ? turnBannerHTML({ state: 'mine', detail: `남은 이동 ${rem}칸 · 상하좌우로 이동하세요` })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 미로를 탐색하는 중…` })}
      ${timerHTML()}

      <div class="mmz-hud">
        <div class="mmz-pl a ${active === 'A' ? 'is-active' : ''}">
          <span class="mmz-pl-top"><b>A</b> ${esc(nameOf('A'))}</span>
          <span class="mmz-pl-sub">${cellLabel(S.pos.A.r, S.pos.A.c)} → G7 · ⚡×${S.doubleLeft.A}</span>
        </div>
        <div class="mmz-steps-box">
          <span>남은 이동</span>
          <b>${rem}<i>/${S.stepsTarget}</i></b>
        </div>
        <div class="mmz-pl b ${active === 'B' ? 'is-active' : ''}">
          <span class="mmz-pl-top"><b>B</b> ${esc(nameOf('B'))}</span>
          <span class="mmz-pl-sub">${cellLabel(S.pos.B.r, S.pos.B.c)} → G1 · ⚡×${S.doubleLeft.B}</span>
        </div>
      </div>

      ${S.lastNotice ? `<div class="mmz-notice ${S.flashHit ? 'is-hit' : ''}">${esc(S.lastNotice)}</div>` : ''}

      <section class="mmz-board-wrap">
        ${renderMazeGrid({ revealWalls: false, interactive: true })}
      </section>

      <section class="mmz-controls">
        <div class="mmz-dpad">
          <button type="button" class="mmz-dir up" data-dir="-1,0" aria-label="위로 이동" ${!canMove || !inBounds(cur.r - 1, cur.c) ? 'disabled' : ''}>▲</button>
          <button type="button" class="mmz-dir left" data-dir="0,-1" aria-label="왼쪽 이동" ${!canMove || !inBounds(cur.r, cur.c - 1) ? 'disabled' : ''}>◀</button>
          <button type="button" class="mmz-dir right" data-dir="0,1" aria-label="오른쪽 이동" ${!canMove || !inBounds(cur.r, cur.c + 1) ? 'disabled' : ''}>▶</button>
          <button type="button" class="mmz-dir down" data-dir="1,0" aria-label="아래로 이동" ${!canMove || !inBounds(cur.r + 1, cur.c) ? 'disabled' : ''}>▼</button>
        </div>
        <div class="mmz-side-act">
          <button type="button" class="btn ${canDouble ? 'btn-gold' : 'btn-ghost'} mmz-double-btn" data-act="double" ${canDouble ? '' : 'disabled'}>
            ⚡ 더블찬스 (6칸)
            <small>남은 횟수 ${S.doubleLeft[active]}회</small>
          </button>
          <p class="mmz-tip">인접한 칸을 직접 탭하거나 방향키로 이동하세요. 바닥에는 벽 표시가 남지 않습니다.</p>
        </div>
      </section>
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const isMeWin = online ? w === seat : (S.mode === 'ai' ? w === 'A' : w !== 'draw');
    const title = w === 'draw'
      ? '무승부'
      : (online || S.mode === 'ai')
        ? (isMeWin ? '미로 돌파 승리!' : '패배')
        : `${nameOf(w)} 승리!`;

    shell(`
      ${head('경기 결과')}
      <section class="result-card ${w === 'draw' ? 'is-draw' : (isMeWin ? 'is-win' : 'is-lose')}">
        <div class="res-k">${S.turnCount}턴 · 숨겨진 벽 ${WALL_COUNT}개 전체 공개 (최단 ${S.shortestDist}칸)</div>
        <h2 class="res-title">${esc(title)}</h2>
        <p class="res-sub">${esc(S.lastNotice)}</p>

        <div class="mmz-board-wrap is-reveal-wrap">
          ${renderMazeGrid({ revealWalls: true, interactive: false })}
        </div>
        <div class="mmz-res-stats">
          <span><b>${esc(nameOf('A'))}</b> 벽 충돌 ${S.hitsCount.A}회</span>
          <span><b>${esc(nameOf('B'))}</b> 벽 충돌 ${S.hitsCount.B}회</span>
        </div>

        <div class="res-actions">
          ${online
            ? `<button class="btn btn-gold btn-block btn-lg" data-act="room" type="button">대기실로 돌아가기</button>`
            : `<button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">새 미로로 다시 겨루기</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
               <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>`}
        </div>
      </section>
    `);
  }

  /* ======================================================================
     입력 처리 (보드 탭 · 방향 패드 · 키보드)
     ====================================================================== */
  function onKeyDown(e) {
    if (dead || S.screen !== 'play' || !isMyTurn()) return;
    if (document.querySelector('#layer .modal-back, #layer .curtain')) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    const map = {
      ArrowUp: [-1, 0], w: [-1, 0], W: [-1, 0],
      ArrowDown: [1, 0], s: [1, 0], S: [1, 0],
      ArrowLeft: [0, -1], a: [0, -1], A: [0, -1],
      ArrowRight: [0, 1], d: [0, 1], D: [0, 1],
    };
    const mv = map[e.key];
    if (mv) {
      e.preventDefault();
      doStep(S.turn, mv[0], mv[1]);
    }
  }
  window.addEventListener('keydown', onKeyDown);

  function onClick(e) {
    const dirBtn = e.target.closest('[data-dir]');
    if (dirBtn && !dirBtn.disabled) {
      const [dr, dc] = dirBtn.dataset.dir.split(',').map(Number);
      doStep(S.turn, dr, dc);
      return;
    }
    const cellBtn = e.target.closest('[data-rc]');
    if (cellBtn && isMyTurn()) {
      const [r, c] = cellBtn.dataset.rc.split(',').map(Number);
      const cur = S.pos[S.turn];
      if (Math.abs(r - cur.r) + Math.abs(c - cur.c) === 1) {
        doStep(S.turn, r - cur.r, c - cur.c);
      }
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'back') {
      sfx.tap();
      if (online) backToRoom(ctx, room);
      else ctx.go('#/lobby');
      return;
    }
    if (act === 'rules') { sfx.tap(); openRules('memorymaze'); return; }
    if (act === 'options') { sfx.tap(); openOptions(); return; }
    if (act === 'start' || act === 'rematch') { sfx.tap(); newMatch(); return; }
    if (act === 'setup') { sfx.tap(); S.screen = 'setup'; paint(); return; }
    if (act === 'lobby') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'double') { activateDouble(S.turn); }
  }
  root.addEventListener('click', onClick);

  /* ======================================================================
     온라인 리스너
     ====================================================================== */
  const netUnsubs = [];
  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'double') activateDouble('B');
        else if (a.t === 'step') doStep('B', Number(a.dr), Number(a.dc));
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        publishState(guestSnapshot());
        flushPublish();
      }));
      newMatch();
    } else {
      S.screen = 'wait';
      netUnsubs.push(room.onSnapshot(applySnapshot));
      paint(false);
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      netUnsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
      clearTimers();
      timer.destroy();
      root.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('ma:modal', onModalEvent);
      if (setupApi) { try { setupApi.close(); } catch { /* noop */ } }
    },
  };
}
