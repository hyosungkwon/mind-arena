/* ==========================================================================
   games/lovewins.js — 러브 윈즈 올 (LOVE WINS ALL · 1:1 가위바위보 포커·블러핑)
   · ROADMAP.md §7.3.1 ⑨ 사양 구현 (데스게임 S1·S2 대표 1:1)
   · 49장 덱: 가위(S) 18 · 바위(R) 12 · 보(P) 12 · 러브(L) 6 · 라이어(X) 1
   · 공유 카드 1장 + 개인 카드 3장 = 4장 족보 9단계:
       9 러브 윈즈 올(L×4) > 8 쓰리 러브(L×3) > 7 포카드 > 6 믹스(L·S·R·P)
       > 5 투 러브(L×2) > 4 투페어 > 3 트리플 > 2 원페어 > 1 원 러브(L×1)
   · 진행: 앤티 1칩 · 개인 2장 + 공유 1장 → 1차 승부 → 3번째 카드 + 1장 동시 공개
           → 족보 선언(거짓 블러핑 가능) → 2차 승부 → 쇼다운
   · 라이어(X): 원하는 카드(S/R/P/L)로 위장 가능. 동급 비교 시 라이어 패배,
     라이어 사용 후 쇼다운 패배 시 추가 페널티 5칩!
   · 동률 시 가위바위보 상성(가위>보>바위>가위), 그래도 같으면 무승부(판돈 이월)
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

export const CARD_META = {
  S: { id: 'S', name: '가위', ico: '✌', cls: 'c-s' },
  R: { id: 'R', name: '바위', ico: '✊', cls: 'c-r' },
  P: { id: 'P', name: '보', ico: '✋', cls: 'c-p' },
  L: { id: 'L', name: '러브', ico: '♥', cls: 'c-l' },
  X: { id: 'X', name: '라이어', ico: '🎭', cls: 'c-x' },
};

export const HAND_RANKS = [
  { rank: 9, id: 'lwa', name: '러브 윈즈 올', desc: '러브 4장' },
  { rank: 8, id: 'l3', name: '쓰리 러브', desc: '러브 3장' },
  { rank: 7, id: 'four', name: '포카드', desc: '같은 패 4장' },
  { rank: 6, id: 'mix', name: '믹스', desc: '러브·가위·바위·보 각 1장' },
  { rank: 5, id: 'l2', name: '투 러브', desc: '러브 2장' },
  { rank: 4, id: 'two', name: '투페어', desc: '같은 패 2쌍' },
  { rank: 3, id: 'tri', name: '트리플', desc: '같은 패 3장' },
  { rank: 2, id: 'one', name: '원페어', desc: '같은 패 2장' },
  { rank: 1, id: 'l1', name: '원 러브', desc: '러브 1장' },
];

const MAX_ROUNDS = 10;
const LIAR_PENALTY = 5;
const CHIP_OPTS = [20, 35];
const TIMER_OPTS = [0, 20, 30, 45];

export function buildDeck() {
  const deck = [
    ...Array(18).fill('S'),
    ...Array(12).fill('R'),
    ...Array(12).fill('P'),
    ...Array(6).fill('L'),
    'X',
  ];
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

/** 가위>보>바위>가위 상성 비교: +1(a승), -1(b승), 0(무) */
export function rpsCompare(a, b) {
  if (!a || !b || a === b) return 0;
  if ((a === 'S' && b === 'P') || (a === 'P' && b === 'R') || (a === 'R' && b === 'S')) return 1;
  return -1;
}

/**
 * 4장 카드(라이어 'X'가 있으면 liarAs로 치환) 족보 평가
 */
export function evaluateHand(cards, liarAs = null) {
  const hasLiar = cards.includes('X');
  const resolved = cards.map((c) => (c === 'X' ? (liarAs || 'L') : c));
  const cnt = { S: 0, R: 0, P: 0, L: 0 };
  for (let i = 0; i < resolved.length; i += 1) {
    if (cnt[resolved[i]] != null) cnt[resolved[i]] += 1;
  }
  const rps = ['S', 'R', 'P'];
  if (cnt.L === 4) return { rank: 9, name: '러브 윈즈 올', keySym: null, hasLiar };
  if (cnt.L === 3) return { rank: 8, name: '쓰리 러브', keySym: null, hasLiar };
  for (const sym of rps) {
    if (cnt[sym] === 4) return { rank: 7, name: `포카드 (${CARD_META[sym].name})`, keySym: sym, hasLiar };
  }
  if (cnt.L === 1 && cnt.S === 1 && cnt.R === 1 && cnt.P === 1) {
    return { rank: 6, name: '믹스', keySym: null, hasLiar };
  }
  if (cnt.L === 2) {
    const rem = rps.filter((s) => cnt[s] > 0);
    return { rank: 5, name: '투 러브', keySym: rem.length === 1 ? rem[0] : null, hasLiar };
  }
  if (cnt.L === 0) {
    const pairs = rps.filter((s) => cnt[s] === 2);
    if (pairs.length === 2) {
      const missing = rps.find((s) => cnt[s] === 0);
      return { rank: 4, name: `투페어 (${CARD_META[pairs[0]].name}·${CARD_META[pairs[1]].name})`, keySym: missing, pairs, hasLiar };
    }
    const trip = rps.find((s) => cnt[s] === 3);
    if (trip) return { rank: 3, name: `트리플 (${CARD_META[trip].name})`, keySym: trip, hasLiar };
    const pair = rps.find((s) => cnt[s] === 2);
    if (pair) return { rank: 2, name: `원페어 (${CARD_META[pair].name})`, keySym: pair, hasLiar };
  }
  return { rank: 1, name: '원 러브', keySym: null, hasLiar };
}

