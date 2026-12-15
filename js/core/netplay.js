/* ==========================================================================
   core/netplay.js — 온라인 대전 공용 (호스트/게스트 규칙 · 기록 · 랭킹)
   · 호스트(A): 게임을 실제로 진행하고, 게스트 화면용 스냅샷을 게시한다.
   · 게스트(B): 스냅샷으로만 화면을 그리고, 조작은 액션으로 호스트에 보낸다.
   ========================================================================== */

import { addMatch } from './store.js';
import { publishState, flushPublish, sendAction, endGame as netEndGame, recordLeaderboard, backToLobby, currentSession, closeSession, patchMeta, serverNow } from './net.js';
import { settleOnlinePoints, settleMultiOnlinePoints, loadWallet, formatPoints } from './wallet.js';
import { loadCurrentSeason, loadMySeason, recordSeasonMatch } from './season.js';
import { recordGameWin } from './records.js';
import { toast, openModal } from './ui.js';

/** v7.17.0 — 방 메타의 3게임 미니 토너먼트(series) 진행 자동 집계 (호스트 전용) */
function advanceRoomSeries(room, gameId, winnerSeat, winnerName) {
  if (!room || !room.isHost || !room.meta || !room.meta.series) return;
  let ser = null;
  try {
    ser = typeof room.meta.series === 'string' ? JSON.parse(room.meta.series) : room.meta.series;
  } catch { ser = null; }
  if (!ser || !ser.active || !Array.isArray(ser.games)) return;
  const idx = Math.max(0, Number(ser.idx) || 0);
  if (idx >= ser.games.length) return;
  const log = Array.isArray(ser.log) ? ser.log.slice() : [];
  if (log.length > idx) return; // 이미 이 라운드 집계 완료
  const scores = { ...(ser.scores || {}) };
  if (winnerSeat && winnerSeat !== 'draw') {
    scores[winnerSeat] = (Number(scores[winnerSeat]) || 0) + 1;
  }
  log.push({ gameId, winner: winnerSeat || 'draw', winnerName: winnerName || '' });
  const nextIdx = idx + 1;
  const nextSeries = { ...ser, idx: nextIdx, scores, log };
  const patch = { series: JSON.stringify(nextSeries) };
  if (nextIdx < ser.games.length) {
    patch.gameId = ser.games[nextIdx];
  }
  room.meta.series = patch.series;
  patchMeta(patch).catch(() => {});
  if (nextIdx < ser.games.length) {
    toast(`🏆 토너먼트 ${nextIdx}/${ser.games.length} 완료! 대기실로 돌아가면 다음 경기가 준비됩니다`, 2800);
  } else {
    toast(`🏆 3게임 미니 토너먼트 완료! 대기실에서 최종 우승자를 확인하세요`, 2800);
  }
}

export function roomOf(ctx) {
  return (ctx && ctx.room) || null;
}

/** 게스트가 첫 스냅샷을 기다리는 동안 보여 주는 화면 */
export function renderConnecting(root, label = '실시간 대전 연결 중', sub = '호스트의 시작을 기다리고 있습니다') {
  root.innerHTML = `<div class="game-shell"><div class="online-wait">
    <div class="ow-spin" aria-hidden="true"></div>
    <b>${label}</b>
    <p>${sub}</p>
  </div></div>`;
}

