/* ==========================================================================
   core/online-guard.js — 온라인 대전 이탈·연결 끊김 감시
   · 진행 중 상대(들)의 하트비트가 끊기면 15초 유예 카운트다운을 띄운다.
   · 유예 안에 돌아오면 자동으로 이어지고, 지나면 몰수승으로 한 번만 정산한다.
   · 내가 뒤로가기/나가기로 판을 떠나면 몰수패로 정산하고 상대 화면에 결과를 남긴다.
   · 정산은 wallet.js의 정산 클레임으로 1회만 반영된다(이중 정산 방지).
   ========================================================================== */

import { currentSession, backToLobby, closeRoom, closeSession, patchMeta, serverNow, SEAT_ORDER } from './net.js';
import { finishOnlineMatch, finishMultiOnlineMatch, matchRecordKey, isMatchFinishing } from './netplay.js';
import { addMatch } from './store.js';
import { toast, esc } from './ui.js';
import { sfx } from './sfx.js';

const GRACE_MS = 15000;

function namesOf(meta) {
  const seats = (meta && meta.seats) || {};
  const pick = (st, fallback) => (seats[st] && seats[st].name) || fallback;
  return { A: pick('A', (meta && meta.hostName) || '호스트'), B: pick('B', (meta && meta.guestName) || '게스트') };
}

function participantSeats(meta) {
  const seats = (meta && meta.seats) || {};
  const max = Math.max(2, Number(meta && meta.maxSeats) || 2);
  return SEAT_ORDER.slice(0, max)
    .map((st) => ({ seat: st, pid: (seats[st] && seats[st].pid) || '', name: (seats[st] && seats[st].name) || '' }))
    .filter((p) => p.pid);
}

/**
 * 게임 화면에 붙는 감시자.
 * @param {{room:object, ctx:{go:Function}, gameId:string}} opts
 * @returns {{destroy:Function}}
 */
