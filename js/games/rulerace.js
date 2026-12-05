/* ==========================================================================
   games/rulerace.js — 규칙 레이스 (RULE RACE · 4~8인 개인 규칙 + 공동 규칙 주사위 레이스)
   · 0 → 목표(20/24/30칸) 결승선에 먼저 도달하는 4~8인 전략 주사위 레이스!
   · 참가자마다 고유 [개인 규칙] 1개 장착 + 매 라운드 바뀌는 [공동 규칙] 적용!
   · 매 라운드 3종 주사위(🎲일반 1~6 무제한 · ⚡하이 4~6 2회 · 🎯로우 1~3 2회) 중 1개 비밀 선택!
   · AI 대전(4~8인) / 온라인 4~8인 실시간(+ 빈 좌석 AI 채우기)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [4, 5, 6, 7, 8];
const GOAL_OPTIONS = [20, 24, 30];
const TIMER_OPTIONS = [0, 15, 25, 45];

const PERSONAL_RULES = [
  { id: 'odd', icon: '⚡', name: '홀수 부스터', desc: '홀수(1·3·5)가 나오면 +2칸', eval: (roll) => (roll % 2 === 1 ? 2 : 0) },
  { id: 'even', icon: '💎', name: '짝수 부스터', desc: '짝수(2·4·6)가 나오면 +2칸', eval: (roll) => (roll % 2 === 0 ? 2 : 0) },
  { id: 'catchup', icon: '🚀', name: '역전 스프린트', desc: '선두가 아닐 때 +2칸', eval: (_roll, isLeader) => (!isLeader ? 2 : 0) },
  { id: 'shield', icon: '🛡', name: '규칙 방어막', desc: '공동 규칙 감점 무효 +1칸', eval: () => 0, shield: true },
  { id: 'extreme', icon: '🎯', name: '극단 럭키', desc: '1 또는 6이 나오면 +3칸', eval: (roll) => (roll === 1 || roll === 6 ? 3 : 0) },
];
const PERSONAL_MAP = Object.fromEntries(PERSONAL_RULES.map((r) => [r.id, r]));

const COMMON_RULES = [
  { id: 'high_boost', icon: '🔥', name: '고눈 보너스', desc: '눈금 5·6이면 추가 +2칸', eval: (roll) => (roll >= 5 ? 2 : 0) },
  { id: 'low_boost', icon: '🧊', name: '저눈 역전', desc: '눈금 1·2이면 추가 +3칸', eval: (roll) => (roll <= 2 ? 3 : 0) },
  { id: 'speed_trap', icon: '🚨', name: '과속 단속', desc: '눈금 6이면 -2칸 후퇴!', eval: (roll) => (roll === 6 ? -2 : 0) },
  { id: 'leader_drag', icon: '🧲', name: '선두 견제', desc: '선두 -1칸 · 추격자 전원 +1칸', eval: (_roll, isLeader) => (isLeader ? -1 : 1) },
  { id: 'even_rush', icon: '💫', name: '짝수 질주', desc: '짝수 눈금 전원 +2칸', eval: (roll) => (roll % 2 === 0 ? 2 : 0) },
  { id: 'chaos_wind', icon: '🌪', name: '혼돈의 바람', desc: '홀수 +2칸 · 짝수 -1칸', eval: (roll) => (roll % 2 === 1 ? 2 : -1) },
];
const COMMON_MAP = Object.fromEntries(COMMON_RULES.map((r) => [r.id, r]));

const DICE_TYPES = [
  { id: 'std', icon: '🎲', name: '일반 (1~6)', min: 1, max: 6 },
  { id: 'high', icon: '⚡', name: '하이 (4~6)', min: 4, max: 6 },
  { id: 'low', icon: '🎯', name: '로우 (1~3)', min: 1, max: 3 },
];

const SEAT_META = {
  A: { cls: 'cs-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'cs-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'cs-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'cs-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'cs-e', sym: '★', bot: 'AI 엡실론' },
  F: { cls: 'cs-f', sym: '⬢', bot: 'AI 제타' },
  G: { cls: 'cs-g', sym: '✦', bot: 'AI 에타' },
  H: { cls: 'cs-h', sym: '❖', bot: 'AI 세타' },
};

function expectedMove(die, pRule, cRule, isLeader) {
  let sum = 0;
  const cnt = die.max - die.min + 1;
  for (let r = die.min; r <= die.max; r += 1) {
    const pBonus = pRule.eval(r, isLeader);
    let cBonus = cRule.eval(r, isLeader);
    if (pRule.shield && cBonus < 0) cBonus = 1;
    sum += r + pBonus + cBonus;
  }
  return sum / cnt;
}

function pickAiDie(p, cRule, isLeader, persona) {
  const pRule = PERSONAL_MAP[p.ruleId] || PERSONAL_RULES[0];
  const opts = DICE_TYPES.filter((d) => d.id === 'std' || (p.charges[d.id] || 0) > 0);
  const scored = opts.map((d) => {
    let ev = expectedMove(d, pRule, cRule, isLeader);
    if (d.id !== 'std') {
      // 아끼는 성향 반영
      ev -= persona === 'cautious' ? 0.85 : persona === 'aggressive' ? 0.1 : 0.4;
    }
    return { id: d.id, ev: ev + Math.random() * 0.6 };
  });
  scored.sort((a, b) => b.ev - a.ev);
  return scored[0].id;
}

export function mountRuleRace(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('rulerace');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'pick' | 'reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 5) : (savedP.seats || 5)),
    goal: Number(isOnline ? (netSet.goal || 24) : (savedP.goal || 24)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 25) : (savedP.timer ?? 25)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // [{ seat, pid, name, isBot, pos, ruleId, charges:{high:2, low:2} }]
    hasBots: false,
    round: 1,
    commonRuleId: COMMON_RULES[0].id,
    picks: {}, // host-only { seat: 'std'|'high'|'low' }
    pickedSeats: [],
    selectedDie: 'std',
    lastRound: null,
    feed: [],
    winner: null,
  };

  function myParticipant() {
    return S.participants.find((p) => p.seat === mySeat) || S.participants[0] || null;
  }

  function hasPicked(seat) {
    return S.pickedSeats.includes(seat);
  }

  function canPickNow() {
    if (dead || isSpec || S.phase !== 'pick') return false;
    const me = myParticipant();
    if (!me || me.isBot) return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !hasPicked(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'pick') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!p.isBot && !S.picks[p.seat]) {
          S.picks[p.seat] = 'std';
          if (!S.pickedSeats.includes(p.seat)) S.pickedSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미선택자는 일반 주사위로 자동 굴림', 1800);
      resolveRound();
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
    if (dead || S.phase !== 'pick' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    if (!timer.running) timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(4, Math.min(8, Number(S.seatsCount) || 5));
    const seats = SEAT_ORDER.slice(0, cnt);
    const makeRule = (idx) => PERSONAL_RULES[idx % PERSONAL_RULES.length].id;
    const ruleOrder = seats.map((_, i) => makeRule(i));
    for (let i = ruleOrder.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [ruleOrder[i], ruleOrder[j]] = [ruleOrder[j], ruleOrder[i]];
    }

    if (isOnline) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const list = [];
      let bots = false;
      seats.forEach((st, idx) => {
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, pos: 0, ruleId: ruleOrder[idx], charges: { high: 2, low: 2 } });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, pos: 0, ruleId: ruleOrder[idx], charges: { high: 2, low: 2 } });
        }
      });
      while (list.length < 4) {
        const idx = list.length;
        const st = SEAT_ORDER[idx];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, pos: 0, ruleId: makeRule(idx), charges: { high: 2, low: 2 } });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    const me = saved.players.me || '나';
    S.participants = seats.map((st, idx) => ({
      seat: st,
      pid: '',
      name: idx === 0 ? me : SEAT_META[st].bot,
      isBot: idx > 0,
      pos: 0,
      ruleId: ruleOrder[idx],
      charges: { high: 2, low: 2 },
    }));
    S.hasBots = true;
  }

  function startRound(roundNo) {
    S.round = roundNo;
    const pool = COMMON_RULES.filter((r) => r.id !== S.commonRuleId);
    S.commonRuleId = pool[Math.floor(Math.random() * pool.length)].id;
    S.picks = {};
    S.pickedSeats = [];
    S.lastRound = null;
    S.phase = 'pick';

    const maxPos = Math.max(...S.participants.map((p) => p.pos));
    const cRule = COMMON_MAP[S.commonRuleId];
    for (const p of S.participants) {
      if (p.isBot) {
        S.picks[p.seat] = pickAiDie(p, cRule, p.pos === maxPos && maxPos > 0, S.persona);
      }
    }
    S.selectedDie = 'std';
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function startMatch() {
    buildParticipants();
    S.feed = [`규칙 레이스 출발! ${S.participants.length}명 · 결승선 ${S.goal}칸`];
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound(1);
  }

  function submitDie(seat, rawDie) {
    if (dead || S.phase !== 'pick') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.picks[seat]) return false;
    let dieId = ['std', 'high', 'low'].includes(rawDie) ? rawDie : 'std';
    if (dieId !== 'std' && (p.charges[dieId] || 0) <= 0) dieId = 'std';

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pickedSeats = [...S.pickedSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'die', dieId, seq });
      paint();
      return true;
    }

    S.picks[seat] = dieId;
    if (!S.pickedSeats.includes(seat)) S.pickedSeats.push(seat);
    sfx.chip();

    const allHumans = S.participants.filter((x) => !x.isBot).every((x) => !!S.picks[x.seat]);
    if (allHumans) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const maxPosBefore = Math.max(...S.participants.map((p) => p.pos));
    const cRule = COMMON_MAP[S.commonRuleId];

    const rows = S.participants.map((p) => {
      let dieId = S.picks[p.seat] || 'std';
      if (dieId !== 'std' && (p.charges[dieId] || 0) > 0) p.charges[dieId] -= 1;
      else dieId = 'std';
      const die = DICE_TYPES.find((d) => d.id === dieId) || DICE_TYPES[0];
      const roll = die.min + Math.floor(Math.random() * (die.max - die.min + 1));
      const isLeader = p.pos === maxPosBefore && maxPosBefore > 0;
      const pRule = PERSONAL_MAP[p.ruleId] || PERSONAL_RULES[0];
      const pBonus = pRule.eval(roll, isLeader);
      let cBonus = cRule.eval(roll, isLeader);
      let shielded = false;
      if (pRule.shield && cBonus < 0) {
        cBonus = 1;
        shielded = true;
      }
      const delta = roll + pBonus + cBonus;
      p.pos = Math.max(0, p.pos + delta);
      return {
        seat: p.seat,
        name: p.name,
        dieId,
        roll,
        pBonus,
        cBonus,
        shielded,
        delta,
        posAfter: p.pos,
      };
    });

    const lead = S.participants.slice().sort((a, b) => b.pos - a.pos)[0];
    S.feed.push(`R${S.round} [${cRule.name}]: 선두 ${lead.name} (${lead.pos}/${S.goal}칸)`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    S.lastRound = {
      round: S.round,
      commonRuleId: S.commonRuleId,
      rows: rows.sort((a, b) => b.delta - a.delta),
    };
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function hasFinisher() {
    return S.participants.some((p) => p.pos >= S.goal) || S.round >= 12;
  }

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    if (hasFinisher()) {
      finishMatch();
      return;
    }
    startRound(S.round + 1);
  }

  function rankedStandings() {
    return S.participants.slice().sort((a, b) => b.pos - a.pos);
  }

  function finishMatch() {
    timer.stop();
    S.phase = 'end';
    const ranked = rankedStandings();
    const top = ranked[0];
    const second = ranked[1];
    const isDraw = !!(second && top.pos === second.pos);
    S.winner = isDraw ? 'draw' : top.seat;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'rulerace',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: p.pos })),
        hasBots: S.hasBots,
        extra: { goal: S.goal, rounds: S.round },
      });
    } else if (!isOnline) {
      const myP = S.participants.find((x) => x.seat === 'A');
      const bestOpp = Math.max(...S.participants.filter((x) => x.seat !== 'A').map((x) => x.pos));
      addMatch({
        gameId: 'rulerace',
        mode: 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: myP ? myP.pos : 0,
        scoreB: bestOpp,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { seats: S.participants.length, goal: S.goal, rounds: S.round, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (진행 중 비밀 주사위 선택 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'rulerace',
      phase: S.phase,
      seatsCount: S.seatsCount,
      goal: S.goal,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        pos: p.pos,
        ruleId: p.ruleId,
        charges: { ...(p.charges || {}) },
      })),
      hasBots: S.hasBots,
      round: S.round,
      commonRuleId: S.commonRuleId,
      pickedSeats: S.pickedSeats.slice(),
      lastRound: S.phase === 'reveal' || S.phase === 'end' ? S.lastRound : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'rulerace' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'pick' && S.phase !== 'pick');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.goal = snap.goal;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({ ...p, charges: { ...(p.charges || {}) } }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.commonRuleId = snap.commonRuleId || COMMON_RULES[0].id;
    S.pickedSeats = Array.isArray(snap.pickedSeats) ? snap.pickedSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (roundChanged) S.selectedDie = 'std';
    if (wasEnd && S.phase === 'pick') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'rulerace',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.pos })),
        hasBots: S.hasBots,
        code: room.code,
        extra: { goal: S.goal, rounds: S.round },
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 주사위를 선택할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '규칙 레이스 연결 중', '호스트가 레이스 규칙을 설정하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">RULE RACE · 4~8P</div><h1>규칙 레이스</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">PERSONAL + COMMON RULES · DICE RACE</span>
            <h2>개인 규칙과 공동 규칙의 시너지를 설계하라</h2>
            <p>각자 고유 <b>개인 규칙</b>을 갖고, 매 라운드 바뀌는 <b>공동 규칙</b>에 맞춰<br>일반(1~6) · 하이(4~6) · 로우(1~3) 주사위를 골라 결승선까지 질주합니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">결승선 거리</div>
            <div class="seg">${GOAL_OPTIONS.map((g) => `<button type="button" data-goal="${g}" class="${S.goal === g ? 'is-active gold' : ''}">${g}칸</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">선택 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">규칙 레이스 출발</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myRule = me ? (PERSONAL_MAP[me.ruleId] || PERSONAL_RULES[0]) : PERSONAL_RULES[0];
    const cRule = COMMON_MAP[S.commonRuleId] || COMMON_RULES[0];
    const myCanPick = canPickNow();
    const myPicked = hasPicked(mySeat);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: `R${S.round} 주사위 결과`, detail: '규칙 발동과 트랙 순위를 확인하세요' })
        : myCanPick
          ? turnBannerHTML({ state: 'mine', label: '주사위 선택', detail: `공동 규칙 [${cRule.name}]에 맞는 주사위를 고르세요` })
          : turnBannerHTML({ state: 'wait', label: '선택 완료', detail: '다른 레이서들의 주사위를 기다리는 중…' });

    const ruleCardsHtml = `
      <div class="rr-rules">
        <div class="rr-rule is-common">
          <span>🌐 이번 라운드 공동 규칙</span>
          <b>${cRule.icon} ${esc(cRule.name)}</b>
          <p>${esc(cRule.desc)}</p>
        </div>
        ${me ? `<div class="rr-rule is-mine">
          <span>✨ 내 개인 규칙</span>
          <b>${myRule.icon} ${esc(myRule.name)}</b>
          <p>${esc(myRule.desc)}</p>
        </div>` : ''}
      </div>
    `;

    const pickHtml = S.phase === 'pick' && me ? (
      myCanPick ? `
        <div class="sm-act-box">
          <div class="rr-dice">
            ${DICE_TYPES.map((d) => {
              const rem = d.id === 'std' ? '∞' : (me.charges[d.id] || 0);
              const disabled = d.id !== 'std' && rem <= 0;
              return `<button type="button" class="rr-die ${S.selectedDie === d.id ? 'is-sel' : ''}" data-pick="${d.id}" ${disabled ? 'disabled' : ''}>
                <span>${d.icon}</span>
                <b>${esc(d.name)}</b>
                <i>남음: ${rem}</i>
              </button>`;
            }).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit">선택한 주사위 굴리기</button>
        </div>`
      : `<div class="ga-wait-box">${myPicked ? '주사위를 선택했습니다. 동시 굴림 대기 중…' : '라운드를 준비하는 중…'}</div>`
    ) : '';

    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="cs-reveal is-win">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">🎲 R${S.lastRound.round} 동시 굴림 결과</span>
          <b>결승선 ${S.goal}칸</b>
        </div>
        <div class="ga-rev-bids">
          ${S.lastRound.rows.map((r) => {
            const die = DICE_TYPES.find((d) => d.id === r.dieId) || DICE_TYPES[0];
            return `<div class="ga-rb ${r.posAfter >= S.goal ? 'is-win' : ''}">
              <span>${SEAT_META[r.seat].sym} ${esc(r.name)} (${die.icon}${r.roll})</span>
              <b>${r.delta >= 0 ? `+${r.delta}` : r.delta}칸 → ${r.posAfter}/${S.goal}${r.shielded ? ' 🛡' : ''}</b>
            </div>`;
          }).join('')}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${hasFinisher() ? '최종 우승 보기' : `다음 라운드 (R${S.round + 1})`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 라운드를 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = rankedStandings();
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 우승!' : `${esc(winP ? winP.name : S.winner)} 결승 우승!`}</h2>
        <p>${S.round}라운드 규칙 레이스 최종 순위입니다.</p>
        <div class="ma-rank-list">
          ${ranked.map((p, idx) => {
            const pr = PERSONAL_MAP[p.ruleId] || PERSONAL_RULES[0];
            return `<div class="ma-rk-row ${idx === 0 ? 'is-win' : ''}">
              <span class="ma-rk-n">${idx + 1}위</span>
              <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
              <span class="ma-rk-det">${pr.icon}${esc(pr.name)}</span>
              <b class="ma-rk-sc">${p.pos}/${S.goal}</b>
            </div>`;
          }).join('')}
        </div>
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
        <div class="ghead-title"><div class="k">RULE RACE · ${S.participants.length}P</div><h1>규칙 레이스 <small>R${S.round} · ${S.goal}칸</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${S.phase === 'pick' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">주사위 동시 선택</span>
      </div>` : ''}

      ${ruleCardsHtml}
      ${pickHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ga-players">
        ${S.participants.slice().sort((a, b) => b.pos - a.pos).map((p) => {
          const submitted = S.phase === 'pick' && (p.isBot || hasPicked(p.seat));
          const pr = PERSONAL_MAP[p.ruleId] || PERSONAL_RULES[0];
          const pct = Math.min(100, Math.round((p.pos / Math.max(1, S.goal)) * 100));
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta">${pr.icon} <strong>${p.pos}/${S.goal}</strong>${S.phase === 'pick' ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '선택중'}</em>` : ''}</span>
            </div>
            <div class="fd-bar"><i style="width:${pct}%"></i></div>
          </div>`;
        }).join('')}
      </div>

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
      if (a === 'rules') { openRules('rulerace'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('rulerace', { seats: S.seatsCount, goal: S.goal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit') {
        submitDie(mySeat, S.selectedDie);
        return;
      }
      if (a === 'next-round') {
        if (isOnline && !isHost) return;
        advanceAfterReveal();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 5; paint(); return; }
      const gb = e.target.closest('[data-goal]');
      if (gb) { sfx.tap(); S.goal = Number(gb.dataset.goal) || 24; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const pk = e.target.closest('[data-pick]');
    if (pk && !pk.disabled && canPickNow()) {
      sfx.tap();
      S.selectedDie = pk.dataset.pick;
      paint();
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
        if (act.t === 'die' && act.seat) {
          const ok = submitDie(act.seat, act.dieId);
          if (!ok) {
            actSync.rejectHost(act, '지금은 주사위를 선택할 수 없습니다');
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
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
