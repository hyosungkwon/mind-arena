/* ==========================================================================
   games/numberjangki.js — 숫자 장기 (NUMBER JANGKI · 더 지니어스 S4 결승 1:1)
   · 5×4 보드 · 각자 👑왕(1) + 숫자 말 1~7(7) = 8기물 비공개 배치
   · 매 턴 상하좌우 1칸 이동 · 충돌 시 두 숫자 공개 후 승부!
   · 큰 숫자가 승리하되, 1은 7을 이기는 역전 규칙! 같은 숫자는 동반 탈락
   · 상대 👑왕 포획 또는 내 왕이 상대 끝줄 도달 시 즉시 승리
   · AI 대전 / 온라인 1:1 실시간 (미공개 상대 숫자 완벽 마스킹 + actSeq 동기화)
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

const ROWS = 5;
const COLS = 4;
const TURN_OPTIONS = [40, 60, 80];
const TIMER_OPTIONS = [0, 20, 30, 45];
const PIECE_CODES = ['K', '1', '2', '3', '4', '5', '6', '7'];

function inside(r, c) {
  return r >= 0 && r < ROWS && c >= 0 && c < COLS;
}

function homeIndices(side) {
  // B: rows 0..1 (0..7), A: rows 3..4 (12..19)
  return side === 'B'
    ? [0, 1, 2, 3, 4, 5, 6, 7]
    : [12, 13, 14, 15, 16, 17, 18, 19];
}

function makePiece(side, code) {
  if (code === 'K') return { side, type: 'K', num: 0, revealed: false };
  return { side, type: 'N', num: Number(code), revealed: false };
}

function isValidLayout(arr) {
  if (!Array.isArray(arr) || arr.length !== 8) return false;
  const sorted = arr.map(String).slice().sort();
  const expect = PIECE_CODES.slice().sort();
  return sorted.every((v, i) => v === expect[i]);
}

function buildPresetLayout(side, style = 'balanced') {
  // 8 slots: for B -> row 0 (back: 0..3), row 1 (front: 4..7)
  //          for A -> row 3 (front: 0..3), row 4 (back: 4..7)
  const back = ['K', '2', '3', '5'];
  const front = ['1', '4', '6', '7'];
  if (style === 'random') {
    const all = PIECE_CODES.slice();
    for (let i = all.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [all[i], all[j]] = [all[j], all[i]];
    }
    return all;
  }
  const shuffle = (a) => {
    const out = a.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const bRow = shuffle(back);
  const fRow = shuffle(front);
  return side === 'B' ? [...bRow, ...fRow] : [...fRow, ...bRow];
}

function legalMovesFrom(board, idx, side) {
  const pc = board[idx];
  if (!pc || pc.side !== side) return [];
  const r = Math.floor(idx / COLS);
  const c = idx % COLS;
  const out = [];
  for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const nr = r + dr;
    const nc = c + dc;
    if (!inside(nr, nc)) continue;
    const ti = nr * COLS + nc;
    const target = board[ti];
    if (target && target.side === side) continue;
    out.push(ti);
  }
  return out;
}

/** 전투 판정: 'att' (공격자 승) | 'def' (방어자 승) | 'both' (동반 탈락) */
export function resolveBattle(att, def) {
  if (def.type === 'K') return 'att';
  if (att.type === 'K') return 'def';
  if (att.num === def.num) return 'both';
  if (att.num === 1 && def.num === 7) return 'att';
  if (att.num === 7 && def.num === 1) return 'def';
  return att.num > def.num ? 'att' : 'def';
}

function pieceLabel(pc) {
  if (!pc) return '';
  return pc.type === 'K' ? '👑' : String(pc.num);
}

function boardStats(board, side) {
  let count = 0;
  let sum = 0;
  for (const pc of board) {
    if (pc && pc.side === side) {
      count += 1;
      sum += pc.type === 'K' ? 0 : pc.num;
    }
  }
  return { count, sum };
}

