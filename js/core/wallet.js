/* ==========================================================================
   core/wallet.js — Phase 4 포인트 경제 (지갑 · 판돈 · 정산 · 일일 무료 리필)
   · 확정 정책(ROADMAP.md §3.4):
     - 시작 포인트: 1,000P
     - 판돈 단계: 친선 0P · 일반 50P · 하이롤러 200P
     - 무승부: 0P (반환) · 수수료(레이크): 0%
     - 파산 리필: 잔액 < 50P일 때 하루 1회 100P 무료 지급 (KST 자정 기준)
     - 비현금·비환금 게임 전용 포인트 (외부 거래·양도 없음)
   · Firebase 경로: mind_arena/users/{pid}/wallet, mind_arena/matches/{matchId}
   ========================================================================== */

import { ensureFirebase, playerId, nickname, serverNow } from './net.js';

export const START_POINTS = 1000;
export const MIN_STAKE = 50;
export const REFILL_AMOUNT = 100;
export const DAILY_PAIR_CAP = 5;

export const STAKES = [
  { val: 0, label: '친선 0P', desc: '포인트 변동 없음' },
  { val: 50, label: '일반 50P', desc: '기본 승부' },
  { val: 200, label: '하이롤러 200P', desc: '큰 판 승부' },
];

const CACHE_KEY = 'mind_arena_wallet_v1';

function tabMode() {
  try { return new URLSearchParams(location.search).has('tab'); } catch { return false; }
}

function storeBox() {
  try { return tabMode() ? sessionStorage : localStorage; } catch { return null; }
}

export function todayKST(ts = serverNow()) {
  const d = new Date(ts + 9 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatPoints(n) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  return `${num.toLocaleString('ko-KR')}P`;
}

export function defaultWallet() {
  return {
    balance: START_POINTS,
    peak: START_POINTS,
    earned: 0,
    spent: 0,
    lastRefillDay: '',
    updatedAt: 0,
  };
}

export function cachedWallet() {
  const box = storeBox();
  if (!box) return defaultWallet();
  try {
    const raw = box.getItem(CACHE_KEY);
    if (!raw) return defaultWallet();
    const p = JSON.parse(raw);
    return {
      ...defaultWallet(),
      ...p,
      balance: Number.isFinite(Number(p.balance)) ? Math.max(0, Math.round(Number(p.balance))) : START_POINTS,
      peak: Number.isFinite(Number(p.peak)) ? Math.max(0, Math.round(Number(p.peak))) : START_POINTS,
    };
  } catch {
    return defaultWallet();
  }
}

function writeCache(w) {
  const box = storeBox();
  if (!box || !w) return;
  try { box.setItem(CACHE_KEY, JSON.stringify(w)); } catch { /* noop */ }
}

export function canRefill(w) {
  if (!w) return false;
  return (Number(w.balance) || 0) < MIN_STAKE && w.lastRefillDay !== todayKST();
}

/** Firebase RTDB에서 지갑 조회 (없으면 1,000P로 자동 개설) */
export async function loadWallet(pid = playerId(), name = nickname()) {
  const isMe = pid === playerId();
  if (!pid) return defaultWallet();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/users/${pid}/wallet`);
    const snap = await dbApi.get(ref);
    let w;
    if (snap.exists() && snap.val() && snap.val().balance != null) {
      w = { ...defaultWallet(), ...snap.val() };
    } else {
      const tx = await dbApi.runTransaction(ref, (cur) => {
        if (cur && typeof cur === 'object' && cur.balance != null) return cur;
        return {
          balance: START_POINTS,
          peak: START_POINTS,
          earned: 0,
          spent: 0,
          lastRefillDay: '',
          updatedAt: serverNow(),
        };
      });
      w = { ...defaultWallet(), ...(tx.snapshot.val() || {}) };
    }
    if (name) {
      dbApi.update(dbApi.ref(db, `mind_arena/users/${pid}/profile`), {
        name: String(name).slice(0, 10),
        lastSeen: serverNow(),
      }).catch(() => {});
    }
    if (isMe) writeCache(w);
    return w;
  } catch (e) {
    console.warn('[wallet] load fallback', e);
    return isMe ? cachedWallet() : defaultWallet();
  }
}

/** 파산 무료 리필 (잔액 < 50P, 하루 1회 100P) */
export async function refillDailyWallet(pid = playerId()) {
  const today = todayKST();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/users/${pid}/wallet`);
    let status = 'ok';
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = cur && typeof cur === 'object' && cur.balance != null ? cur : defaultWallet();
      if (w.balance >= MIN_STAKE) { status = 'enough'; return; }
      if (w.lastRefillDay === today) { status = 'already'; return; }
      const nextBal = w.balance + REFILL_AMOUNT;
      return {
        ...w,
        balance: nextBal,
        peak: Math.max(w.peak || START_POINTS, nextBal),
        lastRefillDay: today,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx.snapshot && tx.snapshot.val() ? { ...defaultWallet(), ...tx.snapshot.val() } : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    return { ok: tx.committed && status === 'ok', reason: status, wallet: finalW };
  } catch (e) {
    console.warn('[wallet] refill failed', e);
    return { ok: false, reason: 'error', wallet: cachedWallet() };
  }
}

