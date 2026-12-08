/* ==========================================================================
   games/gyeolhap.js — 결! 합! (Gyeol! Hap!)
   3가지 속성(모양·색·배경)을 가진 27장 타일.
   9장 중 '합'(모든 속성이 같거나 모두 다른 3장)을 찾아 부르고,
   더 이상 합이 없을 때 '결'을 외치는 두뇌 게임.
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { submitGameRecord, formatRecordValue } from '../core/records.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';
import { leaveOnline } from '../views/online.js';

const COLORS = ['#4d8dff', '#ff9a3d', '#3fe0a1'];
const BGS = ['#0b0d13', '#3b4357', '#ccd5e6'];
const COLOR_NAMES = ['파랑', '주황', '초록'];
const BG_NAMES = ['어두움', '중간', '밝음'];
const SHAPE_NAMES = ['동그라미', '세모', '네모'];

const SHAPES = [
  '<circle cx="24" cy="24" r="14.5"/>',
  '<path d="M24 7.5 L41 39.5 L7 39.5 Z"/>',
  '<rect x="9.5" y="9.5" width="29" height="29" rx="4.5"/>',
];

const SOLO_OPTIONS = [60, 90, 120];
const TURN_OPTIONS = [0, 20, 30, 45];
const BOARD_OPTIONS = [2, 3, 4];

const AI_FIND = { cautious: 0.92, aggressive: 0.86, bluffer: 0.72 };

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let uidSeq = 0;
const FULL_SET = (() => {
  const out = [];
  for (let s = 0; s < 3; s += 1) {
    for (let c = 0; c < 3; c += 1) {
      for (let g = 0; g < 3; g += 1) {
        uidSeq += 1;
        out.push({ uid: `t${uidSeq}`, shape: s, color: c, bg: g });
      }
    }
  }
  return out;
})();

function isSet(a, b, c) {
  if (!a || !b || !c) return false;
  for (const k of ['shape', 'color', 'bg']) {
    const allSame = a[k] === b[k] && b[k] === c[k];
    const allDiff = a[k] !== b[k] && b[k] !== c[k] && a[k] !== c[k];
    if (!allSame && !allDiff) return false;
  }
  return true;
}

function findAllSets(board) {
  const out = [];
  for (let i = 0; i < board.length; i += 1) {
    for (let j = i + 1; j < board.length; j += 1) {
      for (let k = j + 1; k < board.length; k += 1) {
        if (isSet(board[i], board[j], board[k])) out.push([i, j, k]);
      }
    }
  }
  return out;
}

export function mountGyeolHap(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const online = modeParam === 'online' && !!room;
  const mode = modeParam === 'local' ? 'local' : online ? 'online' : modeParam === 'ai' ? 'ai' : 'solo';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('gyeolhap');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    soloSec: Number(prefs.soloSec) || 90,
    turnSec: prefs.turnSec != null && Number.isFinite(Number(prefs.turnSec)) ? Number(prefs.turnSec) : 30,
    boardsTotal: Number(prefs.boards) || 3,
    names: { A: '', B: '' },
    board: [],
    reserve: [],
    selected: [],
    score: { A: 0, B: 0 },
    target: 15,
    boardIndex: 1,
    turn: 'A',
    phase: 'pick',
    busy: false,
    thinking: false,
    solvedCount: 0,
    gyeolCount: 0,
    wrongCount: 0,
    feed: [],
    finalWinner: null,
    confirmArmed: false,
  };

  // 게스트는 첫 스냅샷이 도착할 때까지 턴 타이머를 돌리지 않는다(방 설정이 진실)
  if (online && room.seat === 'B') { S.turnSec = 0; }

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);
  const isSolo = () => S.mode === 'solo';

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
     제한시간
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || isSolo()) return false;
    if (!(S.turnSec > 0)) return false;
    return !S.busy && !S.thinking && S.phase === 'pick';
  }

  function syncTimer() {
    if (dead || S.screen !== 'play') return;
    if (timer.paused) return;
    if (isSolo()) return; // 총 시간 타이머는 시작할 때 한 번만
    if (needsHumanNow()) {
      const whoIsHuman = S.mode === 'local' || S.turn === seat;
      if (whoIsHuman) {
        if (!timer.running) timer.start(S.turnSec);
      } else if (timer.running) timer.stop();
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
    if (S.phase === 'board-end') return '판 정리';
    if (S.thinking) return '상대 사고 중';
    if (isSolo()) return '남은 시간';
    return S.mode === 'local' ? `${nameOf(S.turn)} 차례` : S.turn === seat ? '내 차례' : '상대 차례';
  }

  function timerHTML() {
    if (dead || S.screen !== 'play') return '';
    if (!(isSolo() || S.mode === 'local' || online || S.turn === seat)) return '';
    if (!isSolo() && !(S.turnSec > 0)) return '';
    const total = isSolo() ? S.soloSec : S.turnSec;
    return `<div class="turn-timer" data-tt>
      <span class="tt-ico" aria-hidden="true">⏱</span>
      <span class="tt-val"><b data-tt-sec>${total}</b><i>초</i></span>
      <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
      <span class="tt-cap">${esc(timerCap())}</span>
    </div>`;
  }

  function paintTimer() {
    if (dead) return;
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const totalMs = snap.total || (isSolo() ? S.soloSec : S.turnSec) * 1000;
    const active = snap.running || snap.paused;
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

  function onTimeout() {
    if (dead) return;
    if (isSolo()) {
      endGame('시간 종료');
      return;
    }
    if (!needsHumanNow()) { syncTimer(); return; }
    toast('시간 초과 · 턴을 넘깁니다', 1800);
    passTurn(S.turn, '시간 초과');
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
    if (S.feed.length > 60) S.feed.shift();
  }

  function freshTile() {
    const onBoard = new Set(S.board.filter(Boolean).map((t) => t.uid));
    let guard = 0;
    while (S.reserve.length && guard < 80) {
      guard += 1;
      const t = S.reserve.pop();
      if (!onBoard.has(t.uid)) return t;
    }
    S.reserve = shuffle(FULL_SET.filter((t) => !onBoard.has(t.uid)));
    return S.reserve.pop();
  }

  function newBoard() {
    S.board = [];
    for (let i = 0; i < 9; i += 1) S.board.push(freshTile());
    S.selected = [];
  }

  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('gyeolhap', { soloSec: S.soloSec, turnSec: S.turnSec, boards: S.boardsTotal });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.reserve = shuffle(FULL_SET.slice());
    S.score = { A: 0, B: 0 };
    S.boardIndex = 1;
    S.target = Math.round(S.soloSec / 6);
    S.solvedCount = 0;
    S.gyeolCount = 0;
    S.wrongCount = 0;
    S.selected = [];
    S.feed = [];
    S.thinking = false;
    S.busy = false;
    S.finalWinner = null;
    S.screen = 'play';
    S.phase = 'pick';
    S.turn = S.mode === 'local' ? 'A' : 'A';
    newBoard();

    if (isSolo()) {
      feed(`타임어택 시작 — ${S.soloSec}초 · 목표 ${S.target}점`, 'hl');
      paint();
      timer.start(S.soloSec);
    } else {
      feed(`${S.boardsTotal}판 승부 시작 — 각 판은 결!로 끝납니다`, 'hl');
      if (S.mode === 'local') S.busy = true;
      paint();
      if (S.mode === 'local') {
        (async () => {
          await showCurtain({
            name: nameOf(S.turn),
            tag: `BOARD ${S.boardIndex} · 첫 차례`,
            text: '같은 판을 함께 봅니다.<br><b>합</b>은 세 장, <b>결</b>은 더 이상 합이 없을 때.',
            hint: '화면을 터치해 시작하세요',
          });
          if (dead) return;
          S.busy = false;
          paint();
        })();
        return;
      }
      if (S.mode === 'ai' && S.turn === 'B') aiTurn();
    }
  }

  function beginTurn(p) {
    S.turn = p;
    S.phase = 'pick';
    S.selected = [];
    S.busy = false;
    S.thinking = false;
    if (!isSolo()) timer.stop();
    paint();
    if (!isSolo() && S.mode === 'ai' && p === 'B') aiTurn();
  }

  function passTurn(p, reason = '') {
    if (isSolo() || S.phase !== 'pick') return;
    if (S.turn !== p) return;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      S.selected = [];
      S.turn = other(p);
      sendAction({ t: 'pass', d: { reason }, seq });
      paint(false);
      return;
    }
    if (reason) feed(`${nameOf(p)} — ${reason}`, '');
    const next = other(p);
    if (S.mode === 'local') {
      (async () => {
        S.busy = true;
        paint();
        await showCurtain({
          name: nameOf(next),
          tag: `BOARD ${S.boardIndex} · ${reason || '턴 넘김'}`,
          text: '같은 판을 이어서 찾습니다.<br><b>합</b>은 세 타일, <b>결</b>은 더 이상 합이 없을 때.',
          hint: '화면을 터치해 계속하세요',
        });
        if (dead) return;
        beginTurn(next);
      })();
    } else {
      beginTurn(next);
    }
  }

  /* ---------- 합 판정 ---------- */
  function removeTiles(indices) {
    for (const i of indices) S.board[i] = null;
    S.selected = [];
  }

  function boardEmpty() {
    return S.board.every((t) => t == null);
  }

  function submitSet(p, indices, byAi = false) {
    if (dead || S.phase !== 'pick') return;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      S.selected = [];
      sfx.tap();
      sendAction({ t: 'set', d: { idx: indices.slice(0, 3) }, seq });
      paint(false);
      return;
    }
    const [i, j, k] = indices;
    if (S.board[i] == null || S.board[j] == null || S.board[k] == null) return;
    const ok = isSet(S.board[i], S.board[j], S.board[k]);
    S.busy = true;
    if (ok) {
      S.score[p] += 1;
      S.solvedCount += 1;
      sfx.point();
      feed(`${nameOf(p)}: 합! +1${byAi ? '' : ` (${indices.map((x) => x + 1).join('·')}번)`}`, 'green');
      removeTiles(indices);
      S.busy = false;
      const cleared = boardEmpty();
      if (cleared) feed(`보드 ${isSolo() ? '' : `${S.boardIndex} `}완전 정리 — 보너스 없이 새 판`, 'hl');
      paint();
      if (isSolo()) {
        if (cleared) {
          newBoard();
          paint();
        }
        return;
      }
      if (cleared) {
        advanceBoard(p);
        return;
      }
      passTurn(p, '합 성공');
      return;
    }
    S.score[p] = Math.max(0, S.score[p] - 1);
    S.wrongCount += 1;
    sfx.error();
    feed(`${nameOf(p)}: 합 오답 -1 (${indices.map((x) => x + 1).join('·')}번)`, 'red');
    S.selected = [];
    S.busy = false;
    if (isSolo()) {
      paint();
      return;
    }
    passTurn(p, '오답');
  }

  function declareGyeol(p, byAi = false) {
    if (dead || S.phase !== 'pick') return;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      S.selected = [];
      sfx.tap();
      sendAction({ t: 'gyeol', seq });
      paint(false);
      return;
    }
    const sets = findAllSets(S.board);
    if (!sets.length) {
      S.score[p] += 3;
      S.gyeolCount += 1;
      sfx.win();
      feed(`${nameOf(p)}: 결! (합 0개) +3`, 'green');
      S.busy = true;
      paint();
      if (isSolo()) {
        feed('새 판을 깝니다', 'hl');
        newBoard();
        S.busy = false;
        paint();
        return;
      }
      advanceBoard(p);
      return;
    }
    S.score[p] = Math.max(0, S.score[p] - 1);
    S.wrongCount += 1;
    sfx.error();
    feed(`${nameOf(p)}: 결 오답 -1 — 아직 합이 ${sets.length}개 있습니다`, 'red');
    if (isSolo()) {
      paint();
      return;
    }
    passTurn(p, '결 오답');
  }

  function advanceBoard(caller) {
    feed(`보드 ${S.boardIndex} 종료`, 'hl');
    S.phase = 'board-end';
    paint();
    const nextBoard = S.boardIndex + 1;
    setTimeoutSafe(() => {
      if (dead) return;
      if (nextBoard > S.boardsTotal) {
        endGame('마지막 판 종료');
        return;
      }
      S.boardIndex = nextBoard;
      newBoard();
      feed(`보드 ${S.boardIndex} 시작`, '');
      beginTurn(other(caller));
    }, 900);
  }

  function setTimeoutSafe(fn, ms) {
    const t = window.setTimeout(() => { if (!dead) fn(); }, ms);
    timers.add(t);
  }

  function endGame(reason = '') {
    if (S.screen === 'result') return;
    clearTimers();
    timer.stop();
    S.screen = 'result';
    S.phase = 'result';

    if (isSolo()) {
      const won = S.score.A >= S.target;
      S.score.B = S.target;
      S.finalWinner = won ? 'A' : 'B';
      addMatch({
        gameId: 'gyeolhap',
        mode: 'ai',
        winner: won ? 'A' : 'B',
        scoreA: S.score.A,
        scoreB: S.target,
        names: { A: nameOf('A'), B: `목표 ${S.target}점` },
        meta: {
          personaName: '목표',
          solo: true,
          seconds: S.soloSec,
          solved: S.solvedCount,
          gyeol: S.gyeolCount,
          wrong: S.wrongCount,
        },
      });
      if (S.score.A > 0) {
        const bucket = S.soloSec <= 60 ? 'solo_60' : (S.soloSec >= 120 ? 'solo_120' : 'solo_90');
        submitGameRecord({
          gameId: 'gyeolhap',
          bucket,
          value: S.score.A,
          sub: `합 ${S.solvedCount} · 결 ${S.gyeolCount}`,
          tieVal: Math.max(0, 100 - S.wrongCount),
        }).then((r) => {
          if (r && r.isNewBest) toast(`🏆 결! 합! 신기록! (${formatRecordValue('gyeolhap', S.score.A)})`, 2600);
        }).catch(() => {});
      }
    } else {
      const w = S.score.A > S.score.B ? 'A' : S.score.B > S.score.A ? 'B' : 'draw';
      S.finalWinner = w;
      if (online) {
        finishOnlineMatch({
          room,
          gameId: 'gyeolhap',
          winner: w,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          extra: { boards: S.boardsTotal, solved: S.solvedCount, wrong: S.wrongCount },
        });
      } else {
        addMatch({
          gameId: 'gyeolhap',
          mode: S.mode,
          winner: w,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          meta: {
            persona: S.persona,
            personaName: S.mode === 'ai' ? persona().name : '돌려쓰기',
            boards: S.boardsTotal,
            solved: S.solvedCount,
            wrong: S.wrongCount,
          },
        });
      }
    }

    const w = S.finalWinner;
    if (w === 'draw') sfx.draw();
    else if (w === 'A' || S.mode === 'local') sfx.win();
    else sfx.lose();
    if (reason) feed(reason, 'hl');
    paint();
  }

  function shouldEndBoard() {
    return S.boardIndex >= S.boardsTotal;
  }

  /* ======================================================================
     AI
     ====================================================================== */
  async function aiTurn() {
    if (dead || isSolo() || S.mode !== 'ai' || S.turn !== 'B') return;
    if (S.phase !== 'pick') return;
    S.thinking = true;
    paint();
    await wait(1100 + Math.random() * 1500);
    if (dead || S.phase !== 'pick' || S.turn !== 'B') return;
    S.thinking = false;

    const sets = findAllSets(S.board);
    const findP = AI_FIND[S.persona] || 0.85;

    if (sets.length) {
      const rnd = Math.random();
      if (rnd < findP) {
        const pick = sets[Math.floor(Math.random() * sets.length)];
        submitSet('B', pick, true);
        return;
      }
      if (rnd < findP + (1 - findP) * 0.5) {
        // 못 찾은 척하며 엉뚱한 세 장을 부른다
        const wrong = randomTriple();
        if (wrong) {
          submitSet('B', wrong, true);
          return;
        }
      }
      passTurn('B', '한참 고민하다 턴을 넘겼습니다');
      return;
    }
    if (Math.random() < 0.93) declareGyeol('B', true);
    else passTurn('B', '결을 망설였습니다');
  }

  function randomTriple() {
    const live = S.board.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
    if (live.length < 3) return null;
    const idx = shuffle(live).slice(0, 3);
    if (isSet(S.board[idx[0]], S.board[idx[1]], S.board[idx[2]])) {
      for (let i = 0; i < live.length; i += 1) {
        for (let j = i + 1; j < live.length; j += 1) {
          for (let k = j + 1; k < live.length; k += 1) {
            const a = live[i];
            const b = live[j];
            const c = live[k];
            if (!isSet(S.board[a], S.board[b], S.board[c])) return [a, b, c];
          }
        }
      }
      return null;
    }
    return idx;
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    return {
      gameId: 'gyeolhap',
      screen: S.screen,
      mode: 'online',
      board: S.board.map((t) => (t ? { uid: t.uid, shape: t.shape, color: t.color, bg: t.bg } : null)),
      score: { ...S.score },
      boardIndex: S.boardIndex,
      boardsTotal: S.boardsTotal,
      turn: S.turn,
      phase: S.phase,
      busy: !!S.busy,
      thinking: !!S.thinking,
      feed: S.feed.slice(),
      finalWinner: S.finalWinner,
      soloSec: S.soloSec,
      turnSec: S.turnSec,
      solvedCount: S.solvedCount,
      gyeolCount: S.gyeolCount,
      wrongCount: S.wrongCount,
      target: S.target,
      names: { ...S.names },
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'gyeolhap') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const prevSig = `${S.turn}|${S.boardIndex}|${S.board.map((t) => (t ? t.uid : '_')).join(',')}`;
    const nextSig = `${snap.turn}|${snap.boardIndex}|${(snap.board || []).map((t) => (t ? t.uid : '_')).join(',')}`;
    const keep = prevSig === nextSig ? S.selected.slice() : [];
    Object.assign(S, snap);
    S.selected = keep;
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.boardIndex === 1 && (snap.score.A + snap.score.B) === 0 && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'gyeolhap',
        winner: snap.finalWinner,
        scoreA: snap.score.A,
        scoreB: snap.score.B,
        names: snap.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 실행할 수 없습니다 — 판이 갱신되었습니다', 2200);
    }
    paint(false);
  }

  function paint(publish = true) {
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
    if (publish && online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(title, sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">GYEOL! HAP!</div>
        <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 ---------- */
  function modeLabel() {
    if (isSolo()) return '1인 타임어택';
    return S.mode === 'local' ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`;
  }

  function setupRows() {
    const st = loadState();
    const rows = [['대전 방식', modeLabel()]];
    if (isSolo()) rows.push(['제한시간', `${S.soloSec}초`], ['목표 점수', `${Math.round(S.soloSec / 6)}점`]);
    else rows.push(['매 턴 제한시간', S.turnSec > 0 ? `${S.turnSec}초` : '무제한'], ['판 수', `${S.boardsTotal}판`]);
    rows.push(['플레이어', isSolo()
      ? st.players.me
      : S.mode === 'local'
        ? `${st.players.p1} · ${st.players.p2}`
        : `${st.players.me} vs AI · ${persona().name}`]);
    return rows;
  }

  function renderSetup() {
    shell(`
      ${head('결! 합!', isSolo() ? `${S.soloSec}초 타임어택` : `${S.boardsTotal}판 승부`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>합을 찾고, 결을 외치세요</h2>
          <p>9장의 타일에서 <b>모양·색·배경</b>이 모두 같거나 모두 다른 세 장을 찾으면 <b>합</b>.<br>더 이상 합이 없을 때 <b>결</b>을 외치면 +3점.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>합</b>은 세 장이어야 합니다. 속성 하나라도 &lsquo;둘은 같고 하나는 다름&rsquo;이면 합이 아닙니다.
          오답은 <b>-1점</b>, 결 오답도 <b>-1점</b>입니다.
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <div style="height:6px"></div>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </div>
    `);
  }

  /* ---------- 경기 설정 시트 ---------- */
  function sheetBodyHTML() {
    const st = loadState();
    const solo = isSolo();
    return `
      <div class="ms-quick-note">
        지난 설정 — <b>${solo ? `${S.soloSec}초 타임어택` : `${S.boardsTotal}판 · 턴 ${S.turnSec > 0 ? `${S.turnSec}초` : '무제한'}`}</b>
      </div>

      <div class="setup-block">
        <div class="lbl">대전 방식</div>
        <div class="seg seg-3">
          <button type="button" data-mode="solo" class="${solo ? 'is-active gold' : ''}">1인 타임어택</button>
          <button type="button" data-mode="ai" class="${S.mode === 'ai' ? 'is-active gold' : ''}">AI 대전</button>
          <button type="button" data-mode="online" class="">온라인 방</button>
        </div>
      </div>

      <div class="setup-block ${solo || S.mode === 'local' ? 'hide' : ''}">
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

      ${solo ? `
        <div class="setup-block">
          <div class="lbl">제한시간</div>
          <div class="seg seg-3">
            ${SOLO_OPTIONS.map((s) => `<button type="button" data-solo="${s}" class="${S.soloSec === s ? 'is-active gold' : ''}">${s}초</button>`).join('')}
          </div>
          <p class="seg-note">시간이 끝날 때까지 합을 계속 찾습니다. 목표 점수는 제한시간 ÷ 6 입니다.</p>
        </div>` : `
        <div class="setup-block">
          <div class="lbl">매 턴 제한시간</div>
          <div class="seg seg-4">
            ${TURN_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.turnSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
          </div>
          <p class="seg-note">내 차례가 되면 카운트다운이 시작됩니다. 시간이 끝나면 턴이 넘어갑니다.</p>
        </div>

        <div class="setup-block">
          <div class="lbl">판 수</div>
          <div class="seg seg-3">
            ${BOARD_OPTIONS.map((b) => `<button type="button" data-boards="${b}" class="${S.boardsTotal === b ? 'is-active gold' : ''}">${b}판</button>`).join('')}
          </div>
          <p class="seg-note">한 판은 누군가 <b>결!</b>을 맞힐 때까지 이어집니다. 합을 맞히면 그 세 장은 보드에서 빠지고, 남은 타일에서 합을 찾습니다.</p>
        </div>`}

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${isSolo()
            ? `<b>${esc(st.players.me)}</b> 혼자 기록에 도전합니다.`
            : S.mode === 'local'
              ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 턴마다 커튼이 뜹니다.`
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
      title: '결! 합! · 경기 설정',
      className: 'setup-sheet',
      body: sheetBodyHTML(),
      foot: `<button class="btn btn-ghost" data-sheet="quick" type="button">바로 시작</button>
             <button class="btn btn-gold" data-sheet="start" type="button">대전 시작</button>`,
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
          ctx.go('#/online?game=gyeolhap');
          return;
        }
        S.mode = modeEl.dataset.mode;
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
      const sEl = e.target.closest('[data-solo]');
      if (sEl) {
        sfx.tap();
        S.soloSec = Number(sEl.dataset.solo) || 90;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const tEl = e.target.closest('[data-timer]');
      if (tEl) {
        sfx.tap();
        const v = Number(tEl.dataset.timer);
        S.turnSec = Number.isFinite(v) ? v : 30;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const bEl = e.target.closest('[data-boards]');
      if (bEl) {
        sfx.tap();
        S.boardsTotal = Number(bEl.dataset.boards) || 3;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('gyeolhap');
      S.soloSec = Number(p.soloSec) || 90;
      S.turnSec = p.turnSec != null && Number.isFinite(Number(p.turnSec)) ? Number(p.turnSec) : 30;
      S.boardsTotal = Number(p.boards) || 3;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newGame();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function tileHTML(t, idx) {
    const sel = S.selected.includes(idx);
    return `<button class="gh-tile ${sel ? 'is-sel' : ''}" data-tile="${idx}" type="button" aria-label="${idx + 1}번 타일 ${SHAPE_NAMES[t.shape]} ${COLOR_NAMES[t.color]} ${BG_NAMES[t.bg]}">
      <span class="gh-bg" style="background:${BGS[t.bg]}"></span>
      <svg class="gh-shape" viewBox="0 0 48 48" style="color:${COLORS[t.color]}" aria-hidden="true">${SHAPES[t.shape]}</svg>
      <span class="gh-idx">${idx + 1}</span>
      ${sel ? '<span class="gh-check" aria-hidden="true">✓</span>' : ''}
    </button>`;
  }

  function scoreRowHTML() {
    if (isSolo()) {
      const goal = Math.round(S.soloSec / 6);
      const pct = Math.min(100, Math.round((S.score.A / Math.max(1, goal)) * 100));
      return `<div class="gh-score solo">
        <div class="gs-me"><span class="k">내 점수</span><span class="v">${S.score.A}</span></div>
        <div class="gs-goal">
          <div class="bar"><span class="b-win" style="width:${pct}%"></span></div>
          <span class="t">목표 ${goal}점</span>
        </div>
      </div>`;
    }
    return `<div class="gh-score">
      <div class="gs-side ${S.turn === 'A' ? 'is-turn' : ''}">
        <span class="k">${esc(nameOf('A'))}</span><span class="v">${S.score.A}</span>
      </div>
      <div class="gs-mid">BOARD ${S.boardIndex}/${S.boardsTotal}</div>
      <div class="gs-side right ${S.turn === 'B' ? 'is-turn' : ''}">
        <span class="k">${esc(nameOf('B'))}</span><span class="v">${S.score.B}</span>
      </div>
    </div>`;
  }

  function controlsHTML() {
    if (S.phase === 'board-end') {
      return `<div class="ip-controls"><div class="feed-empty">보드를 정리하고 있습니다…</div></div>`;
    }
    const canPlay = isSolo() ? true : (S.mode === 'local' || S.turn === seat);
    if (!canPlay) {
      return `<div class="ip-controls"><div class="feed-empty">${S.thinking ? '상대가 고민 중입니다…' : `${esc(nameOf(S.turn))}님의 차례입니다…`}</div></div>`;
    }
    const n = S.selected.length;
    return `<div class="ip-controls gh-controls">
      <div class="ip-ctl-head">
        <span>${isSolo() ? '타일 3장을 고르세요' : `${esc(nameOf(S.turn))} · 타일 3장`}</span>
        <span class="to-call ${n === 3 ? '' : 'zero'}">${n} / 3 선택</span>
      </div>
      <div class="ip-btns">
        <button class="btn btn-call" data-act="call-set" type="button" ${n === 3 ? '' : 'disabled'}>합! +1</button>
        <button class="btn btn-raise" data-act="call-gyeol" type="button">결! +3</button>
      </div>
      ${isSolo() ? '' : '<button class="btn btn-ghost btn-sm gh-pass" data-act="pass" type="button">패스 · 턴 넘기기</button>'}
      <p class="seg-note">합은 <b>세 장</b>이어야 합니다. 결은 보드에 합이 하나도 없을 때만 맞습니다.</p>
    </div>`;
  }

  function legendHTML() {
    return `<details class="log-box">
      <summary>속성 범례 · 모양 / 색 / 배경<span class="chev">▾</span></summary>
      <div class="infer-wrap gh-legend">
        <div class="lg-row">
          <span class="lg-k">모양</span>
          <span class="lg-items">
            ${SHAPES.map((s) => `<span class="lg-shape" style="color:var(--ink)"><svg viewBox="0 0 48 48">${s}</svg></span>`).join('')}
          </span>
        </div>
        <div class="lg-row">
          <span class="lg-k">색</span>
          <span class="lg-items">
            ${COLORS.map((c, i) => `<span class="lg-color"><i style="background:${c}"></i>${COLOR_NAMES[i]}</span>`).join('')}
          </span>
        </div>
        <div class="lg-row">
          <span class="lg-k">배경</span>
          <span class="lg-items">
            ${BGS.map((g, i) => `<span class="lg-bg"><i style="background:${g}"></i>${BG_NAMES[i]}</span>`).join('')}
          </span>
        </div>
        <p class="infer-note">세 속성 각각이 &lsquo;모두 같음&rsquo; 또는 &lsquo;모두 다름&rsquo;이면 합입니다.</p>
      </div>
    </details>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-8).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기록이 없습니다</div>'}</div>`;
  }

  function renderGame() {
    const sub = isSolo()
      ? `${S.soloSec}초 · 목표 ${Math.round(S.soloSec / 6)}점`
      : `${S.boardIndex}/${S.boardsTotal}판`;
    const tb = isSolo()
      ? turnBannerHTML({ state: 'solo', label: '타임어택', detail: '합 3장을 고르거나 결!을 외치세요' })
      : (S.turn === seat && !S.thinking)
        ? turnBannerHTML({ state: 'mine', detail: '합 3장 선택 · 결! 선언 · 패스' })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님 탐색 중…` });
    shell(`
      ${head('결! 합!', sub)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      ${scoreRowHTML()}
      <div class="gh-board">
        ${S.board.map((t, i) => (t ? tileHTML(t, i) : '<div class="gh-tile is-empty"></div>')).join('')}
      </div>
      ${controlsHTML()}
      ${legendHTML()}
      ${feedHTML()}
      ${online ? '' : `<div class="rs-actions" style="margin-top:4px">
        <button class="btn btn-ghost btn-sm" data-act="restart" type="button">${icons.refresh} 처음부터</button>
      </div>`}
    `);
  }

  /* ---------- 결과 ---------- */
  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    let title;
    let sub;
    if (isSolo()) {
      title = w === 'A' ? '목표 달성' : '목표 미달';
      sub = `${S.score.A}점 · 목표 ${S.target}점 — 합 ${S.solvedCount}회, 결 ${S.gyeolCount}회, 오답 ${S.wrongCount}회`;
    } else {
      title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : w === seat ? '승리' : '패배';
      sub = w === 'draw'
        ? '점수가 같습니다. 한 판 더!'
        : `${nameOf(w)}님이 ${S.score.A} : ${S.score.B}로 이겼습니다.`;
    }
    const cls = w === 'draw' ? 'draw' : (!local && w !== seat) ? 'lose' : 'win';

    shell(`
      ${head('경기 결과', isSolo() ? `${S.soloSec}초 타임어택` : `${S.boardsTotal}판 승부`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 12 }).map((_, i) => `<i style="--dx:${(Math.random() * 220 - 110).toFixed(0)}px;--dy:${(120 + Math.random() * 160).toFixed(0)}px;animation-delay:${(i * 0.05).toFixed(2)}s;background:${['#d9b65f', '#b49bff', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.score.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.score.B}</span><span class="l">${esc(isSolo() ? `목표 ${S.target}` : nameOf('B'))}</span></div>
        </div>
        <div class="rs-recap">
          <div class="rc-head">경기 기록</div>
          <div class="rc-rows">
            ${S.feed.slice(-16).reverse().map((f) => `<div class="rc-row" style="grid-template-columns:1fr"><span class="rc-t">${esc(f.text)}</span></div>`).join('')}
          </div>
        </div>
        <div class="rs-actions">
          <button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 하기</button>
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
  function canTapTiles() {
    if (dead || S.screen !== 'play' || S.phase !== 'pick' || S.busy) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (isSolo()) return true;
    if (S.thinking) return false;
    return S.mode === 'local' || S.turn === seat;
  }

  function onClick(e) {
    const tileEl = e.target.closest('[data-tile]');
    if (tileEl) {
      if (!canTapTiles()) return;
      const idx = Number(tileEl.dataset.tile);
      sfx.tap();
      const at = S.selected.indexOf(idx);
      if (at >= 0) S.selected.splice(at, 1);
      else {
        if (S.selected.length >= 3) S.selected.shift();
        S.selected.push(idx);
      }
      paint();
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
    if (a === 'rules') { sfx.tap(); openRules('gyeolhap'); return; }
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
      return;
    }
    if (a === 'call-set') {
      if (!canTapTiles() || S.selected.length !== 3) return;
      submitSet(isSolo() ? 'A' : S.turn, S.selected.slice());
      return;
    }
    if (a === 'call-gyeol') {
      if (!canTapTiles()) return;
      declareGyeol(isSolo() ? 'A' : S.turn);
      return;
    }
    if (a === 'pass') {
      if (!canTapTiles()) return;
      sfx.tap();
      passTurn(S.turn, '패스');
    }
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
        if (a.t === 'set' && S.turn === 'B') submitSet('B', (a.d && a.d.idx) || []);
        else if (a.t === 'gyeol' && S.turn === 'B') declareGyeol('B');
        else if (a.t === 'pass' && S.turn === 'B') passTurn('B', (a.d && a.d.reason) || '패스');
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newGame(); }
        else if (!a.seq) return;
        publishState(guestSnapshot());
        flushPublish();
      }));
      newGame();
    } else {
      S.screen = 'wait';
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