function pickAiMove(board, side, persona) {
  const moves = [];
  for (let i = 0; i < ROWS * COLS; i += 1) {
    if (board[i] && board[i].side === side) {
      for (const to of legalMovesFrom(board, i, side)) {
        moves.push({ from: i, to });
      }
    }
  }
  if (!moves.length) return null;
  let best = moves[0];
  let bestSc = -1e9;
  for (const m of moves) {
    const att = board[m.from];
    const def = board[m.to];
    const tr = Math.floor(m.to / COLS);
    let sc = Math.random() * 8;
    // 왕 적진 돌파 최우선!
    if (att.type === 'K') {
      if (def) {
        sc += def.type === 'K' ? 5000 : -900;
      } else if (tr === ROWS - 1) {
        sc += 4000;
      } else {
        sc -= 18; // 왕은 평소 뒤에서 안전하게 유지
        if (tr >= 2) sc += 10;
      }
    } else if (def) {
      if (def.revealed) {
        const res = resolveBattle(att, def);
        if (res === 'att') sc += (def.type === 'K' ? 5000 : 80 + def.num * 8);
        else if (res === 'both') sc += (att.num <= 3 ? 12 : -15);
        else sc -= 120;
      } else {
        // 미공개 상대 공격: 높은 숫자(5~7)나 1(7 저격)은 공격 선호
        const aggro = persona === 'aggressive' ? 28 : (persona === 'cautious' ? -6 : 14);
        sc += aggro + (att.num >= 5 ? 24 : (att.num === 1 ? 14 : -10));
      }
    } else {
      // 전진 선호 (B는 row가 커질수록 전진)
      sc += tr * (persona === 'aggressive' ? 7 : 4.5);
      if (att.num === 7 && tr >= 2) sc += 8;
      if (att.num === 1 && tr >= 2) sc += 6;
    }
    if (sc > bestSc) {
      bestSc = sc;
      best = m;
    }
  }
  return best;
}

