/* ==========================================================================
   games/quattro.js — 콰트로 (QUATTRO · 2~4인 4목 전략 보드게임)
   · 2~4인 가변 지원 (자유 4목 7×7 · 중력 4목 7×6)
   · AI 대전(1인 + AI 1~3명) / 한 기기 돌려쓰기(커튼) / 온라인 2~4인 실시간(+ 빈 좌석 AI 채우기)
   · 4색 색약 친화 기물(골드 ● · 시안 ▲ · 바이올렛 ■ · 코랄 ◆)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { quattroGem } from '../core/art.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const TIMER_OPTIONS = [0, 15, 30, 60];
const SEAT_COUNTS = [2, 3, 4];

const SEAT_META = {
  A: { cls: 'qt-a', sym: '●', label: '골드', bot: 'AI 알파' },
  B: { cls: 'qt-b', sym: '▲', label: '시안', bot: 'AI 베타' },
  C: { cls: 'qt-c', sym: '■', label: '바이올렛', bot: 'AI 감마' },
  D: { cls: 'qt-d', sym: '◆', label: '코랄', bot: 'AI 델타' },
};

const DIRS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

function dimsOf(boardMode) {
  return boardMode === 'gravity' ? { rows: 6, cols: 7 } : { rows: 7, cols: 7 };
}

function createBoard(rows, cols) {
  return Array.from({ length: rows }, () => Array(cols).fill(''));
}

function inBounds(r, c, rows, cols) {
  return r >= 0 && r < rows && c >= 0 && c < cols;
}

/** 중력 모드일 때 해당 열의 가장 낮은 빈 행을 반환, 가득 찼으면 -1 */
function dropRow(board, col) {
  for (let r = board.length - 1; r >= 0; r -= 1) {
    if (!board[r][col]) return r;
  }
  return -1;
}

/** (r, c)에 돌을 놓았을 때 4목 완성 좌표 목록을 반환 (없으면 null) */
function findWinLine(board, r, c, seat) {
  const rows = board.length;
  const cols = board[0].length;
  for (const [dr, dc] of DIRS) {
    const line = [[r, c]];
    for (let step = 1; step < 4; step += 1) {
      const nr = r + dr * step;
      const nc = c + dc * step;
      if (inBounds(nr, nc, rows, cols) && board[nr][nc] === seat) line.push([nr, nc]);
      else break;
    }
    for (let step = 1; step < 4; step += 1) {
      const nr = r - dr * step;
      const nc = c - dc * step;
      if (inBounds(nr, nc, rows, cols) && board[nr][nc] === seat) line.unshift([nr, nc]);
      else break;
    }
    if (line.length >= 4) return line;
  }
  return null;
}

function isBoardFull(board) {
  for (let r = 0; r < board.length; r += 1) {
    for (let c = 0; c < board[r].length; c += 1) {
      if (!board[r][c]) return false;
    }
  }
  return true;
}

function legalMoves(board, boardMode) {
  const rows = board.length;
  const cols = board[0].length;
  const moves = [];
  if (boardMode === 'gravity') {
    for (let c = 0; c < cols; c += 1) {
      const r = dropRow(board, c);
      if (r >= 0) moves.push({ r, c });
    }
    return moves;
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (!board[r][c]) moves.push({ r, c });
    }
  }
  return moves;
}

/* ---------- AI 휴리스틱 ---------- */
function countLinePotential(board, r, c, seat) {
  const rows = board.length;
  const cols = board[0].length;
  let score = 0;
  let openThrees = 0;
  for (const [dr, dc] of DIRS) {
    // (r, c)를 포함하는 길이 4 윈도우 4개 검사
    for (let shift = -3; shift <= 0; shift += 1) {
      let own = 0;
      let blocked = false;
      for (let k = 0; k < 4; k += 1) {
        const nr = r + dr * (shift + k);
        const nc = c + dc * (shift + k);
        if (!inBounds(nr, nc, rows, cols)) { blocked = true; break; }
        const v = (nr === r && nc === c) ? seat : board[nr][nc];
        if (v === seat) own += 1;
        else if (v) { blocked = true; break; }
      }
      if (blocked) continue;
      if (own === 4) score += 10000;
      else if (own === 3) { score += 46; openThrees += 1; }
      else if (own === 2) score += 11;
      else if (own === 1) score += 2;
    }
  }
  if (openThrees >= 2) score += 85; // 양수(포크) 보너스
  return score;
}