/** 게임 화면에서 대기실로 돌아간다(방은 유지, 이전 게임 스냅샷 정리 · 관전자는 세션 종료) */
export function backToRoom(ctx, room) {
  if (room && room.isSpectator) {
    closeSession({ silent: true }).catch(() => {});
    ctx.go('#/online');
    return;
  }
  const code = room && room.code;
  const meta = (room && room.meta) || {};
  const target = code ? `#/room/${code}` : '#/online';
  /* 진행 중인 판에서 나가면 확인 팝업(예/아니오)을 띄우고, 예 선택 시 즉시 몰수패·상대 몰수승으로 처리한다. */
  if (room && meta.status === 'playing' && !isMatchFinishing(room) && !room.__forfeitSettled) {
    if (ctx && typeof ctx.confirmLeave === 'function') {
      ctx.confirmLeave({ isOnline: true, room, targetHash: target });
      return false;
    }
    const api = openModal({
      kicker: 'LEAVE MATCH · 나가기 확인',
      title: '대전에서 나갈까요?',
      body: `<p style="margin:0;color:var(--ink-dim);font-size:14px;line-height:1.65">지금 나가면 <b>패배(몰수패)</b>로 처리되며,<br>상대방은 <b>승리(몰수승)</b>로 기록됩니다.<br><small style="color:var(--ink-mute)">※ 네트워크 끊김 등 예기치 않은 이탈은 기존처럼 15초 재접속 유예가 적용됩니다.</small></p>`,
      foot: `<button class="btn btn-ghost" data-act="stay" type="button">아니오</button>
             <button class="btn btn-danger" data-act="leave" type="button">예 · 나가기 (패배)</button>`,
    });
    api.foot.querySelector('[data-act="stay"]').addEventListener('click', () => api.close());
    api.foot.querySelector('[data-act="leave"]').addEventListener('click', () => {
      try { window.__maAllowLeaveOnce = true; } catch { /* noop */ }
      api.close();
      ctx.go(target);
    });
    return false;
  }
  try { window.__maAllowLeaveOnce = true; } catch { /* noop */ }
  if (room) backToLobby().catch(() => {});
  ctx.go(target);
}

/** 상대가 대기실로 돌아갔을 때 이 기기도 대기실로 함께 이동한다 */
export function watchRoomReturn(room, ctx, isDead) {
  if (!room || typeof room.onMetaChange !== 'function') return () => {};
  let seenActive = !!(room.meta && (room.meta.status === 'playing' || room.meta.status === 'ended'));
  let moved = false;
  return room.onMetaChange((m) => {
    if (moved || (isDead && isDead())) return;
    if (m.status === 'playing' || m.status === 'ended') {
      seenActive = true;
      return;
    }
    if (seenActive && m.status === 'lobby') {
      moved = true;
      toast('대기실로 돌아갑니다', 1800);
      ctx.go(room.code ? `#/room/${room.code}` : '#/online');
    }
  });
}

/** 게스트: 상대 접속 끊김/이탈 안내 배너 (실시간 표시는 net.js 고정 배너가 담당) */
export function onlineBanner() {
  return '';
}

/** 게스트 → 호스트 액션 */
export function pushAction(type, data = {}) {
  return sendAction({ t: type, d: data });
}

/** 호스트 → 게스트 스냅샷 (디바운스 됨) */
export function pushSnapshot(snap) {
  publishState(snap);
}

/** 호스트 → 게스트 스냅샷 즉시 발행 (액션 처리 직후 지연 제거) */
export function flushSnapshot(snap) {
  flushPublish(snap);
}

/**
 * 온라인 게스트 액션 순번 잠금 + 호스트 응답/거절 동기화 헬퍼 (P0-2 / P1-2)
 * - 게스트: nextSeq()로 순번 발급·잠금 → sendAction({ ..., seq })
 * - 호스트: onAction에서 ackHost(a) 또는 rejectHost(a, reason) → 스냅샷에 snapFields() 포함 → flushPublish()
 * - 게스트: onSnapshot(snap)이 lastActSeq >= actPending일 때만 잠금 해제 + lastReject 시 1회 토스트
 */
