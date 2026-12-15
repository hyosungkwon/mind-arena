/* ==========================================================================
   games/gradation.js — 그라데이션 (GRADATION · 1:1 숫자 심리전)
   · 통 7개: 검정 · 회색 · 밝은 · 흰 · 밝은 · 회색 · 검정 (양 끝이 어둡고 가운데가 밝다)
   · 0~9 큐브 각 2개 · 통마다 1개, 왼쪽→오른쪽 오름차순, 합 30 이하
   · 매 라운드 선이 통 1개 → 후가 통 1개. 상대에게는 통의 색만 보인다
   · 큰 숫자가 이기면 1점, 이긴 사람이 다음 선. 7라운드 뒤 점수가 높으면 승리
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const BOX_COLORS = ['black', 'gray', 'light', 'white', 'light', 'gray', 'black'];
const COLOR_KO = { black: '검정', gray: '회색', light: '밝은', white: '흰색' };
const COLOR_RANGE = {
  black: [[0, 3], [6, 9]],
  gray: [[0, 4], [5, 9]],
  light: [[1, 5], [4, 8]],
  white: [[2, 6], [2, 6]],
};
const SUM_CAP = 30;
const ROUNDS = 7;
const MAX_REMATCH = 5;
const PLACE_SECONDS = [0, 60, 120, 180];
const TIMER_OPTIONS = [0, 20, 30, 45];

/* 합 30 강한 배치 (AI·자동 배치용) */
const TEMPLATES = [
  [0, 0, 1, 3, 8, 9, 9],
  [1, 1, 2, 2, 7, 8, 9],
  [0, 1, 1, 3, 8, 8, 9],
  [0, 1, 2, 3, 7, 8, 9],
  [0, 0, 2, 4, 7, 8, 9],
  [0, 2, 2, 3, 6, 8, 9],
  [1, 2, 3, 4, 5, 7, 8],
];

function sumOf(arr) {
  return arr.reduce((a, b) => a + b, 0);
}

function validPlacement(arr) {
  if (!Array.isArray(arr) || arr.length !== 7) return false;
  const s = [...arr].sort((a, b) => a - b);
  if (sumOf(s) > SUM_CAP) return false;
  const count = {};
  for (const raw of s) {
    const v = Number(raw);
    if (!Number.isInteger(v) || v < 0 || v > 9) return false;
    count[v] = (count[v] || 0) + 1;
    if (count[v] > 2) return false;
  }
  return true;
}

