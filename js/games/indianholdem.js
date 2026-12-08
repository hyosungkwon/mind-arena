/* ==========================================================================
   games/indianholdem.js — 인디언 홀덤 (SHOWDOWN HOLD'EM)
   · 1~10 카드 4벌(40장) · 공유 카드 2장 공개 + 각자 카드 1장(내 카드는 못 봄)
   · 트리플 > 스트레이트 > 더블 > 조합 없음 · 같은 족보면 카드 숫자 비교
   · 스트레이트/트리플을 들고 포기하면 10칩 페널티
   · 무승부면 참가 포인트가 다음 판으로 이월되고 다음 판은 앤티 없이 진행
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { cardBackOrnament, pokerRankCrest } from '../core/art.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const COPIES = 4;
const ANTE = 1;
const FOLD_PENALTY = 10;
const MAX_ROUNDS = 15;
const TIMER_OPTIONS = [0, 15, 30, 60];
const CHIP_OPTIONS = [10, 20, 30];

const TUNING = {
  cautious: { betThresh: 0.74, margin: 0.17, bluff: 0.05, aggro: 0.0 },
  aggressive: { betThresh: 0.52, margin: 0.02, bluff: 0.22, aggro: 0.55 },
  bluffer: { betThresh: 0.58, margin: 0.08, bluff: 0.36, aggro: 0.35 },
};

const TIER_KO = { 3: '트리플', 2: '스트레이트', 1: '더블', 0: '조합 없음' };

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
  VALUES.forEach((v) => { for (let i = 0; i < COPIES; i += 1) d.push(v); });
  return d;
}

/** 1과 10이 이어지는 스트레이트 판정 */
export function isStraight(a, b, c) {
  const s = [a, b, c].sort((x, y) => x - y);
  if (s[1] === s[0] + 1 && s[2] === s[1] + 1) return true;
  if (s[0] === 1 && s[1] === 9 && s[2] === 10) return true;
  if (s[0] === 1 && s[1] === 2 && s[2] === 10) return true;
  return false;
}

/** 내 카드 v + 공유 카드 2장 → 족보 */
export function handOf(v, c1, c2) {
  if (v === c1 && v === c2) return { tier: 3, num: v };
  if (isStraight(v, c1, c2)) return { tier: 2, num: v };
  if (v === c1 || v === c2) return { tier: 1, num: v };
  return { tier: 0, num: v };
}

/** a가 b를 이기면 1, 지면 -1, 비기면 0 */
export function compareHand(a, b) {
  if (a.tier !== b.tier) return a.tier > b.tier ? 1 : -1;
  if (a.num !== b.num) return a.num > b.num ? 1 : -1;
  return 0;
}