export function createActSync({ seat = 'B', isHost = false } = {}) {
  const sCur = currentSession();
  const isSpec = !!(sCur && sCur.isSpectator) || seat === 'SPEC';
  const matchKey = sCur && sCur.code ? matchRecordKey(sCur) : '';
  const seqKey = (!isHost && matchKey)
    ? `ma_actseq_${matchKey}_${seat}`
    : '';
  const hostSeqKey = (isHost && matchKey)
    ? `ma_hostseq_${matchKey}`
    : '';
  const readStoredSeq = () => {
    if (!seqKey) return 0;
    try { return Math.max(0, Number(sessionStorage.getItem(seqKey)) || 0); } catch { return 0; }
  };
  const writeStoredSeq = (v) => {
    if (!seqKey) return;
    try { sessionStorage.setItem(seqKey, String(v)); } catch { /* noop */ }
  };
  const readHostSeq = () => {
    if (!hostSeqKey) return { lastActSeq: 0, lastActSeqBySeat: {} };
    try {
      const raw = sessionStorage.getItem(hostSeqKey);
      if (!raw) return { lastActSeq: 0, lastActSeqBySeat: {} };
      const obj = JSON.parse(raw);
      return {
        lastActSeq: Math.max(0, Number(obj && obj.lastActSeq) || 0),
        lastActSeqBySeat: (obj && obj.lastActSeqBySeat && typeof obj.lastActSeqBySeat === 'object') ? { ...obj.lastActSeqBySeat } : {},
      };
    } catch {
      return { lastActSeq: 0, lastActSeqBySeat: {} };
    }
  };
  const writeHostSeq = (last, bySeat) => {
    if (!hostSeqKey) return;
    try { sessionStorage.setItem(hostSeqKey, JSON.stringify({ lastActSeq: last, lastActSeqBySeat: bySeat })); } catch { /* noop */ }
  };

  let actSeq = readStoredSeq();
  let actPending = 0;
  let actPendingAt = 0;
  const restoredHost = readHostSeq();
  let lastActSeq = restoredHost.lastActSeq;
  const lastActSeqBySeat = restoredHost.lastActSeqBySeat;
  let lastSeenSnapSeq = actSeq;
  let rewindCount = 0;
  let lastReject = null;
  let seenRejectTs = 0;
  const LOCK_TIMEOUT_MS = 6000;

  return {
    isLocked() {
      if (isHost || isSpec) return false;
      if (actPending <= 0) return false;
      if (actPendingAt && Date.now() - actPendingAt > LOCK_TIMEOUT_MS) {
        actPending = 0;
        actPendingAt = 0;
        return false;
      }
      return true;
    },
    pendingSeq() {
      return actPending;
    },
    currentSeq() {
      return isHost ? lastActSeq : actSeq;
    },
    rewindCount() {
      return rewindCount;
    },
    restoreHostFromSnapshot(snap) {
      if (!isHost || !snap) return;
      const snapLast = Number(snap.lastActSeq) || 0;
      if (snapLast > lastActSeq) lastActSeq = snapLast;
      if (snap.lastActSeqBySeat && typeof snap.lastActSeqBySeat === 'object') {
        for (const [st, v] of Object.entries(snap.lastActSeqBySeat)) {
          const n = Number(v) || 0;
          if (n > (lastActSeqBySeat[st] || 0)) lastActSeqBySeat[st] = n;
        }
      }
      writeHostSeq(lastActSeq, lastActSeqBySeat);
    },
    nextSeq() {
      actSeq += 1;
      actPending = actSeq;
      actPendingAt = Date.now();
      writeStoredSeq(actSeq);
      return actSeq;
    },
    reset() {
      actPending = 0;
      actPendingAt = 0;
    },
    ackHost(action) {
      if (!action) return;
      const seq = Number(action.seq);
      const s = action.seat || 'B';
      if (Number.isFinite(seq) && seq > 0) {
        if (!lastActSeqBySeat[s] || seq > lastActSeqBySeat[s]) lastActSeqBySeat[s] = seq;
        if (s === 'B' && seq > lastActSeq) lastActSeq = seq;
        writeHostSeq(lastActSeq, lastActSeqBySeat);
      }
    },
    rejectHost(action, reason = '지금은 놓을 수 없습니다 — 판이 갱신되었습니다') {
      this.ackHost(action);
      lastReject = {
        t: (action && action.t) || '',
        seat: (action && action.seat) || 'B',
        seq: Number(action && action.seq) || 0,
        reason,
        ts: Date.now(),
      };
    },
    clearRejectHost() {
      lastReject = null;
    },
    snapFields() {
      return {
        lastActSeq,
        lastActSeqBySeat: { ...lastActSeqBySeat },
        lastReject,
      };
    },
    onSnapshot(snap) {
      if (!snap) return { apply: false, rejected: null };
      const bySeat = snap.lastActSeqBySeat && typeof snap.lastActSeqBySeat === 'object' ? snap.lastActSeqBySeat : null;
      const acked = isSpec
        ? Math.max(
          Number(snap.lastActSeq) || 0,
          bySeat ? Math.max(0, ...Object.values(bySeat).map((v) => Number(v) || 0)) : 0,
        )
        : Number((bySeat && bySeat[seat] != null ? bySeat[seat] : (seat === 'B' ? snap.lastActSeq : 0)) || 0);
      if (acked > 0 && acked < lastSeenSnapSeq) {
        rewindCount += 1;
        try { window.__maActSeqRewind = (window.__maActSeqRewind || 0) + 1; } catch { /* noop */ }
      }
      if (acked > lastSeenSnapSeq) lastSeenSnapSeq = acked;
      // 새로고침 재접속 시 actSeq 되감기 방지: 호스트가 이미 확인한 순번까지 단조 증가
      if (acked > actSeq) {
        actSeq = acked;
        writeStoredSeq(actSeq);
      }
      const isTerminal = snap.screen === 'result' || snap.phase === 'result' || snap.phase === 'over' || snap.phase === 'end';
      const timedOut = actPending > 0 && actPendingAt && (Date.now() - actPendingAt > LOCK_TIMEOUT_MS);

      if (actPending > 0) {
        if (acked >= actPending || isTerminal || timedOut) {
          actPending = 0;
          actPendingAt = 0;
        } else {
          return { apply: false, rejected: null };
        }
      }

      let rejected = null;
      const rej = snap.lastReject;
      if (rej && rej.ts && rej.ts > seenRejectTs && (!rej.seat || rej.seat === seat)) {
        seenRejectTs = rej.ts;
        rejected = rej;
      }
      return { apply: true, rejected };
    },
  };
}

