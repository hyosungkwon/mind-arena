/* ==========================================================================
   games/mathpuzzle.js — 산수 퍼즐 / 수식 만들기
   목표 숫자와 숫자 타일(4~6개), 사칙연산으로 목표를 만든다.
   1인 기록 도전 / AI 대전 / 한 기기 돌려쓰기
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

const TILE_OPTIONS = [
  { n: 4, label: '4개 · 쉬움' },
  { n: 5, label: '5개 · 보통' },
  { n: 6, label: '6개 · 어려움' },
];
const ROUND_OPTIONS = [6, 8, 10];
const TIMER_OPTIONS = [60, 90, 120];
const OPS = [
  { id: '+', sym: '+' },
  { id: '-', sym: '−' },
  { id: '*', sym: '×' },
  { id: '/', sym: '÷' },
];
const AI_SKILL = { cautious: 0.5, aggressive: 0.72, bluffer: 0.6 };

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function apply(a, b, op) {
  if (op === '+') return a + b;
  if (op === '-') return a - b;
  if (op === '*') return a * b;
  if (op === '/') return b !== 0 && a % b === 0 ? a / b : null;
  return null;
}

function opsFor(a, b) {
  const out = [];
  if (a + b <= 400) out.push('+');
  if (a > b) out.push('-');
  if (a * b <= 400) out.push('*');
  if (b > 0 && a % b === 0) out.push('/');
  return out;
}

let pieceSeq = 0;
function piece(v, expr) {
  pieceSeq += 1;
  return { id: pieceSeq, v, expr };
}

/* 숫자 타일로 목표를 만들 수 있는 문제를 생성한다 (만들어낸 경로가 곧 해답) */
function genPuzzle(n) {
  for (let tries = 0; tries < 600; tries += 1) {
    const nums = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * 9));
    if (new Set(nums).size < Math.min(3, n)) continue;
    let cur = nums.map((v) => piece(v, String(v)));
    let ok = true;
    while (cur.length > 1) {
      const i = Math.floor(Math.random() * cur.length);
      let j = Math.floor(Math.random() * cur.length);
      if (j === i) j = (j + 1) % cur.length;
      const a = cur[i].v;
      const b = cur[j].v;
      const ops = opsFor(a, b);
      if (!ops.length) { ok = false; break; }
      const op = ops[Math.floor(Math.random() * ops.length)];
      const v = apply(a, b, op);
      const p = piece(v, `(${cur[i].expr}${op === '*' ? '×' : op === '/' ? '÷' : op}${cur[j].expr})`);
      const next = cur.filter((_, k) => k !== i && k !== j);
      next.push(p);
      cur = next;
    }
    if (!ok) continue;
    const target = cur[0].v;
    if (target < 3 || target > 200) continue;
    if (nums.includes(target)) continue;
    return { nums: shuffle(nums), target };
  }
  return { nums: [4, 6, 3, 2], target: 24 };
}

