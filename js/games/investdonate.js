/* ==========================================================================
   games/investdonate.js — 투자와 기부 (INVEST & DONATE · 더 지니어스 S3 · 4~8인)
   · 매 라운드 지급된 10G를 🏢 기업 투자(0~10G) + 💝 사회 기부(남은 금액)로 비밀 분배!
   · 최다 투자자(과반 동률 제외) → 🏢 대주주 표식(+1) 획득!
   · 최저 기부자 → 💸 수전노 표식(+1) 획득!
   · 최종 점수 = 대주주 표식 × 2 - 수전노 표식 × 2 (최다 수전노는 추가 -2점 페널티!)
   · AI 대전 / 온라인 4~8인 + 빈 좌석 AI 채우기 (비밀 분배 마스킹 + actSeq)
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
const ROUND_OPTIONS = [5, 6, 8];
const TIMER_OPTIONS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];
const BUDGET = 10;

function pickAiInvest(p, persona) {
  // 수전노가 이미 많으면 기부를 늘리고, 적으면 대주주 노리기
  if (p.miser >= 2 && Math.random() < 0.65) return Math.floor(Math.random() * 4);
  if (persona === 'aggressive') return 6 + Math.floor(Math.random() * 5); // 6~10
  if (persona === 'cautious') return 3 + Math.floor(Math.random() * 5); // 3~7
  return Math.floor(Math.random() * 11); // 0~10
}

function scoreStandings(participants) {
  const maxMiser = Math.max(...participants.map((p) => p.miser));
  return participants.map((p) => {
    const worstMiserPen = maxMiser > 0 && p.miser === maxMiser ? -2 : 0;
    const total = p.major * 2 - p.miser * 2 + worstMiserPen;
    return { ...p, worstMiserPen, total };
  }).sort((a, b) => b.total - a.total || b.major - a.major || a.miser - b.miser);
}

export function mountInvestDonate(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('investdonate');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'alloc' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 6)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 30) : (prefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, major, miser }
    hasBots: false,
    round: 1,
    allocs: {}, // host secret { seat: investAmt }
    allocSeats: [],
    draftInvest: 5,
    lastResult: null,
    feed: [],
    winner: null,
  };

  function canAllocNow() {
    if (dead || isSpec || S.phase !== 'alloc') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!S.participants.find((p) => p.seat === mySeat) && !S.allocSeats.includes(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'alloc') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (S.allocs[p.seat] == null) {
          S.allocs[p.seat] = 5;
          if (!S.allocSeats.includes(p.seat)) S.allocSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미배분 좌석 5:5 자동 제출', 1600);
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
    if (dead || S.phase !== 'alloc' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(4, Math.min(8, Number(S.seatsCount) || 6));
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, major: 0, miser: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, major: 0, miser: 0 });
        }
      }
      if (list.length < 4) {
        for (let i = list.length; i < 4; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, major: 0, miser: 0 });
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
      major: 0,
      miser: 0,
    }));
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.lastResult = null;
    S.winner = null;
    S.feed = [`투자와 기부 시작! 매 라운드 10G를 투자·기부로 분배 (${S.roundsTotal}R)`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound();
  }

  function startRound() {
    S.phase = 'alloc';
    S.allocs = {};
    S.allocSeats = [];
    S.draftInvest = 5;
    for (const p of S.participants) {
      if (p.isBot) {
        S.allocs[p.seat] = pickAiInvest(p, S.persona);
        S.allocSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitAlloc(seat, rawInvest) {
    if (dead || S.phase !== 'alloc') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.allocs[seat] != null) return false;
    const inv = Math.max(0, Math.min(BUDGET, Math.round(Number(rawInvest) || 0)));

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.allocSeats = [...S.allocSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'alloc', inv, seq });
      paint();
      return true;
    }

    S.allocs[seat] = inv;
    if (!S.allocSeats.includes(seat)) S.allocSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => S.allocs[p.seat] != null)) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const list = S.participants.map((p) => {
      const inv = S.allocs[p.seat];
      const don = BUDGET - inv;
      return { p, inv, don };
    });
    const maxInv = Math.max(...list.map((x) => x.inv));
    const minDon = Math.min(...list.map((x) => x.don));
    const maxInvHolders = list.filter((x) => x.inv === maxInv);
    const minDonHolders = list.filter((x) => x.don === minDon);
    const validMajor = maxInv > 0 && maxInvHolders.length <= Math.floor(S.participants.length / 2);
    const validMiser = minDon < BUDGET && minDonHolders.length < S.participants.length;

    const entries = list.map(({ p, inv, don }) => {
      const gotMajor = validMajor && inv === maxInv;
      const gotMiser = validMiser && don === minDon;
      if (gotMajor) p.major += 1;
      if (gotMiser) p.miser += 1;
      return { seat: p.seat, name: p.name, inv, don, gotMajor, gotMiser };
    });

    const majNames = entries.filter((e) => e.gotMajor).map((e) => e.name).join('·') || '없음(과반동률)';
    const misNames = entries.filter((e) => e.gotMiser).map((e) => e.name).join('·') || '없음';
    const summary = `🏢 대주주(${maxInv}G): ${majNames} · 💸 수전노(기부 ${minDon}G): ${misNames}`;
    S.lastResult = { round: S.round, summary, entries };
    S.feed.push(`R${S.round}: ${summary}`);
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
    const ranked = scoreStandings(S.participants);
    const top = ranked[0].total;
    const tops = ranked.filter((p) => p.total === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'investdonate',
        winner: S.winner,
        participants: ranked.map((p) => ({ ...p, score: p.total })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = ranked.find((x) => x.seat === 'A') || ranked[0];
      const opp = ranked.find((x) => x.seat !== 'A') || ranked[0];
      addMatch({
        gameId: 'investdonate',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.total,
        scoreB: opp.total,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.roundsTotal, seats: S.participants.length, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'investdonate',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      allocSeats: S.allocSeats.slice(),
      lastResult: S.lastResult,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'investdonate' || dead) return;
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
    S.allocSeats = Array.isArray(snap.allocSeats) ? snap.allocSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'alloc') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      const ranked = scoreStandings(S.participants);
      recordMultiOnlineMatchOnce(S, {
        gameId: 'investdonate',
        winner: S.winner,
        mySeat,
        participants: ranked.map((p) => ({ ...p, score: p.total })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '제출할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '투자와 기부 연결 중', '호스트가 라운드 자금을 배분하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">INVEST &amp; DONATE · 4~8P</div><h1>투자와 기부</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">MAJOR SHAREHOLDER VS MISER · 10G SPLIT</span>
            <h2>대주주는 노리되, 수전노는 피하라</h2>
            <p>매 라운드 지급되는 10G를 <b>🏢투자</b>와 <b>💝기부</b>로 비밀 분배합니다.<br>최다 투자자는 <b>대주주(+2점)</b>! 하지만 최저 기부자는 <b>수전노(-2점 · 최다 수전노 추가 -2점)</b>를 떠안습니다!</p>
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
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">투자와 기부 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCan = canAllocNow();
    const ranked = scoreStandings(S.participants);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 대주주 · 수전노 발표`, detail: isHost ? '결과를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 10G 비밀 분배`, detail: `투자 ${S.draftInvest}G / 기부 ${BUDGET - S.draftInvest}G` })
          : turnBannerHTML({ state: 'wait', label: '분배 완료', detail: isSpec ? '참가자들이 10G를 비밀 분배 중…' : '다른 참가자들의 분배를 기다리는 중…' });

    const seatsHtml = `<div class="fhl-seats">
      ${ranked.map((p, i) => `
        <div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'alloc' && S.allocSeats.includes(p.seat) ? 'is-done' : ''}">
          <span class="fhl-sname">${i + 1}. ${esc(p.name)}</span>
          <b>${p.total}점</b>
          <small>🏢${p.major} · 💸${p.miser}</small>
        </div>`).join('')}
    </div>`;

    const allocUi = S.phase === 'alloc' ? (
      myCan ? `
        <div class="ga-bid-box">
          <div class="ga-bid-head">
            <span>🏢 투자 <b data-id-inv>${S.draftInvest}G</b> · 💝 기부 <b data-id-don>${BUDGET - S.draftInvest}G</b></span>
            <span>총 10G</span>
          </div>
          <input type="range" class="ga-range" data-id-range min="0" max="10" step="1" value="${S.draftInvest}" aria-label="투자 금액">
          <div class="ga-presets">
            ${[0, 3, 5, 7, 10].map((v) => `<button type="button" class="btn btn-ghost btn-sm ${S.draftInvest === v ? 'is-active' : ''}" data-inv-pre="${v}">투자 ${v}:기부 ${10 - v}</button>`).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit-alloc">투자 ${S.draftInvest}G · 기부 ${BUDGET - S.draftInvest}G 비밀 제출</button>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 투자·기부를 분배 중입니다…' : '분배를 제출했습니다. 개찰을 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 개찰 결과</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.lastResult.entries.map((e) => `
          <div class="fhl-erow ${e.gotMajor ? 'is-win' : ''}">
            <b>${esc(e.name)}</b>
            <span>🏢투자 ${e.inv}G · 💝기부 ${e.don}G</span>
            <small>${e.gotMajor ? '🏢대주주' : ''}${e.gotMiser ? ' 💸수전노' : (!e.gotMajor ? '-' : '')}</small>
          </div>`).join('')}
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${S.roundsTotal})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위!' : `${esc(ranked[0].name)} 최종 우승!`}</h2>
        <p>${ranked.slice(0, 4).map((p, i) => `${i + 1}위 ${esc(p.name)} ${p.total}점(🏢${p.major}/💸${p.miser})`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">INVEST &amp; DONATE · ${S.participants.length}P</div><h1>투자와 기부 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'alloc' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">10G 분배</span>
      </div>` : ''}
      ${seatsHtml}
      ${resultHtml}
      ${allocUi}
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
      if (a === 'rules') { openRules('investdonate'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('investdonate', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit-alloc' && canAllocNow()) {
        submitAlloc(mySeat, S.draftInvest);
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 6; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 6; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const pre = e.target.closest('[data-inv-pre]');
    if (pre && canAllocNow()) {
      sfx.tap();
      S.draftInvest = Number(pre.dataset.invPre) || 0;
      paint();
    }
  }

  function onRootInput(e) {
    const rng = e.target.closest('[data-id-range]');
    if (!rng) return;
    S.draftInvest = Math.max(0, Math.min(BUDGET, Number(rng.value) || 0));
    const iEl = root.querySelector('[data-id-inv]');
    const dEl = root.querySelector('[data-id-don]');
    const btn = root.querySelector('[data-act="submit-alloc"]');
    if (iEl) iEl.textContent = `${S.draftInvest}G`;
    if (dEl) dEl.textContent = `${BUDGET - S.draftInvest}G`;
    if (btn) btn.textContent = `투자 ${S.draftInvest}G · 기부 ${BUDGET - S.draftInvest}G 비밀 제출`;
  }

  root.addEventListener('click', onRootClick);
  root.addEventListener('input', onRootInput);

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
        if (act.t === 'alloc' && act.seat) {
          const ok = submitAlloc(act.seat, Number(act.inv));
          if (!ok) { actSync.rejectHost(act, '분배할 수 없습니다'); publishState(makeSnapshot()); }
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
      root.removeEventListener('input', onRootInput);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