const recorded = new WeakSet();
/* 같은 방·같은 판의 로컬 전적을 한 번만 남기기 위한 키 집합 */
const recordedKeys = new Set();

/* 정산이 시작된 판 — 화면을 떠날 때 몰수 처리가 겹치지 않도록 */
const finishingKeys = new Set();

export function isMatchFinishing(room) {
  const k = matchRecordKey(room);
  return !!k && finishingKeys.has(k);
}

export function matchRecordKey(room) {
  if (!room || !room.code) return '';
  const m = room.meta || {};
  return `${room.code}_${Number(m.startedAt) || Number(m.createdAt) || 0}`;
}

/** 게스트: 결과 스냅샷을 처음 받았을 때 이 기기에 전적을 남긴다 (내 좌석 B → 로컬 기준 A로 정규화) */
export function recordOnlineMatchOnce(state, { gameId, winner, scoreA, scoreB, names, code, extra }) {
  const s = currentSession();
  if (s && s.isSpectator) return;
  if (!state || recorded.has(state)) return;
  recorded.add(state);
  const key = matchRecordKey(s);
  if (key && recordedKeys.has(key)) return; // 이 기기에서 이미 이 판을 기록함
  if (key) recordedKeys.add(key);
  const myWinner = winner === 'draw' ? 'draw' : winner === 'B' ? 'A' : 'B';
  const myNames = names ? { A: names.B || '게스트', B: names.A || '호스트' } : { A: '나', B: '상대' };
  const stake = Math.max(0, Math.round(Number(s && s.meta && s.meta.stake) || 0));
  addMatch({
    gameId,
    mode: 'online',
    winner: myWinner,
    scoreA: scoreB,
    scoreB: scoreA,
    names: myNames,
    meta: { online: true, seat: 'B', stake, roomCode: code || '', ...(extra || {}) },
  });
  window.setTimeout(() => {
    loadMySeason().catch(() => {});
    if (stake > 0) {
      loadWallet().then((w) => {
        if (winner === 'draw') toast(`무승부 · 참가 포인트 ${formatPoints(stake)} 반환`, 2400);
        else if (winner === 'B') toast(`+${formatPoints(stake)} 획득! (잔액 ${formatPoints(w.balance)})`, 2600);
        else toast(`-${formatPoints(stake)} 정산 (잔액 ${formatPoints(w.balance)})`, 2600);
      }).catch(() => {});
    }
  }, 650);
}

