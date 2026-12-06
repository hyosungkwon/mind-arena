/* ==========================================================================
   games/secretprop.js — 천기누설 (SECRET PROPOSITION · 데스게임 S1 1:1)
   · 12개 비밀 명제 중 각자 1개를 비공개 배정(상대 명제는 끝까지 비공개!)
   · 매 라운드 1~9 색/숫자 카드 중 1장 동시 제출 → 명제 달성 시 득점(+2/+3)
   · 상대의 득점 여부(⭕/❌) 로그를 보고 12개 후보 중 모순을 소거해 상대 명제를 추리!
   · 7라운드 후 최종 천기누설(+5점) 및 중간 선제 지목(+7/-3점)으로 역전 승부!
   · AI 대전 / 온라인 1:1 실시간 (`priv/{seat}` 비밀 명제 완전 격리 + actSeq 동기화)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const ROUND_OPTIONS = [5, 7, 9];
const TIMER_OPTIONS = [0, 25, 40, 60];

const CARDS = [
  { n: 1, col: 'R', dot: '🔴' },
  { n: 2, col: 'B', dot: '🔵' },
  { n: 3, col: 'G', dot: '🟢' },
  { n: 4, col: 'R', dot: '🔴' },
  { n: 5, col: 'B', dot: '🔵' },
  { n: 6, col: 'G', dot: '🟢' },
  { n: 7, col: 'R', dot: '🔴' },
  { n: 8, col: 'B', dot: '🔵' },
  { n: 9, col: 'G', dot: '🟢' },
];
const CARD_MAP = Object.fromEntries(CARDS.map((c) => [c.n, c]));

const PROPS = [
  { id: 'even',    label: '내 카드가 짝수 (2·4·6·8)',     pts: 2, check: (me) => me.n % 2 === 0 },
  { id: 'odd',     label: '내 카드가 홀수 (1·3·5·7·9)',   pts: 2, check: (me) => me.n % 2 === 1 },
  { id: 'red',     label: '내 카드가 빨강 (🔴 1·4·7)',    pts: 3, check: (me) => me.col === 'R' },
  { id: 'blue',    label: '내 카드가 파랑 (🔵 2·5·8)',    pts: 3, check: (me) => me.col === 'B' },
  { id: 'green',   label: '내 카드가 초록 (🟢 3·6·9)',    pts: 3, check: (me) => me.col === 'G' },
  { id: 'high',    label: '내 카드가 5 이상 (5~9)',       pts: 2, check: (me) => me.n >= 5 },
  { id: 'low',     label: '내 카드가 4 이하 (1~4)',       pts: 2, check: (me) => me.n <= 4 },
  { id: 'bigger',  label: '상대보다 큰 수 제출',          pts: 2, check: (me, opp) => me.n > opp.n },
  { id: 'smaller', label: '상대보다 작은 수 제출',        pts: 2, check: (me, opp) => me.n < opp.n },
  { id: 'sumeven', label: '양측 숫자의 합이 짝수',        pts: 2, check: (me, opp) => (me.n + opp.n) % 2 === 0 },
  { id: 'sum10',   label: '양측 숫자의 합이 10 이상',     pts: 2, check: (me, opp) => (me.n + opp.n) >= 10 },
  { id: 'diffcol', label: '양측 카드 색이 서로 다름',     pts: 2, check: (me, opp) => me.col !== opp.col },
];
const PROP_MAP = Object.fromEntries(PROPS.map((p) => [p.id, p]));

function pickDistinctProps() {
  const pool = PROPS.map((p) => p.id);
  const a = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
  const b = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
  return { A: a, B: b };
}

/** 주어진 라운드 기록(history)과 일치하는 후보 명제 집합 계산 */
function consistentPropsFor(history, targetSeat) {
  const other = targetSeat === 'A' ? 'B' : 'A';
  return PROPS.filter((p) => history.every((h) => {
    const me = CARD_MAP[h.cards[targetSeat]];
    const opp = CARD_MAP[h.cards[other]];
    return p.check(me, opp) === h.hit[targetSeat];
  })).map((p) => p.id);
}

