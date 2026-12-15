/* ==========================================================================
   games/monorail.js — 모노레일 (Monorail / Loop Rail)
   6×6 보드 · 공용 양면 레일 타일 16장(직선/곡선)을 턴마다 일렬로 1~3장 배치해
   기차역을 지나는 하나의 닫힌 순환선을 완성하는 사람이 승리!
   완성이 불가능하다면 '불가능 선언'으로 상대에게 완성 증명을 요구할 수 있다.
   AI 대전 / 한 기기 돌려쓰기(커튼) / 온라인 실시간 대전
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';

const SIZE = 6;
const POOL_TOTAL = 16;
const TIMER_OPTIONS = [0, 30, 45, 60];

/* 6가지 레일 모양 (연결 포트: N=위, E=오른쪽, S=아래, W=왼쪽) */
const TILES = [
  { id: 'WE', ports: ['W', 'E'], label: '가로 직선', svg: '<path d="M0 24 H48"/>' },
  { id: 'NS', ports: ['N', 'S'], label: '세로 직선', svg: '<path d="M24 0 V48"/>' },
  { id: 'ES', ports: ['E', 'S'], label: '우하 곡선', svg: '<path d="M48 24 A24 24 0 0 0 24 48"/>' },
  { id: 'SW', ports: ['S', 'W'], label: '좌하 곡선', svg: '<path d="M24 48 A24 24 0 0 0 0 24"/>' },
  { id: 'NW', ports: ['N', 'W'], label: '좌상 곡선', svg: '<path d="M0 24 A24 24 0 0 0 24 0"/>' },
  { id: 'NE', ports: ['N', 'E'], label: '우상 곡선', svg: '<path d="M24 0 A24 24 0 0 0 48 24"/>' },
];
const TILE_MAP = Object.fromEntries(TILES.map((t) => [t.id, t]));

const DIRS = {
  N: { dr: -1, dc: 0, opp: 'S' },
  E: { dr: 0, dc: 1, opp: 'W' },
  S: { dr: 1, dc: 0, opp: 'N' },
  W: { dr: 0, dc: -1, opp: 'E' },
};

function createInitialBoard() {
  const b = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  // 중앙 기차역 2칸: (2,2)-(2,3) 수평 직선 연결
  b[2][2] = { shape: 'WE', station: true };
  b[2][3] = { shape: 'WE', station: true };
  return b;
}

function cloneBoard(b) {
  return b.map((row) => row.map((cell) => (cell ? { ...cell } : null)));
}

function hasPort(shape, dir) {
  const t = TILE_MAP[shape];
  return !!t && t.ports.includes(dir);
}

/* 특정 칸(r, c)에 shape 타일을 놓을 수 있는지 기본 규칙 검증 */
function isShapeValidAt(board, r, c, shape) {
  if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) return false;
  if (board[r][c]) return false;
  let touchesExisting = false;
  for (const [dir, info] of Object.entries(DIRS)) {
    const nr = r + info.dr;
    const nc = c + info.dc;
    const out = nr < 0 || nr >= SIZE || nc < 0 || nc >= SIZE;
    const myPort = hasPort(shape, dir);
    if (out) {
      if (myPort) return false; // 보드 밖으로 레일이 뚫릴 수 없음
      continue;
    }
    const nb = board[nr][nc];
    if (nb) {
      touchesExisting = true;
      const nbPort = hasPort(nb.shape, info.opp);
      if (myPort !== nbPort) return false; // 인접 타일과 연결이 일치해야 함
    }
  }
  return touchesExisting;
}

/* 같은 턴의 연속 일렬 배치 규칙 검증 (pending = [{r, c, shape}]) */
function isCellAllowedInTurn(board, pending, r, c) {
  if (board[r][c]) return false;
  if (!pending.length) return true;
  if (pending.length >= 3) return false;
  if (pending.length === 1) {
    const p = pending[0];
    return Math.abs(p.r - r) + Math.abs(p.c - c) === 1;
  }
  // 2개 이상: 같은 행 또는 같은 열의 연속 끝점이어야 함
  const sameRow = pending.every((p) => p.r === pending[0].r);
  if (sameRow) {
    if (r !== pending[0].r) return false;
    const cs = pending.map((p) => p.c);
    const minC = Math.min(...cs);
    const maxC = Math.max(...cs);
    return c === minC - 1 || c === maxC + 1;
  }
  if (c !== pending[0].c) return false;
  const rs = pending.map((p) => p.r);
  const minR = Math.min(...rs);
  const maxR = Math.max(...rs);
  return r === minR - 1 || r === maxR + 1;
}

function validShapesForCell(board, pending, r, c, ignoreLineRule = false) {
  if (!ignoreLineRule && !isCellAllowedInTurn(board, pending, r, c)) return [];
  return TILES.map((t) => t.id).filter((shape) => isShapeValidAt(board, r, c, shape));
}

