/* ==========================================================================
   games/twosidepoker.js — 양면 포커 (Two-Sided Poker)
   앞면 1~10 · 뒷면 1~10 이 짝지어진 20장.
   내 뒷면과 상대 앞면만 보이는 상태에서, 앞면/양면 승부로 겨루는 심리전.
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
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
  cautious: { front: 0.63, both: 0.34, margin: 0.07, bluff: 0.04, raiseP: 0.14 },
  aggressive: { front: 0.5, both: 0.25, margin: 0.0, bluff: 0.22, raiseP: 0.48 },
  bluffer: { front: 0.55, both: 0.3, margin: 0.02, bluff: 0.32, raiseP: 0.34 },
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function numberPool() {
  const out = [];
  for (let i = 1; i <= 10; i += 1) out.push(i, i);
  return out;
}

/* 앞면·뒷면 숫자를 무작위로 짝지은 20장 */
function buildDeck() {
  const fronts = shuffle(numberPool());
  const backs = shuffle(numberPool());
  return fronts.map((f, i) => ({ f, b: backs[i] }));
}

export function mountTwoSidePoker(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('twosidepoker');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    startChips: Number(prefs.chips) || 20,
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    deck: [],
    used: [],
    stack: { A: 0, B: 0 },
    round: 1,
    firstTurn: 'A',
    cards: { A: null, B: null },
    committed: { A: 0, B: 0 },
    pot: 0,
    bet: 0,
    raises: 0,
    turn: 'A',
    side: 'front',
    sideOwner: null,
    lastAction: null,
    phase: 'deal',
    viewer: 'A',
    busy: false,
    thinking: false,
    betAmount: 1,
    declare: 'front',
    feed: [],
    roundResult: null,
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
    if (canActNow(S.viewer)) return S.mode === 'local' ? `${nameOf(S.viewer)} 차례` : '승부 차례';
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
    if (toCall(p) === 0) {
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
     확률 계산 — 내 뒷면·상대 앞면만 아는 상태의 남은 덱 분포
     ====================================================================== */
  function available() {
    return S.deck.filter((c) => !S.used.includes(c));
  }

  function oddsFor(p) {
    const avail = available();
    const myCard = S.cards[p];
    const oppCard = S.cards[other(p)];
    if (!myCard || !oppCard) {
      return { front: 0.5, back: 0.5, both: 0.25, oppBoth: 0.25, n: 0 };
    }
    const myBack = myCard.b;
    const oppFront = oppCard.f;
    // 비공개 정보 누설 방지: 남은 덱의 실제 (앞,뒤) 짝이 아니라 공개된 값만 제외한 독립 풀 분포로 계산
    const unseenFronts = avail.map((c) => c.f);
    const fi = unseenFronts.indexOf(oppFront);
    if (fi >= 0) unseenFronts.splice(fi, 1);
    const unseenBacks = avail.map((c) => c.b);
    const bi = unseenBacks.indexOf(myBack);
    if (bi >= 0) unseenBacks.splice(bi, 1);

    const nf = unseenFronts.length || 1;
    const nb = unseenBacks.length || 1;
    let fWin = 0;
    let fTie = 0;
    let fLose = 0;
    for (const f of unseenFronts) {
      if (f > oppFront) fWin += 1;
      else if (f === oppFront) fTie += 1;
      else fLose += 1;
    }
    let bWin = 0;
    let bTie = 0;
    let bLose = 0;
    for (const b of unseenBacks) {
      if (myBack > b) bWin += 1;
      else if (myBack === b) bTie += 1;
      else bLose += 1;
    }
    const front = (fWin + fTie * 0.5) / nf;
    const back = (bWin + bTie * 0.5) / nb;
    const both = (fWin / nf) * (bWin / nb);
    const oppBoth = (fLose / nf) * (bLose / nb);
    return { front, back, both, oppBoth, n: nf * nb };
  }

  /* ======================================================================
     경기 진행
     ====================================================================== */
  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('twosidepoker', { timer: S.timerSec, chips: S.startChips });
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
    S.deck = buildDeck();
    S.used = [];
    S.feed = [];
    S.screen = 'play';
    S.finalWinner = null;
    S.roundResult = null;
    S.firstTurn = Math.random() < 0.5 ? 'A' : 'B';
    feed(`경기 시작 — 각 ${S.startChips}칩 · 최대 ${MAX_ROUNDS}라운드`, 'hl');
    dealRound();
  }

  function shouldEnd() {
    if (S.stack.A <= 0 || S.stack.B <= 0) return true;
    if (S.round >= MAX_ROUNDS) return true;
    return false;
  }

  function feed(text, cls = '') {
    S.feed.push({ text, cls });
    if (S.feed.length > 44) S.feed.shift();
  }

  function drawCard(exclude = null) {
    if (!S.deck.some((c) => !S.used.includes(c) && c !== exclude)) {
      S.deck = buildDeck();
      S.used = [];
      feed('덱을 다시 섞었습니다', '');
    }
    const pool = S.deck.filter((c) => !S.used.includes(c) && c !== exclude);
    return pool[Math.floor(Math.random() * pool.length)];
  }

  async function dealRound() {
    if (S.stack.A < 1 || S.stack.B < 1) { endGame(); return; }

    const a = drawCard();
    const b = drawCard(a);
    S.cards = { A: a, B: b };
    S.committed = { A: 1, B: 1 };
    S.stack.A -= 1;
    S.stack.B -= 1;
    S.pot = 2;
    S.bet = 1;
    S.raises = 0;
    S.side = 'front';
    S.sideOwner = null;
    S.roundResult = null;
    S.lastAction = null;
    S.phase = 'act';
    S.busy = false;
    S.thinking = false;
    S.declare = 'front';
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
        text: '내 <b>뒷면</b>과 상대의 <b>앞면</b>만 보입니다.',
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
      text: '내 <b>뒷면</b>과 상대의 <b>앞면</b>만 보입니다.',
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

  function act(p, type, amount = 1, side = null) {
    if (S.phase !== 'act' || S.turn !== p || S.busy) return;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return;
      const seq = actSync.nextSeq();
      S.turn = other(p);
      sfx.tap();
      sendAction({ t: 'act', d: { a: type, amt: amount, side: side || S.declare }, seq });
      paint(false);
      return;
    }
    const tc = toCall(p);
    const declare = side === 'both' ? 'both' : side === 'front' ? 'front' : S.declare;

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
      S.side = declare;
      S.sideOwner = p;
      S.lastAction = { type: 'bet', player: p, side: declare };
      logAct(p, `${amt}칩 승부 · ${declare === 'both' ? '양면' : '앞면'} 승부`, 'green');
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
      S.side = declare;
      S.sideOwner = p;
      S.raises += 1;
      S.lastAction = { type: 'raise', player: p, side: declare };
      logAct(p, `${paid}칩 레이즈 · ${declare === 'both' ? '양면' : '앞면'} 승부`, 'green');
      sfx.chip();
      passTurn();
      return;
    }

    if (type === 'fold') {
      const winner = other(p);
      const potValue = S.pot;
      S.stack[winner] += potValue;
      logAct(p, '다이', 'red');
      S.pot = 0;
      S.roundResult = { type: 'fold', winner, folder: p, pot: potValue };
      finishRound();
    }
  }

  function showdown() {
    const a = S.cards.A;
    const b = S.cards.B;
    const owner = S.sideOwner;
    const side = owner ? S.side : 'front';
    const frontCmp = a.f === b.f ? 0 : a.f > b.f ? 1 : -1;
    const backCmp = a.b === b.b ? 0 : a.b > b.b ? 1 : -1;
    let winner = 'draw';

    if (side === 'both') {
      const ownerWinsBoth = owner === 'A'
        ? (a.f > b.f && a.b > b.b)
        : (b.f > a.f && b.b > a.b);
      winner = ownerWinsBoth ? owner : other(owner);
    } else if (frontCmp > 0) winner = 'A';
    else if (frontCmp < 0) winner = 'B';

    const potValue = S.pot;
    if (winner === 'draw') {
      S.stack.A += S.committed.A;
      S.stack.B += S.committed.B;
      feed(`쇼다운 앞면 ${a.f} : ${b.f} — 무승부, 건 칩 반환`, '');
    } else {
      S.stack[winner] += potValue;
      logAct(winner, `쇼다운 팟 ${potValue} 획득`, 'green');
    }
    S.pot = 0;
    S.roundResult = {
      type: 'showdown', winner, side, owner, frontCmp, backCmp,
      aCard: a, bCard: b, pot: potValue,
    };
    finishRound();
  }

  function finishRound() {
    S.phase = 'round-end';
    S.thinking = false;
    S.used.push(S.cards.A, S.cards.B);
    const res = S.roundResult;
    if (!res) return;
    if (res.type === 'fold' || res.winner === 'A') sfx.point();
    else if (res.winner === 'B') sfx.tap();
    else sfx.draw();
    paint();
  }

  function nextRound() {
    if (shouldEnd()) { endGame(); return; }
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
        gameId: 'twosidepoker',
        winner: w,
        scoreA: S.stack.A,
        scoreB: S.stack.B,
        names: { ...S.names },
        extra: { rounds: Math.min(S.round, MAX_ROUNDS) },
      });
    } else {
      addMatch({
        gameId: 'twosidepoker',
        mode: S.mode,
        winner: w,
        scoreA: S.stack.A,
        scoreB: S.stack.B,
        names: { ...S.names },
        meta: { persona: S.persona, personaName: persona().name, rounds: Math.min(S.round, MAX_ROUNDS) },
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
  async function aiAct() {
    if (dead || S.phase !== 'act' || S.turn !== 'B') return;
    S.thinking = true;
    paint();
    await wait(700 + Math.random() * 620);
    if (dead || S.phase !== 'act' || S.turn !== 'B') return;
    S.thinking = false;

    const tune = TUNING[S.persona] || TUNING.cautious;
    const o = oddsFor('B');
    const tc = toCall('B');
    const stack = S.stack.B;
    const rnd = Math.random();

    let pFront = o.front;
    let pBoth = o.both;
    if (S.sideOwner === 'A' && S.side === 'both') {
      // 상대가 양면을 선언 → 내가 콜하면 상대가 두 판 모두 이겨야 내가 진다
      pFront = 1 - o.oppBoth;
      pBoth = pFront;
    }

    if (tc === 0) {
      if (stack < 1) { act('B', 'check'); return; }
      let side = 'front';
      let amt = 1;
      if (pBoth > tune.both) {
        side = 'both';
        amt = pBoth > 0.45 ? 3 : 2;
      } else if (pFront > tune.front || rnd < tune.bluff) {
        side = 'front';
        amt = pFront > 0.8 ? 3 : pFront > 0.66 ? 2 : 1;
      } else {
        act('B', 'check');
        return;
      }
      // 블러핑형은 가끔 반대 면을 선언한다
      if (S.persona === 'bluffer' && Math.random() < 0.22) {
        side = side === 'both' ? 'front' : 'both';
      }
      act('B', 'bet', Math.min(amt, stack), side);
      return;
    }

    const potOdds = tc / (S.pot + tc);
    const need = potOdds + tune.margin;
    const eq = pFront;

    if (eq >= need || (tune.margin === 0 && eq >= need - 0.06) || rnd < tune.bluff * 0.5) {
      const strong = eq > 0.78 && S.raises < MAX_RAISES && stack > tc + 1 && Math.random() < tune.raiseP;
      if (strong) {
        const side = pBoth > 0.5 ? 'both' : 'front';
        act('B', 'raise', 1, side);
      } else {
        act('B', 'call');
      }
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
    const revealed = !!S.roundResult || S.phase === 'round-end' || S.screen === 'result';
    const a = S.cards.A;
    const b = S.cards.B;
    return {
      gameId: 'twosidepoker',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      stack: { ...S.stack },
      cards: {
        A: a ? { f: a.f, b: revealed ? a.b : null } : null,
        B: b ? { f: revealed ? b.f : null, b: b.b } : null,
      },
      committed: { ...S.committed },
      pot: S.pot,
      bet: S.bet,
      raises: S.raises,
      turn: S.turn,
      side: S.side,
      sideOwner: S.sideOwner,
      lastAction: S.lastAction,
      phase: S.phase,
      busy: !!S.busy,
      thinking: !!S.thinking,
      feed: S.feed.slice(),
      roundResult: S.roundResult,
      finalWinner: S.finalWinner,
      names: { ...S.names },
      startChips: S.startChips,
      timerSec: S.timerSec,
      deck: [],
      used: [],
      guestOdds: !revealed && S.screen === 'play' ? oddsFor('B') : null,
      firstTurn: S.firstTurn,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'twosidepoker') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const local = { betAmount: S.betAmount, declare: S.declare, confirmArmed: S.confirmArmed };
    Object.assign(S, snap, local);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.round === 1 && snap.phase === 'act' && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'twosidepoker',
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
        <div class="k">TWO-SIDED POKER</div>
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
      ['라운드', `최대 ${MAX_ROUNDS}라운드`],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('양면 포커', `${S.startChips}칩 · ${MAX_ROUNDS}라운드`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>어느 면에 걸겠습니까?</h2>
          <p>내 <b>뒷면</b>과 상대의 <b>앞면</b>만 보입니다.<br>앞면 승부인지, 양면 승부인지 선언하며 팟을 키우세요.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>양면 승부</b> — 건 쪽이 앞면·뒷면을 <b>모두</b> 이겨야 팟을 가져갑니다.
          무승부도 이긴 것으로 치지 않습니다.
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
    const p = matchPrefs('twosidepoker');
    return `
      <div class="ms-quick-note">
        지난 경기 설정 — <b>${p.timer > 0 ? `${p.timer}초` : '무제한'}</b> ·
        <b>${p.chips}칩</b>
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
        <p class="seg-note">승부 차례가 오면 카운트다운이 시작됩니다. 시간이 끝나면 체크할 수 있으면 자동 체크, 콜할 칩이 있으면 자동 다이입니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">시작 칩</div>
        <div class="seg seg-3">
          ${CHIP_OPTIONS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 차례마다 커튼이 뜹니다. 내 앞면은 나도 볼 수 없습니다.`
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
      title: '양면 포커 · 경기 설정',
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
          ctx.go('#/online?game=twosidepoker');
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
      }
    });

    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('twosidepoker');
      S.timerSec = Number(p.timer) || 0;
      S.startChips = Number(p.chips) || 20;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newGame();
    });
  }

  /* ---------- 게임 ---------- */
  function halfHTML(p, face, revealed) {
    const card = S.cards[p];
    if (!card) return '';
    const mine = p === S.viewer;
    const shown = revealed ? card[face] : face === 'b' ? (mine ? card.b : null) : (mine ? null : card.f);
    let battle = '';
    if (revealed && S.roundResult && S.roundResult.type === 'showdown') {
      const cmp = face === 'f' ? S.roundResult.frontCmp : S.roundResult.backCmp;
      const higher = p === 'A' ? cmp > 0 : cmp < 0;
      battle = cmp === 0 ? '<span class="tp-battle tie" aria-hidden="true">=</span>'
        : `<span class="tp-battle ${higher ? 'a' : 'b'}" aria-hidden="true">${higher ? '▲' : '▼'}</span>`;
    }
    return `<div class="tp-half ${face === 'f' ? 'front' : 'back'} has-art ${shown == null ? 'is-hidden' : ''}">
      ${shown == null ? cardBackOrnament(face === 'f' ? 'cyan' : 'gold') : pokerRankCrest(shown)}
      <span class="tp-face-lbl">${face === 'f' ? '앞면' : '뒷면'}</span>
      <span class="tp-num">${shown == null ? '?' : shown}</span>
      <span class="tp-tag">${shown == null ? (mine ? '내 눈에 안 보임' : '상대만 봄') : face === 'b' ? (mine ? '내 패' : '상대 패') : (mine ? '상대에게 보임' : '내가 봄')}</span>
      ${battle}
    </div>`;
  }

  function cardHTML(p) {
    const res = S.roundResult;
    const revealed = !!res;
    let glow = '';
    if (res) {
      if (res.type === 'fold') glow = res.folder === p ? 'lose-glow' : 'win-glow';
      else if (res.winner === p) glow = 'win-glow';
      else if (res.winner !== 'draw') glow = 'lose-glow';
    }
    const mine = p === S.viewer;
    return `<div class="tp-card ${mine ? 'is-mine' : ''} ${glow}">
      ${halfHTML(p, 'f', revealed)}
      ${halfHTML(p, 'b', revealed)}
    </div>`;
  }

  function sideLabel(s) {
    return s === 'both' ? '양면 승부' : '앞면 승부';
  }

  function controlsHTML() {
    if (S.roundResult) {
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>라운드 결과</span><span class="to-call">R${S.round}</span></div>
        <button class="btn btn-gold btn-block btn-lg" data-act="next-round" type="button">
          ${S.round >= MAX_ROUNDS || S.stack.A <= 0 || S.stack.B <= 0 ? '경기 결과 보기' : '다음 라운드'}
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
    const amounts = [1, 2, 3].filter((a) => a <= Math.max(1, stack));
    const declareSeg = `<div class="tp-declare">
      <span class="lbl">승부 방식</span>
      <div class="seg">
        <button type="button" data-declare="front" class="${S.declare === 'front' ? 'is-active gold' : ''}">앞면 승부</button>
        <button type="button" data-declare="both" class="${S.declare === 'both' ? 'is-active gold' : ''}">양면 승부</button>
      </div>
      <p class="seg-note">양면은 앞면·뒷면을 모두 이겨야 팟을 가져갑니다.</p>
    </div>`;

    if (tc === 0) {
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 승부</span><span class="to-call zero">체크 가능</span></div>
        ${declareSeg}
        <div class="bet-amount">
          <span class="lbl">승부</span>
          <div class="bet-chips">
            ${amounts.map((a) => `<button class="bet-chip ${a === S.betAmount ? 'is-active' : ''}" data-amt="${a}" type="button">${a}</button>`).join('')}
          </div>
        </div>
        <div class="ip-btns">
          <button class="btn btn-ghost" data-act="check" type="button">체크</button>
          <button class="btn btn-gold" data-act="bet" type="button">${S.betAmount}칩 승부</button>
        </div>
      </div>`;
    }

    const canRaise = S.raises < MAX_RAISES && stack > tc;
    return `<div class="ip-controls">
      <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 콜 금액</span><span class="to-call">${tc}칩</span></div>
      <div class="tp-live-side">건 승부 — <b>${esc(sideLabel(S.side))}</b>${S.sideOwner ? ` · ${esc(nameOf(S.sideOwner))} 선언` : ''}</div>
      ${canRaise ? declareSeg : ''}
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
    const o = (online && !isHost)
      ? (S.guestOdds || { front: 0.5, back: 0.5, both: 0.25, oppBoth: 0.25, n: 0 })
      : oddsFor(v);
    if (!o.n) return '';
    const pct = (x) => Math.round(x * 100);
    return `<details class="log-box" data-hint>
      <summary>확률 힌트 · 남은 덱 ${o.n}가지 기준<span class="chev">▾</span></summary>
      <div class="infer-wrap tp-odds">
        <div class="tp-odd-row"><span>앞면 승리</span><div class="bar"><span class="b-win" style="width:${pct(o.front)}%"></span></div><b>${pct(o.front)}%</b></div>
        <div class="tp-odd-row"><span>뒷면 승리</span><div class="bar"><span class="b-win" style="width:${pct(o.back)}%"></span></div><b>${pct(o.back)}%</b></div>
        <div class="tp-odd-row"><span>양면 성공</span><div class="bar"><span class="b-draw" style="width:${pct(o.both)}%"></span></div><b>${pct(o.both)}%</b></div>
        <p class="infer-note">
          상대가 양면을 선언하면, 상대가 두 판을 모두 이겨야 팟을 가져갑니다.
          ${S.sideOwner && S.side === 'both' ? `<br>지금은 <b>양면 승부</b>입니다.` : ''}
        </p>
      </div>
    </details>`;
  }

  function roundSubHTML() {
    const res = S.roundResult;
    if (!res) {
      return S.phase === 'act'
        ? `${esc(nameOf(S.turn))} 차례 · 팟 <b>${S.pot}</b>칩${S.sideOwner ? ` · <b>${esc(sideLabel(S.side))}</b>` : ''}`
        : '카드를 나눠주는 중…';
    }
    if (res.type === 'fold') {
      return `${esc(nameOf(res.folder))} 다이 — <b>${esc(nameOf(res.winner))}</b> 팟 ${res.pot}칩 획득`;
    }
    const a = res.aCard;
    const b = res.bCard;
    const winnerTxt = res.winner === 'draw' ? '무승부' : `<b>${esc(nameOf(res.winner))}</b> 팟 획득`;
    const sideTxt = res.side === 'both'
      ? `양면(${esc(nameOf(res.owner))}) ${res.winner === res.owner ? '성공' : '실패'}`
      : '앞면 승부';
    return `앞면 ${a.f} : ${b.f} · 뒷면 ${a.b} : ${b.b}<br>${sideTxt} — ${winnerTxt}`;
  }

  function renderGame() {
    const tb = S.roundResult
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 판을 진행하세요' })
      : canActNow(S.viewer)
        ? turnBannerHTML({ state: 'mine', detail: `팟 ${S.pot}칩 · 앞면/양면 승부 선택` })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 승부 중…` });
    shell(`
      ${head('양면 포커', `R${S.round}/${MAX_ROUNDS}`)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      <div class="tp-wrap">
        <div class="tp-table">
          <div class="ip-seats">
            <div class="seat ${S.turn === 'A' && S.phase === 'act' && !S.roundResult ? 'is-turn' : ''}">
              <span class="s-name">${esc(nameOf('A'))}</span>
              <span class="s-stack">${S.stack.A}<small>칩</small></span>
            </div>
            <div class="pot-pill"><span class="p-lbl">POT</span><span class="p-val">${S.roundResult ? '—' : S.pot}</span></div>
            <div class="seat right ${S.turn === 'B' && S.phase === 'act' && !S.roundResult ? 'is-turn' : ''}">
              <span class="s-name">${esc(nameOf('B'))}</span>
              <span class="s-stack">${S.stack.B}<small>칩</small></span>
            </div>
          </div>

          <div class="tp-cards">
            <div class="tp-slot">
              <span class="cap ${S.viewer === 'A' ? 'hot' : ''}">${esc(nameOf('A'))}${S.viewer === 'A' ? ' · 내 카드' : ''}</span>
              ${cardHTML('A')}
            </div>
            <div class="tp-slot">
              <span class="cap ${S.viewer === 'B' ? 'hot' : ''}">${esc(nameOf('B'))}${S.viewer === 'B' ? ' · 내 카드' : ''}</span>
              ${cardHTML('B')}
            </div>
          </div>
          <div class="ip-sub">${roundSubHTML()}</div>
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
      : `${nameOf(w)}님이 ${Math.max(S.stack.A, S.stack.B)} : ${Math.min(S.stack.A, S.stack.B)}로 이겼습니다.`;

    shell(`
      ${head('경기 결과', `${Math.min(S.round, MAX_ROUNDS)}라운드 · ${MAX_ROUNDS}라운드 상한`)}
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
            ${S.feed.slice(-16).reverse().map((f) => `<div class="rc-row" style="grid-template-columns:1fr"><span class="rc-t">${esc(f.text)}</span></div>`).join('')}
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
      if (a === 'rules') { sfx.tap(); openRules('twosidepoker'); return; }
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
      if (a === 'restart') {
        sfx.tap();
        if (online) return;
        if (confirmRestart()) newGame();
        return;
      }
      if (['check', 'bet', 'call', 'raise', 'fold'].includes(a)) {
        if (!canActNow(S.viewer)) return;
        act(S.viewer, a, S.betAmount, S.declare);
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

    const dEl = e.target.closest('[data-declare]');
    if (dEl) {
      sfx.tap();
      S.declare = dEl.dataset.declare === 'both' ? 'both' : 'front';
      paint();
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
        if (a.t === 'act') act('B', a.d && a.d.a, Number((a.d && a.d.amt) || 1), a.d && a.d.side);
        else if (a.t === 'next' && S.roundResult) nextRound();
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