function pickAiCard(S) {
  const prop = PROP_MAP[S.secrets.B];
  const lastB = S.lastCard.B;
  const avail = CARDS.filter((c) => c.n !== lastB);
  const bluffRate = S.persona === 'bluffer' ? 0.35 : S.persona === 'cautious' ? 0.12 : 0.2;
  const wantHit = Math.random() >= bluffRate;
  const scored = avail.map((c) => {
    let hits = 0;
    for (const opp of CARDS) {
      if (prop.check(c, opp)) hits += 1;
    }
    const ratio = hits / CARDS.length;
    const sc = (wantHit ? ratio : (1 - ratio)) + Math.random() * 0.25;
    return { n: c.n, sc };
  });
  scored.sort((a, b) => b.sc - a.sc);
  return scored[0].n;
}

function pickAiGuess(S) {
  const cands = consistentPropsFor(S.history, 'A');
  const pool = cands.length ? cands : PROPS.map((p) => p.id);
  return pool[Math.floor(Math.random() * pool.length)];
}

export function mountSecretProp(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('secretprop');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'play' | 'guess' | 'end'
    maxRounds: Number(isOnline ? (netSet.rounds || 7) : (savedP.rounds || 7)),
    timerSec: Number(isOnline ? (netSet.timer ?? 40) : (savedP.timer ?? 40)),
    persona: saved.prefs.lastPersona || 'cautious',

    names: { A: saved.players.me || '나', B: 'AI' },
    round: 1,
    scores: { A: 0, B: 0 },
    secrets: { A: null, B: null }, // host only!
    mySecret: null, // private own prop id
    finalSecrets: null, // revealed only on 'end'
    lastCard: { A: 0, B: 0 },
    picks: { A: null, B: null }, // host secret during round
    pickSeats: [],
    history: [], // [{ round, cards:{A,B}, hit:{A,B}, gain:{A,B} }]
    guesses: { A: null, B: null }, // final guess host secret
    guessSeats: [],
    finalGuesses: null, // revealed on 'end'
    showNotebook: false,
    feed: [],
    winner: null,
  };

  function canPickNow() {
    if (dead || isSpec || S.phase !== 'play') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !S.pickSeats.includes(mySeat);
  }

  function canGuessNow() {
    if (dead || isSpec || S.phase !== 'guess') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !S.guessSeats.includes(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'play' && S.phase !== 'guess')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'play') {
        for (const st of ['A', 'B']) {
          if (S.picks[st] == null) {
            const avail = CARDS.filter((c) => c.n !== S.lastCard[st]);
            S.picks[st] = avail[Math.floor(Math.random() * avail.length)].n;
            if (!S.pickSeats.includes(st)) S.pickSeats.push(st);
          }
        }
        toast('시간 초과 — 미제출 측 자동 제출', 1800);
        resolvePlayRound();
      } else if (S.phase === 'guess') {
        for (const st of ['A', 'B']) {
          if (!S.guesses[st]) {
            const opp = st === 'A' ? 'B' : 'A';
            const cands = consistentPropsFor(S.history, opp);
            S.guesses[st] = (cands[0] || PROPS[0].id);
            if (!S.guessSeats.includes(st)) S.guessSeats.push(st);
          }
        }
        toast('시간 초과 — 자동 천기누설 지목', 1800);
        resolveFinalGuesses();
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
    if (dead || (S.phase !== 'play' && S.phase !== 'guess') || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function pushPrivSecrets() {
    if (!isOnline || !isHost) return;
    publishPrivate('A', { gameId: 'secretprop', propId: S.secrets.A });
    publishPrivate('B', { gameId: 'secretprop', propId: S.secrets.B });
  }

  function startMatch() {
    if (isOnline) {
      const m = room.meta || {};
      S.names = { A: m.hostName || '호스트', B: m.guestName || '게스트' };
    } else {
      S.names = { A: saved.players.me || '나', B: `AI ${personaById(S.persona).name}` };
    }
    S.secrets = pickDistinctProps();
    S.mySecret = S.secrets.A;
    S.finalSecrets = null;
    S.finalGuesses = null;
    S.round = 1;
    S.scores = { A: 0, B: 0 };
    S.lastCard = { A: 0, B: 0 };
    S.history = [];
    S.guesses = { A: null, B: null };
    S.guessSeats = [];
    S.winner = null;
    S.feed = [`천기누설 개시! 내 비밀 명제를 숨기며 ${S.maxRounds}라운드 점수를 쌓으세요`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushPrivSecrets();
    startPlayRound();
  }

  function startPlayRound() {
    S.phase = 'play';
    S.picks = { A: null, B: null };
    S.pickSeats = [];
    if (!isOnline) {
      S.picks.B = pickAiCard(S);
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitCard(seat, rawNum) {
    if (dead || S.phase !== 'play') return false;
    if (seat !== 'A' && seat !== 'B') return false;
    const n = Number(rawNum);
    if (!CARD_MAP[n] || n === S.lastCard[seat]) return false;
    if (S.picks[seat] != null) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pickSeats = [...S.pickSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'card', n, seq });
      paint();
      return true;
    }

    S.picks[seat] = n;
    if (!S.pickSeats.includes(seat)) S.pickSeats.push(seat);
    sfx.chip();

    if (S.picks.A != null && S.picks.B != null) {
      resolvePlayRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolvePlayRound() {
    timer.stop();
    const cA = CARD_MAP[S.picks.A];
    const cB = CARD_MAP[S.picks.B];
    const pA = PROP_MAP[S.secrets.A];
    const pB = PROP_MAP[S.secrets.B];
    const hitA = pA.check(cA, cB);
    const hitB = pB.check(cB, cA);
    const gainA = hitA ? pA.pts : 0;
    const gainB = hitB ? pB.pts : 0;

    S.scores.A += gainA;
    S.scores.B += gainB;
    S.lastCard = { A: cA.n, B: cB.n };
    S.history.push({
      round: S.round,
      cards: { A: cA.n, B: cB.n },
      hit: { A: hitA, B: hitB },
      gain: { A: gainA, B: gainB },
    });
    S.feed.push(`R${S.round}: ${S.names.A} ${cA.dot}${cA.n}(${hitA ? `+${gainA}` : '0'}) vs ${S.names.B} ${cB.dot}${cB.n}(${hitB ? `+${gainB}` : '0'})`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    if (S.round >= S.maxRounds) {
      startGuessPhase();
    } else {
      S.round += 1;
      startPlayRound();
    }
  }

  function startGuessPhase() {
    S.phase = 'guess';
    S.guesses = { A: null, B: null };
    S.guessSeats = [];
    if (!isOnline) {
      S.guesses.B = pickAiGuess(S);
    }
    S.feed.push('🔮 최종 천기누설! 상대의 비밀 명제를 맞히면 +5점 보너스!');
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitGuess(seat, propId) {
    if (dead || S.phase !== 'guess') return false;
    if (seat !== 'A' && seat !== 'B') return false;
    if (!PROP_MAP[propId] || S.guesses[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.guessSeats = [...S.guessSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'guess', propId, seq });
      paint();
      return true;
    }

    S.guesses[seat] = propId;
    if (!S.guessSeats.includes(seat)) S.guessSeats.push(seat);
    sfx.chip();

    if (S.guesses.A && S.guesses.B) {
      resolveFinalGuesses();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveFinalGuesses() {
    timer.stop();
    const okA = S.guesses.A === S.secrets.B;
    const okB = S.guesses.B === S.secrets.A;
    if (okA) S.scores.A += 5;
    if (okB) S.scores.B += 5;
    S.finalSecrets = { ...S.secrets };
    S.finalGuesses = { A: { id: S.guesses.A, ok: okA }, B: { id: S.guesses.B, ok: okB } };
    S.phase = 'end';
    S.winner = S.scores.A > S.scores.B ? 'A' : S.scores.B > S.scores.A ? 'B' : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishOnlineMatch({
        room,
        gameId: 'secretprop',
        winner: S.winner,
        scoreA: S.scores.A,
        scoreB: S.scores.B,
        names: S.names,
        extra: { okA, okB },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'secretprop',
        mode: 'ai',
        winner: S.winner,
        scoreA: S.scores.A,
        scoreB: S.scores.B,
        names: S.names,
        meta: { okA, okB, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'secretprop',
      phase: S.phase,
      maxRounds: S.maxRounds,
      timerSec: S.timerSec,
      names: { ...S.names },
      round: S.round,
      scores: { ...S.scores },
      lastCard: { ...S.lastCard },
      pickSeats: S.pickSeats.slice(),
      history: S.history.slice(),
      guessSeats: S.guessSeats.slice(),
      finalSecrets: S.phase === 'end' ? S.finalSecrets : null,
      finalGuesses: S.phase === 'end' ? S.finalGuesses : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'secretprop' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';

    S.phase = snap.phase;
    S.maxRounds = snap.maxRounds;
    S.timerSec = snap.timerSec;
    S.names = snap.names || S.names;
    S.round = snap.round || 1;
    S.scores = snap.scores || S.scores;
    S.lastCard = snap.lastCard || { A: 0, B: 0 };
    S.pickSeats = Array.isArray(snap.pickSeats) ? snap.pickSeats.slice() : [];
    S.history = Array.isArray(snap.history) ? snap.history.slice() : [];
    S.guessSeats = Array.isArray(snap.guessSeats) ? snap.guessSeats.slice() : [];
    S.finalSecrets = snap.finalSecrets || null;
    S.finalGuesses = snap.finalGuesses || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordOnlineMatchOnce(S, {
        gameId: 'secretprop',
        winner: S.winner,
        mySeat,
        scoreA: S.scores.A,
        scoreB: S.scores.B,
        names: S.names,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 선택할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '천기누설 연결 중', '호스트가 비밀 명제를 배정하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">SECRET PROPOSITION · 1:1</div><h1>천기누설</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HIDDEN RULE DEDUCTION · 12 PROPOSITIONS</span>
            <h2>내 비밀 규칙을 숨기고, 상대의 천기를 간파하라</h2>
            <p>12개 명제 중 각자 <b>나만의 비밀 득점 명제 1개</b>를 받습니다.<br>매 라운드 1~9 카드를 제출해 점수를 쌓고, 상대의 득점 로그(⭕/❌)로 <b>상대 명제를 맞히면 +5점!</b></p>
          </div>
          <div class="rs-block">
            <div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.maxRounds === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">천기누설 시작</button>
        </div>
      </div>`;
      return;
    }

    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const myProp = S.mySecret ? PROP_MAP[S.mySecret] : null;
    const oppCands = new Set(consistentPropsFor(S.history, oppSeat));
    const myCanPick = canPickNow();
    const myCanGuess = canGuessNow();

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'play'
        ? (myCanPick
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.maxRounds} 카드 제출`, detail: '직전 라운드와 같은 숫자는 연속 사용 불가' })
          : turnBannerHTML({ state: 'wait', label: '제출 완료', detail: isSpec ? '두 플레이어가 카드를 제출 중…' : '상대의 카드 제출을 기다리는 중…' }))
        : myCanGuess
          ? turnBannerHTML({ state: 'mine', label: '🔮 최종 천기누설!', detail: `상대 명제 후보가 ${oppCands.size}개로 좁혀졌습니다 — 정답 시 +5점!` })
          : turnBannerHTML({ state: 'wait', label: '지목 완료', detail: isSpec ? '두 플레이어가 상대 명제를 지목 중…' : '상대의 최종 지목을 기다리는 중…' });

    const secretCardHtml = !isSpec && myProp ? `
      <div class="sp-secret">
        <span>🔐 내 비밀 명제 (+${myProp.pts}점)</span>
        <b>${esc(myProp.label)}</b>
      </div>` : '';

    const histHtml = S.history.length ? `
      <div class="sp-hist">
        <div class="sp-hhead">
          <span>라운드 기록 (상대 가능 후보: <b>${oppCands.size}개</b>)</span>
          <button type="button" class="btn btn-ghost btn-sm" data-act="toggle-nb">${S.showNotebook ? '후보 숨기기' : '추리 후보 보기'}</button>
        </div>
        <div class="sp-rows">
          ${S.history.map((h) => {
            const cA = CARD_MAP[h.cards.A];
            const cB = CARD_MAP[h.cards.B];
            return `<div class="sp-r">
              <b>R${h.round}</b>
              <span>${esc(S.names.A)} ${cA.dot}${cA.n} ${h.hit.A ? `<b>⭕+${h.gain.A}</b>` : '❌'}</span>
              <span>${esc(S.names.B)} ${cB.dot}${cB.n} ${h.hit.B ? `<b>⭕+${h.gain.B}</b>` : '❌'}</span>
            </div>`;
          }).join('')}
        </div>
        ${S.showNotebook ? `<div class="sp-cands">
          ${PROPS.map((p) => `<span class="sp-chip ${oppCands.has(p.id) ? 'is-alive' : 'is-out'}">${esc(p.label)}</span>`).join('')}
        </div>` : ''}
      </div>` : '';

    const playUi = S.phase === 'play' ? (
      myCanPick ? `
        <div class="sp-deck">
          <div class="sp-dhead">1~9 색·숫자 카드 선택 ${S.lastCard[mySeat] ? `(직전 ${S.lastCard[mySeat]} 사용 불가)` : ''}</div>
          <div class="sp-cards">
            ${CARDS.map((c) => {
              const blocked = c.n === S.lastCard[mySeat];
              return `<button type="button" class="sp-card col-${c.col} ${blocked ? 'is-off' : ''}" data-card="${c.n}" ${blocked ? 'disabled' : ''}>
                <i>${c.dot}</i>
                <b>${c.n}</b>
              </button>`;
            }).join('')}
          </div>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '두 플레이어가 카드를 고르는 중입니다…' : '카드를 제출했습니다. 상대를 기다리는 중…'}</div>`
    ) : '';

    const guessUi = S.phase === 'guess' ? (
      myCanGuess ? `
        <div class="sp-guess">
          <div class="sp-dhead">🔮 ${esc(S.names[oppSeat])}의 비밀 명제를 지목하세요 (초록=기록 일치 후보)</div>
          <div class="sp-glist">
            ${PROPS.map((p) => {
              const alive = oppCands.has(p.id);
              return `<button type="button" class="sp-gbtn ${alive ? 'is-alive' : ''}" data-guess="${p.id}">
                <b>${esc(p.label)}</b>
                <small>+${p.pts}점${alive ? ' · 일치' : ''}</small>
              </button>`;
            }).join('')}
          </div>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '최종 천기누설을 진행 중입니다…' : '지목을 마쳤습니다. 상대를 기다리는 중…'}</div>`
    ) : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      const secA = S.finalSecrets ? PROP_MAP[S.finalSecrets.A] : null;
      const secB = S.finalSecrets ? PROP_MAP[S.finalSecrets.B] : null;
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '무승부!' : `${esc(S.names[S.winner])} 승리!`}</h2>
        <p>${esc(S.names.A)} ${S.scores.A}점 vs ${esc(S.names.B)} ${S.scores.B}점</p>
        ${secA && secB ? `<div class="sp-reveal">
          <div><b>${esc(S.names.A)} 비밀 명제:</b> ${esc(secA.label)} ${S.finalGuesses?.B?.ok ? '(상대 적중 +5)' : ''}</div>
          <div><b>${esc(S.names.B)} 비밀 명제:</b> ${esc(secB.label)} ${S.finalGuesses?.A?.ok ? '(적중 +5!)' : ''}</div>
        </div>` : ''}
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
        <div class="ghead-title"><div class="k">SECRET PROPOSITION · 1:1</div><h1>천기누설 <small>R${S.round}/${S.maxRounds}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${(S.phase === 'play' || S.phase === 'guess') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'play' ? '카드 제출' : '최종 지목'}</span>
      </div>` : ''}
      <div class="pg-hud">
        <div class="pg-side"><span>${esc(S.names.A)}</span><b>${S.scores.A}점</b></div>
        <div class="pg-mid"><span>ROUND</span><b>${S.round}/${S.maxRounds}</b></div>
        <div class="pg-side is-r"><span>${esc(S.names.B)}</span><b>${S.scores.B}점</b></div>
      </div>
      ${secretCardHtml}
      ${resultHtml}
      ${playUi}
      ${guessUi}
      ${histHtml}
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
      if (a === 'rules') { openRules('secretprop'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'toggle-nb') { S.showNotebook = !S.showNotebook; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('secretprop', { rounds: S.maxRounds, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.maxRounds = Number(rb.dataset.rounds) || 7; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const card = e.target.closest('[data-card]');
    if (card && !card.disabled && canPickNow()) {
      submitCard(mySeat, Number(card.dataset.card));
      return;
    }

    const gbtn = e.target.closest('[data-guess]');
    if (gbtn && canGuessNow()) {
      submitGuess(mySeat, gbtn.dataset.guess);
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
          pushPrivSecrets();
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'card' && act.seat) {
          const ok = submitCard(act.seat, Number(act.n));
          if (!ok) {
            actSync.rejectHost(act, '제출할 수 없는 카드입니다');
            publishState(makeSnapshot());
          }
          flushPublish();
          return;
        }
        if (act.t === 'guess' && act.seat) {
          const ok = submitGuess(act.seat, act.propId);
          if (!ok) {
            actSync.rejectHost(act, '지목할 수 없는 상태입니다');
            publishState(makeSnapshot());
          }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'secretprop' || dead) return;
        S.mySecret = priv.propId || null;
        paint();
      }));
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
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