/* 보드 분석: 열린 끝(open ends) 목록 및 단일 순환선 완성 여부 */
function analyzeBoard(board) {
  const openEnds = [];
  let totalTiles = 0;
  for (let r = 0; r < SIZE; r += 1) {
    for (let c = 0; c < SIZE; c += 1) {
      const cell = board[r][c];
      if (!cell) continue;
      totalTiles += 1;
      for (const dir of TILE_MAP[cell.shape].ports) {
        const info = DIRS[dir];
        const nr = r + info.dr;
        const nc = c + info.dc;
        if (nr < 0 || nr >= SIZE || nc < 0 || nc >= SIZE) {
          openEnds.push({ r, c, nr, nc, dir, blocked: true });
          continue;
        }
        const nb = board[nr][nc];
        if (!nb) {
          openEnds.push({ r, c, nr, nc, dir, blocked: false });
        } else if (!hasPort(nb.shape, info.opp)) {
          openEnds.push({ r, c, nr, nc, dir, blocked: true });
        }
      }
    }
  }
  if (openEnds.length > 0 || totalTiles < 4) {
    return { complete: false, openEnds, totalTiles };
  }
  // 기차역(2,2)에서 시작해 모든 놓인 타일이 하나의 단일 루프로 이어지는지 BFS 확인
  const visited = new Set();
  const q = [[2, 2]];
  visited.add('2,2');
  while (q.length) {
    const [r, c] = q.shift();
    const cell = board[r][c];
    for (const dir of TILE_MAP[cell.shape].ports) {
      const info = DIRS[dir];
      const nr = r + info.dr;
      const nc = c + info.dc;
      const k = `${nr},${nc}`;
      if (!visited.has(k) && board[nr] && board[nr][nc]) {
        visited.add(k);
        q.push([nr, nc]);
      }
    }
  }
  return { complete: visited.size === totalTiles, openEnds, totalTiles };
}

/* 현재 보드에서 남은 타일(tilesLeft)로 순환선을 완성할 수 있는지 제한 백트래킹 탐색 */
function solveLoop(board, tilesLeft, nodeBudget = { n: 1200 }) {
  const info = analyzeBoard(board);
  if (info.complete) return [];
  if (tilesLeft <= 0 || nodeBudget.n <= 0) return null;
  if (info.openEnds.some((e) => e.blocked)) return null;

  // 열린 끝이 향하는 빈 칸 중 가장 제약이 큰 칸 하나를 골라 분기
  const targetMap = new Map();
  for (const e of info.openEnds) {
    const k = `${e.nr},${e.nc}`;
    targetMap.set(k, (targetMap.get(k) || 0) + 1);
  }
  const targets = [...targetMap.entries()].sort((a, b) => b[1] - a[1]);
  if (!targets.length) return null;
  const [tr, tc] = targets[0][0].split(',').map(Number);

  const shapes = TILES.map((t) => t.id).filter((sh) => isShapeValidAt(board, tr, tc, sh));
  if (!shapes.length) return null;

  for (const sh of shapes) {
    nodeBudget.n -= 1;
    board[tr][tc] = { shape: sh };
    const sub = solveLoop(board, tilesLeft - 1, nodeBudget);
    board[tr][tc] = null;
    if (sub) return [{ r: tr, c: tc, shape: sh }, ...sub];
    if (nodeBudget.n <= 0) break;
  }
  return null;
}

/* AI 한 턴 결정: 1~3장 배치 또는 불가능 선언 */
function chooseAiMove(board, tilesLeft, personaId, level) {
  const work = cloneBoard(board);
  const info0 = analyzeBoard(work);
  if (info0.openEnds.some((e) => e.blocked)) return { kind: 'impossible' };

  // 1. 1~3수 안에 즉시 완성 가능한 해답이 있으면 무조건 승! (대화형 경로 nodeBudget 1200)
  const quick = solveLoop(cloneBoard(board), Math.min(3, tilesLeft), { n: 1200 });
  if (quick && quick.length >= 1 && quick.length <= 3) {
    // 일렬 배치 규칙에 맞는지 검사
    const bCheck = cloneBoard(board);
    const pend = [];
    let ok = true;
    for (const step of quick) {
      if (!isCellAllowedInTurn(bCheck, pend, step.r, step.c) || !isShapeValidAt(bCheck, step.r, step.c, step.shape)) {
        ok = false;
        break;
      }
      bCheck[step.r][step.c] = { shape: step.shape };
      pend.push(step);
    }
    if (ok) return { kind: 'place', steps: quick };
  }

  // 2. 남은 타일이 적을 때 완성 불가능 여부 검사 → 불가능 선언 (대화형 경로 nodeBudget 1200)
  if (tilesLeft <= 6) {
    const possible = solveLoop(cloneBoard(board), tilesLeft, { n: 1200 });
    if (!possible) return { kind: 'impossible' };
  }

  // 3. 합법 1~2장 후보 생성 후 평가
  const candidates = [];
  const openTargets = new Set(info0.openEnds.filter((e) => !e.blocked).map((e) => `${e.nr},${e.nc}`));
  for (let r = 0; r < SIZE; r += 1) {
    for (let c = 0; c < SIZE; c += 1) {
      if (work[r][c]) continue;
      const shapes = TILES.map((t) => t.id).filter((sh) => isShapeValidAt(work, r, c, sh));
      for (const sh of shapes) {
        work[r][c] = { shape: sh };
        const an = analyzeBoard(work);
        let sc = 0;
        if (an.complete) sc += 10000;
        if (openTargets.has(`${r},${c}`)) sc += 24;
        // 열린 끝이 2개일 때 서로 가까울수록 좋음, 4개 이상 늘어나면 감점
        sc -= an.openEnds.length * 14;
        if (an.openEnds.length === 2) {
          const d = Math.abs(an.openEnds[0].nr - an.openEnds[1].nr) + Math.abs(an.openEnds[0].nc - an.openEnds[1].nc);
          sc += (10 - d) * 3;
        }
        // 중앙 선호
        sc -= (Math.abs(r - 2.5) + Math.abs(c - 2.5)) * 2;
        if (personaId === 'aggressive') sc += Math.random() * 8;
        else if (personaId === 'bluffer') sc += Math.random() * 18;
        else sc += Math.random() * 3;
        candidates.push({ steps: [{ r, c, shape: sh }], sc, complete: an.complete });
        work[r][c] = null;
      }
    }
  }

  if (!candidates.length) return { kind: 'impossible' };
  candidates.sort((a, b) => b.sc - a.sc);
  /* 기존 평가점은 그대로, 최종 선택만 난이도 계층(잡음·실수율)에 맡긴다 */
  const picked = botPick(candidates, (x) => x.sc, { level, persona: personaId }) || candidates[0];
  return { kind: 'place', steps: picked.steps };
}