/** 다인 매치(2~4인) 시작 전 모든 인간 참가자 잔액 검증 */
export async function verifyMultiStakeBalances({ participants = [], stake = 0 }) {
  const s = Math.max(0, Math.round(Number(stake) || 0));
  if (s <= 0) return { ok: true, stake: 0, balances: {} };
  const balances = {};
  for (const p of participants) {
    if (!p || !p.pid) continue;
    const w = await loadWallet(p.pid, p.name);
    balances[p.seat] = w.balance;
    if (w.balance < s) {
      return { ok: false, reason: 'low', lowSeat: p.seat, lowName: p.name || p.seat, balances };
    }
  }
  return { ok: true, stake: s, balances };
}

/**
 * 다인(2~4인) 온라인 매치 포인트 정산 — 확정 정책: 1위 독식 100% (승자 독식)
 * · AI 봇이 포함된 매치(hasBots=true)는 ROADMAP §4.2 원칙에 따라 포인트 정산 제외(0P)
 */
export async function settleMultiOnlinePoints({
  room, gameId, winner, participants = [], hasBots = false, stake = 0, seasonId = 'S1',
}) {
  const rawStake = Math.max(0, Math.round(Number(stake) || 0));
  const humans = participants.filter((p) => p && p.pid);
  const effectiveStake = (hasBots || humans.length < 2) ? 0 : rawStake;
  const deltas = {};
  const balances = {};
  humans.forEach((p) => { deltas[p.seat] = 0; });

  try {
    const { db, dbApi } = await ensureFirebase();
    if (effectiveStake > 0 && winner && winner !== 'draw' && humans.some((p) => p.seat === winner)) {
      const winGain = effectiveStake * (humans.length - 1); // 1위 독식 100% (총 풀 - 본인 판돈)
      for (const p of humans) {
        const d = p.seat === winner ? winGain : -effectiveStake;
        deltas[p.seat] = d;
        const w = await applyDeltaTx(p.pid, d);
        balances[p.seat] = w.balance;
      }
    } else {
      for (const p of humans) {
        const w = await loadWallet(p.pid, p.name);
        balances[p.seat] = w.balance;
      }
    }

    if (humans.length >= 2) {
      const seatsLog = {};
      humans.forEach((p) => { seatsLog[p.seat] = { pid: p.pid, name: p.name || p.seat }; });
      await dbApi.push(dbApi.ref(db, 'mind_arena/matches'), {
        seasonId: seasonId || 'S1',
        gameId,
        roomCode: (room && room.code) || '',
        stake: effectiveStake,
        requestedStake: rawStake,
        multi: true,
        hasBots: !!hasBots,
        seats: seatsLog,
        result: { winner },
        delta: deltas,
        ts: serverNow(),
      }).catch(() => {});
    }
    return { stake: effectiveStake, deltas, balances, hasBots: !!hasBots };
  } catch (e) {
    console.warn('[wallet] multi settle failed', e);
    return { stake: 0, deltas, balances, hasBots: !!hasBots };
  }
}

