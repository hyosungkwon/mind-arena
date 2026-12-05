/* ==========================================================================
   games/yut.js — 서바이벌 윷놀이 (SURVIVAL YUT · 2~4인 전략 보드)
   · 정통 윷판 29노드(외곽 20 + 대각 지름길 2개 + 중앙) · 빽도~모 6종
   · 잡기(상대 말 귀환 + 1회 보너스 던지기) · 업기(내 말 합체 이동) · 윷/모 보너스
   · AI 대전 / 한 기기 돌려쓰기(커튼) / 온라인 2~4인 + 빈 좌석 AI 채우기
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [2, 3, 4];
const TOKEN_COUNTS = [2, 3];
const TIMER_OPTIONS = [0, 20, 30, 60];

const SEAT_META = {
  A: { cls: 'yt-a', sym: '●', label: '골드', bot: 'AI 알파', color: '#f6e1a4' },
  B: { cls: 'yt-b', sym: '▲', label: '시안', bot: 'AI 베타', color: '#63e6ff' },
  C: { cls: 'yt-c', sym: '■', label: '바이올렛', bot: 'AI 감마', color: '#b49bff' },
  D: { cls: 'yt-d', sym: '◆', label: '코랄', bot: 'AI 델타', color: '#ff7383' },
};

/* 29개 윷판 노드 좌표 (SVG viewBox 0 0 320 320)
   외곽: 0(우하 출발/골인) -> 1..5(우상) -> 6..10(좌상) -> 11..15(좌하) -> 16..19(하변) -> 0(골인)
   대각1(우상5 -> 중앙22 -> 좌하15): 20, 21, 22(중앙), 23, 24
   대각2(좌상10 -> 중앙22 -> 우하0): 25, 26, 22(중앙), 27, 28 */