export function mountOnlineGuard({ room, ctx, gameId }) {
  if (!room || room.isSpectator) return { destroy() {} };
  let dead = false;
  let pending = null; // { seat, deadline, tick }
  let settled = false;
  let sawOnline = {}; // seat → 상대가 이 판에서 한 번이라도 접속했는지

  const card = document.createElement('div');
  card.className = 'ma-guard';
  card.hidden = true;
  card.innerHTML = `
    <span class="mg-k">재접속 대기</span>
    <b class="mg-title">상대 연결이 끊겼습니다</b>
    <p class="mg-sub">잠시 기다리면 자동으로 이어집니다.</p>
    <div class="mg-bar"><i></i></div>
    <span class="mg-count">15</span>`;
  document.body.appendChild(card);
  const barFill = card.querySelector('.mg-bar i');
  const countEl = card.querySelector('.mg-count');
  const titleEl = card.querySelector('.mg-title');
  const subEl = card.querySelector('.mg-sub');

  const resultWrap = document.createElement('div');
  resultWrap.className = 'ma-forfeit';
  resultWrap.hidden = true;
  document.body.appendChild(resultWrap);

  function status() {
    return (room.meta && room.meta.status) || 'lobby';
  }

  function others() {
    const meta = room.meta || {};
    const seats = participantSeats(meta);
    return seats.filter((p) => p.seat !== room.seat);
  }

  function peerOnline(seat) {
    const p = room.peers && room.peers[seat];
    return !!(p && p.online);
  }

  function hideCard() {
    const banner = document.getElementById('net-status');
    if (banner) banner.remove();
    if (pending) {
      window.clearInterval(pending.tick);
      pending = null;
    }
    card.hidden = true;
  }

  function showCard(seat, graceMs) {
    const meta = room.meta || {};
    const nm = (meta.seats && meta.seats[seat] && meta.seats[seat].name) || '상대';
    titleEl.textContent = `${nm}님 연결이 끊겼습니다`;
    subEl.textContent = `유예 시간 안에 돌아오면 그대로 이어집니다. 지나면 몰수승으로 정리됩니다.`;
    card.hidden = false;
    const banner = document.getElementById('net-status');
    if (banner) banner.remove(); // 같은 내용의 고정 배너는 카운트다운 카드로 대체
    pending = { seat, deadline: Date.now() + graceMs, tick: 0 };
    const step = () => {
      if (!pending || dead) return;
      const left = Math.max(0, Math.ceil((pending.deadline - Date.now()) / 1000));
      countEl.textContent = String(left);
      const total = graceMs / 1000;
      barFill.style.width = `${Math.max(0, Math.min(100, (left / total) * 100))}%`;
      if (left <= 0) {
        window.clearInterval(pending.tick);
        const seatLeft = pending.seat;
        pending = null;
        settleForfeit(seatLeft);
      }
    };
    step();
    pending.tick = window.setInterval(step, 250);
  }

  function watch() {
    if (dead || settled) return;
    if (status() !== 'playing') { hideCard(); return; }
    const meta = room.meta || {};
    const list = others();
    if (!list.length) return;
    list.forEach((p) => { if (peerOnline(p.seat)) sawOnline[p.seat] = true; });

    // 명시적 이탈(나가기 확인 후 이탈)은 짧은 대기(1.5초) 후 즉시 몰수승 처리,
    // 네트워크 끊김 등 비의도적 이탈은 기존 15초 재접속 유예(GRACE_MS)를 그대로 유지한다.
    let abandoned = null;
    let explicitLeave = false;
    try {
      const ab = meta.abandon ? (typeof meta.abandon === 'string' ? JSON.parse(meta.abandon) : meta.abandon) : null;
      if (ab && ab.seat && ab.seat !== room.seat) {
        abandoned = ab.seat;
        explicitLeave = !!ab.explicit;
      }
    } catch { /* noop */ }

    if (abandoned && explicitLeave) {
      if (pending) hideCard();
      settleForfeit(abandoned, true);
      return;
    }

    const offlineSeats = list.filter((p) => !peerOnline(p.seat) && (sawOnline[p.seat] || abandoned)).map((p) => p.seat);
    const allGone = offlineSeats.length === list.length;

    if (!offlineSeats.length) { hideCard(); return; }
    if (pending) {
      if (offlineSeats.includes(pending.seat) && !peerOnline(pending.seat)) return;
      hideCard();
    }
    if (!allGone && !abandoned) return; // 일부만 끊긴 다인 경기는 안내만(게임은 계속)
    showCard(abandoned || offlineSeats[0], abandoned ? 6000 : GRACE_MS);
  }

  async function settleForfeit(seatLeft, isExplicit = false) {
    if (dead || settled) return;
    if (status() !== 'playing') return;
    settled = true;
    room.__forfeitSettled = true;
    hideCard();
    const meta = room.meta || {};
    const names = namesOf(meta);
    const seats = participantSeats(meta);
    try {
      if (Number(meta.maxSeats) > 2) {
        const myName = (meta.seats && meta.seats[room.seat] && meta.seats[room.seat].name) || names[room.seat] || '나';
        const participants = seats.map((p) => (p.seat === room.seat ? { ...p, name: myName } : p));
        await finishMultiOnlineMatch({
          room,
          gameId: gameId || meta.gameId,
          winner: room.seat,
          participants,
          hasBots: false,
          extra: { forfeit: true, forfeitSeat: seatLeft, explicitLeave: isExplicit },
        });
      } else {
        await finishOnlineMatch({
          room,
          gameId: gameId || meta.gameId,
          winner: room.seat,
          scoreA: 0,
          scoreB: 0,
          names,
          extra: { forfeit: true, forfeitSeat: seatLeft, explicitLeave: isExplicit },
        });
      }
    } catch (e) {
      console.warn('[guard] forfeit settle', e);
    }
    showResult(seatLeft, isExplicit);
  }

  function recordLocalForfeitWinOnce(seatLeft, isExplicit) {
    const k = matchRecordKey(room);
    if (k && room.__forfeitLocalWinKey === k) return;
    if (k) room.__forfeitLocalWinKey = k;
    const meta = room.meta || {};
    const names = namesOf(meta);
    const myName = (meta.seats && meta.seats[room.seat] && meta.seats[room.seat].name) || names[room.seat] || '나';
    const leftName = (meta.seats && meta.seats[seatLeft] && meta.seats[seatLeft].name) || '상대';
    addMatch({
      gameId: gameId || meta.gameId || 'unknown',
      mode: 'online',
      winner: 'A',
      scoreA: 0,
      scoreB: 0,
      names: { A: myName, B: leftName },
      meta: { online: true, seat: room.seat, forfeit: true, forfeitSeat: seatLeft, explicitLeave: !!isExplicit, roomCode: room.code || '' },
    });
  }

  function showResult(seatLeft, isExplicit = false) {
    const meta = room.meta || {};
    const nm = (meta.seats && meta.seats[seatLeft] && meta.seats[seatLeft].name) || '상대';
    sfx.win();
    toast(`🏆 ${nm}님이 대전에서 나가 승리(몰수승)로 처리되었습니다!`, 3200);
    resultWrap.innerHTML = `
      <div class="mf-card">
        <span class="eyebrow">FORFEIT · 몰수승</span>
        <h2>${esc(nm)}님 이탈<br>승리 (몰수승)</h2>
        <p>${isExplicit
          ? '상대가 대전에서 나가기를 선택해 이번 판은 <b>승리(몰수승)</b>로 즉시 확정되었습니다.'
          : '상대가 제한 시간 안에 복귀하지 않아 이번 판은 <b>승리(몰수승)</b>로 기록되었습니다.'}
        참가 포인트 정산과 전적은 한 번만 반영됩니다.</p>
        <div class="mf-actions">
          <button class="btn btn-ghost" data-mf="lobby" type="button">로비로</button>
          <button class="btn btn-gold" data-mf="room" type="button">대기실로</button>
        </div>
      </div>`;
    resultWrap.hidden = false;
    resultWrap.querySelectorAll('[data-mf]').forEach((b) => {
      b.addEventListener('click', async () => {
        const where = b.dataset.mf;
        resultWrap.hidden = true;
        if (where === 'lobby') {
          try {
            if (room.isHost) await closeRoom();
            else await closeSession({ silent: true });
          } catch { /* noop */ }
          ctx.go('#/online');
          return;
        }
        try { await backToLobby(); } catch { /* noop */ }
        ctx.go(`#/room/${room.code}`);
      });
    });
  }

  const offMeta = typeof room.onMetaChange === 'function' ? room.onMetaChange(() => { watch(); }) : () => {};
  const offPresence = typeof room.onPresence === 'function' ? room.onPresence(() => { watch(); }) : () => {};

  // 결과가 이미 방송된 판(다른 쪽이 명시적 이탈로 몰수 처리)을 받았을 때 즉시 승리 반영·안내
  const offMetaResult = typeof room.onMetaChange === 'function' ? room.onMetaChange((m) => {
    if (dead || settled) return;
    if (!m || m.status !== 'ended' || !m.result) return;
    let r = null;
    try { r = typeof m.result === 'string' ? JSON.parse(m.result) : m.result; } catch { r = null; }
    if (!r || !r.forfeit || r.forfeitSeat === room.seat) return;
    settled = true;
    room.__forfeitSettled = true;
    hideCard();
    recordLocalForfeitWinOnce(r.forfeitSeat, !!r.explicitLeave);
    showResult(r.forfeitSeat, !!r.explicitLeave);
  }) : () => {};

  watch();

  return {
    destroy() {
      dead = true;
      hideCard();
      try { offMeta(); } catch { /* noop */ }
      try { offPresence(); } catch { /* noop */ }
      try { offMetaResult(); } catch { /* noop */ }
      card.remove();
      resultWrap.remove();
    },
  };
}

