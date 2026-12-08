/* ==========================================================================
   games/minusone.js — 하나 빼기 (MINUS ONE · 데블스 플랜 S2 · 2~6인)
   · 각자 1~9 숫자 카드 9장을 들고 시작한다.
   · [1단계 · 2장 제시]: 매 라운드 각자 2장을 비밀 선택해 테이블에 동시 공개!
   · [2단계 · 하나 빼기]: 전원의 후보 2장씩을 본 뒤, 2장 중 1장을 빼고 남길 최종 1장을 동시 비밀 선택!
   · [쇼다운]: 같은 숫자가 2명 이상 겹치면 💥전원 상쇄! 살아남은 [가장 낮은 단독 숫자]가 라운드 승리(+3점)!
   · 최종 제출한 1장은 소모되고, 뺀 1장은 다시 내 손으로 돌아온다.
   · AI 대전 / 온라인 2~6인 실시간 (비밀 선택 마스킹 + createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [2, 3, 4, 5, 6];
const ROUND_OPTS = [5, 6, 8];
const FULL_HAND = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];

function botPickTwo(hand, persona) {
  const h = hand.slice().sort((a, b) => a - b);
  if (h.length <= 2) return h.slice(0, 2);
  if (persona === 'aggressive') {
    const low = h[Math.floor(Math.random() * Math.min(3, h.length))];
    const rest = h.filter((x) => x !== low);
    const mid = rest[Math.floor(Math.random() * Math.min(4, rest.length))];
    return [low, mid].sort((a, b) => a - b);
  }
  const pool = h.slice();
  const i1 = Math.floor(Math.random() * pool.length);
  const c1 = pool.splice(i1, 1)[0];
  const i2 = Math.floor(Math.random() * pool.length);
  const c2 = pool[i2];
  return [c1, c2].sort((a, b) => a - b);
}

function botPickKeep(myPair, allPairs, mySeat, persona) {
  // 다른 사람들이 들고 있는 숫자 빈도 계산
  const freq = {};
  for (const [st, pair] of Object.entries(allPairs)) {
    if (st === mySeat || !Array.isArray(pair)) continue;
    for (const n of pair) freq[n] = (freq[n] || 0) + 1;
  }
  const [a, b] = myPair;
  const riskA = (freq[a] || 0) * 3 + a * 0.4;
  const riskB = (freq[b] || 0) * 3 + b * 0.4;
  if (persona === 'bluffer' && Math.random() < 0.35) return Math.random() < 0.5 ? a : b;
  return riskA <= riskB ? a : b;
}

export function mountMinusOne(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('minusone');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'pick2' | 'drop1' | 'reveal' | 'end'
    seatsCount: Math.max(2, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 25,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, score, hand: number[] }
    hasBots: false,
    round: 1,
    pairPicks: {}, // 호스트 전용 1단계 비밀 2장
    pairSeats: [],
    shownPairs: {}, // 2단계 공개 2장씩 { seat: [a, b] }
    keepPicks: {}, // 호스트 전용 2단계 비밀 최종 1장
    keepSeats: [],
    selTwo: [], // 로컬 UI 1단계 선택 중
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, score: 0, hand: [] };
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (isOnline && !isHost)) return;
      if (S.phase === 'pick2') {
        S.participants.filter((p) => !p.isBot && !S.pairPicks[p.seat]).forEach((p) => {
          S.pairPicks[p.seat] = p.hand.slice(0, 2);
          if (!S.pairSeats.includes(p.seat)) S.pairSeats.push(p.seat);
        });
        toast('시간 초과 · 미선택 참가자 2장 자동 제시', 1300);
        advanceToDrop1();
      } else if (S.phase === 'drop1') {
        S.participants.filter((p) => !p.isBot && !S.keepPicks[p.seat]).forEach((p) => {
          const pair = S.shownPairs[p.seat] || p.hand.slice(0, 2);
          S.keepPicks[p.seat] = pair[0];
          if (!S.keepSeats.includes(p.seat)) S.keepSeats.push(p.seat);
        });
        toast('시간 초과 · 미선택 참가자 자동 확정', 1300);
        resolveRound();
      }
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
    if (dead || (S.phase !== 'pick2' && S.phase !== 'drop1') || !S.timerSec || modalPaused || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'pick2' || S.phase === 'drop1') timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    const cnt = Math.max(2, Math.min(6, S.seatsCount));
    const seats = SEAT_ORDER.slice(0, cnt);
    if (isOnline) {
      const m = room.meta || {};
      const sm = m.seats || {};
      const list = [];
      let bots = false;
      for (let i = 0; i < seats.length; i += 1) {
        const st = seats[i];
        const info = sm[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const on = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, score: 0, hand: FULL_HAND.slice() });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, score: 0, hand: FULL_HAND.slice() }); }
      }
      while (list.length < 2) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, score: 0, hand: FULL_HAND.slice() });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    S.participants = seats.map((st, i) => ({
      seat: st,
      pid: '',
      name: i === 0 ? (saved.players.me || '나') : (BOT_NAMES[i] || `AI ${st}`),
      isBot: i > 0,
      score: 0,
      hand: FULL_HAND.slice(),
    }));
    S.hasBots = true;
  }

  function startMatch() {
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    S.recorded = false;
    buildParticipants();
    S.round = 1;
    S.winner = null;
    S.winners = [];
    S.lastReveal = null;
    beginRound();
  }

  function beginRound() {
    for (const p of S.participants) {
      if (p.hand.length < 2) p.hand = FULL_HAND.slice();
    }
    S.phase = 'pick2';
    S.pairPicks = {};
    S.pairSeats = [];
    S.shownPairs = {};
    S.keepPicks = {};
    S.keepSeats = [];
    S.selTwo = [];
    S.lastReveal = null;

    for (const p of S.participants) {
      if (p.isBot) {
        S.pairPicks[p.seat] = botPickTwo(p.hand, S.persona);
        S.pairSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitPair(seat, pairRaw) {
    if (dead || S.phase !== 'pick2') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.pairPicks[seat]) return false;
    const pair = Array.isArray(pairRaw) ? [...new Set(pairRaw.map(Number))].filter((n) => p.hand.includes(n)).sort((a, b) => a - b) : [];
    if (pair.length !== 2) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pairSeats = [...new Set([...S.pairSeats, mySeat])];
      S.selTwo = [];
      sfx.place();
      sendAction({ t: 'pick2', pair, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.pairPicks[seat] = pair;
    if (!S.pairSeats.includes(seat)) S.pairSeats.push(seat);
    if (seat === mySeat) S.selTwo = [];
    sfx.place();

    if (S.participants.every((x) => !!S.pairPicks[x.seat])) {
      advanceToDrop1();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function advanceToDrop1() {
    S.shownPairs = { ...S.pairPicks };
    S.phase = 'drop1';
    S.keepPicks = {};
    S.keepSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        S.keepPicks[p.seat] = botPickKeep(S.shownPairs[p.seat], S.shownPairs, p.seat, S.persona);
        S.keepSeats.push(p.seat);
      }
    }
    sfx.flip();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitKeep(seat, cardNum) {
    const num = Number(cardNum);
    if (dead || S.phase !== 'drop1') return false;
    const p = S.participants.find((x) => x.seat === seat);
    const pair = S.shownPairs[seat];
    if (!p || p.isBot || !pair || !pair.includes(num) || S.keepPicks[seat] != null) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.keepSeats = [...new Set([...S.keepSeats, mySeat])];
      sfx.place();
      sendAction({ t: 'keep', card: num, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.keepPicks[seat] = num;
    if (!S.keepSeats.includes(seat)) S.keepSeats.push(seat);
    sfx.place();

    if (S.participants.every((x) => S.keepPicks[x.seat] != null)) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const counts = {};
    for (const p of S.participants) {
      const k = S.keepPicks[p.seat];
      counts[k] = (counts[k] || 0) + 1;
    }
    const uniques = S.participants.filter((p) => counts[S.keepPicks[p.seat]] === 1);
    let winSeat = null;
    let winCard = null;
    if (uniques.length) {
      uniques.sort((a, b) => S.keepPicks[a.seat] - S.keepPicks[b.seat]);
      winSeat = uniques[0].seat;
      winCard = S.keepPicks[winSeat];
      uniques[0].score += 3;
    }

    const details = S.participants.map((p) => {
      const pair = S.shownPairs[p.seat] || [];
      const kept = S.keepPicks[p.seat];
      const dropped = pair.find((x) => x !== kept);
      // 사용한 최종 카드 1장만 손에서 소모
      p.hand = p.hand.filter((x) => x !== kept);
      return {
        seat: p.seat,
        name: p.name,
        pair,
        kept,
        dropped,
        clashed: counts[kept] > 1,
        won: p.seat === winSeat,
        score: p.score,
      };
    });

    const headline = winSeat
      ? `🏆 최저 단독 숫자 [${winCard}] · ${pOf(winSeat).name} 라운드 승리 (+3점)!`
      : `💥 전원 숫자 중복 상쇄! 이번 라운드 승자 없음.`;
    if (winSeat) sfx.point();
    else sfx.draw();

    S.lastReveal = { round: S.round, winSeat, winCard, headline, details };

    if (S.round >= S.roundsTotal) {
      const top = Math.max(...S.participants.map((p) => p.score));
      S.winners = S.participants.filter((p) => p.score === top).map((p) => p.seat);
      S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
      S.phase = 'end';
      recordEnd();
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
    }
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'minusone',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.roundsTotal, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => p.score));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'minusone',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.score,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    return {
      gameId: 'minusone',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      pairSeats: S.pairSeats,
      shownPairs: S.phase === 'pick2' ? {} : S.shownPairs,
      keepSeats: S.keepSeats,
      lastReveal: (S.phase === 'pick2' || S.phase === 'drop1') ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'minusone' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    const prevPhase = S.phase;
    S.phase = snap.phase || 'pick2';
    S.roundsTotal = snap.roundsTotal || 6;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.pairSeats = Array.isArray(snap.pairSeats) ? snap.pairSeats : [];
    S.shownPairs = snap.shownPairs || {};
    S.keepSeats = Array.isArray(snap.keepSeats) ? snap.keepSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (prevPhase !== S.phase) S.selTwo = [];
    if (wasEnd && S.phase === 'pick2') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'minusone',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { rounds: S.roundsTotal, winners: S.winners },
      });
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '하나 빼기 연결 중', '호스트가 1~9 숫자 카드를 분배하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MINUS ONE · 2~6P</div><h1>하나 빼기</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">TWO-STAGE UNIQUE LOWEST</span>
            <h2>2장을 보여주고, 상대의 눈을 읽어 1장을 빼라</h2>
            <p>1~9 카드 중 2장을 동시 공개한 뒤, 전원의 후보를 보고 최종 1장만 남깁니다. 중복 숫자는 상쇄되며, 살아남은 [가장 낮은 단독 숫자]가 +3점을 가져갑니다!</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const isP2 = S.phase === 'pick2';
    const isD1 = S.phase === 'drop1';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const me = pOf(mySeat);
    const doneP2 = isP2 && S.pairSeats.includes(mySeat);
    const doneD1 = isD1 && S.keepSeats.includes(mySeat);
    const canP2 = isP2 && !doneP2 && !actSync.isLocked();
    const canD1 = isD1 && !doneD1 && !actSync.isLocked();
    const myPair = S.shownPairs[mySeat] || [];
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => b.score - a.score);
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">MINUS ONE · R${S.round}/${S.roundsTotal}</div><h1>하나 빼기</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML((canP2 || canD1)
        ? { state: 'mine', label: canP2 ? '1단계 · 2장 제시' : '2단계 · 하나 빼기', detail: canP2 ? '후보 카드 2장을 골라 제출하세요' : '상대 후보를 보고 최종 남길 1장을 선택하세요 (나머지 1장은 복귀)' }
        : { state: 'wait', label: isRev ? '라운드 정산' : '제출 완료', detail: isRev ? (rev ? rev.headline : '') : '다른 참가자들의 선택을 기다리는 중…' })}

      ${(isP2 || isD1) && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${isP2 ? '1단계' : '2단계'}</span>
      </div>` : ''}

      <div class="mo-rule-bar">🏆 승리 조건: 중복 상쇄 후 <b>가장 낮은 단독 숫자 (+3점)</b></div>

      ${canP2 ? `<div class="pb-panel">
        <span class="pb-lbl">내 남은 카드 (${me.hand.length}장) — 후보 2장 선택 (${S.selTwo.length}/2)</span>
        <div class="mo-hand">
          ${me.hand.map((n) => `<button type="button" class="btn btn-sm ${S.selTwo.includes(n) ? 'btn-gold' : 'btn-ghost'} mo-cbtn" data-mcard="${n}">${n}</button>`).join('')}
        </div>
        <button type="button" class="btn btn-gold btn-lg btn-block" data-mact="submit2" ${S.selTwo.length !== 2 ? 'disabled' : ''}>2장 제시 확정 (${S.selTwo.join(' · ') || '—'})</button>
      </div>` : ''}

      ${isD1 ? `<div class="pb-panel">
        <span class="pb-lbl">테이블 공개 후보 (2장씩)</span>
        <div class="mo-pairs">
          ${S.participants.map((p) => {
            const pr = S.shownPairs[p.seat] || [];
            return `<div class="mo-pair-row ${p.seat === mySeat ? 'is-me' : ''}">
              <b>${esc(p.name)}</b>
              <span>${pr.map((n) => `<i class="hs-card">${n}</i>`).join('')}</span>
            </div>`;
          }).join('')}
        </div>
        ${canD1 ? `<span class="pb-lbl" style="margin-top:4px">최종 남길 1장 선택 (다른 1장은 하나 빼기로 손에 복귀!)</span>
        <div class="pb-acts">
          ${myPair.map((n) => `<button type="button" class="btn btn-gold btn-lg" data-mkeep="${n}">[${n}] 남기기</button>`).join('')}
        </div>` : ''}
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="sp-rev-list">
          ${rev.details.map((d) => `<div class="sp-rev-row ${d.won ? 'is-win' : ''}">
            <b>${esc(d.name)}</b>
            <span>후보 [${d.pair.join('·')}] → 최종 <b>${d.kept}</b>${d.clashed ? ' 💥상쇄' : ''}</span>
            <em>${d.won ? '+3⭐' : '0'}</em>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isP2 ? S.pairSeats.includes(p.seat) : (isD1 ? S.keepSeats.includes(p.seat) : false);
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">⭐ ${p.score}점</span>
            </div>
            <div class="soc-p-sub">${(isP2 || isD1) ? (done ? '선택 완료 ✓' : '고민 중…') : `남은 카드 ${p.hand.length}장`}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 1위`}</h2>
        <p class="rc-sub">${S.roundsTotal}라운드 종료 · 최다 ${pOf(S.winners[0]).score}점</p>
        <div class="rc-btns">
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
      if (a === 'rules') { openRules('minusone'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('minusone', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }
    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 6; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }
    const mc = e.target.closest('[data-mcard]');
    if (mc && S.phase === 'pick2') {
      const n = Number(mc.dataset.mcard);
      sfx.tap();
      if (S.selTwo.includes(n)) S.selTwo = S.selTwo.filter((x) => x !== n);
      else if (S.selTwo.length < 2) S.selTwo = [...S.selTwo, n].sort((a, b) => a - b);
      else S.selTwo = [S.selTwo[1], n].sort((a, b) => a - b);
      paint();
      return;
    }
    const ma = e.target.closest('[data-mact="submit2"]');
    if (ma && !ma.disabled && S.phase === 'pick2') {
      submitPair(mySeat, S.selTwo);
      return;
    }
    const mk = e.target.closest('[data-mkeep]');
    if (mk && S.phase === 'drop1') {
      submitKeep(mySeat, Number(mk.dataset.mkeep));
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'pick2' && act.seat) ok = submitPair(act.seat, act.pair);
        else if (act.t === 'keep' && act.seat) ok = submitKeep(act.seat, act.card);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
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
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
