/* ==========================================================================
   core/netplay.js — 온라인 대전 공용 (호스트/게스트 규칙 · 기록 · 랭킹)
   · 호스트(A): 게임을 실제로 진행하고, 게스트 화면용 스냅샷을 게시한다.
   · 게스트(B): 스냅샷으로만 화면을 그리고, 조작은 액션으로 호스트에 보낸다.
   ========================================================================== */

import { addMatch } from './store.js';
import { publishState, sendAction, endGame as netEndGame, recordLeaderboard, backToLobby, currentSession } from './net.js';
import { settleOnlinePoints, loadWallet, formatPoints } from './wallet.js';
import { loadCurrentSeason, loadMySeason, recordSeasonMatch } from './season.js';
import { toast } from './ui.js';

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

/** 게임 화면에서 대기실로 돌아간다(방은 유지, 이전 게임 스냅샷 정리) */
export function backToRoom(ctx, room) {
  const code = room && room.code;
  if (room) backToLobby().catch(() => {});
  ctx.go(code ? `#/room/${code}` : '#/online');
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

const recorded = new WeakSet();

/** 게스트: 결과 스냅샷을 처음 받았을 때 이 기기에 전적을 남긴다 (내 좌석 B → 로컬 기준 A로 정규화) */
export function recordOnlineMatchOnce(state, { gameId, winner, scoreA, scoreB, names, code, extra }) {
  if (!state || recorded.has(state)) return;
  recorded.add(state);
  const myWinner = winner === 'draw' ? 'draw' : winner === 'B' ? 'A' : 'B';
  const myNames = names ? { A: names.B || '게스트', B: names.A || '호스트' } : { A: '나', B: '상대' };
  const s = currentSession();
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
        if (winner === 'draw') toast(`무승부 · 판돈 ${formatPoints(stake)} 반환`, 2400);
        else if (winner === 'B') toast(`+${formatPoints(stake)} 획득! (잔액 ${formatPoints(w.balance)})`, 2600);
        else toast(`-${formatPoints(stake)} 정산 (잔액 ${formatPoints(w.balance)})`, 2600);
      }).catch(() => {});
    }
  }, 650);
}

export function resetOnlineRecord(state) {
  if (state && recorded.has(state)) recorded.delete(state);
}

/** 호스트: 경기 종료 → 포인트 정산 + 시즌 집계 + 방 상태 + 로컬 전적 + 온라인 랭킹(양쪽) */
export async function finishOnlineMatch({ room, gameId, winner, scoreA, scoreB, names, extra }) {
  const m = (room && room.meta) || {};
  const stake = Math.max(0, Math.round(Number(m.stake) || 0));
  const season = await loadCurrentSeason().catch(() => ({ id: 'S1' }));
  const seasonId = (season && season.id) || 'S1';

  const settled = await settleOnlinePoints({
    room,
    gameId,
    winner,
    scoreA,
    scoreB,
    names,
    stake,
    seasonId,
  });

  const result = {
    seasonId,
    gameId,
    winner,
    scoreA,
    scoreB,
    names,
    stake: settled.stake,
    delta: settled.delta,
    capped: settled.capped,
    at: Date.now(),
    ...(extra || {}),
  };

  addMatch({
    gameId,
    mode: 'online',
    winner,
    scoreA,
    scoreB,
    names,
    meta: { online: true, seasonId, stake: settled.stake, delta: settled.delta.A, roomCode: room ? room.code : '', ...(extra || {}) },
  });

  if (stake > 0) {
    if (settled.capped) {
      toast('같은 상대 일일 포인트 상한(5판) 도달 · 친선으로 처리됨', 2800);
    } else if (winner === 'draw') {
      toast(`무승부 · 판돈 ${formatPoints(settled.stake)} 반환`, 2400);
    } else if (winner === 'A') {
      toast(`+${formatPoints(settled.stake)} 획득!${settled.balA != null ? ` (잔액 ${formatPoints(settled.balA)})` : ''}`, 2600);
    } else {
      toast(`-${formatPoints(settled.stake)} 정산${settled.balA != null ? ` (잔액 ${formatPoints(settled.balA)})` : ''}`, 2600);
    }
  }

  try {
    await netEndGame(result);
  } catch (e) { console.warn('[netplay] end', e); }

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
          name: names.A,
          win: hostWin,
          loss: guestWin,
          draw,
          points: settled.balA,
          delta: settled.delta.A,
        }),
        recordSeasonMatch({
          seasonId,
          pid: hostPid,
          name: names.A,
          win: hostWin,
          loss: guestWin,
          draw,
          stake: settled.stake,
          capped: settled.capped,
        }),
      ]);
    }
    if (guestPid) {
      await Promise.all([
        recordLeaderboard({
          pid: guestPid,
          name: names.B,
          win: guestWin,
          loss: hostWin,
          draw,
          points: settled.balB,
          delta: settled.delta.B,
        }),
        recordSeasonMatch({
          seasonId,
          pid: guestPid,
          name: names.B,
          win: guestWin,
          loss: hostWin,
          draw,
          stake: settled.stake,
          capped: settled.capped,
        }),
      ]);
    }
  } catch (e) { console.warn('[netplay] rank', e); }
}
