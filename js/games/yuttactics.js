/* ==========================================================================
   games/yuttactics.js — 전략 윷놀이 (YUT TACTICS · 더 지니어스 S1 1:1)
   · 운 0% 전략 윷놀이! 윷을 던지지 않고 6종 전략 카드(빽도·도·개·걸·윷·모) 중 1장 비밀 선택
   · 같은 카드를 고르면 💥 충돌 상쇄(둘 다 이동 불가) — 단, 1장씩만 남았을 때는 상쇄 예외
   · 서로 다른 카드면 작은 숫자를 낸 쪽이 선공 이동 → 큰 숫자가 후공 이동
   · 정통 29칸 윷판 지름길 · 업기 · 잡기 · 말 2~3개 선완주 승리!
   · AI 대전 / 온라인 1:1 실시간 (선택 카드 마스킹 + actSeq 동기화)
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

const TOKEN_OPTIONS = [2, 3];
const TIMER_OPTIONS = [0, 20, 30, 45];

const YUT_CARDS = [
  { id: 'back', name: '빽도', steps: -1, ord: 0, tag: '-1' },
  { id: 'do',   name: '도',   steps: 1,  ord: 1, tag: '+1' },
  { id: 'gae',  name: '개',   steps: 2,  ord: 2, tag: '+2' },
  { id: 'geol', name: '걸',   steps: 3,  ord: 3, tag: '+3' },
  { id: 'yut',  name: '윷',   steps: 4,  ord: 4, tag: '+4' },
  { id: 'mo',   name: '모',   steps: 5,  ord: 5, tag: '+5' },
];
const CARD_MAP = Object.fromEntries(YUT_CARDS.map((c) => [c.id, c]));
const FULL_HAND = YUT_CARDS.map((c) => c.id);

const NODES = {
  0:  { x: 280, y: 280, corner: true, label: '골인' },
  1:  { x: 280, y: 232 },
  2:  { x: 280, y: 184 },
  3:  { x: 280, y: 136 },
  4:  { x: 280, y: 88 },
  5:  { x: 280, y: 40, corner: true, label: '분기' },
  6:  { x: 232, y: 40 },
  7:  { x: 184, y: 40 },
  8:  { x: 136, y: 40 },
  9:  { x: 88,  y: 40 },
  10: { x: 40,  y: 40, corner: true, label: '분기' },
  11: { x: 40,  y: 88 },
  12: { x: 40,  y: 136 },
  13: { x: 40,  y: 184 },
  14: { x: 40,  y: 232 },
  15: { x: 40,  y: 280, corner: true },
  16: { x: 88,  y: 280 },
  17: { x: 136, y: 280 },
  18: { x: 184, y: 280 },
  19: { x: 232, y: 280 },
  20: { x: 240, y: 80 },
  21: { x: 200, y: 120 },
  22: { x: 160, y: 160, corner: true, label: '중앙' },
  23: { x: 120, y: 200 },
  24: { x: 80,  y: 240 },
  25: { x: 80,  y: 80 },
  26: { x: 120, y: 120 },
  27: { x: 200, y: 200 },
  28: { x: 240, y: 240 },
};

const GOAL = 99;
const BASE = -1;

function stepForward(pos, fromStart, prev = null) {
  if (pos === BASE) return 1;
  if (pos === GOAL) return GOAL;
  if (fromStart) {
    if (pos === 5) return 20;
    if (pos === 10) return 25;
    if (pos === 22) return 27;
  }
  if (pos === 19 || pos === 28) return 0;
  if (pos === 0) return GOAL;
  if (pos === 20) return 21;
  if (pos === 21) return 22;
  if (pos === 22) return prev === 26 ? 27 : 23;
  if (pos === 23) return 24;
  if (pos === 24) return 15;
  if (pos === 25) return 26;
  if (pos === 26) return 22;
  if (pos === 27) return 28;
  return pos + 1;
}

function stepBackward(pos) {
  if (pos === BASE || pos === GOAL) return pos;
  if (pos === 1) return 0;
  if (pos === 0) return 19;
  if (pos === 20) return 5;
  if (pos === 21) return 20;
  if (pos === 22) return 21;
  if (pos === 23) return 22;
  if (pos === 24) return 23;
  if (pos === 25) return 10;
  if (pos === 26) return 25;
  if (pos === 27) return 22;
  if (pos === 28) return 27;
  return pos - 1;
}

function calcDestination(startPos, steps) {
  if (startPos === GOAL) return GOAL;
  if (steps < 0) return startPos === BASE ? BASE : stepBackward(startPos);
  let cur = startPos;
  let prev = null;
  for (let i = 0; i < steps; i += 1) {
    if (cur === GOAL) break;
    if (cur === 0 && i > 0) return GOAL;
    const nxt = stepForward(cur, i === 0, prev);
    prev = cur;
    cur = nxt;
  }
  return cur;
}

function progressVal(pos) {
  if (pos === GOAL) return 30;
  if (pos === BASE) return 0;
  if (pos === 0) return 24;
  if (pos >= 25) return 16 + (pos - 25) * 2;
  if (pos >= 20) return 11 + (pos - 20) * 2;
  return pos + 1;
}

function legalTokenIndices(tokens, steps) {
  const res = [];
  const seenPos = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    const p = tokens[i];
    if (p === GOAL) continue;
    if (steps < 0 && p === BASE) continue;
    // 같은 칸 업힌 말은 대표 1개만
    if (p >= 0 && seenPos.has(p)) continue;
    if (p >= 0) seenPos.add(p);
    res.push(i);
  }
  return res;
}

function pickAiCard(S) {
  const hand = S.hands.B;
  const oppTokens = S.tokens.A;
  const myTokens = S.tokens.B;
  let bestId = hand[0];
  let bestSc = -1e9;
  for (const cid of hand) {
    const c = CARD_MAP[cid];
    const movable = legalTokenIndices(myTokens, c.steps);
    let sc = Math.random() * 6;
    if (!movable.length) sc -= 40;
    else {
      let localBest = -1e9;
      for (const ti of movable) {
        const dest = calcDestination(myTokens[ti], c.steps);
        let msc = progressVal(dest) - progressVal(myTokens[ti]);
        if (dest === GOAL) msc += 32;
        if (dest === 5 || dest === 10 || dest === 22) msc += 8;
        if (dest >= 0 && oppTokens.includes(dest)) msc += 24; // 잡기!
        if (dest >= 0 && myTokens.some((p, idx) => idx !== ti && p === dest)) msc += 6; // 업기
        if (msc > localBest) localBest = msc;
      }
      sc += localBest;
    }
    if (S.persona === 'aggressive' && c.steps >= 4) sc += 5;
    if (S.persona === 'bluffer' && c.steps <= 1) sc += 4;
    if (sc > bestSc) { bestSc = sc; bestId = cid; }
  }
  return bestId;
}

function pickAiToken(S, steps) {
  const movable = legalTokenIndices(S.tokens.B, steps);
  if (!movable.length) return -1;
  let best = movable[0];
  let bestSc = -1e9;
  for (const ti of movable) {
    const dest = calcDestination(S.tokens.B[ti], steps);
    let sc = progressVal(dest) - progressVal(S.tokens.B[ti]) + Math.random() * 2;
    if (dest === GOAL) sc += 50;
    if (dest >= 0 && S.tokens.A.includes(dest)) sc += 30;
    if (dest === 5 || dest === 10 || dest === 22) sc += 9;
    if (sc > bestSc) { bestSc = sc; best = ti; }
  }
  return best;
}

function boardSvgHtml(S, mySeat, previewDests) {
  const lines = [
    [0, 5], [5, 10], [10, 15], [15, 0],
    [5, 22], [22, 15], [10, 22], [22, 0],
  ];
  const lineMarkup = lines.map(([a, b]) =>
    `<line x1="${NODES[a].x}" y1="${NODES[a].y}" x2="${NODES[b].x}" y2="${NODES[b].y}" stroke="rgba(255,255,255,.18)" stroke-width="3" stroke-linecap="round"/>`
  ).join('');

  const nodeMarkup = Object.entries(NODES).map(([idStr, n]) => {
    const id = Number(idStr);
    const r = n.corner ? 14 : 9.5;
    const isPrev = previewDests.has(id);
    const fill = isPrev ? 'rgba(87,214,174,.32)' : (n.corner ? '#1a2333' : '#121824');
    const stroke = isPrev ? '#57d6ae' : (n.corner ? '#e8c67a' : 'rgba(255,255,255,.32)');
    return `<g>
      <circle cx="${n.x}" cy="${n.y}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${isPrev ? 2.5 : 1.8}"/>
      ${n.label ? `<text x="${n.x}" y="${n.y + 3}" text-anchor="middle" font-size="8.5" font-weight="800" fill="#d9e4f5">${n.label}</text>` : ''}
    </g>`;
  }).join('');

  // 말 그리기 (칸별 그룹)
  const grouped = new Map();
  for (const seat of ['A', 'B']) {
    S.tokens[seat].forEach((pos, idx) => {
      if (pos < 0 || pos === GOAL) return;
      const key = `${pos}:${seat}`;
      if (!grouped.has(key)) grouped.set(key, { pos, seat, count: 0, idx });
      grouped.get(key).count += 1;
    });
  }

  const pieceMarkup = [...grouped.values()].map((g) => {
    const n = NODES[g.pos];
    const isMe = g.seat === mySeat;
    const fill = isMe ? '#57d6ae' : '#ef6c6c';
    const text = g.count > 1 ? `${g.seat === 'A' ? '●' : '▲'}${g.count}` : (g.seat === 'A' ? '●' : '▲');
    return `<g>
      <circle cx="${n.x}" cy="${n.y}" r="13" fill="${fill}" stroke="#0b0f17" stroke-width="2.2"/>
      <text x="${n.x}" y="${n.y + 4}" text-anchor="middle" font-size="11" font-weight="900" fill="#091018">${text}</text>
    </g>`;
  }).join('');

  return `<svg class="yt-svg" viewBox="0 0 320 320" aria-label="전략 윷놀이 판">
    ${lineMarkup}
    ${nodeMarkup}
    ${pieceMarkup}
  </svg>`;
}

export function mountYutTactics(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('yuttactics');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  let aiTimer = 0;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'pick' | 'move' | 'end'
    tokenCount: Number(isOnline ? (netSet.tokens || 2) : (savedP.tokens || 2)),
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedP.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    names: { A: saved.players.me || '나', B: 'AI' },
    round: 1,
    tokens: { A: [BASE, BASE], B: [BASE, BASE] },
    hands: { A: FULL_HAND.slice(), B: FULL_HAND.slice() },
    picks: { A: null, B: null }, // host secret during 'pick'
    pickSeats: [],
    revealedPicks: null, // { A, B, clash }
    moveQueue: [], // [{ seat, cardId }]
    feed: [],
    winner: null,
  };

  function canPickNow() {
    if (dead || isSpec || S.phase !== 'pick') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !S.pickSeats.includes(mySeat);
  }

  function currentMover() {
    return S.phase === 'move' && S.moveQueue.length ? S.moveQueue[0] : null;
  }

  function canMoveNow() {
    if (dead || isSpec || S.phase !== 'move') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    const cur = currentMover();
    return !!(cur && cur.seat === mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (S.phase !== 'pick' && S.phase !== 'move')) return;
      if (isOnline && !isHost) return;
      if (S.phase === 'pick') {
        for (const st of ['A', 'B']) {
          if (!S.picks[st]) {
            S.picks[st] = S.hands[st][0] || 'do';
            if (!S.pickSeats.includes(st)) S.pickSeats.push(st);
          }
        }
        toast('시간 초과 — 자동 카드 제출', 1800);
        resolvePicks();
      } else if (S.phase === 'move') {
        const cur = currentMover();
        if (cur) {
          const movable = legalTokenIndices(S.tokens[cur.seat], CARD_MAP[cur.cardId].steps);
          toast('시간 초과 — 자동 말 이동', 1800);
          if (movable.length) executeTokenMove(cur.seat, movable[0]);
          else advanceMoveQueue();
        }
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
    if (dead || (S.phase !== 'pick' && S.phase !== 'move') || !S.timerSec || (isOnline && !isHost)) {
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
    S.round = 1;
    S.tokens = {
      A: Array.from({ length: S.tokenCount }, () => BASE),
      B: Array.from({ length: S.tokenCount }, () => BASE),
    };
    S.hands = { A: FULL_HAND.slice(), B: FULL_HAND.slice() };
    S.revealedPicks = null;
    S.moveQueue = [];
    S.winner = null;
    S.feed = [`전략 윷놀이 시작! 말 ${S.tokenCount}개를 먼저 완주시키세요 (같은 카드 💥 상쇄)`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startPickRound();
  }

  function startPickRound() {
    clearTimeout(aiTimer);
    for (const st of ['A', 'B']) {
      if (!S.hands[st].length) S.hands[st] = FULL_HAND.slice();
    }
    S.phase = 'pick';
    S.picks = { A: null, B: null };
    S.pickSeats = [];
    S.moveQueue = [];
    if (!isOnline) {
      S.picks.B = pickAiCard(S);
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitPick(seat, cardId) {
    if (dead || S.phase !== 'pick') return false;
    if (seat !== 'A' && seat !== 'B') return false;
    if (S.picks[seat] || !S.hands[seat].includes(cardId)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pickSeats = [...S.pickSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'pick', cardId, seq });
      paint();
      return true;
    }

    S.picks[seat] = cardId;
    if (!S.pickSeats.includes(seat)) S.pickSeats.push(seat);
    sfx.chip();

    if (S.picks.A && S.picks.B) {
      resolvePicks();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolvePicks() {
    timer.stop();
    const cA = S.picks.A;
    const cB = S.picks.B;
    const lastOneEach = S.hands.A.length === 1 && S.hands.B.length === 1;
    // 손패 소모
    S.hands.A = S.hands.A.filter((x) => x !== cA);
    S.hands.B = S.hands.B.filter((x) => x !== cB);

    const clash = cA === cB && !lastOneEach;
    S.revealedPicks = { A: cA, B: cB, clash };

    if (clash) {
      S.feed.push(`R${S.round}: 양측 모두 [${CARD_MAP[cA].name}] 선택 → 💥 충돌 상쇄!`);
      if (S.feed.length > 8) S.feed = S.feed.slice(-8);
      sfx.error();
      S.round += 1;
      startPickRound();
      return;
    }

    // 작은 숫자가 선공 이동 (같으면 라운드 홀짝)
    const ordA = CARD_MAP[cA].ord;
    const ordB = CARD_MAP[cB].ord;
    const aFirst = ordA < ordB || (ordA === ordB && S.round % 2 === 1);
    S.moveQueue = aFirst
      ? [{ seat: 'A', cardId: cA }, { seat: 'B', cardId: cB }]
      : [{ seat: 'B', cardId: cB }, { seat: 'A', cardId: cA }];
    S.phase = 'move';
    S.feed.push(`R${S.round}: ${S.names.A} [${CARD_MAP[cA].name}] vs ${S.names.B} [${CARD_MAP[cB].name}] → ${S.names[S.moveQueue[0].seat]} 선공!`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();
    promptNextMove();
  }

  function promptNextMove() {
    if (dead || S.phase !== 'move') return;
    while (S.moveQueue.length) {
      const cur = S.moveQueue[0];
      const steps = CARD_MAP[cur.cardId].steps;
      const movable = legalTokenIndices(S.tokens[cur.seat], steps);
      if (!movable.length) {
        S.feed.push(`${S.names[cur.seat]} [${CARD_MAP[cur.cardId].name}] 이동 가능한 말 없음 → 패스`);
        S.moveQueue.shift();
        continue;
      }
      paint();
      if (isOnline && isHost) flushPublish();
      syncTurnTimer();
      if (!isOnline && cur.seat === 'B') {
        aiTimer = window.setTimeout(() => {
          if (dead || S.phase !== 'move') return;
          const ti = pickAiToken(S, steps);
          if (ti >= 0) executeTokenMove('B', ti);
          else advanceMoveQueue();
        }, 420);
      }
      return;
    }
    // 둘 다 이동 완료 → 다음 라운드
    S.round += 1;
    startPickRound();
  }

  function executeTokenMove(seat, tokenIdx) {
    if (dead || S.phase !== 'move') return false;
    const cur = currentMover();
    if (!cur || cur.seat !== seat) return false;
    const steps = CARD_MAP[cur.cardId].steps;
    const legal = legalTokenIndices(S.tokens[seat], steps);
    if (!legal.includes(tokenIdx)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.moveQueue = S.moveQueue.slice(1);
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'move', tokenIdx, seq });
      paint();
      return true;
    }

    const oldPos = S.tokens[seat][tokenIdx];
    const dest = calcDestination(oldPos, steps);
    // 업힌 말 모두 함께 이동
    const groupIndices = oldPos >= 0
      ? S.tokens[seat].map((p, i) => (p === oldPos ? i : -1)).filter((i) => i >= 0)
      : [tokenIdx];

    for (const gi of groupIndices) S.tokens[seat][gi] = dest;
    sfx.tap();

    let extraTxt = '';
    const opp = seat === 'A' ? 'B' : 'A';
    if (dest >= 0 && dest !== GOAL) {
      let caught = 0;
      for (let i = 0; i < S.tokens[opp].length; i += 1) {
        if (S.tokens[opp][i] === dest) {
          S.tokens[opp][i] = BASE;
          caught += 1;
        }
      }
      if (caught > 0) {
        extraTxt = ` · 💥 상대 말 ${caught}개 잡기!`;
        sfx.point();
      }
    } else if (dest === GOAL) {
      extraTxt = ` · 🎉 ${groupIndices.length}개 완주!`;
      sfx.point();
    }

    S.feed.push(`${S.names[seat]} [${CARD_MAP[cur.cardId].name}] 말 ${groupIndices.map((i) => i + 1).join('+')} 이동${extraTxt}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    if (S.tokens[seat].every((p) => p === GOAL)) {
      finishMatch(seat);
      return true;
    }
    advanceMoveQueue();
    return true;
  }

  function advanceMoveQueue() {
    S.moveQueue.shift();
    promptNextMove();
  }

  function finishMatch(winner) {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.winner = winner;
    S.moveQueue = [];
    if (winner === mySeat || (!isOnline && winner === 'A')) sfx.win();
    else sfx.lose();

    const finA = S.tokens.A.filter((p) => p === GOAL).length;
    const finB = S.tokens.B.filter((p) => p === GOAL).length;

    if (isOnline && isHost) {
      finishOnlineMatch({
        room,
        gameId: 'yuttactics',
        winner,
        scoreA: finA,
        scoreB: finB,
        names: S.names,
        extra: { round: S.round, tokens: S.tokenCount },
      });
    } else if (!isOnline) {
      addMatch({
        gameId: 'yuttactics',
        mode: 'ai',
        winner,
        scoreA: finA,
        scoreB: finB,
        names: S.names,
        meta: { round: S.round, tokens: S.tokenCount, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'yuttactics',
      phase: S.phase,
      tokenCount: S.tokenCount,
      timerSec: S.timerSec,
      names: { ...S.names },
      round: S.round,
      tokens: { A: S.tokens.A.slice(), B: S.tokens.B.slice() },
      hands: { A: S.hands.A.slice(), B: S.hands.B.slice() },
      pickSeats: S.pickSeats.slice(),
      revealedPicks: S.revealedPicks ? { ...S.revealedPicks } : null,
      moveQueue: S.moveQueue.map((m) => ({ ...m })),
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'yuttactics' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';

    S.phase = snap.phase;
    S.tokenCount = snap.tokenCount;
    S.timerSec = snap.timerSec;
    S.names = snap.names || S.names;
    S.round = snap.round || 1;
    S.tokens = snap.tokens || S.tokens;
    S.hands = snap.hands || S.hands;
    S.pickSeats = Array.isArray(snap.pickSeats) ? snap.pickSeats.slice() : [];
    S.revealedPicks = snap.revealedPicks || null;
    S.moveQueue = Array.isArray(snap.moveQueue) ? snap.moveQueue.slice() : [];
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'pick') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      const finA = S.tokens.A.filter((p) => p === GOAL).length;
      const finB = S.tokens.B.filter((p) => p === GOAL).length;
      recordOnlineMatchOnce(S, {
        gameId: 'yuttactics',
        winner: S.winner,
        mySeat,
        scoreA: finA,
        scoreB: finB,
        names: S.names,
        code: room.code,
      });
      if (S.winner === mySeat) sfx.win();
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
      renderConnecting(root, '전략 윷놀이 연결 중', '호스트가 전략 윷판을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">YUT TACTICS · 1:1</div><h1>전략 윷놀이</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">ZERO LUCK · SIMULTANEOUS YUT CARDS</span>
            <h2>운 없이 심리만으로 윷판을 지배하라</h2>
            <p>윷을 던지지 않고 <b>빽도·도·개·걸·윷·모 6장</b> 중 1장을 동시에 비공개 선택합니다.<br><b>같은 패를 내면 💥충돌 상쇄!</b> 다르면 작은 패부터 먼저 이동합니다. 말 ${S.tokenCount}개를 먼저 완주시키세요.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">완주 말 개수</div>
            <div class="seg">${TOKEN_OPTIONS.map((n) => `<button type="button" data-tokens="${n}" class="${S.tokenCount === n ? 'is-active gold' : ''}">${n}개</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">전략 윷놀이 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCanPick = canPickNow();
    const myCanMove = canMoveNow();
    const cur = currentMover();
    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const finA = S.tokens.A.filter((p) => p === GOAL).length;
    const finB = S.tokens.B.filter((p) => p === GOAL).length;

    const previewDests = new Set();
    if (myCanMove && cur) {
      const steps = CARD_MAP[cur.cardId].steps;
      for (const ti of legalTokenIndices(S.tokens[mySeat], steps)) {
        const d = calcDestination(S.tokens[mySeat][ti], steps);
        if (d >= 0 && d !== GOAL) previewDests.add(d);
      }
    }

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'pick'
        ? (myCanPick
          ? turnBannerHTML({ state: 'mine', label: `R${S.round} 전략 윷 카드 선택`, detail: '같은 패를 고르면 💥상쇄! 다르면 작은 패가 먼저 이동합니다' })
          : turnBannerHTML({ state: 'wait', label: '선택 완료', detail: isSpec ? '두 플레이어가 윷 카드를 선택 중…' : '상대의 카드 선택을 기다리는 중…' }))
        : myCanMove && cur
          ? turnBannerHTML({ state: 'mine', label: `[${CARD_MAP[cur.cardId].name} ${CARD_MAP[cur.cardId].tag}] 이동할 말 선택`, detail: '아래 내 말 버튼을 눌러 이동시키세요' })
          : cur
            ? turnBannerHTML({ state: 'opp', label: '상대 말 이동 중', detail: `${S.names[cur.seat]}님이 [${CARD_MAP[cur.cardId].name}] 이동 중…` })
            : '';

    const handViewSeat = isSpec ? 'A' : mySeat;
    const myHand = S.hands[handViewSeat] || [];
    const oppHand = S.hands[oppSeat] || [];

    const pickUi = S.phase === 'pick' ? (
      myCanPick ? `
        <div class="ytt-deck">
          <div class="ytt-dhead"><span>내 남은 전략 패 (${myHand.length}/6)</span><small>상대 남은 패: ${oppHand.map((id) => CARD_MAP[id].name).join('·')}</small></div>
          <div class="ytt-cards">
            ${YUT_CARDS.map((c) => {
              const has = myHand.includes(c.id);
              return `<button type="button" class="ytt-card ${has ? '' : 'is-used'}" data-card="${c.id}" ${has ? '' : 'disabled'}>
                <b>${c.name}</b>
                <span>${c.tag}</span>
              </button>`;
            }).join('')}
          </div>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '두 플레이어가 비밀 카드를 고르는 중입니다…' : '카드를 제출했습니다. 상대를 기다리는 중…'}</div>`
    ) : '';

    const moveUi = S.phase === 'move' && myCanMove && cur ? (() => {
      const steps = CARD_MAP[cur.cardId].steps;
      const legal = legalTokenIndices(S.tokens[mySeat], steps);
      return `<div class="ytt-move-box">
        <div class="ytt-mhead">이동할 내 말 선택 · <b>${CARD_MAP[cur.cardId].name} (${CARD_MAP[cur.cardId].tag})</b></div>
        <div class="ytt-toks">
          ${legal.map((ti) => {
            const pos = S.tokens[mySeat][ti];
            const dest = calcDestination(pos, steps);
            const where = pos === BASE ? '대기실' : `${pos}번 칸`;
            const destLabel = dest === GOAL ? '🎉 골인!' : (S.tokens[oppSeat].includes(dest) ? `💥 ${dest}번(잡기!)` : `${dest}번 칸`);
            return `<button type="button" class="btn btn-gold btn-sm" data-move-tok="${ti}">말 ${ti + 1} (${where} → ${destLabel})</button>`;
          }).join('')}
        </div>
      </div>`;
    })() : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${isMeWin ? 'win' : 'lose'}">${isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${esc(S.names[S.winner])} 완주 승리!</h2>
        <p>${S.round}라운드 만에 말 ${S.tokenCount}개를 모두 완주시켰습니다.</p>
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
        <div class="ghead-title"><div class="k">YUT TACTICS · ZERO LUCK</div><h1>전략 윷놀이 <small>R${S.round}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${(S.phase === 'pick' || S.phase === 'move') && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.phase === 'pick' ? '전략 패 선택' : '말 이동'}</span>
      </div>` : ''}
      <div class="pg-hud">
        <div class="pg-side ${cur && cur.seat === 'A' ? 'is-turn' : ''}">
          <span>● ${esc(S.names.A)} (대기 ${S.tokens.A.filter((p) => p === BASE).length})</span>
          <b>${finA}/${S.tokenCount}</b>
        </div>
        <div class="pg-mid"><span>ROUND</span><b>${S.round}</b></div>
        <div class="pg-side is-r ${cur && cur.seat === 'B' ? 'is-turn' : ''}">
          <span>${esc(S.names.B)} ▲ (대기 ${S.tokens.B.filter((p) => p === BASE).length})</span>
          <b>${finB}/${S.tokenCount}</b>
        </div>
      </div>
      ${S.revealedPicks ? `<div class="pg-last">직전 공개: ● ${CARD_MAP[S.revealedPicks.A].name} vs ▲ ${CARD_MAP[S.revealedPicks.B].name}${S.revealedPicks.clash ? ' → <b>💥 충돌 상쇄!</b>' : ''}</div>` : ''}
      ${resultHtml}
      <div class="ytt-board-wrap">${boardSvgHtml(S, isSpec ? 'A' : mySeat, previewDests)}</div>
      ${pickUi}
      ${moveUi}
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
      if (a === 'rules') { openRules('yuttactics'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('yuttactics', { tokens: S.tokenCount, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const tk = e.target.closest('[data-tokens]');
      if (tk) { sfx.tap(); S.tokenCount = Number(tk.dataset.tokens) || 2; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const card = e.target.closest('[data-card]');
    if (card && !card.disabled && canPickNow()) {
      submitPick(mySeat, card.dataset.card);
      return;
    }

    const mv = e.target.closest('[data-move-tok]');
    if (mv && canMoveNow()) {
      executeTokenMove(mySeat, Number(mv.dataset.moveTok));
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
        if (act.t === 'pick' && act.seat) {
          const ok = submitPick(act.seat, act.cardId);
          if (!ok) {
            actSync.rejectHost(act, '이미 선택했거나 없는 카드입니다');
            publishState(makeSnapshot());
          }
          flushPublish();
          return;
        }
        if (act.t === 'move' && act.seat) {
          const ok = executeTokenMove(act.seat, Number(act.tokenIdx));
          if (!ok) {
            actSync.rejectHost(act, '이동할 수 없는 말입니다');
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
