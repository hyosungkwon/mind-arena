/* ==========================================================================
   games/mysterysign.js — 미스터리 사인 (MYSTERY SIGN · 더 지니어스 S4 결승 1:1)
   · 매 라운드 숨은 연산 법칙(★)이 배정되고 기본 예시 2개와 결승 문제(X ★ Y = ?)가 출제!
   · 자기 차례에 [🔬 숫자 실험(A★B)]으로 단서를 얻거나 [🎯 정답 도전]으로 답을 맞히면 라운드 +1점!
   · 4지선다 보기가 아닌 자유 숫자 추리(또는 빠른 6보기 힌트 패드)로 모바일 손맛 극대화!
   · AI 대전 / 온라인 1:1 실시간 (숨은 법칙·정답 완벽 마스킹 + createActSync + flushPublish)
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

const WIN_OPTS = [2, 3];
const TIMER_OPTS = [0, 25, 40, 60];

export const SIGN_RULES = [
  { id: 'r1',  label: 'A + 2B',        fn: (a, b) => a + 2 * b },
  { id: 'r2',  label: '2A + B',        fn: (a, b) => 2 * a + b },
  { id: 'r3',  label: 'A × B + A',     fn: (a, b) => a * b + a },
  { id: 'r4',  label: 'A × B - B',     fn: (a, b) => a * b - b },
  { id: 'r5',  label: '(A + B) × 2',   fn: (a, b) => (a + b) * 2 },
  { id: 'r6',  label: 'A² + B',        fn: (a, b) => a * a + b },
  { id: 'r7',  label: 'A + B²',        fn: (a, b) => a + b * b },
  { id: 'r8',  label: '3A - B',        fn: (a, b) => 3 * a - b },
  { id: 'r9',  label: '|A - B| × 3',   fn: (a, b) => Math.abs(a - b) * 3 },
  { id: 'r10', label: 'A × B + B',     fn: (a, b) => a * b + b },
  { id: 'r11', label: '2A + 3B',       fn: (a, b) => 2 * a + 3 * b },
  { id: 'r12', label: '(A + 1) × (B + 1)', fn: (a, b) => (a + 1) * (b + 1) },
];

function buildRoundProblem(usedIds) {
  const pool = SIGN_RULES.filter((r) => !usedIds.includes(r.id));
  const rule = (pool.length ? pool : SIGN_RULES)[Math.floor(Math.random() * (pool.length || SIGN_RULES.length))];
  // 예시 2개 + 결승 문제 1개 (서로 다른 (a, b) 쌍)
  const pairs = [
    [2, 3], [4, 2], [3, 5], [5, 2], [6, 3], [2, 5], [4, 5], [7, 2], [3, 4], [5, 4],
  ].sort(() => Math.random() - 0.5);
  const [ex1, ex2, target] = pairs;
  const examples = [
    { a: ex1[0], b: ex1[1], res: rule.fn(ex1[0], ex1[1]), by: '기본' },
    { a: ex2[0], b: ex2[1], res: rule.fn(ex2[0], ex2[1]), by: '기본' },
  ];
  const answer = rule.fn(target[0], target[1]);
  // 모바일 원탭 추리용 6개 보기 (정답 1개 + 그럴듯한 오답 5개)
  const choices = new Set([answer]);
  const offsets = [-6, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 8, -8, 10];
  while (choices.size < 6) {
    const off = offsets[Math.floor(Math.random() * offsets.length)];
    choices.add(answer + off);
  }
  const choiceList = Array.from(choices).sort((x, y) => x - y);
  return { rule, target: { a: target[0], b: target[1] }, answer, examples, choiceList };
}

function matchingRules(examples) {
  return SIGN_RULES.filter((r) => examples.every((ex) => r.fn(ex.a, ex.b) === ex.res));
}

export function mountMysterySign(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('mysterysign');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let aiTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'round-end' | 'end'
    targetWins: Number(isOnline ? netSet.wins : prefs.wins) === 2 ? 2 : 3,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    names: {
      A: isOnline ? ((room.meta && room.meta.hostName) || '호스트') : (saved.players.me || '나'),
      B: isOnline ? ((room.meta && room.meta.guestName) || '게스트') : 'AI 전략가',
    },
    round: 1,
    score: { A: 0, B: 0 },
    turn: 'A',
    usedRuleIds: [],
    rule: null, // 호스트 전용!
    answer: null, // 호스트 전용!
    target: { a: 4, b: 3 },
    examples: [],
    choiceList: [],
    wrongChoices: [],
    probeA: 3,
    probeB: 4,
    lastRoundRes: null,
    notice: '',
    winner: null,
    recorded: false,
  };

  function nameOf(side) {
    return S.names[side] || (side === 'A' ? '플레이어 A' : '플레이어 B');
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      toast(`${nameOf(S.turn)} 시간 초과 · 자동 실험`, 1400);
      const a = 1 + Math.floor(Math.random() * 9);
      const b = 1 + Math.floor(Math.random() * 9);
      doProbe(S.turn, a, b);
    },
  });

  function paintTimerBar() {
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const total = snap.total || S.timerSec * 1000;
    const left = snap.running || snap.paused ? snap.left : total;
    const pct = Math.max(0, Math.min(100, (left / (total || 1)) * 100));
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    host.classList.toggle('danger', (snap.running || snap.paused) && left <= 5000);
  }

  function syncTimer() {
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost) || (!isOnline && S.turn === 'B')) {
      timer.stop();
      return;
    }
    if (!timer.running) timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  const onModalEvt = (e) => {
    if (dead) return;
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  };
  window.addEventListener('ma:modal', onModalEvt);

  function startMatch() {
    clearTimeout(aiTimer);
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = isOnline
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : { A: st.players.me || '나', B: `AI · ${personaById(S.persona).name}` };
    S.round = 1;
    S.score = { A: 0, B: 0 };
    S.usedRuleIds = [];
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.winner = null;
    S.recorded = false;
    startRound();
  }

  function startRound() {
    const prob = buildRoundProblem(S.usedRuleIds);
    S.usedRuleIds.push(prob.rule.id);
    S.rule = prob.rule;
    S.target = prob.target;
    S.answer = prob.answer;
    S.examples = prob.examples;
    S.choiceList = prob.choiceList;
    S.wrongChoices = [];
    S.lastRoundRes = null;
    S.phase = 'play';
    S.notice = `라운드 ${S.round} 시작! 기본 예시 2개를 보고 숨은 법칙 ★을 추리하세요.`;
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleAi();
  }

  function doProbe(side, rawA, rawB) {
    if (dead || S.phase !== 'play' || S.turn !== side) return false;
    const a = Math.max(1, Math.min(9, Math.round(Number(rawA) || 1)));
    const b = Math.max(1, Math.min(9, Math.round(Number(rawB) || 1)));
    if (a === S.target.a && b === S.target.b) {
      toast('결승 문제와 똑같은 숫자는 직접 실험할 수 없습니다!', 1800);
      return false;
    }
    const res = S.rule.fn(a, b);
    S.examples.push({ a, b, res, by: nameOf(side) });
    S.notice = `🔬 ${nameOf(side)} 실험: ${a} ★ ${b} = ${res}`;
    S.turn = side === 'A' ? 'B' : 'A';
    sfx.flip();
    timer.stop();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleAi();
    return true;
  }

  function doSolve(side, guess) {
    if (dead || S.phase !== 'play' || S.turn !== side) return false;
    const g = Number(guess);
    if (!Number.isFinite(g) || S.wrongChoices.includes(g)) return false;

    if (g === S.answer) {
      S.score[side] += 1;
      S.lastRoundRes = {
        winner: side,
        formula: S.rule.label,
        answer: S.answer,
        text: `🎯 ${nameOf(side)} 정답! (${S.target.a} ★ ${S.target.b} = ${S.answer} · 법칙: ${S.rule.label})`,
      };
      S.notice = S.lastRoundRes.text;
      timer.stop();
      if (S.score[side] >= S.targetWins) {
        finishGame(side);
      } else {
        S.phase = 'round-end';
        S.turn = side === 'A' ? 'B' : 'A';
        if (side === mySeat) sfx.win();
        else sfx.point();
        paint();
        if (isOnline && isHost) flushPublish(makeSnapshot());
      }
      return true;
    }

    S.wrongChoices.push(g);
    S.notice = `❌ ${nameOf(side)} 오답(${g})! 차례가 넘어갑니다.`;
    S.turn = side === 'A' ? 'B' : 'A';
    sfx.error();
    timer.stop();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleAi();
    return true;
  }

  function scheduleAi() {
    clearTimeout(aiTimer);
    if (dead || isOnline || S.phase !== 'play' || S.turn !== 'B') return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'play' || S.turn !== 'B') return;
      const cands = matchingRules(S.examples);
      const solveProb = cands.length === 1 ? 0.92 : (S.examples.length >= 4 ? 0.72 : (S.persona === 'aggressive' ? 0.45 : 0.25));
      if (Math.random() < solveProb) {
        const pickRule = cands.length ? cands[Math.floor(Math.random() * cands.length)] : null;
        const guess = pickRule ? pickRule.fn(S.target.a, S.target.b) : null;
        const avail = S.choiceList.filter((v) => !S.wrongChoices.includes(v));
        const finalGuess = (guess != null && avail.includes(guess)) ? guess : avail[Math.floor(Math.random() * avail.length)];
        doSolve('B', finalGuess);
        return;
      }
      // 단서 확보용 숫자 실험
      let a = 1 + Math.floor(Math.random() * 9);
      let b = 1 + Math.floor(Math.random() * 9);
      if (a === S.target.a && b === S.target.b) a = (a % 9) + 1;
      doProbe('B', a, b);
    }, 650);
  }

  function finishGame(winner) {
    if (S.phase === 'end') return;
    clearTimeout(aiTimer);
    timer.stop();
    S.phase = 'end';
    S.winner = winner;
    if (isOnline) {
      if (isHost) {
        finishOnlineMatch({
          room,
          gameId: 'mysterysign',
          winner,
          scoreA: S.score.A,
          scoreB: S.score.B,
          names: { ...S.names },
          extra: { rounds: S.round },
        });
      }
    } else if (!S.recorded) {
      S.recorded = true;
      addMatch({
        gameId: 'mysterysign',
        mode: 'ai',
        winner,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        meta: { persona: S.persona, rounds: S.round },
      });
    }
    if (winner === mySeat) sfx.win();
    else sfx.lose();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function makeSnapshot() {
    return {
      gameId: 'mysterysign',
      phase: S.phase,
      targetWins: S.targetWins,
      timerSec: S.timerSec,
      names: { ...S.names },
      round: S.round,
      score: { ...S.score },
      turn: S.turn,
      target: S.target,
      examples: S.examples,
      choiceList: S.choiceList,
      wrongChoices: S.wrongChoices,
      lastRoundRes: S.phase === 'play' ? null : S.lastRoundRes,
      notice: S.notice,
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'mysterysign' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'play';
    S.targetWins = snap.targetWins || 3;
    S.timerSec = snap.timerSec || 0;
    S.names = snap.names || S.names;
    S.round = snap.round || 1;
    S.score = snap.score || S.score;
    S.turn = snap.turn || 'A';
    S.target = snap.target || S.target;
    S.examples = Array.isArray(snap.examples) ? snap.examples : [];
    S.choiceList = Array.isArray(snap.choiceList) ? snap.choiceList : [];
    S.wrongChoices = Array.isArray(snap.wrongChoices) ? snap.wrongChoices : [];
    S.lastRoundRes = snap.lastRoundRes || null;
    S.notice = snap.notice || '';
    S.winner = snap.winner || null;
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordOnlineMatchOnce(S, {
        gameId: 'mysterysign',
        winner: S.winner,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: S.names,
        code: room.code,
      });
      if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '미스터리 사인 연결 중', '호스트가 숨은 기호를 준비하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MYSTERY SIGN · 1:1</div><h1>미스터리 사인</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HIDDEN OPERATOR DEDUCTION</span>
            <h2>숨은 연산 기호 ★의 법칙을 먼저 간파하라</h2>
            <p>예시 수식과 숫자 실험(<b>A ★ B</b>)으로 숨겨진 연산 법칙을 추리하고, 결승 문제 <b>X ★ Y</b>의 정답을 상대보다 먼저 맞히면 승점 1점을 얻습니다!</p>
          </div>
          <div class="rs-block"><div class="rs-label">승리 조건</div>
            <div class="seg">${WIN_OPTS.map((n) => `<button type="button" data-wins="${n}" class="${S.targetWins === n ? 'is-active gold' : ''}">먼저 ${n}승</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const isPlay = S.phase === 'play';
    const isRE = S.phase === 'round-end';
    const isEnd = S.phase === 'end';
    const myTurn = isPlay && S.turn === mySeat && !actSync.isLocked();
    const isMeWin = S.winner === mySeat;

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">MYSTERY SIGN · R${S.round} (먼저 ${S.targetWins}승)</div><h1>미스터리 사인</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(isRE
        ? { state: 'wait', label: '라운드 종료', detail: S.lastRoundRes ? S.lastRoundRes.text : '' }
        : myTurn
          ? { state: 'mine', detail: '숫자 실험으로 단서를 얻거나 정답 보기를 선택하세요' }
          : { state: 'opp', detail: `${nameOf(S.turn)}님이 연산 법칙을 추리하는 중…` })}

      ${isPlay && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${esc(nameOf(S.turn))}</span>
      </div>` : ''}

      <div class="nj-hud">
        <div class="nj-pl is-mine ${isPlay && S.turn === mySeat ? 'is-turn' : ''}">
          <span>${esc(nameOf(mySeat))}</span>
          <b>${S.score[mySeat]} / ${S.targetWins}승</b>
        </div>
        <div class="nj-mid">★<small>R${S.round}</small></div>
        <div class="nj-pl is-opp ${isPlay && S.turn === oppSeat ? 'is-turn' : ''}">
          <span>${esc(nameOf(oppSeat))}</span>
          <b>${S.score[oppSeat]} / ${S.targetWins}승</b>
        </div>
      </div>

      <div class="msy-qbox">
        <span>결승 문제</span>
        <b>${S.target.a} ★ ${S.target.b} = ${isPlay ? '?' : (S.lastRoundRes ? S.lastRoundRes.answer : '?')}</b>
        ${S.lastRoundRes ? `<small>정답 법칙: A ★ B = ${esc(S.lastRoundRes.formula)}</small>` : `<small>${esc(S.notice)}</small>`}
      </div>

      <div class="msy-log">
        <div class="msy-log-h">공개 단서 로그 (${S.examples.length}건)</div>
        <div class="msy-log-grid">
          ${S.examples.map((ex) => `<div class="msy-ex">
            <b>${ex.a} ★ ${ex.b} = <em>${ex.res}</em></b>
            <span>${esc(ex.by)}</span>
          </div>`).join('')}
        </div>
      </div>

      ${myTurn ? `
        <div class="msy-panel">
          <div class="msy-p-head">🎯 정답 도전 (맞히면 즉시 +1승)</div>
          <div class="msy-choices">
            ${S.choiceList.map((v) => {
              const bad = S.wrongChoices.includes(v);
              return `<button type="button" class="btn ${bad ? 'btn-ghost' : 'btn-gold'} msy-cbtn" data-solve="${v}" ${bad ? 'disabled' : ''}>${v}</button>`;
            }).join('')}
          </div>
        </div>
        <div class="msy-panel">
          <div class="msy-p-head">🔬 숫자 실험 (단서 1개 추가 · 상대도 결과 확인)</div>
          <div class="msy-probe-row">
            <button type="button" class="btn btn-ghost btn-sm" data-pa="-1">-</button>
            <b>A = ${S.probeA}</b>
            <button type="button" class="btn btn-ghost btn-sm" data-pa="1">+</button>
            <span class="msy-star">★</span>
            <button type="button" class="btn btn-ghost btn-sm" data-pb="-1">-</button>
            <b>B = ${S.probeB}</b>
            <button type="button" class="btn btn-ghost btn-sm" data-pb="1">+</button>
          </div>
          <button type="button" class="btn btn-ghost btn-block" data-act="probe">🔬 ${S.probeA} ★ ${S.probeB} 결과 확인하기</button>
        </div>` : ''}

      ${isRE && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (R${S.round + 1})</button>` : ''}
      ${isRE && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-screen" style="margin-top:10px">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${isMeWin ? '추리 승리!' : '패배'}</h2>
        <p>${S.score.A} : ${S.score.B} · ${esc(S.notice)}</p>
        <div class="rs-actions">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button>
                 <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
               <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
        </div>
      </div>` : ''}
    </div>`;
    paintTimerBar();
  }

  function onClick(e) {
    if (dead) return;
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') { if (isOnline) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('mysterysign'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'round-end' && (!isOnline || isHost)) { S.round += 1; startRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('mysterysign', { wins: S.targetWins, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'probe' && S.phase === 'play' && S.turn === mySeat) {
        if (S.probeA === S.target.a && S.probeB === S.target.b) {
          toast('결승 문제와 똑같은 숫자는 직접 실험할 수 없습니다!', 1800);
          return;
        }
        if (isOnline && !isHost) {
          if (actSync.isLocked()) return;
          sendAction({ t: 'probe', a: S.probeA, b: S.probeB, seq: actSync.nextSeq() });
          paint();
          return;
        }
        doProbe(mySeat, S.probeA, S.probeB);
        return;
      }
    }

    if (S.phase === 'setup') {
      const wb = e.target.closest('[data-wins]');
      if (wb) { sfx.tap(); S.targetWins = Number(wb.dataset.wins) === 2 ? 2 : 3; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tb = e.target.closest('[data-timer]');
      if (tb) { sfx.tap(); S.timerSec = Number(tb.dataset.timer) || 0; paint(); return; }
      return;
    }

    const pa = e.target.closest('[data-pa]');
    if (pa) { sfx.tap(); S.probeA = Math.max(1, Math.min(9, S.probeA + Number(pa.dataset.pa))); paint(); return; }
    const pb = e.target.closest('[data-pb]');
    if (pb) { sfx.tap(); S.probeB = Math.max(1, Math.min(9, S.probeB + Number(pb.dataset.pb))); paint(); return; }

    const sBtn = e.target.closest('[data-solve]');
    if (sBtn && !sBtn.disabled && S.phase === 'play' && S.turn === mySeat) {
      const val = Number(sBtn.dataset.solve);
      if (isOnline && !isHost) {
        if (actSync.isLocked()) return;
        sendAction({ t: 'solve', val, seq: actSync.nextSeq() });
        paint();
        return;
      }
      doSolve(mySeat, val);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'sync') { flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (a.t === 'probe') ok = doProbe('B', a.a, a.b);
        else if (a.t === 'solve') ok = doSolve('B', a.val);
        else if (a.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && a.seq) flushPublish(makeSnapshot());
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
      clearTimeout(aiTimer);
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
