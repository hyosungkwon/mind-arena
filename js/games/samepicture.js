/* ==========================================================================
   games/samepicture.js — 같은 그림 찾기 (Memory Duel)
   뒤집힌 타일에서 같은 그림을 찾아내는 기억력 대결.
   1인 타임어택 / AI 대전 / 한 기기 돌려쓰기
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { renderMemoryCrest, cardBackOrnament } from '../core/art.js';
import { submitGameRecord, formatRecordValue } from '../core/records.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';
import { leaveOnline } from '../views/online.js';

const SYMBOLS = ['🐱', '🐶', '🦊', '🐼', '🐸', '🦉', '🐙', '🦄', '🍓', '🍋', '🌸', '⭐'];
const SIZES = [
  { tiles: 16, cols: 4, label: '보통 · 8쌍' },
  { tiles: 20, cols: 4, label: '어려움 · 10쌍' },
];
const SOLO_OPTIONS = [60, 90, 120];
const TURN_OPTIONS = [0, 15, 30, 45];
const MEMORY = { cautious: 0.95, aggressive: 0.72, bluffer: 0.5 };

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function mountSamePicture(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const online = modeParam === 'online' && !!room;
  const mode = modeParam === 'local' ? 'local' : online ? 'online' : modeParam === 'ai' ? 'ai' : 'solo';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('samepicture');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    soloSec: Number(prefs.soloSec) || 90,
    turnSec: Number.isFinite(Number(prefs.turnSec)) ? Number(prefs.turnSec) : 30,
    sizeTiles: Number(prefs.size) || 16,
    names: { A: '', B: '' },
    tiles: [],
    flipped: [],
    score: { A: 0, B: 0 },
    moves: 0,
    turn: 'A',
    feed: [],
    lock: false,
    busy: false,
    thinking: false,
    finalWinner: null,
    aiMemory: new Map(),
    confirmArmed: false,
    resolvedAt: 0,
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
  const sizeCfg = () => SIZES.find((s) => s.tiles === S.sizeTiles) || SIZES[0];
  const totalPairs = () => sizeCfg().tiles / 2;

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
    return !S.busy && !S.thinking && !S.lock && (S.mode === 'local' || S.turn === seat);
  }

  function syncTimer() {
    if (dead || S.screen !== 'play') return;
    if (timer.paused) return;
    if (isSolo()) return;
    if (needsHumanNow()) {
      if (!timer.running) timer.start(S.turnSec);
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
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
    if (isSolo()) { endGame('시간 종료'); return; }
    if (!needsHumanNow()) { syncTimer(); return; }
    toast('시간 초과 · 턴을 넘깁니다', 1600);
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

  function buildTiles() {
    const pairs = totalPairs();
    const picks = shuffle(SYMBOLS).slice(0, pairs);
    const deck = shuffle([...picks, ...picks]);
    S.tiles = deck.map((sym) => ({ sym, matched: false, flipped: false }));
  }

  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('samepicture', { soloSec: S.soloSec, turnSec: S.turnSec, size: S.sizeTiles });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    buildTiles();
    S.score = { A: 0, B: 0 };
    S.moves = 0;
    S.flipped = [];
    S.feed = [];
    S.lock = false;
    S.busy = false;
    S.thinking = false;
    S.finalWinner = null;
    S.aiMemory = new Map();
    S.turn = 'A';
    S.screen = 'play';
    S.resolvedAt = 0;
    S.startedAt = Date.now();

    if (isSolo()) {
      feed(`타임어택 시작 — ${S.soloSec}초 · ${totalPairs()}쌍`, 'hl');
      paint();
      timer.start(S.soloSec);
    } else {
      feed(`${totalPairs()}쌍 승부 시작 — 짝을 맞히면 한 번 더`, 'hl');
      if (S.mode === 'local') S.busy = true;
      paint();
      if (S.mode === 'local') {
        (async () => {
          await showCurtain({
            name: nameOf(S.turn),
            tag: '첫 차례',
            text: '같은 그림 <b>두 장</b>을 뒤집으면 한 쌍입니다.<br>맞히면 한 번 더, 틀리면 턴이 넘어갑니다.',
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

  function matchedPairs() {
    return S.score.A + S.score.B;
  }

  function remainingPairs() {
    return totalPairs() - matchedPairs();
  }

  function beginTurn(p) {
    S.tiles.forEach((t) => { if (t && !t.matched) t.flipped = false; });
    S.turn = p;
    S.flipped = [];
    S.lock = false;
    S.busy = false;
    S.thinking = false;
    if (!isSolo()) timer.stop();
    paint();
    if (!isSolo() && S.mode === 'ai' && p === 'B') aiTurn();
  }

  async function passTurn(p, reason = '') {
    if (isSolo()) return;
    if (S.turn !== p) return;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      S.turn = other(p);
      sendAction({ t: 'pass', d: { reason }, seq });
      paint(false);
      return;
    }
    if (reason) feed(`${nameOf(p)} — ${reason}`, '');
    const next = other(p);
    if (S.mode === 'local') {
      S.busy = true;
      paint();
      await showCurtain({
        name: nameOf(next),
        tag: 'TURN CHANGE',
        text: '같은 그림 <b>두 장</b>을 뒤집으면 한 쌍입니다.<br>맞히면 한 번 더, 틀리면 턴이 넘어갑니다.',
        hint: '화면을 터치해 계속하세요',
      });
      if (dead) return;
      beginTurn(next);
    } else {
      beginTurn(next);
    }
  }

  function canFlip() {
    if (dead || S.screen !== 'play' || S.lock || S.busy) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.thinking) return false;
    if (S.flipped.length >= 2) return false;
    return isSolo() || S.mode === 'local' || S.turn === seat;
  }

  function flip(idx) {
    const t = S.tiles[idx];
    if (!t || t.matched || t.flipped) return false;
    t.flipped = true;
    S.flipped.push(idx);
    sfx.flip();
    return true;
  }

  function tryFlip(idx, actor) {
    if (dead || S.screen !== 'play' || S.lock || S.busy || S.thinking) return;
    if (S.flipped.length >= 2) return;
    if (!isSolo() && S.mode !== 'local' && S.turn !== actor) return;
    const t = S.tiles[idx];
    if (!t || t.matched || t.flipped) return;
    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return;
      // 낙관적 뒤집힘 반영 (그림은 호스트 스냅샷으로 공개)
      t.flipped = true;
      S.flipped.push(idx);
      const seq = actSync.nextSeq();
      sfx.flip();
      sendAction({ t: 'flip', d: { idx }, seq });
      paint(false);
      return;
    }
    if (!flip(idx)) return;
    observeAi(idx);
    paint();
    if (S.flipped.length === 2) resolvePair();
  }

  function observeAi(idx) {
    const t = S.tiles[idx];
    if (!t) return;
    const acc = MEMORY[S.persona] || 0.8;
    if (Math.random() < acc) S.aiMemory.set(idx, t.sym);
  }

  function forgetAi(idx) {
    S.aiMemory.delete(idx);
  }

  async function resolvePair() {
    if (S.flipped.length !== 2) return;
    S.lock = true;
    S.moves += 1;
    const [a, b] = S.flipped;
    paint();
    await wait(620);
    if (dead) return;
    const ta = S.tiles[a];
    const tb = S.tiles[b];
    if (ta.sym === tb.sym) {
      ta.matched = true;
      tb.matched = true;
      ta.flipped = false;
      tb.flipped = false;
      forgetAi(a);
      forgetAi(b);
      const p = isSolo() ? 'A' : S.turn;
      S.score[p] += 1;
      sfx.point();
      feed(`${nameOf(p)}: ${ta.sym} 짝! +1`, 'green');
      S.flipped = [];
      S.lock = false;
      paint();
      if (remainingPairs() <= 0) {
        endGame('모든 짝을 찾았습니다');
        return;
      }
      if (isSolo()) return;
      beginTurn(p);
      return;
    }
    feed(`아쉽습니다 — ${ta.sym} ${tb.sym}`, '');
    sfx.error();
    await wait(420);
    if (dead) return;
    ta.flipped = false;
    tb.flipped = false;
    S.flipped = [];
    S.lock = false;
    paint();
    if (isSolo()) return;
    passTurn(S.turn, '짝 실패');
  }

  function endGame(reason = '') {
    if (S.screen === 'result') return;
    clearTimers();
    timer.stop();
    S.screen = 'result';

    if (isSolo()) {
      const cleared = remainingPairs() <= 0;
      S.score.B = totalPairs();
      S.finalWinner = cleared ? 'A' : 'B';
      addMatch({
        gameId: 'samepicture',
        mode: 'ai',
        winner: cleared ? 'A' : 'B',
        scoreA: S.score.A,
        scoreB: totalPairs(),
        names: { A: nameOf('A'), B: `목표 ${totalPairs()}쌍` },
        meta: { personaName: '목표', solo: true, seconds: S.soloSec, moves: S.moves },
      });
      if (S.score.A >= totalPairs()) {
        const elapsedMs = Math.max(1000, Date.now() - (S.startedAt || Date.now()));
        const bucket = S.sizeTiles >= 20 ? 'size_20' : 'size_16';
        submitGameRecord({
          gameId: 'samepicture',
          bucket,
          value: elapsedMs,
          tieVal: S.moves,
          sub: `${S.moves}회 시도`,
        }).then((r) => {
          if (r && r.isNewBest) toast(`⚡ 최단시간 신기록! (${formatRecordValue('samepicture', elapsedMs)})`, 2600);
        }).catch(() => {});
      }
    } else {
      const w = S.score.A > S.score.B ? 'A' : S.score.B > S.score.A ? 'B' : 'draw';
      S.finalWinner = w;
      if (online) {
        finishOnlineMatch({
          room,
          gameId: 'samepicture',
          winner: w,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          extra: { pairs: totalPairs(), moves: S.moves },
        });
      } else {
        addMatch({
          gameId: 'samepicture',
          mode: S.mode,
          winner: w,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          meta: {
            persona: S.persona,
            personaName: S.mode === 'ai' ? persona().name : '돌려쓰기',
            pairs: totalPairs(),
            moves: S.moves,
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

  /* ======================================================================
     AI
     ====================================================================== */
  function knownPair() {
    const bySym = new Map();
    for (const [idx, sym] of S.aiMemory.entries()) {
      const t = S.tiles[idx];
      if (!t || t.matched) continue;
      if (!bySym.has(sym)) bySym.set(sym, []);
      bySym.get(sym).push(idx);
    }
    for (const [, list] of bySym.entries()) {
      if (list.length >= 2) return [list[0], list[1]];
    }
    return null;
  }

  function hiddenIndices(exclude = []) {
    const out = [];
    S.tiles.forEach((t, i) => {
      if (!t.matched && !t.flipped && !exclude.includes(i)) out.push(i);
    });
    return out;
  }

  function knownMatchFor(sym, exclude = []) {
    for (const [idx, s] of S.aiMemory.entries()) {
      if (s !== sym) continue;
      if (exclude.includes(idx)) continue;
      const t = S.tiles[idx];
      if (!t || t.matched || t.flipped) continue;
      return idx;
    }
    return -1;
  }

  async function aiTurn() {
    if (dead || isSolo() || S.mode !== 'ai' || S.turn !== 'B') return;
    if (S.lock) return;
    S.thinking = true;
    S.busy = true;
    paint();
    await wait(650 + Math.random() * 550);
    if (dead || S.turn !== 'B') return;

    let first = -1;
    const pair = knownPair();
    if (pair) first = pair[0];
    if (first < 0) {
      const hidden = hiddenIndices();
      if (!hidden.length) { S.thinking = false; S.busy = false; return; }
      first = hidden[Math.floor(Math.random() * hidden.length)];
    }
    flip(first);
    observeAi(first);
    S.thinking = false;
    paint();

    await wait(760);
    if (dead || S.turn !== 'B') return;

    const sym = S.tiles[first].sym;
    let second = knownMatchFor(sym, [first]);
    if (second < 0) {
      const hidden = hiddenIndices([first]);
      if (hidden.length) second = hidden[Math.floor(Math.random() * hidden.length)];
    }
    if (second < 0) { S.busy = false; S.lock = false; return; }
    flip(second);
    observeAi(second);
    S.busy = false;
    paint();

    await wait(520);
    if (dead) return;
    resolvePair();
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    return {
      gameId: 'samepicture',
      screen: S.screen,
      mode: 'online',
      tiles: S.tiles.map((t) => ({
        sym: (t.flipped || t.matched) ? t.sym : '·',
        matched: !!t.matched,
        flipped: !!t.flipped,
      })),
      flipped: S.flipped.slice(),
      score: { ...S.score },
      moves: S.moves,
      turn: S.turn,
      feed: S.feed.slice(),
      lock: S.lock,
      busy: !!S.busy,
      thinking: !!S.thinking,
      finalWinner: S.finalWinner,
      soloSec: S.soloSec,
      turnSec: S.turnSec,
      sizeTiles: S.sizeTiles,
      names: { ...S.names },
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'samepicture') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    Object.assign(S, snap);
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.moves === 0 && (snap.score.A + snap.score.B) === 0 && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'samepicture',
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
      toast(rejected.reason || '지금은 뒤집을 수 없습니다 — 화면이 갱신되었습니다', 2200);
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
        <div class="k">MEMORY DUEL</div>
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
    const rows = [['대전 방식', modeLabel()], ['타일', sizeCfg().label]];
    if (isSolo()) rows.push(['제한시간', `${S.soloSec}초`]);
    else rows.push(['매 턴 제한시간', S.turnSec > 0 ? `${S.turnSec}초` : '무제한']);
    rows.push(['플레이어', isSolo()
      ? st.players.me
      : S.mode === 'local'
        ? `${st.players.p1} · ${st.players.p2}`
        : `${st.players.me} vs AI · ${persona().name}`]);
    return rows;
  }

  function renderSetup() {
    shell(`
      ${head('같은 그림 찾기', isSolo() ? `${S.soloSec}초 타임어택` : `${totalPairs()}쌍 승부`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>기억이 곧 실력</h2>
          <p>뒤집힌 타일 중 <b>같은 그림 두 장</b>을 찾으면 한 쌍.<br>맞히면 한 번 더, 틀리면 상대에게 턴이 넘어갑니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>AI 기억력</b> — 신중형은 본 타일을 거의 다 기억하고, 공격형은 조금 흘리며, 블러핑형은 자주 잊습니다.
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
        지난 설정 — <b>${solo ? `${S.soloSec}초 타임어택` : `턴 ${S.turnSec > 0 ? `${S.turnSec}초` : '무제한'}`} · ${sizeCfg().label}</b>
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
        <p class="seg-note">AI가 한 번 본 타일을 얼마나 기억하는지는 성향마다 다릅니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">타일 수</div>
        <div class="seg">
          ${SIZES.map((s) => `<button type="button" data-size="${s.tiles}" class="${S.sizeTiles === s.tiles ? 'is-active gold' : ''}">${esc(s.label)}</button>`).join('')}
        </div>
      </div>

      ${solo ? `
        <div class="setup-block">
          <div class="lbl">제한시간</div>
          <div class="seg seg-3">
            ${SOLO_OPTIONS.map((s) => `<button type="button" data-solo="${s}" class="${S.soloSec === s ? 'is-active gold' : ''}">${s}초</button>`).join('')}
          </div>
          <p class="seg-note">시간 안에 모든 짝을 찾으면 기록 달성입니다.</p>
        </div>` : `
        <div class="setup-block">
          <div class="lbl">매 턴 제한시간</div>
          <div class="seg seg-4">
            ${TURN_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.turnSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
          </div>
          <p class="seg-note">내 차례에 두 장을 뒤집습니다. 시간이 끝나면 턴이 넘어갑니다.</p>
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
      title: '같은 그림 찾기 · 경기 설정',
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
          ctx.go('#/online?game=samepicture');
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
        S.turnSec = Number(tEl.dataset.timer) || 0;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const zEl = e.target.closest('[data-size]');
      if (zEl) {
        sfx.tap();
        S.sizeTiles = Number(zEl.dataset.size) || 16;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('samepicture');
      S.soloSec = Number(p.soloSec) || 90;
      S.turnSec = Number(p.turnSec) || 0;
      S.sizeTiles = Number(p.size) || 16;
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
      const total = totalPairs();
      const pct = Math.round((S.score.A / total) * 100);
      return `<div class="gh-score solo">
        <div class="gs-me"><span class="k">찾은 쌍</span><span class="v">${S.score.A}<small>/${total}</small></span></div>
        <div class="gs-goal">
          <div class="bar"><span class="b-win" style="width:${pct}%"></span></div>
          <span class="t">남은 ${remainingPairs()}쌍 · ${S.moves}번 시도</span>
        </div>
      </div>`;
    }
    return `<div class="gh-score">
      <div class="gs-side ${S.turn === 'A' ? 'is-turn' : ''}">
        <span class="k">${esc(nameOf('A'))}</span><span class="v">${S.score.A}</span>
      </div>
      <div class="gs-mid">남은 ${remainingPairs()}쌍</div>
      <div class="gs-side right ${S.turn === 'B' ? 'is-turn' : ''}">
        <span class="k">${esc(nameOf('B'))}</span><span class="v">${S.score.B}</span>
      </div>
    </div>`;
  }

  function gridHTML() {
    const cols = sizeCfg().cols;
    return `<div class="mm-grid" style="--cols:${cols}">
      ${S.tiles.map((t, i) => {
        const shown = !!(t.flipped || t.matched);
        const sIdx = SYMBOLS.indexOf(t.sym);
        return `<button class="mm-tile has-art is-25d ${t.matched ? 'is-matched' : ''} ${shown ? 'is-open' : ''}"
          data-tile="${i}" type="button" aria-label="${i + 1}번 타일"
          ${t.matched ? 'disabled' : ''}>
          <span class="mm-face mm-back">${cardBackOrnament('gold')}<span class="mm-idx">${i + 1}</span></span>
          <span class="mm-face mm-front">${shown && sIdx >= 0 ? renderMemoryCrest(sIdx) : ''}</span>
        </button>`;
      }).join('')}
    </div>`;
  }

  function statusHTML() {
    if (isSolo()) {
      return `<div class="mm-status">두 장을 뒤집어 같은 그림을 찾으세요. ${S.lock ? '확인 중…' : ''}</div>`;
    }
    if (S.mode === 'local') {
      return `<div class="mm-status">${esc(nameOf(S.turn))} 차례 — ${S.lock ? '확인 중…' : '두 장을 뒤집으세요'}</div>`;
    }
    return `<div class="mm-status">${S.turn === seat ? (S.lock ? '확인 중…' : '내 차례 — 두 장을 뒤집으세요') : '상대가 뒤집는 중…'}</div>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-6).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">아직 뒤집은 타일이 없습니다</div>'}</div>`;
  }

  function renderGame() {
    const sub = isSolo() ? `${S.soloSec}초 · ${totalPairs()}쌍` : `${totalPairs()}쌍 · ${S.moves}번째 시도`;
    const tb = isSolo()
      ? turnBannerHTML({ state: 'solo', label: '타임어택', detail: '같은 그림 두 장을 찾으세요' })
      : (S.turn === seat && !S.thinking)
        ? turnBannerHTML({ state: 'mine', detail: '같은 그림 타일 2장을 뒤집으세요' })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 타일을 뒤집는 중…` });
    shell(`
      ${head('같은 그림 찾기', sub)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      ${scoreRowHTML()}
      ${statusHTML()}
      ${gridHTML()}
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
      const cleared = w === 'A';
      title = cleared ? '기록 달성' : '시간 종료';
      sub = `${S.score.A} / ${totalPairs()}쌍 · ${S.moves}번 시도 (${S.soloSec}초)`;
    } else {
      title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : w === seat ? '승리' : '패배';
      sub = w === 'draw'
        ? '찾은 쌍이 같습니다. 한 판 더!'
        : `${nameOf(w)}님이 ${S.score.A} : ${S.score.B}로 이겼습니다.`;
    }
    const cls = w === 'draw' ? 'draw' : (!local && w !== seat) ? 'lose' : 'win';

    shell(`
      ${head('경기 결과', `${totalPairs()}쌍`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 12 }).map((_, i) => `<i style="--dx:${(Math.random() * 220 - 110).toFixed(0)}px;--dy:${(120 + Math.random() * 160).toFixed(0)}px;animation-delay:${(i * 0.05).toFixed(2)}s;background:${['#d9b65f', '#b49bff', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.score.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.score.B}</span><span class="l">${esc(isSolo() ? `목표 ${totalPairs()}` : nameOf('B'))}</span></div>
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
  function onClick(e) {
    const tileEl = e.target.closest('[data-tile]');
    if (tileEl) {
      if (!canFlip()) return;
      const idx = Number(tileEl.dataset.tile);
      tryFlip(idx, S.mode === 'local' ? S.turn : seat);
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
    if (a === 'rules') { sfx.tap(); openRules('samepicture'); return; }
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
        if (a.t === 'flip') tryFlip(Number(a.d && a.d.idx), 'B');
        else if (a.t === 'pass') passTurn('B', (a.d && a.d.reason) || '턴 넘김');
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