function chooseAiMove(board, boardMode, aiSeat, seatOrder, personaId) {
  const moves = legalMoves(board, boardMode);
  if (!moves.length) return null;

  const rows = board.length;
  const cols = board[0].length;
  const midR = (rows - 1) / 2;
  const midC = (cols - 1) / 2;

  // 1) 즉시 4목 승리 수
  for (const m of moves) {
    board[m.r][m.c] = aiSeat;
    const win = findWinLine(board, m.r, m.c, aiSeat);
    board[m.r][m.c] = '';
    if (win) return m;
  }

  // 2) 상대 즉시 승리 저지 (다음 차례 상대 우선)
  const myIdx = seatOrder.indexOf(aiSeat);
  const oppOrder = [];
  for (let i = 1; i < seatOrder.length; i += 1) {
    oppOrder.push(seatOrder[(myIdx + i) % seatOrder.length]);
  }
  for (const opp of oppOrder) {
    for (const m of moves) {
      board[m.r][m.c] = opp;
      const oppWin = findWinLine(board, m.r, m.c, opp);
      board[m.r][m.c] = '';
      if (oppWin) return m;
    }
  }

  // 3) 자유 4목 첫 수: 중앙 근처
  const filled = board.flat().filter(Boolean).length;
  if (filled === 0) {
    const cr = Math.floor(rows / 2);
    const cc = Math.floor(cols / 2);
    if (boardMode === 'gravity') return { r: rows - 1, c: cc };
    return { r: cr, c: cc };
  }

  const atkWeight = personaId === 'aggressive' ? 1.25 : personaId === 'cautious' ? 0.92 : 1.05;
  const defWeight = personaId === 'cautious' ? 1.28 : personaId === 'aggressive' ? 0.88 : 1.0;
  const noiseMax = personaId === 'bluffer' ? 14 : 4;

  const scored = moves.map((m) => {
    let val = countLinePotential(board, m.r, m.c, aiSeat) * atkWeight;

    // 상대 위협 차단 가치 (다음 턴 상대에 가중치)
    oppOrder.forEach((opp, idx) => {
      const urg = idx === 0 ? 1.15 : 0.72;
      val += countLinePotential(board, m.r, m.c, opp) * defWeight * urg * 0.85;
    });

    // 중력 모드: 바로 윗칸을 상대에게 승리수로 헌납하는 수 감점
    if (boardMode === 'gravity' && m.r > 0) {
      board[m.r][m.c] = aiSeat;
      for (const opp of oppOrder) {
        board[m.r - 1][m.c] = opp;
        if (findWinLine(board, m.r - 1, m.c, opp)) val -= 520;
        board[m.r - 1][m.c] = '';
      }
      board[m.r][m.c] = '';
    }

    // 중앙 선호
    const dist = Math.abs(m.r - midR) + Math.abs(m.c - midC);
    val += Math.max(0, 7 - dist) * 2.2;
    val += Math.random() * noiseMax;
    return { m, val };
  });

  scored.sort((a, b) => b.val - a.val);
  return scored[0].m;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountQuattro(root, params, ctx) {
  const modeParam = params.get('mode');
  const room = ctx && ctx.room;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const mode = isOnline ? 'online' : (modeParam === 'local' ? 'local' : 'ai');

  const saved = loadState();
  const savedPrefs = matchPrefs('quattro');
  const netSet = isOnline ? settingsOf(room.meta) : {};

  let dead = false;
  let aiTimerId = 0;
  const unsubs = [];

  const S = {
    mode,
    phase: isOnline ? 'play' : 'setup',
    seatCount: Math.max(2, Math.min(4, Number(isOnline ? (netSet.seats || room.meta.maxSeats || 4) : savedPrefs.seats) || 4)),
    boardMode: (isOnline ? netSet.boardMode : savedPrefs.boardMode) === 'gravity' ? 'gravity' : 'free',
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedPrefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',
    rows: 7,
    cols: 7,
    board: createBoard(7, 7),
    participants: [],
    hasBots: false,
    turnIdx: 0,
    moves: 0,
    lastMove: null,
    winCells: [],
    winner: '', // 'A' | 'B' | 'C' | 'D' | 'draw'
    log: [],
    localNames: {
      A: saved.players.p1 || '플레이어 1',
      B: saved.players.p2 || '플레이어 2',
      C: '플레이어 3',
      D: '플레이어 4',
    },
    meName: saved.players.me || '나',
    recorded: false,
    remoteSnap: null,
  };

  function clearAiTimer() {
    if (aiTimerId) {
      window.clearTimeout(aiTimerId);
      aiTimerId = 0;
    }
  }

  function currentParticipant() {
    return S.participants[S.turnIdx] || S.participants[0] || { seat: 'A', name: 'A', isBot: false };
  }

  function participantOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false };
  }

  const turnTimer = createTurnTimer({
    onTick: (leftMs) => {
      const el = root.querySelector('[data-turn-timer]');
      if (el) el.textContent = `${secLeft(leftMs)}s`;
    },
    onTimeout: () => {
      if (dead || S.phase !== 'play') return;
      if (isOnline && !isHost) return;
      const cur = currentParticipant();
      if (cur.isBot) return;
      // 제한시간 초과 시 AI 휴리스틱으로 자동 착수
      const auto = chooseAiMove(S.board, S.boardMode, cur.seat, S.participants.map((p) => p.seat), 'cautious');
      if (auto) {
        toast(`${cur.name} 시간 초과 · 자동 착수`, 1600);
        applyMove(auto.r, auto.c, cur.seat);
      }
    },
  });
  const onModal = (e) => {
    if (dead) return;
    if (e.detail && e.detail.open) turnTimer.pause();
    else turnTimer.resume();
  };
  window.addEventListener('ma:modal', onModal);

  function syncTimer() {
    if (dead || S.phase !== 'play' || !S.timerSec) {
      turnTimer.stop();
      return;
    }
    const cur = currentParticipant();
    if (isOnline && !isHost) {
      turnTimer.stop();
      return;
    }
    if (cur.isBot) {
      turnTimer.stop();
      return;
    }
    turnTimer.start(S.timerSec);
  }

  function buildParticipants() {
    if (isOnline) {
      const m = (room && room.meta) || {};
      const seatsMap = m.seats || {};
      const onlineList = typeof room.onlineSeats === 'function' ? room.onlineSeats() : ['A'];
      const want = Math.max(2, Math.min(4, Number(S.seatCount) || 4));
      const list = [];
      const order = SEAT_ORDER.slice(0, want);
      for (const st of order) {
        if (st === 'A') {
          list.push({ seat: 'A', pid: m.hostPid || '', name: m.hostName || '호스트', isBot: false });
          continue;
        }
        const info = seatsMap[st] || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const isJoined = !!(info && info.pid && onlineList.includes(st));
        if (isJoined) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false });
        } else if (S.fillAi) {
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true });
        }
      }
      // 안전장치: 사람만 대결인데 방장 혼자 시작된 경우 최소 1 AI 추가
      if (list.length < 2) {
        list.push({ seat: 'B', pid: '', name: SEAT_META.B.bot, isBot: true });
      }
      S.participants = list;
      S.hasBots = list.some((p) => p.isBot);
      return;
    }

    const want = Math.max(2, Math.min(4, S.seatCount));
    const order = SEAT_ORDER.slice(0, want);
    if (S.mode === 'ai') {
      const pName = personaById(S.persona).name;
      S.participants = order.map((st, idx) => (
        idx === 0
          ? { seat: 'A', pid: '', name: S.meName, isBot: false }
          : { seat: st, pid: '', name: want === 2 ? `AI · ${pName}` : SEAT_META[st].bot, isBot: true }
      ));
      S.hasBots = true;
    } else {
      S.participants = order.map((st) => ({
        seat: st,
        pid: '',
        name: S.localNames[st] || `플레이어 ${st}`,
        isBot: false,
      }));
      S.hasBots = false;
    }
  }

  function makeSnapshot() {
    return {
      gameId: 'quattro',
      phase: S.phase,
      boardMode: S.boardMode,
      rows: S.rows,
      cols: S.cols,
      board: S.board,
      participants: S.participants,
      hasBots: S.hasBots,
      turnIdx: S.turnIdx,
      moves: S.moves,
      lastMove: S.lastMove,
      winCells: S.winCells,
      winner: S.winner,
      log: S.log.slice(-6),
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function pushSnap(immediate = false) {
    if (isOnline && isHost) {
      publishState(makeSnapshot());
      if (immediate) flushPublish();
    }
  }

  function startMatch() {
    clearAiTimer();
    buildParticipants();
    const { rows, cols } = dimsOf(S.boardMode);
    S.rows = rows;
    S.cols = cols;
    S.board = createBoard(rows, cols);
    S.turnIdx = 0;
    S.moves = 0;
    S.lastMove = null;
    S.winCells = [];
    S.winner = '';
    S.log = [];
    S.recorded = false;
    S.phase = 'play';
    if (S.remoteSnap) resetOnlineRecord(S.remoteSnap);

    sfx.deal();
    paint();
    pushSnap();
    syncTimer();
    maybeScheduleBot();
  }

  function maybeScheduleBot() {
    clearAiTimer();
    if (dead || S.phase !== 'play') return;
    if (isOnline && !isHost) return;
    const cur = currentParticipant();
    if (!cur.isBot) return;
    aiTimerId = window.setTimeout(() => {
      aiTimerId = 0;
      if (dead || S.phase !== 'play') return;
      const nowCur = currentParticipant();
      if (!nowCur.isBot) return;
      const seatList = S.participants.map((p) => p.seat);
      const m = chooseAiMove(S.board, S.boardMode, nowCur.seat, seatList, S.persona);
      if (m) applyMove(m.r, m.c, nowCur.seat);
    }, 520);
  }

  function applyMove(rawR, rawC, actorSeat) {
    if (dead || S.phase !== 'play') return false;
    const cur = currentParticipant();
    if (cur.seat !== actorSeat) return false;

    let r = rawR;
    const c = rawC;
    if (c < 0 || c >= S.cols) return false;
    if (S.boardMode === 'gravity') {
      r = dropRow(S.board, c);
      if (r < 0) return false;
    } else {
      if (r < 0 || r >= S.rows || S.board[r][c]) return false;
    }

    S.board[r][c] = actorSeat;
    S.moves += 1;
    S.lastMove = { r, c, seat: actorSeat };
    S.log.push(`${cur.name} (${SEAT_META[actorSeat].sym}) → ${r + 1}행 ${c + 1}열`);
    if (S.log.length > 12) S.log = S.log.slice(-12);

    const winLine = findWinLine(S.board, r, c, actorSeat);
    if (winLine) {
      S.winCells = winLine;
      S.winner = actorSeat;
      S.phase = 'end';
      turnTimer.stop();
      clearAiTimer();
      recordEnd();
      if (actorSeat === mySeat || (S.mode === 'local')) sfx.win();
      else sfx.lose();
      paint();
      pushSnap();
      return true;
    }

    if (isBoardFull(S.board)) {
      S.winner = 'draw';
      S.phase = 'end';
      turnTimer.stop();
      clearAiTimer();
      recordEnd();
      sfx.draw();
      paint();
      pushSnap();
      return true;
    }

    sfx.place();
    S.turnIdx = (S.turnIdx + 1) % S.participants.length;

    if (S.mode === 'local') {
      const nextP = currentParticipant();
      paint();
      turnTimer.stop();
      showCurtain({
        name: nextP.name,
        tag: `${SEAT_META[nextP.seat].sym} ${SEAT_META[nextP.seat].label} 차례`,
        text: `${nextP.name}님에게 화면을 넘겨주세요.`,
      }).then(() => {
        if (dead || S.phase !== 'play') return;
        paint();
        syncTimer();
      });
      return true;
    }

    paint();
    pushSnap();
    syncTimer();
    maybeScheduleBot();
    return true;
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'quattro',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: {
            moves: S.moves,
            boardMode: S.boardMode,
            seatCount: S.participants.length,
          },
        });
      }
      return;
    }
    const me = participantOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A').map((p) => p.name).join('·');
    addMatch({
      gameId: 'quattro',
      mode: S.mode,
      winner: S.winner === 'draw' ? 'draw' : (S.winner === 'A' ? 'A' : 'B'),
      scoreA: S.winner === 'A' ? 1 : 0,
      scoreB: S.winner !== 'A' && S.winner !== 'draw' ? 1 : 0,
      names: { A: me.name, B: others || '상대' },
      meta: {
        boardMode: S.boardMode,
        seatCount: S.participants.length,
        moves: S.moves,
        winnerSeat: S.winner,
        persona: S.mode === 'ai' ? S.persona : '',
      },
    });
  }

  /* ---------- 렌더링 ---------- */
  function isWinCell(r, c) {
    return S.winCells.some(([wr, wc]) => wr === r && wc === c);
  }

  function renderSetup() {
    const modeLabel = S.mode === 'ai' ? 'AI 대전' : '돌려쓰기';
    const seatNamesHtml = S.mode === 'local'
      ? `<div class="qt-names">
          ${SEAT_ORDER.slice(0, S.seatCount).map((st, idx) => `
            <div class="field">
              <label>${SEAT_META[st].sym} 플레이어 ${idx + 1}</label>
              <input class="input" data-lname="${st}" maxlength="10" value="${esc(S.localNames[st])}">
            </div>`).join('')}
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>콰트로</b><span>QUATTRO · ${modeLabel}</span></div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      <div class="setup-box">
        <div class="setup-k">참여 인원</div>
        <div class="seg seg-3">
          ${SEAT_COUNTS.map((n) => `
            <button type="button" data-seats="${n}" class="${S.seatCount === n ? 'is-active gold' : ''}">
              ${n}인${S.mode === 'ai' ? ` (AI ${n - 1})` : ''}
            </button>`).join('')}
        </div>

        <div class="setup-k">보드 규칙</div>
        <div class="seg">
          <button type="button" data-bmode="free" class="${S.boardMode === 'free' ? 'is-active gold' : ''}">자유 4목 (7×7)</button>
          <button type="button" data-bmode="gravity" class="${S.boardMode === 'gravity' ? 'is-active gold' : ''}">중력 4목 (7×6)</button>
        </div>

        ${S.mode === 'ai' ? `
          <div class="setup-k">AI 성향</div>
          <div class="seg seg-3">
            ${PERSONAS.map((p) => `
              <button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">
                ${p.icon} ${esc(p.name)}
              </button>`).join('')}
          </div>` : seatNamesHtml}

        <div class="setup-k">매 턴 제한시간</div>
        <div class="seg">
          ${TIMER_OPTIONS.map((t) => `
            <button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">
              ${t === 0 ? '무제한' : `${t}초`}
            </button>`).join('')}
        </div>

        <div class="setup-note">
          가로·세로·대각선 어느 방향으로든 <b>자기 기물 4개를 먼저 연결</b>하면 승리합니다.
          ${S.boardMode === 'gravity' ? '중력 4목에서는 열을 탭하면 돌이 가장 아래 칸으로 떨어집니다.' : '자유 4목에서는 빈 칸 어디든 자유롭게 놓을 수 있습니다.'}
        </div>

        <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">게임 시작</button>
      </div>
    </div>`;
  }

  function renderPlayOrEnd() {
    const cur = currentParticipant();
    const myTurn = S.phase === 'play' && (S.mode === 'local' ? true : cur.seat === mySeat) && !cur.isBot;
    const isEnd = S.phase === 'end';
    const winP = S.winner && S.winner !== 'draw' ? participantOf(S.winner) : null;
    const boardLabel = S.boardMode === 'gravity' ? '중력 4목 · 7×6' : '자유 4목 · 7×7';
    const stake = isOnline ? Math.max(0, Number(room.meta && room.meta.stake) || 0) : 0;

    let statusText = '';
    if (isEnd) {
      if (S.winner === 'draw') statusText = '보드가 가득 찼습니다 — 무승부!';
      else if (S.mode === 'local') statusText = `${winP.name} (${SEAT_META[winP.seat].sym}) 4목 완성 승리!`;
      else if (S.winner === mySeat) statusText = `축하합니다! 4목 완성 승리!`;
      else statusText = `${winP.name} (${SEAT_META[winP.seat].sym}) 4목 완성!`;
    } else if (cur.isBot) {
      statusText = `${cur.name} (${SEAT_META[cur.seat].sym})가 수를 고민하는 중…`;
    } else if (S.mode === 'local') {
      statusText = `${cur.name} (${SEAT_META[cur.seat].sym}) 차례 — ${S.boardMode === 'gravity' ? '열을 탭해 떨어뜨리세요' : '빈 칸을 탭해 놓으세요'}`;
    } else if (myTurn) {
      statusText = `내 차례 (${SEAT_META[mySeat].sym}) — ${S.boardMode === 'gravity' ? '원하는 열을 탭하세요' : '빈 칸을 탭해 4목을 만드세요'}`;
    } else {
      statusText = `${cur.name} (${SEAT_META[cur.seat].sym})의 차례를 기다리는 중…`;
    }

    const canTap = myTurn && !isEnd;

    const cellsHtml = [];
    for (let r = 0; r < S.rows; r += 1) {
      for (let c = 0; c < S.cols; c += 1) {
        const v = S.board[r][c];
        const isLast = !!(S.lastMove && S.lastMove.r === r && S.lastMove.c === c);
        const isWin = isWinCell(r, c);
        const dropTarget = S.boardMode === 'gravity' && canTap && dropRow(S.board, c) === r;
        const clickable = canTap && (S.boardMode === 'gravity' ? dropRow(S.board, c) >= 0 : !v);
        const meta = v ? SEAT_META[v] : null;
        cellsHtml.push(`
          <button type="button"
            class="qt-cell ${v ? `has-stone ${meta.cls}` : ''} ${isLast ? 'is-last' : ''} ${isWin ? 'is-win' : ''} ${dropTarget ? 'is-drop' : ''}"
            data-r="${r}" data-c="${c}"
            ${clickable ? '' : 'disabled'}
            aria-label="${r + 1}행 ${c + 1}열${v ? ` ${meta.label}` : ''}">
            ${v ? `<span class="qt-stone ${meta.cls}">${quattroGem(v)}</span>` : (dropTarget ? '<span class="qt-ghost"></span>' : '')}
          </button>`);
      }
    }

    const resultPanel = isEnd ? `
      <div class="result-card qt-res">
        <div class="rc-kicker">${S.winner === 'draw' ? 'DRAW' : (S.winner === mySeat || S.mode === 'local' ? 'VICTORY' : 'DEFEAT')}</div>
        <h2 class="rc-title">${S.winner === 'draw' ? '무승부' : `${esc(winP.name)} 승리`}</h2>
        <p class="rc-sub">총 ${S.moves}수 · ${boardLabel}${isOnline && stake > 0 ? (S.hasBots ? ' · AI 봇 포함(친선 0P)' : ` · 승자 승리 보상 참가 포인트 ${stake}P`) : ''}</p>
        <div class="rc-btns">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">한 판 더</button>
                 <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">한 판 더</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
               <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
        </div>
      </div>` : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="나가기">${icons.back}</button>
        <div class="ghead-title">
          <b>콰트로</b>
          <span>${boardLabel} · ${S.participants.length}인${isOnline ? (S.hasBots ? ' · AI 채움' : ` · ${stake > 0 ? `${stake}P` : '친선'}`) : ''}</span>
        </div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner()}
      ${isEnd ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', detail: S.boardMode === 'gravity' ? '원하는 열을 탭해 돌을 떨어뜨리세요' : '빈 칸을 탭해 돌을 놓으세요' }
        : { state: 'opp', detail: `${cur.name}님이 돌을 놓는 중…` })}

      <div class="qt-roster cols-${S.participants.length}">
        ${S.participants.map((p, idx) => {
          const active = !isEnd && idx === S.turnIdx;
          const won = isEnd && S.winner === p.seat;
          const m = SEAT_META[p.seat];
          return `<div class="qt-p ${m.cls} ${active ? 'is-turn' : ''} ${won ? 'is-won' : ''} ${p.seat === mySeat && S.mode !== 'local' ? 'is-me' : ''}">
            <span class="qt-p-sym">${m.sym}</span>
            <span class="qt-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
            <span class="qt-p-sub">${won ? '승리' : (active ? '차례' : m.label)}</span>
          </div>`;
        }).join('')}
      </div>

      <div class="qt-status ${myTurn ? 'is-my-turn' : ''} ${isEnd ? 'is-end' : ''}">
        <span class="qt-st-txt">${esc(statusText)}</span>
        <span class="qt-st-meta">
          <span class="turn-timer" data-turn-timer style="${S.timerSec && !isEnd ? '' : 'display:none'}">${S.timerSec ? `${S.timerSec}s` : ''}</span>
          <span class="qt-mv">${S.moves}수</span>
        </span>
      </div>

      <div class="qt-board-wrap ${S.boardMode === 'gravity' ? 'is-gravity' : ''}">
        <div class="qt-board" style="grid-template-columns:repeat(${S.cols},1fr)">
          ${cellsHtml.join('')}
        </div>
      </div>

      ${resultPanel}

      ${S.log.length ? `<div class="qt-log">${S.log.slice(-3).reverse().map((l) => `<span>${esc(l)}</span>`).join('')}</div>` : ''}
    </div>`;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'setup') renderSetup();
    else renderPlayOrEnd();
  }

  /* ---------- 이벤트 ---------- */
  function onClick(e) {
    if (dead) return;
    const cell = e.target.closest('.qt-cell');
    if (cell && S.phase === 'play') {
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      const cur = currentParticipant();
      if (isOnline && !isHost) {
        if (cur.seat !== mySeat || actSync.isLocked()) return;
        let targetR = r;
        if (S.boardMode === 'gravity') {
          targetR = -1;
          for (let rr = S.rows - 1; rr >= 0; rr -= 1) {
            if (!S.board[rr][c]) { targetR = rr; break; }
          }
          if (targetR < 0) return;
        } else if (S.board[r] && S.board[r][c]) {
          return;
        }
        // 낙관적 돌 배치 반영 + 순번 잠금 (연타 방지)
        S.board[targetR][c] = mySeat;
        S.lastMove = { r: targetR, c, seat: mySeat };
        S.turnIdx = (S.turnIdx + 1) % Math.max(1, S.participants.length);
        const seq = actSync.nextSeq();
        sfx.tap();
        sendAction({ t: 'place', d: { r, c }, seq });
        paint();
        return;
      }
      if (cur.isBot) return;
      applyMove(r, c, cur.seat);
      return;
    }

    const seatBtn = e.target.closest('[data-seats]');
    if (seatBtn) {
      sfx.tap();
      S.seatCount = Number(seatBtn.dataset.seats) || 4;
      setMatchPrefs('quattro', { seats: S.seatCount });
      paint();
      return;
    }
    const bBtn = e.target.closest('[data-bmode]');
    if (bBtn) {
      sfx.tap();
      S.boardMode = bBtn.dataset.bmode === 'gravity' ? 'gravity' : 'free';
      setMatchPrefs('quattro', { boardMode: S.boardMode });
      paint();
      return;
    }
    const pBtn = e.target.closest('[data-persona]');
    if (pBtn) {
      sfx.tap();
      S.persona = pBtn.dataset.persona;
      setPref('lastPersona', S.persona);
      paint();
      return;
    }
    const tBtn = e.target.closest('[data-timer]');
    if (tBtn) {
      sfx.tap();
      S.timerSec = Number(tBtn.dataset.timer) || 0;
      setMatchPrefs('quattro', { timer: S.timerSec });
      paint();
      return;
    }

    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'rules') { sfx.tap(); openRules('quattro'); return; }
    if (act === 'back') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'setup') { sfx.tap(); clearAiTimer(); turnTimer.stop(); S.phase = 'setup'; paint(); return; }
    if (act === 'start' || act === 'rematch') {
      if (S.mode === 'local' && S.phase === 'setup') {
        root.querySelectorAll('[data-lname]').forEach((inp) => {
          const st = inp.dataset.lname;
          const v = (inp.value || '').trim();
          if (st && v) S.localNames[st] = v;
        });
      }
      startMatch();
    }
  }

  root.addEventListener('click', onClick);

  /* ---------- 온라인 동기화 ---------- */
  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          pushSnap(true);
          return;
        }
        if (act.t === 'place' && act.d && act.seat) {
          applyMove(Number(act.d.r), Number(act.d.c), act.seat);
          pushSnap(true);
        }
      }));
      startMatch();
    } else {
      renderConnecting(root, '콰트로 연결 중', '호스트의 보드를 받아오고 있습니다');
      unsubs.push(room.onSnapshot((snap) => {
        if (dead || !snap || snap.gameId !== 'quattro') return;
        const { apply, rejected } = actSync.onSnapshot(snap);
        if (!apply) return;
        const wasEnd = S.phase === 'end';
        S.remoteSnap = snap;
        S.phase = snap.phase || 'play';
        S.boardMode = snap.boardMode || 'free';
        S.rows = snap.rows || 7;
        S.cols = snap.cols || 7;
        S.board = snap.board || createBoard(S.rows, S.cols);
        S.participants = Array.isArray(snap.participants) ? snap.participants : [];
        S.hasBots = !!snap.hasBots;
        S.turnIdx = snap.turnIdx || 0;
        S.moves = snap.moves || 0;
        S.lastMove = snap.lastMove || null;
        S.winCells = Array.isArray(snap.winCells) ? snap.winCells : [];
        S.winner = snap.winner || '';
        S.log = Array.isArray(snap.log) ? snap.log : [];
        S.timerSec = snap.timerSec || 0;
        if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
        if (rejected) {
          sfx.error();
          toast(rejected.reason || '지금은 둘 수 없습니다 — 판이 갱신되었습니다', 2200);
        }
        paint();
        if (S.phase === 'end' && !wasEnd && S.winner) {
          if (S.winner === mySeat) sfx.win();
          else if (S.winner === 'draw') sfx.draw();
          else sfx.lose();
          recordMultiOnlineMatchOnce(S, {
            gameId: 'quattro',
            winner: S.winner,
            mySeat,
            participants: S.participants,
            hasBots: S.hasBots,
            code: room.code,
            extra: { moves: S.moves, boardMode: S.boardMode, seatCount: S.participants.length },
          });
        }
      }));
      sendAction({ t: 'sync' });
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      clearAiTimer();
      turnTimer.destroy();
      window.removeEventListener('ma:modal', onModal);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