export function mountGradation(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('gradation');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    picks: [],                       // 내가 고른 큐브 (정렬 전)
    placement: { A: null, B: null },  // 오름차순 7개
    taken: { A: [], B: [] },          // 낸 통 인덱스
    round: 1,
    scores: { A: 0, B: 0 },
    leader: 'A',
    phase: 'place',                  // place | lead | follow | reveal | round-end | match-end
    viewer: 'A',
    leadBox: null,                   // 이번 라운드 선이 낸 인덱스
    followBox: null,
    lastResult: null,
    history: [],
    busy: false,
    thinking: false,
    finalWinner: null,
    matchNo: 1,
    pendingRedeploy: false,
    othersPick: null,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);
  const sortedPicks = () => [...S.picks].sort((a, b) => a - b);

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

  function canPickNow(viewer) {
    if (S.busy || S.thinking || S.screen !== 'play') return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.phase === 'lead') return viewer === S.leader;
    if (S.phase === 'follow') return viewer === other(S.leader);
    return false;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return canPickNow(S.viewer);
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
    if (S.phase === 'reveal') return '결과 확인';
    if (S.thinking) return '상대 사고 중';
    if (canPickNow(S.viewer)) return '통 선택';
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
    if (dead || !canPickNow(S.viewer)) { syncTimer(); return; }
    const p = S.viewer;
    const idx = firstFree(p);
    if (idx == null) return;
    toast('시간 초과 · 자동 제출', 2200);
    playBox(p, idx);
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
  function newMatch() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('gradation', { timer: S.timerSec, botLevel: S.botLevel });
    if (S.mode === 'ai') { setPref('lastPersona', S.persona); setPref('lastBotLevel', S.botLevel); }

    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };
    S.placement = { A: null, B: null };
    S.taken = { A: [], B: [] };
    S.round = 1;
    S.scores = { A: 0, B: 0 };
    S.history = [];
    S.lastResult = null;
    S.finalWinner = null;
    S.matchNo = 1;
    S.pendingRedeploy = false;
    S.leadBox = null;
    S.followBox = null;
    S.picks = [];
    S.screen = 'play';
    S.phase = 'place';
    S.busy = false;
    S.thinking = false;
    S.leader = Math.random() < 0.5 ? 'A' : 'B';
    S.viewer = online ? seat : 'A';

    if (S.mode === 'local') {
      S.busy = true;
      paint();
      localPlaceStart('A');
      return;
    }
    if (S.mode === 'ai') {
      // AI 배치는 나중에(플레이어 제출 시) 확정
    }
    paint();
  }

  async function localPlaceStart(p) {
    await showCurtain({
      name: nameOf(p),
      tag: 'SECRET PLACEMENT',
      text: '통 7개에 숫자 큐브를 하나씩 넣습니다.<br>왼쪽에서 오른쪽으로 <b>커지기만</b> 하고, <b>합은 30 이하</b>.',
      hint: '화면을 터치해 배치하세요',
    });
    if (dead) return;
    S.viewer = p;
    S.picks = [];
    S.busy = false;
    paint();
  }

  /* ======================================================================
     배치
     ====================================================================== */
  function toggleCube(v) {
    if (!canPlaceNow()) return;
    const used = S.picks.filter((x) => x === v).length;
    if (used >= 2) return;
    if (S.picks.length >= 7) return;
    if (sumOf(S.picks) + v > SUM_CAP) {
      toast(`합이 ${SUM_CAP}을 넘습니다`, 1600);
      return;
    }
    S.picks.push(v);
    sfx.tap();
    paint();
  }

  function removeCube(i) {
    if (!canPlaceNow()) return;
    const sorted = sortedPicks();
    const v = sorted[i];
    const idx = S.picks.indexOf(v);
    if (idx >= 0) S.picks.splice(idx, 1);
    sfx.tap();
    paint();
  }

  function autoPlace() {
    if (!canPlaceNow()) return;
    const t = TEMPLATES[Math.floor(Math.random() * TEMPLATES.length)];
    S.picks = [...t];
    sfx.tap();
    paint();
  }

  function canPlaceNow() {
    if (dead || S.screen !== 'play' || S.phase !== 'place') return false;
    if (S.busy) return false;
    if (online && !isHost) return S.seat === S.viewer && !actSync.isLocked();
    return true;
  }

  function submitPlacement() {
    if (!canPlaceNow()) return;
    const arr = sortedPicks();
    if (arr.length !== 7) { toast('큐브 7개를 모두 넣어 주세요', 1800); return; }
    if (sumOf(arr) > SUM_CAP) { toast(`합이 ${SUM_CAP}을 넘습니다`, 1800); return; }
    if (online && !isHost) {
      const seq = actSync.nextSeq();
      S.placement.B = arr;
      S.phase = 'wait';
      sendAction({ t: 'place', arr, seq });
      paint(false);
      return;
    }
    const p = S.mode === 'local' ? S.viewer : 'A';
    S.placement[p] = arr;
    S.picks = [];

    if (S.mode === 'local') {
      if (p === 'A') {
        S.viewer = 'B';
        S.busy = true;
        paint();
        localPlaceStart('B');
      } else {
        startRounds();
      }
      return;
    }
    if (S.mode === 'ai') {
      S.placement.B = aiPlacement();
      startRounds();
      return;
    }
    // online host
    if (S.placement.B) startRounds();
    else { S.phase = 'wait'; paint(); }
  }

  function aiPlacement() {
    let t = TEMPLATES[Math.floor(Math.random() * TEMPLATES.length)];
    if (S.persona === 'aggressive') t = [0, 0, 1, 2, 8, 9, 9];
    if (S.persona === 'bluffer') t = [0, 1, 2, 3, 6, 8, 10].map((v) => Math.min(9, v));
    return [...t].sort((a, b) => a - b);
  }

  /* ======================================================================
     라운드
     ====================================================================== */
  function startRounds() {
    S.phase = 'lead';
    S.round = 1;
    S.scores = { A: 0, B: 0 };
    S.taken = { A: [], B: [] };
    S.history = [];
    S.pendingRedeploy = false;
    S.busy = false;
    S.leadBox = null;
    S.followBox = null;
    S.viewer = online ? seat : (S.mode === 'local' ? S.leader : 'A');
    paint();
    if (S.mode === 'local') localLeadStart();
    if (S.mode === 'ai' && S.leader === 'B') aiLead();
  }

  async function localLeadStart() {
    S.busy = true;
    paint();
    await showCurtain({
      name: nameOf(S.leader),
      tag: `ROUND ${S.round} · 선`,
      text: '통 1개를 고르세요. 상대에게는 <b>색만</b> 보입니다.',
      hint: '화면을 터치해 통을 내세요',
    });
    if (dead) return;
    S.viewer = S.leader;
    S.busy = false;
    paint();
  }

  function firstFree(p) {
    for (let i = 0; i < 7; i += 1) {
      if (!S.taken[p].includes(i)) return i;
    }
    return null;
  }

  function playBox(p, idx) {
    if (dead) return false;
    if (!canPickNow(p)) return false;
    if (S.taken[p].includes(idx)) return false;
    if (online && !isHost) {
      if (p !== seat || actSync.isLocked()) return false;
      const seq = actSync.nextSeq();
      S.taken[p] = [...S.taken[p], idx];
      if (p === S.leader) {
        S.leadBox = idx;
        S.phase = 'follow';
      } else {
        S.followBox = idx;
      }
      sfx.place();
      sendAction({ t: 'box', idx, seq });
      paint(false);
      return true;
    }
    S.taken[p] = [...S.taken[p], idx];
    if (p === S.leader) {
      S.leadBox = idx;
      S.phase = 'follow';
      S.followBox = null;
      sfx.place();
      paint();
      if (S.mode === 'ai' && other(p) === 'B') aiFollow();
      else if (S.mode === 'local') localFollowStart();
      return true;
    }
    S.followBox = idx;
    resolveRound();
    return true;
  }

  async function localFollowStart() {
    S.busy = true;
    const f = other(S.leader);
    S.viewer = f;
    paint();
    await showCurtain({
      name: nameOf(f),
      tag: `ROUND ${S.round} · 후`,
      text: `상대가 낸 통은 <b>${COLOR_KO[BOX_COLORS[S.leadBox]]}</b>입니다.<br>내 통 1개로 받으세요.`,
      hint: '화면을 터치해 통을 내세요',
    });
    if (dead) return;
    S.busy = false;
    paint();
  }

  async function resolveRound() {
    const l = S.leader;
    const f = other(l);
    const lv = S.placement[l][S.leadBox];
    const fv = S.placement[f][S.followBox];
    const winner = lv > fv ? l : fv > lv ? f : 'D';
    if (winner !== 'D') S.scores[winner] += 1;
    S.lastResult = {
      winner,
      leader: l,
      leadColor: BOX_COLORS[S.leadBox],
      followColor: BOX_COLORS[S.followBox],
      lv, fv,
      aBox: l === 'A' ? S.leadBox : S.followBox,
      bBox: l === 'A' ? S.followBox : S.leadBox,
      aVal: l === 'A' ? lv : fv,
      bVal: l === 'B' ? lv : fv,
    };
    S.history.push({ round: S.round, ...S.lastResult });
    S.phase = 'reveal';
    S.viewer = online ? seat : (S.mode === 'local' ? f : 'A');
    paint();
    if (winner === 'D') sfx.draw();
    else if (S.mode === 'ai') (winner === 'A' ? sfx.point() : sfx.lose());
    else sfx.point();
    await sleep(1050);
    if (dead) return;
    S.phase = 'round-end';
    if (winner !== 'D') S.leader = winner;
    evaluate();
    paint();
    if (S.mode === 'ai' && !S.pendingRedeploy && S.phase !== 'match-end') {
      window.setTimeout(() => {
        if (!dead && S.phase === 'round-end') nextRound();
      }, 1900);
    }
  }

  function evaluate() {
    if (S.round >= ROUNDS) {
      if (S.scores.A === S.scores.B) {
        if (S.matchNo >= MAX_REMATCH) {
          S.phase = 'match-end';
        } else {
          S.pendingRedeploy = true;
        }
      } else {
        S.phase = 'match-end';
      }
    }
  }

  function nextRound() {
    if (S.phase === 'match-end') return;
    if (S.pendingRedeploy) {
      reDeploy();
      return;
    }
    S.round += 1;
    S.phase = 'lead';
    S.leadBox = null;
    S.followBox = null;
    S.lastResult = null;
    S.viewer = online ? seat : (S.mode === 'local' ? S.leader : 'A');
    paint();
    if (S.mode === 'local') localLeadStart();
    if (S.mode === 'ai' && S.leader === 'B') aiLead();
  }

  function reDeploy() {
    S.matchNo += 1;
    S.pendingRedeploy = false;
    S.round = 1;
    S.scores = { A: 0, B: 0 };
    S.taken = { A: [], B: [] };
    S.history = [];
    S.lastResult = null;
    S.leadBox = null;
    S.followBox = null;
    S.placement = { A: null, B: null };
    S.phase = 'place';
    S.picks = [];
    S.viewer = online ? seat : 'A';
    toast('동점 — 새로 배치하고 다시 겨룹니다', 2400);
    paint();
    if (S.mode === 'local') { S.busy = true; paint(); localPlaceStart('A'); }
    if (S.mode === 'ai') S.placement.B = aiPlacement();
  }

  function endMatch() {
    if (S.screen === 'result') return;
    clearTimers();
    S.screen = 'result';
    const w = S.scores.A > S.scores.B ? 'A' : S.scores.B > S.scores.A ? 'B' : 'draw';
    S.finalWinner = w;
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'gradation',
        winner: w,
        scoreA: S.scores.A,
        scoreB: S.scores.B,
        names: { ...S.names },
        extra: { rounds: ROUNDS, matchNo: S.matchNo },
      });
    } else {
      addMatch({
        gameId: 'gradation',
        mode: S.mode,
        winner: w,
        scoreA: S.scores.A,
        scoreB: S.scores.B,
        names: { ...S.names },
        meta: { persona: S.persona, personaName: persona().name, matchNo: S.matchNo },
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
  function aiOppEstimate(color) {
    // 상대(AI 기준)가 그 색으로 이미 낸 숫자를 보고 남은 통의 범위를 좁힌다
    const revealed = [];
    (S.history || []).forEach((h) => {
      const c = h.leader === 'A' ? h.leadColor : h.followColor;
      const v = h.leader === 'A' ? h.lv : h.fv;
      if (c === color) revealed.push(v);
    });
    const ranges = COLOR_RANGE[color] || [[0, 9]];
    if (ranges.length === 1) return (ranges[0][0] + ranges[0][1]) / 2;
    const [loR, hiR] = ranges;
    if (!revealed.length) return (loR[0] + hiR[1]) / 2;
    const seenLow = revealed.some((v) => v <= (loR[0] + loR[1]) / 2);
    const seenHigh = revealed.some((v) => v >= (hiR[0] + hiR[1]) / 2);
    if (seenLow && !seenHigh) return (hiR[0] + hiR[1]) / 2;
    if (seenHigh && !seenLow) return (loR[0] + loR[1]) / 2;
    return (loR[0] + hiR[1]) / 2;
  }

  function freeBoxes(p) {
    const out = [];
    for (let i = 0; i < 7; i += 1) if (!S.taken[p].includes(i)) out.push(i);
    return out;
  }

  /* 기존 휴리스틱 선택(pick)을 최선 후보로, 난이도 계층이 잡음·실수율만 얹는다 */
  function aiWrap(free, pick) {
    if (free.length < 2) return pick;
    const out = botPick(free, (i) => (i === pick ? 10 : 1), { level: S.botLevel, persona: S.persona });
    return out == null ? pick : out;
  }

  async function aiLead() {
    if (dead || S.phase !== 'lead') return;
    S.thinking = true;
    paint();
    await wait(700 + Math.random() * 600);
    if (dead || S.phase !== 'lead') return;
    S.thinking = false;
    const free = freeBoxes('B');
    const vals = free.map((i) => S.placement.B[i]);
    const left = ROUNDS - S.round + 1;
    const need = Math.max(0, Math.ceil((S.scores.A - S.scores.B + 1) / 2));
    let pick;
    const rnd = Math.random();
    if (S.persona === 'bluffer' && rnd < 0.25) {
      pick = free[Math.floor(Math.random() * free.length)];
    } else if (left <= 3 && Math.max(...vals) >= 8) {
      pick = free[vals.indexOf(Math.max(...vals))];
    } else if (need > 0 && left <= 4 && Math.max(...vals) >= 7) {
      pick = free[vals.indexOf(Math.max(...vals))];
    } else {
      const min = Math.min(...vals);
      pick = free[vals.indexOf(min)];
    }
    pick = aiWrap(free, pick);
    S.taken.B = [...S.taken.B, pick];
    S.leadBox = pick;
    S.phase = 'follow';
    S.followBox = null;
    sfx.place();
    paint();
  }

  async function aiFollow() {
    if (dead || S.phase !== 'follow') return;
    S.thinking = true;
    paint();
    await wait(700 + Math.random() * 620);
    if (dead || S.phase !== 'follow') return;
    S.thinking = false;
    const free = freeBoxes('B');
    if (!free.length) return;
    const color = BOX_COLORS[S.leadBox];
    const est = aiOppEstimate(color);
    const vals = free.map((i) => S.placement.B[i]);
    const needWin = S.scores.A >= S.scores.B;
    const left = ROUNDS - S.round + 1;
    let pick;
    // 이길 수 있는 가장 작은 통
    let best = null;
    free.forEach((i) => {
      const v = S.placement.B[i];
      if (v > est && (best == null || v < S.placement.B[best])) best = i;
    });
    if (best != null && (needWin || left <= 3 || Math.random() < 0.7)) {
      pick = best;
    } else {
      const min = Math.min(...vals);
      pick = free[vals.indexOf(min)];
    }
    pick = aiWrap(free, pick);
    S.taken.B = [...S.taken.B, pick];
    S.followBox = pick;
    resolveRound();
  }

  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    const guestPhase = (S.phase === 'place' || S.phase === 'wait')
      ? (S.placement.B ? 'wait' : 'place')
      : S.phase;
    return {
      gameId: 'gradation',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      scores: { ...S.scores },
      leader: S.leader,
      phase: guestPhase,
      myPlacement: S.placement.B,
      myTaken: S.taken.B.slice(),
      oppTaken: S.taken.A.slice(),
      oppPlacement: (S.phase === 'match-end' || S.screen === 'result') ? S.placement.A : null,
      leadBox: S.leadBox,
      followBox: S.followBox,
      lastResult: S.lastResult,
      history: S.history.slice(),
      names: { ...S.names },
      thinking: !!S.thinking,
      busy: !!S.busy,
      matchNo: S.matchNo,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'gradation') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const picks = S.picks;
    Object.assign(S, snap);
    S.picks = (snap.phase === 'place' ? picks : []);
    S.placement = {
      A: snap.oppPlacement ? [...snap.oppPlacement] : null,
      B: snap.myPlacement ? [...snap.myPlacement] : null,
    };
    S.taken = {
      A: Array.isArray(snap.oppTaken) ? snap.oppTaken.slice() : [],
      B: Array.isArray(snap.myTaken) ? snap.myTaken.slice() : [],
    };
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    if (snap.phase === 'wait' && snap.myPlacement) S.phase = 'wait';
    else if (snap.phase === 'place' && !snap.myPlacement) S.phase = 'place';
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'gradation',
        winner: snap.finalWinner,
        scoreA: snap.scores.A,
        scoreB: snap.scores.B,
        names: snap.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 선택할 수 없습니다 — 화면이 갱신되었습니다', 2200);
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

  function head(sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">GRADATION</div>
        <h1>그라데이션${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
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
      ['배치', '큐브 7개 · 오름차순 · 합 30 이하'],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head(`7통 · ${ROUNDS}라운드`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>색만 보이는 숫자 대결</h2>
          <p>통 7개에 숫자를 숨기고 하나씩 냅니다.<br>상대에게 보이는 것은 <b>통의 색</b>뿐입니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <div class="setup-note" style="margin-bottom:14px">
          <b>배치 규칙</b> 0~9 큐브(각 2개) 중 7개를 골라 <b>오름차순</b>으로 넣고 <b>합 30 이하</b>.<br>
          <b>통 색</b> 검정·회색·밝은·흰·밝은·회색·검정 — 양 끝이 어둡고 가운데가 밝습니다.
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
    return `
      <div class="ms-quick-note">지난 설정 — <b>${matchPrefs('gradation').timer > 0 ? `${matchPrefs('gradation').timer}초` : '무제한'}</b></div>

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

      <div class="setup-block ${local ? 'hide' : ''}">
        <div class="lbl">AI 난이도</div>
        <div class="seg">
          ${BOT_LEVELS.map((l) => `<button type="button" data-botlevel="${l.id}" class="${S.botLevel === l.id ? 'is-active gold' : ''}" title="${esc(l.desc)}">${l.icon} ${esc(l.label)}</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">매 턴 제한시간</div>
        <div class="seg seg-4">
          ${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 배치와 통 선택마다 커튼이 뜹니다.`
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
      title: '그라데이션 · 경기 설정',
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
          ctx.go('#/online?game=gradation');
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
      const lEl = e.target.closest('[data-botlevel]');
      if (lEl) {
        sfx.tap();
        S.botLevel = botLevelById(lEl.dataset.botlevel).id;
        setPref('lastBotLevel', S.botLevel);
        setMatchPrefs('gradation', { botLevel: S.botLevel });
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
      }
    });
    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      S.timerSec = Number(matchPrefs('gradation').timer) || 0;
      newMatch();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newMatch();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function placeAreaHTML() {
    const sorted = sortedPicks();
    const used = {};
    S.picks.forEach((v) => { used[v] = (used[v] || 0) + 1; });
    const sum = sumOf(S.picks);
    const ready = sorted.length === 7 && sum <= SUM_CAP;
    return `<div class="gd-place">
      <div class="gd-sec-head">
        <span>비밀 배치 · 오름차순 자동 정렬</span>
        <span>합 <b class="${sum > SUM_CAP ? 'over' : ''}">${sum}</b> / ${SUM_CAP}</span>
      </div>
      <div class="gd-boxes">
        ${BOX_COLORS.map((c, i) => {
          const v = sorted[i];
          return `<button class="gd-box c-${c} ${v == null ? 'is-empty' : ''}" type="button" data-rm="${i}" ${v == null ? 'disabled' : ''}>
            <span class="gd-box-n">${v == null ? '' : v}</span>
            <span class="gd-box-i">${i + 1}</span>
          </button>`;
        }).join('')}
      </div>
      <div class="gd-palette">
        ${Array.from({ length: 10 }).map((_, v) => {
          const n = used[v] || 0;
          const full = n >= 2;
          return `<button class="gd-cube ${full ? 'is-full' : ''}" type="button" data-cube="${v}" ${full ? 'disabled' : ''}>
            ${v}<i>${2 - n}</i>
          </button>`;
        }).join('')}
      </div>
      <div class="gd-place-actions">
        <button class="btn btn-ghost btn-sm" data-act="auto" type="button">자동 배치</button>
        <button class="btn btn-ghost btn-sm" data-act="clear" type="button">비우기</button>
        <button class="btn btn-gold" data-act="ready" type="button" ${ready ? '' : 'disabled'}>배치 확정</button>
      </div>
      <p class="seg-note">칸을 누르면 그 숫자를 뺄 수 있습니다. 배치는 상대에게 보이지 않습니다.</p>
    </div>`;
  }

  function myBoxesHTML(p) {
    const arr = S.placement[p];
    if (!arr) return '';
    const can = canPickNow(p) && S.phase !== 'place';
    return `<div class="gd-my-boxes">
      ${BOX_COLORS.map((c, i) => {
        const played = S.taken[p].includes(i);
        const active = !played && can;
        return `<button class="gd-box c-${c} ${played ? 'is-played' : ''} ${active ? 'is-pick' : ''}" type="button" data-box="${i}" ${active ? '' : 'disabled'}>
          <span class="gd-box-n">${arr[i]}</span>
          <span class="gd-box-i">${i + 1}</span>
          ${played ? '<span class="gd-box-x">사용</span>' : ''}
        </button>`;
      }).join('')}
    </div>`;
  }

  function playedValue(p, idx) {
    for (const h of S.history) {
      if (p === 'A' && h.aBox === idx) return h.aVal;
      if (p === 'B' && h.bBox === idx) return h.bVal;
    }
    return null;
  }

  function oppBoxesHTML(p) {
    return `<div class="gd-my-boxes opp">
      ${BOX_COLORS.map((c, i) => {
        const played = S.taken[p].includes(i);
        const val = played ? playedValue(p, i) : null;
        return `<div class="gd-box c-${c} ${played ? 'is-played' : ''} is-opp">
          <span class="gd-box-n">${played ? (val == null ? '?' : val) : '·'}</span>
          <span class="gd-box-i">${i + 1}</span>
        </div>`;
      }).join('')}
    </div>`;
  }

  function hintHTML() {
    if (S.phase === 'reveal') return `<div class="hint cyan"><span class="h-ico">✦</span><span>두 통을 공개하는 중…</span></div>`;
    if (S.phase === 'round-end' || S.phase === 'match-end') {
      const r = S.lastResult;
      if (!r) return '';
      const v = S.viewer;
      const res = r.winner === 'D' ? '무승부 — 두 통 모두 버려집니다'
        : r.winner === v ? '<b>라운드 승리</b> — 1점' : '<b>라운드 패배</b> — 상대가 1점';
      return `<div class="hint ${r.winner === 'D' ? '' : r.winner === v ? 'win' : 'lose'}">
        <span class="h-ico">${r.winner === 'D' ? '—' : r.winner === v ? '▲' : '▼'}</span>
        <span>${res}<br><span style="color:var(--ink-mute);font-size:12.5px">선 ${r.lv} · 후 ${r.fv}</span></span>
      </div>`;
    }
    if (S.phase === 'follow') {
      if (S.viewer === other(S.leader)) {
        return `<div class="hint gold"><span class="h-ico">${COLOR_KO[BOX_COLORS[S.leadBox]]}</span>
          <span>선이 낸 통은 <b>${COLOR_KO[BOX_COLORS[S.leadBox]]}</b>입니다. 색만 보고 내 통을 고르세요.</span></div>`;
      }
      return `<div class="hint"><span class="h-ico">…</span><span>상대가 통을 고르는 중입니다</span></div>`;
    }
    if (S.phase === 'lead') {
      if (S.viewer === S.leader) {
        return `<div class="hint gold"><span class="h-ico">선</span><span>통 1개를 고르세요. 상대에게는 <b>색만</b> 보입니다.</span></div>`;
      }
      return `<div class="hint"><span class="h-ico">…</span><span>상대(선)가 통을 고르는 중입니다</span></div>`;
    }
    return '';
  }

  function trackHTML() {
    const me = S.viewer;
    return `<div class="round-track">
      ${Array.from({ length: ROUNDS }).map((_, i) => {
        const h = S.history[i];
        let cls = 'rt-dot';
        if (h) cls += h.winner === 'D' ? ' is-draw' : h.winner === me ? ' is-win' : ' is-loss';
        else if (i === S.history.length && (S.phase === 'lead' || S.phase === 'follow')) cls += ' is-now';
        return `<span class="${cls}">${i + 1}</span>`;
      }).join('')}
    </div>`;
  }

  function renderGame() {
    const v = S.viewer;
    const placing = S.phase === 'place' || S.phase === 'wait';

    const tb = S.phase === 'place'
      ? turnBannerHTML({ state: 'mine', label: '비밀 배치', detail: '통 7개에 큐브를 배치하고 확정하세요' })
      : S.phase === 'wait'
        ? turnBannerHTML({ state: 'wait', label: '배치 완료', detail: '상대의 배치를 기다리는 중…' })
        : (S.phase === 'reveal' || S.phase === 'round-end' || S.phase === 'match-end')
          ? turnBannerHTML({ state: 'wait', label: '라운드 결과', detail: '결과를 확인하세요' })
          : canPickNow(v)
            ? turnBannerHTML({ state: 'mine', detail: S.phase === 'lead' ? '선공 · 낼 통 1개를 선택하세요' : '후공 · 대응할 통 1개를 선택하세요' })
            : turnBannerHTML({ state: 'opp', detail: `${nameOf(other(v))}님이 통을 고르는 중…` });

    shell(`
      ${head(S.matchNo > 1 ? `재대결 ${S.matchNo} · R${S.round}/${ROUNDS}` : `R${S.round}/${ROUNDS}`)}
      ${onlineBanner()}
      ${tb}
      ${timerHTML()}

      <div class="scoreboard">
        <div class="sb-player ${v === 'A' ? 'is-mine' : 'is-opp'}">
          <div class="sb-name">${esc(nameOf('A'))}${S.leader === 'A' && !placing ? '<span class="sb-leader">선</span>' : ''}</div>
          <div class="sb-score">${S.scores.A}</div>
        </div>
        <div class="sb-vs">:</div>
        <div class="sb-player right ${v === 'B' ? 'is-mine' : 'is-opp'}">
          <div class="sb-name">${esc(nameOf('B'))}${S.leader === 'B' && !placing ? '<span class="sb-leader">선</span>' : ''}</div>
          <div class="sb-score">${S.scores.B}</div>
        </div>
      </div>

      ${placing ? `
        ${S.phase === 'wait' ? `<div class="gd-wait">배치를 확정했습니다. 상대를 기다리는 중…</div>` : placeAreaHTML()}
      ` : `
        ${trackHTML()}
        <div class="gd-board">
          <div class="gd-row">
            <div class="gd-side">
              <span class="gd-lbl">${esc(nameOf(v))} · 내 통</span>
              ${myBoxesHTML(v)}
            </div>
          </div>
          <div class="gd-row">
            <div class="gd-side">
              <span class="gd-lbl">${esc(nameOf(other(v)))} · 상대 통 (색만)</span>
              ${oppBoxesHTML(other(v))}
            </div>
          </div>
        </div>
        ${hintHTML()}
        ${(S.phase === 'round-end' || S.phase === 'match-end') ? `<div class="rs-actions" style="margin-top:12px">
          <button class="btn btn-gold btn-block" data-act="next-round" type="button">
            ${S.phase === 'match-end' ? '경기 결과 보기' : S.pendingRedeploy ? '재대결 배치' : '다음 라운드'}
          </button>
        </div>` : ''}
        ${S.history.length ? `<details class="log-box">
          <summary>라운드 기록 · ${S.history.length}<span class="chev">▾</span></summary>
          <div class="log-rows">
            ${S.history.slice().reverse().map((h) => {
              const res = h.winner === 'D' ? 'd' : h.winner === v ? 'w' : 'l';
              const resTxt = res === 'd' ? '무' : res === 'w' ? '승' : '패';
              return `<div class="log-row">
                <span class="lr-r">R${h.round}</span>
                <span class="mini-tile">
                  <span class="gd-mini c-${h.leadColor}">${h.lv}</span>
                  <span style="opacity:.5;font-size:11px">vs</span>
                  <span class="gd-mini c-${h.followColor}">${h.fv}</span>
                </span>
                <span class="lr-res ${res}">${resTxt}</span>
              </div>`;
            }).join('')}
          </div>
        </details>` : ''}
      `}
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
      ? `재대결 ${MAX_REMATCH}판까지 갔지만 점수가 같았습니다.`
      : `${nameOf(w)}님이 ${S.scores[w]} : ${S.scores[other(w)]}로 이겼습니다.${S.matchNo > 1 ? ` (재대결 ${S.matchNo})` : ''}`;

    const rows = S.history.map((h) => {
      const res = h.winner === 'D' ? 'd' : h.winner === S.viewer ? 'w' : 'l';
      const resTxt = h.winner === 'D' ? '무' : h.winner === S.viewer ? '승' : '패';
      return `<div class="rc-row">
        <span class="rc-n">R${h.round}</span>
        <span class="rc-tiles">
          <span class="gd-mini c-${h.leadColor}">${h.lv}</span>
          <span style="opacity:.55;font-size:11px">vs</span>
          <span class="gd-mini c-${h.followColor}">${h.fv}</span>
          <span style="font-size:11px;color:var(--ink-mute);margin-left:2px">${esc(nameOf(h.leader))} 선</span>
        </span>
        <span class="rc-res ${res}">${resTxt}</span>
      </div>`;
    }).join('');

    shell(`
      ${head(`${ROUNDS}라운드${S.matchNo > 1 ? ` · 재대결 ${S.matchNo}` : ''}`)}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 12 }).map((_, i) => `<i style="--dx:${(Math.random() * 220 - 110).toFixed(0)}px;--dy:${(120 + Math.random() * 160).toFixed(0)}px;animation-delay:${(i * 0.05).toFixed(2)}s;background:${['#d9b65f', '#b49bff', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${esc(sub)}</p>
        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.scores.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.scores.B}</span><span class="l">${esc(nameOf('B'))}</span></div>
        </div>
        <div class="rs-recap">
          <div class="rc-head">라운드 복기 · 모든 숫자 공개</div>
          <div class="rc-rows">${rows}</div>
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
      if (a === 'rules') { sfx.tap(); openRules('gradation'); return; }
      if (a === 'start') { sfx.tap(); if (online) return; newMatch(); return; }
      if (a === 'options') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        openSetupSheet();
        return;
      }
      if (a === 'auto') { autoPlace(); return; }
      if (a === 'clear') { if (!canPlaceNow()) return; S.picks = []; sfx.tap(); paint(); return; }
      if (a === 'ready') { sfx.tap(); submitPlacement(); return; }
      if (a === 'next-round') {
        sfx.tap();
        if (online && !isHost) {
          if (actSync.isLocked()) return;
          sendAction({ t: 'next', seq: actSync.nextSeq() });
          paint(false);
          return;
        }
        if (S.phase === 'match-end') endMatch();
        else nextRound();
        return;
      }
      if (a === 'rematch') {
        sfx.tap();
        if (online && !isHost) {
          if (actSync.isLocked()) return;
          sendAction({ t: 'rematch', seq: actSync.nextSeq() });
          paint(false);
          return;
        }
        newMatch();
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
    }

    const boxEl = e.target.closest('[data-box]');
    if (boxEl && !boxEl.disabled) {
      playBox(S.viewer, Number(boxEl.dataset.box));
      return;
    }
    const rmEl = e.target.closest('[data-rm]');
    if (rmEl && !rmEl.disabled) {
      removeCube(Number(rmEl.dataset.rm));
      return;
    }
    const cubeEl = e.target.closest('[data-cube]');
    if (cubeEl && !cubeEl.disabled) {
      toggleCube(Number(cubeEl.dataset.cube));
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
        let ok = true;
        if (a.t === 'place') {
          const arr = Array.isArray(a.arr) ? a.arr.map(Number) : [];
          if (!validPlacement(arr) || S.placement.B) {
            ok = false;
          } else {
            S.placement.B = [...arr].sort((x, y) => x - y);
            if (S.placement.A) startRounds();
            else paint();
          }
        } else if (a.t === 'box') {
          ok = playBox('B', Number(a.idx));
        } else if (a.t === 'next' && (S.phase === 'round-end' || S.phase === 'match-end')) {
          if (S.phase === 'match-end') endMatch();
          else nextRound();
        } else if (a.t === 'rematch' && S.screen === 'result') {
          actSync.clearRejectHost();
          newMatch();
        } else if (!a.seq) {
          return;
        }
        if (!ok) {
          actSync.rejectHost(a, '지금은 실행할 수 없습니다 — 화면이 갱신되었습니다');
        }
        flushPublish(guestSnapshot());
      }));
      newMatch();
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
