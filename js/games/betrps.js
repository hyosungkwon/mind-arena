/* ==========================================================================
   games/betrps.js — 예측 가위바위보 (Betting RPS)
   관전자 9명(가위·바위·보 각 3장)의 숨겨진 패를 상대로
   도전자(승부)와 예측자(승/무/패 예측 승부)가 번갈아 겨루는 심리 수싸움 게임.
   AI 대전 / 한 기기 돌려쓰기(커튼) / 온라인 실시간 대전
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { rpsEmblem, cardBackOrnament } from '../core/art.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import { finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord, renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync } from '../core/netplay.js';

const TOTAL_ROUNDS = 9;
const TIMER_OPTIONS = [0, 15, 30, 60];
const CHIP_OPTIONS = [10, 15, 20];
const BET_OPTIONS = [1, 2, 3, 5];

const HANDS = [
  { id: 'S', ko: '가위', ico: '✌️' },
  { id: 'R', ko: '바위', ico: '✊' },
  { id: 'P', ko: '보', ico: '🖐️' },
];
const HAND_MAP = { S: HANDS[0], R: HANDS[1], P: HANDS[2] };

const OUTCOMES = [
  { id: 'win', ko: '도전자 승', mult: '×1' },
  { id: 'draw', ko: '무승부', mult: '×2' },
  { id: 'lose', ko: '도전자 패', mult: '×1' },
];
const OUTCOME_KO = { win: '도전자 승', draw: '무승부', lose: '도전자 패' };

const AUDIENCE_NAMES = ['민준', '서연', '지호', '하은', '도윤', '지우', '시우', '수아', '예준'];

const AI_STYLE = {
  cautious: { bluff: 0.08, maxBet: 2, drawBet: 0.14 },
  aggressive: { bluff: 0.22, maxBet: 5, drawBet: 0.22 },
  bluffer: { bluff: 0.42, maxBet: 3, drawBet: 0.34 },
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildAudience() {
  const picks = shuffle(['S', 'S', 'S', 'R', 'R', 'R', 'P', 'P', 'P']);
  const names = shuffle(AUDIENCE_NAMES);
  return picks.map((hand, i) => ({ idx: i + 1, name: names[i], hand }));
}

function rpsOutcome(challengerHand, audienceHand) {
  if (challengerHand === audienceHand) return 'draw';
  if (
    (challengerHand === 'S' && audienceHand === 'P')
    || (challengerHand === 'R' && audienceHand === 'S')
    || (challengerHand === 'P' && audienceHand === 'R')
  ) return 'win';
  return 'lose';
}

export function mountBetRps(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const online = modeParam === 'online' && !!room;
  const mode = modeParam === 'local' ? 'local' : online ? 'online' : 'ai';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('betrps');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    startChips: Number(prefs.chips) || 15,
    timerSec: prefs.timer != null && Number.isFinite(Number(prefs.timer)) ? Number(prefs.timer) : 30,
    names: { A: '', B: '' },
    chips: { A: 15, B: 15 },
    audience: [], // [{ idx, name, hand }] — 호스트만 전체 보유
    revealed: [], // 공개된 관전자 패 ('S'|'R'|'P')
    round: 1,
    firstChallenger: 'A',
    challenger: 'A',
    bettor: 'B',
    phase: 'challenge', // 'challenge' | 'bet' | 'round-end'
    viewer: 'A',
    challengerPick: null,
    betPred: 'win',
    betAmt: 1,
    lastBet: null, // { pred, amt }
    roundResult: null,
    feed: [],
    busy: false,
    thinking: false,
    finalWinner: null,
    confirmArmed: false,
  };

  if (online && room.seat === 'B') { S.timerSec = 0; }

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

  /* ======================================================================
     매 턴 제한시간
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTurnTimeout(),
  });

  function activeActor() {
    if (S.phase === 'challenge') return S.challenger;
    if (S.phase === 'bet') return S.bettor;
    return null;
  }

  function canActNow(viewer) {
    if (dead || S.screen !== 'play' || S.busy || S.thinking) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    return viewer === activeActor();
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
    if (S.phase === 'round-end') return '라운드 종료';
    if (S.thinking) return '상대 고민 중';
    if (canActNow(S.viewer)) {
      return S.phase === 'challenge' ? '승부 패 선택' : '결과 예측 · 승부';
    }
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
    if (dead || !needsHumanNow()) { syncTimer(); return; }
    if (S.phase === 'challenge') {
      const pick = HANDS[Math.floor(Math.random() * 3)].id;
      toast('시간 초과 · 자동 패 제출', 1800);
      submitChallenge(S.viewer, pick);
    } else if (S.phase === 'bet') {
      toast('시간 초과 · 최소 1칩 자동 승부', 1800);
      submitBet(S.viewer, S.betPred || 'win', Math.min(1, S.chips[S.viewer]));
    }
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     카운팅 & AI
     ====================================================================== */
  function remainingCounts() {
    const c = { S: 3, R: 3, P: 3 };
    for (const h of S.revealed) {
      if (c[h] > 0) c[h] -= 1;
    }
    return c;
  }

  function expectedRates(hand) {
    const c = remainingCounts();
    const total = c.S + c.R + c.P || 1;
    const winKey = hand === 'S' ? 'P' : hand === 'R' ? 'S' : 'R';
    const loseKey = hand === 'S' ? 'R' : hand === 'R' ? 'P' : 'S';
    return {
      win: c[winKey] / total,
      draw: c[hand] / total,
      lose: c[loseKey] / total,
    };
  }

  function aiChooseHand() {
    const st = AI_STYLE[S.persona] || AI_STYLE.cautious;
    if (Math.random() < st.bluff) {
      return HANDS[Math.floor(Math.random() * 3)].id;
    }
    // 남은 관전자 패를 이길 확률이 가장 높은 패 선택
    let best = 'R';
    let bestScore = -1;
    for (const h of HANDS) {
      const r = expectedRates(h.id);
      const sc = r.win * 2 + r.draw * 0.4 + Math.random() * 0.08;
      if (sc > bestScore) { bestScore = sc; best = h.id; }
    }
    return best;
  }

  function aiChooseBet() {
    const st = AI_STYLE[S.persona] || AI_STYLE.cautious;
    const stack = Math.max(1, S.chips.B);
    // 상대(도전자)가 최선의 패를 냈다고 가정했을 때의 확률 분포 추정
    let bestWin = 0;
    let bestDraw = 0;
    for (const h of HANDS) {
      const r = expectedRates(h.id);
      if (r.win > bestWin) { bestWin = r.win; bestDraw = r.draw; }
    }
    let pred = 'win';
    const rnd = Math.random();
    if (bestWin < 0.36 && rnd < 0.55) pred = 'lose';
    else if (bestDraw >= 0.38 && rnd < st.drawBet + 0.15) pred = 'draw';
    else if (rnd < st.bluff) pred = ['win', 'draw', 'lose'][Math.floor(Math.random() * 3)];

    const conf = pred === 'win' ? bestWin : pred === 'draw' ? bestDraw : (1 - bestWin);
    let amt = conf > 0.52 ? 3 : conf > 0.38 ? 2 : 1;
    if (st.maxBet >= 5 && conf > 0.62 && stack >= 5) amt = 5;
    amt = Math.min(amt, st.maxBet, stack);
    return { pred, amt: Math.max(1, amt) };
  }

  /* ======================================================================
     게임 진행
     ====================================================================== */
  function feed(text, cls = '') {
    S.feed.push({ text, cls });
    if (S.feed.length > 50) S.feed.shift();
  }

  function shouldEnd() {
    return S.chips.A <= 0 || S.chips.B <= 0 || S.round >= TOTAL_ROUNDS;
  }

  function newGame() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('betrps', { timer: S.timerSec, chips: S.startChips });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.chips = { A: S.startChips, B: S.startChips };
    S.audience = buildAudience();
    S.revealed = [];
    S.round = 1;
    S.firstChallenger = Math.random() < 0.5 ? 'A' : 'B';
    S.feed = [];
    S.finalWinner = null;
    S.screen = 'play';
    feed(`경기 시작 — 각 ${S.startChips}칩 · 관전자 9명(가위·바위·보 각 3)`, 'hl');
    startRound();
  }

  async function startRound() {
    S.challenger = S.round % 2 === 1 ? S.firstChallenger : other(S.firstChallenger);
    S.bettor = other(S.challenger);
    S.phase = 'challenge';
    S.challengerPick = null;
    S.lastBet = null;
    S.roundResult = null;
    S.betPred = 'win';
    S.betAmt = Math.min(Math.max(1, S.betAmt), Math.max(1, S.chips[S.bettor]));
    S.busy = false;
    S.thinking = false;
    S.viewer = online ? seat : (S.mode === 'local' ? S.challenger : 'A');

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      await showCurtain({
        name: nameOf(S.challenger),
        tag: `ROUND ${S.round} · 도전자 차례`,
        text: `관전자 <b>${esc(currentAudience().name)}</b>님과 겨룰 패를 비밀로 고르세요.<br>상대는 당신의 패를 모른 채 승·무·패에 승부를 겁니다.`,
        hint: '화면을 터치해 패를 선택하세요',
      });
      if (dead) return;
      S.busy = false;
      paint();
      return;
    }

    paint();
    if (S.mode === 'ai' && S.challenger === 'B') aiChallenge();
  }

  function currentAudience() {
    return S.audience[S.round - 1] || { idx: S.round, name: `관전자 ${S.round}`, hand: 'R' };
  }

  async function aiChallenge() {
    if (dead || S.phase !== 'challenge' || S.challenger !== 'B') return;
    S.thinking = true;
    paint();
    await wait(650 + Math.random() * 550);
    if (dead || S.phase !== 'challenge') return;
    S.thinking = false;
    submitChallenge('B', aiChooseHand());
  }

  async function aiBet() {
    if (dead || S.phase !== 'bet' || S.bettor !== 'B') return;
    S.thinking = true;
    paint();
    await wait(700 + Math.random() * 600);
    if (dead || S.phase !== 'bet') return;
    S.thinking = false;
    const { pred, amt } = aiChooseBet();
    submitBet('B', pred, amt);
  }

  async function submitChallenge(actor, hand) {
    if (dead || S.phase !== 'challenge' || S.challenger !== actor || S.busy) return;
    if (!HAND_MAP[hand]) return;
    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return;
      S.challengerPick = hand;
      S.phase = 'bet';
      const seq = actSync.nextSeq();
      sfx.place();
      sendAction({ t: 'challenge', d: { hand }, seq });
      paint(false);
      return;
    }
    timer.stop();
    S.challengerPick = hand;
    S.phase = 'bet';
    sfx.place();
    feed(`R${S.round} ${nameOf(actor)} 승부 패 확정 (비공개)`, '');

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      await showCurtain({
        name: nameOf(S.bettor),
        tag: `ROUND ${S.round} · 승부 차례`,
        text: `${esc(nameOf(S.challenger))}님이 패를 골랐습니다.<br><b>도전자 승 / 무승부(×2) / 도전자 패</b>에 승부를 거세요.`,
        hint: '화면을 터치해 승부를 거세요',
      });
      if (dead) return;
      S.viewer = S.bettor;
      S.busy = false;
      paint();
      return;
    }

    paint();
    if (S.mode === 'ai' && S.bettor === 'B') aiBet();
  }

  function submitBet(actor, pred, amtRaw) {
    if (dead || S.phase !== 'bet' || S.bettor !== actor || S.busy) return;
    if (!OUTCOME_KO[pred]) return;
    const maxBet = Math.max(1, S.chips[actor]);
    const amt = Math.min(Math.max(1, Math.round(Number(amtRaw) || 1)), maxBet);

    if (online && !isHost) {
      if (actor !== seat || actSync.isLocked()) return;
      S.lastBet = { pred, amt };
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'bet', d: { pred, amt }, seq });
      paint(false);
      return;
    }

    timer.stop();
    sfx.chip();
    S.lastBet = { pred, amt };
    const aud = currentAudience();
    const outcome = rpsOutcome(S.challengerPick, aud.hand);
    const hit = pred === outcome;

    // 칩 정산:
    // 1) 도전자: 승 +2칩, 무 0칩, 패 -1칩 (최소 0)
    // 2) 예측자: 적중 시 +amt (무승부 적중은 +amt*2), 실패 시 -amt (최소 0)
    const cDelta = outcome === 'win' ? 2 : outcome === 'lose' ? -1 : 0;
    const bDelta = hit ? (pred === 'draw' ? amt * 2 : amt) : -amt;

    S.chips[S.challenger] = Math.max(0, S.chips[S.challenger] + cDelta);
    S.chips[S.bettor] = Math.max(0, S.chips[S.bettor] + bDelta);
    S.revealed.push(aud.hand);

    S.roundResult = {
      audName: aud.name,
      audHand: aud.hand,
      challengerHand: S.challengerPick,
      outcome,
      pred,
      amt,
      hit,
      cDelta,
      bDelta,
    };
    S.phase = 'round-end';

    const cSym = HAND_MAP[S.challengerPick].ico;
    const aSym = HAND_MAP[aud.hand].ico;
    feed(
      `R${S.round} ${nameOf(S.challenger)}(${cSym}) vs ${aud.name}(${aSym}) → ${OUTCOME_KO[outcome]} (${cDelta >= 0 ? `+${cDelta}` : cDelta}) · ${nameOf(S.bettor)} ${OUTCOME_KO[pred]} ${amt}칩 ${hit ? `적중 +${bDelta}` : `실패 ${bDelta}`}`,
      hit ? 'green' : 'red',
    );

    if (hit) sfx.point();
    else sfx.error();
    paint();
  }

  function nextRound() {
    if (shouldEnd()) { endGame(); return; }
    S.round += 1;
    startRound();
  }

  function endGame() {
    if (S.screen === 'result') return;
    clearTimers();
    timer.stop();
    S.screen = 'result';
    const w = S.chips.A > S.chips.B ? 'A' : S.chips.B > S.chips.A ? 'B' : 'draw';
    S.finalWinner = w;
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'betrps',
        winner: w,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
        names: { ...S.names },
        extra: { rounds: S.round },
      });
    } else {
      addMatch({
        gameId: 'betrps',
        mode: S.mode,
        winner: w,
        scoreA: S.chips.A,
        scoreB: S.chips.B,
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
     온라인 동기화 (관전자 덱 · 비공개 도전자 패 마스킹)
     ====================================================================== */
  function guestSnapshot() {
    const aud = currentAudience();
    const showPick = S.phase === 'round-end' || S.screen === 'result' || S.challenger === 'B';
    return {
      gameId: 'betrps',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      chips: { ...S.chips },
      startChips: S.startChips,
      timerSec: S.timerSec,
      challenger: S.challenger,
      bettor: S.bettor,
      phase: S.phase,
      audName: aud.name,
      revealed: S.revealed.slice(),
      challengerPick: showPick ? S.challengerPick : null,
      lastBet: S.lastBet,
      roundResult: S.roundResult,
      feed: S.feed.slice(),
      busy: !!S.busy,
      thinking: !!S.thinking,
      finalWinner: S.finalWinner,
      names: { ...S.names },
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'betrps') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const local = { betPred: S.betPred, betAmt: S.betAmt };
    Object.assign(S, snap, local);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.audName) {
      S.audience = Array.from({ length: TOTAL_ROUNDS }, (_, i) => ({
        idx: i + 1,
        name: i + 1 === snap.round ? snap.audName : `관전자 ${i + 1}`,
        hand: 'R',
      }));
    }
    if (snap.screen === 'play' && snap.round === 1 && snap.phase === 'challenge' && wasResult) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'betrps',
        winner: snap.finalWinner,
        scoreA: snap.chips.A,
        scoreB: snap.chips.B,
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
        <div class="k">PREDICTION RPS</div>
        <h1>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function setupRows() {
    const st = loadState();
    const local = S.mode === 'local';
    return [
      ['대전 방식', local ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['시작 칩', `각 ${S.startChips}칩 · ${TOTAL_ROUNDS}라운드`],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head('예측 가위바위보', `${S.startChips}칩 · ${TOTAL_ROUNDS}R`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>승부할 것인가, 읽고 걸 것인가</h2>
          <p>관전자 9명(가위·바위·보 각 3장)과 차례로 대결합니다.<br>한쪽은 <b>승부 패</b>를, 상대는 <b>승·무·패</b>에 칩을 겁니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>분배 규칙</b> — 도전자 승리 +2칩 · 패배 −1칩.<br>
          예측자는 <b>승/패 적중 +1배</b>, <b>무승부 적중 +2배</b>, 실패 시 건 칩 손실.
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
    const p = matchPrefs('betrps');
    return `
      <div class="ms-quick-note">
        지난 경기 설정 — <b>${p.timer > 0 ? `${p.timer}초` : '무제한'}</b> · <b>${p.chips}칩</b>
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
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 역할이 바뀔 때마다 커튼이 뜹니다.`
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
      title: '예측 가위바위보 · 경기 설정',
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
      const mEl = e.target.closest('[data-mode]');
      if (mEl) {
        sfx.tap();
        if (mEl.dataset.mode === 'online') { api.close(); ctx.go('#/online?game=betrps'); return; }
        S.mode = mEl.dataset.mode === 'local' ? 'local' : 'ai';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const pEl = e.target.closest('[data-persona]');
      if (pEl) { sfx.tap(); S.persona = pEl.dataset.persona; api.body.innerHTML = sheetBodyHTML(); if (S.screen === 'setup') paint(); return; }
      const tEl = e.target.closest('[data-timer]');
      if (tEl) {
        sfx.tap();
        const v = Number(tEl.dataset.timer);
        S.timerSec = Number.isFinite(v) ? v : 30;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const cEl = e.target.closest('[data-chips]');
      if (cEl) { sfx.tap(); S.startChips = Number(cEl.dataset.chips) || 15; api.body.innerHTML = sheetBodyHTML(); if (S.screen === 'setup') paint(); }
    });
    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      const p = matchPrefs('betrps');
      S.timerSec = p.timer != null && Number.isFinite(Number(p.timer)) ? Number(p.timer) : 30;
      S.startChips = Number(p.chips) || 15;
      newGame();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => { sfx.tap(); newGame(); });
  }

  function deckCounterHTML() {
    const c = remainingCounts();
    const left = c.S + c.R + c.P;
    return `<div class="rps-deck">
      <span class="rps-deck-lbl">남은 관전자 <b>${left}</b>명</span>
      <span class="rps-cnt">✌️ <b>${c.S}</b></span>
      <span class="rps-cnt">✊ <b>${c.R}</b></span>
      <span class="rps-cnt">🖐️ <b>${c.P}</b></span>
    </div>`;
  }

  function stageHTML() {
    const aud = currentAudience();
    const r = S.roundResult;
    const v = S.viewer;
    const showChallenger = !!r || (S.challenger === v && !!S.challengerPick);
    const cHand = r ? HAND_MAP[r.challengerHand] : (showChallenger ? HAND_MAP[S.challengerPick] : null);
    const aHand = r ? HAND_MAP[r.audHand] : null;

    return `<div class="rps-stage">
      <div class="rps-head">
        <span class="rps-role">도전자 <b>${esc(nameOf(S.challenger))}</b> · 예측자 <b>${esc(nameOf(S.bettor))}</b></span>
        <span class="round-pill">R${S.round}/${TOTAL_ROUNDS}</span>
      </div>
      <div class="rps-vs">
        <div class="rps-card has-art ${cHand ? 'is-face' : ''} ${r ? (r.outcome === 'win' ? 'win-glow' : r.outcome === 'lose' ? 'lose-glow' : '') : ''}">
          ${!cHand ? cardBackOrnament('gold') : ''}
          <span class="rc-tag">${esc(nameOf(S.challenger))}</span>
          <span class="rc-ico">${cHand ? rpsEmblem(cHand.id === 'S' ? 'scissors' : (cHand.id === 'R' ? 'rock' : 'paper')) : (S.phase === 'bet' ? '🔒' : '?')}</span>
          <span class="rc-lbl">${cHand ? cHand.ko : (S.phase === 'bet' ? '선택 완료' : '고르는 중')}</span>
        </div>
        <span class="vs-mark">VS</span>
        <div class="rps-card aud has-art ${aHand ? 'is-face' : ''}">
          ${!aHand ? cardBackOrnament('violet') : ''}
          <span class="rc-tag">관전자 · ${esc(aud.name)}</span>
          <span class="rc-ico">${aHand ? rpsEmblem(aHand.id === 'S' ? 'scissors' : (aHand.id === 'R' ? 'rock' : 'paper')) : '?'}</span>
          <span class="rc-lbl">${aHand ? aHand.ko : '비공개 표식'}</span>
        </div>
      </div>
      ${r ? `<div class="rps-banner ${r.hit ? 'ok' : 'no'}">
        <b>${OUTCOME_KO[r.outcome]}</b> (${r.cDelta >= 0 ? `+${r.cDelta}` : r.cDelta}칩) ·
        승부 ${OUTCOME_KO[r.pred]} ${r.amt}칩 <b>${r.hit ? `적중 +${r.bDelta}칩` : `실패 ${r.bDelta}칩`}</b>
      </div>` : ''}
    </div>`;
  }

  function controlsHTML() {
    if (S.phase === 'round-end') {
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>라운드 종료</span><span class="to-call">R${S.round}/${TOTAL_ROUNDS}</span></div>
        <button class="btn btn-gold btn-block btn-lg" data-act="next-round" type="button">
          ${shouldEnd() ? '최종 결과 보기' : '다음 라운드'}
        </button>
      </div>`;
    }
    const v = S.viewer;
    if (S.thinking) {
      return `<div class="ip-controls"><div class="feed-empty">상대가 고민 중입니다…</div></div>`;
    }
    if (!canActNow(v)) {
      const actor = activeActor();
      return `<div class="ip-controls"><div class="feed-empty">${esc(nameOf(actor))}님이 ${S.phase === 'challenge' ? '승부 패를 고르는 중' : '승부하는 중'}입니다…</div></div>`;
    }

    if (S.phase === 'challenge') {
      return `<div class="ip-controls">
        <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 도전자 패 선택</span><span class="to-call zero">승 +2 · 패 −1</span></div>
        <div class="rps-picks">
          ${HANDS.map((h) => `<button class="rps-pick-btn" data-hand="${h.id}" type="button">
            <span class="rp-ico">${rpsEmblem(h.id === 'S' ? 'scissors' : (h.id === 'R' ? 'rock' : 'paper'))}</span>
            <span class="rp-ko">${h.ko}</span>
          </button>`).join('')}
        </div>
        <p class="seg-note">남은 관전자 카운터를 보고 유리한 패를 내거나, 예측자의 예측을 흔드는 변칙 수를 둘 수 있습니다.</p>
      </div>`;
    }

    const stack = Math.max(1, S.chips[v]);
    const validAmts = BET_OPTIONS.filter((a) => a <= stack);
    if (!validAmts.includes(S.betAmt)) S.betAmt = validAmts[validAmts.length - 1] || 1;
    return `<div class="ip-controls">
      <div class="ip-ctl-head"><span>${esc(nameOf(v))} · 결과 예측 &amp; 승부</span><span class="to-call">보유 ${S.chips[v]}칩</span></div>
      <div class="rps-preds">
        ${OUTCOMES.map((o) => `<button type="button" data-pred="${o.id}" class="rps-pred-btn ${S.betPred === o.id ? 'is-active' : ''}">
          <b>${o.ko}</b><small>${o.mult}</small>
        </button>`).join('')}
      </div>
      <div class="bet-amount">
        <span class="lbl">승부</span>
        <div class="bet-chips">
          ${validAmts.map((a) => `<button class="bet-chip ${a === S.betAmt ? 'is-active' : ''}" data-amt="${a}" type="button">${a}</button>`).join('')}
        </div>
      </div>
      <button class="btn btn-gold btn-block btn-lg" data-act="place-bet" type="button">
        ${OUTCOME_KO[S.betPred]} · ${S.betAmt}칩 승부 확정
      </button>
    </div>`;
  }

  function feedHTML() {
    const rows = S.feed.slice(-7).reverse().map((f) => `<div class="feed-row ${f.cls}"><span class="fr-t">${esc(f.text)}</span></div>`).join('');
    return `<div class="feed">${rows || '<div class="feed-empty">기록이 없습니다</div>'}</div>`;
  }

  function renderGame() {
    const actor = activeActor();
    const tb = S.phase === 'round-end'
      ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하고 다음 라운드로 진행하세요' })
      : canActNow(S.viewer)
        ? turnBannerHTML({ state: 'mine', detail: S.phase === 'challenge' ? '도전자 · 낼 패(가위·바위·보) 선택' : '예측자 · 승/무/패 예측 및 칩 선택' })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(actor || other(S.viewer))}님 선택 중…` });
    shell(`
      ${head('예측 가위바위보', `R${S.round}/${TOTAL_ROUNDS}`)}
      ${onlineBanner(online, online ? (room && room.opponent) : null)}
      ${tb}
      ${timerHTML()}
      <div class="ip-wrap">
        <div class="scoreboard" style="margin-bottom:0">
          <div class="sb-player ${S.viewer === 'A' ? 'is-mine' : 'is-opp'}">
            <div class="sb-name">${esc(nameOf('A'))}${activeActor() === 'A' ? '<span class="sb-leader">차례</span>' : ''}</div>
            <div class="sb-score">${S.chips.A}<small style="font-size:13px;font-family:var(--font);color:var(--ink-mute);margin-left:3px">칩</small></div>
          </div>
          <div class="sb-vs">:</div>
          <div class="sb-player right ${S.viewer === 'B' ? 'is-mine' : 'is-opp'}">
            <div class="sb-name">${esc(nameOf('B'))}${activeActor() === 'B' ? '<span class="sb-leader">차례</span>' : ''}</div>
            <div class="sb-score">${S.chips.B}<small style="font-size:13px;font-family:var(--font);color:var(--ink-mute);margin-left:3px">칩</small></div>
          </div>
        </div>
        ${deckCounterHTML()}
        ${stageHTML()}
        ${controlsHTML()}
        ${feedHTML()}
        ${online ? '' : `<div class="rs-actions" style="margin-top:4px">
          <button class="btn btn-ghost btn-sm" data-act="restart" type="button">${icons.refresh} 처음부터</button>
        </div>`}
      </div>
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : w === seat ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && w !== seat) ? 'lose' : 'win';
    const sub = w === 'draw'
      ? '칩이 같습니다. 다시 겨뤄보세요.'
      : `${nameOf(w)}님이 ${S.chips.A} : ${S.chips.B}로 이겼습니다.`;

    shell(`
      ${head('경기 결과', `${S.round}라운드`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 14 }).map((_, i) => `<i style="--dx:${(Math.random() * 240 - 120).toFixed(0)}px;--dy:${(120 + Math.random() * 180).toFixed(0)}px;animation-delay:${(i * 0.04).toFixed(2)}s;background:${['#d9b65f', '#ff5f6d', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.chips.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.chips.B}</span><span class="l">${esc(nameOf('B'))}</span></div>
        </div>
        <div class="rs-recap">
          <div class="rc-head">라운드 기록</div>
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

  function onClick(e) {
    const handEl = e.target.closest('[data-hand]');
    if (handEl) {
      if (!canActNow(S.viewer) || S.phase !== 'challenge') return;
      submitChallenge(S.viewer, handEl.dataset.hand);
      return;
    }
    const predEl = e.target.closest('[data-pred]');
    if (predEl) {
      sfx.tap();
      S.betPred = predEl.dataset.pred;
      paint();
      return;
    }
    const amtEl = e.target.closest('[data-amt]');
    if (amtEl) {
      sfx.tap();
      S.betAmt = Number(amtEl.dataset.amt) || 1;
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
    if (a === 'rules') { sfx.tap(); openRules('betrps'); return; }
    if (a === 'start') { sfx.tap(); if (online) return; newGame(); return; }
    if (a === 'options') {
      sfx.tap();
      if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
      openSetupSheet();
      return;
    }
    if (a === 'place-bet') {
      if (!canActNow(S.viewer) || S.phase !== 'bet') return;
      submitBet(S.viewer, S.betPred, S.betAmt);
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
        if (a.t === 'challenge') submitChallenge('B', a.d && a.d.hand);
        else if (a.t === 'bet') submitBet('B', a.d && a.d.pred, a.d && a.d.amt);
        else if (a.t === 'next' && S.phase === 'round-end') nextRound();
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
