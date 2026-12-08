/* ==========================================================================
   games/twelve.js — 십이장기 (Twelve Jangki)
   3×4 보드 · 왕(王)·장(將)·상(相)·자(子)/후(侯) · 포로 재사용 · 적진 입성 승리
   AI 대전(미니맥스) / 한 기기 돌려쓰기(커튼) / 온라인 실시간 대전
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { twelveCrest } from '../core/art.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';

const ROWS = 4;
const COLS = 3;
const MAX_MOVES = 80;
const TIMER_OPTIONS = [0, 15, 30, 60];

/* 말 메타: 한자 · 한글 · 기본 가치 */
const PIECE_INFO = {
  K: { hanja: '王', ko: '왕', val: 10000 },
  G: { hanja: '將', ko: '장', val: 380 },
  E: { hanja: '相', ko: '상', val: 320 },
  P: { hanja: '子', ko: '자', val: 180 },
  H: { hanja: '侯', ko: '후', val: 460 },
};

/* 기준 방향(전진 = -1, 즉 화면 위쪽을 바라볼 때) */
const BASE_DIRS = {
  K: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]],
  G: [[-1, 0], [1, 0], [0, -1], [0, 1]],
  E: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
  P: [[-1, 0]],
  H: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
};

/* 8방위 도트 위치 (상대/아군 뷰 기준) */
const DOT_GRID = [
  [-1, -1, 'nw'], [-1, 0, 'n'], [-1, 1, 'ne'],
  [0, -1, 'w'], [0, 1, 'e'],
  [1, -1, 'sw'], [1, 0, 's'], [1, 1, 'se'],
];

const AI_CFG = {
  cautious: { depth: 4, aggro: 1.0, noise: 6, topK: 1 },
  aggressive: { depth: 3, aggro: 1.35, noise: 12, topK: 2 },
  bluffer: { depth: 3, aggro: 1.15, noise: 38, topK: 3 },
};

const other = (p) => (p === 'A' ? 'B' : 'A');
const promoRow = (p) => (p === 'A' ? 0 : 3);
const fwdOf = (p) => (p === 'A' ? -1 : 1);

function createInitialBoard() {
  const b = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
  // B (위 진영, row 0~1)
  b[0][0] = { o: 'B', t: 'G' };
  b[0][1] = { o: 'B', t: 'K' };
  b[0][2] = { o: 'B', t: 'E' };
  b[1][1] = { o: 'B', t: 'P' };
  // A (아래 진영, row 2~3)
  b[2][1] = { o: 'A', t: 'P' };
  b[3][0] = { o: 'A', t: 'E' };
  b[3][1] = { o: 'A', t: 'K' };
  b[3][2] = { o: 'A', t: 'G' };
  return b;
}

function cloneBoard(b) {
  return b.map((row) => row.map((cell) => (cell ? { o: cell.o, t: cell.t } : null)));
}

function dirsFor(type, owner) {
  const f = fwdOf(owner); // A: -1, B: +1
  const base = BASE_DIRS[type] || [];
  return f === -1 ? base : base.map(([dr, dc]) => [-dr, -dc]);
}

function legalMovesFrom(board, r, c) {
  const cell = board[r][c];
  if (!cell) return [];
  const out = [];
  for (const [dr, dc] of dirsFor(cell.t, cell.o)) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
    const target = board[nr][nc];
    if (target && target.o === cell.o) continue;
    out.push([nr, nc]);
  }
  return out;
}

function legalDrops(board, owner) {
  const forbid = promoRow(owner);
  const out = [];
  for (let r = 0; r < ROWS; r += 1) {
    if (r === forbid) continue; // 상대 진영 직접 착수 금지
    for (let c = 0; c < COLS; c += 1) {
      if (!board[r][c]) out.push([r, c]);
    }
  }
  return out;
}

function allLegalActions(board, hands, owner) {
  const acts = [];
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const cell = board[r][c];
      if (!cell || cell.o !== owner) continue;
      for (const [nr, nc] of legalMovesFrom(board, r, c)) {
        acts.push({ kind: 'move', from: [r, c], to: [nr, nc] });
      }
    }
  }
  const unique = [...new Set(hands[owner])];
  if (unique.length) {
    const drops = legalDrops(board, owner);
    for (const type of unique) {
      for (const [r, c] of drops) {
        acts.push({ kind: 'drop', type, to: [r, c] });
      }
    }
  }
  return acts;
}

