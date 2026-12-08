/* ==========================================================================
   games/garnetthief.js — 가넷도둑 (GARNET THIEF · 더 지니어스 S4 · 4~8인)
   · 매 라운드 금고에 쌓인 보석(가넷)을 노리고 4캐릭터 중 1장을 동시 비밀 선택!
     🕶️ 마피아: 경찰이 0명일 때 금고 보석 독식/균등 분배 (경찰에게 걸리면 -2 벌금!)
     🚔 경찰:   마피아 1명 이상이면 전원 체포 → 금고 보석 + 벌금 분배 (마피아 0명이면 0)
     🤝 카르텔: 2명 이상 함께 선택 시 안정 배당 각 +3 (혼자면 +1)
     🪙 거지:   체포 없는 라운드에 안전 구걸 +2 (단속 발동 시 +1)
   · AI 대전 / 온라인 최대 8인 실시간 (비밀 선택 마스킹 + createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [4, 5, 6, 7, 8];
const ROUND_OPTS = [5, 6, 8];
const TIMER_OPTS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

export const ROLES = [
  { id: 'mafia',  ico: '🕶️', name: '마피아', desc: '경찰 0명이면 금고 독식 · 적발 시 -2' },
  { id: 'police', ico: '🚔', name: '경찰',   desc: '마피아 체포 시 금고+벌금 획득' },
  { id: 'cartel', ico: '🤝', name: '카르텔', desc: '2명 이상 함께면 안정 +3 (단독 +1)' },
  { id: 'beggar', ico: '🪙', name: '거지',   desc: '충돌 없는 라운드 +2 · 단속 시 +1' },
];
const ROLE_MAP = Object.fromEntries(ROLES.map((r) => [r.id, r]));

function pickBotRole(vault, round, lastReveal, persona) {
  const r = Math.random();
  const prevCops = lastReveal ? lastReveal.counts.police : 0;
  const prevMafia = lastReveal ? lastReveal.counts.mafia : 0;
  if (persona === 'aggressive') {
    if (vault >= 12 && prevCops === 0 && r < 0.48) return 'mafia';
    if (prevMafia >= 2 && r < 0.5) return 'police';
    return r < 0.35 ? 'mafia' : (r < 0.65 ? 'police' : (r < 0.85 ? 'cartel' : 'beggar'));
  }
  if (persona === 'cautious') {
    if (r < 0.38) return 'cartel';
    if (r < 0.65) return 'beggar';
    return prevMafia >= 1 ? 'police' : 'mafia';
  }
  // bluffer
  const ids = ['mafia', 'police', 'cartel', 'beggar'];
  return ids[Math.floor(Math.random() * ids.length)];
}

export function mountGarnetThief(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('garnetthief');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'pick' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(8, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 5)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, garnets }
    hasBots: false,
    round: 1,
    vault: 8,
    carryVault: 0,
    picks: {}, // 호스트 전용 비밀 선택
    pickedSeats: [],
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, garnets: 0 };
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'pick' || (isOnline && !isHost)) return;
      S.participants.filter((p) => !p.isBot && !S.picks[p.seat]).forEach((p) => {
        S.picks[p.seat] = 'beggar';
        if (!S.pickedSeats.includes(p.seat)) S.pickedSeats.push(p.seat);
      });
      toast('시간 초과 · 미선택 참가자 거지 자동 선택', 1400);
      resolveRound();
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
    if (dead || S.phase !== 'pick' || !S.timerSec || (isOnline && !isHost)) {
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

  function buildParticipants() {
    const cnt = Math.max(4, Math.min(8, S.seatsCount));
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
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, garnets: 3 });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, garnets: 3 }); }
      }
      while (list.length < 4) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, garnets: 3 });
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
      garnets: 3,
    }));
    S.hasBots = true;
  }

  function startMatch() {
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    buildParticipants();
    S.round = 1;
    S.carryVault = 0;
    S.lastReveal = null;
    S.winner = null;
    S.winners = [];
    S.recorded = false;
    beginRound();
  }

  function beginRound() {
    S.picks = {};
    S.pickedSeats = [];
    const fresh = 6 + S.round * 2; // 8, 10, 12, 14...
    S.vault = fresh + S.carryVault;
    S.carryVault = 0;
    S.phase = 'pick';

    for (const p of S.participants) {
      if (p.isBot) {
        S.picks[p.seat] = pickBotRole(S.vault, S.round, S.lastReveal, S.persona);
        S.pickedSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitPick(seat, roleId) {
    if (dead || S.phase !== 'pick' || !ROLE_MAP[roleId]) return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.picks[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pickedSeats = [...new Set([...S.pickedSeats, mySeat])];
      sfx.place();
      sendAction({ t: 'pick', role: roleId, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.picks[seat] = roleId;
    if (!S.pickedSeats.includes(seat)) S.pickedSeats.push(seat);
    sfx.place();

    if (S.participants.every((x) => !!S.picks[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const groups = { mafia: [], police: [], cartel: [], beggar: [] };
    for (const p of S.participants) {
      const r = S.picks[p.seat] || 'beggar';
      groups[r].push(p);
    }

    const deltas = {};
    S.participants.forEach((p) => { deltas[p.seat] = 0; });

    let headline = '';
    let nextCarry = 0;
    const busted = groups.mafia.length > 0 && groups.police.length > 0;

    if (busted) {
      let finePool = 0;
      groups.mafia.forEach((m) => {
        const fine = Math.min(2, m.garnets);
        deltas[m.seat] -= fine;
        finePool += fine;
      });
      const totalCopLoot = S.vault + finePool;
      const each = Math.floor(totalCopLoot / groups.police.length);
      nextCarry = totalCopLoot - each * groups.police.length;
      groups.police.forEach((c) => { deltas[c.seat] += each; });
      headline = `🚔 단속 대성공! 경찰 ${groups.police.length}명이 마피아 ${groups.mafia.length}명을 체포 (+${each}보석)!`;
      sfx.point();
    } else if (groups.mafia.length > 0) {
      const each = Math.floor(S.vault / groups.mafia.length);
      nextCarry = S.vault - each * groups.mafia.length;
      groups.mafia.forEach((m) => { deltas[m.seat] += each; });
      headline = `🕶️ 완전 범죄! 경찰 없음 — 마피아 ${groups.mafia.length}명이 금고 ${S.vault}보석 강탈 (+${each})!`;
      sfx.point();
    } else {
      nextCarry = Math.min(12, Math.floor(S.vault / 2));
      headline = `🕊️ 마피아 없음! 금고 ${nextCarry}보석이 다음 라운드로 이월됩니다.`;
      sfx.draw();
    }

    // 카르텔 & 거지 정산
    const cartelGain = groups.cartel.length >= 2 ? 3 : 1;
    groups.cartel.forEach((c) => { deltas[c.seat] += cartelGain; });
    const beggarGain = busted ? 1 : 2;
    groups.beggar.forEach((b) => { deltas[b.seat] += beggarGain; });

    const details = S.participants.map((p) => {
      const r = S.picks[p.seat] || 'beggar';
      const d = deltas[p.seat];
      p.garnets = Math.max(0, p.garnets + d);
      return { seat: p.seat, name: p.name, role: r, delta: d, garnets: p.garnets };
    });

    S.carryVault = nextCarry;
    S.lastReveal = {
      round: S.round,
      vault: S.vault,
      nextCarry,
      headline,
      counts: {
        mafia: groups.mafia.length,
        police: groups.police.length,
        cartel: groups.cartel.length,
        beggar: groups.beggar.length,
      },
      details,
    };

    if (S.round >= S.roundsTotal) {
      const top = Math.max(...S.participants.map((p) => p.garnets));
      S.winners = S.participants.filter((p) => p.garnets === top).map((p) => p.seat);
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
          gameId: 'garnetthief',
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
    const bestOther = Math.max(...others.map((p) => p.garnets));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'garnetthief',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.garnets,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    return {
      gameId: 'garnetthief',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      vault: S.vault,
      carryVault: S.carryVault,
      pickedSeats: S.pickedSeats,
      lastReveal: S.phase === 'pick' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'garnetthief' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'pick';
    S.roundsTotal = snap.roundsTotal || 6;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.vault = snap.vault || 8;
    S.carryVault = snap.carryVault || 0;
    S.pickedSeats = Array.isArray(snap.pickedSeats) ? snap.pickedSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'pick') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'garnetthief',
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
      renderConnecting(root, '가넷도둑 연결 중', '호스트가 보석 금고를 열고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">GARNET THIEF · 4~8P</div><h1>가넷도둑</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HEIST ROLE BLUFFING</span>
            <h2>마피아·경찰·카르텔·거지, 네 역할의 눈치전</h2>
            <p>매 라운드 금고에 쌓이는 보석을 두고 4캐릭터 중 1장을 비밀 선택합니다. 경찰 없는 틈에 금고를 털 것인가, 마피아를 낚아 체포할 것인가!</p>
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

    const isPick = S.phase === 'pick';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const already = isPick && S.pickedSeats.includes(mySeat);
    const canPick = isPick && !already && !actSync.isLocked();
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => b.garnets - a.garnets);
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">GARNET THIEF · R${S.round}/${S.roundsTotal}</div><h1>가넷도둑</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canPick
        ? { state: 'mine', label: '역할 선택', detail: '이번 라운드에 연기할 캐릭터 1장을 비밀 선택하세요' }
        : { state: 'wait', label: isRev ? '정산 결과' : '선택 완료', detail: isRev ? (rev ? rev.headline : '') : '다른 참가자들의 선택을 기다리는 중…' })}

      ${isPick && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">R${S.round}</span>
      </div>` : ''}

      <div class="gt-vault">
        <span>💎 이번 라운드 보석 금고</span>
        <b>${isPick ? S.vault : (rev ? rev.vault : S.vault)} 보석</b>
        ${rev && rev.nextCarry > 0 ? `<small>다음 라운드 이월 +${rev.nextCarry}</small>` : ''}
      </div>

      ${canPick ? `<div class="gt-roles">
        ${ROLES.map((r) => `<button type="button" class="gt-role-btn" data-role="${r.id}">
          <span class="gt-r-top"><i>${r.ico}</i><b>${esc(r.name)}</b></span>
          <small>${esc(r.desc)}</small>
        </button>`).join('')}
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="sp-rev-list">
          ${rev.details.map((d) => {
            const rm = ROLE_MAP[d.role] || ROLES[3];
            return `<div class="sp-rev-row ${d.delta > 0 ? 'is-win' : ''}">
              <b>${esc(d.name)}</b>
              <span>${rm.ico} ${esc(rm.name)}</span>
              <em>${d.delta >= 0 ? `+${d.delta}` : d.delta}💎</em>
            </div>`;
          }).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isPick && S.pickedSeats.includes(p.seat);
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">💎 ${p.garnets}</span>
            </div>
            <div class="soc-p-sub">${isPick ? (done ? '역할 확정 ✓' : '고민 중…') : `보유 ${p.garnets}보석`}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 1위`}</h2>
        <p class="rc-sub">${S.roundsTotal}라운드 종료 · 최다 보유 ${pOf(S.winners[0]).garnets}보석</p>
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
      if (a === 'rules') { openRules('garnetthief'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('garnetthief', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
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
      return;
    }
    const rBtn = e.target.closest('[data-role]');
    if (rBtn && S.phase === 'pick') {
      submitPick(mySeat, rBtn.dataset.role);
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
        if (act.t === 'pick' && act.seat) ok = submitPick(act.seat, act.role);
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
