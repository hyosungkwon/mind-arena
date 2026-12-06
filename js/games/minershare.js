/* ==========================================================================
   games/minershare.js — 광부 게임 (MINER'S SHARE · 더 지니어스 S3 · 3~8인)
   · 매 라운드 광산 매장량(💎·🥇·🥈 보석 총액 + 💣폭탄 위험도)이 공개!
   · 각자 [⛏️ 광부 출동] 또는 [👀 구경꾼 배당 요구 (1~4G)] 중 동시 비밀 선택!
   · 폭탄 폭발 시 광부 전원 -3G / 구경꾼 전원 +2G!
   · 채굴 성공 시 구경꾼 요구 총합 ≤ 채굴액 45%면 구경꾼 전원 수령 + 광부 잔액 분배!
     요구 총합이 45% 초과면 욕심 과다로 구경꾼 0G, 광부들이 채굴액 100% 독식!
   · AI 대전 / 온라인 3~8인 + 빈 좌석 AI 채우기 (비밀 선택 마스킹 + actSeq)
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

const SEAT_COUNTS = [3, 4, 5, 6, 7, 8];
const ROUND_OPTIONS = [5, 6, 8];
const TIMER_OPTIONS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

function genMine(seatsCount) {
  const rich = 14 + Math.floor(Math.random() * (seatsCount * 3 + 4));
  const bombPct = [15, 20, 25, 35, 45][Math.floor(Math.random() * 5)];
  const ores = [];
  let rem = rich;
  while (rem >= 6) { ores.push('💎'); rem -= 6; }
  while (rem >= 3) { ores.push('🥇'); rem -= 3; }
  while (rem >= 1) { ores.push('🥈'); rem -= 1; }
  return { totalValue: rich, bombPct, ores: ores.slice(0, 10) };
}

function pickAiChoice(mine, persona) {
  const riskTol = persona === 'aggressive' ? 40 : persona === 'cautious' ? 22 : 30;
  const goMine = mine.bombPct <= riskTol ? Math.random() < 0.72 : Math.random() < 0.35;
  if (goMine) return { role: 'miner', ask: 0 };
  const ask = persona === 'aggressive' ? (Math.random() < 0.5 ? 3 : 4)
    : persona === 'cautious' ? (Math.random() < 0.6 ? 1 : 2)
      : (1 + Math.floor(Math.random() * 4));
  return { role: 'watch', ask };
}

export function mountMinerShare(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('minershare');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'pick' | 'reveal' | 'end'
    seatsCount: Math.max(3, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 5)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 30) : (prefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, gold }
    hasBots: false,
    round: 1,
    mine: null,
    choices: {}, // host secret { seat: { role:'miner'|'watch', ask } }
    choiceSeats: [],
    lastResult: null,
    feed: [],
    winner: null,
  };

  function canPickNow() {
    if (dead || isSpec || S.phase !== 'pick') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!S.participants.find((p) => p.seat === mySeat) && !S.choiceSeats.includes(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'pick') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!S.choices[p.seat]) {
          S.choices[p.seat] = { role: 'miner', ask: 0 };
          if (!S.choiceSeats.includes(p.seat)) S.choiceSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미선택 좌석 광부 출동 처리', 1600);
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
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(3, Math.min(8, Number(S.seatsCount) || 5));
    const seats = SEAT_ORDER.slice(0, cnt);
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, gold: 10 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, gold: 10 });
        }
      }
      if (list.length < 3) {
        for (let i = list.length; i < 3; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, gold: 10 });
        }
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
      gold: 10,
    }));
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.lastResult = null;
    S.winner = null;
    S.feed = [`광부 게임 시작! ${S.roundsTotal}라운드 채굴·배당 심리전 (초기 10G)`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound();
  }

  function startRound() {
    S.phase = 'pick';
    S.mine = genMine(S.participants.length);
    S.choices = {};
    S.choiceSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        S.choices[p.seat] = pickAiChoice(S.mine, S.persona);
        S.choiceSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitChoice(seat, role, rawAsk) {
    if (dead || S.phase !== 'pick') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.choices[seat]) return false;
    const r = role === 'watch' ? 'watch' : 'miner';
    const ask = r === 'watch' ? Math.max(1, Math.min(4, Math.round(Number(rawAsk) || 1))) : 0;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.choiceSeats = [...S.choiceSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'pick', role: r, ask, seq });
      paint();
      return true;
    }

    S.choices[seat] = { role: r, ask };
    if (!S.choiceSeats.includes(seat)) S.choiceSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => !!S.choices[p.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const miners = S.participants.filter((p) => S.choices[p.seat].role === 'miner');
    const watchers = S.participants.filter((p) => S.choices[p.seat].role === 'watch');
    const exploded = miners.length > 0 && Math.random() * 100 < S.mine.bombPct;
    const cap = Math.floor(S.mine.totalValue * 0.45);
    const totalAsk = watchers.reduce((acc, p) => acc + S.choices[p.seat].ask, 0);
    const greedyFail = !exploded && watchers.length > 0 && totalAsk > cap;

    const entries = [];
    let summary = '';

    if (miners.length === 0) {
      summary = '⛏️ 아무도 채굴하지 않아 광산 폐쇄 (전원 0G)';
      for (const p of S.participants) entries.push({ seat: p.seat, name: p.name, ...S.choices[p.seat], delta: 0 });
    } else if (exploded) {
      summary = `💥 광산 폭발! 광부 전원 -3G · 구경꾼 전원 +2G`;
      for (const p of S.participants) {
        const ch = S.choices[p.seat];
        const delta = ch.role === 'miner' ? -3 : 2;
        p.gold = Math.max(0, p.gold + delta);
        entries.push({ seat: p.seat, name: p.name, ...ch, delta });
      }
      sfx.error();
    } else {
      const watchPaid = greedyFail ? 0 : totalAsk;
      const minerPool = Math.max(0, S.mine.totalValue - watchPaid);
      const perMiner = Math.floor(minerPool / miners.length);
      summary = greedyFail
        ? `💎 채굴 성공(${S.mine.totalValue}G)! 구경꾼 요구(${totalAsk}G > 한도 ${cap}G) 결렬 → 광부 각 +${perMiner}G 독식!`
        : `💎 채굴 성공(${S.mine.totalValue}G)! 배당 타결(${totalAsk}G/${cap}G) → 광부 각 +${perMiner}G`;
      for (const p of S.participants) {
        const ch = S.choices[p.seat];
        const delta = ch.role === 'miner' ? perMiner : (greedyFail ? 0 : ch.ask);
        p.gold += delta;
        entries.push({ seat: p.seat, name: p.name, ...ch, delta });
      }
      sfx.point();
    }

    S.lastResult = { round: S.round, exploded, greedyFail, cap, totalAsk, summary, entries };
    S.feed.push(`R${S.round}: ${summary}`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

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
    const sorted = S.participants.slice().sort((a, b) => b.gold - a.gold);
    const top = sorted[0].gold;
    const tops = sorted.filter((p) => p.gold === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'minershare',
        winner: S.winner,
        participants: sorted.map((p) => ({ ...p, score: p.gold })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const opp = sorted.find((p) => p.seat !== 'A') || sorted[0];
      addMatch({
        gameId: 'minershare',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.gold,
        scoreB: opp.gold,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.roundsTotal, seats: S.participants.length, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'minershare',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      mine: S.mine,
      choiceSeats: S.choiceSeats.slice(),
      lastResult: S.lastResult,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'minershare' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.roundsTotal = snap.roundsTotal;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p })) : [];
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.mine = snap.mine || null;
    S.choiceSeats = Array.isArray(snap.choiceSeats) ? snap.choiceSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'pick') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'minershare',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.gold })),
        hasBots: S.hasBots,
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
      renderConnecting(root, '광부 게임 연결 중', '호스트가 광산 매장량을 조사하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MINER'S SHARE · 3~8P</div><h1>광부 게임</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">MINERS VS WATCHERS · SHARE NEGOTIATION</span>
            <h2>위험을 짊어질 광부인가, 몫을 노릴 구경꾼인가</h2>
            <p>매 라운드 매장량과 폭탄 위험도를 보고 <b>⛏️광부 출동</b> 또는 <b>👀구경꾼 배당 요구(1~4G)</b>를 선택합니다.<br>구경꾼 요구 합이 매장량 45%를 넘기면 협상 결렬(구경꾼 0G · 광부 독식)!</p>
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
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">광부 게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCan = canPickNow();
    const ranked = S.participants.slice().sort((a, b) => b.gold - a.gold);
    const cap = S.mine ? Math.floor(S.mine.totalValue * 0.45) : 0;

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 채굴 · 분배 결과`, detail: isHost ? '결과를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 광부 vs 구경꾼 선택`, detail: `매장량 ${S.mine?.totalValue}G · 폭탄 위험 ${S.mine?.bombPct}% · 구경꾼 배당한도 ${cap}G` })
          : turnBannerHTML({ state: 'wait', label: '선택 완료', detail: isSpec ? '참가자들이 역할과 배당을 결정 중…' : '다른 참가자들의 선택을 기다리는 중…' });

    const seatsHtml = `<div class="fhl-seats">
      ${ranked.map((p, i) => `
        <div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'pick' && S.choiceSeats.includes(p.seat) ? 'is-done' : ''}">
          <span class="fhl-sname">${i + 1}. ${esc(p.name)}</span>
          <b>${p.gold}G</b>
          <small>${S.phase === 'pick' && S.choiceSeats.includes(p.seat) ? '선택✓' : ''}</small>
        </div>`).join('')}
    </div>`;

    const mineHtml = S.mine ? `
      <div class="h13-scale">
        <div class="h13-head">
          <span>⛏️ 이번 광산 매장량 <b>${S.mine.totalValue}G</b> (배당 한도 ${cap}G)</span>
          <b style="color:var(--crimson)">💣 폭발 ${S.mine.bombPct}%</b>
        </div>
        <div class="h13-stones">${S.mine.ores.map((o) => `<span class="h13-st">${o}</span>`).join('')}</div>
      </div>` : '';

    const pickUi = S.phase === 'pick' ? (
      myCan ? `
        <div class="h13-acts">
          <button type="button" class="btn btn-gold btn-lg btn-block" data-mine-pick="miner:0">⛏️ 광부로 채굴 출동 (성공 시 균등분배 · 폭발 시 -3G)</button>
          <div class="h13-ahead">👀 구경꾼으로 배당 요구 (폭발 시 +2G · 합 &gt; ${cap}G면 결렬 0G)</div>
          <div class="h13-wbtns">
            ${[1, 2, 3, 4].map((g) => `<button type="button" class="btn btn-ghost" data-mine-pick="watch:${g}">+${g}G 요구</button>`).join('')}
          </div>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 광부/구경꾼을 고르는 중입니다…' : '선택을 마쳤습니다. 개찰을 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 정산</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.lastResult.entries.map((e) => `
          <div class="fhl-erow ${e.delta > 0 ? 'is-win' : ''}">
            <b>${esc(e.name)}</b>
            <span>${e.role === 'miner' ? '⛏️ 광부 출동' : `👀 구경꾼 (${e.ask}G 요구)`}</span>
            <small>${e.delta >= 0 ? `+${e.delta}G` : `${e.delta}G`}</small>
          </div>`).join('')}
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${S.roundsTotal})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위!' : `${esc(ranked[0].name)} 최종 우승!`}</h2>
        <p>${ranked.slice(0, 4).map((p, i) => `${i + 1}위 ${esc(p.name)} ${p.gold}G`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">MINER'S SHARE · ${S.participants.length}P</div><h1>광부 게임 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'pick' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">광부 / 구경꾼</span>
      </div>` : ''}
      ${seatsHtml}
      ${mineHtml}
      ${resultHtml}
      ${pickUi}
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
      if (a === 'rules') { openRules('minershare'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('minershare', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 5; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 6; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const mp = e.target.closest('[data-mine-pick]');
    if (mp && canPickNow()) {
      const [role, askStr] = mp.dataset.minePick.split(':');
      submitChoice(mySeat, role, Number(askStr) || 0);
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
          const ok = submitChoice(act.seat, act.role, Number(act.ask) || 0);
          if (!ok) { actSync.rejectHost(act, '선택할 수 없습니다'); publishState(makeSnapshot()); }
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