export function resetOnlineRecord(state) {
  if (state && recorded.has(state)) recorded.delete(state);
  const s = currentSession();
  if (s && s.code) {
    const key = matchRecordKey(s);
    if (key) {
      recordedKeys.delete(key);
      finishingKeys.delete(key);
    }
    s.__forfeitSettled = false;
    // 같은 방에서 결과 화면 → '다시 겨루기'로 즉시 2판째를 시작할 때 방 메타도 playing으로 되돌려
    // 다음 판의 몰수·이탈 감시·전적 키가 새로 동작하도록 보장
    if (s.isHost && s.meta && s.meta.status === 'ended') {
      const startedAt = serverNow();
      s.meta.status = 'playing';
      s.meta.result = '';
      s.meta.abandon = '';
      s.meta.startedAt = startedAt;
      patchMeta({ status: 'playing', result: '', abandon: '', startedAt }).catch(() => {});
    }
  }
}

/** 호스트: 경기 종료 → 포인트 정산 + 시즌 집계 + 방 상태 + 로컬 전적 + 온라인 랭킹(양쪽) */
export async function finishOnlineMatch({ room, gameId, winner, scoreA, scoreB, names, extra }) {
  const m = (room && room.meta) || {};
  /* 이미 몰수 처리된 판이면 게임 모듈의 늦은 종료 처리는 무시한다 */
  if (room && room.__forfeitSettled && !(extra && extra.forfeit)) return;
  finishingKeys.add(matchRecordKey(room));
  const stake = Math.max(0, Math.round(Number(m.stake) || 0));
  const callerSeat = (room && room.seat) || 'A';
  const myNames = names || { A: m.hostName || '호스트', B: m.guestName || '게스트' };
  const season = await loadCurrentSeason().catch(() => ({ id: 'S1' }));
  const seasonId = (season && season.id) || 'S1';

  const settled = await settleOnlinePoints({
    room,
    gameId,
    winner,
    scoreA,
    scoreB,
    names: myNames,
    stake,
    seasonId,
  });

  const result = {
    seasonId,
    gameId,
    winner,
    scoreA,
    scoreB,
    names: myNames,
    stake: settled.stake,
    delta: settled.delta,
    capped: settled.capped,
    at: Date.now(),
    ...(extra || {}),
  };

  // 게스트가 종료를 감지한 경우, 이 기기 기준(내 좌석 = A)으로 전적을 뒤집어 남긴다
  const albumKey = matchRecordKey(room);
  if (!albumKey || !recordedKeys.has(albumKey)) {
    if (albumKey) recordedKeys.add(albumKey);
    const localWinner = callerSeat === 'A' ? winner : (winner === 'draw' ? 'draw' : winner === 'A' ? 'B' : 'A');
    addMatch({
      gameId,
      mode: 'online',
      winner: localWinner,
      scoreA: callerSeat === 'A' ? scoreA : scoreB,
      scoreB: callerSeat === 'A' ? scoreB : scoreA,
      names: callerSeat === 'A' ? myNames : { A: myNames.B || '게스트', B: myNames.A || '호스트' },
      meta: { online: true, seasonId, stake: settled.stake, delta: callerSeat === 'A' ? settled.delta.A : settled.delta.B, roomCode: room ? room.code : '', ...(extra || {}) },
    });
  }

  const myDelta = callerSeat === 'A' ? settled.delta.A : settled.delta.B;
  const myBal = callerSeat === 'A' ? settled.balA : settled.balB;
  if (stake > 0) {
    if (settled.alreadySettled) {
      toast('이 판은 이미 정산되었습니다 (이중 정산 없음)', 2200);
    } else if (settled.capped) {
      toast('같은 상대 일일 포인트 상한(5판) 도달 · 친선으로 처리됨', 2800);
    } else if (winner === 'draw') {
      toast(`무승부 · 참가 포인트 ${formatPoints(settled.stake)} 반환`, 2400);
    } else {
      const won = myDelta > 0;
      toast(`${won ? '+' : '-'}${formatPoints(settled.stake)} ${won ? '획득!' : '정산'}${myBal != null ? ` (잔액 ${formatPoints(myBal)})` : ''}`, 2600);
    }
  }

  const winName = winner === 'A' ? myNames.A : (winner === 'B' ? myNames.B : '무승부');
  advanceRoomSeries(room, gameId, winner, winName);

  try {
    await netEndGame(result, room && room.code);
  } catch (e) { console.warn('[netplay] end', e); }

  if (settled.alreadySettled) return; // 랭킹·시즌은 이미 반영됨

  const hostPid = m.hostPid || '';
  const guestPid = m.guestPid || '';
  const draw = winner === 'draw';
  const hostWin = winner === 'A';
  const guestWin = winner === 'B';

  try {
    if (hostPid) {
      await Promise.all([
        recordLeaderboard({
          pid: hostPid,
          name: myNames.A,
          win: hostWin,
          loss: guestWin,
          draw,
          points: settled.balA,
          delta: settled.delta.A,
        }),
        recordSeasonMatch({
          seasonId,
          pid: hostPid,
          name: myNames.A,
          win: hostWin,
          loss: guestWin,
          draw,
          stake: settled.stake,
          capped: settled.capped,
        }),
        recordGameWin({
          gameId,
          pid: hostPid,
          name: myNames.A,
          avatar: m.hostAvatar || (m.seats && m.seats.A && m.seats.A.avatar) || null,
          win: hostWin,
          loss: guestWin,
          draw,
          score: scoreA,
        }),
      ]);
    }
    if (guestPid) {
      await Promise.all([
        recordLeaderboard({
          pid: guestPid,
          name: myNames.B,
          win: guestWin,
          loss: hostWin,
          draw,
          points: settled.balB,
          delta: settled.delta.B,
        }),
        recordSeasonMatch({
          seasonId,
          pid: guestPid,
          name: myNames.B,
          win: guestWin,
          loss: hostWin,
          draw,
          stake: settled.stake,
          capped: settled.capped,
        }),
        recordGameWin({
          gameId,
          pid: guestPid,
          name: myNames.B,
          avatar: m.guestAvatar || (m.seats && m.seats.B && m.seats.B.avatar) || null,
          win: guestWin,
          loss: hostWin,
          draw,
          score: scoreB,
        }),
      ]);
    }
  } catch (e) { console.warn('[netplay] rank', e); }
}