/** 라이어 카드 보유 시 가장 높은 족보를 만드는 변신 카드 자동 탐색 */
export function bestLiarChoice(cards) {
  if (!cards.includes('X')) return null;
  let best = 'L';
  let bestRank = -1;
  for (const cand of ['L', 'S', 'R', 'P']) {
    const ev = evaluateHand(cards, cand);
    if (ev.rank > bestRank) {
      bestRank = ev.rank;
      best = cand;
    }
  }
  return best;
}

/**
 * 쇼다운 승패 판정
 * 반환: { winner: 'A'|'B'|'draw', evalA, evalB, reason }
 */
export function compareShowdown(cardsA, liarA, cardsB, liarB) {
  const evalA = evaluateHand(cardsA, liarA);
  const evalB = evaluateHand(cardsB, liarB);
  if (evalA.rank !== evalB.rank) {
    const w = evalA.rank > evalB.rank ? 'A' : 'B';
    return { winner: w, evalA, evalB, reason: `${w === 'A' ? evalA.name : evalB.name} 우세` };
  }
  // 동급 족보에서 한쪽만 라이어 사용 시 라이어 패배!
  if (evalA.hasLiar !== evalB.hasLiar) {
    const w = evalA.hasLiar ? 'B' : 'A';
    return { winner: w, evalA, evalB, reason: '동급 족보 · 라이어 사용 측 패배' };
  }
  // 투페어 동률: 서로 다른 심볼끼리 상성 비교
  if (evalA.rank === 4 && evalA.pairs && evalB.pairs) {
    const diffA = evalA.pairs.find((s) => !evalB.pairs.includes(s));
    const diffB = evalB.pairs.find((s) => !evalA.pairs.includes(s));
    if (diffA && diffB) {
      const c = rpsCompare(diffA, diffB);
      if (c !== 0) return { winner: c > 0 ? 'A' : 'B', evalA, evalB, reason: `투페어 상성 (${CARD_META[c > 0 ? diffA : diffB].name} 승)` };
    }
    return { winner: 'draw', evalA, evalB, reason: '동일 투페어 · 무승부(이월)' };
  }
  // 주력 심볼 가위바위보 상성 비교
  if (evalA.keySym && evalB.keySym) {
    const c = rpsCompare(evalA.keySym, evalB.keySym);
    if (c !== 0) {
      return { winner: c > 0 ? 'A' : 'B', evalA, evalB, reason: `동급 상성 (${CARD_META[c > 0 ? evalA.keySym : evalB.keySym].name} 승)` };
    }
  }
  return { winner: 'draw', evalA, evalB, reason: '동급 무승부 · 판돈 이월' };
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountLoveWins(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('lovewins');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    startChips: Number(prefs.chips) === 20 ? 20 : 35,
    names: { A: '', B: '' },
    deck: [],
    round: 1,
    carryOver: false,
    pot: 0,
    chips: { A: 35, B: 35 },
    bet: { A: 0, B: 0 },
    acted: { A: false, B: false },
    lead: 'A',
    turn: 'A',
    viewer: 'A',
    phase: 'bet1', // 'bet1' | 'revealPick' | 'declare' | 'bet2' | 'showdown'
    shared: null,
    hands: { A: [], B: [] },
    openIdx: { A: null, B: null }, // 공개 선택한 카드 인덱스 (0..2)
    openCard: { A: null, B: null },
    declared: { A: null, B: null }, // 선언한 족보 이름
    liarAs: { A: null, B: null }, // 라이어 변신 지정
    showdown: null, // { winner, evalA, evalB, reason, foldBy?, penalty? }
    lastNotice: '',
    finalWinner: null,
    thinking: false,
    busy: false,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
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
  }

  function drawCard() {
    if (S.deck.length === 0) S.deck = buildDeck();
    return S.deck.pop();
  }

  /* ---------- 제한시간 ---------- */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function canActNow(p) {
    if (S.screen !== 'play' || S.thinking || S.busy) return false;
    if (S.phase === 'bet1' || S.phase === 'bet2') return S.turn === p;
    if (S.phase === 'revealPick') return S.openIdx[p] === null;
    if (S.phase === 'declare') return S.turn === p && !S.declared[p];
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
    if (S.thinking) return 'AI 생각 중';
    if (S.phase === 'bet1') return '1차 승부';
    if (S.phase === 'revealPick') return '공개 카드 선택';
    if (S.phase === 'declare') return '족보 선언';
    if (S.phase === 'bet2') return '2차 승부';
    return '쇼다운';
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

  function onTimeout() {
    if (dead || !canActNow(S.viewer)) return;
    const p = S.viewer;
    if (S.phase === 'bet1' || S.phase === 'bet2') {
      const toCall = Math.max(0, S.bet[other(p)] - S.bet[p]);
      toast('시간 초과 · 자동 대응', 1800);
      handleBet(p, toCall === 0 ? 'check' : 'fold');
      return;
    }
    if (S.phase === 'revealPick') {
      toast('시간 초과 · 첫 카드 자동 공개', 1800);
      pickOpenCard(p, 0);
      return;
    }
    if (S.phase === 'declare') {
      const ev = evaluateHand([S.shared, ...S.hands[p]], bestLiarChoice([S.shared, ...S.hands[p]]));
      toast('시간 초과 · 현재 족보 자동 선언', 1800);
      submitDeclare(p, ev.name, bestLiarChoice([S.shared, ...S.hands[p]]));
    }
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     매치 & 라운드 생명주기
     ====================================================================== */
  function startRound() {
    clearTimers();
    timer.stop();
    if (S.deck.length < 10) S.deck = buildDeck();

    if (!S.carryOver) {
      const aAnte = Math.min(1, S.chips.A);
      const bAnte = Math.min(1, S.chips.B);
      S.chips.A -= aAnte;
      S.chips.B -= bAnte;
      S.pot = aAnte + bAnte;
    }
    S.carryOver = false;
    S.bet = { A: 0, B: 0 };
    S.acted = { A: false, B: false };
    S.shared = drawCard();
    S.hands = {
      A: [drawCard(), drawCard()],
      B: [drawCard(), drawCard()],
    };
    S.openIdx = { A: null, B: null };
    S.openCard = { A: null, B: null };
    S.declared = { A: null, B: null };
    S.liarAs = { A: null, B: null };
    S.showdown = null;
    S.phase = 'bet1';
    S.turn = S.lead;
    S.viewer = online ? seat : (S.mode === 'local' ? S.lead : 'A');
    S.thinking = false;
    S.busy = false;
    S.lastNotice = `R${S.round} 시작 · 공유 카드 [${CARD_META[S.shared].ico} ${CARD_META[S.shared].name}] 공개 · ${nameOf(S.turn)}님 1차 승부!`;
    paint();

    if (S.mode === 'ai' && S.turn === 'B') runAiStep();
  }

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
    S.deck = buildDeck();
    S.round = 1;
    S.carryOver = false;
    S.pot = 0;
    S.chips = { A: S.startChips, B: S.startChips };
    S.lead = Math.random() < 0.5 ? 'A' : 'B';
    S.finalWinner = null;
    startRound();
  }

  async function handleBet(p, action, amount = 0) {
    if (dead || (S.phase !== 'bet1' && S.phase !== 'bet2') || S.turn !== p || S.busy) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.busy = true;
      sfx.tap();
      sendAction({ t: 'bet', action, amount, seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    const opp = other(p);
    const toCall = Math.max(0, S.bet[opp] - S.bet[p]);

    if (action === 'fold') {
      S.chips[opp] += S.pot;
      const wonPot = S.pot;
      S.pot = 0;
      S.lead = opp;
      S.phase = 'showdown';
      S.showdown = {
        winner: opp,
        foldBy: p,
        wonPot,
        reason: `${nameOf(p)}님 포기 · ${nameOf(opp)}님이 ${wonPot}칩 획득`,
      };
      S.lastNotice = S.showdown.reason;
      sfx.flip();
      paint();
      return;
    }

    if (action === 'check' && toCall === 0) {
      S.acted[p] = true;
      S.lastNotice = `${nameOf(p)}님 체크`;
      sfx.tap();
    } else if (action === 'call') {
      const pay = Math.min(toCall, S.chips[p]);
      S.chips[p] -= pay;
      S.bet[p] += pay;
      S.pot += pay;
      S.acted[p] = true;
      S.lastNotice = `${nameOf(p)}님 콜 (${pay}칩)`;
      sfx.place();
    } else if (action === 'raise') {
      const extra = Math.max(1, Number(amount) || 2);
      const want = toCall + extra;
      const pay = Math.min(want, S.chips[p]);
      if (pay <= 0) return;
      S.chips[p] -= pay;
      S.bet[p] += pay;
      S.pot += pay;
      S.acted[p] = true;
      S.acted[opp] = false;
      S.lastNotice = `${nameOf(p)}님 ${toCall === 0 ? '베팅' : '레이즈'} (+${pay}칩)`;
      sfx.point();
    } else {
      return;
    }

    // 베팅 라운드 종료 조건: 양쪽 모두 행동했고 베팅액이 같거나 한쪽이 올인
    const settled = (S.acted.A && S.acted.B && S.bet.A === S.bet.B)
      || (S.acted[p] && (S.chips.A === 0 || S.chips.B === 0) && S.bet[p] >= Math.min(S.bet[opp], S.bet[p] + S.chips[p]));

    if (settled) {
      if (S.phase === 'bet1') {
        // 3번째 카드 분배 → 1장 동시 공개 단계
        S.hands.A.push(drawCard());
        S.hands.B.push(drawCard());
        S.phase = 'revealPick';
        S.openIdx = { A: null, B: null };
        S.lastNotice = '3번째 카드를 받았습니다! 상대에게 공개할 내 카드 1장을 고르세요.';
        if (S.mode === 'ai') {
          // AI 공개 카드 미리 선택
          const aiIdx = chooseAiOpenIdx(S.hands.B);
          S.openIdx.B = aiIdx;
        }
        if (S.mode === 'local') {
          timer.stop();
          S.viewer = 'A';
          await showCurtain({
            name: nameOf('A'),
            tag: `R${S.round} · OPEN CARD`,
            text: `3번째 카드를 받았습니다.<br><b>${esc(nameOf('A'))}</b>님부터 상대에게 공개할 카드 1장을 고르세요.`,
          });
          if (dead) return;
        }
        paint();
        return;
      }
      // 2차 승부 종료 → 쇼다운!
      resolveShowdown();
      return;
    }

    S.turn = opp;
    if (S.mode === 'local') {
      timer.stop();
      S.viewer = opp;
      await showCurtain({
        name: nameOf(opp),
        tag: `R${S.round} · BET`,
        text: `${esc(S.lastNotice)}<br>화면을 넘겨 <b>${esc(nameOf(opp))}</b>님이 대응하세요.`,
      });
      if (dead) return;
    }
    paint();
    if (S.mode === 'ai' && S.turn === 'B') runAiStep();
  }

  function chooseAiOpenIdx(hand) {
    // 러브/라이어는 가급적 숨기고 일반 카드를 공개
    const idx = hand.findIndex((c) => c !== 'L' && c !== 'X');
    return idx >= 0 ? idx : 0;
  }

  async function pickOpenCard(p, idx) {
    if (dead || S.phase !== 'revealPick' || S.openIdx[p] !== null) return;
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0 || i >= S.hands[p].length) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.openIdx.B = i;
      S.busy = true;
      sfx.place();
      sendAction({ t: 'open', idx: i, seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    S.openIdx[p] = i;
    sfx.place();

    if (S.mode === 'local' && p === 'A' && S.openIdx.B === null) {
      timer.stop();
      S.viewer = 'B';
      await showCurtain({
        name: nameOf('B'),
        tag: `R${S.round} · OPEN CARD`,
        text: `<b>${esc(nameOf('A'))}</b>님이 공개 카드를 골랐습니다.<br>화면을 넘겨 <b>${esc(nameOf('B'))}</b>님의 공개 카드 1장을 고르세요.`,
      });
      if (dead) return;
      paint();
      return;
    }

    if (S.openIdx.A !== null && S.openIdx.B !== null) {
      S.openCard = { A: S.hands.A[S.openIdx.A], B: S.hands.B[S.openIdx.B] };
      S.phase = 'declare';
      S.turn = S.lead;
      S.lastNotice = `공개 카드: ${nameOf('A')} [${CARD_META[S.openCard.A].ico}] · ${nameOf('B')} [${CARD_META[S.openCard.B].ico}] — ${nameOf(S.turn)}님부터 족보를 선언하세요!`;
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = S.turn;
        await showCurtain({
          name: nameOf(S.turn),
          tag: `R${S.round} · DECLARE`,
          text: `양쪽 공개 카드가 열렸습니다!<br><b>${esc(nameOf(S.turn))}</b>님부터 자신의 족보를 선언하세요(거짓 선언 가능).`,
        });
        if (dead) return;
      }
      sfx.flip();
      paint();
      if (S.mode === 'ai' && S.turn === 'B') runAiStep();
      return;
    }

    S.lastNotice = `${nameOf('B')}님의 공개 카드 선택을 기다리는 중…`;
    paint();
  }

  async function submitDeclare(p, rankName, liarChoice = null) {
    if (dead || S.phase !== 'declare' || S.turn !== p || S.declared[p]) return;

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.declared.B = rankName;
      S.liarAs.B = liarChoice;
      S.busy = true;
      sfx.place();
      sendAction({ t: 'declare', rankName, liarChoice, seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    S.declared[p] = rankName;
    if (S.hands[p].includes('X') || S.shared === 'X') {
      S.liarAs[p] = liarChoice || bestLiarChoice([S.shared, ...S.hands[p]]);
    }
    sfx.place();

    const opp = other(p);
    if (!S.declared[opp]) {
      S.turn = opp;
      S.lastNotice = `${nameOf(p)}님 선언: "${rankName}" · 이제 ${nameOf(opp)}님이 선언하세요!`;
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = opp;
        await showCurtain({
          name: nameOf(opp),
          tag: `R${S.round} · DECLARE`,
          text: `<b>${esc(nameOf(p))}</b>님이 "<b>${esc(rankName)}</b>"을(를) 선언했습니다.<br>화면을 넘겨 <b>${esc(nameOf(opp))}</b>님이 족보를 선언하세요.`,
        });
        if (dead) return;
      }
      paint();
      if (S.mode === 'ai' && S.turn === 'B') runAiStep();
      return;
    }

    // 양쪽 선언 완료 → 2차 승부
    S.phase = 'bet2';
    S.bet = { A: 0, B: 0 };
    S.acted = { A: false, B: false };
    S.turn = S.lead;
    S.lastNotice = `선언 완료! (${nameOf('A')} "${S.declared.A}" vs ${nameOf('B')} "${S.declared.B}") · 2차 승부 시작!`;
    if (S.mode === 'local') {
      timer.stop();
      S.viewer = S.turn;
      await showCurtain({
        name: nameOf(S.turn),
        tag: `R${S.round} · FINAL BET`,
        text: `양쪽 선언이 끝났습니다.<br><b>${esc(nameOf(S.turn))}</b>님부터 2차 승부를 진행하세요.`,
      });
      if (dead) return;
    }
    paint();
    if (S.mode === 'ai' && S.turn === 'B') runAiStep();
  }

  function resolveShowdown() {
    const cardsA = [S.shared, ...S.hands.A];
    const cardsB = [S.shared, ...S.hands.B];
    const liarA = cardsA.includes('X') ? (S.liarAs.A || bestLiarChoice(cardsA)) : null;
    const liarB = cardsB.includes('X') ? (S.liarAs.B || bestLiarChoice(cardsB)) : null;
    const res = compareShowdown(cardsA, liarA, cardsB, liarB);

    let penaltyMsg = '';
    if (res.winner === 'draw') {
      S.carryOver = true;
      S.showdown = { ...res, wonPot: 0, reason: `${res.reason} (판돈 ${S.pot}칩 이월)` };
      sfx.draw();
    } else {
      const loser = other(res.winner);
      const wonPot = S.pot;
      S.chips[res.winner] += wonPot;
      S.pot = 0;
      S.lead = res.winner;
      // 라이어 패배 시 추가 5칩 벌칙!
      const loserUsedLiar = loser === 'A' ? res.evalA.hasLiar : res.evalB.hasLiar;
      if (loserUsedLiar) {
        const pen = Math.min(LIAR_PENALTY, S.chips[loser]);
        S.chips[loser] -= pen;
        S.chips[res.winner] += pen;
        penaltyMsg = ` · 🎭 라이어 패배 벌칙 ${pen}칩!`;
      }
      S.showdown = { ...res, wonPot, reason: `${nameOf(res.winner)} 승리 (+${wonPot}칩 · ${res.reason}${penaltyMsg})` };
      if (res.winner === 'A' || S.mode === 'local') sfx.win();
      else sfx.lose();
    }
    S.phase = 'showdown';
    S.lastNotice = S.showdown.reason;
    paint();
  }

  function nextRoundOrFinish() {
    if (dead || S.phase !== 'showdown') return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      sendAction({ t: 'next', seq: actSync.nextSeq() });
      paint(false);
      return;
    }
    if (S.chips.A <= 0 || S.chips.B <= 0 || S.round >= MAX_ROUNDS) {
      finishMatch();
      return;
    }
    S.round += 1;
    startRound();
  }

  async function runAiStep() {
    if (dead || S.screen !== 'play' || S.mode !== 'ai') return;
    S.thinking = true;
    paint();
    await wait(600 + Math.random() * 450);
    if (dead || S.screen !== 'play') return;
    S.thinking = false;

    const fullB = [S.shared, ...S.hands.B];
    const liarB = bestLiarChoice(fullB);
    const evB = evaluateHand(fullB, liarB);

    if (S.phase === 'declare' && S.turn === 'B') {
      // 블러핑형은 가끔 한두 단계 높은 족보 거짓 선언!
      let decl = evB.name;
      if (S.persona === 'bluffer' && Math.random() < 0.45) {
        const higher = HAND_RANKS.filter((r) => r.rank > evB.rank && r.rank <= Math.min(8, evB.rank + 3));
        if (higher.length) decl = higher[Math.floor(Math.random() * higher.length)].name;
      } else if (S.persona === 'aggressive' && evB.rank <= 2 && Math.random() < 0.3) {
        decl = '투 러브';
      }
      submitDeclare('B', decl, liarB);
      return;
    }

    if ((S.phase === 'bet1' || S.phase === 'bet2') && S.turn === 'B') {
      const toCall = Math.max(0, S.bet.A - S.bet.B);
      const strength = S.phase === 'bet1'
        ? (S.hands.B.includes('L') || S.hands.B.includes('X') ? 5 : (S.hands.B[0] === S.hands.B[1] ? 4 : 2))
        : evB.rank;
      const bluff = S.persona === 'bluffer' && Math.random() < 0.3;

      if (toCall === 0) {
        if ((strength >= 5 || (S.persona === 'aggressive' && strength >= 3) || bluff) && S.chips.B >= 2) {
          handleBet('B', 'raise', strength >= 7 ? 4 : 2);
        } else {
          handleBet('B', 'check');
        }
      } else if (strength >= 6 || (strength >= 4 && toCall <= 4) || (bluff && toCall <= 3)) {
        if (strength >= 7 && S.chips.B >= toCall + 3 && Math.random() < 0.45) {
          handleBet('B', 'raise', 3);
        } else {
          handleBet('B', 'call');
        }
      } else if (toCall <= 2 && S.persona !== 'cautious') {
        handleBet('B', 'call');
      } else {
        handleBet('B', 'fold');
      }
    }
  }

  function finishMatch() {
    if (S.screen === 'result') return;
    const w = S.chips.A > S.chips.B ? 'A' : (S.chips.B > S.chips.A ? 'B' : 'draw');
    S.finalWinner = w;
    S.screen = 'result';
    clearTimers();
    timer.stop();

    const meta = { persona: S.persona, personaName: persona().name, rounds: S.round };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'lovewins',
        winner: w,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
        names: { ...S.names },
        extra: { rounds: S.round },
      });
    } else {
      addMatch({
        gameId: 'lovewins',
        mode: S.mode,
        winner: w,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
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
     온라인 마스킹 스냅샷 (상대 비공개 카드 & 덱 절대 전송 금지!)
     ====================================================================== */
  function guestSnapshot() {
    const revealAll = S.phase === 'showdown' && !S.showdown?.foldBy;
    return {
      gameId: 'lovewins',
      screen: S.screen,
      mode: 'online',
      startChips: S.startChips,
      round: S.round,
      pot: S.pot,
      chips: { ...S.chips },
      bet: { ...S.bet },
      lead: S.lead,
      turn: S.turn,
      phase: S.phase,
      names: { ...S.names },
      shared: S.shared,
      myHand: S.hands.B.slice(),
      oppHandCount: S.hands.A.length,
      oppHandReveal: revealAll ? S.hands.A.slice() : null,
      openIdxB: S.openIdx.B,
      openCard: { ...S.openCard },
      declared: { ...S.declared },
      liarAsB: S.liarAs.B,
      showdown: S.showdown ? { ...S.showdown } : null,
      lastNotice: S.lastNotice,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'lovewins') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasResult = S.screen === 'result';

    S.screen = snap.screen;
    S.startChips = snap.startChips || 35;
    S.round = snap.round || 1;
    S.pot = snap.pot || 0;
    S.chips = snap.chips || S.chips;
    S.bet = snap.bet || S.bet;
    S.lead = snap.lead || 'A';
    S.turn = snap.turn || 'A';
    S.phase = snap.phase || 'bet1';
    S.names = snap.names || S.names;
    S.shared = snap.shared;
    S.hands = {
      A: snap.oppHandReveal ? snap.oppHandReveal.slice() : new Array(snap.oppHandCount || 2).fill(null),
      B: (snap.myHand || []).slice(),
    };
    S.openIdx = { A: null, B: snap.openIdxB ?? null };
    S.openCard = snap.openCard || { A: null, B: null };
    S.declared = snap.declared || { A: null, B: null };
    S.liarAs = { A: null, B: snap.liarAsB || null };
    S.showdown = snap.showdown || null;
    S.lastNotice = snap.lastNotice || '';
    S.finalWinner = snap.finalWinner || null;
    S.timerSec = snap.timerSec || 0;
    S.viewer = 'B';
    S.busy = false;

    if (snap.screen === 'play' && snap.round === 1 && snap.phase === 'bet1') resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'lovewins',
        winner: snap.finalWinner,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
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
        <div class="k">LOVE WINS ALL</div>
        <h1>러브 윈즈 올${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function cardEl(code, { hidden = false, picked = false, btnAttr = '' } = {}) {
    if (hidden || !code) {
      return `<div class="lw-card is-back"><b>?</b><i>HIDDEN</i></div>`;
    }
    const m = CARD_META[code] || CARD_META.S;
    const tag = btnAttr ? 'button' : 'div';
    const extra = btnAttr ? `type="button" ${btnAttr}` : '';
    return `<${tag} class="lw-card ${m.cls} ${picked ? 'is-open' : ''}" ${extra}>
      <b>${m.ico}</b>
      <i>${m.name}</i>
    </${tag}>`;
  }

  function setupRows() {
    const st = loadState();
    return [
      { k: '대전 방식', v: S.mode === 'ai' ? `AI 대전 · ${persona().name}` : `돌려쓰기 (${st.players.p1} vs ${st.players.p2})` },
      { k: '시작 칩 · 라운드', v: `각 ${S.startChips}칩 · 최대 ${MAX_ROUNDS}라운드` },
      { k: '매 턴 제한시간', v: S.timerSec > 0 ? `${S.timerSec}초` : '무제한' },
    ].map((r) => `<div class="ms-row"><span>${r.k}</span><b>${esc(r.v)}</b></div>`).join('');
  }

  function renderSetup() {
    shell(`
      ${head('경기 설정')}
      <section class="setup">
        <div class="setup-intro">
          <div class="k">RPS POKER · LOVE &amp; LIAR BLUFF</div>
          <h2>러브는 모든 것을 이긴다, 거짓 선언으로 흔들어라</h2>
          <p>가위·바위·보·<b>♥러브</b>·<b>🎭라이어</b> 49장 덱으로 4장 족보를 겨루는 블러핑 포커입니다. 공개 카드 1장과 <b>족보 선언</b>으로 상대를 흔드세요.</p>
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
      body: `<div id="lw-opt-body"></div>`,
      foot: `<button class="btn btn-gold btn-block" data-act="done" type="button">적용</button>`,
    });
    setupApi = api;
    const host = api.body.querySelector('#lw-opt-body');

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
          <label>시작 칩</label>
          <div class="seg">
            ${CHIP_OPTS.map((n) => `<button type="button" data-ochip="${n}" class="${S.startChips === n ? 'is-active' : ''}">${n}칩</button>`).join('')}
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
      if (mBtn) { sfx.tap(); if (mBtn.dataset.omode === 'online') { api.close(); ctx.go('#/online?game=lovewins'); return; } S.mode = 'ai'; draw(); return; }
      const pBtn = e.target.closest('[data-op]');
      if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.op; setPref('lastPersona', S.persona); draw(); return; }
      const cBtn = e.target.closest('[data-ochip]');
      if (cBtn) { sfx.tap(); S.startChips = Number(cBtn.dataset.ochip) === 20 ? 20 : 35; setMatchPrefs('lovewins', { chips: S.startChips }); draw(); return; }
      const tBtn = e.target.closest('[data-ot]');
      if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.ot) || 0; setMatchPrefs('lovewins', { timer: S.timerSec }); draw(); }
    });

    api.foot.querySelector('[data-act="done"]').addEventListener('click', () => {
      sfx.tap();
      api.close();
      setupApi = null;
      paint();
    });
    draw();
  }

  function renderGame() {
    const me = S.viewer;
    const opp = other(me);
    const myHand = S.hands[me] || [];
    const oppHand = S.hands[opp] || [];
    const revealAll = S.phase === 'showdown' && !S.showdown?.foldBy;
    const canAct = canActNow(me);
    const fullMine = S.shared ? [S.shared, ...myHand] : myHand;
    const hasLiar = fullMine.includes('X');
    const curLiar = S.liarAs[me] || (hasLiar ? bestLiarChoice(fullMine) : null);
    const myEval = fullMine.length === 4 ? evaluateHand(fullMine, curLiar) : null;

    // 상대 카드 렌더링 (쇼다운이면 전체 공개, 그 외엔 공개 선택한 1장만 앞면)
    let oppShownOnce = false;
    const oppCardsHtml = oppHand.map((c) => {
      if (revealAll) return cardEl(c);
      if (!oppShownOnce && S.openCard[opp] && (c === S.openCard[opp] || c === null)) {
        oppShownOnce = true;
        return cardEl(S.openCard[opp], { picked: true });
      }
      return cardEl(null, { hidden: true });
    }).join('');

    let actionHtml = '';
    if (S.phase === 'bet1' || S.phase === 'bet2') {
      const toCall = Math.max(0, S.bet[opp] - S.bet[me]);
      const maxRaise = Math.max(0, S.chips[me] - toCall);
      actionHtml = canAct ? `
        <div class="lw-bet-box">
          <div class="lw-bet-row">
            ${toCall === 0
              ? `<button type="button" class="btn" data-bet="check">체크 (0)</button>`
              : `<button type="button" class="btn btn-gold" data-bet="call">콜 (${Math.min(toCall, S.chips[me])}칩)</button>`}
            ${maxRaise >= 2 ? `<button type="button" class="btn btn-gold" data-bet="raise" data-amt="2">${toCall === 0 ? '베팅 +2' : '레이즈 +2'}</button>` : ''}
            ${maxRaise >= 5 ? `<button type="button" class="btn" data-bet="raise" data-amt="5">+5</button>` : ''}
            <button type="button" class="btn btn-ghost" data-bet="fold">포기</button>
          </div>
        </div>
      ` : `<div class="lw-wait-bar">${esc(nameOf(opp))}님의 결정을 기다리는 중…</div>`;
    } else if (S.phase === 'revealPick') {
      actionHtml = canAct
        ? `<div class="lw-pick-note">아래 <b>내 카드 3장 중 상대에게 공개할 1장</b>을 탭하세요.</div>`
        : `<div class="lw-wait-bar">${esc(nameOf(opp))}님의 공개 카드 선택을 기다리는 중…</div>`;
    } else if (S.phase === 'declare') {
      actionHtml = canAct ? `
        <div class="lw-decl-box">
          <div class="lw-sec-k">내 족보 공개 선언 (실제: <b>${esc(myEval ? myEval.name : '')}</b> · 거짓 선언 가능)</div>
          ${hasLiar ? `
            <div class="lw-liar-row">
              <span>🎭 라이어 위장:</span>
              ${['L', 'S', 'R', 'P'].map((c) => `
                <button type="button" class="lw-liar-btn ${curLiar === c ? 'is-active' : ''}" data-liar="${c}">${CARD_META[c].ico} ${CARD_META[c].name}</button>
              `).join('')}
            </div>
          ` : ''}
          <div class="lw-decl-grid">
            ${HAND_RANKS.map((h) => `
              <button type="button" class="lw-decl-btn ${myEval && myEval.rank === h.rank ? 'is-real' : ''}" data-decl="${esc(h.name)}">
                <b>${esc(h.name)}</b>
                <i>${esc(h.desc)}</i>
              </button>
            `).join('')}
          </div>
        </div>
      ` : `<div class="lw-wait-bar">${esc(nameOf(opp))}님의 족보 선언을 기다리는 중…</div>`;
    } else if (S.phase === 'showdown' && S.showdown) {
      actionHtml = `
        <div class="lw-sd-box">
          <b>${esc(S.showdown.reason)}</b>
          ${!S.showdown.foldBy ? `<span>${esc(nameOf('A'))}: ${esc(S.showdown.evalA.name)} vs ${esc(nameOf('B'))}: ${esc(S.showdown.evalB.name)}</span>` : ''}
          <button type="button" class="btn btn-gold btn-block" data-act="next">
            ${S.chips.A <= 0 || S.chips.B <= 0 || S.round >= MAX_ROUNDS ? '최종 결과 보기' : `다음 라운드 (R${S.round + 1})`}
          </button>
        </div>
      `;
    }

    shell(`
      ${head(`R${S.round}/${MAX_ROUNDS}`)}
      ${online ? onlineBanner(room) : ''}
      ${S.phase === 'showdown'
        ? turnBannerHTML({ state: 'wait', label: '쇼다운 결과', detail: '결과를 확인하고 다음 라운드로 진행하세요' })
        : canActNow(S.viewer)
          ? turnBannerHTML({ state: 'mine', detail: S.phase === 'open' ? '공개할 카드 1장을 선택하세요' : S.phase === 'declare' ? '족보를 선언하세요(거짓 가능)' : `팟 ${S.pot}칩 · 베팅 액션 선택` })
          : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 진행 중…` })}
      ${timerHTML()}

      <div class="lw-hud">
        <div class="lw-pl ${S.turn === 'A' ? 'is-turn' : ''}">
          <span>${esc(nameOf('A'))}</span>
          <b>🪙 ${S.chips.A}</b>
        </div>
        <div class="lw-pot">
          <span>POT</span>
          <b>${S.pot}칩</b>
        </div>
        <div class="lw-pl is-r ${S.turn === 'B' ? 'is-turn' : ''}">
          <span>${esc(nameOf('B'))}</span>
          <b>🪙 ${S.chips.B}</b>
        </div>
      </div>

      ${S.lastNotice ? `<div class="lw-notice">${esc(S.lastNotice)}</div>` : ''}

      <section class="lw-table">
        <div class="lw-row-block">
          <div class="lw-row-head">
            <span>${esc(nameOf(opp))}의 패</span>
            ${S.declared[opp] ? `<em class="lw-decl-pill">선언: ${esc(S.declared[opp])}</em>` : ''}
          </div>
          <div class="lw-cards">${oppCardsHtml}</div>
        </div>

        <div class="lw-shared-row">
          <span class="lw-shared-k">공유 카드 (양쪽 공통)</span>
          ${cardEl(S.shared)}
        </div>

        <div class="lw-row-block is-mine">
          <div class="lw-row-head">
            <span>내 패 (${esc(nameOf(me))})${myEval ? ` · <b>${esc(myEval.name)}</b>` : ''}</span>
            ${S.declared[me] ? `<em class="lw-decl-pill">선언: ${esc(S.declared[me])}</em>` : ''}
          </div>
          <div class="lw-cards">
            ${myHand.map((c, idx) => cardEl(c, {
              picked: S.openIdx[me] === idx,
              btnAttr: (S.phase === 'revealPick' && canAct) ? `data-open-idx="${idx}"` : '',
            })).join('')}
          </div>
        </div>
      </section>

      ${actionHtml}
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const isMeWin = online ? w === seat : (S.mode === 'ai' ? w === 'A' : w !== 'draw');
    const title = w === 'draw'
      ? '무승부'
      : (online || S.mode === 'ai')
        ? (isMeWin ? '승리!' : '패배')
        : `${nameOf(w)} 승리!`;

    shell(`
      ${head('경기 결과')}
      <section class="result-card ${w === 'draw' ? 'is-draw' : (isMeWin ? 'is-win' : 'is-lose')}">
        <div class="res-k">${S.round}라운드 완료 · 최종 보유 칩</div>
        <h2 class="res-title">${esc(title)}</h2>
        <div class="dp-res-scores">
          <div><span>${esc(nameOf('A'))}</span><b>${S.chips.A}칩</b></div>
          <div><span>${esc(nameOf('B'))}</span><b>${S.chips.B}칩</b></div>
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
    const betBtn = e.target.closest('[data-bet]');
    if (betBtn && canActNow(S.viewer)) {
      handleBet(S.viewer, betBtn.dataset.bet, Number(betBtn.dataset.amt) || 0);
      return;
    }
    const openBtn = e.target.closest('[data-open-idx]');
    if (openBtn && canActNow(S.viewer) && S.phase === 'revealPick') {
      pickOpenCard(S.viewer, Number(openBtn.dataset.openIdx));
      return;
    }
    const liarBtn = e.target.closest('[data-liar]');
    if (liarBtn && canActNow(S.viewer) && S.phase === 'declare') {
      sfx.tap();
      S.liarAs[S.viewer] = liarBtn.dataset.liar;
      paint(false);
      return;
    }
    const declBtn = e.target.closest('[data-decl]');
    if (declBtn && canActNow(S.viewer) && S.phase === 'declare') {
      submitDeclare(S.viewer, declBtn.dataset.decl, S.liarAs[S.viewer]);
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'back') { sfx.tap(); if (online) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
    if (act === 'rules') { sfx.tap(); openRules('lovewins'); return; }
    if (act === 'options') { sfx.tap(); openOptions(); return; }
    if (act === 'start' || act === 'rematch') { sfx.tap(); newMatch(); return; }
    if (act === 'setup') { sfx.tap(); S.screen = 'setup'; paint(); return; }
    if (act === 'lobby') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'next') { sfx.tap(); nextRoundOrFinish(); }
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
        if (a.t === 'bet') handleBet('B', a.action, a.amount);
        else if (a.t === 'open') pickOpenCard('B', a.idx);
        else if (a.t === 'declare') submitDeclare('B', a.rankName, a.liarChoice);
        else if (a.t === 'next') nextRoundOrFinish();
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