export function mountIndianHoldem(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('indianholdem');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    startChips: Number(prefs.chips) || 20,
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    stack: { A: 20, B: 20 },
    round: 1,
    deck: [],
    seen: {},
    community: [],
    cards: { A: null, B: null },
    committed: { A: 0, B: 0 },
    pot: 0,
    carry: 0,
    bet: 0,
    turn: 'A',
    phase: 'deal',
    viewer: 'A',
    busy: false,
    thinking: false,
    betAmount: 3,
    feed: [],
    roundResult: null,
    finalWinner: null,
    reveal: false,
    leader: 'A',
  };

  if (online && room.seat === 'B') S.timerSec = 0;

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
     제한시간
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTurnTimeout(),
  });

  function canActNow(viewer) {
    if (online && !isHost && actSync.isLocked()) return false;
    return !S.busy && !S.thinking && S.phase === 'act' && viewer === S.turn;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return canActNow(S.viewer) && !S.roundResult;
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
    if (S.roundResult) return '라운드 종료';
    if (S.thinking) return '상대 사고 중';
    if (canActNow(S.viewer)) return '승부 차례';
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
    host.classList.toggle('danger', active && left <= 5000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTurnTimeout() {
    if (dead || !needsHumanNow()) { syncTimer(); return; }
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
     매치
     ====================================================================== */
  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('indianholdem', { timer: S.timerSec, chips: S.startChips });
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
    S.deck = shuffle(fullDeck());
    seenReset();
    S.feed = [];
    S.screen = 'play';
    S.finalWinner = null;
    S.roundResult = null;
    S.reveal = false;
    S.carry = 0;
    S.leader = Math.random() < 0.5 ? 'A' : 'B';
    feed(`경기 시작 — 각 ${S.startChips}칩 · 공유 카드 2장`, 'hl');
    dealRound();
  }

  function seenReset() {
    S.seen = {};
    VALUES.forEach((v) => { S.seen[v] = 0; });
  }
  function markSeen(v) {
    if (v == null) return;
    S.seen[v] = (S.seen[v] || 0) + 1;
  }

  function feed(text, cls = '') {
    S.feed.push({ text, cls });
    if (S.feed.length > 40) S.feed.shift();
  }

  function dealRound() {
    if (S.stack.A < 1 || S.stack.B < 1) { endGame(); return; }
    if (S.deck.length < 4) {
      S.deck = shuffle(fullDeck());
      seenReset();
      feed('카드 40장을 모두 사용해 새 덱을 열었습니다', 'hl');
    }
    S.community = [S.deck.pop(), S.deck.pop()];
    S.cards = { A: S.deck.pop(), B: S.deck.pop() };
    markSeen(S.community[0]);
    markSeen(S.community[1]);
    // 두 사람의 카드는 이번 라운드가 끝날 때 공개된다(그때 seen에 기록).

    const carry = S.carry;
    S.carry = 0;
    if (carry > 0) {
      S.committed = { A: 0, B: 0 };
      S.pot = carry;
      S.bet = 0;
      feed(`R${S.round} 이월 참가 포인트 ${carry}칩 · 앤티 없음`, 'hl');
    } else {
      S.committed = { A: ANTE, B: ANTE };
      S.stack.A -= ANTE;
      S.stack.B -= ANTE;
      S.pot = ANTE * 2;
      S.bet = ANTE;
      feed(`R${S.round} 앤티 1칩 · 팟 ${S.pot}`, '');
    }
    S.roundResult = null;
    S.reveal = false;
    S.phase = 'act';
    S.busy = false;
    S.thinking = false;
    S.turn = S.leader;
    S.betAmount = Math.max(1, Math.min(3, Math.min(S.stack.A, S.stack.B)));

    if (S.mode === 'local') {
      S.viewer = S.leader;
      S.busy = true;
      paint();
      showCurtain({
        name: nameOf(S.leader),
        tag: `ROUND ${S.round} · 승부`,
        text: '공유 카드와 <b>상대 카드</b>가 보입니다.<br>내 카드는 보이지 않습니다.',
        hint: '화면을 터치해 승부를 거세요',
      }).then(() => {
        if (dead) return;
        S.busy = false;
        paint();
      });
    } else {
      S.viewer = online ? seat : 'A';
      paint();
      if (S.mode === 'ai' && S.leader === 'B') aiAct();
    }
  }

  /* ---------- 승부 ---------- */
  function logAct(p, text, cls = '') {
    feed(`${nameOf(p)}: ${text}`, cls);
  }

  function putIn(p, amount) {
    const amt = Math.min(amount, S.stack[p]);
    S.stack[p] -= amt;
    S.committed[p] += amt;
    S.pot += amt;
    return amt;
  }

  function passTurn() {
    const next = other(S.turn);
    S.turn = next;
    if (online) { paint(); return; }
    if (S.mode === 'ai') {
      if (next === 'B') aiAct();
      else paint();
    } else {
      passTo(next);
    }
  }

  async function passTo(p) {
    S.turn = p;
    S.busy = true;
    paint();
    await showCurtain({
      name: nameOf(p),
      tag: `ROUND ${S.round} · 승부`,
      text: '공유 카드와 <b>상대 카드</b>가 보입니다.<br>내 카드는 보이지 않습니다.',
      hint: '화면을 터치해 계속하세요',
    });
    if (dead) return;
    S.viewer = p;
    S.busy = false;
    paint();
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
      const amt = Math.min(Math.max(1, amount), S.stack[p], S.stack[other(p)]);
      if (amt < 1) return;
      const paid = putIn(p, amt);
      S.bet = S.committed[p];
      S.lastAction = { type: 'bet', player: p };
      logAct(p, `${paid}칩 승부`, 'green');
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
      const opp = other(p);
      const extra = Math.min(Math.max(1, amount), Math.max(0, S.stack[p] - tc), S.stack[opp]);
      if (extra < 1) return;
      const paid = putIn(p, tc + extra);
      S.bet = S.committed[p];
      S.lastAction = { type: 'raise', player: p };
      logAct(p, `${paid}칩 레이즈`, 'green');
      sfx.chip();
      passTurn();
      return;
    }

    if (type === 'fold') {
      const folderHand = handOf(S.cards[p], S.community[0], S.community[1]);
      const winner = other(p);
      S.stack[winner] += S.pot;
      let penalty = 0;
      if (folderHand.tier >= 2) {
        penalty = Math.min(FOLD_PENALTY, S.stack[p]);
        S.stack[p] -= penalty;
        S.stack[winner] += penalty;
        logAct(p, `다이 — ${TIER_KO[folderHand.tier]} 페널티 ${penalty}칩!`, 'red');
        toast(`포기한 패가 ${TIER_KO[folderHand.tier]} — ${penalty}칩 페널티`, 2400);
      } else {
        logAct(p, `다이 — ${TIER_KO[folderHand.tier]}`, 'red');
      }
      S.roundResult = {
        type: 'fold', winner, folder: p, penalty,
        aCard: S.cards.A, bCard: S.cards.B, pot: S.pot,
      };
      S.leader = winner;
      finishRound();
      return;
    }
  }

  function showdown() {
    const c1 = S.community[0];
    const c2 = S.community[1];
    const ha = handOf(S.cards.A, c1, c2);
    const hb = handOf(S.cards.B, c1, c2);
    const cmp = compareHand(ha, hb);
    if (cmp === 0) {
      S.carry = S.pot;
      logAct('A', `쇼다운 ${S.cards.A} : ${S.cards.B} — 무승부`, '');
      feed(`무승부 — 참가 포인트 ${S.pot}칩을 다음 판으로 이월합니다`, 'hl');
      sfx.draw();
      S.roundResult = {
        type: 'showdown', winner: 'draw', aCard: S.cards.A, bCard: S.cards.B,
        aTier: ha.tier, bTier: hb.tier, aNum: ha.num, bNum: hb.num, pot: S.pot, carry: S.carry,
      };
    } else {
      const winner = cmp > 0 ? 'A' : 'B';
      S.stack[winner] += S.pot;
      logAct(winner, `쇼다운 ${TIER_KO[winner === 'A' ? ha.tier : hb.tier]} — 팟 ${S.pot} 획득`, 'green');
      sfx.point();
      S.roundResult = {
        type: 'showdown', winner, aCard: S.cards.A, bCard: S.cards.B,
        aTier: ha.tier, bTier: hb.tier, aNum: ha.num, bNum: hb.num, pot: S.pot,
      };
    }
    S.leader = S.roundResult.winner === 'draw' ? S.leader : S.roundResult.winner;
    finishRound();
  }

  function finishRound() {
    markSeen(S.cards.A);
    markSeen(S.cards.B);
    S.reveal = true;
    S.phase = 'round-end';
    S.thinking = false;
    if (S.roundResult && S.roundResult.type === 'fold') sfx.lose();
    paint();
  }

  function shouldEnd() {
    if (S.stack.A <= 0 || S.stack.B <= 0) return true;
    if (S.round >= MAX_ROUNDS) return true;
    return false;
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
        gameId: 'indianholdem',
        winner: w,
        scoreA: S.stack.A,
        scoreB: S.stack.B,
        names: { ...S.names },
        extra: { rounds: S.round },
      });
    } else {
      addMatch({
        gameId: 'indianholdem',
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
     확률 · AI
     ====================================================================== */
  function remainingCounts() {
    const out = {};
    VALUES.forEach((v) => { out[v] = COPIES - (S.seen[v] || 0); });
    return out;
  }

  /** 내 카드가 각 값일 때의 족보 분포와 승률 */
  function equityFor(player) {
    const c1 = S.community[0];
    const c2 = S.community[1];
    if (c1 == null || S.cards[other(player)] == null) return { pct: 50, tiers: {}, counts: {}, total: 0 };
    const oppHand = handOf(S.cards[other(player)], c1, c2);
    const rem = remainingCounts();
    // 내가 볼 수 있는 카드(공유 2장 + 상대 카드)는 내 후보에서 빠진다.
    const oppCard = S.cards[other(player)];
    rem[oppCard] = Math.max(0, rem[oppCard] - 1);
    let win = 0;
    let tie = 0;
    let total = 0;
    const tiers = { 0: 0, 1: 0, 2: 0, 3: 0 };
    VALUES.forEach((v) => {
      const n = rem[v];
      if (n <= 0) return;
      const mine = handOf(v, c1, c2);
      tiers[mine.tier] += n;
      total += n;
      const cmp = compareHand(mine, oppHand);
      if (cmp > 0) win += n;
      else if (cmp === 0) tie += n;
    });
    const pct = total ? Math.round(((win + tie * 0.5) / total) * 100) : 50;
    return { pct, tiers, counts: rem, total };
  }

  async function aiAct() {
    if (dead || S.phase !== 'act') return;
    S.thinking = true;
    S.turn = 'B';
    paint();
    await wait(760 + Math.random() * 620);
    if (dead || S.phase !== 'act') return;
    S.thinking = false;

    const tune = TUNING[S.persona] || TUNING.cautious;
    const eq = equityFor('B').pct / 100;
    const tc = toCall('B');
    const stack = S.stack.B;
    const potOdds = tc > 0 ? tc / (S.pot + tc) : 0;
    const rnd = Math.random();

    if (stack < 1) { act('B', 'check'); return; }

    if (tc === 0) {
      if (eq > tune.betThresh || rnd < tune.bluff) {
        const amt = eq > 0.8 ? 4 : eq > 0.66 ? 2 : 1;
        act('B', 'bet', Math.min(amt, stack, S.stack.A));
      } else {
        act('B', 'check');
      }
      return;
    }

    const need = potOdds + tune.margin;
    const canRaise = stack > tc + 1 && eq > 0.84 && rnd < 0.3 + tune.aggro * 0.3;
    if (canRaise) { act('B', 'raise', 1); return; }

    if (eq >= need || (tune.aggro > 0.4 && eq >= need - 0.09) || rnd < tune.bluff * 0.6) {
      act('B', 'call');
    } else {
      act('B', 'fold');
    }
  }

  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    const reveal = S.reveal || S.screen === 'result';
    const rr = S.roundResult;
    return {
      gameId: 'indianholdem',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      stack: { ...S.stack },
      community: S.community.slice(),
      cards: { A: S.cards.A, B: reveal ? S.cards.B : null },
      committed: { ...S.committed },
      pot: S.pot,
      bet: S.bet,
      turn: S.turn,
      phase: S.phase,
      busy: !!S.busy,
      thinking: !!S.thinking,
      feed: S.feed.slice(),
      roundResult: rr ? { ...rr, bCard: reveal ? rr.bCard : null } : null,
      finalWinner: S.finalWinner,
      reveal,
      names: { ...S.names },
      startChips: S.startChips,
      timerSec: S.timerSec,
      seen: { ...S.seen },
      leader: S.leader,
      lastAction: S.lastAction || null,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'indianholdem') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const local = { betAmount: S.betAmount };
    Object.assign(S, snap, local);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.screen === 'play' && snap.round === 1 && snap.phase === 'act' && !(snap.feed || []).length) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'indianholdem',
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

  /* ======================================================================
     렌더
     ====================================================================== */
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
        <div class="k">SHOWDOWN HOLD'EM</div>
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
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('인디언 홀덤', `${S.startChips}칩 · 공유 카드 2장`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>내 카드는 이마 위에</h2>
          <p>공유 카드 2장과 <b>상대 카드</b>만 보입니다.<br>내 카드는 모른 채, 족보와 승부로 겨루세요.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>족보</b> 트리플 &gt; 스트레이트 &gt; 더블 &gt; 조합 없음(숫자 비교).<br>
          <b>페널티</b> 스트레이트·트리플을 들고 다이하면 10칩을 상대에게 줍니다.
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
    const p = matchPrefs('indianholdem');
    return `
      <div class="ms-quick-note">지난 설정 — <b>${p.timer > 0 ? `${p.timer}초` : '무제한'}</b> · <b>${p.chips}칩</b></div>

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
      </div>

      <div class="setup-block">
        <div class="lbl">시작 칩</div>
        <div class="seg seg-3">
          ${CHIP_OPTIONS.map((c) => `<button type="button" data-chips="${c}" class="${S.startChips === c ? 'is-active gold' : ''}">${c}칩</button>`).join('')}
        </div>
        <p class="seg-note">한쪽 칩이 0이 되면 종료합니다. 앱은 15라운드를 넘기면 남은 칩으로 승부를 가립니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 승부마다 커튼이 뜹니다.`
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
      title: '인디언 홀덤 · 경기 설정',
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
          ctx.go('#/online?game=indianholdem');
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
      const p = matchPrefs('indianholdem');
      S.timerSec = Number(p.timer) || 0;
      S.startChips = Number(p.chips) || 20;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newGame();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function cardHTML(v) {
    if (v == null) return `<div class="pcard hidden has-art">${cardBackOrnament('gold')}<span class="pc-q">?</span></div>`;
    const tierCls = v >= 10 ? 'is-ten' : v >= 8 ? 'is-high' : '';
    return `<div class="pcard face has-art ${tierCls}">
      ${pokerRankCrest(v)}
      <span class="pc-pip-tl">${v}</span>
      <span class="pc-num">${v}</span>
      <span class="pc-suit">${v === 10 ? 'ROYAL' : '/10'}</span>
      <span class="pc-pip-br">${v}</span>
    </div>`;
  }

  function myCardHTML() {
    const v = S.cards[S.viewer];
    const known = S.reveal || S.phase === 'round-end';
    if (v == null) return `<div class="pcard hidden has-art">${cardBackOrnament('violet')}<span class="pc-q">?</span></div>`;
    if (!known) {
      return `<div class="pcard hidden has-art ih-forehead">${cardBackOrnament('violet')}<span class="pc-q">?</span><span class="pc-tag">내 이마</span></div>`;
    }
    return cardHTML(v);
  }

  function handTagHTML(player) {
    if (!S.reveal && S.phase !== 'round-end') return '';
    const tier = handOf(S.cards[player], S.community[0], S.community[1]).tier;
    if (!tier) return '';
    return `<span class="ih-tier t${tier}">${TIER_KO[tier]}</span>`;
  }

  function controlsHTML() {
    if (S.roundResult) {
      const canEnd = shouldEnd();
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>라운드 결과</span><span class="to-call">R${S.round}</span></div>
        <button class="btn btn-gold btn-block btn-lg" data-act="next-round" type="button">
          ${canEnd ? '경기 결과 보기' : '다음 라운드'}
        </button>
      </div>`;
    }
    if (S.phase !== 'act') return '';
    const v = S.viewer;
    if (S.thinking) return `<div class="ip-controls"><div class="feed-empty">상대가 고민 중입니다…</div></div>`;
    if (!canActNow(v)) return `<div class="ip-controls"><div class="feed-empty">${esc(nameOf(S.turn))}님의 차례입니다…</div></div>`;

    const tc = toCall(v);
    const stack = S.stack[v];
    const oppStack = S.stack[other(v)];

    if (tc === 0) {
      const maxBet = Math.min(stack, oppStack);
      const canBet = maxBet >= 1;
      const amts = [1, 2, 3, 5].filter((a) => a <= maxBet);
      if (S.betAmount > maxBet) S.betAmount = Math.max(1, maxBet);
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 승부</span><span class="to-call zero">${canBet ? '체크 가능' : '올인 상태'}</span></div>
        ${canBet ? `<div class="bet-amount">
          <span class="lbl">승부</span>
          <div class="bet-chips">
            ${amts.map((a) => `<button class="bet-chip ${a === S.betAmount ? 'is-active' : ''}" data-amt="${a}" type="button">${a}</button>`).join('')}
          </div>
        </div>` : ''}
        <div class="ip-btns">
          <button class="btn btn-ghost" data-act="check" type="button">체크</button>
          <button class="btn btn-gold" data-act="bet" type="button" ${canBet ? '' : 'disabled'}>${S.betAmount}칩 승부</button>
        </div>
      </div>`;
    }

    const canRaise = stack > tc && stack - tc >= 1 && oppStack >= 1;
    const amts = [1, 2, 3, 5].filter((a) => a <= Math.max(1, Math.min(stack - tc, oppStack)));
    return `<div class="ip-controls">
      <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 콜 금액</span><span class="to-call">${tc}칩</span></div>
      ${canRaise ? `<div class="bet-amount">
        <span class="lbl">레이즈 +</span>
        <div class="bet-chips">
          ${amts.map((a) => `<button class="bet-chip ${a === S.betAmount ? 'is-active' : ''}" data-amt="${a}" type="button">${a}</button>`).join('')}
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
    const rows = S.feed.slice(-8).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기록이 없습니다</div>'}</div>`;
  }

  function hintHTML() {
    if (S.roundResult) return '';
    const v = S.viewer;
    if (S.cards[other(v)] == null || S.community.length < 2) return '';
    const eq = equityFor(v);
    const t = eq.tiers;
    const pct = (n) => (eq.total ? Math.round((n / eq.total) * 100) : 0);
    return `<details class="log-box" data-hint>
      <summary>확률 힌트 · 내 카드가 이길 확률<span class="chev">▾</span></summary>
      <div class="infer-wrap">
        <div style="display:flex;align-items:center;gap:12px">
          <div style="font-family:var(--font-display);font-size:26px;color:var(--gold)">${eq.pct}%</div>
          <div style="flex:1">
            <div class="bar"><span class="b-win" style="width:${eq.pct}%"></span></div>
            <p class="infer-note">상대 카드 <b style="color:var(--ink)">${S.cards[other(v)]}</b> · 공유 ${S.community[0]}·${S.community[1]} · 남은 카드 ${eq.total}장 기준</p>
          </div>
        </div>
        <div class="ih-tier-row">
          <span>트리플 <b>${pct(t[3])}%</b></span>
          <span>스트레이트 <b>${pct(t[2])}%</b></span>
          <span>더블 <b>${pct(t[1])}%</b></span>
          <span>조합 없음 <b>${pct(t[0])}%</b></span>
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
        subText = `${esc(nameOf(res.folder))} 다이${res.penalty ? ` · 페널티 ${res.penalty}칩` : ''} — <b>${esc(nameOf(res.winner))}</b> 팟 획득`;
      } else if (res.winner === 'draw') {
        subText = `쇼다운 무승부 — 참가 포인트 ${res.pot}칩을 다음 판으로 이월`;
      } else {
        subText = `쇼다운 <b>${esc(nameOf(res.winner))}</b> 승리 — ${res.aCard} : ${res.bCard}`;
      }
    } else {
      subText = S.phase === 'act' ? `${esc(nameOf(S.turn))} 차례 · 팟 <b>${S.pot}</b>칩` : '카드를 나눠주는 중…';
    }

    const tb = res
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 판을 진행하세요' })
      : canActNow(v)
        ? turnBannerHTML({ state: 'mine', detail: `팟 ${S.pot}칩 · 체크 / 승부 / 콜 / 다이 선택` })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 승부 중…` });

    shell(`
      ${head('인디언 홀덤', `R${S.round}/${MAX_ROUNDS}`)}
      ${onlineBanner()}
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

          <div class="ih-community">
            <span class="ih-comm-lbl">SHARED</span>
            <div class="ih-comm-cards">
              ${S.community.map((c) => cardHTML(c)).join('')}
            </div>
          </div>

          <div class="ip-cards">
            <div class="ip-card-slot">
              <span class="cap">${esc(nameOf('A'))} ${handTagHTML('A')}</span>
              ${v === 'A' ? myCardHTML() : cardHTML(S.cards.A)}
            </div>
            <div class="ip-card-slot">
              <span class="cap">${esc(nameOf('B'))} ${handTagHTML('B')}</span>
              ${v === 'B' ? myCardHTML() : cardHTML(S.cards.B)}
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
    const myWin = online ? w === seat : w === 'A';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : myWin ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && !myWin) ? 'lose' : 'win';
    const sub = w === 'draw'
      ? '칩이 같습니다. 다시 겨뤄보세요.'
      : `${nameOf(w)}님이 ${Math.max(S.stack.A, S.stack.B)} : ${Math.min(S.stack.A, S.stack.B)}로 이겼습니다. (${S.round}라운드)`;

    shell(`
      ${head('경기 결과', `${S.round}라운드`)}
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
      if (a === 'rules') { sfx.tap(); openRules('indianholdem'); return; }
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
        newGame();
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
        if (a.t === 'act') act('B', a.d && a.d.a, Number((a.d && a.d.amt) || 1));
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
