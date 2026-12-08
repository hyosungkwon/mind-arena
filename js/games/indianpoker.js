/* ==========================================================================
   games/indianpoker.js — 인디언 포커 (Indian Poker)
   1~10 두 벌 · 내 카드는 못 보고 상대 카드만 보는 수싸움 심리전
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { cardBackOrnament, pokerRankCrest } from '../core/art.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';
import { leaveOnline } from '../views/online.js';

const MAX_ROUNDS = 10;
const MAX_RAISES = 2;
const TIMER_OPTIONS = [0, 15, 30, 60];
const CHIP_OPTIONS = [10, 20, 30];

const TUNING = {
  cautious: { betThresh: 0.74, margin: 0.17, bluff: 0.05, aggro: 0.0 },
  aggressive: { betThresh: 0.52, margin: 0.02, bluff: 0.22, aggro: 0.55 },
  bluffer: { betThresh: 0.58, margin: 0.08, bluff: 0.36, aggro: 0.35 },
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function fullDeck() {
  const d = [];
  for (let i = 1; i <= 10; i += 1) d.push(i, i);
  return d;
}

export function mountIndianPoker(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('indianpoker');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    startChips: Number(prefs.chips) || 20,
    endMode: prefs.end === 'chips' ? 'chips' : 'rounds',
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    stack: { A: Number(prefs.chips) || 20, B: Number(prefs.chips) || 20 },
    round: 1,
    drawPile: [],
    pool: [],
    cards: { A: null, B: null },
    committed: { A: 0, B: 0 },
    pot: 0,
    bet: 0,
    raises: 0,
    turn: 'A',
    lastAction: null,
    phase: 'deal',
    viewer: 'A',
    busy: false,
    thinking: false,
    betAmount: 1,
    feed: [],
    roundResult: null,
    finalWinner: null,
    showHint: false,
    reveal: false,
  };

  // 게스트는 첫 스냅샷이 도착할 때까지 턴 타이머를 돌리지 않는다(방 설정이 진실)
  if (online && room.seat === 'B') { S.timerSec = 0; }

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);
  const toCall = (p) => Math.max(0, S.bet - S.committed[p]);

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

  function needsHumanNow() {
    if (dead || S.screen !== 'play') return false;
    if (!(S.timerSec > 0)) return false;
    return canActNow(S.viewer) && !S.roundResult;
  }

  function syncTimer() {
    if (dead) return;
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
    if (canActNow(S.viewer)) return S.mode === 'local' ? `${nameOf(S.viewer)} 승부` : '승부 차례';
    return '대기';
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
    const p = S.viewer;
    const tc = toCall(p);
    if (tc === 0) {
      toast('시간 초과 · 자동 체크', 2200);
      act(p, 'check');
    } else {
      toast('시간 초과 · 자동 다이', 2200);
      act(p, 'fold');
    }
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
  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('indianpoker', { timer: S.timerSec, chips: S.startChips, end: S.endMode });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.stack = { A: S.startChips, B: S.startChips };
    S.round = 1;
    S.drawPile = shuffle(fullDeck());
    S.pool = fullDeck();
    S.feed = [];
    S.screen = 'play';
    S.finalWinner = null;
    S.roundResult = null;
    S.reveal = false;
    S.firstTurn = Math.random() < 0.5 ? 'A' : 'B';
    feed(`경기 시작 — 각 ${S.startChips}칩 · ${S.endMode === 'rounds' ? `최대 ${MAX_ROUNDS}라운드` : '칩 소진까지'}`, 'hl');
    dealRound();
  }

  function shouldEnd() {
    if (S.stack.A <= 0 || S.stack.B <= 0) return true;
    if (S.endMode === 'rounds' && S.round >= MAX_ROUNDS) return true;
    return false;
  }

  function feed(text, cls = '') {
    S.feed.push({ text, cls });
    if (S.feed.length > 40) S.feed.shift();
  }

  async function dealRound() {
    if (S.stack.A < 1 || S.stack.B < 1) { endGame(); return; }

    if (S.drawPile.length < 2) {
      S.drawPile = shuffle(fullDeck());
      S.pool = fullDeck();
      feed('카드 20장을 모두 사용해 새 덱을 섞었습니다', 'hl');
    }

    S.cards = { A: S.drawPile.pop(), B: S.drawPile.pop() };
    S.committed = { A: 1, B: 1 };
    S.stack.A -= 1;
    S.stack.B -= 1;
    S.pot = 2;
    S.bet = 1;
    S.raises = 0;
    S.roundResult = null;
    S.reveal = false;
    S.lastAction = null;
    S.phase = 'act';
    S.busy = false;
    S.thinking = false;
    const first = S.round % 2 === 1 ? S.firstTurn : other(S.firstTurn);
    S.turn = first;
    feed(`R${S.round} 앤티 1칩씩 · 팟 ${S.pot}`, '');

    if (S.mode === 'local') {
      S.viewer = first;
      S.busy = true;
      paint();
      await showCurtain({
        name: nameOf(first),
        tag: `ROUND ${S.round} · 승부 차례`,
        text: '상대 카드만 보입니다.<br><b>내 카드는 보이지 않습니다.</b>',
        hint: '화면을 터치해 카드를 확인하세요',
      });
      if (dead) return;
      S.busy = false;
      paint();
    } else {
      S.viewer = online ? seat : 'A';
      paint();
      if (S.mode === 'ai' && first === 'B') aiAct();
    }
  }

  function canActNow(viewer) {
    if (S.busy || S.thinking) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.phase !== 'act') return false;
    return viewer === S.turn;
  }

  /* ---------- 액션 ---------- */
  function logAct(p, text, cls = '') {
    feed(`${nameOf(p)}: ${text}`, cls);
  }

  function passTurn() {
    const next = other(S.turn);
    S.turn = next;
    if (online) {
      paint();
      return;
    }
    if (S.mode === 'ai') {
      if (next === 'B') aiAct();
      else paint();
    } else {
      passTo(next);
    }
  }

  async function passTo(p, tag = '승부 차례') {
    S.turn = p;
    S.busy = true;
    paint();
    await showCurtain({
      name: nameOf(p),
      tag: `ROUND ${S.round} · ${tag}`,
      text: '상대 카드만 보입니다.<br><b>내 카드는 보이지 않습니다.</b>',
      hint: '화면을 터치해 계속하세요',
    });
    if (dead) return;
    S.viewer = p;
    S.busy = false;
    paint();
  }

  function putIn(p, amount) {
    const amt = Math.min(amount, S.stack[p]);
    S.stack[p] -= amt;
    S.committed[p] += amt;
    S.pot += amt;
    return amt;
  }

  function act(p, type, amount = 1) {
    if (S.phase !== 'act' || S.turn !== p || S.busy) return;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      S.turn = other(p);
      sfx.tap();
      sendAction({ t: 'act', d: { a: type, amt: amount }, seq });
      paint(false);
      return;
    }
    const tc = toCall(p);

    if (type === 'check') {
      if (tc > 0) return;
      const wasCheck = S.lastAction && S.lastAction.type === 'check' && S.lastAction.player !== p;
      S.lastAction = { type: 'check', player: p };
      logAct(p, '체크');
      sfx.tap();
      if (wasCheck) showdown();
      else passTurn();
      return;
    }

    if (type === 'bet') {
      if (tc > 0) return;
      const opp = other(p);
      const amt = Math.min(Math.max(1, amount), S.stack[p], S.stack[opp]);
      if (amt < 1) return;
      putIn(p, amt);
      S.bet = S.committed[p];
      S.lastAction = { type: 'bet', player: p };
      logAct(p, `${amt}칩 승부`, 'green');
      sfx.chip();
      passTurn();
      return;
    }

    if (type === 'call') {
      if (tc <= 0) return;
      const paid = putIn(p, tc);
      if (paid < tc) {
        const opp = other(p);
        const refund = tc - paid;
        S.stack[opp] += refund;
        S.committed[opp] -= refund;
        S.pot -= refund;
      }
      logAct(p, `${paid}칩 콜`, 'green');
      sfx.chip();
      showdown();
      return;
    }

    if (type === 'raise') {
      if (tc <= 0) return;
      if (S.raises >= MAX_RAISES) return;
      const opp = other(p);
      const extra = Math.min(Math.max(1, amount), Math.max(0, S.stack[p] - tc), S.stack[opp]);
      if (extra < 1) return;
      const paid = putIn(p, tc + extra);
      S.bet = S.committed[p];
      S.raises += 1;
      S.lastAction = { type: 'raise', player: p };
      logAct(p, `${paid}칩 레이즈`, 'green');
      sfx.chip();
      passTurn();
      return;
    }

    if (type === 'fold') {
      const card = S.cards[p];
      const winner = other(p);
      S.stack[winner] += S.pot;
      logAct(p, `다이 — 카드 ${card}`, 'red');
      let penalty = 0;
      if (card === 10) {
        penalty = Math.min(10, S.stack[p]);
        S.stack[p] -= penalty;
        S.stack[winner] += penalty;
        logAct(p, `10 페널티 ${penalty}칩!`, 'red');
        toast('10을 들고 다이 — 10칩 페널티', 2400);
      }
      S.roundResult = { type: 'fold', winner, folder: p, penalty, aCard: S.cards.A, bCard: S.cards.B };
      finishRound();
      return;
    }
  }

  async function showdown() {
    const a = S.cards.A;
    const b = S.cards.B;
    let winner = 'draw';
    if (a > b) winner = 'A';
    else if (b > a) winner = 'B';
    if (winner === 'draw') {
      S.stack.A += S.committed.A;
      S.stack.B += S.committed.B;
      logAct('A', `쇼다운 ${a} : ${b} — 무승부`, '');
      feed('무승부 — 건 칩을 돌려받습니다', '');
    } else {
      S.stack[winner] += S.pot;
      logAct(winner, `쇼다운 ${winner === 'A' ? a : b} : ${winner === 'A' ? b : a} — 팟 ${S.pot} 획득`, 'green');
    }
    S.roundResult = { type: 'showdown', winner, aCard: a, bCard: b, pot: S.pot };
    finishRound();
  }

  function finishRound() {
    S.reveal = true;
    S.phase = 'round-end';
    S.thinking = false;
    // 공개된 카드 풀에서 제거
    removeFromPool(S.cards.A);
    removeFromPool(S.cards.B);
    if (S.roundResult && S.roundResult.type === 'fold') {
      sfx.lose();
    } else if (S.roundResult && S.roundResult.winner === 'A') sfx.point();
    else if (S.roundResult && S.roundResult.winner === 'B') sfx.tap();
    else sfx.draw();
    paint();
  }

  function removeFromPool(card) {
    const i = S.pool.indexOf(card);
    if (i >= 0) S.pool.splice(i, 1);
  }

  function nextRound() {
    if (shouldEnd()) {
      endGame();
      return;
    }
    S.round += 1;
    dealRound();
  }

  function endGame() {
    if (S.screen === 'result') return;
    clearTimers();
    S.screen = 'result';
    const w = S.stack.A > S.stack.B ? 'A' : S.stack.B > S.stack.A ? 'B' : 'draw';
    S.finalWinner = w;
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'indianpoker',
        winner: w,
        scoreA: S.stack.A,
        scoreB: S.stack.B,
        names: { ...S.names },
        extra: { rounds: S.round },
      });
    } else {
      addMatch({
        gameId: 'indianpoker',
        mode: S.mode,
        winner: w,
        scoreA: S.stack.A,
        scoreB: S.stack.B,
        names: { ...S.names },
        meta: { persona: S.persona, personaName: persona().name, rounds: S.round },
      });
    }
    if (w === 'draw') sfx.draw();
    else if (w === 'A' || S.mode === 'local') sfx.win();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     AI
     ====================================================================== */
  function candidatesForSelf(player) {
    // 자신의 카드 후보 = 아직 공개되지 않은 카드 − 상대가 공개한 카드 1장
    const seenCard = S.cards[other(player)];
    const arr = S.pool.slice();
    const i = arr.indexOf(seenCard);
    if (i >= 0) arr.splice(i, 1);
    return arr;
  }

  function equityFor(player) {
    const mine = candidatesForSelf(player);
    if (!mine.length) return 0.5;
    const opp = S.cards[other(player)];
    const better = mine.filter((v) => v > opp).length;
    const equal = mine.filter((v) => v === opp).length;
    return (better + equal * 0.5) / mine.length;
  }

  async function aiAct() {
    if (dead || S.phase !== 'act') return;
    S.thinking = true;
    S.turn = 'B';
    paint();
    await wait(720 + Math.random() * 640);
    if (dead || S.phase !== 'act') return;
    S.thinking = false;

    const tune = TUNING[S.persona] || TUNING.cautious;
    const eq = equityFor('B');
    const tc = toCall('B');
    const stack = S.stack.B;
    const potOdds = tc > 0 ? tc / (S.pot + tc) : 0;
    const rnd = Math.random();

    if (tc === 0) {
      if (stack < 1) { act('B', 'check'); return; }
      if (eq > tune.betThresh || rnd < tune.bluff) {
        const amt = eq > 0.8 ? 3 : eq > 0.65 ? 2 : 1;
        act('B', 'bet', Math.min(amt, stack));
      } else {
        act('B', 'check');
      }
      return;
    }

    const need = potOdds + tune.margin;
    const canRaise = S.raises < MAX_RAISES && stack > tc + 1 && eq > 0.82 && (tune.aggro > 0.5 || rnd < 0.35);
    if (canRaise) { act('B', 'raise', 1); return; }

    if (eq >= need || (tune.aggro > 0.4 && eq >= need - 0.09) || rnd < tune.bluff * 0.6) {
      act('B', 'call');
    } else {
      act('B', 'fold');
    }
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    const hideMine = !S.reveal && S.phase !== 'round-end' && S.screen === 'play';
    return {
      gameId: 'indianpoker',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      stack: { ...S.stack },
      cards: { A: S.cards.A, B: hideMine ? null : S.cards.B },
      committed: { ...S.committed },
      pot: S.pot,
      bet: S.bet,
      raises: S.raises,
      turn: S.turn,
      lastAction: S.lastAction,
      phase: S.phase,
      busy: !!S.busy,
      thinking: !!S.thinking,
      feed: S.feed.slice(),
      roundResult: S.roundResult,
      finalWinner: S.finalWinner,
      reveal: S.reveal,
      names: { ...S.names },
      startChips: S.startChips,
      endMode: S.endMode,
      timerSec: S.timerSec,
      pool: S.pool.slice(),
      drawPile: [],
      firstTurn: S.firstTurn,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'indianpoker') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const local = { betAmount: S.betAmount, confirmArmed: S.confirmArmed };
    Object.assign(S, snap, local);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.round === 1 && snap.phase === 'act' && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'indianpoker',
        winner: snap.finalWinner,
        scoreA: snap.stack.A,
        scoreB: snap.stack.B,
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
        <div class="k">INDIAN POKER</div>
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
      ['시작 칩', `각 ${S.startChips}칩`],
      ['종료 조건', S.endMode === 'rounds' ? `${MAX_ROUNDS}라운드` : '칩 소진까지'],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('인디언 포커', `${S.startChips}칩 · ${S.endMode === 'rounds' ? `${MAX_ROUNDS}라운드` : '칩 소진까지'}`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>어떻게 겨룰까요?</h2>
          <p>내 카드는 보이지 않고 <b>상대 카드만</b> 보입니다.<br>승부로 상대를 흔들고, 팟을 가져가세요.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>10 페널티</b> — 10을 들고 다이하면 추가로 10칩을 상대에게 줍니다.
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <div style="height:6px"></div>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </div>
    `);
  }

  /* ---------- 경기 설정 시트 ---------- */
  function sheetBodyHTML() {
    const local = S.mode === 'local';
    const st = loadState();
    const p = matchPrefs('indianpoker');
    return `
      <div class="ms-quick-note">
        지난 경기 설정 — <b>${p.timer > 0 ? `${p.timer}초` : '무제한'}</b> ·
        <b>${p.chips}칩</b> · <b>${p.end === 'chips' ? '칩 소진까지' : `${MAX_ROUNDS}라운드`}</b>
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
        <p class="seg-note">승부 차례가 오면 카운트다운이 시작됩니다. 시간이 끝나면 체크할 수 있으면 자동 체크, 콜할 금액이 있으면 자동 다이입니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">시작 칩</div>
        <div class="seg seg-3">
          ${CHIP_OPTIONS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">종료 조건</div>
        <div class="seg">
          <button type="button" data-end="rounds" class="${S.endMode === 'rounds' ? 'is-active gold' : ''}">${MAX_ROUNDS}라운드</button>
          <button type="button" data-end="chips" class="${S.endMode === 'chips' ? 'is-active gold' : ''}">칩 소진까지</button>
        </div>
        <p class="seg-note">칩 소진까지를 고르면 한쪽 칩이 0이 될 때까지 계속합니다. 앤티로 칩이 줄어드니 대략 시작 칩 수 안팎의 라운드에서 끝납니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 차례마다 커튼이 뜹니다. 내 카드는 커튼을 넘긴 뒤에도 보이지 않습니다.`
            : `<b>${esc(st.players.me)}</b> vs <b>AI · ${esc(persona().name)}</b>`}
          <br>앤티는 라운드마다 1칩씩입니다.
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
      title: '인디언 포커 · 경기 설정',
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
          ctx.go('#/online?game=indianpoker');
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
        S.timerSec = Number(tEl.dataset.timer) || 0;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const cEl = e.target.closest('[data-chips]');
      if (cEl) {
        sfx.tap();
        S.startChips = Number(cEl.dataset.chips) || 20;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const eEl = e.target.closest('[data-end]');
      if (eEl) {
        sfx.tap();
        S.endMode = eEl.dataset.end === 'chips' ? 'chips' : 'rounds';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('indianpoker');
      S.timerSec = Number(p.timer) || 0;
      S.startChips = Number(p.chips) || 20;
      S.endMode = p.end === 'chips' ? 'chips' : 'rounds';
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newGame();
    });
  }

  /* ---------- 게임 ---------- */
  function cardHTML(p) {
    const card = S.cards[p];
    const known = S.reveal || S.phase === 'round-end' ? true : p !== S.viewer;
    if (card == null) return `<div class="pcard hidden has-art">${cardBackOrnament('gold')}<span class="pc-q">?</span></div>`;
    if (!known) {
      return `<div class="pcard hidden has-art">${cardBackOrnament('violet')}<span class="pc-q">?</span><span class="pc-tag">MY CARD</span></div>`;
    }
    const res = S.roundResult;
    let glow = '';
    if (res && S.phase === 'round-end') {
      if (res.type === 'showdown') {
        if (res.winner === p) glow = 'win-glow';
        else if (res.winner !== 'draw') glow = 'lose-glow';
      } else if (res.type === 'fold') {
        glow = res.folder === p ? 'lose-glow' : 'win-glow';
      }
    }
    const tierCls = card >= 10 ? 'is-ten' : card >= 8 ? 'is-high' : '';
    return `<div class="pcard face has-art flip ${tierCls} ${glow}">
      ${pokerRankCrest(card)}
      <span class="pc-pip-tl">${card}</span>
      <span class="pc-num">${card}</span>
      <span class="pc-suit">${card === 10 ? 'ROYAL' : '/10'}</span>
      <span class="pc-pip-br">${card}</span>
    </div>`;
  }

  function controlsHTML() {
    if (S.roundResult) {
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>라운드 결과</span><span class="to-call">R${S.round}</span></div>
        <button class="btn btn-gold btn-block btn-lg" data-act="next-round" type="button">
          ${shouldEnd() ? '경기 결과 보기' : '다음 라운드'}
        </button>
      </div>`;
    }
    if (S.phase !== 'act') return '';

    const v = S.viewer;
    if (S.thinking) {
      return `<div class="ip-controls"><div class="feed-empty">상대가 고민 중입니다…</div></div>`;
    }
    if (!canActNow(v)) {
      return `<div class="ip-controls"><div class="feed-empty">${esc(nameOf(S.turn))}님의 차례입니다…</div></div>`;
    }

    const tc = toCall(v);
    const stack = S.stack[v];
    const amounts = [1, 2, 3, 5].filter((a) => a <= Math.max(1, stack));

    if (tc === 0) {
      const canBet = stack >= 1 && S.stack[other(v)] >= 1;
      const maxBet = Math.min(stack, S.stack[other(v)]);
      const betAmts = [1, 2, 3, 5].filter((a) => a <= Math.max(1, maxBet));
      if (canBet && S.betAmount > maxBet) S.betAmount = maxBet;
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 승부</span><span class="to-call zero">${canBet ? '체크 가능' : '올인 상태 · 체크만 가능'}</span></div>
        ${canBet ? `<div class="bet-amount">
          <span class="lbl">승부</span>
          <div class="bet-chips">
            ${betAmts.map((a) => `<button class="bet-chip ${a === S.betAmount ? 'is-active' : ''}" data-amt="${a}" type="button">${a}</button>`).join('')}
          </div>
        </div>` : ''}
        <div class="ip-btns">
          <button class="btn btn-ghost" data-act="check" type="button">체크</button>
          <button class="btn btn-gold" data-act="bet" type="button" ${canBet ? '' : 'disabled'}>${S.betAmount}칩 승부</button>
        </div>
      </div>`;
    }

    const canRaise = S.raises < MAX_RAISES && stack > tc && stack - tc >= 1;
    return `<div class="ip-controls">
      <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 콜 금액</span><span class="to-call">${tc}칩</span></div>
      ${canRaise ? `<div class="bet-amount">
        <span class="lbl">레이즈 +</span>
        <div class="bet-chips">
          ${amounts.map((a) => `<button class="bet-chip ${a === S.betAmount ? 'is-active' : ''}" data-amt="${a}" type="button">${a}</button>`).join('')}
        </div>
      </div>` : ''}
      <div class="ip-btns three">
        <button class="btn btn-fold" data-act="fold" type="button">다이</button>
        <button class="btn btn-call" data-act="call" type="button">콜 ${Math.min(tc, stack)}</button>
        <button class="btn btn-raise" data-act="raise" type="button" ${canRaise ? '' : 'disabled'}>레이즈</button>
      </div>
    </div>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-9).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기록이 없습니다</div>'}</div>`;
  }

  function hintHTML() {
    if (S.phase !== 'act' || S.roundResult) return '';
    const v = S.viewer;
    const cand = candidatesForSelf(v);
    const opp = S.cards[other(v)];
    if (opp == null || !cand.length) return '';
    const better = cand.filter((x) => x > opp).length;
    const equal = cand.filter((x) => x === opp).length;
    const pct = Math.round(((better + equal * 0.5) / cand.length) * 100);
    return `<details class="log-box" ${S.showHint ? 'open' : ''} data-hint>
      <summary>확률 힌트 · 내 카드가 이길 확률<span class="chev">▾</span></summary>
      <div class="infer-wrap">
        <div style="display:flex;align-items:center;gap:12px">
          <div style="font-family:var(--font-display);font-size:26px;color:var(--gold)">${pct}%</div>
          <div style="flex:1">
            <div class="bar"><span class="b-win" style="width:${pct}%"></span></div>
            <p class="infer-note">상대 카드 <b style="color:var(--ink)">${opp}</b> · 남은 카드 ${cand.length}장 기준. 아직 공개되지 않은 카드만 셉니다.</p>
          </div>
        </div>
      </div>
    </details>`;
  }

  function renderGame() {
    const v = S.viewer;
    const res = S.roundResult;
    let subText = '';
    if (res) {
      if (res.type === 'fold') {
        subText = `${esc(nameOf(res.folder))} 다이${res.penalty ? ` · 10 페널티 ${res.penalty}칩` : ''} — <b>${esc(nameOf(res.winner))}</b> 팟 획득`;
      } else if (res.winner === 'draw') {
        subText = `쇼다운 무승부 — ${res.aCard} : ${res.bCard}`;
      } else {
        subText = `쇼다운 <b>${esc(nameOf(res.winner))}</b> 승리 — ${res.aCard} : ${res.bCard}`;
      }
    } else {
      subText = S.phase === 'act'
        ? `${esc(nameOf(S.turn))} 차례 · 팟 <b>${S.pot}</b>칩`
        : '카드를 나눠주는 중…';
    }

    const tb = res
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 판을 진행하세요' })
      : canActNow(v)
        ? turnBannerHTML({ state: 'mine', detail: `팟 ${S.pot}칩 · 체크 / 승부 / 콜 / 다이 선택` })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 승부 중…` });

    shell(`
      ${head('인디언 포커', `R${S.round}${S.endMode === 'rounds' ? `/${MAX_ROUNDS}` : ''}`)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      <div class="ip-wrap">
        <div class="ip-table">
          <div class="ip-seats">
            <div class="seat ${S.turn === 'A' && S.phase === 'act' && !res ? 'is-turn' : ''}">
              <span class="s-name">${esc(nameOf('A'))}</span>
              <span class="s-stack">${S.stack.A}<small>칩</small></span>
            </div>
            <div class="pot-pill"><span class="p-lbl">POT</span><span class="p-val">${S.pot}</span></div>
            <div class="seat right ${S.turn === 'B' && S.phase === 'act' && !res ? 'is-turn' : ''}">
              <span class="s-name">${esc(nameOf('B'))}</span>
              <span class="s-stack">${S.stack.B}<small>칩</small></span>
            </div>
          </div>

          <div class="ip-cards">
            <div class="ip-card-slot">
              <span class="cap">${esc(nameOf('A'))}</span>
              ${cardHTML('A')}
            </div>
            <div class="ip-card-slot">
              <span class="cap">${esc(nameOf('B'))}</span>
              ${cardHTML('B')}
            </div>
          </div>
          <div class="ip-sub">${subText}</div>
        </div>

        ${controlsHTML()}
        ${hintHTML()}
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
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : w === seat ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && w !== seat) ? 'lose' : 'win';
    const sub = w === 'draw'
      ? '칩이 같습니다. 다시 겨뤄보세요.'
      : `${nameOf(w)}님이 ${Math.max(S.stack.A, S.stack.B)} : ${Math.min(S.stack.A, S.stack.B)}로 이겼습니다. (${S.round}라운드)`;

    shell(`
      ${head('경기 결과', `${S.round}라운드${S.endMode === 'rounds' ? ` · ${MAX_ROUNDS}라운드 상한` : ' · 칩 소진'}`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 12 }).map((_, i) => `<i style="--dx:${(Math.random() * 220 - 110).toFixed(0)}px;--dy:${(120 + Math.random() * 160).toFixed(0)}px;animation-delay:${(i * 0.05).toFixed(2)}s;background:${['#d9b65f', '#b49bff', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.stack.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.stack.B}</span><span class="l">${esc(nameOf('B'))}</span></div>
        </div>
        <div class="rs-recap">
          <div class="rc-head">경기 기록</div>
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
  function onClick(e) {
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const a = actEl.dataset.act;
      if (a === 'back' || a === 'lobby') {
        sfx.tap();
        if (online) { backToRoom(ctx, room); return; }
        ctx.go('#/lobby');
        return;
      }
      if (a === 'rules') { sfx.tap(); openRules('indianpoker'); return; }
      if (a === 'start') {
        sfx.tap();
        if (online) return;
        newGame();
        return;
      }
      if (a === 'options') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        openSetupSheet();
        return;
      }
      if (a === 'next-round') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'next', seq: actSync.nextSeq() }); paint(false); return; }
        if (shouldEnd()) endGame();
        else nextRound();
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
      if (['check', 'bet', 'call', 'raise', 'fold'].includes(a)) {
        if (!canActNow(S.viewer)) return;
        act(S.viewer, a, S.betAmount);
        return;
      }
    }

    const amtEl = e.target.closest('[data-amt]');
    if (amtEl) {
      sfx.tap();
      S.betAmount = Number(amtEl.dataset.amt);
      paint();
      return;
    }
  }

  function confirmRestart() {
    // 간단 확인: 진행 중이면 한 번 더 눌러야 초기화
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
        if (a.t === 'act') act('B', a.d && a.d.a, Number((a.d && a.d.amt) || 1));
        else if (a.t === 'next' && S.roundResult) {
          if (shouldEnd()) endGame();
          else nextRound();
        } else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newGame(); }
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
