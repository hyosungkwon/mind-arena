/* ==========================================================================
   games/minusauction.js — 마이너스 경매 (MINUS AUCTION · 3~5인 심리 경매전)
   · 3~35 마이너스 카드 33장 중 9장 비공개 제외 → 남은 24장으로 진행
   · 매 턴 "칩 1개 내고 패스" 또는 "카드 + 쌓인 칩 가져오기" 선택
   · 연속된 숫자 묶음은 가장 작은 숫자 1개만 감점! 최종: 보유 칩 - 감점 합
   · AI 대전(3~5인) / 한 기기 돌려쓰기(커튼) / 온라인 3~5인 실시간(+ AI 채우기)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const TIMER_OPTIONS = [0, 15, 25, 45];
const SEAT_COUNTS = [3, 4, 5];
const DECK_OPTIONS = [
  { v: 16, label: '16장 (빠름)' },
  { v: 24, label: '24장 (정통)' },
];

const SEAT_META = {
  A: { cls: 'ma-a', sym: '●', bot: 'AI 알파' },
  B: { cls: 'ma-b', sym: '▲', bot: 'AI 베타' },
  C: { cls: 'ma-c', sym: '■', bot: 'AI 감마' },
  D: { cls: 'ma-d', sym: '◆', bot: 'AI 델타' },
  E: { cls: 'ma-e', sym: '★', bot: 'AI 엡실론' },
};

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 카드 배열을 연속 숫자 그룹으로 묶고(오름차순) 총 감점(양수)을 계산 */
export function groupCards(cards) {
  const sorted = (cards || []).slice().sort((a, b) => a - b);
  const groups = [];
  for (const n of sorted) {
    const last = groups[groups.length - 1];
    if (last && n === last[last.length - 1] + 1) last.push(n);
    else groups.push([n]);
  }
  const penalty = groups.reduce((acc, g) => acc + g[0], 0);
  return { groups, penalty };
}

function calcScore(cards, chips) {
  return (Number(chips) || 0) - groupCards(cards).penalty;
}

/** 현재 카드를 가져갔을 때의 순 점수 변화(양수면 이득, 음수면 손해) */
function takeDelta(cards, pot, cardVal) {
  const before = groupCards(cards).penalty;
  const after = groupCards([...cards, cardVal]).penalty;
  return pot - (after - before);
}

/* ---------- 3성향 심리 경매 AI ---------- */
function pickAiDecision(p, cardVal, pot, allPlayers, deckLeft, personaId) {
  if (p.chips <= 0) return 'take';
  const beforePen = groupCards(p.cards).penalty;
  const afterPen = groupCards([...p.cards, cardVal]).penalty;
  const penDiff = afterPen - beforePen; // 음수거나 0이면 연속 연결 이득!
  const netGain = pot - penDiff;

  // 다른 사람이 이 카드로 연속 연결할 수 있는지 체크 (위험도)
  const oppWants = allPlayers.some((o) => {
    if (o.seat === p.seat) return false;
    return o.cards.includes(cardVal - 1) || o.cards.includes(cardVal + 1);
  });
  const anyBroke = allPlayers.some((o) => o.seat !== p.seat && o.chips <= 0);

  // 공짜/연속 연결 카드일 때: 블러퍼나 여유 있으면 칩 1~2바퀴 더 뜯기!
  if (penDiff <= 0) {
    if (oppWants || anyBroke || pot >= 4 || p.chips <= 2) return 'take';
    if (personaId === 'bluffer' && pot < 3 && Math.random() < 0.72) return 'pass';
    if (personaId === 'cautious' && pot < 2 && Math.random() < 0.4) return 'pass';
    return 'take';
  }

  // 일반 카드: 칩이 충분히 쌓였는지 + 내 남은 칩 여유 평가
  const chipValue = p.chips <= 3 ? 2.4 : (p.chips <= 6 ? 1.5 : 1.1);
  const effCost = penDiff - pot * chipValue;

  if (personaId === 'aggressive') {
    if (netGain >= -3 || effCost <= 2) return 'take';
    if (p.chips <= 2 && penDiff <= 10) return 'take';
    return 'pass';
  }
  if (personaId === 'bluffer') {
    if (netGain >= -1 || effCost <= (Math.random() * 4 - 1)) return 'take';
    return 'pass';
  }
  // cautious
  if (netGain >= -2 || effCost <= 0.5) return 'take';
  if (deckLeft <= 3 && penDiff <= pot + 3) return 'take';
  return 'pass';
}