export function mountMathPuzzle(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const online = modeParam === 'online' && !!room;
  const mode = modeParam === 'local' ? 'local' : online ? 'online' : modeParam === 'ai' ? 'ai' : 'solo';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('mathpuzzle');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 90,
    numCount: Number(prefs.tiles) || 5,
    roundsTotal: Number(prefs.rounds) || 8,
    names: { A: '', B: '' },
    round: 1,
    score: { A: 0, B: 0 },
    turn: 'A',
    target: 0,
    pieces: [],
    origin: [],
    history: [],
    selected: [],
    log: [],
    found: [],
    roundResult: null,
    phase: 'play',
    feed: [],
    busy: false,
    thinking: false,
    finalWinner: null,
    confirmArmed: false,
  };

  // 게스트는 첫 스냅샷이 도착할 때까지 턴 타이머를 돌리지 않는다(방 설정이 진실)
  if (online && room.seat === 'B') { S.timerSec = 0; }

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);
  const isSolo = () => S.mode === 'solo';
  const humanTurn = () => (isSolo() || S.mode === 'local' || S.turn === seat) && !(online && !isHost && actSync.isLocked());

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
     제한시간 (라운드마다 새로 시작)
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || S.phase !== 'play' || S.busy) return false;
    if (!(S.timerSec > 0)) return false;
    return humanTurn() && !S.thinking;
  }

  function syncTimer() {
    if (dead || S.screen !== 'play') return;
    if (timer.paused) return;
    if (needsHumanNow()) {
      if (!timer.running) timer.start(S.timerSec);
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
    if (S.roundResult) return '라운드 종료';
    if (S.thinking) return '상대 사고 중';
    if (humanTurn()) return isSolo() ? '남은 시간' : `${nameOf(S.turn)} 남은 시간`;
    return '상대 차례';
  }

  function timerHTML() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return '';
    if (!humanTurn()) return '';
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
    const totalMs = snap.total || S.timerSec * 1000;
    const active = snap.running || snap.paused;
    const left = active ? snap.left : totalMs;
    const pct = active ? Math.max(0, Math.min(1, left / (totalMs || 1))) : 1;
    host.classList.toggle('is-idle', !active);
    host.classList.toggle('warn', active && left <= 15000 && left > 8000);
    host.classList.toggle('danger', active && left <= 8000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTimeout() {
    if (dead) return;
    if (!needsHumanNow()) { syncTimer(); return; }
    if (S.phase === 'play') failRound('시간 초과');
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

  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('mathpuzzle', { timer: S.timerSec, tiles: S.numCount, rounds: S.roundsTotal });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    S.startedAt = Date.now();
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.round = 1;
    S.score = { A: 0, B: 0 };
    S.feed = [];
    S.finalWinner = null;
    S.roundResult = null;
    S.screen = 'play';
    S.turn = 'A';
    feed(`${S.roundsTotal}라운드 · 숫자 ${S.numCount}개 · 라운드마다 ${S.timerSec}초`, 'hl');
    startRound();
  }

  function startRound() {
    clearTimers();
    timer.stop();
    const pz = genPuzzle(S.numCount);
    S.target = pz.target;
    S.pieces = pz.nums.map((v) => piece(v, String(v)));
    S.origin = S.pieces.map((p) => ({ ...p }));
    S.history = [];
    S.selected = [];
    S.log = [];
    S.roundResult = null;
    S.phase = 'play';
    S.busy = false;
    S.thinking = false;
    S.turn = S.round % 2 === 1 ? 'A' : 'B';
    if (isSolo()) S.turn = 'A';

    if (S.mode === 'local') S.busy = true;
    paint();
    if (S.mode === 'local') {
      (async () => {
        await showCurtain({
          name: nameOf(S.turn),
          tag: `ROUND ${S.round} / ${S.roundsTotal}`,
          text: `목표 <b>${S.target}</b> · 숫자 ${S.numCount}개<br>제한시간 ${S.timerSec}초`,
          hint: '화면을 터치해 문제를 확인하세요',
        });
        if (dead) return;
        S.busy = false;
        paint();
      })();
      return;
    }
    if (S.mode === 'ai' && S.turn === 'B') aiPlay();
  }

  function selectPiece(idx) {
    if (S.phase !== 'play' || S.busy) return;
    const at = S.selected.indexOf(idx);
    if (at >= 0) S.selected.splice(at, 1);
    else {
      if (S.selected.length >= 2) S.selected.shift();
      S.selected.push(idx);
    }
    sfx.tap();
    paint();
  }

  function combine(op) {
    if (S.phase !== 'play' || S.selected.length !== 2) return;
    const [ia, ib] = S.selected;
    const A = S.pieces[ia];
    const B = S.pieces[ib];
    if (!A || !B) return;
    const r = apply(A.v, B.v, op);
    if (r == null) {
      sfx.error();
      toast(op === '/' ? '나누어떨어지지 않습니다' : '이 계산은 쓸 수 없습니다', 1600);
      return;
    }
    const sym = op === '*' ? '×' : op === '/' ? '÷' : op === '-' ? '−' : '+';
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      const sel = S.selected.slice();
      S.history.push(S.pieces.map((p) => ({ ...p })));
      const next = S.pieces.filter((_, k) => k !== ia && k !== ib);
      next.push(piece(r, `(${A.expr}${sym}${B.expr})`));
      S.pieces = next;
      S.selected = [];
      S.log.push(`${A.v} ${sym} ${B.v} = ${r}`);
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'combine', d: { op, sel }, seq });
      paint(false);
      return;
    }
    S.history.push(S.pieces.map((p) => ({ ...p })));
    const next = S.pieces.filter((_, k) => k !== ia && k !== ib);
    next.push(piece(r, `(${A.expr}${sym}${B.expr})`));
    S.pieces = next;
    S.selected = [];
    S.log.push(`${A.v} ${sym} ${B.v} = ${r}`);
    sfx.chip();
    paint();
    if (S.pieces.length === 1) {
      if (S.pieces[0].v === S.target) solveRound();
      else toast('목표와 다릅니다 — 되돌려서 다시 시도하세요', 2200);
    }
  }

  function undo() {
    if (S.phase !== 'play' || !S.history.length) return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.pieces = S.history.pop();
      S.selected = [];
      S.log.pop();
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'undo', seq });
      paint(false);
      return;
    }
    S.pieces = S.history.pop();
    S.selected = [];
    S.log.pop();
    sfx.tap();
    paint();
  }

  function resetPieces() {
    if (S.phase !== 'play') return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.pieces = S.origin.map((p) => ({ ...p }));
      S.history = [];
      S.selected = [];
      S.log = [];
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'reset', seq });
      paint(false);
      return;
    }
    S.pieces = S.origin.map((p) => ({ ...p }));
    S.history = [];
    S.selected = [];
    S.log = [];
    sfx.tap();
    paint();
  }

  function solveRound() {
    if (S.phase !== 'play') return;
    timer.stop();
    S.phase = 'round-end';
    const p = isSolo() ? 'A' : S.turn;
    S.score[p] += 1;
    S.found.push(S.pieces[0].expr);
    S.roundResult = { ok: true, by: p, expr: S.pieces[0].expr };
    sfx.win();
    feed(`${nameOf(p)}: 성공! ${S.pieces[0].expr} = ${S.target}`, 'green');
    paint();
  }

  function failRound(reason) {
    if (S.phase !== 'play') return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      sendAction({ t: 'fail', d: { reason }, seq });
      paint(false);
      return;
    }
    timer.stop();
    S.phase = 'round-end';
    const p = isSolo() ? 'A' : S.turn;
    S.roundResult = { ok: false, by: p, reason };
    sfx.lose();
    feed(`${nameOf(p)}: 실패 — ${reason}`, 'red');
    paint();
  }

  function nextRound() {
    if (S.round >= S.roundsTotal) { endGame(); return; }
    S.round += 1;
    startRound();
  }

  function endGame() {
    if (S.screen === 'result') return;
    clearTimers();
    timer.stop();
    S.screen = 'result';
    S.phase = 'result';

    if (isSolo()) {
      const need = Math.ceil(S.roundsTotal * 0.6);
      const won = S.score.A >= need;
      S.score.B = need;
      S.finalWinner = won ? 'A' : 'B';
      addMatch({
        gameId: 'mathpuzzle',
        mode: 'ai',
        winner: won ? 'A' : 'B',
        scoreA: S.score.A,
        scoreB: need,
        names: { A: nameOf('A'), B: `목표 ${need}문제` },
        meta: { personaName: '목표', solo: true, rounds: S.roundsTotal, tiles: S.numCount },
      });
      if (S.score.A > 0) {
        const elapsedSec = Math.max(1, Math.round((Date.now() - (S.startedAt || Date.now())) / 1000));
        const bucket = S.numCount <= 4 ? 'tiles_4' : (S.numCount >= 6 ? 'tiles_6' : 'tiles_5');
        submitGameRecord({
          gameId: 'mathpuzzle',
          bucket,
          value: S.score.A,
          tieVal: Math.max(0, 10000 - elapsedSec),
          sub: `${S.roundsTotal}R · ${elapsedSec}초`,
        }).then((r) => {
          if (r && r.isNewBest) toast(`🏆 산수 퍼즐 신기록! (${formatRecordValue('mathpuzzle', S.score.A)})`, 2600);
        }).catch(() => {});
      }
    } else {
      const w = S.score.A > S.score.B ? 'A' : S.score.B > S.score.A ? 'B' : 'draw';
      S.finalWinner = w;
      if (online) {
        finishOnlineMatch({
          room,
          gameId: 'mathpuzzle',
          winner: w,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          extra: { rounds: S.roundsTotal, tiles: S.numCount },
        });
      } else {
        addMatch({
          gameId: 'mathpuzzle',
          mode: S.mode,
          winner: w,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          meta: {
            persona: S.persona,
            personaName: S.mode === 'ai' ? persona().name : '돌려쓰기',
            rounds: S.roundsTotal,
            tiles: S.numCount,
          },
        });
      }
    }

    const w = S.finalWinner;
    if (w === 'draw') sfx.draw();
    else if (w === 'A' || S.mode === 'local') sfx.win();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     AI
     ====================================================================== */
  function aiChance() {
    const base = AI_SKILL[S.persona] || 0.6;
    const adj = S.numCount <= 4 ? 0.16 : S.numCount >= 6 ? -0.12 : 0;
    return Math.max(0.15, Math.min(0.95, base + adj));
  }

  async function aiPlay() {
    if (dead || isSolo() || S.mode !== 'ai' || S.turn !== 'B') return;
    S.thinking = true;
    S.busy = true;
    paint();
    await wait(1800 + Math.random() * 2200);
    if (dead || S.phase !== 'play' || S.turn !== 'B') return;
    S.thinking = false;
    S.busy = false;
    const ok = Math.random() < aiChance();
    if (ok) {
      S.phase = 'round-end';
      S.score.B += 1;
      S.roundResult = { ok: true, by: 'B', expr: `목표 ${S.target} 달성` };
      sfx.tap();
      feed(`AI · ${persona().name}: 성공`, 'green');
    } else {
      S.phase = 'round-end';
      S.roundResult = { ok: false, by: 'B', reason: '시간 안에 만들지 못했습니다' };
      feed(`AI · ${persona().name}: 실패`, 'red');
    }
    timer.stop();
    paint();
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    return {
      gameId: 'mathpuzzle',
      screen: S.screen,
      mode: 'online',
      round: S.round,
      score: { ...S.score },
      turn: S.turn,
      target: S.target,
      pieces: S.pieces.map((p) => ({ ...p })),
      origin: S.origin.map((p) => ({ ...p })),
      history: S.history.map((arr) => arr.map((p) => ({ ...p }))),
      log: S.log.slice(),
      found: S.found.slice(),
      roundResult: S.roundResult,
      phase: S.phase,
      feed: S.feed.slice(),
      busy: !!S.busy,
      thinking: !!S.thinking,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      numCount: S.numCount,
      roundsTotal: S.roundsTotal,
      names: { ...S.names },
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'mathpuzzle') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const prevSig = S.pieces.map((p) => p.id).join(',');
    const keepSel = S.selected.slice();
    Object.assign(S, snap);
    S.selected = (snap.pieces || []).map((p) => p.id).join(',') === prevSig ? keepSel : [];
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.round === 1 && !snap.roundResult && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'mathpuzzle',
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
      toast(rejected.reason || '지금은 실행할 수 없습니다 — 화면이 갱신되었습니다', 2200);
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
        <div class="k">ARITHMETIC</div>
        <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 ---------- */
  function modeLabel() {
    if (isSolo()) return '1인 기록 도전';
    return S.mode === 'local' ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`;
  }

  function setupRows() {
    const st = loadState();
    return [
      ['대전 방식', modeLabel()],
      ['숫자 타일', `${S.numCount}개`],
      ['라운드', `${S.roundsTotal}라운드`],
      ['라운드 제한시간', `${S.timerSec}초`],
      ['플레이어', isSolo()
        ? st.players.me
        : S.mode === 'local'
          ? `${st.players.p1} · ${st.players.p2}`
          : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('산수 퍼즐', `${S.roundsTotal}라운드 · 숫자 ${S.numCount}개`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>목표 숫자를 만들어내세요</h2>
          <p>숫자 타일 두 개와 연산자 하나를 골라 합칩니다.<br>마지막 한 개가 <b>목표 숫자</b>가 되면 성공.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>나눗셈</b>은 나누어떨어질 때만, <b>뺄셈</b>은 큰 수에서 작은 수를 뺄 때만 됩니다.
          순서는 &lsquo;먼저 고른 수에서 나중 수&rsquo;입니다.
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
        지난 설정 — <b>숫자 ${S.numCount}개 · ${S.roundsTotal}라운드 · ${S.timerSec}초</b>
      </div>

      <div class="setup-block">
        <div class="lbl">대전 방식</div>
        <div class="seg seg-3">
          <button type="button" data-mode="solo" class="${solo ? 'is-active gold' : ''}">1인 기록</button>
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
        <p class="seg-note">AI는 문제 난이도와 성향에 따라 성공 확률이 달라집니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">숫자 타일</div>
        <div class="seg seg-3">
          ${TILE_OPTIONS.map((t) => `<button type="button" data-tiles="${t.n}" class="${S.numCount === t.n ? 'is-active gold' : ''}">${esc(t.label)}</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">라운드</div>
        <div class="seg seg-3">
          ${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}라운드</button>`).join('')}
        </div>
        <p class="seg-note">AI 대전은 라운드를 번갈아 진행합니다. 라운드 수는 짝수로 맞춰 주세요.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">라운드 제한시간</div>
        <div class="seg seg-3">
          ${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t}초</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${solo
            ? `<b>${esc(st.players.me)}</b> 혼자 ${S.roundsTotal}문제에 도전합니다.`
            : S.mode === 'local'
              ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 라운드마다 커튼이 뜹니다.`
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
      title: '산수 퍼즐 · 경기 설정',
      className: 'setup-sheet',
      body: sheetBodyHTML(),
      foot: `<button class="btn btn-ghost" data-sheet="quick" type="button">바로 시작</button>
             <button class="btn btn-gold" data-sheet="start" type="button">시작</button>`,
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
          ctx.go('#/online?game=mathpuzzle');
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
      const tEl = e.target.closest('[data-tiles]');
      if (tEl) {
        sfx.tap();
        S.numCount = Number(tEl.dataset.tiles) || 5;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const rEl = e.target.closest('[data-rounds]');
      if (rEl) {
        sfx.tap();
        S.roundsTotal = Number(rEl.dataset.rounds) || 8;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const mEl = e.target.closest('[data-timer]');
      if (mEl) {
        sfx.tap();
        S.timerSec = Number(mEl.dataset.timer) || 90;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('mathpuzzle');
      S.timerSec = Number(p.timer) || 90;
      S.numCount = Number(p.tiles) || 5;
      S.roundsTotal = Number(p.rounds) || 8;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newGame();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function scoreRowHTML() {
    if (isSolo()) {
      const need = Math.ceil(S.roundsTotal * 0.6);
      const pct = Math.round((S.score.A / Math.max(1, need)) * 100);
      return `<div class="gh-score solo">
        <div class="gs-me"><span class="k">성공</span><span class="v">${S.score.A}<small>/${S.roundsTotal}</small></span></div>
        <div class="gs-goal">
          <div class="bar"><span class="b-win" style="width:${Math.min(100, pct)}%"></span></div>
          <span class="t">목표 ${need}문제 · ${S.round}라운드</span>
        </div>
      </div>`;
    }
    return `<div class="gh-score">
      <div class="gs-side ${S.turn === 'A' ? 'is-turn' : ''}">
        <span class="k">${esc(nameOf('A'))}</span><span class="v">${S.score.A}</span>
      </div>
      <div class="gs-mid">ROUND ${S.round}/${S.roundsTotal}</div>
      <div class="gs-side right ${S.turn === 'B' ? 'is-turn' : ''}">
        <span class="k">${esc(nameOf('B'))}</span><span class="v">${S.score.B}</span>
      </div>
    </div>`;
  }

  function piecesHTML() {
    return `<div class="mp-pieces">
      ${S.pieces.map((p, i) => `
        <button class="mp-piece ${S.selected.includes(i) ? 'is-sel' : ''}" data-piece="${i}" type="button" aria-label="숫자 ${p.v}">
          <span class="mp-v">${p.v}</span>
          ${/[+×÷−]/.test(p.expr) ? `<span class="mp-expr">${esc(p.expr)}</span>` : ''}
        </button>`).join('')}
    </div>`;
  }

  function opsHTML() {
    const two = S.selected.length === 2;
    const A = two ? S.pieces[S.selected[0]] : null;
    const B = two ? S.pieces[S.selected[1]] : null;
    const valid = A && B ? opsFor(A.v, B.v) : [];
    return `<div class="mp-ops">
      ${OPS.map((o) => {
        const usable = two && valid.includes(o.id);
        return `<button class="mp-op ${usable ? '' : 'is-off'}" data-op="${o.id}" type="button" ${usable ? '' : 'disabled'} aria-label="${o.sym}">${o.sym}</button>`;
      }).join('')}
    </div>`;
  }

  function controlsHTML() {
    if (S.roundResult) {
      const r = S.roundResult;
      const local = S.mode === 'local';
      const who = isSolo() ? nameOf('A') : nameOf(r.by);
      const title = r.ok
        ? (isSolo() ? '성공!' : `${who} 성공`)
        : (isSolo() ? '실패' : `${who} 실패`);
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>라운드 결과</span><span class="to-call">R${S.round}</span></div>
        <div class="mp-result ${r.ok ? 'ok' : 'no'}">
          <b>${esc(title)}</b>
          <span>${esc(r.ok ? (r.expr.length > 44 ? `${r.expr.slice(0, 44)}…` : r.expr) + ` = ${S.target}` : (r.reason || '목표를 만들지 못했습니다'))}</span>
        </div>
        <button class="btn btn-gold btn-block btn-lg" data-act="next-round" type="button">
          ${S.round >= S.roundsTotal ? '경기 결과 보기' : '다음 라운드'}
        </button>
      </div>`;
    }

    if (S.thinking || !humanTurn()) {
      return `<div class="ip-controls"><div class="feed-empty">${S.thinking ? '상대가 계산 중입니다…' : `${esc(nameOf(S.turn))}님의 차례입니다…`}</div></div>`;
    }

    const n = S.selected.length;
    return `<div class="ip-controls">
      <div class="ip-ctl-head">
        <span>${esc(nameOf(S.turn))} · 숫자 2개 선택</span>
        <span class="to-call ${n === 2 ? '' : 'zero'}">${n} / 2</span>
      </div>
      ${opsHTML()}
      <div class="mp-tools">
        <button class="btn btn-ghost btn-sm" data-act="undo" type="button" ${S.history.length ? '' : 'disabled'}>되돌리기</button>
        <button class="btn btn-ghost btn-sm" data-act="reset" type="button" ${S.history.length ? '' : 'disabled'}>타일 초기화</button>
        <button class="btn btn-fold btn-sm" data-act="giveup" type="button">포기</button>
      </div>
    </div>`;
  }

  function logHTML() {
    if (!S.log.length) return '';
    return `<div class="mp-log">
      ${S.log.slice(-3).map((l) => `<span class="mp-log-row">${esc(l)}</span>`).join('')}
    </div>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-6).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기록이 없습니다</div>'}</div>`;
  }

  function renderGame() {
    const sub = isSolo() ? `${S.round}/${S.roundsTotal} · 숫자 ${S.numCount}개` : `R${S.round}/${S.roundsTotal}`;
    const tb = S.phase === 'round-end'
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 라운드로 진행하세요' })
      : isSolo()
        ? turnBannerHTML({ state: 'solo', label: '도전 중', detail: `목표 숫자 ${S.target}을 만드세요` })
        : (S.turn === seat && !S.thinking)
          ? turnBannerHTML({ state: 'mine', detail: `목표 숫자 ${S.target}을 수식으로 만드세요` })
          : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 수식을 계산 중…` });
    shell(`
      ${head('산수 퍼즐', sub)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      ${scoreRowHTML()}
      <div class="mp-board">
        <div class="mp-target">
          <span class="k">TARGET</span>
          <span class="v">${S.target}</span>
          <span class="s">${S.pieces.length}개 남음 · ${S.pieces.length === 1 ? '결과 확인' : '두 개씩 합치세요'}</span>
        </div>
        ${piecesHTML()}
        ${logHTML()}
      </div>
      ${controlsHTML()}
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
      const need = Math.ceil(S.roundsTotal * 0.6);
      title = w === 'A' ? '목표 달성' : '목표 미달';
      sub = `${S.roundsTotal}문제 중 ${S.score.A}문제 성공 (목표 ${need}문제)`;
    } else {
      title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : w === seat ? '승리' : '패배';
      sub = w === 'draw'
        ? '성공한 문제 수가 같습니다. 한 판 더!'
        : `${nameOf(w)}님이 ${S.score.A} : ${S.score.B}로 이겼습니다.`;
    }
    const cls = w === 'draw' ? 'draw' : (!local && w !== seat) ? 'lose' : 'win';

    shell(`
      ${head('경기 결과', `${S.roundsTotal}라운드 · 숫자 ${S.numCount}개`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 12 }).map((_, i) => `<i style="--dx:${(Math.random() * 220 - 110).toFixed(0)}px;--dy:${(120 + Math.random() * 160).toFixed(0)}px;animation-delay:${(i * 0.05).toFixed(2)}s;background:${['#d9b65f', '#b49bff', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.score.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.score.B}</span><span class="l">${esc(isSolo() ? `목표 ${Math.ceil(S.roundsTotal * 0.6)}` : nameOf('B'))}</span></div>
        </div>
        ${S.found.length ? `<div class="rs-recap">
          <div class="rc-head">만든 식</div>
          <div class="rc-rows">
            ${S.found.slice(-8).reverse().map((e) => `<div class="rc-row" style="grid-template-columns:1fr"><span class="rc-t">${esc(e)}</span></div>`).join('')}
          </div>
        </div>` : ''}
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
  function onClick(e) {
    const pieceEl = e.target.closest('[data-piece]');
    if (pieceEl) {
      if (S.phase !== 'play' || S.busy || !humanTurn()) return;
      selectPiece(Number(pieceEl.dataset.piece));
      return;
    }
    const opEl = e.target.closest('[data-op]');
    if (opEl) {
      if (S.phase !== 'play' || S.busy || !humanTurn()) return;
      combine(opEl.dataset.op);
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
    if (a === 'rules') { sfx.tap(); openRules('mathpuzzle'); return; }
    if (a === 'start') { sfx.tap(); if (online) return; newGame(); return; }
    if (a === 'options') {
      sfx.tap();
      if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
      openSetupSheet();
      return;
    }
    if (a === 'next-round') {
      sfx.tap();
      if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'next', seq: actSync.nextSeq() }); paint(false); return; }
      nextRound();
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
    if (a === 'undo') { undo(); return; }
    if (a === 'reset') { resetPieces(); return; }
    if (a === 'giveup') {
      if (S.phase !== 'play' || !humanTurn()) return;
      sfx.tap();
      failRound('포기');
      return;
    }
    if (a === 'restart') {
      sfx.tap();
      if (online) return;
      if (confirmRestart()) newGame();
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
        if (a.t === 'combine' && S.turn === 'B') {
          const idx = (a.d && a.d.sel) || [];
          if (idx.length === 2) {
            S.selected = [Number(idx[0]), Number(idx[1])];
            combine(a.d && a.d.op);
          }
        } else if (a.t === 'undo' && S.turn === 'B') undo();
        else if (a.t === 'reset' && S.turn === 'B') resetPieces();
        else if (a.t === 'fail' && S.turn === 'B') failRound((a.d && a.d.reason) || '시간 초과');
        else if (a.t === 'next' && S.phase === 'round-end') nextRound();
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