/** 호스트: 다인(2~4인) 온라인 매치 종료 → 승자 승리 보상 100% 정산 + 시즌/랭킹 반영 (봇 포함 시 정산 제외) */
export async function finishMultiOnlineMatch({ room, gameId, winner, participants = [], hasBots = false, extra = {} }) {
  const m = (room && room.meta) || {};
  if (room && room.__forfeitSettled && !(extra && extra.forfeit)) return;
  finishingKeys.add(matchRecordKey(room));
  const stake = Math.max(0, Math.round(Number(m.stake) || 0));
  const season = await loadCurrentSeason().catch(() => ({ id: 'S1' }));
  const seasonId = (season && season.id) || 'S1';

  const settled = await settleMultiOnlinePoints({
    room,
    gameId,
    winner,
    participants,
    hasBots,
    stake,
    seasonId,
  });

  if (settled.alreadySettled) {
    toast('이 판은 이미 정산되었습니다 (이중 정산 없음)', 2200);
    return;
  }
  const me = participants.find((p) => p.seat === 'A') || { name: '호스트' };
  const others = participants.filter((p) => p.seat !== 'A').map((p) => p.name).join('·');
  addMatch({
    gameId,
    mode: 'online',
    winner: winner === 'draw' ? 'draw' : winner === 'A' ? 'A' : 'B',
    scoreA: winner === 'A' ? 1 : 0,
    scoreB: winner !== 'A' && winner !== 'draw' ? 1 : 0,
    names: { A: me.name, B: others || '상대' },
    meta: { online: true, multi: true, hasBots, stake: settled.stake, delta: settled.deltas.A || 0, roomCode: room ? room.code : '', ...extra },
  });

  if (stake > 0 && !hasBots) {
    const myDelta = settled.deltas.A || 0;
    if (winner === 'draw') toast(`무승부 · 참가 포인트 ${formatPoints(stake)} 반환`, 2400);
    else if (myDelta > 0) toast(`1위 승리 보상 +${formatPoints(myDelta)} 획득!`, 2600);
    else if (myDelta < 0) toast(`${formatPoints(Math.abs(myDelta))} 정산`, 2400);
  } else if (hasBots && stake > 0) {
    toast('AI 봇 포함 경기는 친선(0P)으로 처리됩니다', 2400);
  }

  const winP = participants.find((p) => p.seat === winner);
  advanceRoomSeries(room, gameId, winner, winP ? winP.name : '무승부');

  try {
    await netEndGame({
      seasonId,
      gameId,
      winner,
      multi: true,
      hasBots,
      stake: settled.stake,
      delta: settled.deltas,
      at: Date.now(),
      ...extra,
    }, room && room.code);
  } catch (e) { console.warn('[netplay] multi end', e); }

  if (hasBots) return; // AI 봇 포함 방은 랭킹 제외

  const humans = participants.filter((p) => p && p.pid);
  try {
    await Promise.all(humans.map(async (p) => {
      const win = winner === p.seat;
      const draw = winner === 'draw';
      const loss = !win && !draw;
      const delta = settled.deltas[p.seat] || 0;
      const bal = settled.balances[p.seat];
      await Promise.all([
        recordLeaderboard({ pid: p.pid, name: p.name, win, loss, draw, points: bal, delta }),
        recordSeasonMatch({ seasonId, pid: p.pid, name: p.name, win, loss, draw, stake: win ? Math.max(delta, settled.stake) : settled.stake }),
        recordGameWin({
          gameId,
          pid: p.pid,
          name: p.name,
          avatar: (m.seats && m.seats[p.seat] && m.seats[p.seat].avatar) || null,
          win,
          loss,
          draw,
          score: win ? 1 : 0,
        }),
      ]);
    }));
  } catch (e) { console.warn('[netplay] multi rank', e); }
}

