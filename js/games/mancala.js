/* ==========================================================================
   games/mancala.js — 균형의 만칼라 (MANCALA BALANCE · 데블스 플랜 S2 1:1)
   · 6구멍 × 2줄 + 양쪽 창고(Store) · 빨강(R)·파랑(B)·골드(G) 3색 구슬 씨 뿌리기
   · 마지막 구슬이 내 창고에 닿으면 보너스 턴! 빈 내 구멍에 닿으면 맞은편 가로채기!
   · 최종 점수 = 창고 총 구슬 + 3색 균형 보너스(최소 색 개수 × 2 + 완전 균형 시 +4)
   · AI 대전 / 온라인 1:1 실시간 (createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const PER_PIT_OPTS = [3, 4];
const TIMER_OPTS = [0, 20, 30, 45];
const COLORS = ['R', 'B', 'G'];
const STORE_A = 6;
const STORE_B = 13;

function initPits(perPit = 4) {
  // 14칸: 0..5 = A 구멍, 6 = A 창고, 7..12 = B 구멍, 13 = B 창고
  const pits = Array.from({ length: 14 }, () => []);
  const bag = [];
  const total = perPit * 12;
  for (let i = 0; i < total; i += 1) bag.push(COLORS[i % 3]);
  // 셔플
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  let k = 0;
  for (const idx of [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12]) {
    for (let m = 0; m < perPit; m += 1) pits[idx].push(bag[k++]);
  }
  return pits;
}

function ownRange(side) {
  return side === 'A' ? [0, 1, 2, 3, 4, 5] : [7, 8, 9, 10, 11, 12];
}

function storeOf(side) {
  return side === 'A' ? STORE_A : STORE_B;
}

function countColors(arr) {
  let R = 0; let B = 0; let G = 0;
  for (const c of arr) {
    if (c === 'R') R += 1;
    else if (c === 'B') B += 1;
    else G += 1;
  }
  return { R, B, G, total: arr.length };
}

export function scoreOfStore(arr) {
  const c = countColors(arr);
  const minC = Math.min(c.R, c.B, c.G);
  const maxC = Math.max(c.R, c.B, c.G);
  const balanceBonus = minC * 2 + (c.total > 0 && minC === maxC ? 4 : 0);
  return {
    ...c,
    minC,
    balanceBonus,
    score: c.total + balanceBonus,
  };
}

/** 씨 뿌리기 순수 시뮬레이션 */
export function simulateSow(origPits, pitIdx, side) {
  const pits = origPits.map((p) => p.slice());
  const stones = pits[pitIdx];
  if (!stones || !stones.length) return null;
  pits[pitIdx] = [];
  const oppStore = side === 'A' ? STORE_B : STORE_A;
  const myStore = storeOf(side);
  const myIndices = ownRange(side);
  let cur = pitIdx;
  while (stones.length) {
    cur = (cur + 1) % 14;
    if (cur === oppStore) continue;
    pits[cur].push(stones.shift());
  }

  let extraTurn = false;
  let captured = 0;
  if (cur === myStore) {
    extraTurn = true;
  } else if (myIndices.includes(cur) && pits[cur].length === 1) {
    const oppPit = 12 - cur;
    if (pits[oppPit].length > 0) {
      captured = pits[oppPit].length + 1;
      pits[myStore].push(...pits[oppPit], ...pits[cur]);
      pits[oppPit] = [];
      pits[cur] = [];
    }
  }

  // 한쪽 구멍이 모두 비면 종료 → 남은 구슬 각자 창고로 회수
  const aEmpty = ownRange('A').every((i) => pits[i].length === 0);
  const bEmpty = ownRange('B').every((i) => pits[i].length === 0);
  const ended = aEmpty || bEmpty;
  if (ended) {
    for (const i of ownRange('A')) { pits[STORE_A].push(...pits[i]); pits[i] = []; }
    for (const i of ownRange('B')) { pits[STORE_B].push(...pits[i]); pits[i] = []; }
  }
  return { pits, lastPit: cur, extraTurn: !ended && extraTurn, captured, ended };
}