/**
 * 진행 중인 온라인 판을 떠날 때(뒤로가기·나가기) 몰수패로 정산한다.
 * 이미 끝난 판이면 아무것도 하지 않는다.
 */
export async function abandonOnlineMatch(room, { explicit = true } = {}) {
  const s = room || currentSession();
  if (!s || s.isSpectator) return false;
  const meta = s.meta || {};
  if (meta.status !== 'playing') return false;
  if (isMatchFinishing(s)) return false; // 방금 정상 종료된 판 — 몰수로 덮지 않는다
  if (s.__forfeitSettled) return false;
  if (matchRecordKey(s) && s.__abandonedKey === matchRecordKey(s)) return true;
  s.__abandonedKey = matchRecordKey(s);
  s.__forfeitSettled = true;
  const names = namesOf(meta);
  const seats = participantSeats(meta);
  const otherHuman = seats.find((p) => p.seat !== s.seat);
  const winner = (otherHuman && otherHuman.seat) || (s.seat === 'A' ? 'B' : 'A');
  try {
    if (explicit) {
      await patchMeta({
        abandon: JSON.stringify({ seat: s.seat, explicit: true, at: serverNow() }),
      }).catch(() => {});
    }
    if (Number(meta.maxSeats) > 2) {
      await finishMultiOnlineMatch({
        room: s,
        gameId: meta.gameId,
        winner,
        participants: seats,
        hasBots: false,
        extra: { forfeit: true, forfeitSeat: s.seat, explicitLeave: !!explicit },
      });
    } else {
      await finishOnlineMatch({
        room: s,
        gameId: meta.gameId,
        winner,
        scoreA: 0,
        scoreB: 0,
        names,
        extra: { forfeit: true, forfeitSeat: s.seat, explicitLeave: !!explicit },
      });
    }
    toast('대전에서 나가 패배(몰수패)로 기록되었고 상대에게 승리가 반영되었습니다', 3000);
    return true;
  } catch (e) {
    console.warn('[guard] abandon', e);
    return false;
  }
}
