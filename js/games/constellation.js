/* ==========================================================================
   games/constellation.js — 별자리 게임 (CONSTELLATION · 4~6인 동시 제출·상쇄 심리전)
   · 매 세트 각자 [1, 2, 3, 4, 5] 카드 5장 보유 (5라운드마다 새로 보충)
   · 밤하늘 별자리(🌟+5 · ✨+4 · ⭐+3 · 🌠+2 · 🕳-2 블랙홀)에 1장 동시 비공개 제출
   · 같은 숫자를 2명 이상이 내면 💥 상쇄! 상쇄되지 않은 단독 최고 숫자가 별자리 획득!
   · 전원 상쇄 시 플러스 별은 다음 라운드로 이월(누적 ★) · 블랙홀은 소멸
   · AI 대전(4~6인) / 온라인 4~6인 실시간(+ 빈 좌석 AI 채우기)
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

const SEAT_COUNTS = [4, 5, 6];
const SET_OPTIONS = [1, 2]; // 1세트=5R, 2세트=10R
const TIMER_OPTIONS = [0, 15, 25, 45];

const SKY_TEMPLATES = [
  { id: 'polaris', name: '북극성', icon: '🌟', stars: 5, cls: 'sky-hi', desc: '최고 별자리 · 겹침 주의!' },
  { id: 'orion', name: '오리온자리', icon: '✨', stars: 4, cls: 'sky-hi', desc: '고득점 별자리' },
  { id: 'cassio', name: '카시오페아', icon: '⭐', stars: 3, cls: 'sky-mid', desc: '안정적 핵심 별자리' },
  { id: 'meteor', name: '유성우', icon: '🌠', stars: 2, cls: 'sky-low', desc: '가벼운 눈치 승부' },
  { id: 'blackhole', name: '블랙홀', icon: '🕳', stars: -2, cls: 'sky-neg', desc: '단독 최고 숫자가 감점(-2★)!' },
];

const SEAT_META = {
  A: { cls: 'cs-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'cs-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'cs-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'cs-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'cs-e', sym: '★', bot: 'AI 엡실론' },
  F: { cls: 'cs-f', sym: '⬢', bot: 'AI 제타' },
};

function buildSkyDeck(sets) {
  const deck = [];
  for (let s = 0; s < sets; s += 1) {
    const chunk = SKY_TEMPLATES.map((t) => ({ ...t }));
    for (let i = chunk.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [chunk[i], chunk[j]] = [chunk[j], chunk[i]];
    }
    chunk.forEach((c, idx) => deck.push({ ...c, setNo: s + 1, roundInSet: idx + 1 }));
  }
  return deck;
}

/** 개찰 판정 (순수 함수) */
export function resolveConstellationPicks(picksList) {
  const counts = {};
  for (const row of picksList) {
    counts[row.card] = (counts[row.card] || 0) + 1;
  }
  const unique = picksList.filter((row) => counts[row.card] === 1);
  unique.sort((a, b) => b.card - a.card);
  const winner = unique.length ? unique[0] : null;
  return {
    counts,
    winnerSeat: winner ? winner.seat : null,
    winnerCard: winner ? winner.card : null,
    rows: picksList.slice().sort((a, b) => b.card - a.card).map((r) => ({
      ...r,
      clashed: counts[r.card] > 1,
      won: !!(winner && winner.seat === r.seat),
    })),
  };
}

function pickAiCard(p, sky, carryStars, participants, persona) {
  const hand = p.hand.slice().sort((a, b) => a - b);
  if (hand.length <= 1) return hand[0] || 1;
  const effStars = sky.stars > 0 ? sky.stars + carryStars : sky.stars;

  // 각 카드가 다른 참가자 손패에 얼마나 남아 있는지(충돌 위험도) 계산
  const availCount = (num) => participants.filter((o) => o.seat !== p.seat && o.hand.includes(num)).length;

  // 블랙홀(-2★): 낮은 카드를 내거나, 남들과 겹칠 가능성이 높은 카드를 내서 상쇄 유도
  if (effStars < 0) {
    const scored = hand.map((c) => {
      const risk = availCount(c);
      let w = (6 - c) * 2.2 + risk * 1.1;
      if (persona === 'bluffer' && c >= 4 && risk >= 2) w += 3.5; // 높은 카드로 상쇄 도박
      if (persona === 'cautious' && c === hand[0]) w += 3.0;
      return { c, w: w * (0.75 + Math.random() * 0.5) };
    });
    scored.sort((a, b) => b.w - a.w);
    return scored[0].c;
  }

  // 플러스 별자리: 가치가 높을수록 높은 카드를 원하지만, 모두가 5를 낼 상황이면 4/3 우회
  const scored = hand.map((c) => {
    const othersWithSame = availCount(c);
    let w = effStars >= 5
      ? (c === 5 ? 3.8 : c === 4 ? 4.4 : c === 3 ? 3.2 : 1.4)
      : effStars >= 3
        ? (c === 4 ? 4.0 : c === 3 ? 3.8 : c === 5 ? 2.6 : 2.0)
        : (c === 2 ? 3.8 : c === 1 ? 3.4 : c === 3 ? 3.0 : 1.2);
    // 다른 사람이 많이 들고 있는 숫자는 충돌 페널티
    w -= othersWithSame * (persona === 'cautious' ? 0.45 : 0.25);
    if (persona === 'aggressive' && c >= 4) w += 1.4;
    if (persona === 'bluffer') w += Math.random() * 2.4;
    return { c, w: Math.max(0.2, w) * (0.75 + Math.random() * 0.5) };
  });
  scored.sort((a, b) => b.w - a.w);
  return scored[0].c;
}