export function mountMinusAuction(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const isLocal = modeParam === 'local';

  const saved = loadState();
  const prefs = matchPrefs('minusauction');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'end'
    seatsCount: Math.max(3, Math.min(5, Number(isOnline ? roomSet.seats : prefs.seats) || 4)),
    deckSize: Number(isOnline ? roomSet.deckSize : prefs.deckSize) || 24,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? roomSet.timer : prefs.timer) || 25,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, chips, cards: [] }
    hasBots: false,
    deck: [],         // 호스트 내부 전용 (스냅샷에 절대 노출 X)
    deckLeft: 0,
    currentCard: null,
    pot: 0,
    turnIdx: 0,
    feed: [],
    winner: null,
    turnSeq: 0,
    lastEvent: null,
    localMyChips: null,
    appliedTurnSeq: 0,
  };

  let dead = false;
  let aiTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      const cur = currentP();
      if (!cur || cur.isBot) return;
      const choice = cur.chips > 0 ? 'pass' : 'take';
      toast(`${cur.name} 시간 초과 · 자동 ${choice === 'pass' ? '패스' : '가져가기'}`, 1400);
      applyChoice(choice);
    },
  });

  function onModalEvt(e) {
    modalPaused = !!(e && e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function currentP() {
    return S.participants[S.turnIdx] || S.participants[0];
  }
  function canActNow() {
    if (S.phase !== 'play') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    const cur = currentP();
    if (!cur || cur.isBot) return false;
    if (isOnline) return cur.seat === mySeat;
    return true;
  }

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
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost) || currentP()?.isBot) {
      timer.stop();
      return;
    }
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(3, Math.min(5, Number(S.seatsCount) || 4));
    const seats = SEAT_ORDER.slice(0, cnt);
    const startChips = cnt >= 5 ? 9 : 11;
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
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, chips: startChips, cards: [] });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, chips: startChips, cards: [] });
        }
      }
      while (list.length < 3) {
        const st = SEAT_ORDER[list.length];
        bots = true;
        list.push({ seat: st, pid: '', name: SEAT_META[st].bot, isBot: true, chips: startChips, cards: [] });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    const me = saved.players.me || '나';
    if (isLocal) {
      S.participants = seats.map((st, idx) => ({
        seat: st,
        pid: '',
        name: idx === 0 ? (saved.players.p1 || '플레이어 1') : (idx === 1 ? (saved.players.p2 || '플레이어 2') : `플레이어 ${idx + 1}`),
        isBot: false,
        chips: startChips,
        cards: [],
      }));
      S.hasBots = false;
      return;
    }
    S.participants = seats.map((st, idx) => ({
      seat: st,
      pid: '',
      name: idx === 0 ? me : SEAT_META[st].bot,
      isBot: idx > 0,
      chips: startChips,
      cards: [],
    }));
    S.hasBots = true;
  }

  function startMatch() {
    clearTimeout(aiTimer);
    buildParticipants();
    const allCards = Array.from({ length: 33 }, (_, i) => i + 3); // 3..35
    const drawCount = S.deckSize === 16 ? 16 : 24;
    const deck = shuffle(allCards).slice(0, drawCount);
    S.currentCard = deck.pop();
    S.deck = deck;
    S.deckLeft = deck.length;
    S.pot = 0;
    S.turnIdx = 0;
    S.feed = [`경매 시작! 33장 중 ${33 - drawCount}장이 비공개 제외되었습니다.`];
    S.winner = null;
    S.turnSeq = 0;
    S.lastEvent = null;
    S.phase = 'play';
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    sfx.deal();
    paint();
    syncTurnTimer();
    maybeScheduleAi();
  }

  function finishMatch() {
    timer.stop();
    clearTimeout(aiTimer);
    S.phase = 'end';
    S.currentCard = null;
    const ranked = S.participants.slice().sort((a, b) => {
      const sa = calcScore(a.cards, a.chips);
      const sb = calcScore(b.cards, b.chips);
      return (sb - sa) || (b.chips - a.chips);
    });
    const top = ranked[0];
    const second = ranked[1];
    const isDraw = second && calcScore(top.cards, top.chips) === calcScore(second.cards, second.chips) && top.chips === second.chips;
    S.winner = isDraw ? 'draw' : top.seat;

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && !isLocal && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'minusauction',
        winner: S.winner,
        participants: S.participants,
        hasBots: S.hasBots,
        extra: { deckSize: S.deckSize },
      });
    } else if (!isOnline) {
      const mySc = calcScore(S.participants[0].cards, S.participants[0].chips);
      const bestOpp = Math.max(...S.participants.slice(1).map((x) => calcScore(x.cards, x.chips)));
      addMatch({
        gameId: 'minusauction',
        mode: isLocal ? 'local' : 'ai',
        winner: S.winner === 'draw' ? 'draw' : S.winner === 'A' ? 'A' : 'B',
        scoreA: mySc,
        scoreB: bestOpp,
        names: {
          A: S.participants[0].name,
          B: S.participants.slice(1).map((p) => p.name).join('·'),
        },
        meta: { seats: S.participants.length, deckSize: S.deckSize },
      });
    }
    paint();
  }

  function applyChoice(choice) {
    if (S.phase !== 'play') return;
    const cur = currentP();
    if (!cur) return;

    if (choice === 'pass' && cur.chips > 0) {
      cur.chips -= 1;
      S.pot += 1;
      S.turnSeq += 1;
      S.lastEvent = { seq: S.turnSeq, seat: cur.seat, choice: 'pass', delta: -1 };
      S.feed.push(`${cur.name} · 칩 1개 패스 (팟 ${S.pot}칩)`);
      if (S.feed.length > 6) S.feed.shift();
      S.turnIdx = (S.turnIdx + 1) % S.participants.length;
      sfx.tap();
    } else {
      const takenCard = S.currentCard;
      const takenPot = S.pot;
      cur.cards.push(takenCard);
      cur.cards.sort((a, b) => a - b);
      cur.chips += takenPot;
      S.pot = 0;
      S.turnSeq += 1;
      S.lastEvent = { seq: S.turnSeq, seat: cur.seat, choice: 'take', delta: takenPot };
      S.feed.push(`${cur.name} · -${takenCard} 획득${takenPot > 0 ? ` (+${takenPot}칩)` : ''}`);
      if (S.feed.length > 6) S.feed.shift();
      sfx.flip();

      if (!S.deck.length) {
        S.deckLeft = 0;
        finishMatch();
        return;
      }
      S.currentCard = S.deck.pop();
      S.deckLeft = S.deck.length;
      // 가져간 사람이 다음 카드 선공 유지
    }

    if (isLocal && !isOnline) {
      const nxt = currentP();
      showCurtain({
        name: nxt.name,
        tag: `MINUS AUCTION · 남은 카드 ${S.deckLeft + 1}장`,
        text: '내 보유 칩을 확인하고 패스 또는 획득을 선택하세요.',
      }).then(() => {
        if (dead) return;
        paint();
        syncTurnTimer();
      });
      return;
    }

    paint();
    syncTurnTimer();
    maybeScheduleAi();
  }

  function maybeScheduleAi() {
    clearTimeout(aiTimer);
    if (dead || S.phase !== 'play') return;
    if (isOnline && !isHost) return;
    const cur = currentP();
    if (!cur || !cur.isBot) return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const decision = pickAiDecision(cur, S.currentCard, S.pot, S.participants, S.deckLeft, S.persona);
      applyChoice(decision);
    }, 580);
  }

  /* ---------- 온라인 동기화 (남은 덱·제외 카드·상대 칩 비공개 마스킹!) ---------- */
  function makeSnapshot() {
    const revealAll = S.phase === 'end';
    // 단일 stateB 구조: 비호스트 사람 게스트가 1명뿐이면 본인 좌석만 싣고, 다수 게스트·봇·호스트는 모두 null로 마스킹
    const humanGuests = S.participants.filter((p) => !p.isBot && p.seat !== 'A');
    const soleGuestSeat = humanGuests.length === 1 ? humanGuests[0].seat : null;
    return {
      gameId: 'minusauction',
      phase: S.phase,
      seatsCount: S.seatsCount,
      deckSize: S.deckSize,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({
        seat: p.seat,
        pid: p.pid,
        name: p.name,
        isBot: p.isBot,
        cards: p.cards.slice(),
        chips: revealAll ? p.chips : null,
        hasChips: p.chips > 0,
      })),
      chipsBySeat: S.participants.reduce((acc, p) => {
        acc[p.seat] = revealAll ? p.chips : (soleGuestSeat && p.seat === soleGuestSeat ? p.chips : null);
        return acc;
      }, {}),
      hasBots: S.hasBots,
      deckLeft: S.deckLeft,
      currentCard: S.currentCard,
      pot: S.pot,
      turnIdx: S.turnIdx,
      turnSeq: S.turnSeq,
      lastEvent: S.lastEvent,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'minusauction' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';
    const isNewMatch = (snap.turnSeq === 0 && S.appliedTurnSeq > 0) || S.localMyChips == null || (wasEnd && snap.phase === 'play');
    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.deckSize = snap.deckSize;
    S.timerSec = snap.timerSec;
    S.hasBots = snap.hasBots;
    S.deckLeft = snap.deckLeft;
    S.currentCard = snap.currentCard;
    S.pot = snap.pot;
    S.turnIdx = snap.turnIdx;
    S.feed = snap.feed || [];
    S.winner = snap.winner;
    const startChips = (Number(S.seatsCount) || 4) >= 5 ? 9 : 11;
    if (isNewMatch) {
      S.localMyChips = startChips;
      S.appliedTurnSeq = 0;
    }
    if (snap.chipsBySeat && snap.chipsBySeat[mySeat] != null) {
      S.localMyChips = snap.chipsBySeat[mySeat];
      S.appliedTurnSeq = snap.turnSeq || S.appliedTurnSeq;
    } else if (snap.lastEvent && snap.lastEvent.seq > S.appliedTurnSeq) {
      if (snap.lastEvent.seat === mySeat) {
        S.localMyChips = Math.max(0, (S.localMyChips ?? startChips) + (Number(snap.lastEvent.delta) || 0));
      }
      S.appliedTurnSeq = snap.lastEvent.seq;
    }
    S.participants = (snap.participants || []).map((p) => ({
      ...p,
      chips: snap.phase === 'end'
        ? p.chips
        : (p.seat === mySeat ? S.localMyChips : null),
    }));
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'minusauction',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { deckSize: S.deckSize },
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 선택할 수 없습니다 — 화면이 갱신되었습니다', 2200);
    }
    paint();
  }

  /* ---------- 렌더 ---------- */
  function renderCardChains(cards) {
    const { groups } = groupCards(cards);
    if (!groups.length) return '<span class="ma-no-cards">카드 없음</span>';
    return groups.map((g) => {
      if (g.length === 1) return `<span class="ma-mini-c">-${g[0]}</span>`;
      return `<span class="ma-chain"><b>-${g[0]}</b>${g.slice(1).map((x) => `<i>-${x}</i>`).join('')}</span>`;
    }).join('');
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '마이너스 경매 연결 중', '호스트가 경매장을 준비하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MINUS AUCTION · 3~5P</div><h1>마이너스 경매</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">PSYCHOLOGICAL AUCTION</span>
            <h2>칩을 태워 넘길까, 연속으로 낚아챌까</h2>
            <p>3~35 마이너스 카드 중 9장을 비공개로 빼고 경매합니다.<br><b>연속된 숫자 묶음은 가장 작은 수 1개만 감점!</b> 칩 1개 = +1점.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">경매 카드 수</div>
            <div class="seg">${DECK_OPTIONS.map((o) => `<button type="button" data-deck="${o.v}" class="${S.deckSize === o.v ? 'is-active gold' : ''}">${esc(o.label)}</button>`).join('')}</div>
          </div>
          ${!isLocal ? `<div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>` : ''}
          <div class="rs-block">
            <div class="rs-label">매 턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">경매 시작</button>
        </div>
      </div>`;
      return;
    }

    const cur = currentP();
    const myTurn = canActNow();
    const viewerSeat = isLocal ? (cur && cur.seat) : mySeat;
    const viewerP = S.participants.find((p) => p.seat === viewerSeat) || S.participants[0];
    const canPass = !!(myTurn && viewerP && (viewerP.chips == null ? viewerP.hasChips : viewerP.chips > 0));
    const deltaPreview = (S.phase === 'play' && viewerP && S.currentCard != null)
      ? takeDelta(viewerP.cards, S.pot, S.currentCard)
      : 0;
    const isLink = !!(S.phase === 'play' && viewerP && S.currentCard != null
      && (viewerP.cards.includes(S.currentCard - 1) || viewerP.cards.includes(S.currentCard + 1)));

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = S.participants.slice().sort((a, b) => {
        const sa = calcScore(a.cards, a.chips);
        const sb = calcScore(b.cards, b.chips);
        return (sb - sa) || (b.chips - a.chips);
      });
      const winP = S.participants.find((x) => x.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && !isLocal && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '무승부!' : `${esc(winP ? winP.name : S.winner)} 우승!`}</h2>
        <p>모든 경매가 종료되었습니다. 보유 칩과 연속 묶음 감점을 정산했습니다.</p>
        <div class="ma-rank-list">
          ${ranked.map((p, idx) => {
            const { penalty } = groupCards(p.cards);
            const finalSc = calcScore(p.cards, p.chips);
            return `<div class="ma-rk-row ${idx === 0 ? 'is-win' : ''}">
              <span class="ma-rk-n">${idx + 1}위</span>
              <span class="ma-rk-name">${SEAT_META[p.seat].sym} ${esc(p.name)}</span>
              <span class="ma-rk-det">🪙${p.chips} − ${penalty}</span>
              <b class="ma-rk-sc">${finalSc > 0 ? `+${finalSc}` : finalSc}점</b>
            </div>`;
          }).join('')}
        </div>
        <div class="rs-actions">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button><button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button><button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>`}
        </div>
      </div>`;
    })() : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">MINUS AUCTION · ${S.participants.length}P</div><h1>마이너스 경매 <small>남은 ${S.deckLeft}장</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${S.phase === 'end' ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', detail: '칩으로 패스하거나 카드를 가져가세요' }
        : { state: 'opp', detail: `${cur.name}님이 선택하는 중…` })}

      ${S.phase === 'play' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${esc(cur.name)}</span>
      </div>` : ''}

      ${S.phase === 'play' ? `
        <div class="ma-stage">
          <div class="ma-card-big ${isLink ? 'is-link' : ''}">
            <span class="ma-cb-k">${isLink ? '✨ 연속 연결 가능!' : '경매 카드'}</span>
            <b class="ma-cb-num">-${S.currentCard}</b>
            <div class="ma-cb-pot">🪙 <b>${S.pot}</b>칩 쌓임</div>
          </div>
          <div class="ma-stage-turn">${myTurn ? `<b>내 차례!</b> 패스할지 가져갈지 결정하세요` : `${esc(cur.name)}님이 선택하는 중…`}</div>
        </div>

        <div class="ma-actions">
          <button type="button" class="btn btn-gold btn-lg" data-choice="pass" ${canPass ? '' : 'disabled'}>
            🪙 칩 내고 패스 (-1)
          </button>
          <button type="button" class="btn btn-lg ma-take-btn" data-choice="take" ${myTurn ? '' : 'disabled'}>
            카드 가져오기 (${deltaPreview >= 0 ? `+${deltaPreview}` : deltaPreview}점)
          </button>
        </div>` : ''}

      ${resultHtml}

      <div class="ma-players">
        ${S.participants.map((p, idx) => {
          const showChips = S.phase === 'end' || p.seat === viewerSeat;
          const { penalty } = groupCards(p.cards);
          const scText = showChips && p.chips != null
            ? `${calcScore(p.cards, p.chips)}점`
            : `감점 -${penalty}`;
          return `<div class="ma-p ${SEAT_META[p.seat].cls} ${S.phase === 'play' && idx === S.turnIdx ? 'is-turn' : ''} ${p.seat === viewerSeat ? 'is-me' : ''}">
            <div class="ma-p-top">
              <span class="ma-p-name"><em>${SEAT_META[p.seat].sym}</em>${esc(p.name)}${p.seat === viewerSeat ? '<i>나</i>' : ''}</span>
              <span class="ma-p-chips">${showChips && p.chips != null ? `🪙 ${p.chips}칩` : '🪙 ?'} · <b>${scText}</b></span>
            </div>
            <div class="ma-p-cards">${renderCardChains(p.cards)}</div>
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
      if (a === 'rules') { openRules('minusauction'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('minusauction', { seats: S.seatsCount, deckSize: S.deckSize, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const db = e.target.closest('[data-deck]');
      if (db) { sfx.tap(); S.deckSize = Number(db.dataset.deck) || 24; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tb = e.target.closest('[data-timer]');
      if (tb) { sfx.tap(); S.timerSec = Number(tb.dataset.timer) || 0; paint(); return; }
      return;
    }

    const chBtn = e.target.closest('[data-choice]');
    if (chBtn && canActNow()) {
      const choice = chBtn.dataset.choice === 'pass' ? 'pass' : 'take';
      if (isOnline && !isHost) {
        if (actSync.isLocked()) return;
        const seq = actSync.nextSeq();
        const me = S.participants.find((p) => p.seat === mySeat);
        if (choice === 'pass' && me && (me.chips == null ? me.hasChips : me.chips > 0)) {
          if (me.chips != null) me.chips -= 1;
          S.pot += 1;
          S.turnIdx = (S.turnIdx + 1) % S.participants.length;
        } else if (me && S.currentCard != null) {
          me.cards = [...me.cards, S.currentCard].sort((a, b) => a - b);
          if (me.chips != null) me.chips += S.pot;
          S.pot = 0;
        }
        sfx.tap();
        sendAction({ t: 'choice', choice, seq });
        paint();
        return;
      }
      applyChoice(choice);
    }
  }

  root.addEventListener('click', onRootClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (S.phase !== 'play') {
          actSync.rejectHost(act, '진행 중인 경매가 아닙니다');
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        const cur = currentP();
        if (!cur || act.seat !== cur.seat) {
          actSync.rejectHost(act, '지금은 본인 차례가 아닙니다');
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'choice') {
          applyChoice(act.choice === 'pass' ? 'pass' : 'take');
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      paint();
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      timer.destroy();
      clearTimeout(aiTimer);
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