export function mountNumberJangki(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('numberjangki');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let aiTimer = 0;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'place' | 'play' | 'end'
    maxTurns: Number(isOnline ? netSet.turns : prefs.turns) || 60,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    names: {
      A: isOnline ? ((room.meta && room.meta.hostName) || '호스트') : (saved.players.me || '나'),
      B: isOnline ? ((room.meta && room.meta.guestName) || '게스트') : 'AI 전략가',
    },
    board: Array.from({ length: ROWS * COLS }, () => null),
    draftA: buildPresetLayout('A'),
    draftB: buildPresetLayout('B'),
    readyA: false,
    readyB: false,
    swapIdx: null, // 배치 단계에서 선택한 내 슬롯 (0..7)
    turn: 'A',
    turnCount: 1,
    selIdx: null,
    lastMove: null, // { from, to, side }
    lastBattle: null, // { at, attSide, attLabel, defSide, defLabel, outcome, text }
    notice: '',
    winner: null,
    winReason: '',
    recorded: false,
  };

  function nameOf(side) {
    return S.names[side] || (side === 'A' ? '플레이어 A' : '플레이어 B');
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || (isOnline && !isHost)) return;
      if (S.phase === 'place') {
        if (!S.readyA) confirmPlace('A', S.draftA);
        if (!S.readyB) confirmPlace('B', S.draftB);
        return;
      }
      if (S.phase === 'play') {
        const mv = pickAiMove(S.board, S.turn, 'cautious');
        if (mv) {
          toast(`${nameOf(S.turn)} 시간 초과 · 자동 이동`, 1500);
          applyMove(S.turn, mv.from, mv.to);
        }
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
    if (dead || !S.timerSec || (isOnline && !isHost) || (S.phase !== 'place' && S.phase !== 'play')) {
      timer.stop();
      return;
    }
    if (S.phase === 'play' && !isOnline && S.turn === 'B') {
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

  /* ---------- 경기 시작 · 배치 · 이동 ---------- */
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
    S.board = Array.from({ length: ROWS * COLS }, () => null);
    S.draftA = buildPresetLayout('A');
    S.draftB = buildPresetLayout('B');
    S.readyA = false;
    S.readyB = !isOnline; // AI는 자동 배치 확정
    S.swapIdx = null;
    S.turn = Math.random() < 0.5 ? 'A' : 'B';
    S.turnCount = 1;
    S.selIdx = null;
    S.lastMove = null;
    S.lastBattle = null;
    S.winner = null;
    S.winReason = '';
    S.recorded = false;
    S.phase = 'place';
    S.notice = '내 진영 8칸에 👑왕과 1~7 숫자 말을 비공개 배치하세요. 두 칸을 탭하면 서로 바꿀 수 있습니다.';
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function confirmPlace(side, layout) {
    if (dead || S.phase !== 'place') return false;
    if (!isValidLayout(layout)) return false;
    if (side === 'A') {
      if (S.readyA) return false;
      S.draftA = layout.map(String);
      S.readyA = true;
    } else {
      if (S.readyB) return false;
      S.draftB = layout.map(String);
      S.readyB = true;
    }
    S.swapIdx = null;
    sfx.place();

    if (S.readyA && S.readyB) {
      S.board = Array.from({ length: ROWS * COLS }, () => null);
      homeIndices('A').forEach((cellIdx, i) => { S.board[cellIdx] = makePiece('A', S.draftA[i]); });
      homeIndices('B').forEach((cellIdx, i) => { S.board[cellIdx] = makePiece('B', S.draftB[i]); });
      S.phase = 'play';
      S.turnCount = 1;
      S.notice = `배치 완료! ${nameOf(S.turn)}님 선공으로 시작합니다.`;
      timer.stop();
      sfx.point();
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
      syncTimer();
      scheduleAi();
      return true;
    }

    S.notice = `${nameOf(side === 'A' ? 'B' : 'A')}님의 배치 확정을 기다리는 중…`;
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    return true;
  }

  function applyMove(side, from, to) {
    if (dead || S.phase !== 'play' || S.turn !== side) return false;
    const legal = legalMovesFrom(S.board, from, side);
    if (!legal.includes(to)) return false;

    const att = S.board[from];
    const def = S.board[to];
    S.board[from] = null;
    S.selIdx = null;
    S.lastMove = { from, to, side };
    S.lastBattle = null;

    let winner = null;
    let reason = '';

    if (def) {
      const outcome = resolveBattle(att, def);
      const aLbl = pieceLabel(att);
      const dLbl = pieceLabel(def);
      if (outcome === 'att') {
        att.revealed = true;
        S.board[to] = att;
        const giant = att.type === 'N' && att.num === 1 && def.type === 'N' && def.num === 7;
        const txt = def.type === 'K'
          ? `⚔️ ${nameOf(side)}의 [${aLbl}]이(가) 상대 👑왕을 포획했습니다!`
          : giant
            ? `⚡ 대역전! ${nameOf(side)}의 [1]이(가) 상대 [7]을 격파했습니다!`
            : `⚔️ 전투 승리! [${aLbl}]이(가) 상대 [${dLbl}]을(를) 제압했습니다.`;
        S.lastBattle = { at: to, attSide: side, attLabel: aLbl, defSide: def.side, defLabel: dLbl, outcome, text: txt };
        S.notice = txt;
        sfx.point();
        if (def.type === 'K') {
          winner = side;
          reason = `${nameOf(side)}님이 상대 👑왕을 포획했습니다!`;
        }
      } else if (outcome === 'def') {
        def.revealed = true;
        S.board[to] = def;
        const giant = def.type === 'N' && def.num === 1 && att.type === 'N' && att.num === 7;
        const txt = att.type === 'K'
          ? `💥 ${nameOf(side)}의 👑왕이 상대 [${dLbl}]에게 반격당해 쓰러졌습니다!`
          : giant
            ? `⚡ 역전 반격! 숨어 있던 [1]이(가) 공격한 [7]을 잡아냈습니다!`
            : `🛡️ 방어 성공! 상대 [${dLbl}]이(가) 공격한 [${aLbl}]을(를) 막아냈습니다.`;
        S.lastBattle = { at: to, attSide: side, attLabel: aLbl, defSide: def.side, defLabel: dLbl, outcome, text: txt };
        S.notice = txt;
        sfx.error();
        if (att.type === 'K') {
          winner = def.side;
          reason = `${nameOf(side)}의 👑왕이 전투에서 포획되었습니다!`;
        }
      } else {
        S.board[to] = null;
        const txt = `💥 동반 탈락! 양쪽 모두 [${aLbl}]으로 상쇄되었습니다.`;
        S.lastBattle = { at: to, attSide: side, attLabel: aLbl, defSide: def.side, defLabel: dLbl, outcome, text: txt };
        S.notice = txt;
        sfx.flip();
      }
    } else {
      S.board[to] = att;
      S.notice = `${nameOf(side)}님이 말을 이동했습니다.`;
      sfx.place();
    }

    // 왕 상대 끝줄 돌파 체크
    if (!winner && S.board[to] && S.board[to].type === 'K') {
      const tr = Math.floor(to / COLS);
      if ((side === 'A' && tr === 0) || (side === 'B' && tr === ROWS - 1)) {
        winner = side;
        reason = `👑 ${nameOf(side)}의 왕이 상대 진영 끝줄을 돌파했습니다!`;
      }
    }

    if (winner) {
      finishGame(winner, reason);
      return true;
    }

    if (S.turnCount >= S.maxTurns) {
      const stA = boardStats(S.board, 'A');
      const stB = boardStats(S.board, 'B');
      let w = 'draw';
      if (stA.count !== stB.count) w = stA.count > stB.count ? 'A' : 'B';
      else if (stA.sum !== stB.sum) w = stA.sum > stB.sum ? 'A' : 'B';
      finishGame(w, `${S.maxTurns}턴 종료 — 생존 기물 판정 (A ${stA.count}개/합 ${stA.sum} · B ${stB.count}개/합 ${stB.sum})`);
      return true;
    }

    S.turn = side === 'A' ? 'B' : 'A';
    S.turnCount += 1;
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
      const mv = pickAiMove(S.board, 'B', S.persona);
      if (mv) applyMove('B', mv.from, mv.to);
    }, 520);
  }

  function finishGame(winner, reason) {
    if (S.phase === 'end') return;
    clearTimeout(aiTimer);
    timer.stop();
    S.phase = 'end';
    S.winner = winner;
    S.winReason = reason;
    S.notice = reason;
    const stA = boardStats(S.board, 'A');
    const stB = boardStats(S.board, 'B');
    if (isOnline) {
      if (isHost) {
        finishOnlineMatch({
          room,
          gameId: 'numberjangki',
          winner,
          scoreA: stA.count,
          scoreB: stB.count,
          names: { ...S.names },
          extra: { turns: S.turnCount },
        });
      }
    } else if (!S.recorded) {
      S.recorded = true;
      addMatch({
        gameId: 'numberjangki',
        mode: 'ai',
        winner,
        scoreA: stA.count,
        scoreB: stB.count,
        names: { ...S.names },
        meta: { persona: S.persona, turns: S.turnCount },
      });
    }
    if (winner === 'draw') sfx.draw();
    else if (winner === mySeat) sfx.win();
    else sfx.lose();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  /* ---------- 온라인 마스킹 스냅샷 (미공개 A 숫자는 절대 전송 금지!) ---------- */
  function makeSnapshot() {
    const revealAll = S.phase === 'end';
    const maskedBoard = S.board.map((pc) => {
      if (!pc) return null;
      if (pc.side === 'B' || revealAll || pc.revealed) return { ...pc };
      return { side: 'A', type: 'H', num: null, revealed: false };
    });
    return {
      gameId: 'numberjangki',
      phase: S.phase,
      maxTurns: S.maxTurns,
      timerSec: S.timerSec,
      names: { ...S.names },
      board: maskedBoard,
      readyA: S.readyA,
      readyB: S.readyB,
      turn: S.turn,
      turnCount: S.turnCount,
      lastMove: S.lastMove,
      lastBattle: S.lastBattle,
      notice: S.notice,
      winner: S.winner,
      winReason: S.winReason,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'numberjangki' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    const prevPhase = S.phase;
    S.phase = snap.phase || 'place';
    S.maxTurns = snap.maxTurns || 60;
    S.timerSec = snap.timerSec || 0;
    S.names = snap.names || S.names;
    S.board = Array.isArray(snap.board) ? snap.board : S.board;
    S.readyA = !!snap.readyA;
    S.readyB = !!snap.readyB;
    S.turn = snap.turn || 'A';
    S.turnCount = snap.turnCount || 1;
    S.lastMove = snap.lastMove || null;
    S.lastBattle = snap.lastBattle || null;
    S.notice = snap.notice || '';
    S.winner = snap.winner || null;
    S.winReason = snap.winReason || '';
    if (prevPhase !== 'place' && S.phase === 'place') {
      S.draftB = buildPresetLayout('B');
      S.swapIdx = null;
      S.selIdx = null;
    }
    if (wasEnd && S.phase === 'place') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      const stA = boardStats(S.board, 'A');
      const stB = boardStats(S.board, 'B');
      recordOnlineMatchOnce(S, {
        gameId: 'numberjangki',
        winner: S.winner,
        scoreA: stA.count,
        scoreB: stB.count,
        names: S.names,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    paint();
  }

  /* ---------- 렌더 ---------- */
  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '숫자 장기 연결 중', '호스트가 대국을 준비하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">NUMBER JANGKI · 1:1</div><h1>숫자 장기</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">BLIND NUMBER CHESS</span>
            <h2>숫자를 숨긴 채 상대의 왕을 잡아라</h2>
            <p>각자 <b>👑왕 + 숫자 1~7</b>을 비공개로 배치합니다. 충돌 시 큰 숫자가 이기지만 <b>1은 7을 이기는 역전 규칙</b>이 숨어 있습니다!</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">최대 턴</div>
            <div class="seg">${TURN_OPTIONS.map((n) => `<button type="button" data-turns="${n}" class="${S.maxTurns === n ? 'is-active gold' : ''}">${n}턴</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">턴 제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const oppSeat = mySeat === 'A' ? 'B' : 'A';
    const flip = mySeat === 'B'; // B는 화면을 180도 회전해 내 진영이 아래에 오도록 표시
    const isPlace = S.phase === 'place';
    const isPlay = S.phase === 'play';
    const isEnd = S.phase === 'end';
    const myReady = mySeat === 'A' ? S.readyA : S.readyB;
    const myDraft = mySeat === 'A' ? S.draftA : S.draftB;
    const myTurn = isPlay && S.turn === mySeat && !actSync.isLocked();
    const legalSet = new Set(myTurn && S.selIdx != null ? legalMovesFrom(S.board, S.selIdx, mySeat) : []);

    const myHome = homeIndices(mySeat);
    let cellsHtml = '';
    for (let vr = 0; vr < ROWS; vr += 1) {
      for (let vc = 0; vc < COLS; vc += 1) {
        const r = flip ? (ROWS - 1 - vr) : vr;
        const c = flip ? (COLS - 1 - vc) : vc;
        const idx = r * COLS + c;
        let pc = null;
        let slotIdx = -1;
        if (isPlace) {
          slotIdx = myHome.indexOf(idx);
          if (slotIdx >= 0) pc = makePiece(mySeat, myDraft[slotIdx]);
          else if (homeIndices(oppSeat).includes(idx)) pc = { side: oppSeat, type: 'H', num: null, revealed: false };
        } else {
          pc = S.board[idx];
        }

        const isSel = isPlace ? (slotIdx >= 0 && S.swapIdx === slotIdx) : (S.selIdx === idx);
        const isLegal = legalSet.has(idx);
        const isLast = S.lastMove && (S.lastMove.from === idx || S.lastMove.to === idx);
        const isGoalRow = vr === 0;
        const isMine = !!(pc && pc.side === mySeat);
        const isHidden = !!(pc && !isMine && !pc.revealed && !isEnd);
        const label = !pc ? '' : (isHidden ? '?' : pieceLabel(pc));

        cellsHtml += `<button type="button" class="nj-cell ${isGoalRow ? 'is-goal' : ''} ${isSel ? 'is-sel' : ''} ${isLegal ? 'is-legal' : ''} ${isLast ? 'is-last' : ''}" data-cell="${idx}" ${isPlace ? (slotIdx >= 0 && !myReady ? '' : 'disabled') : (!myTurn && !isEnd ? 'disabled' : '')}>
          ${pc ? `<span class="nj-pc ${isMine ? 'is-mine' : 'is-opp'} ${pc.type === 'K' && !isHidden ? 'is-king' : ''} ${pc.revealed ? 'is-rev' : ''} ${isHidden ? 'is-hid' : ''}">${label}</span>` : ''}
        </button>`;
      }
    }

    const stMine = boardStats(S.board, mySeat);
    const stOpp = boardStats(S.board, oppSeat);
    const isMeWin = S.winner === mySeat;
    const tb = isEnd
      ? ''
      : isPlace
        ? (myReady
          ? turnBannerHTML({ state: 'wait', label: '배치 완료', detail: '상대의 배치를 기다리는 중…' })
          : turnBannerHTML({ state: 'mine', label: '비공개 배치', detail: '말 2개를 탭해 위치를 바꾸거나 바로 확정하세요' }))
        : myTurn
          ? turnBannerHTML({ state: 'mine', detail: S.selIdx != null ? '이동·공격할 인접 칸을 선택하세요 (1은 7에 승리!)' : '이동할 내 말을 선택하세요' })
          : turnBannerHTML({ state: 'opp', detail: `${nameOf(S.turn)}님이 수를 고민하는 중…` });

    const resCard = isEnd ? `<div class="result-screen nj-res">
      <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
      <h2>${S.winner === 'draw' ? '무승부' : (isMeWin ? '대국 승리!' : '패배')}</h2>
      <p>${esc(S.winReason)}</p>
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
        <div class="ghead-title"><div class="k">NUMBER JANGKI · 1:1</div><h1>숫자 장기 <small>${isPlace ? '배치' : `T${S.turnCount}/${S.maxTurns}`}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}

      ${(isPlace || isPlay) && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${isPlace ? '배치' : esc(nameOf(S.turn))}</span>
      </div>` : ''}

      <div class="nj-hud">
        <div class="nj-pl is-mine ${isPlay && S.turn === mySeat ? 'is-turn' : ''}">
          <span>${esc(nameOf(mySeat))}</span>
          <b>${isPlace ? '8기물' : `${stMine.count}기물`}</b>
        </div>
        <div class="nj-mid">1 &gt; 7<small>역전 규칙</small></div>
        <div class="nj-pl is-opp ${isPlay && S.turn === oppSeat ? 'is-turn' : ''}">
          <span>${esc(nameOf(oppSeat))}</span>
          <b>${isPlace ? '8기물' : `${stOpp.count}기물`}</b>
        </div>
      </div>

      ${S.notice ? `<div class="nj-notice ${S.lastBattle ? 'is-battle' : ''}">${esc(S.notice)}</div>` : ''}

      <div class="nj-board-wrap">
        <div class="nj-board">${cellsHtml}</div>
      </div>

      ${isPlace && !myReady ? `<div class="nj-place-bar">
        <button type="button" class="btn btn-ghost" data-act="shuffle">🎲 랜덤 재배치</button>
        <button type="button" class="btn btn-gold" data-act="confirm-place">배치 확정 · 대국 시작</button>
      </div>` : ''}

      ${resCard}
    </div>`;
    paintTimerBar();
  }

  /* ---------- 이벤트 ---------- */
  function onClick(e) {
    if (dead) return;
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') { if (isOnline) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('numberjangki'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('numberjangki', { turns: S.maxTurns, timer: S.timerSec });
        }
        startMatch();
        return;
      }
      if (a === 'shuffle' && S.phase === 'place') {
        const myReady = mySeat === 'A' ? S.readyA : S.readyB;
        if (myReady) return;
        if (mySeat === 'A') S.draftA = buildPresetLayout('A', 'random');
        else S.draftB = buildPresetLayout('B', 'random');
        S.swapIdx = null;
        sfx.flip();
        paint();
        return;
      }
      if (a === 'confirm-place' && S.phase === 'place') {
        const myDraft = mySeat === 'A' ? S.draftA : S.draftB;
        if (isOnline && !isHost) {
          if (S.readyB || actSync.isLocked()) return;
          S.readyB = true;
          sendAction({ t: 'place', layout: myDraft.slice(), seq: actSync.nextSeq() });
          paint();
          return;
        }
        confirmPlace(mySeat, myDraft);
        return;
      }
    }

    if (S.phase === 'setup') {
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const nb = e.target.closest('[data-turns]');
      if (nb) { sfx.tap(); S.maxTurns = Number(nb.dataset.turns) || 60; paint(); return; }
      const tb = e.target.closest('[data-timer]');
      if (tb) { sfx.tap(); S.timerSec = Number(tb.dataset.timer) || 0; paint(); return; }
      return;
    }

    const cellEl = e.target.closest('[data-cell]');
    if (!cellEl) return;
    const idx = Number(cellEl.dataset.cell);

    if (S.phase === 'place') {
      const myReady = mySeat === 'A' ? S.readyA : S.readyB;
      if (myReady) return;
      const slot = homeIndices(mySeat).indexOf(idx);
      if (slot < 0) return;
      sfx.tap();
      if (S.swapIdx === null) {
        S.swapIdx = slot;
      } else if (S.swapIdx === slot) {
        S.swapIdx = null;
      } else {
        const arr = mySeat === 'A' ? S.draftA : S.draftB;
        [arr[S.swapIdx], arr[slot]] = [arr[slot], arr[S.swapIdx]];
        S.swapIdx = null;
      }
      paint();
      return;
    }

    if (S.phase === 'play' && S.turn === mySeat && !actSync.isLocked()) {
      const pc = S.board[idx];
      if (pc && pc.side === mySeat) {
        sfx.tap();
        S.selIdx = S.selIdx === idx ? null : idx;
        paint();
        return;
      }
      if (S.selIdx != null) {
        const legal = legalMovesFrom(S.board, S.selIdx, mySeat);
        if (legal.includes(idx)) {
          if (isOnline && !isHost) {
            const from = S.selIdx;
            S.selIdx = null;
            sfx.place();
            sendAction({ t: 'move', from, to: idx, seq: actSync.nextSeq() });
            paint();
            return;
          }
          applyMove(mySeat, S.selIdx, idx);
        }
      }
    }
  }
  root.addEventListener('click', onClick);

  /* ---------- 온라인 리스너 ---------- */
  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'sync') { flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (a.t === 'place') ok = confirmPlace('B', a.layout);
        else if (a.t === 'move') ok = applyMove('B', Number(a.from), Number(a.to));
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