/** 다인 게스트(B/C/D): 결과 스냅샷 수신 시 본인 기준 로컬 전적 기록 */
export function recordMultiOnlineMatchOnce(state, { gameId, winner, mySeat, participants = [], hasBots = false, code = '', extra = {} }) {
  const s = currentSession();
  if (s && s.isSpectator) return;
  if (!state || recorded.has(state)) return;
  recorded.add(state);
  const key = matchRecordKey(s);
  if (key && recordedKeys.has(key)) return;
  if (key) recordedKeys.add(key);
  const me = participants.find((p) => p.seat === mySeat) || { name: '나' };
  const others = participants.filter((p) => p.seat !== mySeat).map((p) => p.name).join('·');
  const myWinner = winner === 'draw' ? 'draw' : winner === mySeat ? 'A' : 'B';
  addMatch({
    gameId,
    mode: 'online',
    winner: myWinner,
    scoreA: myWinner === 'A' ? 1 : 0,
    scoreB: myWinner === 'B' ? 1 : 0,
    names: { A: me.name, B: others || '상대' },
    meta: { online: true, multi: true, seat: mySeat, hasBots, roomCode: code, ...extra },
  });
  const stake = Math.max(0, Math.round(Number(s && s.meta && s.meta.stake) || 0));
  window.setTimeout(() => {
    loadMySeason().catch(() => {});
    if (stake > 0 && !hasBots) {
      loadWallet().then((w) => {
        const humans = participants.filter((p) => p && p.pid).length || 2;
        if (winner === 'draw') toast(`무승부 · 참가 포인트 ${formatPoints(stake)} 반환`, 2400);
        else if (winner === mySeat) toast(`1위 승리 보상 +${formatPoints(stake * (humans - 1))}! (잔액 ${formatPoints(w.balance)})`, 2600);
        else toast(`-${formatPoints(stake)} 정산 (잔액 ${formatPoints(w.balance)})`, 2400);
      }).catch(() => {});
    }
  }, 650);
}
