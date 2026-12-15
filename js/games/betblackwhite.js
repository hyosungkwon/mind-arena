/* ==========================================================================
   games/betblackwhite.js — 베팅 흑과 백 (BET BLACK & WHITE · 지니어스 S3·S4 결승 1:1)
   · 시작 전 0~8 타일 9장의 1R~9R 순서를 미리 비공개 배치(상대에게는 색만 공개!)
   · 매 라운드 앤티 1칩 + 포커식 체크/베팅/콜/레이즈/다이 심리전
   · 숫자는 끝까지 비공개(승패·색·상대 베팅만으로 추리), 무승부 시 팟 이월
   · 칩 소진 또는 9라운드 종료 시 최다 칩 보유자 승리!
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const CHIP_OPTIONS = [20, 30, 40];
const TIMER_OPTIONS = [0, 20, 30, 45];
const TILES = [0, 1, 2, 3, 4, 5, 6, 7, 8];

function colorOf(n) {
  return n % 2 === 0 ? 'B' : 'W'; // 짝수=흑(B), 홀수=백(W)
}

function shuffledTiles() {
  const arr = TILES.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickAiBetAction(S) {
  const myTile = S.orders.B[S.round - 1];
  const oppColor = colorOf(S.orders.A[S.round - 1]); // 흑(0,2,4,6,8 avg 4) vs 백(1,3,5,7 avg 4)
  const myChips = S.chips.B;
  const toCall = Math.max(0, S.roundBet.A - S.roundBet.B);
  const strength = myTile / 8 + (oppColor === 'W' && myTile === 8 ? 0.25 : 0) - (myTile === 0 ? 0.35 : 0);
  const bluff = S.persona === 'bluffer' ? 0.22 : S.persona === 'aggressive' ? 0.12 : 0.04;
  const roll = Math.random();

  if (toCall === 0) {
    // 체크 or 베팅
    if (myChips > 0 && (strength >= 0.62 || roll < bluff)) {
      const amt = Math.min(myChips, strength >= 0.8 ? 4 : strength >= 0.65 ? 2 : 1);
      return { type: 'bet', amt: Math.max(1, amt) };
    }
    return { type: 'check' };
  }
  // 상대 베팅에 대응: 다이 / 콜 / 레이즈
  const canRaise = S.raises < 2 && myChips > toCall;
  if (myTile === 0 && roll > bluff) return { type: 'fold' };
  if (toCall >= 4 && strength < 0.45 && roll > bluff * 1.4) return { type: 'fold' };
  if (canRaise && (strength >= 0.78 || (roll < bluff * 0.6 && strength >= 0.45))) {
    const raiseAmt = Math.min(myChips - toCall, strength >= 0.88 ? 3 : 2);
    return { type: 'raise', amt: Math.max(1, raiseAmt) };
  }
  if (strength >= 0.32 || toCall <= 2 || roll < 0.35) return { type: 'call' };
  return { type: 'fold' };
}

export function mountBetBlackWhite(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('betblackwhite');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  let aiTimer = 0;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'arrange' | 'bet' | 'end'
    startChips: Number(isOnline ? (netSet.chips || 30) : (savedP.chips || 30)),
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedP.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    names: { A: saved.players.me || '나', B: 'AI' },
    orders: { A: null, B: null }, // host secret
    myDraftOrder: shuffledTiles(),
    myLockedOrder: null, // local own order
    selSlot: -1,
    arrangedSeats: [],
    colors: { A: [], B: [] }, // public 9-slot 'B'|'W' once betting starts
    finalOrders: null, // revealed only on 'end'

    round: 1,
    chips: { A: 30, B: 30 },
    pot: 0,
    carryPot: 0,
    roundBet: { A: 0, B: 0 },
    turnSeat: 'A',
    firstSeat: 'A',
    actedCount: 0,
    raises: 0,
    betDraft: 2,
    history: [], // [{ round, winner:'A'|'B'|'draw'|'foldA'|'foldB', pot }]
    feed: [],
    winner: null,
  };

  function canArrangeNow() {
    if (dead || isSpec || S.phase !== 'arrange') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !S.arrangedSeats.includes(mySeat);
  }

  function canBetNow() {
    if (dead || isSpec || S.phase !== 'bet') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return S.turnSeat === mySeat;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'arrange' && S.phase !== 'bet')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'arrange') {
        for (const st of ['A', 'B']) {
          if (!S.orders[st]) {
            S.orders[st] = shuffledTiles();
            if (!S.arrangedSeats.includes(st)) S.arrangedSeats.push(st);
          }
        }
        toast('시간 초과 — 미배치 측 자동 배치', 1800);
        beginBettingGame();
      } else if (S.phase === 'bet') {
        const seat = S.turnSeat;
        const opp = seat === 'A' ? 'B' : 'A';
        const toCall = Math.max(0, S.roundBet[opp] - S.roundBet[seat]);
        toast('시간 초과 — 자동 처리', 1800);
        handleBetAction(seat, toCall === 0 ? 'check' : 'fold', 0);
      }
    },
  });

  function onModalEvt(e) {
    modalPaused = !!(e && e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function paintTimerBar() {
    if (dead) return;
    const el = root.querySelector('[data-tt-sec]');
    const fill = root.querySelector('[data-tt-fill]');
    if (!el || !fill) return;
    const snap = timer.snapshot();
    const totalMs = snap.total || S.timerSec * 1000;
    const left = (snap.running || snap.paused) ? snap.left : totalMs;
    const pct = totalMs ? Math.max(0, Math.min(100, (left / totalMs) * 100)) : 0;
    el.textContent = String(secLeft(left));
    fill.style.width = `${pct}%`;
  }

  function syncTurnTimer() {
    if (dead || (S.phase !== 'arrange' && S.phase !== 'bet') || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function startMatch() {
    clearTimeout(aiTimer);
    if (isOnline) {
      const m = room.meta || {};
      S.names = { A: m.hostName || '호스트', B: m.guestName || '게스트' };
    } else {
      S.names = { A: saved.players.me || '나', B: `AI ${personaById(S.persona).name}` };
    }
    S.phase = 'arrange';
    S.orders = { A: null, B: null };
    S.myDraftOrder = shuffledTiles();
    S.myLockedOrder = null;
    S.selSlot = -1;
    S.arrangedSeats = [];
    S.colors = { A: [], B: [] };
    S.finalOrders = null;
    S.round = 1;
    S.chips = { A: S.startChips, B: S.startChips };
    S.pot = 0;
    S.carryPot = 0;
    S.roundBet = { A: 0, B: 0 };
    S.firstSeat = Math.random() < 0.5 ? 'A' : 'B';
    S.turnSeat = S.firstSeat;
    S.history = [];
    S.winner = null;
    S.feed = [`베팅 흑과 백 시작! 각 ${S.startChips}칩 · 1R~9R 타일 순서를 먼저 배치하세요`];
    if (!isOnline) {
      S.orders.B = shuffledTiles();
    }
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitOrder(seat, rawOrder) {
    if (dead || S.phase !== 'arrange') return false;
    if (seat !== 'A' && seat !== 'B') return false;
    if (S.orders[seat]) return false;
    if (!Array.isArray(rawOrder) || rawOrder.length !== 9) return false;
    const set = new Set(rawOrder.map(Number));
    if (set.size !== 9 || TILES.some((t) => !set.has(t))) return false;
    const clean = rawOrder.map(Number);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.myLockedOrder = clean.slice();
      S.arrangedSeats = [...S.arrangedSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'order', order: clean, seq });
      paint();
      return true;
    }

    S.orders[seat] = clean;
    if (seat === mySeat) S.myLockedOrder = clean.slice();
    if (!S.arrangedSeats.includes(seat)) S.arrangedSeats.push(seat);
    sfx.chip();

    if (S.orders.A && S.orders.B) {
      beginBettingGame();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function beginBettingGame() {
    S.colors = {
      A: S.orders.A.map(colorOf),
      B: S.orders.B.map(colorOf),
    };
    S.round = 1;
    S.feed.push('양측 9라운드 배치 완료! 상대 타일은 흑/백 색만 공개됩니다.');
    startBetRound();
  }

  function startBetRound() {
    clearTimeout(aiTimer);
    if (S.chips.A <= 0 || S.chips.B <= 0 || S.round > 9) {
      concludeMatch();
      return;
    }
    S.phase = 'bet';
    const anteA = Math.min(1, S.chips.A);
    const anteB = Math.min(1, S.chips.B);
    S.chips.A -= anteA;
    S.chips.B -= anteB;
    S.pot = S.carryPot + anteA + anteB;
    S.carryPot = 0;
    S.roundBet = { A: 0, B: 0 };
    S.turnSeat = S.firstSeat;
    S.actedCount = 0;
    S.raises = 0;
    S.betDraft = Math.min(2, S.chips[mySeat] || 0);
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
    maybeAiTurn();
  }

  function maybeAiTurn() {
    if (dead || isOnline || S.phase !== 'bet' || S.turnSeat !== 'B') return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'bet' || S.turnSeat !== 'B') return;
      const act = pickAiBetAction(S);
      handleBetAction('B', act.type, act.amt || 0);
    }, 480);
  }

  function handleBetAction(seat, type, rawAmt) {
    if (dead || S.phase !== 'bet' || S.turnSeat !== seat) return false;
    const opp = seat === 'A' ? 'B' : 'A';
    const toCall = Math.max(0, S.roundBet[opp] - S.roundBet[seat]);

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.turnSeat = opp;
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'bet', type, amt: Number(rawAmt) || 0, seq });
      paint();
      return true;
    }

    if (type === 'fold') {
      S.chips[opp] += S.pot;
      S.history.push({ round: S.round, winner: seat === 'A' ? 'foldA' : 'foldB', pot: S.pot });
      S.feed.push(`R${S.round}: ${S.names[seat]} 다이 → ${S.names[opp]} +${S.pot}칩 획득 (숫자 비공개)`);
      if (S.feed.length > 8) S.feed = S.feed.slice(-8);
      S.firstSeat = opp;
      sfx.point();
      nextRoundOrEnd();
      return true;
    }

    if (type === 'check') {
      if (toCall !== 0) return false;
      S.actedCount += 1;
      sfx.tap();
      if (S.actedCount >= 2) {
        resolveShowdown();
        return true;
      }
      S.turnSeat = opp;
      paint();
      if (isOnline && isHost) flushPublish();
      syncTurnTimer();
      maybeAiTurn();
      return true;
    }

    if (type === 'call') {
      if (toCall <= 0) return false;
      const pay = Math.min(S.chips[seat], toCall);
      S.chips[seat] -= pay;
      S.roundBet[seat] += pay;
      S.pot += pay;
      sfx.chip();
      resolveShowdown();
      return true;
    }

    if (type === 'bet' || type === 'raise') {
      if (type === 'bet' && toCall !== 0) return false;
      if (type === 'raise' && (toCall <= 0 || S.raises >= 2)) return false;
      const extra = Math.max(1, Math.min(Math.max(1, S.chips[seat] - toCall), Math.round(Number(rawAmt) || 1)));
      const totalPay = Math.min(S.chips[seat], toCall + extra);
      if (totalPay <= 0) return false;
      S.chips[seat] -= totalPay;
      S.roundBet[seat] += totalPay;
      S.pot += totalPay;
      if (type === 'raise') S.raises += 1;
      S.actedCount += 1;
      sfx.chip();
      S.feed.push(`R${S.round}: ${S.names[seat]} ${type === 'bet' ? `${totalPay}칩 베팅` : `+${extra}칩 레이즈`} (팟 ${S.pot})`);
      if (S.feed.length > 8) S.feed = S.feed.slice(-8);

      // 상대 칩이 0이면 바로 쇼다운
      if (S.chips[opp] <= 0 && S.roundBet[seat] >= S.roundBet[opp]) {
        resolveShowdown();
        return true;
      }
      S.turnSeat = opp;
      paint();
      if (isOnline && isHost) flushPublish();
      syncTurnTimer();
      maybeAiTurn();
      return true;
    }
    return false;
  }

  function resolveShowdown() {
    timer.stop();
    const vA = S.orders.A[S.round - 1];
    const vB = S.orders.B[S.round - 1];
    if (vA > vB) {
      S.chips.A += S.pot;
      S.history.push({ round: S.round, winner: 'A', pot: S.pot });
      S.feed.push(`R${S.round} 쇼다운: ${S.names.A} 승! (+${S.pot}칩 · 숫자 비공개)`);
      S.firstSeat = 'A';
      sfx.point();
    } else if (vB > vA) {
      S.chips.B += S.pot;
      S.history.push({ round: S.round, winner: 'B', pot: S.pot });
      S.feed.push(`R${S.round} 쇼다운: ${S.names.B} 승! (+${S.pot}칩 · 숫자 비공개)`);
      S.firstSeat = 'B';
      sfx.point();
    } else {
      S.carryPot = S.pot;
      S.history.push({ round: S.round, winner: 'draw', pot: S.pot });
      S.feed.push(`R${S.round} 쇼다운: 무승부! 팟 ${S.pot}칩 다음 라운드 이월`);
      sfx.draw();
    }
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    nextRoundOrEnd();
  }

  function nextRoundOrEnd() {
    if (S.chips.A <= 0 || S.chips.B <= 0 || S.round >= 9) {
      concludeMatch();
      return;
    }
    S.round += 1;
    startBetRound();
  }

  function concludeMatch() {
    timer.stop();
    clearTimeout(aiTimer);
    if (S.carryPot > 0) {
      S.chips.A += Math.floor(S.carryPot / 2);
      S.chips.B += Math.floor(S.carryPot / 2);
      S.carryPot = 0;
    }
    S.phase = 'end';
    S.finalOrders = { A: S.orders.A ? S.orders.A.slice() : [], B: S.orders.B ? S.orders.B.slice() : [] };
    S.winner = S.chips.A > S.chips.B ? 'A' : S.chips.B > S.chips.A ? 'B' : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishOnlineMatch({
        room,
        gameId: 'betblackwhite',
        winner: S.winner,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
        names: S.names,
        extra: { rounds: S.round },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'betblackwhite',
        mode: 'ai',
        winner: S.winner,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
        names: S.names,
        meta: { rounds: S.round, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'betblackwhite',
      phase: S.phase,
      startChips: S.startChips,
      timerSec: S.timerSec,
      names: { ...S.names },
      arrangedSeats: S.arrangedSeats.slice(),
      colors: { A: S.colors.A.slice(), B: S.colors.B.slice() },
      finalOrders: S.phase === 'end' ? S.finalOrders : null,
      round: S.round,
      chips: { ...S.chips },
      pot: S.pot,
      carryPot: S.carryPot,
      roundBet: { ...S.roundBet },
      turnSeat: S.turnSeat,
      firstSeat: S.firstSeat,
      actedCount: S.actedCount,
      raises: S.raises,
      history: S.history.slice(),
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'betblackwhite' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const newGame = snap.phase === 'arrange' && S.phase !== 'arrange';

    S.phase = snap.phase;
    S.startChips = snap.startChips;
    S.timerSec = snap.timerSec;
    S.names = snap.names || S.names;
    S.arrangedSeats = Array.isArray(snap.arrangedSeats) ? snap.arrangedSeats.slice() : [];
    S.colors = snap.colors || { A: [], B: [] };
    S.finalOrders = snap.finalOrders || null;
    S.round = snap.round || 1;
    S.chips = snap.chips || S.chips;
    S.pot = snap.pot || 0;
    S.carryPot = snap.carryPot || 0;
    S.roundBet = snap.roundBet || { A: 0, B: 0 };
    S.turnSeat = snap.turnSeat || 'A';
    S.firstSeat = snap.firstSeat || 'A';
    S.actedCount = snap.actedCount || 0;
    S.raises = snap.raises || 0;
    S.history = Array.isArray(snap.history) ? snap.history.slice() : [];
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (newGame) {
      S.myDraftOrder = shuffledTiles();
      S.myLockedOrder = null;
      S.selSlot = -1;
    }
    if (wasEnd && S.phase === 'arrange') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordOnlineMatchOnce(S, {
        gameId: 'betblackwhite',
        winner: S.winner,
        mySeat,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
        names: S.names,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 행동할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '베팅 흑과 백 연결 중', '호스트가 타일 테이블을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">BET BLACK &amp; WHITE · 1:1</div><h1>베팅 흑과 백</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">PRE-ARRANGED 9 TILES · POKER BETTING</span>
            <h2>순서를 먼저 숨기고, 칩으로 상대를 흔들어라</h2>
            <p>0~8 타일 9장의 <b>1R~9R 순서를 미리 전부 비공개 배치</b>합니다. 상대에게는 <b>색(짝수 흑 · 홀수 백)만</b> 보입니다!<br>매 라운드 체크·베팅·레이즈·다이로 칩을 따내세요. 숫자는 경기 종료까지 비공개!</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">시작 칩</div>
            <div class="seg">${CHIP_OPTIONS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">베팅 흑과 백 시작</button>
        </div>
      </div>`;
      return;
    }

    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const myArr = canArrangeNow();
    const myBet = canBetNow();
    const myOrder = isSpec ? null : (S.myLockedOrder || (isHost ? S.orders.A : null));

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'arrange'
        ? (myArr
          ? turnBannerHTML({ state: 'mine', label: '1R~9R 타일 순서 배치', detail: '두 칸을 차례로 탭해 순서를 바꾼 뒤 [배치 확정]을 누르세요' })
          : turnBannerHTML({ state: 'wait', label: '배치 완료', detail: isSpec ? '두 플레이어가 9라운드 순서를 배치 중…' : '상대의 타일 배치를 기다리는 중…' }))
        : myBet
          ? turnBannerHTML({ state: 'mine', label: `R${S.round} 베팅 차례`, detail: `내 타일 [${myOrder ? myOrder[S.round - 1] : '?'}] vs 상대 색 [${S.colors[oppSeat]?.[S.round - 1] === 'B' ? '● 흑' : '○ 백'}]` })
          : turnBannerHTML({ state: 'opp', label: '상대 베팅 중', detail: `${S.names[S.turnSeat]}님의 선택을 기다리는 중…` });

    const arrangeUi = S.phase === 'arrange' ? (
      myArr ? `
        <div class="bbw-arr">
          <div class="bbw-ahead">
            <span>1R → 9R 순서 (짝수=흑 · 홀수=백)</span>
            <button type="button" class="btn btn-ghost btn-sm" data-act="shuffle">🎲 무작위</button>
          </div>
          <div class="bbw-strip">
            ${S.myDraftOrder.map((num, idx) => {
              const col = colorOf(num);
              const colKo = col === 'B' ? '흑' : '백';
              return `
              <button type="button" class="bbw-tile is-${col} ${S.selSlot === idx ? 'is-sel' : ''}" data-slot="${idx}" aria-label="R${idx + 1} ${num} ${colKo}">
                <small>R${idx + 1}</small>
                <b>${num}</b>
                <em class="bbw-col">${colKo}</em>
              </button>`;
            }).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="confirm-order">9라운드 배치 확정</button>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '두 플레이어가 타일 순서를 배치 중입니다…' : '타일 배치를 확정했습니다. 상대를 기다리는 중…'}</div>`
    ) : '';

    const stripRow = (seat, isMineView) => {
      const cols = S.colors[seat] || [];
      const nums = S.phase === 'end' && S.finalOrders ? S.finalOrders[seat] : (isMineView ? myOrder : null);
      return `<div class="bbw-row">
        <div class="bbw-rlabel">${esc(S.names[seat])} ${isMineView ? '(내 패)' : '(색만 공개)'}</div>
        <div class="bbw-strip is-compact">
          ${cols.map((col, i) => {
            const cur = S.phase === 'bet' && i === S.round - 1;
            const done = S.phase === 'bet' && i < S.round - 1;
            const colKo = col === 'B' ? '흑' : '백';
            const val = nums ? nums[i] : colKo;
            return `<div class="bbw-tile is-${col} ${cur ? 'is-cur' : ''} ${done ? 'is-done' : ''}" aria-label="R${i + 1} ${val} ${colKo}">
              <small>R${i + 1}</small>
              <b>${val}</b>
              ${nums ? `<em class="bbw-col">${colKo}</em>` : ''}
            </div>`;
          }).join('')}
        </div>
      </div>`;
    };

    const betUi = S.phase === 'bet' ? (() => {
      const toCall = Math.max(0, S.roundBet[oppSeat] - S.roundBet[mySeat]);
      const myC = S.chips[mySeat] || 0;
      const maxExtra = Math.max(0, myC - toCall);
      const canRaise = S.raises < 2 && maxExtra > 0;
      if (!myBet) return `<div class="ga-wait-box">${S.names[S.turnSeat]}님이 베팅을 고민 중입니다…</div>`;
      return `<div class="bbw-act-box">
        <div class="bbw-pot-line">현재 팟 <b>🪙 ${S.pot}</b> · 내 보유 <b>${myC}칩</b>${toCall > 0 ? ` · 콜 필요 <b>${toCall}칩</b>` : ''}</div>
        <div class="bbw-btns">
          ${toCall === 0 ? `
            <button type="button" class="btn btn-ghost" data-bet-act="check">체크 (0)</button>
            ${myC >= 1 ? `<button type="button" class="btn btn-gold" data-bet-act="bet" data-amt="${Math.min(myC, 1)}">베팅 +1</button>` : ''}
            ${myC >= 3 ? `<button type="button" class="btn btn-gold" data-bet-act="bet" data-amt="${Math.min(myC, 3)}">베팅 +3</button>` : ''}
            ${myC >= 5 ? `<button type="button" class="btn btn-gold" data-bet-act="bet" data-amt="${Math.min(myC, 5)}">베팅 +5</button>` : ''}
            <button type="button" class="btn btn-ghost" data-bet-act="fold">다이</button>
          ` : `
            <button type="button" class="btn btn-gold" data-bet-act="call">콜 (${Math.min(myC, toCall)}칩)</button>
            ${canRaise ? `<button type="button" class="btn btn-gold" data-bet-act="raise" data-amt="${Math.min(maxExtra, 2)}">레이즈 +${Math.min(maxExtra, 2)}</button>` : ''}
            ${canRaise && maxExtra >= 4 ? `<button type="button" class="btn btn-gold" data-bet-act="raise" data-amt="${Math.min(maxExtra, 4)}">레이즈 +${Math.min(maxExtra, 4)}</button>` : ''}
            <button type="button" class="btn btn-ghost" data-bet-act="fold">포기 (다이)</button>
          `}
        </div>
      </div>`;
    })() : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '무승부!' : `${esc(S.names[S.winner])} 최종 승리!`}</h2>
        <p>최종 칩: ${esc(S.names.A)} ${S.chips.A}칩 vs ${esc(S.names.B)} ${S.chips.B}칩 (전체 숫자 공개됨)</p>
        <div class="rs-actions">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button><button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button><button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>`}
        </div>
      </div>`;
    })() : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">BET BLACK &amp; WHITE · 9R</div><h1>베팅 흑과 백 <small>R${S.round}/9</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${(S.phase === 'arrange' || S.phase === 'bet') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'arrange' ? '9R 배치' : '베팅 심리전'}</span>
      </div>` : ''}
      <div class="pg-hud">
        <div class="pg-side ${S.phase === 'bet' && S.turnSeat === 'A' ? 'is-turn' : ''}">
          <span>${esc(S.names.A)}</span>
          <b>🪙 ${S.chips.A}</b>
        </div>
        <div class="pg-mid"><span>POT</span><b>${S.pot}</b></div>
        <div class="pg-side is-r ${S.phase === 'bet' && S.turnSeat === 'B' ? 'is-turn' : ''}">
          <span>${esc(S.names.B)}</span>
          <b>${S.chips.B} 🪙</b>
        </div>
      </div>
      ${resultHtml}
      ${arrangeUi}
      ${S.phase !== 'arrange' ? `${stripRow(oppSeat, false)}${stripRow(isSpec ? 'A' : mySeat, !isSpec)}` : ''}
      ${betUi}
      <div class="feed">
        ${S.feed.slice().reverse().map((txt) => `<div class="feed-row"><span class="fr-t">${esc(txt)}</span></div>`).join('')}
      </div>
    </div>`;
    paintTimerBar();
  }

  function onRootClick(e) {
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') {
        if (isOnline) backToRoom(ctx, room);
        else ctx.go('#/lobby');
        return;
      }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('betblackwhite'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('betblackwhite', { chips: S.startChips, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'shuffle' && canArrangeNow()) {
        S.myDraftOrder = shuffledTiles();
        S.selSlot = -1;
        paint();
        return;
      }
      if (a === 'confirm-order' && canArrangeNow()) {
        submitOrder(mySeat, S.myDraftOrder);
        return;
      }
    }

    if (S.phase === 'setup') {
      const ch = e.target.closest('[data-chips]');
      if (ch) { sfx.tap(); S.startChips = Number(ch.dataset.chips) || 30; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const slot = e.target.closest('[data-slot]');
    if (slot && canArrangeNow()) {
      const idx = Number(slot.dataset.slot);
      if (S.selSlot < 0) S.selSlot = idx;
      else if (S.selSlot === idx) S.selSlot = -1;
      else {
        const tmp = S.myDraftOrder[S.selSlot];
        S.myDraftOrder[S.selSlot] = S.myDraftOrder[idx];
        S.myDraftOrder[idx] = tmp;
        S.selSlot = -1;
      }
      sfx.tap();
      paint();
      return;
    }

    const betBtn = e.target.closest('[data-bet-act]');
    if (betBtn && canBetNow()) {
      handleBetAction(mySeat, betBtn.dataset.betAct, Number(betBtn.dataset.amt) || 0);
    }
  }

  root.addEventListener('click', onRootClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'order' && act.seat) {
          const ok = submitOrder(act.seat, act.order);
          if (!ok) {
            actSync.rejectHost(act, '배치할 수 없는 상태입니다');
            publishState(makeSnapshot());
          }
          flushPublish();
          return;
        }
        if (act.t === 'bet' && act.seat) {
          const ok = handleBetAction(act.seat, act.type, Number(act.amt) || 0);
          if (!ok) {
            actSync.rejectHost(act, '지금은 베팅할 수 없습니다');
            publishState(makeSnapshot());
          }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      sendAction({ t: 'sync' });
      paint();
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      timer.destroy();
      clearTimeout(aiTimer);
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