export function mountConstellation(root, params, ctx) {
  const mode = params.get('mode') || 'ai';
  const isOnline = mode === 'online';
  const room = isOnline ? ctx.room : null;
  const isHost = !isOnline || (room && room.seat === 'A');
  const mySeat = isOnline && room ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);

  const saved = loadState();
  const savedP = matchPrefs('constellation');
  const netSet = isOnline ? settingsOf(room && room.meta) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];
  const actSync = createActSync({ seat: mySeat, isHost });

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'pick' | 'reveal' | 'end'
    seatsCount: Number(isOnline ? (netSet.seats || 5) : (savedP.seats || 5)),
    setsTotal: Number(isOnline ? (netSet.sets || 2) : (savedP.sets || 2)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 25) : (savedP.timer ?? 25)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // [{ seat, pid, name, isBot, stars, wins, hand:[1..5], used:[] }]
    hasBots: false,
    deck: [],
    round: 0,
    roundsTotal: 10,
    currentSky: null,
    carryStars: 0,
    picks: {}, // host-only secret { seat: card }
    pickedSeats: [], // public submitted seats
    selectedCard: null, // local UI draft selection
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
        if (!p.isBot && S.picks[p.seat] == null) {
          S.picks[p.seat] = p.hand[0] || 1;
          if (!S.pickedSeats.includes(p.seat)) S.pickedSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미제출자는 최소 카드로 자동 제출', 1800);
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
    const cnt = Math.max(4, Math.min(6, Number(S.seatsCount) || 5));
    const seats = SEAT_ORDER.slice(0, cnt);
    if (isOnline) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const list = [];
      let bots = false;
      for (const st of seats) {
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, stars: 0, wins: 0, hand: [1, 2, 3, 4, 5], used: [] });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, stars: 0, wins: 0, hand: [1, 2, 3, 4, 5], used: [] });
        }
      }
      while (list.length < 4) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, stars: 0, wins: 0, hand: [1, 2, 3, 4, 5], used: [] });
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
      stars: 0,
      wins: 0,
      hand: [1, 2, 3, 4, 5],
      used: [],
    }));
    S.hasBots = true;
  }

  function startRound(roundNo) {
    S.round = roundNo;
    S.currentSky = S.deck[roundNo - 1];
    // 새 세트 시작 시(R6) 손패 [1..5] 전원 재보충
    if (roundNo > 1 && (roundNo - 1) % 5 === 0) {
      for (const p of S.participants) {
        p.hand = [1, 2, 3, 4, 5];
        p.used = [];
      }
      S.feed.push('✨ 2세트 시작! 전원 [1~5] 카드가 새로 보충되었습니다.');
    }
    S.picks = {};
    S.pickedSeats = [];
    S.lastRound = null;
    S.phase = 'pick';

    for (const p of S.participants) {
      if (p.isBot) {
        S.picks[p.seat] = pickAiCard(p, S.currentSky, S.carryStars, S.participants, S.persona);
      }
    }
    const me = myParticipant();
    S.selectedCard = me && me.hand.length ? me.hand[0] : null;
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function startMatch() {
    buildParticipants();
    S.roundsTotal = S.setsTotal * 5;
    S.deck = buildSkyDeck(S.setsTotal);
    S.carryStars = 0;
    S.feed = [`별자리 게임 개장! ${S.participants.length}명 · ${S.setsTotal}세트(${S.roundsTotal}라운드)`];
    S.winner = null;
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    startRound(1);
  }

  function submitCard(seat, rawCard) {
    if (dead || S.phase !== 'pick') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.picks[seat] != null) return false;
    const card = Number(rawCard);
    if (!p.hand.includes(card)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.pickedSeats = [...S.pickedSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'pick', card, seq });
      paint();
      return true;
    }

    S.picks[seat] = card;
    if (!S.pickedSeats.includes(seat)) S.pickedSeats.push(seat);
    sfx.chip();

    const allHumans = S.participants.filter((x) => !x.isBot).every((x) => S.picks[x.seat] != null);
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
    const sky = S.currentSky;
    const list = S.participants.map((p) => {
      const card = p.hand.includes(S.picks[p.seat]) ? S.picks[p.seat] : (p.hand[0] || 1);
      p.hand = p.hand.filter((c) => c !== card);
      p.used.push(card);
      return { seat: p.seat, name: p.name, card };
    });

    const res = resolveConstellationPicks(list);
    const totalStars = sky.stars > 0 ? sky.stars + S.carryStars : sky.stars;
    let outcome = 'carry'; // 'won' | 'carry' | 'void'

    if (res.winnerSeat) {
      outcome = 'won';
      const wp = S.participants.find((x) => x.seat === res.winnerSeat);
      if (wp) {
        wp.stars += totalStars;
        if (totalStars > 0) wp.wins += 1;
      }
      if (sky.stars > 0) {
        S.feed.push(`R${S.round} ${sky.icon}${sky.name}: ${wp.name} [${res.winnerCard}] 단독 최고! (${totalStars > 0 ? `+${totalStars}` : totalStars}★)`);
        S.carryStars = 0;
        sfx.point();
      } else {
        S.feed.push(`R${S.round} 🕳블랙홀: ${wp.name} [${res.winnerCard}] 단독 최고 — ${totalStars}★ 감점!`);
        sfx.error();
      }
    } else if (sky.stars > 0) {
      outcome = 'carry';
      S.carryStars += sky.stars;
      S.feed.push(`R${S.round} ${sky.icon}${sky.name}: 전원 상쇄 💥! +${sky.stars}★ 다음 라운드로 이월 (누적 ${S.carryStars}★)`);
      sfx.error();
    } else {
      outcome = 'void';
      S.feed.push(`R${S.round} 🕳블랙홀: 전원 상쇄 💥! 블랙홀 소멸 (감점 없음)`);
      sfx.tap();
    }
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);

    S.lastRound = {
      round: S.round,
      sky: { ...sky },
      totalStars,
      outcome,
      winnerSeat: res.winnerSeat,
      winnerCard: res.winnerCard,
      rows: res.rows,
    };
    S.phase = 'reveal';
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function advanceAfterReveal() {
    if (dead || S.phase !== 'reveal') return;
    if (S.round >= S.roundsTotal) {
      finishMatch();
      return;
    }
    startRound(S.round + 1);
  }

  function rankedStandings() {
    return S.participants.slice().sort((a, b) => (b.stars - a.stars) || (b.wins - a.wins));
  }

  function finishMatch() {
    timer.stop();
    S.phase = 'end';
    const ranked = rankedStandings();
    const top = ranked[0];
    const second = ranked[1];
    const isDraw = !!(second && top.stars === second.stars && top.wins === second.wins);
    S.winner = isDraw ? 'draw' : top.seat;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'constellation',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: p.stars })),
        hasBots: S.hasBots,
        extra: { sets: S.setsTotal },
      });
    } else if (!isOnline) {
      const myP = S.participants.find((x) => x.seat === 'A');
      const bestOpp = Math.max(...S.participants.filter((x) => x.seat !== 'A').map((x) => x.stars));
      addMatch({
        gameId: 'constellation',
        mode: 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: myP ? myP.stars : 0,
        scoreB: bestOpp,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { seats: S.participants.length, sets: S.setsTotal, persona: S.persona, personaName: personaById(S.persona).name },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  /* ---------- 온라인 동기화 (진행 중 비밀 카드 선택 절대 미전송!) ---------- */
  function makeSnapshot() {
    return {
      gameId: 'constellation',
      phase: S.phase,
      seatsCount: S.seatsCount,
      setsTotal: S.setsTotal,
      roundsTotal: S.roundsTotal,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        stars: p.stars,
        wins: p.wins,
        hand: p.hand.slice(),
        used: p.used.slice(),
      })),
      hasBots: S.hasBots,
      round: S.round,
      currentSky: S.currentSky ? { ...S.currentSky } : null,
      carryStars: S.carryStars,
      pickedSeats: S.pickedSeats.slice(),
      lastRound: S.phase === 'reveal' || S.phase === 'end' ? S.lastRound : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'constellation' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const roundChanged = snap.round !== S.round || (snap.phase === 'pick' && S.phase !== 'pick');

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.setsTotal = snap.setsTotal;
    S.roundsTotal = snap.roundsTotal || snap.setsTotal * 5;
    S.timerSec = snap.timerSec;
    S.participants = (snap.participants || []).map((p) => ({
      ...p,
      hand: Array.isArray(p.hand) ? p.hand.slice() : [],
      used: Array.isArray(p.used) ? p.used.slice() : [],
    }));
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.currentSky = snap.currentSky || null;
    S.carryStars = snap.carryStars || 0;
    S.pickedSeats = Array.isArray(snap.pickedSeats) ? snap.pickedSeats.slice() : [];
    S.lastRound = snap.lastRound || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (roundChanged) {
      const me = myParticipant();
      S.selectedCard = me && me.hand.length ? me.hand[0] : null;
    }
    if (wasEnd && S.phase === 'pick') resetOnlineRecord(S);

    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'constellation',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.stars })),
        hasBots: S.hasBots,
        code: room.code,
        extra: { sets: S.setsTotal },
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 카드를 제출할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '별자리 게임 연결 중', '호스트가 밤하늘을 펼치고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">CONSTELLATION · 4~6P</div><h1>별자리 게임</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SIMULTANEOUS · CLASH &amp; STARS</span>
            <h2>겹치면 상쇄, 홀로 높으면 별을 차지하라</h2>
            <p>1~5 카드 5장으로 매 라운드 별자리를 겨룹니다. <b>같은 숫자는 모두 💥상쇄!</b><br>상쇄되지 않은 단독 최고 숫자가 별(★)을 얻고, <b>🕳블랙홀(-2★)</b>은 피해야 합니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">진행 세트</div>
            <div class="seg">${SET_OPTIONS.map((s) => `<button type="button" data-sets="${s}" class="${S.setsTotal === s ? 'is-active gold' : ''}">${s}세트 (${s * 5}R)</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">선택 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">별자리 게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myParticipant();
    const myCanPick = canPickNow();
    const myPicked = hasPicked(mySeat);
    const sky = S.currentSky;

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: '개찰 결과', detail: S.lastRound && S.lastRound.outcome === 'carry' ? '전원 상쇄 💥 · 별 이월!' : '카드 상쇄·획득 결과를 확인하세요' })
        : myCanPick
          ? turnBannerHTML({ state: 'mine', label: '카드 선택', detail: `${sky && sky.stars < 0 ? '🕳 블랙홀 회피!' : '단독 최고 숫자를 노려'} 1~5 카드 1장을 제출하세요` })
          : turnBannerHTML({ state: 'wait', label: '제출 완료', detail: '다른 참가자의 선택을 기다리는 중…' });

    const pickStageHtml = S.phase === 'pick' && sky ? `
      <div class="cs-sky ${sky.cls}">
        <div class="cs-sky-top">
          <span>SET ${sky.setNo}/${S.setsTotal} · R${S.round}/${S.roundsTotal}</span>
          ${S.carryStars > 0 && sky.stars > 0 ? `<span class="cs-carry">+이월 ${S.carryStars}★</span>` : ''}
        </div>
        <div class="cs-sky-main">
          <span class="cs-sky-ico">${sky.icon}</span>
          <div class="cs-sky-info">
            <h2>${esc(sky.name)}</h2>
            <p>${esc(sky.desc)}</p>
          </div>
          <b class="cs-sky-val">${sky.stars > 0 ? `+${sky.stars + S.carryStars}` : sky.stars}★</b>
        </div>
      </div>
      ${myCanPick && me ? `
        <div class="cs-hand-box">
          <div class="cs-hand-head">
            <span>내 남은 카드 (1장 선택 후 제출)</span>
            <b>선택: ${S.selectedCard != null ? `[${S.selectedCard}]` : '-'}</b>
          </div>
          <div class="cs-cards">
            ${[1, 2, 3, 4, 5].map((n) => {
              const avail = me.hand.includes(n);
              const sel = avail && S.selectedCard === n;
              return `<button type="button" class="cs-card ${sel ? 'is-sel' : ''} ${avail ? '' : 'is-used'}" data-card="${n}" ${avail ? '' : 'disabled'}>
                <b>${n}</b><i>${avail ? (sel ? '선택됨' : '보유') : '사용'}</i>
              </button>`;
            }).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-lg btn-block" data-act="submit" ${S.selectedCard == null ? 'disabled' : ''}>[${S.selectedCard ?? '-'}] 카드 비밀 제출</button>
        </div>`
      : `<div class="ga-wait-box">${myPicked ? '카드를 비밀 제출했습니다. 다른 참가자를 기다리는 중…' : '개찰을 준비하는 중…'}</div>`}
    ` : '';

    const revealHtml = S.phase === 'reveal' && S.lastRound ? `
      <div class="cs-reveal ${S.lastRound.sky.stars < 0 ? 'is-neg' : S.lastRound.winnerSeat ? 'is-win' : 'is-clash'}">
        <div class="ga-rev-head">
          <span class="ga-rev-badge">${S.lastRound.outcome === 'won'
            ? `${S.lastRound.sky.icon} ${S.lastRound.totalStars > 0 ? `+${S.lastRound.totalStars}★ 획득` : `${S.lastRound.totalStars}★ 블랙홀!`}`
            : S.lastRound.outcome === 'carry' ? '💥 전원 상쇄 · 별 이월!' : '💥 전원 상쇄 · 블랙홀 소멸'}</span>
          <b>${esc(S.lastRound.sky.name)}</b>
        </div>
        <div class="ga-rev-bids">
          ${S.lastRound.rows.map((r) => `<div class="ga-rb ${r.won ? (S.lastRound.sky.stars < 0 ? 'is-clash' : 'is-win') : r.clashed ? 'is-clash' : ''}">
            <span>${SEAT_META[r.seat].sym} ${esc(r.name)}</span>
            <b>[${r.card}]${r.won ? (S.lastRound.sky.stars < 0 ? ` · 블랙홀(${S.lastRound.totalStars}★)` : ` · 단독 최고 (+${S.lastRound.totalStars}★)`) : r.clashed ? ' · 💥상쇄' : ''}</b>
          </div>`).join('')}
        </div>
        ${(!isOnline || isHost)
          ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="next-round">${S.round >= S.roundsTotal ? '최종 별자리 정산' : `다음 별자리 (R${S.round + 1}/${S.roundsTotal})`}</button>`
          : `<div class="ga-wait-box">호스트가 다음 라운드를 진행하길 기다리는 중…</div>`}
      </div>
    ` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = rankedStandings();
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 우승!' : `${esc(winP ? winP.name : S.winner)} 별자리 우승!`}</h2>
        <p>${S.setsTotal}세트(${S.roundsTotal}라운드) 누적 별(★) 정산 결과입니다.</p>
        <div class="ma-rank-list">
          ${ranked.map((p, idx) => `<div class="ma-rk-row ${idx === 0 ? 'is-win' : ''}">
            <span class="ma-rk-n">${idx + 1}위</span>
            <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
            <span class="ma-rk-det">별자리 ${p.wins}개</span>
            <b class="ma-rk-sc">${p.stars}★</b>
          </div>`).join('')}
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
        <div class="ghead-title"><div class="k">CONSTELLATION · ${S.participants.length}P</div><h1>별자리 게임 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${S.phase === 'pick' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">동시 비밀 선택</span>
      </div>` : ''}

      ${pickStageHtml}
      ${revealHtml}
      ${resultHtml}

      <div class="ga-players">
        ${S.participants.map((p) => {
          const submitted = S.phase === 'pick' && (p.isBot || hasPicked(p.seat));
          return `<div class="ga-p ${SEAT_META[p.seat].cls} ${p.seat === mySeat ? 'is-me' : ''}">
            <div class="ga-p-top">
              <span class="ga-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === mySeat ? '<i>나</i>' : ''}</span>
              <span class="ga-p-meta"><strong>${p.stars}★</strong>${S.phase === 'pick' ? `<em class="ga-st ${submitted ? 'done' : ''}">${submitted ? '완료' : '선택중'}</em>` : ''}</span>
            </div>
            <div class="cs-used-row">
              ${[1, 2, 3, 4, 5].map((n) => `<span class="cs-dot ${p.hand.includes(n) ? 'on' : ''}">${n}</span>`).join('')}
            </div>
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
      if (a === 'rules') { openRules('constellation'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('constellation', { seats: S.seatsCount, sets: S.setsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'submit') {
        if (S.selectedCard != null) submitCard(mySeat, S.selectedCard);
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
      const st = e.target.closest('[data-sets]');
      if (st) { sfx.tap(); S.setsTotal = Number(st.dataset.sets) || 2; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const cardBtn = e.target.closest('[data-card]');
    if (cardBtn && !cardBtn.disabled && canPickNow()) {
      sfx.tap();
      S.selectedCard = Number(cardBtn.dataset.card);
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
        if (act.t === 'pick' && act.seat) {
          const ok = submitCard(act.seat, Number(act.card));
          if (!ok) {
            actSync.rejectHost(act, '이미 제출했거나 사용할 수 없는 카드입니다');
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