function pickAiPit(pits, persona) {
  const legal = ownRange('B').filter((i) => pits[i].length > 0);
  if (!legal.length) return -1;
  let best = legal[0];
  let bestVal = -1e9;
  for (const idx of legal) {
    const sim = simulateSow(pits, idx, 'B');
    if (!sim) continue;
    const scB = scoreOfStore(sim.pits[STORE_B]).score;
    const scA = scoreOfStore(sim.pits[STORE_A]).score;
    let val = (scB - scA) * 5 + Math.random() * 2.5;
    if (sim.extraTurn) val += persona === 'aggressive' ? 14 : 11;
    if (sim.captured > 0) val += sim.captured * 4.5;
    if (sim.ended) val += (scB > scA ? 200 : (scB < scA ? -200 : 0));
    if (persona === 'bluffer') val += Math.random() * 6;
    if (val > bestVal) {
      bestVal = val;
      best = idx;
    }
  }
  return best;
}

export function mountMancala(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('mancala');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let aiTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'end'
    perPit: Number(isOnline ? netSet.perPit : prefs.perPit) === 3 ? 3 : 4,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    names: {
      A: isOnline ? ((room.meta && room.meta.hostName) || '호스트') : (saved.players.me || '나'),
      B: isOnline ? ((room.meta && room.meta.guestName) || '게스트') : 'AI 전략가',
    },
    pits: initPits(4),
    turn: 'A',
    turnCount: 1,
    lastPit: -1,
    notice: '',
    winner: null,
    recorded: false,
  };

  function nameOf(side) {
    return S.names[side] || (side === 'A' ? '플레이어 A' : '플레이어 B');
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      const legal = ownRange(S.turn).filter((i) => S.pits[i].length > 0);
      if (legal.length) {
        toast(`${nameOf(S.turn)} 시간 초과 · 자동 씨 뿌리기`, 1400);
        doSow(S.turn, legal[0]);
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
    if (dead || S.phase !== 'play' || !S.timerSec || (isOnline && !isHost) || (!isOnline && S.turn === 'B')) {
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

  function startMatch() {
    clearTimeout(aiTimer);
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = isOnline
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : { A: st.players.me || '나', B: `AI · ${personaById(S.persona).name}` };
    S.pits = initPits(S.perPit);
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.turnCount = 1;
    S.lastPit = -1;
    S.winner = null;
    S.recorded = false;
    S.phase = 'play';
    S.notice = `${nameOf(S.turn)}님 선공! 구슬을 뿌려 창고와 3색 균형 보너스를 모두 노리세요.`;
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleAi();
  }

  function doSow(side, pitIdx) {
    if (dead || S.phase !== 'play' || S.turn !== side) return false;
    if (!ownRange(side).includes(pitIdx) || !S.pits[pitIdx].length) return false;
    const sim = simulateSow(S.pits, pitIdx, side);
    if (!sim) return false;

    S.pits = sim.pits;
    S.lastPit = sim.lastPit;

    if (sim.ended) {
      const a = scoreOfStore(S.pits[STORE_A]);
      const b = scoreOfStore(S.pits[STORE_B]);
      const w = a.score > b.score ? 'A' : (b.score > a.score ? 'B' : 'draw');
      S.phase = 'end';
      S.winner = w;
      S.notice = `경기 종료! ${nameOf('A')} ${a.score}점(구슬 ${a.total}+균형 ${a.balanceBonus}) vs ${nameOf('B')} ${b.score}점(구슬 ${b.total}+균형 ${b.balanceBonus})`;
      clearTimeout(aiTimer);
      timer.stop();
      if (isOnline) {
        if (isHost) {
          finishOnlineMatch({
            room,
            gameId: 'mancala',
            winner: w,
            scoreA: a.score,
            scoreB: b.score,
            names: { ...S.names },
            extra: { turns: S.turnCount },
          });
        }
      } else if (!S.recorded) {
        S.recorded = true;
        addMatch({
          gameId: 'mancala',
          mode: 'ai',
          winner: w,
          scoreA: a.score,
          scoreB: b.score,
          names: { ...S.names },
          meta: { persona: S.persona, turns: S.turnCount },
        });
      }
      if (w === 'draw') sfx.draw();
      else if (w === mySeat) sfx.win();
      else sfx.lose();
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
      return true;
    }

    if (sim.captured > 0) {
      S.notice = `⚡ 가로채기! ${nameOf(side)}님이 맞은편 구슬 포함 ${sim.captured}개를 창고로 가져왔습니다!`;
      sfx.point();
    } else if (sim.extraTurn) {
      S.notice = `✨ 보너스 턴! ${nameOf(side)}님의 마지막 구슬이 창고에 닿아 한 번 더 진행합니다!`;
      sfx.point();
    } else {
      S.notice = `${nameOf(side)}님이 씨를 뿌렸습니다.`;
      sfx.place();
    }

    if (!sim.extraTurn) {
      S.turn = side === 'A' ? 'B' : 'A';
      S.turnCount += 1;
    }
    timer.stop();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleAi();
    return true;
  }

  function scheduleAi() {
    clearTimeout(aiTimer);
    if (dead || isOnline || S.phase !== 'play' || S.turn !== 'B') return;
    aiTimer = window.setTimeout(() => {
      if (dead || S.phase !== 'play' || S.turn !== 'B') return;
      const pit = pickAiPit(S.pits, S.persona);
      if (pit >= 0) doSow('B', pit);
    }, 520);
  }

  function makeSnapshot() {
    return {
      gameId: 'mancala',
      phase: S.phase,
      perPit: S.perPit,
      timerSec: S.timerSec,
      names: { ...S.names },
      pits: S.pits,
      turn: S.turn,
      turnCount: S.turnCount,
      lastPit: S.lastPit,
      notice: S.notice,
      winner: S.winner,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'mancala' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'play';
    S.perPit = snap.perPit || 4;
    S.timerSec = snap.timerSec || 0;
    S.names = snap.names || S.names;
    S.pits = Array.isArray(snap.pits) ? snap.pits : S.pits;
    S.turn = snap.turn || 'A';
    S.turnCount = snap.turnCount || 1;
    S.lastPit = snap.lastPit ?? -1;
    S.notice = snap.notice || '';
    S.winner = snap.winner || null;
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      const a = scoreOfStore(S.pits[STORE_A]);
      const b = scoreOfStore(S.pits[STORE_B]);
      recordOnlineMatchOnce(S, {
        gameId: 'mancala',
        winner: S.winner,
        scoreA: a.score,
        scoreB: b.score,
        names: S.names,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    paint();
  }

  const DOT_MARK = {
    R: { sym: '●', label: '빨강' },
    B: { sym: '▲', label: '파랑' },
    G: { sym: '■', label: '골드' },
  };
  function beadsDots(arr) {
    return arr.slice(0, 12).map((c) => {
      const m = DOT_MARK[c] || DOT_MARK.R;
      return `<i class="mc-dot c-${c.toLowerCase()}" aria-label="${m.label}">${m.sym}</i>`;
    }).join('')
      + (arr.length > 12 ? `<em class="mc-more">+${arr.length - 12}</em>` : '');
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '균형의 만칼라 연결 중', '호스트가 보드를 준비하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">MANCALA BALANCE · 1:1</div><h1>균형의 만칼라</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">COLOR BALANCE MANCALA</span>
            <h2>씨를 뿌리고 3색의 균형을 완성하라</h2>
            <p>내 구멍을 탭해 구슬을 반시계 방향으로 뿌립니다. 내 창고에 닿으면 <b>연속 턴</b>, 빈 내 구멍에 닿으면 <b>맞은편 가로채기</b>! 최종 점수는 <b>구슬 수 + 3색 균형 보너스</b>로 결정됩니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">구멍당 초기 구슬</div>
            <div class="seg">${PER_PIT_OPTS.map((n) => `<button type="button" data-perpit="${n}" class="${S.perPit === n ? 'is-active gold' : ''}">${n}개 (${n === 3 ? '빠른 판' : '정통 판'})</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const myStoreIdx = storeOf(mySeat);
    const oppStoreIdx = storeOf(oppSeat);
    const mySc = scoreOfStore(S.pits[myStoreIdx]);
    const oppSc = scoreOfStore(S.pits[oppStoreIdx]);
    const myRow = mySeat === 'A' ? [0, 1, 2, 3, 4, 5] : [7, 8, 9, 10, 11, 12];
    const oppRow = mySeat === 'A' ? [12, 11, 10, 9, 8, 7] : [5, 4, 3, 2, 1, 0];
    const myTurn = S.phase === 'play' && S.turn === mySeat && !actSync.isLocked();
    const isEnd = S.phase === 'end';
    const isMeWin = S.winner === mySeat;

    const pitBtn = (idx, mine) => {
      const arr = S.pits[idx] || [];
      const canTap = mine && myTurn && arr.length > 0;
      return `<button type="button" class="mc-pit ${mine ? 'is-mine' : 'is-opp'} ${canTap ? 'is-can' : ''} ${S.lastPit === idx ? 'is-last' : ''}" data-pit="${idx}" ${canTap ? '' : 'disabled'}>
        <b class="mc-cnt">${arr.length}</b>
        <span class="mc-dots">${beadsDots(arr)}</span>
      </button>`;
    };

    const storeBar = (sc, label, seat, isLast) => `
      <div class="mc-store ${seat === mySeat ? 'is-mine' : 'is-opp'} ${S.phase === 'play' && S.turn === seat ? 'is-turn' : ''} ${isLast ? 'is-last' : ''}">
        <div class="mc-st-top">
          <span>${esc(label)}</span>
          <b>${sc.score}<i>점</i></b>
        </div>
        <div class="mc-st-meta">
          <span class="mc-c r">🔴● ${sc.R}</span>
          <span class="mc-c b">🔵▲ ${sc.B}</span>
          <span class="mc-c g">🟡■ ${sc.G}</span>
          <em class="mc-bal">균형 +${sc.balanceBonus}</em>
        </div>
      </div>`;

    const resCard = isEnd ? `<div class="result-screen">
      <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
      <h2>${S.winner === 'draw' ? '무승부' : (isMeWin ? '균형 승리!' : '패배')}</h2>
      <p>${esc(S.notice)}</p>
      <div class="rs-actions">
        ${isOnline
          ? (isHost
            ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button>
               <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
            : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
          : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button>
             <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
             <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
      </div>
    </div>` : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">MANCALA BALANCE · 1:1</div><h1>균형의 만칼라 <small>T${S.turnCount}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', detail: '아래 내 구멍 중 1칸을 탭해 구슬을 뿌리세요' }
        : { state: 'opp', detail: `${nameOf(S.turn)}님이 구슬을 고르는 중…` })}

      ${!isEnd && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${esc(nameOf(S.turn))}</span>
      </div>` : ''}

      ${S.notice ? `<div class="nj-notice">${esc(S.notice)}</div>` : ''}

      <div class="mc-board">
        ${storeBar(oppSc, `${nameOf(oppSeat)} 창고`, oppSeat, S.lastPit === oppStoreIdx)}
        <div class="mc-dir-hint">◀ 상대 구멍 (진행 방향)</div>
        <div class="mc-row">${oppRow.map((i) => pitBtn(i, false)).join('')}</div>
        <div class="mc-row">${myRow.map((i) => pitBtn(i, true)).join('')}</div>
        <div class="mc-dir-hint is-mine">내 구멍 (반시계 진행) ▶</div>
        ${storeBar(mySc, `${nameOf(mySeat)} 창고 (나)`, mySeat, S.lastPit === myStoreIdx)}
      </div>

      ${resCard}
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
      if (a === 'rules') { openRules('mancala'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('mancala', { perPit: S.perPit, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const nb = e.target.closest('[data-perpit]');
      if (nb) { sfx.tap(); S.perPit = Number(nb.dataset.perpit) === 3 ? 3 : 4; paint(); return; }
      const tb = e.target.closest('[data-timer]');
      if (tb) { sfx.tap(); S.timerSec = Number(tb.dataset.timer) || 0; paint(); return; }
      return;
    }

    const pitEl = e.target.closest('[data-pit]');
    if (pitEl && !pitEl.disabled && S.phase === 'play' && S.turn === mySeat) {
      const idx = Number(pitEl.dataset.pit);
      if (isOnline && !isHost) {
        if (actSync.isLocked()) return;
        sfx.place();
        sendAction({ t: 'sow', pit: idx, seq: actSync.nextSeq() });
        paint();
        return;
      }
      doSow(mySeat, idx);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'sync') { flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (a.t === 'sow') ok = doSow('B', Number(a.pit));
        else if (a.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && a.seq) flushPublish(makeSnapshot());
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
      clearTimeout(aiTimer);
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