function applyActionPure(board, hands, owner, act) {
  const nb = cloneBoard(board);
  const nh = { A: hands.A.slice(), B: hands.B.slice() };
  let captured = null;
  let promoted = false;
  let pieceType = '';

  if (act.kind === 'move') {
    const [fr, fc] = act.from;
    const [tr, tc] = act.to;
    const moving = nb[fr][fc];
    const target = nb[tr][tc];
    pieceType = moving.t;
    nb[fr][fc] = null;
    if (target) {
      captured = target.t;
      if (target.t !== 'K') {
        nh[owner].push(target.t === 'H' ? 'P' : target.t);
      }
    }
    let nextType = moving.t;
    if (moving.t === 'P' && tr === promoRow(owner)) {
      nextType = 'H';
      promoted = true;
    }
    nb[tr][tc] = { o: owner, t: nextType };
  } else {
    const [tr, tc] = act.to;
    const idx = nh[owner].indexOf(act.type);
    if (idx >= 0) nh[owner].splice(idx, 1);
    pieceType = act.type;
    nb[tr][tc] = { o: owner, t: act.type };
  }
  return { board: nb, hands: nh, captured, promoted, pieceType };
}

function findKing(board, owner) {
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const cell = board[r][c];
      if (cell && cell.o === owner && cell.t === 'K') return [r, c];
    }
  }
  return null;
}

function boardSignature(board, hands, turn) {
  const bStr = board.map((row) => row.map((c) => (c ? `${c.o}${c.t}` : '..')).join('')).join('/');
  const hA = hands.A.slice().sort().join('');
  const hB = hands.B.slice().sort().join('');
  return `${turn}|${bStr}|${hA}|${hB}`;
}

/* ========================================================================
   AI 평가 및 알파-베타 탐색 (항상 'B' 기준 점수 반환)
   ======================================================================== */
function evaluate(board, hands, turn, aggro = 1.0) {
  const kA = findKing(board, 'A');
  const kB = findKing(board, 'B');
  if (!kA) return 90000;
  if (!kB) return -90000;
  // 현재 차례 플레이어의 왕이 이미 상대 진영에 있다면 즉시 승리
  if (turn === 'B' && kB[0] === promoRow('B')) return 85000;
  if (turn === 'A' && kA[0] === promoRow('A')) return -85000;

  let score = 0;
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const cell = board[r][c];
      if (!cell) continue;
      const base = PIECE_INFO[cell.t].val;
      const sign = cell.o === 'B' ? 1 : -1;
      // 전진 보너스
      const adv = cell.o === 'B' ? r : (3 - r);
      let pos = 0;
      if (cell.t === 'K') pos = adv * 38 * aggro + (c === 1 ? 14 : 0);
      else if (cell.t === 'P') pos = adv * 26 * aggro;
      else pos = adv * 14 + (c === 1 ? 12 : 0);
      score += sign * (base + pos);
    }
  }
  for (const t of hands.B) score += (PIECE_INFO[t].val * 0.88);
  for (const t of hands.A) score -= (PIECE_INFO[t].val * 0.88);

  // 적진 입성 직전 위협 가산
  if (kB[0] === promoRow('B')) score += 620 * aggro;
  if (kA[0] === promoRow('A')) score -= 620;
  return score;
}

function orderActions(board, actions) {
  return actions.slice().sort((a, b) => {
    const ta = a.kind === 'move' ? board[a.to[0]][a.to[1]] : null;
    const tb = b.kind === 'move' ? board[b.to[0]][b.to[1]] : null;
    const va = ta ? PIECE_INFO[ta.t].val : (a.kind === 'drop' ? 40 : 0);
    const vb = tb ? PIECE_INFO[tb.t].val : (b.kind === 'drop' ? 40 : 0);
    return vb - va;
  });
}

function minimax(board, hands, turn, depth, alpha, beta, aggro) {
  const kA = findKing(board, 'A');
  const kB = findKing(board, 'B');
  if (!kA) return 90000 + depth * 100;
  if (!kB) return -90000 - depth * 100;
  if (turn === 'B' && kB[0] === promoRow('B')) return 85000 + depth * 100;
  if (turn === 'A' && kA[0] === promoRow('A')) return -85000 - depth * 100;
  if (depth <= 0) return evaluate(board, hands, turn, aggro);

  const actions = orderActions(board, allLegalActions(board, hands, turn));
  if (!actions.length) return turn === 'B' ? -80000 : 80000;

  if (turn === 'B') {
    let best = -Infinity;
    for (const act of actions) {
      const next = applyActionPure(board, hands, 'B', act);
      const val = next.captured === 'K'
        ? 90000 + depth * 100
        : minimax(next.board, next.hands, 'A', depth - 1, alpha, beta, aggro);
      if (val > best) best = val;
      if (val > alpha) alpha = val;
      if (beta <= alpha) break;
    }
    return best;
  }
  let best = Infinity;
  for (const act of actions) {
    const next = applyActionPure(board, hands, 'A', act);
    const val = next.captured === 'K'
      ? -90000 - depth * 100
      : minimax(next.board, next.hands, 'B', depth - 1, alpha, beta, aggro);
    if (val < best) best = val;
    if (val < beta) beta = val;
    if (beta <= alpha) break;
  }
  return best;
}

