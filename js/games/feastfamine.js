/* ==========================================================================
   games/feastfamine.js — 풍요와 기근 (FEAST & FAMINE · 더 지니어스 S1 · 4~8인)
   · 두 영토 — 🌾 풍요의 땅 vs 🏜️ 기근의 땅 동시 비밀 선택!
   · 풍요의 땅: 인원이 절반을 넘으면 공급 폭락(1인당 1빵)! 소수가 가면 대박 수확!
   · 기근의 땅: 공급은 적지만 소수(≤2명)가 가면 안정 고수익 + 보너스(+2빵)!
   · ⚔️ 2배 약탈(판당 2회): 같은 땅에 단독 약탈 시 수확 2배! 2명 이상 약탈 시 충돌 0빵!
   · AI 대전 / 온라인 4~8인 + 빈 좌석 AI 채우기 (선택 마스킹 + actSeq)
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

function pickAiChoice(p, persona) {
  const feastBias = persona === 'aggressive' ? 0.62 : persona === 'cautious' ? 0.42 : 0.52;
  const land = Math.random() < feastBias ? 'feast' : 'famine';
  const raidChance = p.raids > 0 ? (persona === 'aggressive' ? 0.4 : persona === 'bluffer' ? 0.32 : 0.18) : 0;
  const raid = Math.random() < raidChance;
  return { land, raid };
}

export function mountFeastFamine(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('feastfamine');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'pick' | 'reveal' | 'end'
    seatsCount: Math.max(4, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 6)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 6,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 30) : (prefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // { seat, pid, name, isBot, bread, raids }
    hasBots: false,
    round: 1,
    feastPool: 16,
    faminePool: 8,
    choices: {}, // host secret { seat: { land:'feast'|'famine', raid:boolean } }
    choiceSeats: [],
    lastResult: null,
    feed: [],
    winner: null,
  };

  function myP() {
    return S.participants.find((p) => p.seat === mySeat) || null;
  }

  function canPickNow() {
    if (dead || isSpec || S.phase !== 'pick') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!(myP() && !S.choiceSeats.includes(mySeat));
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'pick') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!S.choices[p.seat]) {
          S.choices[p.seat] = { land: 'famine', raid: false };
          if (!S.choiceSeats.includes(p.seat)) S.choiceSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미선택 좌석 기근의 땅 이동', 1600);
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, bread: 5, raids: 2 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, bread: 5, raids: 2 });
        }
      }
      if (list.length < 4) {
        for (let i = list.length; i < 4; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, bread: 5, raids: 2 });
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
      bread: 5,
      raids: 2,
    }));
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.lastResult = null;
    S.winner = null;
    S.feed = [`풍요와 기근 시작! 각자 🍞5 · ⚔️약탈 2회 · ${S.roundsTotal}라운드`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound();
  }

  function startRound() {
    S.phase = 'pick';
    const n = S.participants.length;
    S.feastPool = n * 2 + 4 + Math.floor(Math.random() * 4);
    S.faminePool = Math.max(6, n + 2 + Math.floor(Math.random() * 3));
    S.choices = {};
    S.choiceSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        S.choices[p.seat] = pickAiChoice(p, S.persona);
        S.choiceSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitChoice(seat, land, raid) {
    if (dead || S.phase !== 'pick') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || S.choices[seat]) return false;
    const cleanLand = land === 'feast' ? 'feast' : 'famine';
    const cleanRaid = !!raid && p.raids > 0;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.choiceSeats = [...S.choiceSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'pick', land: cleanLand, raid: cleanRaid, seq });
      paint();
      return true;
    }

    S.choices[seat] = { land: cleanLand, raid: cleanRaid };
    if (!S.choiceSeats.includes(seat)) S.choiceSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.choices[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const n = S.participants.length;
    const feastGroup = S.participants.filter((p) => S.choices[p.seat].land === 'feast');
    const famineGroup = S.participants.filter((p) => S.choices[p.seat].land === 'famine');
    const feastCrash = feastGroup.length > Math.floor(n / 2);

    const baseFor = (land) => {
      if (land === 'feast') {
        if (!feastGroup.length) return 0;
        return feastCrash ? 1 : Math.floor(S.feastPool / feastGroup.length);
      }
      if (!famineGroup.length) return 0;
      const bonus = famineGroup.length <= 2 ? 2 : 0;
      return Math.floor(S.faminePool / famineGroup.length) + bonus;
    };

    const feastRaiders = feastGroup.filter((p) => S.choices[p.seat].raid).length;
    const famineRaiders = famineGroup.filter((p) => S.choices[p.seat].raid).length;

    const entries = [];
    for (const p of S.participants) {
      const ch = S.choices[p.seat];
      if (ch.raid) p.raids = Math.max(0, p.raids - 1);
      const base = baseFor(ch.land);
      const raiders = ch.land === 'feast' ? feastRaiders : famineRaiders;
      let gain = base;
      let note = '';
      if (ch.raid) {
        if (raiders === 1) {
          gain = base * 2;
          note = '⚔️ 단독 약탈 ×2!';
        } else {
          gain = 0;
          note = '💥 약탈 충돌 0!';
        }
      }
      const net = gain - 1; // 라운드 식량 유지비 -1
      p.bread = Math.max(0, p.bread + net);
      entries.push({ seat: p.seat, name: p.name, ...ch, gain, net, note });
    }

    const summary = `🌾 풍요 ${feastGroup.length}명(${feastCrash ? '과밀 폭락 1🍞' : `기본 ${baseFor('feast')}🍞`}) · 🏜️ 기근 ${famineGroup.length}명(기본 ${baseFor('famine')}🍞) · 유지비 -1`;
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
    const sorted = S.participants.slice().sort((a, b) => b.bread - a.bread);
    const top = sorted[0].bread;
    const tops = sorted.filter((p) => p.bread === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'feastfamine',
        winner: S.winner,
        participants: sorted.map((p) => ({ ...p, score: p.bread })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const opp = sorted.find((p) => p.seat !== 'A') || sorted[0];
      addMatch({
        gameId: 'feastfamine',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.bread,
        scoreB: opp.bread,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.roundsTotal, seats: S.participants.length, persona: S.persona },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'feastfamine',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      feastPool: S.feastPool,
      faminePool: S.faminePool,
      choiceSeats: S.choiceSeats.slice(),
      lastResult: S.lastResult,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'feastfamine' || dead) return;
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
    S.feastPool = snap.feastPool || 16;
    S.faminePool = snap.faminePool || 8;
    S.choiceSeats = Array.isArray(snap.choiceSeats) ? snap.choiceSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'pick') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'feastfamine',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.bread })),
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
      renderConnecting(root, '풍요와 기근 연결 중', '호스트가 두 영토의 수확량을 집계하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">FEAST &amp; FAMINE · 4~8P</div><h1>풍요와 기근</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">CROWD AVOIDANCE · LAND CHOICE &amp; RAID</span>
            <h2>사람이 몰리면 굶는다 — 두 영토의 눈치전</h2>
            <p><b>🌾풍요의 땅</b>은 공급이 많지만 절반 초과가 몰리면 1빵으로 폭락!<br><b>🏜️기근의 땅</b>은 소수(≤2명)일 때 보너스 +2빵! 단독 ⚔️약탈은 수확 2배(충돌 시 0빵)!</p>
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
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">풍요와 기근 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myP();
    const myCan = canPickNow();
    const ranked = S.participants.slice().sort((a, b) => b.bread - a.bread);
    const half = Math.floor(S.participants.length / 2);

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 수확 정산 완료`, detail: isHost ? '결과를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 이동할 영토 비밀 선택`, detail: `풍요 ${S.feastPool}🍞 (${half}명 이하 대박) vs 기근 ${S.faminePool}🍞` })
          : turnBannerHTML({ state: 'wait', label: '영토 선택 완료', detail: isSpec ? '참가자들이 영토를 고르는 중…' : '다른 참가자들의 선택을 기다리는 중…' });

    const seatsHtml = `<div class="fhl-seats">
      ${ranked.map((p, i) => `
        <div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'pick' && S.choiceSeats.includes(p.seat) ? 'is-done' : ''}">
          <span class="fhl-sname">${i + 1}. ${esc(p.name)}</span>
          <b>🍞 ${p.bread}</b>
          <small>⚔️${p.raids} ${S.phase === 'pick' && S.choiceSeats.includes(p.seat) ? '✓' : ''}</small>
        </div>`).join('')}
    </div>`;

    const pickUi = S.phase === 'pick' ? (
      myCan ? `
        <div class="sm-grid">
          <div class="sm-card">
            <div class="sm-top"><span>🌾 풍요의 땅</span><b>${S.feastPool}🍞</b></div>
            <div class="sm-sub"><span>${half + 1}명 이상 몰리면 1🍞 폭락!</span></div>
            <button type="button" class="btn btn-gold btn-sm" data-land="feast:0">🌾 일반 수확</button>
            <button type="button" class="btn btn-ghost btn-sm" data-land="feast:1" ${me && me.raids > 0 ? '' : 'disabled'}>⚔️ 약탈 ×2 (${me ? me.raids : 0})</button>
          </div>
          <div class="sm-card">
            <div class="sm-top"><span>🏜️ 기근의 땅</span><b>${S.faminePool}🍞</b></div>
            <div class="sm-sub"><span>2명 이하 소수 시 +2🍞 보너스</span></div>
            <button type="button" class="btn btn-gold btn-sm" data-land="famine:0">🏜️ 일반 수확</button>
            <button type="button" class="btn btn-ghost btn-sm" data-land="famine:1" ${me && me.raids > 0 ? '' : 'disabled'}>⚔️ 약탈 ×2 (${me ? me.raids : 0})</button>
          </div>
        </div>`
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 영토를 고르는 중입니다…' : '영토를 선택했습니다. 정산을 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 수확 결과</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.lastResult.entries.map((e) => `
          <div class="fhl-erow ${e.net > 0 ? 'is-win' : ''}">
            <b>${esc(e.name)}</b>
            <span>${e.land === 'feast' ? '🌾풍요' : '🏜️기근'} ${e.note || ''}</span>
            <small>${e.net >= 0 ? `+${e.net}🍞` : `${e.net}🍞`}</small>
          </div>`).join('')}
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${S.roundsTotal})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위!' : `${esc(ranked[0].name)} 최다 식량 우승!`}</h2>
        <p>${ranked.slice(0, 4).map((p, i) => `${i + 1}위 ${esc(p.name)} 🍞${p.bread}`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">FEAST &amp; FAMINE · ${S.participants.length}P</div><h1>풍요와 기근 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'pick' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">영토 선택</span>
      </div>` : ''}
      ${seatsHtml}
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
      if (a === 'rules') { openRules('feastfamine'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('feastfamine', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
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

    const lb = e.target.closest('[data-land]');
    if (lb && !lb.disabled && canPickNow()) {
      const [land, raidStr] = lb.dataset.land.split(':');
      submitChoice(mySeat, land, raidStr === '1');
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
          const ok = submitChoice(act.seat, act.land, !!act.raid);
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