/** 매치 시작 전 양쪽 잔액 검증 */
export async function verifyStakeBalances({ hostPid, guestPid, stake }) {
  const s = Math.max(0, Math.round(Number(stake) || 0));
  if (s <= 0) return { ok: true, stake: 0 };
  const [hw, gw] = await Promise.all([
    loadWallet(hostPid),
    loadWallet(guestPid),
  ]);
  if (hw.balance < s) return { ok: false, reason: 'host_low', hostBal: hw.balance, guestBal: gw.balance };
  if (gw.balance < s) return { ok: false, reason: 'guest_low', hostBal: hw.balance, guestBal: gw.balance };
  return { ok: true, stake: s, hostBal: hw.balance, guestBal: gw.balance };
}

async function applyDeltaTx(pid, delta) {
  const { db, dbApi } = await ensureFirebase();
  const ref = dbApi.ref(db, `mind_arena/users/${pid}/wallet`);
  const tx = await dbApi.runTransaction(ref, (cur) => {
    const w = cur && typeof cur === 'object' && cur.balance != null ? cur : defaultWallet();
    const nextBal = Math.max(0, (Number(w.balance) || 0) + delta);
    return {
      ...w,
      balance: nextBal,
      peak: Math.max(w.peak || START_POINTS, nextBal),
      earned: (w.earned || 0) + (delta > 0 ? delta : 0),
      spent: (w.spent || 0) + (delta < 0 ? -delta : 0),
      updatedAt: serverNow(),
    };
  });
  const finalW = tx.snapshot && tx.snapshot.val() ? { ...defaultWallet(), ...tx.snapshot.val() } : defaultWallet();
  if (pid === playerId()) writeCache(finalW);
  return finalW;
}

/**
 * 2인 온라인 매치 포인트 정산 + 원장 기록 (호스트가 호출)
 * · 같은 pid 쌍 일일 DAILY_PAIR_CAP(5판) 초과 시 친선 0P로 자동 전환
 */
export async function settleOnlinePoints({ room, gameId, winner, scoreA, scoreB, names, stake = 0, seasonId = 'S1' }) {
  const m = (room && room.meta) || {};
  const hostPid = m.hostPid || '';
  const guestPid = m.guestPid || '';
  const rawStake = Math.max(0, Math.round(Number(stake) || 0));

  let effectiveStake = rawStake;
  let capped = false;

  try {
    const { db, dbApi } = await ensureFirebase();

    // 어뷰징 방지: 같은 상대 일일 포인트 매치 상한 체크
    if (effectiveStake > 0 && hostPid && guestPid && winner !== 'draw') {
      const pairKey = [hostPid, guestPid].sort().join('_');
      const pairRef = dbApi.ref(db, `mind_arena/pair_daily/${todayKST()}/${pairKey}`);
      const pairSnap = await dbApi.get(pairRef);
      const cnt = Number(pairSnap.val()) || 0;
      if (cnt >= DAILY_PAIR_CAP) {
        effectiveStake = 0;
        capped = true;
      } else {
        await dbApi.runTransaction(pairRef, (cur) => (Number(cur) || 0) + 1);
      }
    }

    const deltaA = effectiveStake > 0 && winner !== 'draw' ? (winner === 'A' ? effectiveStake : -effectiveStake) : 0;
    const deltaB = effectiveStake > 0 && winner !== 'draw' ? (winner === 'B' ? effectiveStake : -effectiveStake) : 0;

    let balA = null;
    let balB = null;
    if (hostPid) {
      const wA = deltaA !== 0 ? await applyDeltaTx(hostPid, deltaA) : await loadWallet(hostPid, names && names.A);
      balA = wA.balance;
    }
    if (guestPid) {
      const wB = deltaB !== 0 ? await applyDeltaTx(guestPid, deltaB) : await loadWallet(guestPid, names && names.B);
      balB = wB.balance;
    }

    // 정산 원장(append-only) 기록
    if (hostPid && guestPid) {
      await dbApi.push(dbApi.ref(db, 'mind_arena/matches'), {
        seasonId: seasonId || 'S1',
        gameId,
        roomCode: (room && room.code) || '',
        stake: effectiveStake,
        requestedStake: rawStake,
        capped,
        seats: {
          A: { pid: hostPid, name: (names && names.A) || '호스트' },
          B: { pid: guestPid, name: (names && names.B) || '게스트' },
        },
        result: { winner, scoreA, scoreB },
        delta: { A: deltaA, B: deltaB },
        ts: serverNow(),
      }).catch(() => {});
    }

    return { stake: effectiveStake, requestedStake: rawStake, capped, delta: { A: deltaA, B: deltaB }, balA, balB };
  } catch (e) {
    console.warn('[wallet] settle failed', e);
    return { stake: 0, requestedStake: rawStake, capped: false, delta: { A: 0, B: 0 }, balA: null, balB: null };
  }
}

