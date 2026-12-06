/* ==========================================================================
   games/formulahighlow.js — 수식 하이로우 (FORMULA HIGH-LOW · 데블스 플랜 S1 · 2~5인)
   · 각자 숫자 3장(1장 공개 + 2장 비공개) + 연산자 2장을 받아 수식을 완성!
   · 하이(목표 20) · 로우(목표 1) · 포기(다이) + 칩 베팅을 동시 비밀 제출
   · 하이 최근접(50%) / 로우 최근접(50%) 팟 분할(한쪽만 있으면 100% 독식, 정확히 20/1 보너스!)
   · AI 대전 / 온라인 2~5인 + 빈 좌석 AI 채우기 (`priv/{seat}` 비공개 손패 완전 격리)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [2, 3, 4, 5];
const ROUND_OPTIONS = [4, 5, 6];
const CHIP_OPTIONS = [30, 40, 50];
const TIMER_OPTIONS = [0, 25, 40, 60];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론'];
const OPS_POOL = ['+', '+', '-', '-', '×', '×', '÷'];

function evalFormula(a, op1, b, op2, c) {
  const apply = (x, op, y) => {
    if (op === '+') return x + y;
    if (op === '-') return x - y;
    if (op === '×') return x * y;
    if (op === '÷') return y === 0 ? null : x / y;
    return null;
  };
  const hi1 = op1 === '×' || op1 === '÷';
  const hi2 = op2 === '×' || op2 === '÷';
  let val;
  if (!hi1 && hi2) {
    const r = apply(b, op2, c);
    if (r == null) return null;
    val = apply(a, op1, r);
  } else {
    const l = apply(a, op1, b);
    if (l == null) return null;
    val = apply(l, op2, c);
  }
  if (val == null || !Number.isFinite(val)) return null;
  return Math.round(val * 100) / 100;
}

/** 3숫자 + 2연산자로 만들 수 있는 유효 수식 목록(중복 값 제거, 하이/로우 유리 순) */
function enumerateFormulas(nums, ops) {
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  const opPerms = ops[0] === ops[1] ? [[0, 1]] : [[0, 1], [1, 0]];
  const byVal = new Map();
  for (const [i, j, k] of perms) {
    for (const [o1, o2] of opPerms) {
      const a = nums[i];
      const b = nums[j];
      const c = nums[k];
      const v = evalFormula(a, ops[o1], b, ops[o2], c);
      if (v == null || v < 0 || v > 60) continue;
      const key = String(v);
      if (!byVal.has(key)) {
        byVal.set(key, {
          expr: `${a} ${ops[o1]} ${b} ${ops[o2]} ${c}`,
          val: v,
          distHi: Math.abs(v - 20),
          distLo: Math.abs(v - 1),
        });
      }
    }
  }
  const all = [...byVal.values()];
  if (!all.length) {
    const v = nums[0] + nums[1] + nums[2];
    return [{ expr: `${nums[0]} + ${nums[1]} + ${nums[2]}`, val: v, distHi: Math.abs(v - 20), distLo: Math.abs(v - 1) }];
  }
  // 하이 상위 3 + 로우 상위 3 합쳐 최대 6개 노출
  const hiTop = all.slice().sort((x, y) => x.distHi - y.distHi).slice(0, 3);
  const loTop = all.slice().sort((x, y) => x.distLo - y.distLo).slice(0, 3);
  const picked = [];
  const seen = new Set();
  for (const item of [...hiTop, ...loTop]) {
    if (!seen.has(item.expr)) {
      seen.add(item.expr);
      picked.push(item);
    }
  }
  return picked;
}

function dealHand() {
  const nums = [
    1 + Math.floor(Math.random() * 10),
    1 + Math.floor(Math.random() * 10),
    1 + Math.floor(Math.random() * 10),
  ];
  const ops = [
    OPS_POOL[Math.floor(Math.random() * OPS_POOL.length)],
    OPS_POOL[Math.floor(Math.random() * OPS_POOL.length)],
  ];
  return { nums, ops, openNum: nums[0], formulas: enumerateFormulas(nums, ops) };
}