const NODES = {
  0:  { x: 280, y: 280, corner: true, label: '출발' },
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

// 다음 노드 계산 (출발 지점에 따른 정통 지름길 반영)
function stepForward(pos, fromStart, prev = null) {
  if (pos === BASE) return 1;
  if (pos === GOAL) return GOAL;
  if (fromStart) {
    if (pos === 5) return 20;
    if (pos === 10) return 25;
    if (pos === 22) return 27;
  }
  if (pos === 19 || pos === 28) return 0; // 0 도착(한 칸 더 가면 골인)
  if (pos === 0) return GOAL;
  if (pos === 20) return 21;
  if (pos === 21) return 22;
  if (pos === 22) return prev === 26 ? 27 : 23; // 10→25→26에서 왔으면 27로 직진, 5→20→21에서 왔으면 23으로 직진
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
  if (steps < 0) {
    if (startPos === BASE) return BASE; // 대기 말은 빽도 불가
    return stepBackward(startPos);
  }
  let cur = startPos;
  let prev = null;
  for (let i = 0; i < steps; i += 1) {
    if (cur === GOAL) break;
    // 0을 '출발점'이 아니라 밟고 지나가는 경우 골인
    if (cur === 0 && i > 0) {
      cur = GOAL;
      break;
    }
    if (cur === 0 && i === 0 && startPos === 0) {
      cur = GOAL;
      break;
    }
    const nxt = stepForward(cur, i === 0, prev);
    prev = cur;
    cur = nxt;
  }
  return cur;
}

function rollYut() {
  // 4개 윷가락 (1 = 배/앞면, 0 = 등/뒷면; 배 확률 약 58%)
  const sticks = Array.from({ length: 4 }, () => (Math.random() < 0.58 ? 1 : 0));
  const flat = sticks.reduce((a, b) => a + b, 0);
  if (flat === 1) {
    // 1개 배일 때 첫 번째가 표시 윷가락(빽도)일 확률 25%
    if (sticks[0] === 1 && Math.random() < 0.5) {
      return { id: 'backdo', name: '빽도', steps: -1, bonus: false, sticks: [2, 0, 0, 0] };
    }
    return { id: 'do', name: '도', steps: 1, bonus: false, sticks };
  }
  if (flat === 2) return { id: 'gae', name: '개', steps: 2, bonus: false, sticks };
  if (flat === 3) return { id: 'geol', name: '걸', steps: 3, bonus: false, sticks };
  if (flat === 4) return { id: 'yut', name: '윷', steps: 4, bonus: true, sticks };
  return { id: 'mo', name: '모', steps: 5, bonus: true, sticks };
}

function progressScore(pos) {
  if (pos === GOAL) return 100;
  if (pos === BASE) return 0;
  if (pos === 0) return 92;
  if (pos === 27) return 80;
  if (pos === 28) return 86;
  if (pos === 22) return 70;
  if (pos >= 25) return 55 + (pos - 25) * 6;
  if (pos >= 20) return 38 + (pos - 20) * 8;
  return pos * 4.5;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountYut(root, params, ctx) {
  const modeParam = params.get('mode');
  const room = ctx && ctx.room;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const mode = isOnline ? 'online' : (modeParam === 'local' ? 'local' : 'ai');

  const saved = loadState();
  const savedPrefs = matchPrefs('yut');
  const netSet = isOnline ? settingsOf(room.meta) : {};

  let dead = false;
  let aiTimerId = 0;
  const unsubs = [];

  const S = {
    mode,
    phase: isOnline ? 'play' : 'setup', // 'setup' | 'play' | 'end'
    seatCount: Math.max(2, Math.min(4, Number(isOnline ? (netSet.seats || room.meta.maxSeats || 2) : savedPrefs.seats) || 2)),
    tokensPerPlayer: Math.max(2, Math.min(3, Number(isOnline ? netSet.tokens : savedPrefs.tokens) || 2)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedPrefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [],
    hasBots: false,
    pieces: {}, // { A: [-1, -1], B: [-1, -1], ... }
    turnIdx: 0,
    throwsLeft: 1,
    pendingSteps: [], // [{ id, name, steps }]
    selectedStepIdx: 0,
    lastRoll: null,
    winner: '',
    log: [],
    localNames: {
      A: saved.players.p1 || '플레이어 1',
      B: saved.players.p2 || '플레이어 2',
      C: '플레이어 3',
      D: '플레이어 4',
    },
    meName: saved.players.me || '나',
    recorded: false,
    remoteSnap: null,
  };

  function clearAiTimer() {
    if (aiTimerId) {
      window.clearTimeout(aiTimerId);
      aiTimerId = 0;
    }
  }

  function currentP() {
    return S.participants[S.turnIdx] || S.participants[0] || { seat: 'A', name: 'A', isBot: false };
  }

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false };
  }

  const turnTimer = createTurnTimer({
    onTick: (leftMs) => {
      const el = root.querySelector('[data-turn-timer]');
      if (el) el.textContent = `${secLeft(leftMs)}s`;
    },
    onTimeout: () => {
      if (dead || S.phase !== 'play') return;
      if (isOnline && !isHost) return;
      const cur = currentP();
      if (cur.isBot) return;
      toast(`${cur.name} 시간 초과 · 자동 진행`, 1500);
      if (S.throwsLeft > 0) doThrow(cur.seat);
      else autoPickMove(cur.seat);
    },
  });
  const onModal = (e) => {
    if (dead) return;
    if (e.detail && e.detail.open) turnTimer.pause();
    else turnTimer.resume();
  };
  window.addEventListener('ma:modal', onModal);

  function syncTimer() {
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost) || currentP().isBot) {
      turnTimer.stop();
      return;
    }
    turnTimer.start(S.timerSec);
  }

  function buildParticipants() {
    if (isOnline) {
      const m = (room && room.meta) || {};
      const seatsMap = m.seats || {};
      const onlineList = typeof room.onlineSeats === 'function' ? room.onlineSeats() : ['A'];
      const want = Math.max(2, Math.min(4, Number(S.seatCount) || 2));
      const list = [];
      for (const st of SEAT_ORDER.slice(0, want)) {
        if (st === 'A') {
          list.push({ seat: 'A', pid: m.hostPid || '', name: m.hostName || '호스트', isBot: false });
          continue;
        }
        const info = seatsMap[st] || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        if (info && info.pid && onlineList.includes(st)) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false });
        } else if (S.fillAi) {
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true });
        }
      }
      if (list.length < 2) list.push({ seat: 'B', pid: '', name: SEAT_META.B.bot, isBot: true });
      S.participants = list;
      S.hasBots = list.some((p) => p.isBot);
      return;
    }

    const order = SEAT_ORDER.slice(0, S.seatCount);
    if (S.mode === 'ai') {
      S.participants = order.map((st, idx) => (
        idx === 0
          ? { seat: 'A', pid: '', name: S.meName, isBot: false }
          : { seat: st, pid: '', name: SEAT_META[st].bot, isBot: true }
      ));
      S.hasBots = true;
    } else {
      S.participants = order.map((st) => ({
        seat: st,
        pid: '',
        name: S.localNames[st] || `플레이어 ${st}`,
        isBot: false,
      }));
      S.hasBots = false;
    }
  }

  function makeSnapshot() {
    return {
      gameId: 'yut',
      phase: S.phase,
      tokensPerPlayer: S.tokensPerPlayer,
      participants: S.participants,
      hasBots: S.hasBots,
      pieces: S.pieces,
      turnIdx: S.turnIdx,
      throwsLeft: S.throwsLeft,
      pendingSteps: S.pendingSteps,
      selectedStepIdx: S.selectedStepIdx,
      lastRoll: S.lastRoll,
      winner: S.winner,
      log: S.log.slice(-6),
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function pushSnap(immediate = false) {
    if (isOnline && isHost) {
      publishState(makeSnapshot());
      if (immediate) flushPublish();
    }
  }

  function addLog(text) {
    S.log.push(text);
    if (S.log.length > 14) S.log = S.log.slice(-14);
  }

  function startMatch() {
    clearAiTimer();
    buildParticipants();
    S.pieces = {};
    S.participants.forEach((p) => {
      S.pieces[p.seat] = Array(S.tokensPerPlayer).fill(BASE);
    });
    S.turnIdx = 0;
    S.throwsLeft = 1;
    S.pendingSteps = [];
    S.selectedStepIdx = 0;
    S.lastRoll = null;
    S.winner = '';
    S.log = [];
    S.recorded = false;
    S.phase = 'play';
    if (S.remoteSnap) resetOnlineRecord(S.remoteSnap);
    sfx.deal();
    paint();
    pushSnap();
    syncTimer();
    maybeScheduleBot();
  }

  function movablePieceIndices(seat, steps) {
    const arr = S.pieces[seat] || [];
    const seenPos = new Set();
    const out = [];
    arr.forEach((pos, idx) => {
      if (pos === GOAL) return;
      if (steps < 0 && pos === BASE) return;
      // 같은 칸에 업힌 말은 대표 1개만 표시
      const key = pos === BASE ? `base` : `node:${pos}`;
      if (seenPos.has(key)) return;
      seenPos.add(key);
      out.push(idx);
    });
    return out;
  }

  function advanceTurn() {
    S.throwsLeft = 1;
    S.pendingSteps = [];
    S.selectedStepIdx = 0;
    S.turnIdx = (S.turnIdx + 1) % S.participants.length;
    if (S.mode === 'local') {
      const nextP = currentP();
      turnTimer.stop();
      paint();
      showCurtain({
        name: nextP.name,
        tag: `${SEAT_META[nextP.seat].sym} ${SEAT_META[nextP.seat].label} 차례`,
        text: `${nextP.name}님에게 화면을 넘겨주세요.`,
      }).then(() => {
        if (dead || S.phase !== 'play') return;
        paint();
        syncTimer();
      });
      return;
    }
    paint();
    pushSnap();
    syncTimer();
    maybeScheduleBot();
  }

  function doThrow(seat) {
    if (dead || S.phase !== 'play') return false;
    if (currentP().seat !== seat || S.throwsLeft <= 0) return false;
    S.throwsLeft -= 1;
    const roll = rollYut();
    S.lastRoll = { ...roll, by: seat };
    S.pendingSteps.push({ id: roll.id, name: roll.name, steps: roll.steps });
    if (roll.bonus) {
      S.throwsLeft += 1;
      sfx.promote();
      addLog(`${pOf(seat).name}: ${roll.name}! (+1회 보너스 던지기)`);
    } else {
      sfx.chip();
      addLog(`${pOf(seat).name}: ${roll.name} (${roll.steps > 0 ? `+${roll.steps}` : roll.steps}칸)`);
    }

    // 던질 횟수가 끝났는데 움직일 말이 전혀 없는 경우 (예: 모든 말이 대기 중인데 빽도)
    if (S.throwsLeft === 0) {
      const anyMove = S.pendingSteps.some((st) => movablePieceIndices(seat, st.steps).length > 0);
      if (!anyMove) {
        addLog(`${pOf(seat).name}: 이동 가능한 말이 없어 턴이 넘어갑니다`);
        advanceTurn();
        return true;
      }
      S.selectedStepIdx = 0;
    }

    paint();
    pushSnap();
    syncTimer();
    maybeScheduleBot();
    return true;
  }

  function doMove(seat, pieceIdx, stepIdx = S.selectedStepIdx) {
    if (dead || S.phase !== 'play') return false;
    if (currentP().seat !== seat) return false;
    if (S.throwsLeft > 0) return false; // 보너스 던지기 먼저 완료
    const stepObj = S.pendingSteps[stepIdx];
    if (!stepObj) return false;
    const arr = S.pieces[seat];
    if (!arr || pieceIdx < 0 || pieceIdx >= arr.length) return false;
    const fromPos = arr[pieceIdx];
    if (fromPos === GOAL) return false;
    if (stepObj.steps < 0 && fromPos === BASE) return false;

    const dest = calcDestination(fromPos, stepObj.steps);
    // 업힌 말(같은 보드 칸에 있는 아군 말 전부)을 함께 이동 (대기 말은 1개만 출발)
    const movingIndices = fromPos === BASE
      ? [pieceIdx]
      : arr.map((p, i) => (p === fromPos ? i : -1)).filter((i) => i >= 0);

    movingIndices.forEach((i) => { arr[i] = dest; });
    S.pendingSteps.splice(stepIdx, 1);
    S.selectedStepIdx = 0;

    let captured = 0;
    if (dest !== GOAL && dest !== BASE) {
      S.participants.forEach((op) => {
        if (op.seat === seat) return;
        const opArr = S.pieces[op.seat];
        opArr.forEach((p, i) => {
          if (p === dest) {
            opArr[i] = BASE;
            captured += 1;
          }
        });
      });
    }

    if (captured > 0) {
      S.throwsLeft += 1;
      sfx.capture();
      addLog(`${pOf(seat).name}: 상대 말 ${captured}개 잡기! (+1회 보너스)`);
    } else if (dest === GOAL) {
      sfx.point();
      addLog(`${pOf(seat).name}: 말 ${movingIndices.length}개 완주!`);
    } else {
      sfx.place();
    }

    // 승리 체크
    if (arr.every((p) => p === GOAL)) {
      S.winner = seat;
      S.phase = 'end';
      S.throwsLeft = 0;
      S.pendingSteps = [];
      turnTimer.stop();
      clearAiTimer();
      recordEnd();
      if (seat === mySeat || S.mode === 'local') sfx.win();
      else sfx.lose();
      paint();
      pushSnap();
      return true;
    }

    // 보너스 던지기나 남은 이동이 있으면 계속
    if (S.throwsLeft > 0) {
      paint();
      pushSnap();
      syncTimer();
      maybeScheduleBot();
      return true;
    }
    if (S.pendingSteps.length > 0) {
      const anyLeft = S.pendingSteps.some((st) => movablePieceIndices(seat, st.steps).length > 0);
      if (anyLeft) {
        paint();
        pushSnap();
        syncTimer();
        maybeScheduleBot();
        return true;
      }
    }

    advanceTurn();
    return true;
  }

  function autoPickMove(seat) {
    let best = null;
    S.pendingSteps.forEach((st, sIdx) => {
      const candidates = movablePieceIndices(seat, st.steps);
      candidates.forEach((pIdx) => {
        const from = S.pieces[seat][pIdx];
        const dest = calcDestination(from, st.steps);
        let score = progressScore(dest) - progressScore(from);
        if (dest === GOAL) score += 140;
        if (dest === 5 || dest === 10 || dest === 22) score += 28; // 지름길
        // 잡기 우선
        if (dest !== GOAL && dest !== BASE) {
          let caps = 0;
          S.participants.forEach((op) => {
            if (op.seat === seat) return;
            caps += (S.pieces[op.seat] || []).filter((p) => p === dest).length;
          });
          score += caps * 160;
          // 업기 보너스
          const ownHere = S.pieces[seat].filter((p) => p === dest).length;
          if (ownHere > 0) score += (S.persona === 'aggressive' ? 42 : 22);
        }
        score += Math.random() * 6;
        if (!best || score > best.score) best = { pIdx, sIdx, score };
      });
    });
    if (best) doMove(seat, best.pIdx, best.sIdx);
    else advanceTurn();
  }

  function maybeScheduleBot() {
    clearAiTimer();
    if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
    const cur = currentP();
    if (!cur.isBot) return;
    aiTimerId = window.setTimeout(() => {
      aiTimerId = 0;
      if (dead || S.phase !== 'play') return;
      const nowCur = currentP();
      if (!nowCur.isBot) return;
      if (S.throwsLeft > 0) doThrow(nowCur.seat);
      else autoPickMove(nowCur.seat);
    }, 520);
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'yut',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { tokens: S.tokensPerPlayer, seatCount: S.participants.length },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A').map((p) => p.name).join('·');
    addMatch({
      gameId: 'yut',
      mode: S.mode,
      winner: S.winner === 'A' ? 'A' : 'B',
      scoreA: (S.pieces.A || []).filter((p) => p === GOAL).length,
      scoreB: Math.max(...S.participants.filter((p) => p.seat !== 'A').map((p) => (S.pieces[p.seat] || []).filter((x) => x === GOAL).length)),
      names: { A: me.name, B: others || '상대' },
      meta: { seatCount: S.participants.length, tokens: S.tokensPerPlayer, persona: S.mode === 'ai' ? S.persona : '' },
    });
  }

  /* ---------- 렌더링 ---------- */
  function renderSetup() {
    const modeLabel = S.mode === 'ai' ? 'AI 대전' : '돌려쓰기';
    const localInputs = S.mode === 'local'
      ? `<div class="qt-names">
          ${SEAT_ORDER.slice(0, S.seatCount).map((st, idx) => `
            <div class="field">
              <label>${SEAT_META[st].sym} 플레이어 ${idx + 1}</label>
              <input class="input" data-lname="${st}" maxlength="10" value="${esc(S.localNames[st])}">
            </div>`).join('')}
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>서바이벌 윷놀이</b><span>SURVIVAL YUT · ${modeLabel}</span></div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      <div class="setup-box">
        <div class="setup-k">참여 인원</div>
        <div class="seg seg-3">
          ${SEAT_COUNTS.map((n) => `
            <button type="button" data-seats="${n}" class="${S.seatCount === n ? 'is-active gold' : ''}">
              ${n}인${S.mode === 'ai' ? ` (AI ${n - 1})` : ''}
            </button>`).join('')}
        </div>

        <div class="setup-k">인당 말 개수</div>
        <div class="seg">
          ${TOKEN_COUNTS.map((n) => `
            <button type="button" data-tokens="${n}" class="${S.tokensPerPlayer === n ? 'is-active gold' : ''}">
              ${n}개 (빠른 승부)
            </button>`).join('')}
        </div>

        ${S.mode === 'ai' ? `
          <div class="setup-k">AI 성향</div>
          <div class="seg seg-3">
            ${PERSONAS.map((p) => `
              <button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">
                ${p.icon} ${esc(p.name)}
              </button>`).join('')}
          </div>` : localInputs}

        <div class="setup-k">매 턴 제한시간</div>
        <div class="seg">
          ${TIMER_OPTIONS.map((t) => `
            <button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">
              ${t === 0 ? '무제한' : `${t}초`}
            </button>`).join('')}
        </div>

        <div class="setup-note">
          윷을 던져 말 <b>${S.tokensPerPlayer}개를 모두 완주</b>시키면 승리합니다.
          상대 말을 <b>잡으면 +1회 보너스</b>, 내 말끼리 <b>업기</b>와 모서리 <b>지름길</b>을 활용해 역전하세요!
        </div>

        <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">게임 시작</button>
      </div>
    </div>`;
  }

  function renderBoardSvg(canSelectPiece, activeSeat, activeStep) {
    // 보드 위 말 그룹화
    const byNode = {};
    S.participants.forEach((p) => {
      (S.pieces[p.seat] || []).forEach((pos, idx) => {
        if (pos === BASE || pos === GOAL) return;
        if (!byNode[pos]) byNode[pos] = [];
        byNode[pos].push({ seat: p.seat, idx });
      });
    });

    const movableSet = new Set(canSelectPiece && activeStep ? movablePieceIndices(activeSeat, activeStep.steps) : []);
    const destHighlight = new Set();
    if (canSelectPiece && activeStep) {
      movableSet.forEach((pIdx) => {
        const d = calcDestination(S.pieces[activeSeat][pIdx], activeStep.steps);
        if (d !== BASE && d !== GOAL) destHighlight.add(d);
      });
    }

    const nodesHtml = Object.entries(NODES).map(([idStr, n]) => {
      const id = Number(idStr);
      const r = n.corner ? 15 : 10.5;
      const isDest = destHighlight.has(id);
      const here = byNode[id] || [];
      const firstMine = here.find((h) => h.seat === activeSeat && movableSet.has(h.idx));
      let tokenSvg = '';
      if (here.length) {
        const top = here[0];
        const m = SEAT_META[top.seat];
        const count = here.length;
        tokenSvg = `
          <g class="yt-tok ${firstMine ? 'is-pickable' : ''}" ${firstMine ? `data-pick-piece="${firstMine.idx}"` : ''}>
            <circle cx="${n.x}" cy="${n.y}" r="${n.corner ? 14 : 12.5}" fill="${m.color}" stroke="#10121a" stroke-width="2.2"/>
            <text x="${n.x}" y="${n.y + 4}" text-anchor="middle" font-size="11" font-weight="900" fill="#10121a">${count > 1 ? `${m.sym}${count}` : m.sym}</text>
          </g>`;
      }
      return `
        <g>
          <circle cx="${n.x}" cy="${n.y}" r="${r}" class="yt-node ${n.corner ? 'is-corner' : ''} ${isDest ? 'is-dest' : ''}"/>
          ${n.label && !here.length ? `<text x="${n.x}" y="${n.y + 3}" text-anchor="middle" class="yt-nlbl">${n.label}</text>` : ''}
          ${tokenSvg}
        </g>`;
    }).join('');

    return `<svg class="yt-svg" viewBox="0 0 320 320" role="img" aria-label="윷놀이 보드">
      <rect x="40" y="40" width="240" height="240" rx="14" fill="none" stroke="rgba(217,182,95,0.28)" stroke-width="3"/>
      <line x1="40" y1="40" x2="280" y2="280" stroke="rgba(217,182,95,0.22)" stroke-width="2.5" stroke-dasharray="6 5"/>
      <line x1="280" y1="40" x2="40" y2="280" stroke="rgba(217,182,95,0.22)" stroke-width="2.5" stroke-dasharray="6 5"/>
      ${nodesHtml}
    </svg>`;
  }

  function renderPlay() {
    const cur = currentP();
    const isEnd = S.phase === 'end';
    const locked = isOnline && !isHost && actSync.isLocked();
    const myTurn = !isEnd && (S.mode === 'local' ? true : cur.seat === mySeat) && !cur.isBot && !locked;
    const canThrow = myTurn && S.throwsLeft > 0;
    const canMove = myTurn && S.throwsLeft === 0 && S.pendingSteps.length > 0;
    const activeStep = S.pendingSteps[S.selectedStepIdx] || S.pendingSteps[0] || null;
    const movable = canMove && activeStep ? movablePieceIndices(cur.seat, activeStep.steps) : [];
    const stake = isOnline ? Math.max(0, Number(room.meta && room.meta.stake) || 0) : 0;
    const winP = S.winner ? pOf(S.winner) : null;

    let statusTxt = '';
    if (isEnd) statusTxt = `${winP.name} 완주 승리!`;
    else if (cur.isBot) statusTxt = `${cur.name}가 윷을 던지고 있습니다…`;
    else if (canThrow) statusTxt = `${S.mode === 'local' ? `${cur.name} 차례` : '내 차례'} — 윷을 던지세요! (${S.throwsLeft}회 남음)`;
    else if (canMove) statusTxt = `이동할 말을 선택하세요 (${activeStep ? `${activeStep.name} ${activeStep.steps > 0 ? `+${activeStep.steps}` : activeStep.steps}칸` : ''})`;
    else statusTxt = `${cur.name}의 차례를 기다리는 중…`;

    const sticksHtml = S.lastRoll
      ? `<div class="yt-roll">
          <div class="yt-sticks">
            ${S.lastRoll.sticks.map((v) => `<span class="yt-stick ${v === 2 ? 'is-back' : (v === 1 ? 'is-flat' : 'is-round')}">${v === 2 ? '◀' : (v === 1 ? '✕' : '')}</span>`).join('')}
          </div>
          <div class="yt-roll-name"><b>${esc(S.lastRoll.name)}</b><span>${S.lastRoll.steps > 0 ? `+${S.lastRoll.steps}칸` : '뒤로 1칸'}</span></div>
        </div>`
      : `<div class="yt-roll is-idle"><span class="dim">윷을 던져 경기를 시작하세요</span></div>`;

    const moveControlsHtml = canMove
      ? `<div class="yt-move-panel">
          ${S.pendingSteps.length > 1 ? `<div class="yt-step-chips">
            ${S.pendingSteps.map((st, idx) => `<button type="button" class="yt-step-chip ${idx === S.selectedStepIdx ? 'is-active' : ''}" data-step-idx="${idx}">${esc(st.name)}</button>`).join('')}
          </div>` : ''}
          <div class="yt-piece-btns">
            ${movable.map((pIdx) => {
              const from = S.pieces[cur.seat][pIdx];
              const dest = calcDestination(from, activeStep.steps);
              const fromLbl = from === BASE ? '새 말 출발' : `${from}번 말`;
              const destLbl = dest === GOAL ? '🏁 완주!' : `${dest}번 칸`;
              return `<button type="button" class="btn btn-gold btn-sm" data-pick-piece="${pIdx}">${fromLbl} → ${destLbl}</button>`;
            }).join('')}
          </div>
        </div>`
      : '';

    const endPanel = isEnd
      ? `<div class="result-card qt-res">
          <div class="rc-kicker">${S.winner === mySeat || S.mode === 'local' ? 'VICTORY' : 'DEFEAT'}</div>
          <h2 class="rc-title">${esc(winP.name)} 완주 우승!</h2>
          <p class="rc-sub">${S.participants.length}인 · 말 ${S.tokensPerPlayer}개${isOnline && stake > 0 ? (S.hasBots ? ' · AI 봇 포함(친선 0P)' : ` · 승자 승리 보상 참가 포인트 ${stake}P`) : ''}</p>
          <div class="rc-btns">
            ${isOnline
              ? (isHost
                ? `<button class="btn btn-gold" data-act="rematch" type="button">한 판 더</button>
                   <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
                : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
              : `<button class="btn btn-gold" data-act="rematch" type="button">한 판 더</button>
                 <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
                 <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
          </div>
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="나가기">${icons.back}</button>
        <div class="ghead-title">
          <b>서바이벌 윷놀이</b>
          <span>${S.participants.length}인 · 말 ${S.tokensPerPlayer}개 완주${isOnline ? (S.hasBots ? ' · AI 채움' : ` · ${stake > 0 ? `${stake}P` : '친선'}`) : ''}</span>
        </div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner()}
      ${isEnd ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', detail: canThrow ? `윷을 던지세요 (${S.throwsLeft}회 남음)` : '이동할 말을 선택하세요' }
        : { state: 'opp', detail: `${cur.name}님 차례입니다…` })}

      <div class="qt-roster cols-${S.participants.length}">
        ${S.participants.map((p, idx) => {
          const active = !isEnd && idx === S.turnIdx;
          const done = (S.pieces[p.seat] || []).filter((x) => x === GOAL).length;
          const m = SEAT_META[p.seat];
          return `<div class="qt-p ${m.cls.replace('yt-', 'qt-')} ${active ? 'is-turn' : ''} ${isEnd && S.winner === p.seat ? 'is-won' : ''}">
            <span class="qt-p-sym">${m.sym}</span>
            <span class="qt-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
            <span class="qt-p-sub">${done}/${S.tokensPerPlayer} 완주</span>
          </div>`;
        }).join('')}
      </div>

      <div class="qt-status ${myTurn ? 'is-my-turn' : ''} ${isEnd ? 'is-end' : ''}">
        <span class="qt-st-txt">${esc(statusTxt)}</span>
        <span class="qt-st-meta">
          <span class="turn-timer" data-turn-timer style="${S.timerSec && !isEnd ? '' : 'display:none'}">${S.timerSec ? `${S.timerSec}s` : ''}</span>
        </span>
      </div>

      <div class="yt-board-wrap">
        ${renderBoardSvg(canMove, cur.seat, activeStep)}
      </div>

      ${sticksHtml}

      ${canThrow ? `<button class="btn btn-gold btn-block btn-lg yt-throw-btn" data-act="throw" type="button">🥢 윷 던지기</button>` : ''}
      ${moveControlsHtml}
      ${endPanel}

      ${S.log.length ? `<div class="qt-log">${S.log.slice(-3).reverse().map((l) => `<span>${esc(l)}</span>`).join('')}</div>` : ''}
    </div>`;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'setup') renderSetup();
    else renderPlay();
  }

  /* ---------- 이벤트 ---------- */
  function onClick(e) {
    if (dead) return;
    const stepBtn = e.target.closest('[data-step-idx]');
    if (stepBtn) {
      sfx.tap();
      S.selectedStepIdx = Number(stepBtn.dataset.stepIdx) || 0;
      paint();
      return;
    }

    const pickEl = e.target.closest('[data-pick-piece]');
    if (pickEl && S.phase === 'play') {
      const pIdx = Number(pickEl.dataset.pickPiece);
      const cur = currentP();
      if (isOnline && !isHost) {
        if (cur.seat !== mySeat || actSync.isLocked()) return;
        const seq = actSync.nextSeq();
        sfx.tap();
        sendAction({ t: 'move', d: { pieceIdx: pIdx, stepIdx: S.selectedStepIdx }, seq });
        paint();
        return;
      }
      if (cur.isBot) return;
      doMove(cur.seat, pIdx, S.selectedStepIdx);
      return;
    }

    const seatBtn = e.target.closest('[data-seats]');
    if (seatBtn) { sfx.tap(); S.seatCount = Number(seatBtn.dataset.seats) || 2; setMatchPrefs('yut', { seats: S.seatCount }); paint(); return; }
    const tokBtn = e.target.closest('[data-tokens]');
    if (tokBtn) { sfx.tap(); S.tokensPerPlayer = Number(tokBtn.dataset.tokens) || 2; setMatchPrefs('yut', { tokens: S.tokensPerPlayer }); paint(); return; }
    const pBtn = e.target.closest('[data-persona]');
    if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.persona; setPref('lastPersona', S.persona); paint(); return; }
    const tBtn = e.target.closest('[data-timer]');
    if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.timer) || 0; setMatchPrefs('yut', { timer: S.timerSec }); paint(); return; }

    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'rules') { sfx.tap(); openRules('yut'); return; }
    if (act === 'back') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'setup') { sfx.tap(); clearAiTimer(); turnTimer.stop(); S.phase = 'setup'; paint(); return; }
    if (act === 'throw') {
      const cur = currentP();
      if (isOnline && !isHost) {
        if (cur.seat !== mySeat || S.throwsLeft <= 0 || actSync.isLocked()) return;
        // 낙관적 잠금으로 연타 시 윷 던지기 2회 소모 방지
        S.throwsLeft = Math.max(0, S.throwsLeft - 1);
        const seq = actSync.nextSeq();
        sfx.tap();
        sendAction({ t: 'throw', seq });
        paint();
        return;
      }
      if (cur.isBot) return;
      doThrow(cur.seat);
      return;
    }
    if (act === 'start' || act === 'rematch') {
      if (S.mode === 'local' && S.phase === 'setup') {
        root.querySelectorAll('[data-lname]').forEach((inp) => {
          const st = inp.dataset.lname;
          const v = (inp.value || '').trim();
          if (st && v) S.localNames[st] = v;
        });
      }
      startMatch();
    }
  }

  root.addEventListener('click', onClick);

  /* ---------- 온라인 동기화 ---------- */
  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushSnap(true); return; }
        if (act.t === 'throw' && act.seat) { doThrow(act.seat); pushSnap(true); }
        else if (act.t === 'move' && act.d && act.seat) { doMove(act.seat, Number(act.d.pieceIdx), Number(act.d.stepIdx) || 0); pushSnap(true); }
      }));
      startMatch();
    } else {
      renderConnecting(root, '서바이벌 윷놀이 연결 중', '호스트의 윷판을 받아오고 있습니다');
      unsubs.push(room.onSnapshot((snap) => {
        if (dead || !snap || snap.gameId !== 'yut') return;
        const { apply, rejected } = actSync.onSnapshot(snap);
        if (!apply) return;
        const wasEnd = S.phase === 'end';
        S.remoteSnap = snap;
        S.phase = snap.phase || 'play';
        S.tokensPerPlayer = snap.tokensPerPlayer || 2;
        S.participants = Array.isArray(snap.participants) ? snap.participants : [];
        S.hasBots = !!snap.hasBots;
        S.pieces = snap.pieces || {};
        S.turnIdx = snap.turnIdx || 0;
        S.throwsLeft = snap.throwsLeft || 0;
        S.pendingSteps = Array.isArray(snap.pendingSteps) ? snap.pendingSteps : [];
        S.selectedStepIdx = Math.min(S.selectedStepIdx, Math.max(0, S.pendingSteps.length - 1));
        S.lastRoll = snap.lastRoll || null;
        S.winner = snap.winner || '';
        S.log = Array.isArray(snap.log) ? snap.log : [];
        S.timerSec = snap.timerSec || 0;
        if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
        if (rejected) {
          sfx.error();
          toast(rejected.reason || '지금은 실행할 수 없습니다 — 화면이 갱신되었습니다', 2200);
        }
        paint();
        if (S.phase === 'end' && !wasEnd && S.winner) {
          if (S.winner === mySeat) sfx.win();
          else sfx.lose();
          recordMultiOnlineMatchOnce(S, {
            gameId: 'yut',
            winner: S.winner,
            mySeat,
            participants: S.participants,
            hasBots: S.hasBots,
            code: room.code,
          });
        }
      }));
      sendAction({ t: 'sync' });
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      clearAiTimer();
      turnTimer.destroy();
      window.removeEventListener('ma:modal', onModal);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