export function mountMonorail(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const online = modeParam === 'online' && !!room;
  const mode = modeParam === 'local' ? 'local' : online ? 'online' : 'ai';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('monorail');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    timerSec: prefs.timer != null && Number.isFinite(Number(prefs.timer)) ? Number(prefs.timer) : 45,
    names: { A: '', B: '' },
    board: createInitialBoard(),
    tilesLeft: POOL_TOTAL,
    turn: 'A',
    viewer: 'A',
    phase: 'play', // 'play' | 'prove'
    challenger: null, // 불가능 선언자
    proveStartLeft: 0, // 증명 시작 시점 남은 타일 수
    proveSteps: [], // 일괄 증명 해답 (110ms stagger 연출)
    pending: [], // 이번 턴에 놓은 타일 [{r, c, shape}]
    pickedShape: 'WE',
    turnCount: 0,
    feed: [],
    busy: false,
    thinking: false,
    finalWinner: null,
    winReason: '',
    confirmArmed: false,
  };

  if (online && room.seat === 'B') { S.timerSec = 0; }

  let dead = false;
  let setupApi = null;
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
  function yieldMainThread() {
    return new Promise((res) => {
      const t = window.setTimeout(() => { if (!dead) res(); }, 0);
      timers.add(t);
    });
  }
  function clearTimers() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  }

  /* ======================================================================
     매 턴 제한시간
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTurnTimeout(),
  });

  function canActNow(viewer) {
    if (dead || S.screen !== 'play' || S.busy || S.thinking) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    return viewer === S.turn;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return canActNow(S.viewer);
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
    if (S.thinking) return '상대 경로 탐색 중';
    if (S.phase === 'prove') return canActNow(S.viewer) ? '순환선 증명 중' : '상대 증명 대기';
    return canActNow(S.viewer) ? '타일 배치 (1~3장)' : '상대 차례';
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
    host.classList.toggle('warn', active && left <= 10000 && left > 5000);
    host.classList.toggle('danger', active && left <= 5000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTurnTimeout() {
    if (dead || !needsHumanNow()) { syncTimer(); return; }
    if (S.phase === 'prove') {
      toast('증명 시간 초과', 1800);
      giveUpProve(S.viewer);
      return;
    }
    if (S.pending.length > 0) {
      toast('시간 초과 · 현재 배치로 턴 종료', 1800);
      commitTurn(S.viewer);
      return;
    }
    toast('시간 초과 · 자동 배치', 1800);
    yieldMainThread().then(() => {
      if (dead || !needsHumanNow()) return;
      const move = chooseAiMove(S.board, S.tilesLeft, 'cautious');
      if (move.kind === 'impossible') declareImpossible(S.viewer);
      else {
        const st = move.steps[0];
        placeOne(S.viewer, st.r, st.c, st.shape);
        if (online && !isHost) {
          sendAction({ t: 'commit', seq: actSync.nextSeq() });
        } else if (S.screen === 'play' && S.pending.length) {
          commitTurn(S.viewer);
        }
      }
    });
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     진행
     ====================================================================== */
  function feed(text, cls = '') {
    S.feed.push({ text, cls });
    if (S.feed.length > 50) S.feed.shift();
  }

  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('monorail', { timer: S.timerSec, botLevel: S.botLevel });
    if (S.mode === 'ai') { setPref('lastPersona', S.persona); setPref('lastBotLevel', S.botLevel); }
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.board = createInitialBoard();
    S.tilesLeft = POOL_TOTAL;
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.viewer = online ? seat : (S.mode === 'local' ? S.turn : 'A');
    S.phase = 'play';
    S.challenger = null;
    S.proveStartLeft = 0;
    S.proveSteps = [];
    S.pending = [];
    S.pickedShape = 'WE';
    S.turnCount = 0;
    S.feed = [];
    S.busy = false;
    S.thinking = false;
    S.finalWinner = null;
    S.winReason = '';
    S.screen = 'play';
    actSync.clearRejectHost();
    feed(`경기 시작 — ${nameOf(S.turn)} 선공 · 공용 타일 ${POOL_TOTAL}장`, 'hl');

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      (async () => {
        await showCurtain({
          name: nameOf(S.turn),
          tag: '첫 차례 · 선공',
          text: '레일 타일을 일렬로 <b>1~3장</b> 놓아 순환선을 완성하세요.<br>완성이 불가능하면 <b>불가능 선언</b>을 할 수 있습니다.',
          hint: '화면을 터치해 시작하세요',
        });
        if (dead) return;
        S.busy = false;
        paint();
      })();
      return;
    }
    paint();
    if (S.mode === 'ai' && S.turn === 'B') aiTurn();
  }

  function placeOne(actor, r, c, shape) {
    if (dead || S.screen !== 'play' || S.turn !== actor || S.busy) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.tilesLeft <= 0) return false;
    const isProve = S.phase === 'prove';
    if (!isProve && !isCellAllowedInTurn(S.board, S.pending, r, c)) return false;
    if (!isShapeValidAt(S.board, r, c, shape)) return false;

    if (online && !isHost) {
      if (actor !== seat) return false;
      S.board[r][c] = { shape, by: actor, pending: true, local: true };
      S.tilesLeft -= 1;
      S.pending.push({ r, c, shape, local: true });
      const seq = actSync.nextSeq();
      sfx.place();
      sendAction({ t: 'place', d: { r, c, shape }, seq });
      paint(false);
      return true;
    }

    S.board[r][c] = { shape, by: actor, pending: true };
    S.tilesLeft -= 1;
    S.pending.push({ r, c, shape });
    sfx.place();

    const an = analyzeBoard(S.board);
    if (an.complete) {
      S.pending.forEach((p) => { if (S.board[p.r][p.c]) S.board[p.r][p.c].pending = false; });
      S.pending = [];
      feed(`${nameOf(actor)}: 순환선 완성!`, 'green');
      endGame(actor, isProve ? '불가능 선언 반박 · 순환선 완성 증명' : '순환선 완성');
      return true;
    }

    if (S.tilesLeft <= 0) {
      if (isProve) {
        feed(`${nameOf(actor)}: 남은 타일로 순환선을 완성하지 못했습니다`, 'red');
        endGame(S.challenger, '불가능 선언 적중 (상대 증명 실패)');
        return true;
      }
      // 일반 턴에서 마지막 타일까지 다 썼는데 미완성 → 둔 쪽 패배
      feed(`${nameOf(actor)}: 모든 타일을 소진했으나 순환선 미완성`, 'red');
      endGame(other(actor), '타일 소진 · 순환선 미완성');
      return true;
    }

    paint();
    return true;
  }

  function undoPending(actor) {
    if (dead || S.screen !== 'play' || S.turn !== actor || !S.pending.length) return false;
    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return false;
      const last = S.pending.pop();
      if (last && S.board[last.r]) S.board[last.r][last.c] = null;
      S.tilesLeft += 1;
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'undo', seq });
      paint(false);
      return true;
    }
    const last = S.pending.pop();
    S.board[last.r][last.c] = null;
    S.tilesLeft += 1;
    sfx.tap();
    paint();
    return true;
  }

  function commitTurn(actor) {
    if (dead || S.screen !== 'play' || S.phase !== 'play' || S.turn !== actor || !S.pending.length) return false;
    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return false;
      S.pending.forEach((p) => {
        if (S.board[p.r] && S.board[p.r][p.c]) {
          S.board[p.r][p.c].pending = false;
          S.board[p.r][p.c].local = false;
        }
      });
      S.pending = [];
      S.turnCount += 1;
      S.turn = other(actor);
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'commit', seq });
      paint(false);
      return true;
    }
    timer.stop();
    const count = S.pending.length;
    S.pending.forEach((p) => { if (S.board[p.r][p.c]) S.board[p.r][p.c].pending = false; });
    S.pending = [];
    S.turnCount += 1;
    feed(`${nameOf(actor)}: 타일 ${count}장 배치 완료 (남은 ${S.tilesLeft}장)`, '');
    sfx.tap();

    const next = other(actor);
    S.turn = next;
    if (S.mode === 'local') {
      S.busy = true;
      paint();
      (async () => {
        await showCurtain({
          name: nameOf(next),
          tag: `TURN ${S.turnCount + 1} · 차례 교대`,
          text: `남은 공용 타일 <b>${S.tilesLeft}장</b>.<br>1~3장을 일렬로 놓거나, 완성이 불가하면 <b>불가능</b>을 선언하세요.`,
          hint: '화면을 터치해 계속하세요',
        });
        if (dead) return;
        S.viewer = next;
        S.busy = false;
        paint();
      })();
      return true;
    }

    paint();
    if (S.mode === 'ai' && next === 'B') aiTurn();
    return true;
  }

  function declareImpossible(actor) {
    if (dead || S.screen !== 'play' || S.phase !== 'play' || S.turn !== actor || S.pending.length || S.turnCount < 1) return false;
    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return false;
      S.challenger = actor;
      S.phase = 'prove';
      S.proveStartLeft = S.tilesLeft;
      S.proveSteps = [];
      S.turn = other(actor);
      S.pending = [];
      const seq = actSync.nextSeq();
      if (sfx.promote) sfx.promote(); else sfx.tap();
      sendAction({ t: 'impossible', seq });
      paint(false);
      return true;
    }
    timer.stop();
    const prover = other(actor);
    S.challenger = actor;
    S.phase = 'prove';
    S.proveStartLeft = S.tilesLeft;
    S.proveSteps = [];
    S.turn = prover;
    S.pending = [];
    feed(`⚠ ${nameOf(actor)}: "불가능!" 선언 — ${nameOf(prover)}님이 순환선을 완성해 증명해야 합니다`, 'hl');
    if (sfx.promote) sfx.promote();

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      (async () => {
        await showCurtain({
          name: nameOf(prover),
          tag: '불가능 선언 · 완성 증명',
          text: `${esc(nameOf(actor))}님이 불가능을 선언했습니다!<br>남은 타일로 <b>순환선을 완성하면 승리</b>, 못하면 패배합니다.`,
          hint: '화면을 터치해 증명을 시작하세요',
        });
        if (dead) return;
        S.viewer = prover;
        S.busy = false;
        paint();
      })();
      return true;
    }

    paint();
    if (S.mode === 'ai' && prover === 'B') aiProve();
    return true;
  }

  function giveUpProve(actor) {
    if (dead || S.screen !== 'play' || S.phase !== 'prove' || S.turn !== actor) return false;
    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return false;
      const seq = actSync.nextSeq();
      sendAction({ t: 'giveup', seq });
      paint(false);
      return true;
    }
    feed(`${nameOf(actor)}: 증명 포기`, 'red');
    endGame(S.challenger, '불가능 선언 적중 · 상대 증명 포기');
    return true;
  }

  async function aiTurn() {
    if (dead || S.screen !== 'play' || S.mode !== 'ai' || S.turn !== 'B' || S.phase !== 'play') return;
    S.thinking = true;
    paint();
    await wait(450 + Math.random() * 350);
    await yieldMainThread();
    if (dead || S.turn !== 'B' || S.phase !== 'play') return;
    const move = chooseAiMove(S.board, S.tilesLeft, S.persona, S.botLevel);
    S.thinking = false;
    if (move.kind === 'impossible') {
      declareImpossible('B');
      return;
    }
    for (const step of move.steps) {
      if (dead || S.screen !== 'play') return;
      placeOne('B', step.r, step.c, step.shape);
      if (S.screen !== 'play') return;
      await wait(110);
    }
    if (!dead && S.screen === 'play' && S.pending.length) commitTurn('B');
  }

  async function aiProve() {
    if (dead || S.screen !== 'play' || S.mode !== 'ai' || S.phase !== 'prove' || S.turn !== 'B') return;
    S.thinking = true;
    paint();
    await wait(300);
    await yieldMainThread();
    if (dead || S.phase !== 'prove' || S.turn !== 'B') return;
    const sol = solveLoop(cloneBoard(S.board), S.tilesLeft, { n: 4500 });
    S.thinking = false;
    if (!sol || !sol.length) {
      giveUpProve('B');
      return;
    }
    // 해답을 한 번에 보드에 반영해 1회 렌더/스냅샷으로 처리, 화면은 110ms CSS stagger 연출
    S.proveSteps = sol.map((st, idx) => ({ r: st.r, c: st.c, shape: st.shape, idx }));
    for (let i = 0; i < sol.length; i += 1) {
      const st = sol[i];
      S.board[st.r][st.c] = { shape: st.shape, by: 'B', pending: false, stagger: i };
      S.tilesLeft = Math.max(0, S.tilesLeft - 1);
    }
    S.pending = [];
    sfx.place();
    toast(`AI가 순환선 해답(${sol.length}장)을 찾았습니다!`, 1800);
    const an = analyzeBoard(S.board);
    if (an.complete) {
      feed(`${nameOf('B')}: 순환선 완성 증명 (${sol.length}장)`, 'green');
      endGame('B', '불가능 선언 반박 · 순환선 완성 증명');
      return;
    }
    giveUpProve('B');
  }

  function endGame(winner, reason = '') {
    if (S.screen === 'result') return;
    clearTimers();
    timer.stop();
    S.screen = 'result';
    S.busy = false;
    S.thinking = false;
    S.finalWinner = winner;
    S.winReason = reason;
    const scoreA = winner === 'A' ? 1 : 0;
    const scoreB = winner === 'B' ? 1 : 0;

    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'monorail',
        winner,
        scoreA,
        scoreB,
        names: { ...S.names },
        extra: { turns: S.turnCount, reason },
      });
    } else {
      addMatch({
        gameId: 'monorail',
        mode: S.mode,
        winner,
        scoreA,
        scoreB,
        names: { ...S.names },
        meta: {
          persona: S.persona,
          personaName: S.mode === 'ai' ? persona().name : '돌려쓰기',
          turns: S.turnCount,
          reason,
        },
      });
    }
    if (winner === 'draw') sfx.draw();
    else if (winner === 'A' || S.mode === 'local') sfx.win();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    return {
      gameId: 'monorail',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      board: cloneBoard(S.board),
      tilesLeft: S.tilesLeft,
      turn: S.turn,
      phase: S.phase,
      challenger: S.challenger,
      proveStartLeft: S.proveStartLeft,
      proveSteps: S.proveSteps.slice(),
      pending: S.pending.slice(),
      turnCount: S.turnCount,
      feed: S.feed.slice(),
      busy: !!S.busy,
      thinking: !!S.thinking,
      finalWinner: S.finalWinner,
      winReason: S.winReason,
      timerSec: S.timerSec,
      names: { ...S.names },
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'monorail') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const keepShape = S.pickedShape;
    Object.assign(S, snap);
    S.pickedShape = keepShape || 'WE';
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.turnCount === 0 && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      const scoreA = snap.finalWinner === 'A' ? 1 : 0;
      const scoreB = snap.finalWinner === 'B' ? 1 : 0;
      recordOnlineMatchOnce(S, {
        gameId: 'monorail',
        winner: snap.finalWinner,
        scoreA,
        scoreB,
        names: snap.names,
        code: room.code,
        extra: { turns: snap.turnCount, reason: snap.winReason },
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 놓을 수 없습니다 — 판이 갱신되었습니다', 2200);
    }
    paint(false);
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  function paint(publish = true) {
    if (dead) return;
    if (S.screen === 'wait') {
      renderConnecting(root, `${nameOf('A')}님과 연결 중`, '경기가 시작되면 보드가 열립니다');
      return;
    }
    if (S.screen === 'setup') renderSetup();
    else if (S.screen === 'result') renderResult();
    else renderGame();
    syncTimer();
    paintTimer();
    if (publish && online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(title, sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">MONORAIL</div>
        <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function setupRows() {
    const st = loadState();
    const local = S.mode === 'local';
    return [
      ['대전 방식', local ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['공용 타일', `양면 레일 ${POOL_TOTAL}장 (6×6 보드)`],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('모노레일', '6×6 보드 · 2인')}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>마지막 한 조각으로 순환선을 닫아라</h2>
          <p>양면 레일 타일을 차례마다 일렬로 <b>1~3장</b> 놓아<br>기차역을 지나는 <b>하나의 닫힌 순환선</b>을 완성하세요.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>불가능 선언</b> — 남은 타일로 완성이 불가능하다고 판단되면 차례 시작 시 <b>불가능!</b>을 선언하세요. 상대가 직접 완성해 증명하지 못하면 당신의 승리입니다.
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <div style="height:6px"></div>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </div>
    `);
  }

  function sheetBodyHTML() {
    const local = S.mode === 'local';
    const st = loadState();
    const p = matchPrefs('monorail');
    return `
      <div class="ms-quick-note">
        지난 경기 설정 — <b>${p.timer > 0 ? `${p.timer}초` : '무제한'}</b>
      </div>

      <div class="setup-block">
        <div class="lbl">대전 방식</div>
        <div class="seg seg-2">
          <button type="button" data-mode="ai" class="is-active gold">AI 대전</button>
          <button type="button" data-mode="online" class="">온라인 방</button>
        </div>
      </div>

      <div class="setup-block ${local ? 'hide' : ''}">
        <div class="lbl">AI 성향</div>
        <div class="persona-grid">
          ${PERSONAS.map((p2) => `
            <button class="persona ${p2.id === S.persona ? 'is-active' : ''}" data-persona="${p2.id}" type="button">
              <span class="p-ico">${p2.icon}</span>
              <span class="p-name">${esc(p2.name)}</span>
              <span class="p-desc">${esc(p2.desc)}</span>
            </button>`).join('')}
        </div>
      </div>

      <div class="setup-block ${local ? 'hide' : ''}">
        <div class="lbl">AI 난이도</div>
        <div class="seg">
          ${BOT_LEVELS.map((l) => `<button type="button" data-botlevel="${l.id}" class="${S.botLevel === l.id ? 'is-active gold' : ''}" title="${esc(l.desc)}">${l.icon} ${esc(l.label)}</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">매 턴 제한시간</div>
        <div class="seg seg-4">
          ${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 차례마다 커튼이 뜹니다.`
            : `<b>${esc(st.players.me)}</b> vs <b>AI · ${esc(persona().name)}</b>`}
        </div>
      </div>`;
  }

  function closeSetupSheet() {
    const api = setupApi;
    setupApi = null;
    if (api) api.close();
  }

  function openSetupSheet() {
    if (setupApi || dead) return;
    const api = openModal({
      kicker: 'MATCH SETUP',
      title: '모노레일 · 경기 설정',
      className: 'setup-sheet',
      body: sheetBodyHTML(),
      foot: `<button class="btn btn-ghost" data-sheet="quick" type="button">바로 시작</button>
             <button class="btn btn-gold" data-sheet="start" type="button">대결 시작</button>`,
    });
    setupApi = api;
    api.setOnClose(() => {
      if (setupApi === api) setupApi = null;
      if (!dead && S.screen === 'setup') paint();
    });
    api.body.addEventListener('click', (e) => {
      const mEl = e.target.closest('[data-mode]');
      if (mEl) {
        sfx.tap();
        if (mEl.dataset.mode === 'online') { api.close(); ctx.go('#/online?game=monorail'); return; }
        S.mode = mEl.dataset.mode === 'local' ? 'local' : 'ai';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const pEl = e.target.closest('[data-persona]');
      if (pEl) { sfx.tap(); S.persona = pEl.dataset.persona; api.body.innerHTML = sheetBodyHTML(); if (S.screen === 'setup') paint(); return; }
      const lEl = e.target.closest('[data-botlevel]');
      if (lEl) { sfx.tap(); S.botLevel = botLevelById(lEl.dataset.botlevel).id; setPref('lastBotLevel', S.botLevel); setMatchPrefs('monorail', { botLevel: S.botLevel }); api.body.innerHTML = sheetBodyHTML(); if (S.screen === 'setup') paint(); return; }
      const tEl = e.target.closest('[data-timer]');
      if (tEl) {
        sfx.tap();
        const v = Number(tEl.dataset.timer);
        S.timerSec = Number.isFinite(v) ? v : 45;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });
    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('monorail');
      S.timerSec = p.timer != null && Number.isFinite(Number(p.timer)) ? Number(p.timer) : 45;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => { sfx.tap(); newGame(); });
  }

  function boardHTML() {
    const v = S.viewer;
    const locked = online && !isHost && actSync.isLocked();
    const can = canActNow(v) && S.tilesLeft > 0;
    const isProve = S.phase === 'prove';
    const cells = [];
    for (let r = 0; r < SIZE; r += 1) {
      for (let c = 0; c < SIZE; c += 1) {
        const cell = S.board[r][c];
        const canPlaceSelected = can && !cell && (isProve || isCellAllowedInTurn(S.board, S.pending, r, c)) && isShapeValidAt(S.board, r, c, S.pickedShape);
        const canPlaceAny = can && !cell && validShapesForCell(S.board, S.pending, r, c, isProve).length > 0;
        const cls = [
          'mr-cell',
          cell ? 'is-filled' : '',
          cell && cell.station ? 'is-station' : '',
          cell && cell.pending ? 'is-pending' : '',
          cell && cell.local ? 'is-local' : '',
          cell && cell.stagger != null ? 'is-stagger' : '',
          canPlaceSelected ? 'is-valid' : (canPlaceAny ? 'is-maybe' : ''),
        ].filter(Boolean).join(' ');
        const staggerStyle = cell && cell.stagger != null ? ` style="--stagger-idx:${cell.stagger}"` : '';
        const svg = cell ? `<svg class="mr-svg" viewBox="0 0 48 48" aria-hidden="true">${TILE_MAP[cell.shape].svg}</svg>` : '';
        cells.push(`<button class="${cls}"${staggerStyle} type="button" data-cell="${r},${c}" ${locked ? 'aria-disabled="true"' : ''} aria-label="${r + 1}행 ${c + 1}열">
          ${svg}
          ${cell && cell.station ? '<span class="mr-st">역</span>' : ''}
        </button>`);
      }
    }
    return `<div class="mr-board-wrap"><div class="mr-board ${locked ? 'is-act-locked' : ''}" ${locked ? 'aria-disabled="true"' : ''}>${cells.join('')}</div></div>`;
  }

  function paletteHTML() {
    const v = S.viewer;
    if (S.thinking) {
      return `<div class="ip-controls"><div class="feed-empty">상대가 레일을 구상 중입니다…</div></div>`;
    }
    const locked = online && !isHost && actSync.isLocked();
    const isMyTurn = S.screen === 'play' && !S.busy && v === S.turn;
    if (!isMyTurn) {
      return `<div class="ip-controls"><div class="feed-empty">${esc(nameOf(S.turn))}님의 차례입니다…</div></div>`;
    }
    const isProve = S.phase === 'prove';
    const lockAttr = locked ? 'aria-disabled="true" disabled' : '';
    return `<div class="ip-controls mr-controls ${locked ? 'is-act-locked' : ''}">
      <div class="ip-ctl-head">
        <span>${isProve ? `${esc(nameOf(v))} · 순환선 완성 증명` : `${esc(nameOf(v))} · 레일 모양 선택`}</span>
        <span class="to-call">${locked ? '반영 중…' : (isProve ? `남은 ${S.tilesLeft}장` : `이번 턴 ${S.pending.length}/3장`)}</span>
      </div>
      <div class="mr-palette">
        ${TILES.map((t) => `<button type="button" data-shape="${t.id}" class="mr-shape-btn ${S.pickedShape === t.id ? 'is-active' : ''}" aria-label="${t.label}">
          <svg viewBox="0 0 48 48" aria-hidden="true">${t.svg}</svg>
        </button>`).join('')}
      </div>
      <p class="seg-note">${isProve
        ? '남은 타일로 순환선을 완성하면 승리합니다. 초록 테두리 칸에 선택한 모양을 놓을 수 있고, 노란 점선 칸을 누르면 맞는 모양으로 자동 배치됩니다.'
        : '초록 테두리 칸에 선택한 모양을 놓거나, 노란 점선 칸을 눌러 맞는 모양을 바로 놓으세요. (일렬 1~3장)'}</p>
      <div class="mr-btns">
        <button class="btn btn-ghost btn-sm" data-act="undo" type="button" ${(!S.pending.length || locked) ? 'disabled' : ''}>되돌리기</button>
        ${isProve
          ? `<div class="mr-giveup-wrap">
              <button class="btn btn-fold btn-sm" data-act="giveup" type="button" ${lockAttr}>증명 포기</button>
              <span class="mr-giveup-hint">남은 타일로 완성 불가 → 포기</span>
            </div>`
          : (S.pending.length
            ? `<button class="btn btn-gold" data-act="commit" type="button" ${lockAttr}>${S.pending.length}장 배치 · 턴 넘기기</button>`
            : `<button class="btn btn-danger btn-sm" data-act="impossible" type="button" ${(S.turnCount < 1 || locked) ? 'disabled' : ''} ${S.turnCount < 1 ? 'title="첫 턴(1회 배치) 이후부터 불가능 선언이 가능합니다" aria-label="불가능 선언 불가: 첫 턴 이후부터 가능합니다"' : ''}>불가능 선언!</button>`)}
      </div>
    </div>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-6).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기록이 없습니다</div>'}</div>`;
  }

  function proveProgressHTML() {
    if (S.phase !== 'prove') return '';
    const total = Math.max(1, S.proveStartLeft || (S.tilesLeft + S.pending.length));
    const placed = Math.max(0, total - S.tilesLeft);
    const pct = Math.min(100, Math.round((placed / total) * 100));
    return `<div class="mr-prove-bar" role="status" aria-live="polite">
      <div class="mr-prove-head">
        <span>⚠ <b>증명 중</b> · 놓은 <b>${placed}/${total}장</b> · 남은 타일 <b>${S.tilesLeft}장</b></span>
        <span class="mr-prove-sub">${esc(nameOf(S.challenger))} 선언 → ${esc(nameOf(S.turn))} 증명</span>
      </div>
      <div class="mr-prove-track"><span class="mr-prove-fill" style="width:${pct}%"></span></div>
    </div>`;
  }

  function renderGame() {
    const an = analyzeBoard(S.board);
    const myTurn = !S.thinking && S.turn === S.viewer;
    const tb = myTurn
      ? turnBannerHTML({
        state: 'mine',
        label: S.phase === 'prove' ? '내 차례 · 증명' : '내 차례',
        detail: S.phase === 'prove' ? '남은 타일로 순환선을 완성하세요' : '레일 1~3장 배치 또는 불가능 선언',
      })
      : turnBannerHTML({
        state: 'opp',
        detail: S.phase === 'prove' ? `${nameOf(S.turn)}님이 순환선을 증명하는 중…` : `${nameOf(S.turn)}님이 레일을 놓는 중…`,
      });
    shell(`
      ${head('모노레일', `남은 ${S.tilesLeft}장`)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      <div class="gh-score">
        <div class="gs-side ${S.turn === 'A' ? 'is-turn' : ''}">
          <span class="k">${esc(nameOf('A'))}</span>
          <span class="v" style="font-size:15px">${S.turn === 'A' ? (S.phase === 'prove' ? '증명 중' : '차례') : '대기'}</span>
        </div>
        <div class="gs-mid">타일 ${S.tilesLeft}/${POOL_TOTAL} · 열린 끝 ${an.openEnds.length}</div>
        <div class="gs-side right ${S.turn === 'B' ? 'is-turn' : ''}">
          <span class="k">${esc(nameOf('B'))}</span>
          <span class="v" style="font-size:15px">${S.turn === 'B' ? (S.phase === 'prove' ? '증명 중' : '차례') : '대기'}</span>
        </div>
      </div>
      ${proveProgressHTML()}
      ${boardHTML()}
      ${paletteHTML()}
      ${feedHTML()}
      ${online ? '' : `<div class="rs-actions" style="margin-top:4px">
        <button class="btn btn-ghost btn-sm" data-act="restart" type="button">${icons.refresh} 처음부터</button>
      </div>`}
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    const myWin = online ? w === seat : w === 'A';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : myWin ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && !myWin) ? 'lose' : 'win';
    const sub = `${nameOf(w)} 승리 — ${S.winReason} (${S.turnCount}턴 · 남은 타일 ${S.tilesLeft}장)`;

    shell(`
      ${head('경기 결과', `${S.turnCount}턴`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 14 }).map((_, i) => `<i style="--dx:${(Math.random() * 240 - 120).toFixed(0)}px;--dy:${(120 + Math.random() * 180).toFixed(0)}px;animation-delay:${(i * 0.04).toFixed(2)}s;background:${['#63e6ff', '#d9b65f', '#3fe0a1', '#b49bff'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        ${boardHTML()}
        <div class="rs-actions">
          <button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 겨루기</button>
          <div class="row">
            <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
            <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>
          </div>
        </div>
      </div>
    `);
  }

  function confirmRestart() {
    if (S.screen === 'setup') return true;
    if (!S.confirmArmed) {
      S.confirmArmed = true;
      toast('한 번 더 누르면 경기를 초기화합니다', 1800);
      window.setTimeout(() => { S.confirmArmed = false; }, 2200);
      return false;
    }
    S.confirmArmed = false;
    return true;
  }

  function onClick(e) {
    const shEl = e.target.closest('[data-shape]');
    if (shEl) {
      sfx.tap();
      S.pickedShape = shEl.dataset.shape;
      paint();
      return;
    }
    const cellEl = e.target.closest('[data-cell]');
    if (cellEl && S.screen === 'play') {
      const v = S.viewer;
      if (!canActNow(v)) return;
      const [r, c] = cellEl.dataset.cell.split(',').map(Number);
      const isProve = S.phase === 'prove';
      if (isShapeValidAt(S.board, r, c, S.pickedShape) && (isProve || isCellAllowedInTurn(S.board, S.pending, r, c))) {
        placeOne(v, r, c, S.pickedShape);
        return;
      }
      // 선택한 모양이 안 맞더라도 이 칸에 놓을 수 있는 모양이 있으면 자동 선택해 편리하게 배치
      const valid = validShapesForCell(S.board, S.pending, r, c, isProve);
      if (valid.length) {
        S.pickedShape = valid[0];
        placeOne(v, r, c, valid[0]);
        return;
      }
      if (!S.board[r][c]) {
        sfx.error();
        toast('기존 레일과 연결되는 일렬 칸에만 놓을 수 있습니다', 1700);
      }
      return;
    }

    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const a = actEl.dataset.act;
    if (a === 'back' || a === 'lobby') {
      sfx.tap();
      if (online) { backToRoom(ctx, room); return; }
      ctx.go('#/lobby');
      return;
    }
    if (a === 'rules') { sfx.tap(); openRules('monorail'); return; }
    if (a === 'start') { sfx.tap(); if (online) return; newGame(); return; }
    if (a === 'options') {
      sfx.tap();
      if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
      openSetupSheet();
      return;
    }
    if (a === 'undo') { undoPending(S.viewer); return; }
    if (a === 'commit') { commitTurn(S.viewer); return; }
    if (a === 'impossible') { declareImpossible(S.viewer); return; }
    if (a === 'giveup') { giveUpProve(S.viewer); return; }
    if (a === 'rematch') {
      sfx.tap();
      if (online && !isHost) {
        if (actSync.isLocked()) return;
        sendAction({ t: 'rematch', seq: actSync.nextSeq() });
        paint(false);
        return;
      }
      newGame();
      return;
    }
    if (a === 'setup') {
      sfx.tap();
      if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
      S.screen = 'setup';
      paint();
      openSetupSheet();
      return;
    }
    if (a === 'restart') {
      sfx.tap();
      if (online) return;
      if (confirmRestart()) newGame();
    }
  }

  root.addEventListener('click', onClick);
  const netUnsubs = [];

  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        let ok = true;
        if (a.t === 'place') ok = placeOne('B', Number(a.d && a.d.r), Number(a.d && a.d.c), a.d && a.d.shape);
        else if (a.t === 'undo') ok = undoPending('B');
        else if (a.t === 'commit') ok = commitTurn('B');
        else if (a.t === 'impossible') ok = declareImpossible('B');
        else if (a.t === 'giveup') ok = giveUpProve('B');
        else if (a.t === 'rematch' && S.screen === 'result') { newGame(); ok = true; }
        else if (!a.seq) return;
        if (!ok) {
          actSync.rejectHost(a, '지금은 놓을 수 없습니다 — 판이 갱신되었습니다');
          publishState(guestSnapshot());
        }
        flushPublish();
      }));
      newGame();
    } else {
      S.screen = 'wait';
      S.viewer = 'B';
      netUnsubs.push(room.onSnapshot(applySnapshot));
      paint();
    }
  } else {
    paint();
    if (S.screen === 'setup') openSetupSheet();
  }

  return {
    destroy() {
      dead = true;
      netUnsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
      clearTimers();
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvent);
      closeSetupSheet();
      root.removeEventListener('click', onClick);
    },
  };
}