function pickAiSubmission(p, hand, persona) {
  const bestHi = hand.formulas.slice().sort((a, b) => a.distHi - b.distHi)[0];
  const bestLo = hand.formulas.slice().sort((a, b) => a.distLo - b.distLo)[0];
  const useHi = bestHi.distHi <= bestLo.distLo;
  const chosen = useHi ? bestHi : bestLo;
  const dist = useHi ? bestHi.distHi : bestLo.distLo;

  if (dist > 6 && p.chips > 6 && persona === 'cautious' && Math.random() < 0.45) {
    return { mode: 'fold', expr: chosen.expr, val: chosen.val, bet: 0 };
  }
  let bet = dist === 0 ? 8 : dist <= 1.5 ? 5 : dist <= 3 ? 3 : 0;
  if (persona === 'aggressive') bet += 2;
  if (persona === 'bluffer' && Math.random() < 0.25) bet = 6;
  bet = Math.max(0, Math.min(p.chips, bet));
  return { mode: useHi ? 'high' : 'low', expr: chosen.expr, val: chosen.val, bet };
}

export function mountFormulaHighLow(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('formulahighlow');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'play' | 'reveal' | 'end'
    seatsCount: Math.max(2, Math.min(5, Number(isOnline ? roomSet.seats : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 5,
    startChips: Number(isOnline ? roomSet.chips : prefs.chips) || 40,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 40) : (prefs.timer ?? 40)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, chips, openNum }
    hasBots: false,
    round: 1,
    pot: 0,
    hands: {}, // host secret { seat: { nums, ops, openNum, formulas } }
    myHand: null, // private own hand
    subs: {}, // host secret { seat: { mode, expr, val, bet } }
    subSeats: [],
    draftIdx: 0,
    draftMode: 'high', // 'high' | 'low' | 'fold'
    draftBet: 3,
    lastResult: null,
    feed: [],
    winner: null,
  };

  function myP() {
    return S.participants.find((p) => p.seat === mySeat) || null;
  }

  function canSubmitNow() {
    if (dead || isSpec || S.phase !== 'play') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    const me = myP();
    return !!(me && !S.subSeats.includes(mySeat) && S.myHand);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!S.subs[p.seat]) {
          S.subs[p.seat] = pickAiSubmission(p, S.hands[p.seat], 'cautious');
          if (!S.subSeats.includes(p.seat)) S.subSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미제출 좌석 자동 제출', 1800);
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
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(2, Math.min(5, Number(S.seatsCount) || 4));
    const seats = SEAT_ORDER.slice(0, cnt);
    const chips = Number(S.startChips) || 40;
    if (isOnline) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const list = [];
      let bots = false;
      for (let i = 0; i < seats.length; i += 1) {
        const st = seats[i];
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, chips, openNum: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, chips, openNum: 0 });
        }
      }
      if (list.length < 2) {
        bots = true;
        list.push({ seat: 'B', pid: 'bot_B', name: BOT_NAMES[1], isBot: true, chips, openNum: 0 });
      }
      S.hasBots = bots;
      return list;
    }
    S.hasBots = true;
    return seats.map((st, idx) => ({
      seat: st,
      pid: idx === 0 ? 'local_A' : `bot_${st}`,
      name: idx === 0 ? (saved.players.me || '나') : (idx === 1 ? `AI ${personaById(S.persona).name}` : BOT_NAMES[idx]),
      isBot: idx !== 0,
      chips,
      openNum: 0,
    }));
  }

  function pushPrivateHands() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (!p.isBot && S.hands[p.seat]) {
        publishPrivate(p.seat, { gameId: 'formulahighlow', round: S.round, hand: S.hands[p.seat] });
      }
    }
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.lastResult = null;
    S.winner = null;
    S.feed = [`수식 하이로우 시작! 목표 하이(20) / 로우(1) · ${S.roundsTotal}라운드 승부`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound();
  }

  function startRound() {
    S.phase = 'play';
    S.pot = 0;
    S.hands = {};
    S.subs = {};
    S.subSeats = [];
    for (const p of S.participants) {
      const ante = Math.min(2, p.chips);
      p.chips -= ante;
      S.pot += ante;
      const h = dealHand();
      S.hands[p.seat] = h;
      p.openNum = h.openNum;
      if (p.isBot) {
        S.subs[p.seat] = pickAiSubmission(p, h, S.persona);
        S.subSeats.push(p.seat);
      }
    }
    S.myHand = S.hands[mySeat] || null;
    S.draftIdx = 0;
    S.draftMode = 'high';
    const me = myP();
    S.draftBet = Math.min(3, me ? me.chips : 0);
    pushPrivateHands();
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitChoice(seat, payload) {
    if (dead || S.phase !== 'play') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || S.subs[seat]) return false;

    const hand = isHost ? S.hands[seat] : S.myHand;
    if (!hand) return false;
    const fIdx = Math.max(0, Math.min(hand.formulas.length - 1, Number(payload.idx) || 0));
    const formula = hand.formulas[fIdx];
    const mode = ['high', 'low', 'fold'].includes(payload.mode) ? payload.mode : 'high';
    const bet = mode === 'fold' ? 0 : Math.max(0, Math.min(p.chips, Math.round(Number(payload.bet) || 0)));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.subSeats = [...S.subSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'sub', idx: fIdx, mode, bet, seq });
      paint();
      return true;
    }

    S.subs[seat] = { mode, expr: formula.expr, val: formula.val, bet };
    if (!S.subSeats.includes(seat)) S.subSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.subs[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    let roundPot = S.pot;
    const entries = S.participants.map((p) => {
      const sub = S.subs[p.seat];
      const pay = sub.mode === 'fold' ? 0 : Math.min(p.chips, sub.bet);
      p.chips -= pay;
      roundPot += pay;
      return { seat: p.seat, name: p.name, ...sub, pay, gain: 0, badge: '' };
    });

    const highs = entries.filter((e) => e.mode === 'high');
    const lows = entries.filter((e) => e.mode === 'low');

    const awardGroup = (group, target, share) => {
      if (!group.length || share <= 0) return [];
      const minDist = Math.min(...group.map((g) => Math.abs(g.val - target)));
      const winners = group.filter((g) => Math.abs(g.val - target) <= minDist + 1e-6);
      const each = Math.floor(share / winners.length);
      for (const w of winners) {
        const exact = Math.abs(w.val - target) < 1e-6 ? 3 : 0;
        const pObj = S.participants.find((x) => x.seat === w.seat);
        if (pObj) pObj.chips += each + exact;
        w.gain += each + exact;
        w.badge = target === 20 ? (exact ? '👑정확히 20!' : '하이 승') : (exact ? '👑정확히 1!' : '로우 승');
      }
      return winners;
    };

    if (highs.length && lows.length) {
      const hiShare = Math.ceil(roundPot / 2);
      const loShare = roundPot - hiShare;
      awardGroup(highs, 20, hiShare);
      awardGroup(lows, 1, loShare);
    } else if (highs.length) {
      awardGroup(highs, 20, roundPot);
    } else if (lows.length) {
      awardGroup(lows, 1, roundPot);
    }

    S.lastResult = { round: S.round, pot: roundPot, entries };
    const winNames = entries.filter((e) => e.gain > 0).map((e) => `${e.name}(+${e.gain})`).join(' · ');
    S.feed.push(`R${S.round} 팟 ${roundPot}칩 → ${winNames || '전원 다이'}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    if (S.round >= S.roundsTotal) {
      concludeMatch();
    } else {
      S.phase = 'reveal';
      paint();
      if (isOnline && isHost) flushPublish();
    }
  }

  function nextRound() {
    if (dead || S.phase !== 'reveal') return;
    if (isOnline && !isHost) return;
    S.round += 1;
    startRound();
  }

  function concludeMatch() {
    timer.stop();
    S.phase = 'end';
    const sorted = S.participants.slice().sort((a, b) => b.chips - a.chips);
    const top = sorted[0].chips;
    const tops = sorted.filter((p) => p.chips === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'formulahighlow',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: p.chips })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const bestOpp = sorted.find((p) => p.seat !== 'A') || sorted[0];
      addMatch({
        gameId: 'formulahighlow',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.chips,
        scoreB: bestOpp.chips,
        names: { A: me.name, B: bestOpp.name },
        meta: { rounds: S.roundsTotal, seats: S.participants.length, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'formulahighlow',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      startChips: S.startChips,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      pot: S.pot,
      subSeats: S.subSeats.slice(),
      lastResult: S.lastResult,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'formulahighlow' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const newRound = snap.round !== S.round || (snap.phase === 'play' && S.phase !== 'play');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.roundsTotal = snap.roundsTotal;
    S.startChips = snap.startChips;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p })) : [];
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.pot = snap.pot || 0;
    S.subSeats = Array.isArray(snap.subSeats) ? snap.subSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (newRound) {
      S.draftIdx = 0;
      S.draftMode = 'high';
      const me = myP();
      S.draftBet = Math.min(3, me ? me.chips : 0);
    }
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'formulahighlow',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.chips })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 제출할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '수식 하이로우 연결 중', '호스트가 숫자·연산 카드를 배분하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">FORMULA HIGH-LOW · 2~5P</div><h1>수식 하이로우</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">TARGET 20 (HIGH) OR 1 (LOW) · FORMULA POKER</span>
            <h2>숫자 3장과 연산자 2장으로 20 또는 1을 노려라</h2>
            <p>각자 숫자 3장(1장 공개) + 연산자 2장을 조합해 <b>하이(20 근접)</b> 또는 <b>로우(1 근접)</b>에 베팅합니다.<br>정확히 20 또는 1을 만들면 보너스 +3칩! 최다 칩 보유자가 승리합니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참가 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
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
            <div class="rs-label">제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">수식 하이로우 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myP();
    const myCan = canSubmitNow();
    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 쇼다운 결과 공개`, detail: isHost ? '결과를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 수식 조합 & 하이/로우 선택`, detail: `현재 기본 팟 🪙${S.pot} · 내 보유 ${me ? me.chips : 0}칩` })
          : turnBannerHTML({ state: 'wait', label: '제출 완료', detail: isSpec ? '참가자들이 수식과 하이/로우를 선택 중…' : '다른 참가자들의 제출을 기다리는 중…' });

    const seatsHtml = `<div class="fhl-seats">
      ${S.participants.map((p) => {
        const done = S.subSeats.includes(p.seat);
        return `<div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${done && S.phase === 'play' ? 'is-done' : ''}">
          <span class="fhl-sname">${esc(p.name)}</span>
          <b>🪙 ${p.chips}</b>
          <small>공개 [${p.openNum}] ${done && S.phase === 'play' ? '✓' : ''}</small>
        </div>`;
      }).join('')}
    </div>`;

    const playUi = S.phase === 'play' ? (
      myCan && S.myHand ? (() => {
        const hand = S.myHand;
        const myC = me ? me.chips : 0;
        const bets = [0, 3, 6, 10].map((v) => Math.min(myC, v)).filter((v, i, a) => a.indexOf(v) === i);
        return `<div class="fhl-box">
          <div class="fhl-hand">
            <span>내 패:</span>
            ${hand.nums.map((n, i) => `<b class="fhl-num ${i === 0 ? 'is-open' : ''}">${n}${i === 0 ? '👁' : ''}</b>`).join('')}
            ${hand.ops.map((op) => `<b class="fhl-op">${op}</b>`).join('')}
          </div>
          <div class="fhl-flist">
            ${hand.formulas.map((f, idx) => `
              <button type="button" class="fhl-fbtn ${S.draftIdx === idx ? 'is-sel' : ''}" data-fidx="${idx}">
                <span>${esc(f.expr)}</span>
                <b>= ${f.val}</b>
              </button>`).join('')}
          </div>
          <div class="fhl-modes">
            <button type="button" class="btn btn-sm ${S.draftMode === 'high' ? 'btn-gold' : 'btn-ghost'}" data-fmode="high">▲ 하이 (20)</button>
            <button type="button" class="btn btn-sm ${S.draftMode === 'low' ? 'btn-gold' : 'btn-ghost'}" data-fmode="low">▼ 로우 (1)</button>
            <button type="button" class="btn btn-sm ${S.draftMode === 'fold' ? 'btn-gold' : 'btn-ghost'}" data-fmode="fold">포기 (다이)</button>
          </div>
          ${S.draftMode !== 'fold' ? `<div class="fhl-bets">
            <span>추가 베팅:</span>
            ${bets.map((b) => `<button type="button" class="btn btn-sm ${S.draftBet === b ? 'btn-gold' : 'btn-ghost'}" data-fbet="${b}">${b === 0 ? '0칩' : `+${b}칩`}</button>`).join('')}
          </div>` : ''}
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit-fhl">
            ${S.draftMode === 'fold' ? '이번 라운드 포기(다이)' : `${S.draftMode === 'high' ? '하이(20)' : '로우(1)'} · ${S.draftBet}칩 비밀 제출`}
          </button>
        </div>`;
      })()
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 수식 하이로우를 결정 중입니다…' : '제출을 마쳤습니다. 다른 참가자를 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 쇼다운 결과 (총 팟 🪙 ${S.lastResult.pot})</div>
        ${S.lastResult.entries.map((e) => `
          <div class="fhl-erow ${e.gain > 0 ? 'is-win' : ''}">
            <b>${esc(e.name)}</b>
            <span>${e.mode === 'fold' ? '포기(다이)' : `${e.mode === 'high' ? '▲하이' : '▼로우'} · ${esc(e.expr)} = <b>${e.val}</b>`}</span>
            <small>${e.gain > 0 ? `+${e.gain}칩 ${e.badge}` : (e.pay ? `-${e.pay}` : '0')}</small>
          </div>`).join('')}
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${S.roundsTotal})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const sorted = S.participants.slice().sort((a, b) => b.chips - a.chips);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위 무승부!' : `${esc(sorted[0].name)} 우승!`}</h2>
        <p>${sorted.map((p, i) => `${i + 1}위 ${esc(p.name)} ${p.chips}칩`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">FORMULA HIGH-LOW · ${S.participants.length}P</div><h1>수식 하이로우 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'play' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">수식 &amp; 하이/로우</span>
      </div>` : ''}
      ${seatsHtml}
      ${resultHtml}
      ${playUi}
      ${revealUi}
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
      if (a === 'rules') { openRules('formulahighlow'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('formulahighlow', { seats: S.seatsCount, rounds: S.roundsTotal, chips: S.startChips, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit-fhl' && canSubmitNow()) {
        submitChoice(mySeat, { idx: S.draftIdx, mode: S.draftMode, bet: S.draftBet });
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 5; paint(); return; }
      const cb = e.target.closest('[data-chips]');
      if (cb) { sfx.tap(); S.startChips = Number(cb.dataset.chips) || 40; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const fi = e.target.closest('[data-fidx]');
    if (fi && canSubmitNow()) { sfx.tap(); S.draftIdx = Number(fi.dataset.fidx) || 0; paint(); return; }
    const fm = e.target.closest('[data-fmode]');
    if (fm && canSubmitNow()) { sfx.tap(); S.draftMode = fm.dataset.fmode; paint(); return; }
    const fb = e.target.closest('[data-fbet]');
    if (fb && canSubmitNow()) { sfx.tap(); S.draftBet = Number(fb.dataset.fbet) || 0; paint(); }
  }

  root.addEventListener('click', onRootClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          pushPrivateHands();
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'sub' && act.seat) {
          const ok = submitChoice(act.seat, act);
          if (!ok) {
            actSync.rejectHost(act, '제출할 수 없는 상태입니다');
            publishState(makeSnapshot());
          }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'formulahighlow' || dead) return;
        S.myHand = priv.hand || null;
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
