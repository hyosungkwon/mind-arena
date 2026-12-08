/* ==========================================================================
   games/mineforget.js — 망각의 지뢰 (MINE OF FORGETTING · 1:1 기억·추리 보드)
   · ROADMAP.md §7.3.1 ⑧ 사양 구현 (데스게임 S1·S2 대표 1:1)
   · 11×11 격자판 · 보물 3곳(중앙 · 좌상단 · 우하단, 발견 순 +10/+15/+20점)
   · 시작 전 각자 지뢰 15개 비공개 매설 (출발지 인접 및 보물 칸 제외, 겹침 가능)
   · 이동 시작 후 모든 지뢰는 숨겨짐(내 지뢰도 기억해야 함!)
   · 매 턴 8방향(상하좌우·대각선) 인접 1칸 이동 (상대 말 칸 불가)
   · 안전 칸: 주변 8칸 남은 지뢰 총수만큼 득점 (이미 득점된 칸 중복 불가)
   · 지뢰 피격: -5점 + 해당 칸 지뢰 제거 + 출발점 강제 복귀
   · 보물 3개 모두 발견 또는 지정 턴 종료 시 총점 승리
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

export const GRID_N = 11;
export const MINE_QUOTA = 15;
export const TREASURE_REWARDS = [10, 15, 20];
export const START_POS = { A: { r: 10, c: 0 }, B: { r: 0, c: 10 } };
export const TREASURES = [
  { id: 't0', r: 5, c: 5, label: '중앙' },
  { id: 't1', r: 0, c: 0, label: '좌상' },
  { id: 't2', r: 10, c: 10, label: '우하' },
];
const TURN_OPTS = [40, 60];
const TIMER_OPTS = [0, 20, 30, 45];
const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];

export function cellKey(r, c) { return `${r},${c}`; }
export function cellName(r, c) { return `${COLS[c]}${GRID_N - r}`; }
function inBounds(r, c) { return r >= 0 && r < GRID_N && c >= 0 && c < GRID_N; }

export function isTreasure(r, c) {
  return TREASURES.some((t) => t.r === r && t.c === c);
}

export function isForbiddenMine(r, c) {
  if (!inBounds(r, c)) return true;
  if (isTreasure(r, c)) return true;
  // 양쪽 출발지 및 인접 8칸 보호 구역
  if (Math.abs(r - START_POS.A.r) <= 1 && Math.abs(c - START_POS.A.c) <= 1) return true;
  if (Math.abs(r - START_POS.B.r) <= 1 && Math.abs(c - START_POS.B.c) <= 1) return true;
  return false;
}

export function autoPlantMines(personaId = 'cautious') {
  const pool = [];
  for (let r = 0; r < GRID_N; r += 1) {
    for (let c = 0; c < GRID_N; c += 1) {
      if (isForbiddenMine(r, c)) continue;
      let weight = 1;
      const dCenter = Math.max(Math.abs(r - 5), Math.abs(c - 5));
      const dStartA = Math.max(Math.abs(r - START_POS.A.r), Math.abs(c - START_POS.A.c));
      if (personaId === 'aggressive' && dStartA <= 4) weight = 4;
      else if (personaId === 'cautious' && dCenter <= 2) weight = 3;
      else if (personaId === 'bluffer' && (r === c || r + c === 10)) weight = 3;
      pool.push({ key: cellKey(r, c), score: Math.random() * weight });
    }
  }
  pool.sort((a, b) => b.score - a.score);
  return pool.slice(0, MINE_QUOTA).map((x) => x.key);
}

export function countAdjacentMines(r, c, minesA, minesB) {
  let cnt = 0;
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const k = cellKey(nr, nc);
      if (minesA.has(k)) cnt += 1;
      if (minesB.has(k)) cnt += 1;
    }
  }
  return cnt;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountMineForget(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('mineforget');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    maxTurns: Number(prefs.turns) === 60 ? 60 : 40,
    names: { A: '', B: '' },
    phase: 'plant', // 'plant' | 'move'
    viewer: 'A',
    turn: 'A',
    turnCount: 1,
    pos: { A: { ...START_POS.A }, B: { ...START_POS.B } },
    score: { A: 0, B: 0 },
    hits: { A: 0, B: 0 },
    plantDraft: new Set(),
    planted: { A: false, B: false },
    minesA: new Set(), // 호스트/로컬 전용 (진행 중 게스트 미전송)
    minesB: new Set(),
    aiOwnMines: new Set(),
    visited: {}, // cellKey -> { val: number, by: 'A'|'B' }
    treasuresFound: [], // [{ id, by, reward }]
    lastBoom: null, // { r, c, by, seq }
    boomSeq: 0,
    flashBoom: null,
    lastNotice: '',
    finalWinner: null,
    thinking: false,
    busy: false,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  let boomTimer = null;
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
    if (boomTimer) { clearTimeout(boomTimer); boomTimer = null; }
  }

  function triggerBoomFlash(b) {
    if (!b) return;
    S.flashBoom = b;
    if (boomTimer) clearTimeout(boomTimer);
    boomTimer = window.setTimeout(() => {
      boomTimer = null;
      if (dead) return;
      S.flashBoom = null;
      paint(false);
    }, 1700);
  }

  /* ---------- 제한시간 ---------- */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function canActNow(p) {
    if (S.screen !== 'play' || S.thinking || S.busy) return false;
    if (S.phase === 'plant') return !S.planted[p];
    if (S.phase === 'move') return S.turn === p;
    return false;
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
    if (S.thinking) return 'AI 이동 중';
    if (S.phase === 'plant') return `지뢰 ${MINE_QUOTA}개 매설`;
    return `${nameOf(S.turn)} 이동`;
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

  function validMovesFor(p) {
    const cur = S.pos[p];
    const op = S.pos[other(p)];
    const out = [];
    for (let dr = -1; dr <= 1; dr += 1) {
      for (let dc = -1; dc <= 1; dc += 1) {
        if (dr === 0 && dc === 0) continue;
        const nr = cur.r + dr;
        const nc = cur.c + dc;
        if (!inBounds(nr, nc)) continue;
        if (nr === op.r && nc === op.c) continue;
        out.push({ r: nr, c: nc });
      }
    }
    return out;
  }

  function onTimeout() {
    if (dead || !canActNow(S.viewer)) return;
    const p = S.viewer;
    if (S.phase === 'plant') {
      toast('시간 초과 · 지뢰 15개 자동 배치', 2000);
      confirmPlant(p, autoPlantMines('cautious'));
      return;
    }
    const moves = validMovesFor(p);
    if (!moves.length) return;
    const pick = moves[Math.floor(Math.random() * moves.length)];
    toast('시간 초과 · 자동 이동', 1800);
    doMove(p, pick.r, pick.c);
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

    S.screen = 'play';
    S.phase = 'plant';
    S.viewer = online ? seat : 'A';
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.turnCount = 1;
    S.pos = { A: { ...START_POS.A }, B: { ...START_POS.B } };
    S.score = { A: 0, B: 0 };
    S.hits = { A: 0, B: 0 };
    S.plantDraft = new Set();
    S.planted = { A: false, B: false };
    S.minesA = new Set();
    S.minesB = new Set();
    S.aiOwnMines = new Set();
    S.visited = {};
    S.treasuresFound = [];
    S.lastBoom = null;
    S.flashBoom = null;
    S.finalWinner = null;
    S.thinking = false;
    S.busy = false;
    S.lastNotice = `지뢰 ${MINE_QUOTA}개를 비공개 매설하세요. 경기 시작 후엔 내 지뢰도 보이지 않습니다!`;

    if (S.mode === 'ai') {
      const aiCells = autoPlantMines(S.persona);
      S.minesB = new Set(aiCells);
      S.aiOwnMines = new Set(aiCells);
      S.planted.B = true;
    }
    paint();
  }

  function validatePlant(cells) {
    if (!Array.isArray(cells) || cells.length !== MINE_QUOTA) return false;
    const uniq = new Set();
    for (const k of cells) {
      if (typeof k !== 'string') return false;
      const [r, c] = k.split(',').map(Number);
      if (isForbiddenMine(r, c)) return false;
      uniq.add(cellKey(r, c));
    }
    return uniq.size === MINE_QUOTA;
  }

  async function confirmPlant(p, cells) {
    if (dead || S.phase !== 'plant' || S.planted[p]) return;
    if (!validatePlant(cells)) {
      sfx.tap();
      toast(`안전 구역·보물 칸을 제외한 ${MINE_QUOTA}칸에 지뢰를 심어 주세요`, 2200);
      return;
    }

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.planted.B = true;
      S.plantDraft = new Set();
      S.busy = true;
      sfx.place();
      sendAction({ t: 'plant', cells, seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    if (p === 'A') S.minesA = new Set(cells);
    else S.minesB = new Set(cells);
    S.planted[p] = true;
    S.plantDraft = new Set();
    sfx.place();

    if (S.mode === 'local' && p === 'A' && !S.planted.B) {
      timer.stop();
      S.viewer = 'B';
      await showCurtain({
        name: nameOf('B'),
        tag: 'PLANT MINES',
        text: `<b>${esc(nameOf('A'))}</b>님이 지뢰 ${MINE_QUOTA}개를 매설했습니다.<br>화면을 넘겨 <b>${esc(nameOf('B'))}</b>님의 지뢰 ${MINE_QUOTA}개를 심으세요.`,
      });
      if (dead) return;
      paint();
      return;
    }

    if (S.planted.A && S.planted.B) {
      S.phase = 'move';
      S.turnCount = 1;
      S.lastNotice = `지뢰 30개 매설 완료! 이제 모든 지뢰가 숨겨집니다. ${nameOf(S.turn)}님 선공!`;
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = S.turn;
        await showCurtain({
          name: nameOf(S.turn),
          tag: 'START EXPLORE',
          text: `양쪽 지뢰 30개가 모두 숨겨졌습니다!<br>선공인 <b>${esc(nameOf(S.turn))}</b>님부터 탐색을 시작하세요.`,
        });
        if (dead) return;
      }
      sfx.point();
      paint();
      if (S.mode === 'ai' && S.turn === 'B') runAiTurn();
      return;
    }

    S.lastNotice = `${nameOf('B')}님의 지뢰 매설을 기다리는 중…`;
    paint();
  }

  async function doMove(p, r, c) {
    if (dead || S.screen !== 'play' || S.phase !== 'move' || S.turn !== p || S.busy) return;
    const legal = validMovesFor(p).some((m) => m.r === r && m.c === c);
    if (!legal) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.busy = true;
      sfx.tap();
      sendAction({ t: 'move', r, c, seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    const k = cellKey(r, c);
    const hitA = S.minesA.has(k);
    const hitB = S.minesB.has(k);

    if (hitA || hitB) {
      // 지뢰 피격! -5점, 해당 칸 지뢰 전부 제거, 출발점 복귀
      S.minesA.delete(k);
      S.minesB.delete(k);
      S.aiOwnMines.delete(k);
      S.score[p] -= 5;
      S.hits[p] += 1;
      S.pos[p] = { ...START_POS[p] };
      S.boomSeq += 1;
      const boom = { r, c, by: p, seq: S.boomSeq };
      S.lastBoom = boom;
      S.lastNotice = `💥 ${nameOf(p)}님이 ${cellName(r, c)} 지뢰를 밟았습니다! (-5점 · 출발점 복귀)`;
      sfx.lose();
      triggerBoomFlash(boom);
    } else {
      // 안전 칸 이동
      S.pos[p] = { r, c };
      const tObj = TREASURES.find((t) => t.r === r && t.c === c);
      const alreadyFound = tObj && S.treasuresFound.some((f) => f.id === tObj.id);
      let gained = 0;
      let extraMsg = '';

      if (tObj && !alreadyFound) {
        const reward = TREASURE_REWARDS[S.treasuresFound.length] || 20;
        S.treasuresFound.push({ id: tObj.id, by: p, reward });
        S.score[p] += reward;
        gained += reward;
        extraMsg = ` 💎 보물 발견 (+${reward}점)!`;
        sfx.win();
      } else {
        sfx.place();
      }

      const adj = countAdjacentMines(r, c, S.minesA, S.minesB);
      if (!S.visited[k]) {
        S.visited[k] = { val: adj, by: p };
        S.score[p] += adj;
        gained += adj;
      }
      S.lastNotice = `${nameOf(p)} → ${cellName(r, c)} (주변 지뢰 ${adj}개 · ${gained > 0 ? `+${gained}점` : '기방문 +0'})${extraMsg}`;

      // 보물 3개 모두 발견 시 즉시 종료!
      if (S.treasuresFound.length >= TREASURES.length) {
        finishMatch(`💎 보물 3개가 모두 발견되었습니다! 최종 점수로 승패를 가립니다.`);
        return;
      }
    }

    if (S.turnCount >= S.maxTurns) {
      finishMatch(`${S.maxTurns}턴 탐색 종료! 최종 점수로 승패를 가립니다.`);
      return;
    }

    const next = other(p);
    S.turn = next;
    S.turnCount += 1;
    S.busy = false;
    if (S.mode === 'local') S.viewer = next;
    paint();

    if (S.mode === 'ai' && next === 'B') {
      runAiTurn();
    }
  }

  async function runAiTurn() {
    if (dead || S.screen !== 'play' || S.phase !== 'move' || S.turn !== 'B') return;
    S.thinking = true;
    paint();
    await wait(520 + Math.random() * 350);
    if (dead || S.screen !== 'play' || S.turn !== 'B') return;
    S.thinking = false;

    const moves = validMovesFor('B');
    if (!moves.length) return;
    const unfoundTreasures = TREASURES.filter((t) => !S.treasuresFound.some((f) => f.id === t.id));
    const forgetRate = S.persona === 'bluffer' ? 0.06 : 0;

    const scored = moves.map((m) => {
      const k = cellKey(m.r, m.c);
      let sc = 0;
      // 내 지뢰 회피 (망각 확률 반영)
      if (S.aiOwnMines.has(k) && Math.random() >= forgetRate) sc -= 80;
      // 미발견 보물 최우선 접근
      const tHit = unfoundTreasures.find((t) => t.r === m.r && t.c === m.c);
      if (tHit) sc += 50;
      else if (unfoundTreasures.length) {
        const minDist = Math.min(...unfoundTreasures.map((t) => Math.max(Math.abs(t.r - m.r), Math.abs(t.c - m.c))));
        sc += (12 - minDist) * (S.persona === 'aggressive' ? 2.4 : 1.6);
      }
      // 미방문 칸 보너스 (안전하게 점수 캐기)
      if (!S.visited[k]) sc += 6;
      else sc -= 3;
      // 주변에 이미 알려진 높은 숫자 인접 칸은 지뢰 확률 경계 (신중형)
      if (S.persona === 'cautious') {
        let hotNeighbors = 0;
        for (let dr = -1; dr <= 1; dr += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            const v = S.visited[cellKey(m.r + dr, m.c + dc)];
            if (v && v.val >= 3) hotNeighbors += 1;
          }
        }
        sc -= hotNeighbors * 2.5;
      }
      sc += Math.random() * 2.5;
      return { m, sc };
    });
    scored.sort((a, b) => b.sc - a.sc);
    doMove('B', scored[0].m.r, scored[0].m.c);
  }

  function finishMatch(reason) {
    if (S.screen === 'result') return;
    const w = S.score.A > S.score.B ? 'A' : (S.score.B > S.score.A ? 'B' : 'draw');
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
      hits: { ...S.hits },
      treasures: S.treasuresFound.length,
    };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'mineforget',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { turns: S.turnCount, hits: { ...S.hits } },
      });
    } else {
      addMatch({
        gameId: 'mineforget',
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
     온라인 마스킹 스냅샷 (진행 중 minesA / minesB 절대 전송 금지!)
     ====================================================================== */
  function guestSnapshot() {
    const reveal = S.screen === 'result';
    return {
      gameId: 'mineforget',
      screen: S.screen,
      mode: 'online',
      maxTurns: S.maxTurns,
      phase: S.phase,
      turn: S.turn,
      turnCount: S.turnCount,
      names: { ...S.names },
      pos: { A: { ...S.pos.A }, B: { ...S.pos.B } },
      score: { ...S.score },
      hits: { ...S.hits },
      planted: { ...S.planted },
      visited: { ...S.visited },
      treasuresFound: S.treasuresFound.slice(),
      lastBoom: S.lastBoom ? { ...S.lastBoom } : null,
      lastNotice: S.lastNotice,
      reveal,
      minesA: reveal ? Array.from(S.minesA) : null,
      minesB: reveal ? Array.from(S.minesB) : null,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'mineforget') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasResult = S.screen === 'result';
    const prevBoomSeq = S.boomSeq;

    S.screen = snap.screen;
    S.maxTurns = snap.maxTurns || 40;
    S.phase = snap.phase || 'plant';
    S.turn = snap.turn || 'A';
    S.turnCount = snap.turnCount || 1;
    S.names = snap.names || S.names;
    S.pos = snap.pos || S.pos;
    S.score = snap.score || S.score;
    S.hits = snap.hits || S.hits;
    S.planted = snap.planted || S.planted;
    S.visited = snap.visited || {};
    S.treasuresFound = snap.treasuresFound || [];
    S.lastNotice = snap.lastNotice || '';
    S.finalWinner = snap.finalWinner || null;
    S.timerSec = snap.timerSec || 0;
    S.viewer = 'B';
    S.busy = false;

    if (snap.lastBoom && snap.lastBoom.seq && snap.lastBoom.seq !== prevBoomSeq) {
      S.boomSeq = snap.lastBoom.seq;
      S.lastBoom = snap.lastBoom;
      sfx.lose();
      triggerBoomFlash(snap.lastBoom);
    }
    if (snap.reveal) {
      S.minesA = new Set(snap.minesA || []);
      S.minesB = new Set(snap.minesB || []);
    } else {
      S.minesA = new Set();
      S.minesB = new Set();
    }

    if (snap.screen === 'play' && snap.phase === 'plant' && !snap.planted.B) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'mineforget',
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
        <div class="k">MINE OF FORGETTING</div>
        <h1>망각의 지뢰${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function setupRows() {
    const st = loadState();
    return [
      { k: '대전 방식', v: S.mode === 'ai' ? `AI 대전 · ${persona().name}` : `돌려쓰기 (${st.players.p1} vs ${st.players.p2})` },
      { k: '탐색 턴 상한', v: `${S.maxTurns}턴 (또는 보물 3개 모두 발견 시 종료)` },
      { k: '매 턴 제한시간', v: S.timerSec > 0 ? `${S.timerSec}초` : '무제한' },
    ].map((r) => `<div class="ms-row"><span>${r.k}</span><b>${esc(r.v)}</b></div>`).join('');
  }

  function renderSetup() {
    shell(`
      ${head('경기 설정')}
      <section class="setup">
        <div class="setup-intro">
          <div class="k">11×11 MEMORY MINESWEEPER</div>
          <h2>내가 심은 지뢰를 기억하고, 보물을 쟁취하라</h2>
          <p>각자 <b>지뢰 15개</b>를 숨긴 뒤 시작하면 <b>내 지뢰도 모두 숨겨집니다.</b> 8방향으로 이동해 주변 지뢰 수만큼 득점하고 보물 3곳(+10/+15/+20점)을 선점하세요. 지뢰를 밟으면 <b>-5점 + 출발점 복귀</b>!</p>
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
      body: `<div id="mf-opt-body"></div>`,
      foot: `<button class="btn btn-gold btn-block" data-act="done" type="button">적용</button>`,
    });
    setupApi = api;
    const host = api.body.querySelector('#mf-opt-body');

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
          <label>탐색 턴 상한</label>
          <div class="seg">
            ${TURN_OPTS.map((n) => `<button type="button" data-oturn="${n}" class="${S.maxTurns === n ? 'is-active' : ''}">${n}턴 (${n === 40 ? '빠름' : '정통'})</button>`).join('')}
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
      if (mBtn) { sfx.tap(); if (mBtn.dataset.omode === 'online') { api.close(); ctx.go('#/online?game=mineforget'); return; } S.mode = 'ai'; draw(); return; }
      const pBtn = e.target.closest('[data-op]');
      if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.op; setPref('lastPersona', S.persona); draw(); return; }
      const nBtn = e.target.closest('[data-oturn]');
      if (nBtn) { sfx.tap(); S.maxTurns = Number(nBtn.dataset.oturn) === 60 ? 60 : 40; setMatchPrefs('mineforget', { turns: S.maxTurns }); draw(); return; }
      const tBtn = e.target.closest('[data-ot]');
      if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.ot) || 0; setMatchPrefs('mineforget', { timer: S.timerSec }); draw(); }
    });

    api.foot.querySelector('[data-act="done"]').addEventListener('click', () => {
      sfx.tap();
      api.close();
      setupApi = null;
      paint();
    });
    draw();
  }

  function renderBoard({ revealMines = false } = {}) {
    const me = S.viewer;
    const isPlant = !revealMines && S.phase === 'plant';
    const canPlant = isPlant && canActNow(me);
    const canMove = !revealMines && S.phase === 'move' && canActNow(me);
    const legalSet = new Set(canMove ? validMovesFor(S.turn).map((m) => cellKey(m.r, m.c)) : []);
    const foundIds = new Set(S.treasuresFound.map((f) => f.id));

    let html = '';
    for (let r = 0; r < GRID_N; r += 1) {
      for (let c = 0; c < GRID_N; c += 1) {
        const k = cellKey(r, c);
        const tObj = TREASURES.find((t) => t.r === r && t.c === c);
        const tOpen = tObj && !foundIds.has(tObj.id);
        const isSafe = isForbiddenMine(r, c) && !tObj;
        const isPlantedDraft = isPlant && S.plantDraft.has(k);
        const isLegal = legalSet.has(k);
        const hasA = !isPlant && S.pos.A.r === r && S.pos.A.c === c;
        const hasB = !isPlant && S.pos.B.r === r && S.pos.B.c === c;
        const vis = !isPlant ? S.visited[k] : null;
        const isBoom = S.flashBoom && S.flashBoom.r === r && S.flashBoom.c === c;
        const revMine = revealMines && (S.minesA.has(k) || S.minesB.has(k));

        let inner = '';
        if (hasA) inner = `<span class="mf-pc a ${S.turn === 'A' ? 'is-turn' : ''}">A</span>`;
        else if (hasB) inner = `<span class="mf-pc b ${S.turn === 'B' ? 'is-turn' : ''}">B</span>`;
        else if (isBoom) inner = '<span class="mf-ico">💥</span>';
        else if (isPlantedDraft) inner = '<span class="mf-ico">💣</span>';
        else if (revMine) inner = `<span class="mf-ico">${S.minesA.has(k) && S.minesB.has(k) ? '💥' : '💣'}</span>`;
        else if (tOpen) inner = '<span class="mf-ico">💎</span>';
        else if (vis) inner = `<span class="mf-num">${vis.val}</span>`;
        else if (isPlant && r === START_POS.A.r && c === START_POS.A.c) inner = '<span class="mf-st a">A</span>';
        else if (isPlant && r === START_POS.B.r && c === START_POS.B.c) inner = '<span class="mf-st b">B</span>';

        const cls = [
          'mf-cell',
          isSafe && isPlant ? 'is-safe' : '',
          tOpen ? 'is-treasure' : '',
          isPlantedDraft ? 'is-planted' : '',
          isLegal ? 'is-legal' : '',
          vis ? 'is-vis' : '',
          isBoom ? 'is-boom' : '',
          revMine ? 'is-revmine' : '',
        ].filter(Boolean).join(' ');

        const clickable = (canPlant && !isForbiddenMine(r, c)) || isLegal;
        html += `<button type="button" class="${cls}" data-cell="${r},${c}" aria-label="${cellName(r, c)}" ${clickable ? '' : 'tabindex="-1"'}>${inner}</button>`;
      }
    }
    return `<div class="mf-grid">${html}</div>`;
  }

  function renderGame() {
    const me = S.viewer;
    const nextReward = TREASURE_REWARDS[S.treasuresFound.length] || 0;
    const remTreasures = TREASURES.length - S.treasuresFound.length;

    shell(`
      ${head(S.phase === 'plant' ? '지뢰 매설' : `T${S.turnCount}/${S.maxTurns}`)}
      ${online ? onlineBanner(room) : ''}
      ${S.phase === 'plant'
        ? (canActNow(S.viewer)
          ? turnBannerHTML({ state: 'mine', label: '지뢰 매설', detail: '지뢰 15개를 심고 매설을 확정하세요' })
          : turnBannerHTML({ state: 'wait', label: '매설 완료', detail: '상대의 지뢰 매설을 기다리는 중…' }))
        : canActNow(S.viewer)
          ? turnBannerHTML({ state: 'mine', detail: '주변 8방향 중 1칸을 선택해 이동하세요' })
          : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 이동하는 중…` })}
      ${timerHTML()}

      <div class="mf-hud">
        <div class="mf-pl a ${S.phase === 'move' && S.turn === 'A' ? 'is-active' : ''}">
          <span><b>A</b> ${esc(nameOf('A'))}</span>
          <strong>${S.score.A}<i>점</i></strong>
        </div>
        <div class="mf-mid">
          <span>💎 보물 ${remTreasures}/3</span>
          <b>${S.phase === 'plant' ? '매설 중' : `다음 +${nextReward}`}</b>
        </div>
        <div class="mf-pl b ${S.phase === 'move' && S.turn === 'B' ? 'is-active' : ''}">
          <span><b>B</b> ${esc(nameOf('B'))}</span>
          <strong>${S.score.B}<i>점</i></strong>
        </div>
      </div>

      ${S.lastNotice ? `<div class="mf-notice ${S.flashBoom ? 'is-hit' : ''}">${esc(S.lastNotice)}</div>` : ''}

      <section class="mf-board-wrap">
        ${renderBoard({ revealMines: false })}
      </section>

      ${S.phase === 'plant' ? `
        <section class="mf-plant-bar">
          <div class="mf-pb-top">
            <span>내 지뢰 배치: <b>${S.plantDraft.size}/${MINE_QUOTA}</b></span>
            <div class="mf-pb-btns">
              <button type="button" class="btn btn-ghost btn-sm" data-act="clear-plant" ${!canActNow(me) ? 'disabled' : ''}>비우기</button>
              <button type="button" class="btn btn-ghost btn-sm" data-act="auto-plant" ${!canActNow(me) ? 'disabled' : ''}>🎲 자동 배치</button>
            </div>
          </div>
          <button type="button" class="btn btn-gold btn-block" data-act="confirm-plant"
            ${!canActNow(me) || S.plantDraft.size !== MINE_QUOTA ? 'disabled' : ''}>
            ${S.planted[me] ? '상대 매설 대기 중…' : `지뢰 ${MINE_QUOTA}개 확정 · 숨기기`}
          </button>
        </section>
      ` : `
        <div class="mf-legend">
          <span>🟦 이동 가능 (8방향)</span>
          <span>💎 보물 (+10/+15/+20)</span>
          <span>💥 지뢰 (-5 · 복귀)</span>
        </div>
      `}
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const isMeWin = online ? w === seat : (S.mode === 'ai' ? w === 'A' : w !== 'draw');
    const title = w === 'draw'
      ? '무승부'
      : (online || S.mode === 'ai')
        ? (isMeWin ? '탐색 승리!' : '패배')
        : `${nameOf(w)} 승리!`;

    shell(`
      ${head('경기 결과')}
      <section class="result-card ${w === 'draw' ? 'is-draw' : (isMeWin ? 'is-win' : 'is-lose')}">
        <div class="res-k">${S.turnCount}턴 · 보물 ${S.treasuresFound.length}/3 발견 · 남은 지뢰 공개</div>
        <h2 class="res-title">${esc(title)}</h2>
        <p class="res-sub">${esc(S.lastNotice)}</p>

        <div class="dp-res-scores">
          <div><span>${esc(nameOf('A'))}</span><b>${S.score.A}점</b><small>💥 피격 ${S.hits.A}회</small></div>
          <div><span>${esc(nameOf('B'))}</span><b>${S.score.B}점</b><small>💥 피격 ${S.hits.B}회</small></div>
        </div>

        <div class="mf-board-wrap is-reveal-wrap">
          ${renderBoard({ revealMines: true })}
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
    const cBtn = e.target.closest('[data-cell]');
    if (cBtn) {
      const [r, c] = cBtn.dataset.cell.split(',').map(Number);
      if (S.phase === 'plant' && canActNow(S.viewer)) {
        if (isForbiddenMine(r, c)) {
          sfx.tap();
          toast('출발지 주변과 보물 칸에는 지뢰를 놓을 수 없습니다', 1600);
          return;
        }
        const k = cellKey(r, c);
        sfx.tap();
        if (S.plantDraft.has(k)) S.plantDraft.delete(k);
        else if (S.plantDraft.size < MINE_QUOTA) S.plantDraft.add(k);
        else toast(`지뢰는 최대 ${MINE_QUOTA}개까지 배치합니다`, 1500);
        paint(false);
        return;
      }
      if (S.phase === 'move' && canActNow(S.viewer)) {
        doMove(S.turn, r, c);
        return;
      }
    }

    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'back') { sfx.tap(); if (online) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
    if (act === 'rules') { sfx.tap(); openRules('mineforget'); return; }
    if (act === 'options') { sfx.tap(); openOptions(); return; }
    if (act === 'start' || act === 'rematch') { sfx.tap(); newMatch(); return; }
    if (act === 'setup') { sfx.tap(); S.screen = 'setup'; paint(); return; }
    if (act === 'lobby') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'auto-plant') {
      if (!canActNow(S.viewer) || S.phase !== 'plant') return;
      sfx.flip();
      S.plantDraft = new Set(autoPlantMines('cautious'));
      paint(false);
      return;
    }
    if (act === 'clear-plant') {
      if (!canActNow(S.viewer) || S.phase !== 'plant') return;
      sfx.tap();
      S.plantDraft = new Set();
      paint(false);
      return;
    }
    if (act === 'confirm-plant') {
      confirmPlant(S.viewer, Array.from(S.plantDraft));
    }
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
        if (a.t === 'plant') confirmPlant('B', a.cells);
        else if (a.t === 'move') doMove('B', Number(a.r), Number(a.c));
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        publishState(guestSnapshot());
        flushPublish();
      }));
      newMatch();
    } else {
      S.screen = 'wait';
      S.viewer = 'B';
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