function chooseAiAction(board, hands, personaId) {
  const cfg = AI_CFG[personaId] || AI_CFG.cautious;
  const actions = orderActions(board, allLegalActions(board, hands, 'B'));
  if (!actions.length) return null;

  const scored = actions.map((act) => {
    const next = applyActionPure(board, hands, 'B', act);
    let v;
    if (next.captured === 'K') {
      v = 99999;
    } else {
      v = minimax(next.board, next.hands, 'A', cfg.depth - 1, -Infinity, Infinity, cfg.aggro);
      v += (Math.random() - 0.5) * cfg.noise;
    }
    return { act, v };
  });

  scored.sort((a, b) => b.v - a.v);
  // 즉시 승/필승 수는 무조건 선택
  if (scored[0].v > 50000 || cfg.topK <= 1) return scored[0].act;
  // 치명적 패배를 피하는 선에서 상위 후보 중 선택
  const safe = scored.slice(0, cfg.topK).filter((x) => x.v >= scored[0].v - 140);
  return (safe.length ? safe[Math.floor(Math.random() * safe.length)] : scored[0]).act;
}

function coordLabel(r, c) {
  return `${['A', 'B', 'C'][c]}${4 - r}`;
}

export function mountTwelve(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const online = modeParam === 'online' && !!room;
  const mode = modeParam === 'local' ? 'local' : online ? 'online' : 'ai';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('twelve');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: prefs.timer != null && Number.isFinite(Number(prefs.timer)) ? Number(prefs.timer) : 30,
    names: { A: '', B: '' },
    board: createInitialBoard(),
    hands: { A: [], B: [] },
    turn: 'A',
    viewer: 'A',
    moves: 0,
    selected: null, // { kind: 'board', r, c } | { kind: 'hand', type }
    lastMove: null, // { from, to, drop, owner, piece, captured, promoted }
    kingDanger: null, // 'A' | 'B' (적진 입성 중인 왕 소유자)
    sigCounts: {},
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
    if (S.thinking) return '상대 수읽기 중';
    if (canActNow(S.viewer)) return S.mode === 'local' ? `${nameOf(S.viewer)} 차례` : '내 차례';
    return '상대 차례';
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
    if (dead || !needsHumanNow()) {
      syncTimer();
      return;
    }
    const acts = allLegalActions(S.board, S.hands, S.viewer);
    if (!acts.length) return;
    const pick = acts[Math.floor(Math.random() * acts.length)];
    toast('시간 초과 · 자동 착수', 2000);
    executeAction(S.viewer, pick);
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     게임 진행
     ====================================================================== */
  function feed(text, cls = '') {
    S.feed.push({ text, cls });
    if (S.feed.length > 50) S.feed.shift();
  }

  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('twelve', { timer: S.timerSec });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.board = createInitialBoard();
    S.hands = { A: [], B: [] };
    S.moves = 0;
    S.selected = null;
    S.lastMove = null;
    S.kingDanger = null;
    S.sigCounts = {};
    S.feed = [];
    S.busy = false;
    S.thinking = false;
    S.finalWinner = null;
    S.winReason = '';
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.viewer = online ? seat : (S.mode === 'local' ? S.turn : 'A');
    S.screen = 'play';

    const sig = boardSignature(S.board, S.hands, S.turn);
    S.sigCounts[sig] = 1;
    feed(`대국 시작 — ${nameOf(S.turn)} 선공`, 'hl');

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      (async () => {
        await showCurtain({
          name: nameOf(S.turn),
          tag: '첫 수 · 선공',
          text: '상대 <b>왕(王)</b>을 잡거나 내 왕이 적진에서 <b>한 턴</b> 버티면 승리합니다.',
          hint: '화면을 터치해 대국을 시작하세요',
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

  function validateAction(owner, act) {
    if (!act || S.turn !== owner || S.screen !== 'play') return false;
    if (act.kind === 'move') {
      if (!Array.isArray(act.from) || !Array.isArray(act.to)) return false;
      const [fr, fc] = act.from;
      const [tr, tc] = act.to;
      if (fr < 0 || fr >= ROWS || fc < 0 || fc >= COLS) return false;
      const cell = S.board[fr][fc];
      if (!cell || cell.o !== owner) return false;
      return legalMovesFrom(S.board, fr, fc).some(([r, c]) => r === tr && c === tc);
    }
    if (act.kind === 'drop') {
      if (!Array.isArray(act.to) || !S.hands[owner].includes(act.type)) return false;
      const [tr, tc] = act.to;
      if (tr === promoRow(owner) || tr < 0 || tr >= ROWS || tc < 0 || tc >= COLS) return false;
      return !S.board[tr][tc];
    }
    return false;
  }

  async function executeAction(owner, act) {
    if (dead || S.screen !== 'play' || S.busy) return;
    if (!validateAction(owner, act)) return;

    if (online && !isHost) {
      if (owner !== seat || actSync.isLocked()) return;
      // 낙관적 기물 이동/놓기 선반영 + 순번 잠금
      const res = applyActionPure(S.board, S.hands, owner, act);
      S.board = res.board;
      S.hands = res.hands;
      S.moves += 1;
      S.selected = null;
      S.turn = other(owner);
      const seq = actSync.nextSeq();
      sfx.place();
      sendAction({ t: 'act', d: act, seq });
      paint(false);
      return;
    }

    timer.stop();
    const res = applyActionPure(S.board, S.hands, owner, act);
    S.board = res.board;
    S.hands = res.hands;
    S.moves += 1;
    S.selected = null;
    S.lastMove = {
      from: act.kind === 'move' ? act.from : null,
      to: act.to,
      drop: act.kind === 'drop',
      owner,
      piece: res.pieceType,
      captured: res.captured,
      promoted: res.promoted,
    };

    const pName = PIECE_INFO[res.pieceType]?.ko || '';
    const dst = coordLabel(act.to[0], act.to[1]);
    if (act.kind === 'drop') {
      feed(`${nameOf(owner)}: 포로 ${pName} → ${dst} 착수`, 'hl');
      sfx.place();
    } else if (res.captured) {
      const capName = PIECE_INFO[res.captured]?.ko || '';
      feed(`${nameOf(owner)}: ${pName} → ${dst} (${capName} 포획!${res.promoted ? ' · 후 승급' : ''})`, 'green');
      sfx.capture ? sfx.capture() : sfx.point();
    } else if (res.promoted) {
      feed(`${nameOf(owner)}: 자 → ${dst} (후로 승급!)`, 'green');
      sfx.promote ? sfx.promote() : sfx.point();
    } else {
      feed(`${nameOf(owner)}: ${pName} ${coordLabel(act.from[0], act.from[1])} → ${dst}`, '');
      sfx.place();
    }

    // 1. 왕 포획 즉시 승리
    if (res.captured === 'K') {
      endGame(owner, '상대 왕(王) 포획');
      return;
    }

    // 다음 턴 전환
    const next = other(owner);
    S.turn = next;

    // 2. 다음 차례 플레이어의 왕이 이미 상대 진영에 있다면 (1턴 버티기 성공!) 즉시 승리
    const nextKing = findKing(S.board, next);
    if (nextKing && nextKing[0] === promoRow(next)) {
      sfx.promote ? sfx.promote() : sfx.win();
      endGame(next, '왕(王) 적진 입성 · 1턴 생존');
      return;
    }

    // 현재 이동한 쪽의 왕이 상대 진영에 진입했는지 표시
    const movedKing = findKing(S.board, owner);
    S.kingDanger = movedKing && movedKing[0] === promoRow(owner) ? owner : null;
    if (S.kingDanger) {
      feed(`⚠ ${nameOf(owner)}의 왕이 적진에 입성! 다음 수에 잡지 못하면 패배`, 'red');
      if (!res.captured && !res.promoted && sfx.promote) sfx.promote();
    }

    // 3. 동일 국면 3회 반복 또는 최대 수 도달 무승부
    const sig = boardSignature(S.board, S.hands, S.turn);
    S.sigCounts[sig] = (S.sigCounts[sig] || 0) + 1;
    if (S.sigCounts[sig] >= 3) {
      endGame('draw', '동일 국면 3회 반복(무승부)');
      return;
    }
    if (S.moves >= MAX_MOVES) {
      endGame('draw', `${MAX_MOVES}수 도달(무승부)`);
      return;
    }

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      await wait(420);
      if (dead) return;
      await showCurtain({
        name: nameOf(next),
        tag: `${S.moves + 1}수 · 차례 교대`,
        text: S.kingDanger
          ? `⚠ 상대 왕이 적진에 들어왔습니다!<br><b>이번 수에 잡지 못하면 패배</b>합니다.`
          : '보드가 내 시점으로 회전합니다.<br>기물을 이동하거나 포로를 내려놓으세요.',
        hint: '화면을 터치해 보드를 확인하세요',
      });
      if (dead) return;
      S.viewer = next;
      S.busy = false;
      paint();
      return;
    }

    paint();
    if (S.mode === 'ai' && next === 'B') aiTurn();
  }

  async function aiTurn() {
    if (dead || S.screen !== 'play' || S.mode !== 'ai' || S.turn !== 'B') return;
    S.thinking = true;
    paint();
    await wait(520 + Math.random() * 480);
    if (dead || S.screen !== 'play' || S.turn !== 'B') return;
    const act = chooseAiAction(S.board, S.hands, S.persona);
    S.thinking = false;
    if (!act) {
      endGame('A', '상대 이동 불가');
      return;
    }
    executeAction('B', act);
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
        gameId: 'twelve',
        winner,
        scoreA,
        scoreB,
        names: { ...S.names },
        extra: { moves: S.moves, reason },
      });
    } else {
      addMatch({
        gameId: 'twelve',
        mode: S.mode,
        winner,
        scoreA,
        scoreB,
        names: { ...S.names },
        meta: {
          persona: S.persona,
          personaName: S.mode === 'ai' ? persona().name : '돌려쓰기',
          moves: S.moves,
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
      gameId: 'twelve',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      board: cloneBoard(S.board),
      hands: { A: S.hands.A.slice(), B: S.hands.B.slice() },
      turn: S.turn,
      moves: S.moves,
      lastMove: S.lastMove,
      kingDanger: S.kingDanger,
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
    if (snap.gameId && snap.gameId !== 'twelve') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const prevMoves = S.moves;
    Object.assign(S, snap);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.moves !== prevMoves) S.selected = null;
    if (snap.screen === 'play' && snap.moves === 0 && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      const scoreA = snap.finalWinner === 'A' ? 1 : 0;
      const scoreB = snap.finalWinner === 'B' ? 1 : 0;
      recordOnlineMatchOnce(S, {
        gameId: 'twelve',
        winner: snap.finalWinner,
        scoreA,
        scoreB,
        names: snap.names,
        code: room.code,
        extra: { moves: snap.moves, reason: snap.winReason },
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 둘 수 없습니다 — 판이 갱신되었습니다', 2200);
    }
    paint(false);
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  function paint(publish = true) {
    if (dead) return;
    if (S.screen === 'wait') {
      renderConnecting(root, `${nameOf('A')}님과 연결 중`, '대국이 시작되면 보드가 열립니다');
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
        <div class="k">TWELVE JANGKI</div>
        <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 ---------- */
  function setupRows() {
    const st = loadState();
    const local = S.mode === 'local';
    return [
      ['대전 방식', local ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['승리 조건', '상대 왕 포획 · 적진 1턴 생존'],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('십이장기', '3×4 보드 · 2인')}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>12칸 위 한 수의 승부</h2>
          <p>왕·장·상·자 네 종류의 말로 겨루는 초압축 전략 보드.<br>잡은 상대 말은 <b>내 포로로 재사용</b>할 수 있습니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>핵심 2규칙</b> — ① 포로는 상대 진영(맨 위 3칸)에 바로 둘 수 없습니다.<br>
          ② 내 <b>왕(王)</b>이 상대 진영에 들어가 <b>한 턴</b>을 버티면 승리합니다.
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
    const p = matchPrefs('twelve');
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

      <div class="setup-block">
        <div class="lbl">매 턴 제한시간</div>
        <div class="seg seg-4">
          ${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
        </div>
        <p class="seg-note">시간이 끝나면 합법적인 수 중 하나로 자동 착수합니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 차례마다 커튼이 뜨며 보드가 회전합니다.`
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
      title: '십이장기 · 경기 설정',
      className: 'setup-sheet',
      body: sheetBodyHTML(),
      foot: `<button class="btn btn-ghost" data-sheet="quick" type="button">바로 시작</button>
             <button class="btn btn-gold" data-sheet="start" type="button">대국 시작</button>`,
    });
    setupApi = api;
    api.setOnClose(() => {
      if (setupApi === api) setupApi = null;
      if (!dead && S.screen === 'setup') paint();
    });

    api.body.addEventListener('click', (e) => {
      const modeEl = e.target.closest('[data-mode]');
      if (modeEl) {
        sfx.tap();
        if (modeEl.dataset.mode === 'online') {
          api.close();
          ctx.go('#/online?game=twelve');
          return;
        }
        S.mode = modeEl.dataset.mode === 'local' ? 'local' : 'ai';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const pEl = e.target.closest('[data-persona]');
      if (pEl) {
        sfx.tap();
        S.persona = pEl.dataset.persona;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const tEl = e.target.closest('[data-timer]');
      if (tEl) {
        sfx.tap();
        const v = Number(tEl.dataset.timer);
        S.timerSec = Number.isFinite(v) ? v : 30;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('twelve');
      S.timerSec = p.timer != null && Number.isFinite(Number(p.timer)) ? Number(p.timer) : 30;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newGame();
    });
  }

  /* ---------- 보드/기물 렌더 ---------- */
  function pieceDotsHTML(type, isMine) {
    // 내 말은 위(-1)가 전진, 상대 말은 아래(+1)가 전진
    const dirs = BASE_DIRS[type] || [];
    const active = new Set(dirs.map(([dr, dc]) => (isMine ? `${dr},${dc}` : `${-dr},${-dc}`)));
    return DOT_GRID.map(([dr, dc, pos]) => (
      active.has(`${dr},${dc}`) ? `<i class="tj-dot d-${pos}" aria-hidden="true"></i>` : ''
    )).join('');
  }

  function pieceHTML(cell, viewer) {
    const info = PIECE_INFO[cell.t];
    const isMine = cell.o === viewer;
    const isKing = cell.t === 'K';
    const isPromo = cell.t === 'H';
    return `<span class="tj-piece has-art ${isMine ? 'is-mine' : 'is-opp'} ${isKing ? 'is-king' : ''} ${isPromo ? 'is-promo' : ''}">
      ${twelveCrest(cell.t)}
      ${pieceDotsHTML(cell.t, isMine)}
      <span class="tj-hanja">${info.hanja}</span>
      <span class="tj-ko">${info.ko}</span>
    </span>`;
  }

  function currentTargets() {
    const v = S.viewer;
    if (!canActNow(v) || !S.selected) return new Set();
    if (S.selected.kind === 'board') {
      return new Set(legalMovesFrom(S.board, S.selected.r, S.selected.c).map(([r, c]) => `${r},${c}`));
    }
    if (S.selected.kind === 'hand') {
      return new Set(legalDrops(S.board, v).map(([r, c]) => `${r},${c}`));
    }
    return new Set();
  }

  function handTrayHTML(owner, viewer) {
    const isMine = owner === viewer;
    const list = S.hands[owner] || [];
    const counts = {};
    list.forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
    const types = Object.keys(counts);
    const activeTurn = S.turn === owner;
    const canTap = isMine && canActNow(viewer);

    return `<div class="tj-tray ${isMine ? 'mine' : 'opp'} ${activeTurn ? 'is-turn' : ''}">
      <div class="tj-tray-head">
        <span class="tj-tray-name">${esc(nameOf(owner))}${activeTurn ? '<span class="sb-leader">차례</span>' : ''}</span>
        <span class="tj-tray-cap">포로 ${list.length}</span>
      </div>
      <div class="tj-tray-items">
        ${types.length
          ? types.map((t) => {
            const info = PIECE_INFO[t];
            const sel = isMine && S.selected && S.selected.kind === 'hand' && S.selected.type === t;
            return `<button class="tj-cap-btn ${isMine ? 'is-mine' : 'is-opp'} ${sel ? 'is-sel' : ''}"
              type="button" ${canTap ? `data-hand="${t}"` : 'disabled'}
              aria-label="포로 ${info.ko} ${counts[t]}개">
              <span class="tj-cap-h">${info.hanja}</span>
              <span class="tj-cap-k">${info.ko}</span>
              ${counts[t] > 1 ? `<span class="tj-cap-n">×${counts[t]}</span>` : ''}
            </button>`;
          }).join('')
          : '<span class="tj-tray-empty">잡은 말이 없습니다</span>'}
      </div>
    </div>`;
  }

  function boardHTML(viewer) {
    const targets = currentTargets();
    const flipView = viewer === 'B';
    const rowOrder = flipView ? [3, 2, 1, 0] : [0, 1, 2, 3];
    const colOrder = flipView ? [2, 1, 0] : [0, 1, 2];
    const lm = S.lastMove;

    const cells = [];
    for (const r of rowOrder) {
      const zone = r === promoRow(viewer) ? 'z-opp' : r === promoRow(other(viewer)) ? 'z-mine' : 'z-mid';
      for (const c of colOrder) {
        const cell = S.board[r][c];
        const key = `${r},${c}`;
        const isSel = S.selected && S.selected.kind === 'board' && S.selected.r === r && S.selected.c === c;
        const isTarget = targets.has(key);
        const isCapture = isTarget && !!cell;
        const isLastFrom = lm && lm.from && lm.from[0] === r && lm.from[1] === c;
        const isLastTo = lm && lm.to && lm.to[0] === r && lm.to[1] === c;
        const isKingAlert = S.kingDanger && cell && cell.t === 'K' && cell.o === S.kingDanger;

        const cls = [
          'tj-cell',
          zone,
          isSel ? 'is-sel' : '',
          isTarget ? (isCapture ? 'is-capture' : 'is-target') : '',
          isLastFrom ? 'is-last-from' : '',
          isLastTo ? 'is-last-to' : '',
          isKingAlert ? 'is-king-alert' : '',
        ].filter(Boolean).join(' ');

        cells.push(`<button class="${cls}" type="button" data-cell="${r},${c}" aria-label="${coordLabel(r, c)}">
          ${cell ? pieceHTML(cell, viewer) : ''}
          ${isTarget && !isCapture ? '<span class="tj-move-dot" aria-hidden="true"></span>' : ''}
        </button>`);
      }
    }

    return `<div class="tj-board-wrap">
      <div class="tj-zone-bar top">상대 진영 · 입성 목표 (포로 착수 불가)</div>
      <div class="tj-board">${cells.join('')}</div>
      <div class="tj-zone-bar bot">내 진영</div>
    </div>`;
  }

  function statusHintHTML(viewer) {
    if (S.kingDanger) {
      const mine = S.kingDanger === viewer;
      return `<div class="hint ${mine ? 'win' : 'lose'}">
        <span class="h-ico">👑</span>
        <span>${mine
          ? '<b>내 왕이 적진에 입성!</b> 다음 상대 수에 잡히지 않으면 승리합니다.'
          : '<b>상대 왕이 내 진영에 입성!</b> 이번 수에 잡지 못하면 패배합니다.'}</span>
      </div>`;
    }
    if (S.thinking) {
      return `<div class="hint"><span class="h-ico">…</span><span>상대가 다음 수를 읽고 있습니다</span></div>`;
    }
    if (canActNow(viewer)) {
      if (S.selected && S.selected.kind === 'hand') {
        const info = PIECE_INFO[S.selected.type];
        return `<div class="hint gold"><span class="h-ico">${info.hanja}</span><span><b>포로 ${info.ko}</b> 착수 — 빛나는 빈 칸을 선택하세요 (상대 진영 제외)</span></div>`;
      }
      if (S.selected && S.selected.kind === 'board') {
        const cell = S.board[S.selected.r][S.selected.c];
        const info = cell ? PIECE_INFO[cell.t] : null;
        return `<div class="hint gold"><span class="h-ico">${info ? info.hanja : '♟'}</span><span><b>${info ? info.ko : ''}</b> 선택됨 — 이동할 칸을 누르세요</span></div>`;
      }
      return `<div class="hint gold"><span class="h-ico">♟</span><span><b>${esc(nameOf(viewer))}</b> 차례 — 내 기물을 움직이거나 포로를 내려놓으세요.</span></div>`;
    }
    return `<div class="hint"><span class="h-ico">…</span><span>${esc(nameOf(S.turn))}님의 수를 기다리는 중입니다</span></div>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-7).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기보가 여기에 쌓입니다</div>'}</div>`;
  }

  function renderGame() {
    const v = S.viewer;
    const opp = other(v);
    const tb = canActNow(v)
      ? turnBannerHTML({ state: 'mine', detail: '내 기물을 이동하거나 포로를 놓으세요' })
      : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 수를 고르는 중…` });
    shell(`
      ${head('십이장기', `${S.moves}수`)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      <div class="tj-wrap">
        ${handTrayHTML(opp, v)}
        ${boardHTML(v)}
        ${handTrayHTML(v, v)}
        ${statusHintHTML(v)}
        ${feedHTML()}
        ${online ? '' : `<div class="rs-actions" style="margin-top:4px">
          <button class="btn btn-ghost btn-sm" data-act="restart" type="button">${icons.refresh} 처음부터</button>
        </div>`}
      </div>
    `);
  }

  /* ---------- 결과 ---------- */
  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    const myWin = online ? w === seat : w === 'A';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : myWin ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && !myWin) ? 'lose' : 'win';
    const sub = w === 'draw'
      ? `${S.winReason || '무승부'} · 총 ${S.moves}수`
      : `${nameOf(w)} 승리 — ${S.winReason} (${S.moves}수)`;

    shell(`
      ${head('대국 결과', `${S.moves}수`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 16 }).map((_, i) => `<i style="--dx:${(Math.random() * 260 - 130).toFixed(0)}px;--dy:${(120 + Math.random() * 190).toFixed(0)}px;animation-delay:${(i * 0.04).toFixed(2)}s;background:${['#d9b65f', '#f6e1a4', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>

        <div class="rs-score">
          <div class="rsp me"><span class="n">${w === 'A' ? 'WIN' : w === 'draw' ? '—' : 'LOSE'}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${w === 'B' ? 'WIN' : w === 'draw' ? '—' : 'LOSE'}</span><span class="l">${esc(nameOf('B'))}</span></div>
        </div>

        <div class="rs-recap">
          <div class="rc-head">기보 요약</div>
          <div class="rc-rows">
            ${S.feed.slice(-14).reverse().map((f) => `<div class="rc-row" style="grid-template-columns:1fr"><span class="rc-t">${esc(f.text)}</span></div>`).join('')}
          </div>
        </div>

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

  /* ======================================================================
     이벤트
     ====================================================================== */
  function onCellTap(r, c) {
    const v = S.viewer;
    if (!canActNow(v)) return;
    const cell = S.board[r][c];
    const targets = currentTargets();

    // 1. 이동/착수 대상 칸 클릭 → 실행
    if (S.selected && targets.has(`${r},${c}`)) {
      if (S.selected.kind === 'board') {
        executeAction(v, { kind: 'move', from: [S.selected.r, S.selected.c], to: [r, c] });
      } else {
        executeAction(v, { kind: 'drop', type: S.selected.type, to: [r, c] });
      }
      return;
    }

    // 2. 내 기물 클릭 → 선택/해제
    if (cell && cell.o === v) {
      if (S.selected && S.selected.kind === 'board' && S.selected.r === r && S.selected.c === c) {
        S.selected = null;
      } else {
        S.selected = { kind: 'board', r, c };
      }
      sfx.tap();
      paint();
      return;
    }

    // 3. 그 외 클릭 → 선택 해제
    if (S.selected) {
      S.selected = null;
      paint();
    }
  }

  function onHandTap(type) {
    const v = S.viewer;
    if (!canActNow(v)) return;
    if (!S.hands[v].includes(type)) return;
    if (S.selected && S.selected.kind === 'hand' && S.selected.type === type) {
      S.selected = null;
    } else {
      S.selected = { kind: 'hand', type };
    }
    sfx.tap();
    paint();
  }

  function confirmRestart() {
    if (S.screen === 'setup') return true;
    if (!S.confirmArmed) {
      S.confirmArmed = true;
      toast('한 번 더 누르면 대국을 초기화합니다', 1800);
      window.setTimeout(() => { S.confirmArmed = false; }, 2200);
      return false;
    }
    S.confirmArmed = false;
    return true;
  }

  function onClick(e) {
    const cellEl = e.target.closest('[data-cell]');
    if (cellEl) {
      const [r, c] = cellEl.dataset.cell.split(',').map(Number);
      onCellTap(r, c);
      return;
    }
    const handEl = e.target.closest('[data-hand]');
    if (handEl && !handEl.disabled) {
      onHandTap(handEl.dataset.hand);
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
    if (a === 'rules') { sfx.tap(); openRules('twelve'); return; }
    if (a === 'start') { sfx.tap(); if (online) return; newGame(); return; }
    if (a === 'options') {
      sfx.tap();
      if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
      openSetupSheet();
      return;
    }
    if (a === 'rematch') {
      sfx.tap();
      if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'rematch', seq: actSync.nextSeq() }); paint(false); return; }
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
        if (a.t === 'act' && S.turn === 'B') executeAction('B', a.d);
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newGame(); }
        else if (!a.seq) return;
        publishState(guestSnapshot());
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
