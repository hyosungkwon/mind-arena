/* ==========================================================================
   games/identityswap.js — 신분교환 (IDENTITY SWAP · 더 지니어스 S4 · 5~8인)
   · 비밀 신분 카드(`priv/{seat}`): 👑귀족(+5) · 🎭밀정(+3) · 👤시민(+2) · ⛓️사형수(-4)
   · 매 라운드 각자 [🔄 상대 지목 교환] 또는 [🔒 내 신분 잠금(판당 1회)] 선택!
   · 잠그지 않은 상대와 지목되면 신분 카드가 비밀 교환! (라운드 종료마다 귀족 보유 시 +1 누적)
   · 4라운드 후 최종 신분 공개 → (신분 점수 + 누적 승점) 최다자 우승!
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

const SEAT_COUNTS = [5, 6, 7, 8];
const ROUND_OPTIONS = [3, 4, 5];
const TIMER_OPTIONS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

const ID_CARDS = {
  noble:   { id: 'noble',   name: '귀족',   ico: '👑', pts: 5,  desc: '최고 신분! 매 라운드 보유 시 +1 보너스' },
  spy:     { id: 'spy',     name: '밀정',   ico: '🎭', pts: 3,  desc: '안정 중상위 신분 (+3점)' },
  citizen: { id: 'citizen', name: '시민',   ico: '👤', pts: 2,  desc: '평범한 시민 (+2점)' },
  convict: { id: 'convict', name: '사형수', ico: '⛓️', pts: -4, desc: '폭탄 신분! 반드시 남에게 떠넘기세요 (-4점)' },
};

function dealIds(n) {
  const deck = ['noble', 'noble', 'spy', 'convict'];
  while (deck.length < n) deck.push('citizen');
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function mountIdentitySwap(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('identityswap');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'swap' | 'reveal' | 'end'
    seatsCount: Math.max(5, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 6)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 4,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 30) : (prefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // public: { seat, pid, name, isBot, bonus, locks }
    hasBots: false,
    round: 1,
    cards: {}, // host secret: { seat: cardId }
    myPriv: null, // { cardId, lastNote }
    finalCards: null, // revealed only on 'end'
    actions: {}, // host secret: { seat: { type:'swap'|'lock', target } }
    actionSeats: [],
    lastResult: null,
    feed: [],
    winner: null,
  };

  function myP() {
    return S.participants.find((p) => p.seat === mySeat) || null;
  }

  function canActNow() {
    if (dead || isSpec || S.phase !== 'swap') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!(myP() && !S.actionSeats.includes(mySeat));
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'swap') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!S.actions[p.seat]) {
          const others = S.participants.filter((x) => x.seat !== p.seat);
          S.actions[p.seat] = { type: 'swap', target: others[0].seat };
          if (!S.actionSeats.includes(p.seat)) S.actionSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미선택 좌석 자동 교환 지목', 1600);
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
    if (dead || S.phase !== 'swap' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(5, Math.min(8, Number(S.seatsCount) || 6));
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
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, bonus: 0, locks: 1 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, bonus: 0, locks: 1 });
        }
      }
      if (list.length < 5) {
        for (let i = list.length; i < 5; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, bonus: 0, locks: 1 });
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
      bonus: 0,
      locks: 1,
    }));
  }

  function pushPrivateCards(notes = {}) {
    if (!isHost) return;
    S.myPriv = { cardId: S.cards[mySeat], lastNote: notes[mySeat] || '' };
    if (!isOnline) return;
    for (const p of S.participants) {
      if (!p.isBot && S.cards[p.seat]) {
        publishPrivate(p.seat, { gameId: 'identityswap', cardId: S.cards[p.seat], lastNote: notes[p.seat] || '' });
      }
    }
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    const dealt = dealIds(S.participants.length);
    S.cards = {};
    const notes = {};
    S.participants.forEach((p, idx) => {
      S.cards[p.seat] = dealt[idx];
      notes[p.seat] = `초기 신분 [${ID_CARDS[dealt[idx]].ico} ${ID_CARDS[dealt[idx]].name}] 배정!`;
    });
    S.finalCards = null;
    S.lastResult = null;
    S.winner = null;
    S.feed = [`신분교환 시작! 귀족 2 · 밀정 1 · 사형수 1 · 시민 ${S.participants.length - 4}명`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushPrivateCards(notes);
    startSwapRound();
  }

  function startSwapRound() {
    S.phase = 'swap';
    S.actions = {};
    S.actionSeats = [];
    for (const p of S.participants) {
      if (p.isBot) {
        const myCard = S.cards[p.seat];
        const others = S.participants.filter((x) => x.seat !== p.seat);
        if (myCard === 'noble' && p.locks > 0 && (S.round >= S.roundsTotal - 1 || Math.random() < 0.55)) {
          S.actions[p.seat] = { type: 'lock', target: null };
        } else {
          const target = others[Math.floor(Math.random() * others.length)].seat;
          S.actions[p.seat] = { type: 'swap', target };
        }
        S.actionSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitAction(seat, type, targetSeat) {
    if (dead || S.phase !== 'swap') return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || S.actions[seat]) return false;
    const isLock = type === 'lock';
    if (isLock && p.locks <= 0) return false;
    if (!isLock && (targetSeat === seat || !S.participants.find((x) => x.seat === targetSeat))) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.actionSeats = [...S.actionSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'act', type: isLock ? 'lock' : 'swap', target: isLock ? null : targetSeat, seq });
      paint();
      return true;
    }

    S.actions[seat] = { type: isLock ? 'lock' : 'swap', target: isLock ? null : targetSeat };
    if (!S.actionSeats.includes(seat)) S.actionSeats.push(seat);
    sfx.chip();

    if (S.participants.every((x) => !!S.actions[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const locked = new Set();
    for (const p of S.participants) {
      if (S.actions[p.seat].type === 'lock') {
        p.locks = Math.max(0, p.locks - 1);
        locked.add(p.seat);
      }
    }

    const swapped = new Set();
    const swapLogs = [];
    const notes = {};

    // 교환 처리 (상호 지목 우선 → 이후 지목 순서대로 미교환·미잠금 대상과 교환)
    const order = S.participants.map((p) => p.seat);
    for (const a of order) {
      if (locked.has(a) || swapped.has(a)) continue;
      const b = S.actions[a].target;
      if (!b || locked.has(b) || swapped.has(b)) continue;
      if (S.actions[b].target === a) {
        [S.cards[a], S.cards[b]] = [S.cards[b], S.cards[a]];
        swapped.add(a);
        swapped.add(b);
        const na = S.participants.find((x) => x.seat === a).name;
        const nb = S.participants.find((x) => x.seat === b).name;
        swapLogs.push(`${na}⇄${nb}`);
        notes[a] = `${nb}님과 신분 교환! → [${ID_CARDS[S.cards[a]].ico} ${ID_CARDS[S.cards[a]].name}]`;
        notes[b] = `${na}님과 신분 교환! → [${ID_CARDS[S.cards[b]].ico} ${ID_CARDS[S.cards[b]].name}]`;
      }
    }
    for (const a of order) {
      if (locked.has(a) || swapped.has(a)) continue;
      const b = S.actions[a].target;
      if (!b || locked.has(b) || swapped.has(b)) continue;
      [S.cards[a], S.cards[b]] = [S.cards[b], S.cards[a]];
      swapped.add(a);
      swapped.add(b);
      const na = S.participants.find((x) => x.seat === a).name;
      const nb = S.participants.find((x) => x.seat === b).name;
      swapLogs.push(`${na}⇄${nb}`);
      notes[a] = `${nb}님과 신분 교환! → [${ID_CARDS[S.cards[a]].ico} ${ID_CARDS[S.cards[a]].name}]`;
      notes[b] = `${na}님과 신분 교환! → [${ID_CARDS[S.cards[b]].ico} ${ID_CARDS[S.cards[b]].name}]`;
    }

    for (const p of S.participants) {
      if (!notes[p.seat]) {
        notes[p.seat] = locked.has(p.seat)
          ? `🔒 잠금으로 [${ID_CARDS[S.cards[p.seat]].ico} ${ID_CARDS[S.cards[p.seat]].name}] 유지!`
          : `교환 미성사 — [${ID_CARDS[S.cards[p.seat]].ico} ${ID_CARDS[S.cards[p.seat]].name}] 유지`;
      }
      if (S.cards[p.seat] === 'noble') p.bonus += 1;
    }

    pushPrivateCards(notes);
    const lockNames = [...locked].map((st) => S.participants.find((x) => x.seat === st)?.name).join('·');
    const summary = `교환 성사: ${swapLogs.join(' · ') || '없음'}${lockNames ? ` | 🔒잠금: ${lockNames}` : ''}`;
    S.lastResult = { round: S.round, summary };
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
    startSwapRound();
  }

  function finalStandings() {
    return S.participants.map((p) => {
      const cid = (S.finalCards && S.finalCards[p.seat]) || S.cards[p.seat] || 'citizen';
      const card = ID_CARDS[cid] || ID_CARDS.citizen;
      return { ...p, card, total: card.pts + p.bonus };
    }).sort((a, b) => b.total - a.total);
  }

  function concludeMatch() {
    timer.stop();
    S.phase = 'end';
    S.finalCards = { ...S.cards };
    const ranked = finalStandings();
    const top = ranked[0].total;
    const tops = ranked.filter((p) => p.total === top);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'identityswap',
        winner: S.winner,
        participants: ranked.map((p) => ({ ...p, score: p.total })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = ranked.find((x) => x.seat === 'A') || ranked[0];
      const opp = ranked.find((x) => x.seat !== 'A') || ranked[0];
      addMatch({
        gameId: 'identityswap',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.total,
        scoreB: opp.total,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.roundsTotal, seats: S.participants.length, myCard: me.card.id },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'identityswap',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      actionSeats: S.actionSeats.slice(),
      lastResult: S.lastResult,
      finalCards: S.phase === 'end' ? S.finalCards : null,
      feed: S.feed.slice(),
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'identityswap' || dead) return;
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
    S.actionSeats = Array.isArray(snap.actionSeats) ? snap.actionSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.finalCards = snap.finalCards || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;

    if (wasEnd && S.phase === 'swap') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      const ranked = finalStandings();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'identityswap',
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
      toast(rejected.reason || '선택할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '신분교환 연결 중', '호스트가 비밀 신분 카드를 배분하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">IDENTITY SWAP · 5~8P</div><h1>신분교환</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">NOBLE · CITIZEN · CONVICT · SECRET SWAP</span>
            <h2>귀족을 지키고, 사형수를 떠넘겨라</h2>
            <p>각자 비밀 신분(<b>👑귀족+5 · 🎭밀정+3 · 👤시민+2 · ⛓️사형수-4</b>)을 받습니다.<br>매 라운드 <b>🔄상대 지목 교환</b> 또는 <b>🔒신분 잠금(1회)</b>으로 최종 최고 신분을 차지하세요!</p>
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
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">신분교환 시작</button>
        </div>
      </div>`;
      return;
    }

    const me = myP();
    const myCan = canActNow();
    const myCard = S.myPriv?.cardId ? ID_CARDS[S.myPriv.cardId] : null;

    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 신분교환 정산`, detail: isHost ? '내 바뀐 신분을 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 교환 대상 선택 또는 잠금`, detail: myCard ? `현재 내 신분: ${myCard.ico} ${myCard.name} (${myCard.pts > 0 ? `+${myCard.pts}` : myCard.pts}점)` : '' })
          : turnBannerHTML({ state: 'wait', label: '선택 완료', detail: isSpec ? '참가자들이 신분교환을 진행 중…' : '다른 참가자들의 선택을 기다리는 중…' });

    const privHtml = !isSpec && myCard ? `
      <div class="sp-secret">
        <span>🔐 내 비공개 신분: ${myCard.ico} ${myCard.name} (${myCard.pts > 0 ? `+${myCard.pts}` : myCard.pts}점) · 🔒잠금 ${me ? me.locks : 0}회</span>
        <b>${esc(S.myPriv.lastNote || myCard.desc)}</b>
      </div>` : '';

    const seatsHtml = `<div class="fhl-seats">
      ${S.participants.map((p) => {
        const finC = S.finalCards ? ID_CARDS[S.finalCards[p.seat]] : null;
        return `<div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'swap' && S.actionSeats.includes(p.seat) ? 'is-done' : ''}">
          <span class="fhl-sname">${esc(p.name)}</span>
          <b>${finC ? `${finC.ico}${finC.pts + p.bonus}점` : `+${p.bonus}보너스`}</b>
          <small>${finC ? finC.name : `🔒${p.locks} ${S.phase === 'swap' && S.actionSeats.includes(p.seat) ? '✓' : ''}`}</small>
        </div>`;
      }).join('')}
    </div>`;

    const swapUi = S.phase === 'swap' ? (
      myCan ? (() => {
        const others = S.participants.filter((p) => p.seat !== mySeat);
        return `<div class="h13-acts">
          ${me && me.locks > 0 ? `<button type="button" class="btn btn-ghost btn-block" data-swap-lock="1">🔒 내 신분 잠금 (이번 라운드 교환 거부 · 1회 남음)</button>` : ''}
          <div class="h13-ahead">🔄 신분을 교환할 상대를 지목하세요</div>
          <div class="rr-targets">
            ${others.map((o) => `<button type="button" class="btn btn-gold" data-swap-to="${o.seat}">🔄 ${esc(o.name)}</button>`).join('')}
          </div>
        </div>`;
      })()
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 신분교환을 결정 중입니다…' : '선택을 마쳤습니다. 교환 결과를 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 교환 보고</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${S.roundsTotal})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const ranked = finalStandings();
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${S.winner === 'draw' ? '공동 1위!' : `${esc(ranked[0].name)} 최종 우승!`}</h2>
        <p>${ranked.slice(0, 4).map((p, i) => `${i + 1}위 ${esc(p.name)} ${p.card.ico}${p.total}점`).join(' · ')}</p>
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
        <div class="ghead-title"><div class="k">IDENTITY SWAP · ${S.participants.length}P</div><h1>신분교환 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'swap' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">교환 / 잠금</span>
      </div>` : ''}
      ${privHtml}
      ${seatsHtml}
      ${resultHtml}
      ${swapUi}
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
      if (a === 'rules') { openRules('identityswap'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('identityswap', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 6; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 4; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    if (e.target.closest('[data-swap-lock]') && canActNow()) {
      submitAction(mySeat, 'lock', null);
      return;
    }
    const sw = e.target.closest('[data-swap-to]');
    if (sw && canActNow()) {
      submitAction(mySeat, 'swap', sw.dataset.swapTo);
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
          pushPrivateCards();
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'act' && act.seat) {
          const ok = submitAction(act.seat, act.type, act.target);
          if (!ok) { actSync.rejectHost(act, '선택할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'identityswap' || dead) return;
        S.myPriv = priv;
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
