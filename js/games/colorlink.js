/* ==========================================================================
   games/colorlink.js — 컬러 링크 (COLOR LINK · 1:1 경로 연결·불가능 선언 전략)
   · ROADMAP.md §7.3.1 ⑩ 사양 구현 (데블스 플랜 S3 결승 2라운드)
   · 공용 색 말(A~F 각 2개 = 12말 · 6×6 최소 4칸 / 옵션: 7×7 A~G 14말 최소 5칸)
   · 첫 턴 선공 말 1개 → 이후 매 턴 서로 다른 색 말 2개 배치 (남은 짝 1개면 1개)
   · 핵심 규칙: 모든 색 쌍은 상하좌우로 겹치지 않게 연결되어야 하며,
     각 경로는 양 끝말 포함 최소 길이(4칸 / 5칸) 이상이어야 함
   · [🚨 불가능 선언] 시 직전 배치자(방어자)가 남은 홀짝 말을 채우고
     모든 색 쌍을 겹치지 않게 직접 이어 증명(성공 시 방어자 승 · 실패 시 선언자 승)
   · 3판 2선승(기본) / 5판 3선승(정통 결승), 직전 패자가 다음 선공
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

export const CL_COLORS = [
  { id: 'A', hex: '#ff5f6d', name: '레드' },
  { id: 'B', hex: '#4cc9f0', name: '시안' },
  { id: 'C', hex: '#3fe0a1', name: '그린' },
  { id: 'D', hex: '#ffd166', name: '골드' },
  { id: 'E', hex: '#b49bff', name: '바이올렛' },
  { id: 'F', hex: '#ff924c', name: '오렌지' },
  { id: 'G', hex: '#ff77b7', name: '핑크' },
];

const COLOR_BY_ID = Object.fromEntries(CL_COLORS.map((c) => [c.id, c]));
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const TIMER_OPTS = [0, 30, 60, 90];
const TARGET_WIN_OPTS = [2, 3];
const BOARD_OPTS = [6, 7];

function wallsForPreset(n, presetIdx) {
  const m = Math.floor(n / 2);
  const presets = [
    [[m - 1, m - 1], [m, m]],
    [[1, n - 2], [n - 2, 1]],
    [[m - 1, 1], [m, n - 2]],
    [[1, 1], [n - 2, n - 2]],
  ];
  return presets[presetIdx % presets.length];
}

function keyOf(r, c) { return `${r},${c}`; }

function activeColorsFor(n) {
  return CL_COLORS.slice(0, n === 7 ? 7 : 6);
}

/**
 * 경로 유효성 검사 (양 끝이 같은 색 말, 인접 상하좌우, 중복 칸 없음, 벽/다른 말 통과 없음, 길이 >= minLen)
 */
export function isValidPath(path, colorId, board, n, minLen, otherOccupied) {
  if (!Array.isArray(path) || path.length < minLen) return false;
  const start = path[0];
  const end = path[path.length - 1];
  if (board[start[0]]?.[start[1]] !== colorId || board[end[0]]?.[end[1]] !== colorId) return false;
  if (start[0] === end[0] && start[1] === end[1]) return false;
  const seen = new Set();
  for (let i = 0; i < path.length; i += 1) {
    const [r, c] = path[i];
    if (r < 0 || r >= n || c < 0 || c >= n) return false;
    const k = keyOf(r, c);
    if (seen.has(k)) return false;
    seen.add(k);
    if (i > 0) {
      const [pr, pc] = path[i - 1];
      if (Math.abs(r - pr) + Math.abs(c - pc) !== 1) return false;
    }
    if (i > 0 && i < path.length - 1) {
      if (board[r][c] !== null) return false;
      if (otherOccupied && otherOccupied.has(k)) return false;
    }
  }
  return true;
}

/**
 * 컬러 링크 경로 솔버 (백트래킹 — 모든 배치된 색 쌍을 겹치지 않게 minLen 이상 연결)
 * 반환: { solvable: boolean, paths: Record<colorId, [r,c][]> | null }
 */