/** 아바타 상점 등 게임 내 비현금 포인트 소비 (잔액 부족 시 거절) */
export async function spendPoints(amount, reason = 'shop', pid = playerId()) {
  const cost = Math.max(0, Math.round(Number(amount) || 0));
  if (cost <= 0) return { ok: true, wallet: cachedWallet() };
  if (!pid) return { ok: false, reason: 'no_pid', wallet: cachedWallet() };

  // 먼저 최신 잔액을 확인하거나 오프라인이면 로컬 캐시 기준 처리
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/users/${pid}/wallet`);
    let insufficient = false;
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = cur && typeof cur === 'object' && cur.balance != null ? cur : defaultWallet();
      const bal = Math.max(0, Math.round(Number(w.balance) || 0));
      if (bal < cost) {
        insufficient = true;
        return undefined;
      }
      return {
        ...w,
        balance: bal - cost,
        spent: (w.spent || 0) + cost,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx && tx.snapshot && tx.snapshot.val()
      ? { ...defaultWallet(), ...tx.snapshot.val() }
      : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    if (insufficient || !(tx && tx.committed)) {
      return { ok: false, reason: 'insufficient', wallet: finalW };
    }
    return { ok: true, wallet: finalW, reason };
  } catch (e) {
    console.warn('[wallet] spendPoints offline fallback', e);
    const cur = cachedWallet();
    if ((cur.balance || 0) < cost) return { ok: false, reason: 'insufficient', wallet: cur };
    const next = { ...cur, balance: cur.balance - cost, spent: (cur.spent || 0) + cost, updatedAt: Date.now() };
    writeCache(next);
    return { ok: true, wallet: next, reason };
  }
}

/** 일일 미션 · 출석 체크 등 비현금 보너스 포인트 지급 */
export async function grantRewardPoints(amount, reason = 'mission', pid = playerId()) {
  const bonus = Math.max(0, Math.round(Number(amount) || 0));
  if (bonus <= 0) return { ok: false, wallet: cachedWallet() };
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/users/${pid}/wallet`);
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = cur && typeof cur === 'object' && cur.balance != null ? cur : defaultWallet();
      const nextBal = Math.max(0, Math.round(Number(w.balance) || 0) + bonus);
      return {
        ...w,
        balance: nextBal,
        peak: Math.max(w.peak || START_POINTS, nextBal),
        earned: (w.earned || 0) + bonus,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx && tx.snapshot && tx.snapshot.val()
      ? { ...defaultWallet(), ...tx.snapshot.val() }
      : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    return { ok: true, wallet: finalW, reason };
  } catch (e) {
    console.warn('[wallet] grantRewardPoints offline fallback', e);
    const cur = cachedWallet();
    const nextBal = (cur.balance || 0) + bonus;
    const next = {
      ...cur,
      balance: nextBal,
      peak: Math.max(cur.peak || START_POINTS, nextBal),
      earned: (cur.earned || 0) + bonus,
      updatedAt: Date.now(),
    };
    writeCache(next);
    return { ok: true, wallet: next, reason };
  }
}