export function solveColorLink(boardInput, n, minLen, budget = 7500) {
  const board = boardInput.map((row) => row.slice());
  const byColor = Object.create(null);
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      const v = board[r][c];
      if (v && v !== '#') {
        if (!byColor[v]) byColor[v] = [];
        byColor[v].push([r, c]);
      }
    }
  }

  // 홀짝(1개만 놓인 색)이 있으면 솔버가 먼저 빈 칸에 임시 짝을 찾아 배치해 봄
  const singles = Object.keys(byColor).filter((id) => byColor[id].length === 1);
  if (singles.length > 0) {
    const empties = [];
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (board[r][c] === null) empties.push([r, c]);
      }
    }
    for (const id of singles) {
      const [sr, sc] = byColor[id][0];
      // 최소 거리가 minLen-1 이상인 빈 칸 우선 선택
      empties.sort((a, b) => {
        const da = Math.abs(a[0] - sr) + Math.abs(a[1] - sc);
        const db = Math.abs(b[0] - sr) + Math.abs(b[1] - sc);
        const okA = da >= minLen - 1 ? 0 : 1;
        const okB = db >= minLen - 1 ? 0 : 1;
        if (okA !== okB) return okA - okB;
        return da - db;
      });
      const pick = empties.shift();
      if (!pick) return { solvable: false, paths: null, placedPairs: null };
      board[pick[0]][pick[1]] = id;
      byColor[id].push(pick);
    }
  }

  const pairs = Object.keys(byColor)
    .filter((id) => byColor[id].length === 2)
    .map((id) => {
      const [a, b] = byColor[id];
      const manh = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
      return { id, a, b, manh };
    })
    .sort((x, y) => x.manh - y.manh);

  const used = Array.from({ length: n }, () => new Array(n).fill(false));
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (board[r][c] !== null) used[r][c] = true;
    }
  }

  let steps = 0;
  const solution = {};

  function dfsPair(pairIdx) {
    if (pairIdx >= pairs.length) return true;
    if (steps >= budget) return false;
    const { id, a, b } = pairs[pairIdx];
    const path = [a];

    function walk(r, c) {
      if (steps >= budget) return false;
      steps += 1;
      // 도착지 인접 체크
      if (Math.abs(r - b[0]) + Math.abs(c - b[1]) === 1 && path.length + 1 >= minLen) {
        path.push(b);
        solution[id] = path.slice();
        if (dfsPair(pairIdx + 1)) return true;
        delete solution[id];
        path.pop();
      }
      // 경로 길이 상한 (과도한 우회 방지)
      if (path.length >= Math.max(minLen + 5, n + 4)) return false;

      // 목표 방향에 가까운 칸 우선 탐색 (단, 길이가 minLen 미만이면 약간의 우회도 허용)
      const nexts = [];
      for (let i = 0; i < 4; i += 1) {
        const nr = r + DIRS[i][0];
        const nc = c + DIRS[i][1];
        if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
        if (used[nr][nc]) continue;
        const d = Math.abs(nr - b[0]) + Math.abs(nc - b[1]);
        nexts.push({ nr, nc, d });
      }
      nexts.sort((x, y) => (path.length + 1 >= minLen ? x.d - y.d : y.d - x.d));

      for (let i = 0; i < nexts.length; i += 1) {
        const { nr, nc } = nexts[i];
        used[nr][nc] = true;
        path.push([nr, nc]);
        if (walk(nr, nc)) return true;
        path.pop();
        used[nr][nc] = false;
      }
      return false;
    }

    return walk(a[0], a[1]);
  }

  const ok = dfsPair(0);
  return { solvable: ok, paths: ok ? solution : null, boardWithPairs: ok ? board : null };
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountColorLink(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('colorlink');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    timerSec: Number(prefs.timer) || 0,
    boardSize: Number(prefs.size) === 7 ? 7 : 6,
    targetWins: Number(prefs.wins) === 3 ? 3 : 2,
    names: { A: '', B: '' },
    round: 1,
    wins: { A: 0, B: 0 },
    lead: 'A',
    turn: 'A',
    turnCount: 1,
    phase: 'place', // 'place' | 'prove' | 'roundEnd'
    board: [], // null | '#' (wall) | colorId
    remaining: {}, // colorId -> 0|1|2
    selectedColor: 'A',
    placedThisTurn: [], // [{ r, c, color }]
    turnQuota: 1,
    challenger: null,
    defender: null,
    proveColor: null,
    provePaths: {}, // colorId -> [[r,c], ...]
    proveActivePath: [],
    roundWinner: null,
    lastNotice: '',
    finalWinner: null,
    thinking: false,
    busy: false,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);
  const minLen = () => (S.boardSize === 7 ? 5 : 4);

  function wait(ms) {
    return new Promise((res) => {
      const t = window.setTimeout(() => { if (!dead) res(); }, ms);
      timers.add(t);
    });
  }
  function clearTimers() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  }

  function totalRemainingStones() {
    return Object.values(S.remaining).reduce((a, b) => a + b, 0);
  }

  function availableColorsForTurn() {
    const usedThisTurn = new Set(S.placedThisTurn.map((x) => x.color));
    return activeColorsFor(S.boardSize)
      .filter((c) => (S.remaining[c.id] || 0) > 0 && !usedThisTurn.has(c.id))
      .map((c) => c.id);
  }

  function singlesOnBoard() {
    const cnt = Object.create(null);
    for (let r = 0; r < S.boardSize; r += 1) {
      for (let c = 0; c < S.boardSize; c += 1) {
        const v = S.board[r][c];
        if (v && v !== '#') cnt[v] = (cnt[v] || 0) + 1;
      }
    }
    return Object.keys(cnt).filter((id) => cnt[id] === 1);
  }

  function pairsOnBoard() {
    const cnt = Object.create(null);
    for (let r = 0; r < S.boardSize; r += 1) {
      for (let c = 0; c < S.boardSize; c += 1) {
        const v = S.board[r][c];
        if (v && v !== '#') cnt[v] = (cnt[v] || 0) + 1;
      }
    }
    return Object.keys(cnt).filter((id) => cnt[id] === 2);
  }

  function canActNow() {
    if (S.screen !== 'play' || S.thinking || S.busy) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    const actor = S.phase === 'prove' ? S.defender : S.turn;
    if (online) return actor === seat;
    if (S.mode === 'ai') return actor === 'A';
    return true;
  }

  /* ---------- 제한시간 ---------- */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return S.phase !== 'roundEnd' && canActNow();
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
    if (S.thinking) return 'AI 생각 중';
    if (S.phase === 'prove') return `${nameOf(S.defender)} 경로 증명`;
    return `${nameOf(S.turn)} 말 배치`;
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
    if (dead || !canActNow()) return;
    if (S.phase === 'prove') {
      toast('증명 시간 초과 · 선언자 승리!', 2200);
      giveUpProof(S.defender);
      return;
    }
    toast('시간 초과 · 말 자동 배치', 1800);
    const avail = availableColorsForTurn();
    const empty = findFirstEmpty();
    if (avail.length && empty) placeStone(S.turn, empty[0], empty[1], avail[0]);
  }

  function findFirstEmpty() {
    for (let r = 0; r < S.boardSize; r += 1) {
      for (let c = 0; c < S.boardSize; c += 1) {
        if (S.board[r][c] === null) return [r, c];
      }
    }
    return null;
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     라운드 & 매치 생명주기
     ====================================================================== */
  function startRound(roundNum, starter) {
    clearTimers();
    timer.stop();
    const n = S.boardSize;
    S.round = roundNum;
    S.lead = starter;
    S.turn = starter;
    S.turnCount = 1;
    S.phase = 'place';
    S.board = Array.from({ length: n }, () => new Array(n).fill(null));
    wallsForPreset(n, roundNum - 1).forEach(([r, c]) => { S.board[r][c] = '#'; });
    S.remaining = {};
    activeColorsFor(n).forEach((c) => { S.remaining[c.id] = 2; });
    S.selectedColor = 'A';
    S.placedThisTurn = [];
    S.turnQuota = 1; // 첫 턴은 1개!
    S.challenger = null;
    S.defender = null;
    S.proveColor = null;
    S.provePaths = {};
    S.proveActivePath = [];
    S.roundWinner = null;
    S.thinking = false;
    S.busy = false;
    S.lastNotice = `R${roundNum} 시작 · ${nameOf(starter)}님 선공! 첫 턴에는 말 1개를 놓으세요.`;
    paint();

    if (S.mode === 'ai' && S.turn === 'B') runAiTurn();
  }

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
    S.screen = 'play';
    S.wins = { A: 0, B: 0 };
    S.finalWinner = null;
    startRound(1, Math.random() < 0.5 ? 'A' : 'B');
  }

  function placeStone(p, r, c, colorId) {
    if (dead || S.phase !== 'place' || S.turn !== p || S.busy) return;
    if (S.board[r]?.[c] !== null) return;
    const avail = availableColorsForTurn();
    if (!avail.includes(colorId)) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.board[r][c] = colorId;
      S.remaining[colorId] = Math.max(0, (S.remaining[colorId] || 1) - 1);
      S.placedThisTurn.push({ r, c, color: colorId });
      const seq = actSync.nextSeq();
      sfx.tap();
      paint(false);
      sendAction({ t: 'place', r, c, color: colorId, seq });
      return;
    }

    S.board[r][c] = colorId;
    S.remaining[colorId] -= 1;
    S.placedThisTurn.push({ r, c, color: colorId });
    sfx.place();

    const nextAvail = availableColorsForTurn();
    if (S.placedThisTurn.length >= S.turnQuota || nextAvail.length === 0 || !findFirstEmpty()) {
      // 모든 공용 말이 소진되었으면 마지막 배치자가 증명 단계 진입!
      if (totalRemainingStones() === 0 || !findFirstEmpty()) {
        enterProveMode(other(p), p, '모든 공용 말이 배치되었습니다! 직전 배치자가 모든 색을 이어 증명하세요.');
        return;
      }
      // 다음 턴
      const next = other(p);
      S.turn = next;
      S.turnCount += 1;
      S.placedThisTurn = [];
      const remColors = activeColorsFor(S.boardSize).filter((x) => (S.remaining[x.id] || 0) > 0).length;
      S.turnQuota = Math.min(2, remColors);
      S.selectedColor = availableColorsForTurn()[0] || 'A';
      S.lastNotice = `${nameOf(next)}님 차례 · 서로 다른 색 말 ${S.turnQuota}개를 놓거나 [불가능 선언]을 하세요.`;
      paint();
      if (S.mode === 'ai' && S.turn === 'B') runAiTurn();
      return;
    }

    S.selectedColor = nextAvail[0];
    S.lastNotice = `${nameOf(p)}님: 다른 색 말 1개를 더 놓으세요 (${S.placedThisTurn.length}/${S.turnQuota}).`;
    paint();
  }

  function declareImpossible(challenger) {
    if (dead || S.phase !== 'place' || S.turn !== challenger || S.placedThisTurn.length > 0 || S.turnCount < 2) return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      sfx.point();
      paint(false);
      sendAction({ t: 'impossible', seq });
      return;
    }
    const defender = other(challenger);
    enterProveMode(challenger, defender, `🚨 ${nameOf(challenger)}님이 [불가능]을 선언했습니다! ${nameOf(defender)}님이 모든 색을 이어 증명해야 합니다.`);
  }

  function enterProveMode(challenger, defender, msg) {
    S.phase = 'prove';
    S.challenger = challenger;
    S.defender = defender;
    S.provePaths = {};
    S.proveActivePath = [];
    const singles = singlesOnBoard();
    S.proveColor = singles[0] || pairsOnBoard()[0] || null;
    S.lastNotice = msg;
    sfx.point();
    paint();

    if (S.mode === 'ai' && defender === 'B') {
      runAiProof();
    }
  }

  function occupiedByOtherProofPaths(excludeColor) {
    const set = new Set();
    Object.entries(S.provePaths).forEach(([cid, path]) => {
      if (cid === excludeColor) return;
      path.forEach(([r, c]) => set.add(keyOf(r, c)));
    });
    return set;
  }

  function handleProveTap(p, r, c) {
    if (dead || S.phase !== 'prove' || S.defender !== p || S.busy) return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      sendAction({ t: 'proveTap', r, c, color: S.proveColor, seq });
      paint(false);
      return;
    }

    // 1단계: 홀짝(1개만 놓인 색) 먼저 보드에 짝 맞추기
    const singles = singlesOnBoard();
    if (singles.length > 0) {
      const targetColor = singles.includes(S.proveColor) ? S.proveColor : singles[0];
      if (S.board[r][c] !== null) {
        toast('빈 칸에 남은 짝 말을 먼저 놓아 주세요', 1600);
        return;
      }
      S.board[r][c] = targetColor;
      S.remaining[targetColor] = Math.max(0, (S.remaining[targetColor] || 1) - 1);
      sfx.place();
      const remSingles = singlesOnBoard();
      S.proveColor = remSingles[0] || pairsOnBoard()[0] || null;
      S.lastNotice = remSingles.length
        ? `남은 홀짝(${remSingles.join(', ')})을 빈 칸에 마저 배치하세요.`
        : `모든 짝 배치 완료! 이제 각 색 쌍을 겹치지 않게 최소 ${minLen()}칸 이상으로 이으세요.`;
      paint();
      return;
    }

    // 2단계: 경로 그리기
    const cellVal = S.board[r][c];
    if (cellVal === '#') return;

    // 아무 색의 말 탭 시 해당 색 경로 새로 시작 (현재 경로가 비어있거나 색 변경 시)
    if (cellVal && cellVal !== S.proveColor && S.proveActivePath.length === 0) {
      S.proveColor = cellVal;
    }
    const cid = S.proveColor;
    if (!cid) return;

    const occ = occupiedByOtherProofPaths(cid);

    if (S.proveActivePath.length === 0) {
      if (cellVal !== cid) {
        toast(`[${cid}] 색 말에서 경로를 시작하세요`, 1500);
        return;
      }
      delete S.provePaths[cid];
      S.proveActivePath = [[r, c]];
      sfx.tap();
      paint();
      return;
    }

    const last = S.proveActivePath[S.proveActivePath.length - 1];
    // 직전 칸 다시 탭 → 한 칸 되돌리기
    if (last[0] === r && last[1] === c) {
      S.proveActivePath.pop();
      sfx.tap();
      paint();
      return;
    }
    if (Math.abs(last[0] - r) + Math.abs(last[1] - c) !== 1) {
      toast('상하좌우 인접한 칸만 이어갈 수 있습니다', 1400);
      return;
    }
    if (S.proveActivePath.some(([pr, pc]) => pr === r && pc === c)) return;
    if (occ.has(keyOf(r, c))) {
      toast('다른 색 경로와 겹칠 수 없습니다', 1500);
      return;
    }

    if (cellVal === cid) {
      // 반대쪽 말 도달!
      const candidate = [...S.proveActivePath, [r, c]];
      if (candidate.length < minLen()) {
        toast(`경로 길이는 말 포함 최소 ${minLen()}칸 이상이어야 합니다 (현재 ${candidate.length}칸)`, 2000);
        return;
      }
      S.provePaths[cid] = candidate;
      S.proveActivePath = [];
      sfx.point();

      // 모든 색 쌍이 연결되었는지 확인!
      const allPairs = pairsOnBoard();
      const allConnected = allPairs.every((id) => isValidPath(S.provePaths[id], id, S.board, S.boardSize, minLen(), occupiedByOtherProofPaths(id)));
      if (allConnected) {
        finishRound(S.defender, `✅ ${nameOf(S.defender)}님이 모든 색 쌍을 겹치지 않게 이어 증명에 성공했습니다!`);
        return;
      }
      const nextUnfinished = allPairs.find((id) => !S.provePaths[id]);
      if (nextUnfinished) S.proveColor = nextUnfinished;
      S.lastNotice = `[${cid}] 연결 완료! 남은 색(${allPairs.filter((id) => !S.provePaths[id]).join(', ')})을 계속 이으세요.`;
      paint();
      return;
    }

    if (cellVal !== null) {
      toast('다른 색 말을 지나갈 수 없습니다', 1500);
      return;
    }

    S.proveActivePath.push([r, c]);
    sfx.tap();
    paint();
  }

  function giveUpProof(p) {
    if (dead || S.phase !== 'prove' || S.defender !== p) return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      sendAction({ t: 'giveup', seq: actSync.nextSeq() });
      paint(false);
      return;
    }
    finishRound(S.challenger, `🚨 ${nameOf(S.defender)}님이 증명에 실패했습니다! [불가능]을 선언한 ${nameOf(S.challenger)}님 라운드 승리!`);
  }

  function finishRound(winner, msg) {
    if (S.phase === 'roundEnd' || S.screen === 'result') return;
    S.phase = 'roundEnd';
    S.roundWinner = winner;
    S.wins[winner] += 1;
    S.lastNotice = msg;
    timer.stop();

    if (S.wins[winner] >= S.targetWins) {
      finishMatch(winner);
      return;
    }
    if (winner === 'A' || S.mode === 'local') sfx.win();
    else sfx.lose();
    paint();
  }

  function nextRound() {
    if (dead || S.phase !== 'roundEnd') return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      sendAction({ t: 'next', seq: actSync.nextSeq() });
      paint(false);
      return;
    }
    // 직전 라운드 패자가 다음 선공!
    const nextStarter = other(S.roundWinner || 'A');
    startRound(S.round + 1, nextStarter);
  }

  async function runAiProof() {
    if (dead || S.phase !== 'prove' || S.defender !== 'B') return;
    S.thinking = true;
    paint();
    await wait(800);
    if (dead || S.phase !== 'prove') return;
    const res = solveColorLink(S.board, S.boardSize, minLen(), 9000);
    S.thinking = false;
    if (res.solvable && res.paths && res.boardWithPairs) {
      S.board = res.boardWithPairs;
      S.provePaths = res.paths;
      S.proveActivePath = [];
      finishRound('B', `✅ AI가 모든 색 쌍을 최소 ${minLen()}칸 이상으로 연결해 증명에 성공했습니다!`);
    } else {
      finishRound('A', '🚨 AI가 연결 경로를 찾지 못해 증명에 실패했습니다! 당신의 불가능 선언 성공!');
    }
  }

  async function runAiTurn() {
    if (dead || S.screen !== 'play' || S.phase !== 'place' || S.turn !== 'B') return;
    S.thinking = true;
    paint();
    await wait(580 + Math.random() * 350);
    if (dead || S.screen !== 'play' || S.turn !== 'B') return;

    // 4턴 이후 보드가 빡빡해졌으면 솔버로 불가능 여부 체크!
    if (S.placedThisTurn.length === 0 && S.turnCount >= 4) {
      const check = solveColorLink(S.board, S.boardSize, minLen(), 4500);
      if (!check.solvable) {
        S.thinking = false;
        declareImpossible('B');
        return;
      }
    }

    S.thinking = false;
    const avail = availableColorsForTurn();
    if (!avail.length) return;
    const cid = avail[Math.floor(Math.random() * avail.length)];

    // 빈 칸 후보 중 상대에게 까다로우면서도 본인은 이을 수 있는 칸 선택
    const empties = [];
    for (let r = 0; r < S.boardSize; r += 1) {
      for (let c = 0; c < S.boardSize; c += 1) {
        if (S.board[r][c] === null) empties.push([r, c]);
      }
    }
    if (!empties.length) return;

    // 같은 색의 첫 말이 이미 있으면 적당히 먼(>= minLen-1) 칸 우선
    let existing = null;
    for (let r = 0; r < S.boardSize; r += 1) {
      for (let c = 0; c < S.boardSize; c += 1) {
        if (S.board[r][c] === cid) existing = [r, c];
      }
    }
    let pick = empties[Math.floor(Math.random() * empties.length)];
    if (existing) {
      const far = empties.filter(([r, c]) => Math.abs(r - existing[0]) + Math.abs(c - existing[1]) >= minLen() - 1);
      if (far.length) pick = far[Math.floor(Math.random() * far.length)];
    } else if (S.persona === 'aggressive') {
      // 공격형은 중앙 요충지를 선점해 상대 경로를 압박
      empties.sort((a, b) => {
        const mid = (S.boardSize - 1) / 2;
        return (Math.abs(a[0] - mid) + Math.abs(a[1] - mid)) - (Math.abs(b[0] - mid) + Math.abs(b[1] - mid));
      });
      pick = empties[Math.floor(Math.random() * Math.min(4, empties.length))];
    }
    /* 기존 휴리스틱 선택(pick)을 최선 후보로, 난이도 계층이 잡음·실수율만 얹는다 */
    const farOk = (cell) => !existing || Math.abs(cell[0] - existing[0]) + Math.abs(cell[1] - existing[1]) >= minLen() - 1;
    pick = botPick(empties, (cell) => (cell === pick ? 10 : 0) + (farOk(cell) ? 3 : 0), { level: S.botLevel, persona: S.persona }) || pick;

    placeStone('B', pick[0], pick[1], cid);
    // 2개 놓는 턴이면 두 번째 말도 연속 배치
    if (!dead && S.screen === 'play' && S.phase === 'place' && S.turn === 'B') {
      runAiTurn();
    }
  }

  function finishMatch(w) {
    if (S.screen === 'result') return;
    S.finalWinner = w;
    S.screen = 'result';
    S.thinking = false;
    S.busy = false;
    clearTimers();
    timer.stop();

    const meta = { persona: S.persona, personaName: persona().name, boardSize: S.boardSize, targetWins: S.targetWins };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'colorlink',
        winner: w,
        scoreA: S.wins.A,
        scoreB: S.wins.B,
        names: { ...S.names },
        extra: { boardSize: S.boardSize },
      });
    } else {
      addMatch({
        gameId: 'colorlink',
        mode: S.mode,
        winner: w,
        scoreA: S.wins.A,
        scoreB: S.wins.B,
        names: { ...S.names },
        meta,
      });
    }
    if (w === 'A' || (S.mode === 'local' && w !== 'draw')) sfx.win();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     온라인 동기화 (완전 정보 전략 게임)
     ====================================================================== */
  function guestSnapshot() {
    return {
      gameId: 'colorlink',
      screen: S.screen,
      mode: 'online',
      boardSize: S.boardSize,
      targetWins: S.targetWins,
      round: S.round,
      wins: { ...S.wins },
      lead: S.lead,
      turn: S.turn,
      turnCount: S.turnCount,
      phase: S.phase,
      names: { ...S.names },
      board: S.board.map((r) => r.slice()),
      remaining: { ...S.remaining },
      placedThisTurn: S.placedThisTurn.slice(),
      turnQuota: S.turnQuota,
      challenger: S.challenger,
      defender: S.defender,
      proveColor: S.proveColor,
      provePaths: JSON.parse(JSON.stringify(S.provePaths)),
      proveActivePath: S.proveActivePath.slice(),
      roundWinner: S.roundWinner,
      lastNotice: S.lastNotice,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      busy: !!S.busy,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'colorlink') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';

    Object.assign(S, {
      screen: snap.screen,
      boardSize: snap.boardSize || 6,
      targetWins: snap.targetWins || 2,
      round: snap.round || 1,
      wins: snap.wins || { A: 0, B: 0 },
      lead: snap.lead || 'A',
      turn: snap.turn || 'A',
      turnCount: snap.turnCount || 1,
      phase: snap.phase || 'place',
      names: snap.names || S.names,
      board: snap.board || S.board,
      remaining: snap.remaining || S.remaining,
      placedThisTurn: snap.placedThisTurn || [],
      turnQuota: snap.turnQuota || 1,
      challenger: snap.challenger || null,
      defender: snap.defender || null,
      proveColor: snap.proveColor || null,
      provePaths: snap.provePaths || {},
      proveActivePath: snap.proveActivePath || [],
      roundWinner: snap.roundWinner || null,
      lastNotice: snap.lastNotice || '',
      finalWinner: snap.finalWinner || null,
      timerSec: snap.timerSec || 0,
      busy: !!snap.busy,
    });
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 실행할 수 없습니다 — 화면이 갱신되었습니다', 2200);
    }
    const avail = availableColorsForTurn();
    if (!avail.includes(S.selectedColor) && avail.length) S.selectedColor = avail[0];

    if (snap.screen === 'play' && snap.round === 1 && snap.turnCount === 1) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'colorlink',
        winner: snap.finalWinner,
        scoreA: S.wins.A,
        scoreB: S.wins.B,
        names: S.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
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
        <div class="k">COLOR LINK</div>
        <h1>컬러 링크${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function setupRows() {
    const st = loadState();
    return [
      { k: '대전 방식', v: S.mode === 'ai' ? `AI 대전 · ${persona().name}` : `돌려쓰기 (${st.players.p1} vs ${st.players.p2})` },
      { k: '보드 · 최소 경로', v: `${S.boardSize}×${S.boardSize} (${S.boardSize === 7 ? '7색 14말 · 최소 5칸' : '6색 12말 · 최소 4칸'})` },
      { k: '승리 조건 · 제한시간', v: `먼저 ${S.targetWins}승 · ${S.timerSec > 0 ? `${S.timerSec}초` : '무제한'}` },
    ].map((r) => `<div class="ms-row"><span>${r.k}</span><b>${esc(r.v)}</b></div>`).join('');
  }

  function renderSetup() {
    shell(`
      ${head('경기 설정')}
      <section class="setup">
        <div class="setup-intro">
          <div class="k">NON-OVERLAPPING PATH STRATEGY</div>
          <h2>모든 색을 겹치지 않게 이어라 — 막혔다면 [불가능 선언]</h2>
          <p>첫 턴 말 1개, 이후 서로 다른 색 말 2개씩 공용 말을 놓습니다. 모든 색 쌍이 최소 길이 이상으로 겹치지 않게 이어질 수 없다고 판단되면 <b>불가능을 선언</b>해 상대에게 증명을 요구하세요.</p>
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
      body: `<div id="cl-opt-body"></div>`,
      foot: `<button class="btn btn-gold btn-block" data-act="done" type="button">적용</button>`,
    });
    setupApi = api;
    const host = api.body.querySelector('#cl-opt-body');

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
          <div class="opt-group">
            <label>AI 난이도</label>
            <div class="seg">
              ${BOT_LEVELS.map((l) => `<button type="button" data-botlevel="${l.id}" class="${S.botLevel === l.id ? 'is-active' : ''}" title="${esc(l.desc)}">${l.icon} ${esc(l.label)}</button>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="opt-group">
          <label>보드 크기 · 최소 경로</label>
          <div class="seg">
            ${BOARD_OPTS.map((sz) => `<button type="button" data-osz="${sz}" class="${S.boardSize === sz ? 'is-active' : ''}">${sz}×${sz} (최소 ${sz === 7 ? 5 : 4}칸)</button>`).join('')}
          </div>
        </div>
        <div class="opt-group">
          <label>승리 조건</label>
          <div class="seg">
            ${TARGET_WIN_OPTS.map((w) => `<button type="button" data-ow="${w}" class="${S.targetWins === w ? 'is-active' : ''}">먼저 ${w}승 (${w === 2 ? '3판' : '5판'})</button>`).join('')}
          </div>
        </div>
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
      if (mBtn) { sfx.tap(); if (mBtn.dataset.omode === 'online') { api.close(); ctx.go('#/online?game=colorlink'); return; } S.mode = 'ai'; draw(); return; }
      const pBtn = e.target.closest('[data-op]');
      if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.op; setPref('lastPersona', S.persona); draw(); return; }
      const lBtn = e.target.closest('[data-botlevel]');
      if (lBtn) { sfx.tap(); S.botLevel = botLevelById(lBtn.dataset.botlevel).id; setPref('lastBotLevel', S.botLevel); setMatchPrefs('colorlink', { botLevel: S.botLevel }); draw(); return; }
      const sBtn = e.target.closest('[data-osz]');
      if (sBtn) { sfx.tap(); S.boardSize = Number(sBtn.dataset.osz) === 7 ? 7 : 6; setMatchPrefs('colorlink', { size: S.boardSize }); draw(); return; }
      const wBtn = e.target.closest('[data-ow]');
      if (wBtn) { sfx.tap(); S.targetWins = Number(wBtn.dataset.ow) === 3 ? 3 : 2; setMatchPrefs('colorlink', { wins: S.targetWins }); draw(); return; }
      const tBtn = e.target.closest('[data-ot]');
      if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.ot) || 0; setMatchPrefs('colorlink', { timer: S.timerSec }); draw(); }
    });

    api.foot.querySelector('[data-act="done"]').addEventListener('click', () => {
      sfx.tap();
      api.close();
      setupApi = null;
      paint();
    });
    draw();
  }

  function renderBoardSvgOverlay() {
    const n = S.boardSize;
    const lines = [];
    const drawPath = (cid, pts, active = false) => {
      if (!pts || pts.length < 2) return;
      const col = (COLOR_BY_ID[cid] && COLOR_BY_ID[cid].hex) || '#7fc4db';
      const d = pts.map(([r, c], idx) => {
        const x = (c + 0.5) * (100 / n);
        const y = (r + 0.5) * (100 / n);
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
      }).join(' ');
      lines.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="${active ? 4.2 : 3.4}" stroke-linecap="round" stroke-linejoin="round" opacity="${active ? 0.95 : 0.82}" ${active ? 'stroke-dasharray="4 2"' : ''}/>`);
    };
    Object.entries(S.provePaths).forEach(([cid, pts]) => drawPath(cid, pts, false));
    if (S.proveActivePath.length >= 2 && S.proveColor) {
      drawPath(S.proveColor, S.proveActivePath, true);
    }
    if (!lines.length) return '';
    return `<svg class="cl-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines.join('')}</svg>`;
  }

  function renderGame() {
    const n = S.boardSize;
    const canAct = canActNow();
    const avail = availableColorsForTurn();
    const canDeclare = S.phase === 'place' && canAct && S.turnCount >= 2 && S.placedThisTurn.length === 0;
    const pathCellColor = Object.create(null);
    Object.entries(S.provePaths).forEach(([cid, pts]) => pts.forEach(([r, c]) => { pathCellColor[keyOf(r, c)] = cid; }));
    if (S.proveColor) S.proveActivePath.forEach(([r, c]) => { pathCellColor[keyOf(r, c)] = S.proveColor; });

    let cells = '';
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        const v = S.board[r][c];
        const pCol = pathCellColor[keyOf(r, c)];
        const isWall = v === '#';
        const colObj = v && !isWall ? COLOR_BY_ID[v] : null;
        const pObj = pCol ? COLOR_BY_ID[pCol] : null;
        cells += `<button type="button" class="cl-cell ${isWall ? 'is-wall' : ''} ${colObj ? 'has-stone' : ''}"
          data-rc="${r},${c}" aria-label="${r + 1}행 ${c + 1}열${colObj ? ` ${colObj.id}` : (isWall ? ' 벽' : '')}"
          style="${pObj ? `--cl-tint:${pObj.hex}` : ''}"
          ${isWall || S.phase === 'roundEnd' ? 'disabled' : ''}>
          ${colObj ? `<span class="cl-stone" style="background:${colObj.hex}">${colObj.id}</span>` : (isWall ? '<span class="cl-wall-x">■</span>' : '')}
        </button>`;
      }
    }

    let footerHtml = '';
    if (S.phase === 'place') {
      footerHtml = `
        <section class="cl-palette">
          <div class="cl-pal-head">
            <span>공용 말 선택 (이번 턴 ${S.placedThisTurn.length}/${S.turnQuota}개 배치)</span>
            <span class="cl-min-tag">최소 ${minLen()}칸 연결</span>
          </div>
          <div class="cl-chips">
            ${activeColorsFor(n).map((c) => {
              const left = S.remaining[c.id] || 0;
              const ok = avail.includes(c.id);
              const act = ok && S.selectedColor === c.id;
              return `<button type="button" class="cl-chip ${act ? 'is-active' : ''}" data-color="${c.id}" style="--cc:${c.hex}" ${!canAct || !ok ? 'disabled' : ''}>
                <i>${c.id}</i><span>×${left}</span>
              </button>`;
            }).join('')}
          </div>
          <button type="button" class="btn ${canDeclare ? 'btn-gold' : 'btn-ghost'} btn-block cl-imp-btn" data-act="impossible" ${canDeclare ? '' : 'disabled'}>
            🚨 불가능 선언 (상대에게 증명 요구)
          </button>
        </section>
      `;
    } else if (S.phase === 'prove') {
      const singles = singlesOnBoard();
      const allPairs = pairsOnBoard();
      footerHtml = `
        <section class="cl-prove-panel">
          <div class="cl-pal-head">
            <span>🔍 증명 모드 · 방어자: <b>${esc(nameOf(S.defender))}</b></span>
            <span class="cl-min-tag">최소 ${minLen()}칸</span>
          </div>
          ${singles.length ? `
            <p class="cl-prove-tip">먼저 보드에 1개만 놓인 색(<b>${singles.join(', ')}</b>)의 짝을 빈 칸에 배치하세요.</p>
          ` : `
            <div class="cl-chips">
              ${allPairs.map((cid) => {
                const c = COLOR_BY_ID[cid];
                const done = !!S.provePaths[cid];
                const act = S.proveColor === cid;
                return `<button type="button" class="cl-chip ${act ? 'is-active' : ''} ${done ? 'is-done' : ''}" data-pcolor="${cid}" style="--cc:${c.hex}" ${canAct ? '' : 'disabled'}>
                  <i>${cid}</i><span>${done ? '✓' : `${minLen()}+`}</span>
                </button>`;
              }).join('')}
            </div>
            <p class="cl-prove-tip">색을 고른 뒤 한쪽 끝말부터 상하좌우로 탭해 반대쪽 말까지 이으세요.</p>
          `}
          <div class="cl-prove-acts">
            <button type="button" class="btn btn-ghost btn-sm" data-act="clear-path" ${canAct ? '' : 'disabled'}>현재 경로 지우기</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="giveup" ${canAct ? '' : 'disabled'}>증명 포기</button>
          </div>
        </section>
      `;
    } else if (S.phase === 'roundEnd') {
      footerHtml = `
        <div class="cl-round-end">
          <b>${esc(nameOf(S.roundWinner))}님 R${S.round} 승리!</b>
          <button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1})</button>
        </div>
      `;
    }

    shell(`
      ${head(`R${S.round} · ${S.targetWins}선승`)}
      ${online ? onlineBanner(room) : ''}
      ${S.phase === 'roundEnd'
        ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 라운드로 진행하세요' })
        : canAct
          ? turnBannerHTML({ state: 'mine', label: S.phase === 'prove' ? '내 차례 · 증명' : '내 차례', detail: S.phase === 'prove' ? '모든 색 쌍을 겹치지 않게 이어 증명하세요' : `색 말 ${S.turnQuota - S.placedThisTurn.length}개 배치 또는 불가능 선언` })
          : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.phase === 'prove' ? S.defender : S.turn)}님 진행 중…` })}
      ${timerHTML()}

      <div class="cl-hud">
        <div class="cl-pl ${S.turn === 'A' && S.phase === 'place' ? 'is-active' : ''}">
          <span>${esc(nameOf('A'))}</span>
          <b>${S.wins.A}<i>/${S.targetWins}승</i></b>
        </div>
        <div class="cl-mid">
          <span>${S.phase === 'prove' ? 'PROOF' : `T${S.turnCount}`}</span>
          <b>남은 말 ${totalRemainingStones()}</b>
        </div>
        <div class="cl-pl is-r ${S.turn === 'B' && S.phase === 'place' ? 'is-active' : ''}">
          <span>${esc(nameOf('B'))}</span>
          <b>${S.wins.B}<i>/${S.targetWins}승</i></b>
        </div>
      </div>

      ${S.lastNotice ? `<div class="cl-notice ${S.phase === 'prove' ? 'is-prove' : ''}">${esc(S.lastNotice)}</div>` : ''}

      <section class="cl-board-wrap">
        <div class="cl-grid" style="--cl-n:${n}">
          ${cells}
          ${renderBoardSvgOverlay()}
        </div>
      </section>

      ${footerHtml}
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const isMeWin = online ? w === seat : (S.mode === 'ai' ? w === 'A' : w !== 'draw');
    const title = (online || S.mode === 'ai') ? (isMeWin ? '최종 승리!' : '패배') : `${nameOf(w)} 최종 승리!`;

    shell(`
      ${head('경기 결과')}
      <section class="result-card ${isMeWin ? 'is-win' : 'is-lose'}">
        <div class="res-k">${S.targetWins}선승 결승 완료</div>
        <h2 class="res-title">${esc(title)}</h2>
        <p class="res-sub">${esc(S.lastNotice)}</p>
        <div class="dp-res-scores">
          <div><span>${esc(nameOf('A'))}</span><b>${S.wins.A}승</b></div>
          <div><span>${esc(nameOf('B'))}</span><b>${S.wins.B}승</b></div>
        </div>
        <div class="res-actions">
          ${online
            ? `<button class="btn btn-gold btn-block btn-lg" data-act="room" type="button">대기실로 돌아가기</button>`
            : `<button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 겨루기</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
               <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>`}
        </div>
      </section>
    `);
  }

  /* ======================================================================
     이벤트 위임
     ====================================================================== */
  function onClick(e) {
    const cBtn = e.target.closest('[data-color]');
    if (cBtn && !cBtn.disabled && canActNow() && S.phase === 'place') {
      sfx.tap();
      S.selectedColor = cBtn.dataset.color;
      paint(false);
      return;
    }
    const pcBtn = e.target.closest('[data-pcolor]');
    if (pcBtn && !pcBtn.disabled && canActNow() && S.phase === 'prove') {
      sfx.tap();
      S.proveColor = pcBtn.dataset.pcolor;
      S.proveActivePath = [];
      paint(false);
      return;
    }
    const cellBtn = e.target.closest('[data-rc]');
    if (cellBtn && !cellBtn.disabled && canActNow()) {
      const [r, c] = cellBtn.dataset.rc.split(',').map(Number);
      if (S.phase === 'place') placeStone(S.turn, r, c, S.selectedColor);
      else if (S.phase === 'prove') handleProveTap(S.defender, r, c);
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'back') { sfx.tap(); if (online) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
    if (act === 'rules') { sfx.tap(); openRules('colorlink'); return; }
    if (act === 'options') { sfx.tap(); openOptions(); return; }
    if (act === 'start' || act === 'rematch') { sfx.tap(); newMatch(); return; }
    if (act === 'setup') { sfx.tap(); S.screen = 'setup'; paint(); return; }
    if (act === 'lobby') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'impossible') { declareImpossible(S.turn); return; }
    if (act === 'clear-path') {
      if (!canActNow() || S.phase !== 'prove') return;
      if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'clearPath', color: S.proveColor, seq: actSync.nextSeq() }); paint(false); return; }
      sfx.tap();
      if (S.proveColor) delete S.provePaths[S.proveColor];
      S.proveActivePath = [];
      paint();
      return;
    }
    if (act === 'giveup') { giveUpProof(S.defender); return; }
    if (act === 'next-round') { sfx.tap(); nextRound(); }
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
        if (a.t === 'place') placeStone('B', Number(a.r), Number(a.c), a.color);
        else if (a.t === 'impossible') declareImpossible('B');
        else if (a.t === 'proveTap') {
          if (a.color) S.proveColor = a.color;
          handleProveTap('B', Number(a.r), Number(a.c));
        } else if (a.t === 'clearPath') {
          if (a.color) delete S.provePaths[a.color];
          S.proveActivePath = [];
          paint();
        } else if (a.t === 'giveup') giveUpProof('B');
        else if (a.t === 'next') nextRound();
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        else if (!a.seq) return;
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
      window.removeEventListener('ma:modal', onModalEvent);
      if (setupApi) { try { setupApi.close(); } catch { /* noop */ } }
    },
  };
}
