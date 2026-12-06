/* ==========================================================================
   core/wallet.js — 3재화 분리 경제 엔진 (v3.3.0)
   · ① 아레나 포인트 (P · balance): 시작 1,000P · 온라인 참가 포인트(0/50/200P) & 랭킹 전용 (현금 판매 불가)
   · ② 아레나 코인 (🪙 C · coins): 시작 200C · 출석/미션/매 판 보상 → 아바타·의상 상점 전용
   · ③ 스타 젬 (💎 · gems): 시작 0💎 · 시즌 보상 및 추후 순수 코스메틱 과금용 프리미엄 슬롯
   · Firebase 경로: mind_arena/leaderboard/__wallets/{pid}, __matches, __pair_daily (허용 경로 통일)
   ========================================================================== */

import { ensureFirebase, playerId, nickname, serverNow } from './net.js';

export const START_POINTS = 1000;
export const START_COINS = 200;
export const START_GEMS = 0;
export const MIN_STAKE = 50;
export const REFILL_AMOUNT = 100;
export const DAILY_PAIR_CAP = 5;
export const MATCH_WIN_COINS = 15;
export const MATCH_PLAY_COINS = 5;
export const DAILY_MATCH_COIN_CAP = 30;

export const STAKES = [
  { val: 0, label: '친선 0P', desc: '포인트 변동 없음' },
  { val: 50, label: '스탠다드 50P', desc: '기본 매치' },
  { val: 200, label: '프리미엄 200P', desc: '상위 매치' },
];

const CACHE_KEY = 'mind_arena_wallet_v2';
const LEGACY_CACHE_KEY = 'mind_arena_wallet_v1';
const W_BASE = 'mind_arena/leaderboard/__wallets';
const M_BASE = 'mind_arena/leaderboard/__matches';
const P_BASE = 'mind_arena/leaderboard/__pair_daily';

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

export function formatCoins(n) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  return `${num.toLocaleString('ko-KR')}C`;
}

export function formatGems(n) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  return `${num.toLocaleString('ko-KR')}💎`;
}

export function defaultWallet() {
  return {
    balance: START_POINTS,
    peak: START_POINTS,
    coins: START_COINS,
    gems: START_GEMS,
    earned: 0,
    spent: 0,
    coinsEarned: 0,
    coinsSpent: 0,
    lastRefillDay: '',
    matchCoinDay: '',
    matchCoinCount: 0,
    updatedAt: 0,
  };
}

function normalizeWallet(raw) {
  const base = defaultWallet();
  if (!raw || typeof raw !== 'object') return base;
  return {
    ...base,
    ...raw,
    balance: Number.isFinite(Number(raw.balance)) ? Math.max(0, Math.round(Number(raw.balance))) : START_POINTS,
    peak: Number.isFinite(Number(raw.peak)) ? Math.max(0, Math.round(Number(raw.peak))) : START_POINTS,
    coins: raw.coins != null && Number.isFinite(Number(raw.coins)) ? Math.max(0, Math.round(Number(raw.coins))) : START_COINS,
    gems: raw.gems != null && Number.isFinite(Number(raw.gems)) ? Math.max(0, Math.round(Number(raw.gems))) : START_GEMS,
    coinsEarned: Math.max(0, Math.round(Number(raw.coinsEarned) || 0)),
    coinsSpent: Math.max(0, Math.round(Number(raw.coinsSpent) || 0)),
  };
}

export function cachedWallet() {
  const box = storeBox();
  if (!box) return defaultWallet();
  try {
    const raw = box.getItem(CACHE_KEY) || box.getItem(LEGACY_CACHE_KEY);
    if (!raw) return defaultWallet();
    return normalizeWallet(JSON.parse(raw));
  } catch {
    return defaultWallet();
  }
}

function writeCache(w) {
  const box = storeBox();
  if (!box || !w) return;
  const clean = normalizeWallet(w);
  try { box.setItem(CACHE_KEY, JSON.stringify(clean)); } catch { /* noop */ }
  try { window.dispatchEvent(new CustomEvent('ma:wallet-change', { detail: clean })); } catch { /* noop */ }
}

export function canRefill(w) {
  if (!w) return false;
  return (Number(w.balance) || 0) < MIN_STAKE && w.lastRefillDay !== todayKST();
}

/** Firebase RTDB에서 3재화 지갑 조회 (없으면 1,000P · 200C · 0💎로 자동 개설) */
export async function loadWallet(pid = playerId(), name = nickname()) {
  const isMe = pid === playerId();
  if (!pid) return defaultWallet();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
    const snap = await dbApi.get(ref);
    let w;
    if (snap.exists() && snap.val() && snap.val().balance != null) {
      w = normalizeWallet(snap.val());
      if (snap.val().coins == null) {
        await dbApi.update(ref, { coins: w.coins, gems: w.gems, updatedAt: serverNow() }).catch(() => {});
      }
    } else {
      const seed = isMe ? cachedWallet() : defaultWallet();
      const tx = await dbApi.runTransaction(ref, (cur) => {
        if (cur && typeof cur === 'object' && cur.balance != null) return cur;
        return {
          ...seed,
          name: String(name || '플레이어').slice(0, 10),
          updatedAt: serverNow(),
        };
      });
      w = normalizeWallet(tx.snapshot && tx.snapshot.val());
    }
    if (name) {
      dbApi.update(ref, { name: String(name).slice(0, 10) }).catch(() => {});
    }
    if (isMe) writeCache(w);
    return w;
  } catch (e) {
    console.warn('[wallet] load fallback', e);
    return isMe ? cachedWallet() : defaultWallet();
  }
}

/** 파산 무료 리필 (아레나 포인트 잔액 < 50P, 하루 1회 100P) */
export async function refillDailyWallet(pid = playerId()) {
  const today = todayKST();
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
    let status = 'ok';
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = normalizeWallet(cur);
      if (w.balance >= MIN_STAKE) { status = 'enough'; return undefined; }
      if (w.lastRefillDay === today) { status = 'already'; return undefined; }
      const nextBal = w.balance + REFILL_AMOUNT;
      return {
        ...w,
        balance: nextBal,
        peak: Math.max(w.peak || START_POINTS, nextBal),
        lastRefillDay: today,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx && tx.snapshot && tx.snapshot.val() ? normalizeWallet(tx.snapshot.val()) : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    return { ok: !!(tx && tx.committed) && status === 'ok', reason: status, wallet: finalW };
  } catch (e) {
    console.warn('[wallet] refill failed', e);
    return { ok: false, reason: 'error', wallet: cachedWallet() };
  }
}

/** 다인 매치(2~6인) 시작 전 모든 인간 참가자 포인트 잔액 검증 */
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

/** 다인(2~6인) 온라인 매치 아레나 포인트(P) 정산 — 1위 승리 보상 100% */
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
    const claimed = await claimMatchSettlement(settlementKeyOf(room));
    if (!claimed) {
      const balancesLater = {};
      for (const p of humans) balancesLater[p.seat] = (await loadWallet(p.pid, p.name)).balance;
      return { stake: rawStake, deltas, balances: balancesLater, hasBots: !!hasBots, alreadySettled: true };
    }
    if (effectiveStake > 0 && winner && winner !== 'draw' && humans.some((p) => p.seat === winner)) {
      const winGain = effectiveStake * (humans.length - 1);
      for (const p of humans) {
        const d = p.seat === winner ? winGain : -effectiveStake;
        deltas[p.seat] = d;
        const w = await applyPointDeltaTx(p.pid, d);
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
      await dbApi.push(dbApi.ref(db, M_BASE), {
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

/** 2인 매치 시작 전 양쪽 포인트 잔액 검증 */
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

/**
 * 정산 1회 보장 — 같은 방·같은 판(startedAt)은 한 번만 정산한다.
 * 호스트·게스트가 동시에 끝을 감지하거나, 새로고침 후 다시 결과 화면에 들어와도 이중 차감이 없다.
 * claim 키: mind_arena/leaderboard/__settles/{roomCode}_{startedAt}
 */
export async function claimMatchSettlement(roomKey) {
  const key = String(roomKey || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!key) return true;
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/leaderboard/__settles/${key}`);
    let claimed = false;
    const tx = await dbApi.runTransaction(ref, (cur) => {
      if (cur && cur.done) { claimed = false; return undefined; }
      claimed = true;
      return { done: true, ts: serverNow() };
    });
    return !!(tx && tx.committed) && claimed;
  } catch (e) {
    console.warn('[wallet] settle claim fallback', e);
    return true; // 정산 자체를 막지 않는다
  }
}

/** 정산 키 (방 코드 + 판 시작 시각) */
export function settlementKeyOf(room) {
  const m = (room && room.meta) || {};
  const code = (room && room.code) || m.code || '';
  if (!code) return '';
  return `${code}_${Number(m.startedAt) || Number(m.createdAt) || 0}`;
}

async function applyPointDeltaTx(pid, delta) {
  const { db, dbApi } = await ensureFirebase();
  const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
  const tx = await dbApi.runTransaction(ref, (cur) => {
    const w = normalizeWallet(cur);
    const nextBal = Math.max(0, w.balance + delta);
    return {
      ...w,
      balance: nextBal,
      peak: Math.max(w.peak || START_POINTS, nextBal),
      earned: (w.earned || 0) + (delta > 0 ? delta : 0),
      spent: (w.spent || 0) + (delta < 0 ? -delta : 0),
      updatedAt: serverNow(),
    };
  });
  const finalW = tx && tx.snapshot && tx.snapshot.val() ? normalizeWallet(tx.snapshot.val()) : defaultWallet();
  if (pid === playerId()) writeCache(finalW);
  return finalW;
}

/** 2인 온라인 매치 아레나 포인트(P) 정산 + 원장 기록 */
export async function settleOnlinePoints({ room, gameId, winner, scoreA, scoreB, names, stake = 0, seasonId = 'S1' }) {
  const m = (room && room.meta) || {};
  const hostPid = m.hostPid || '';
  const guestPid = m.guestPid || '';
  const rawStake = Math.max(0, Math.round(Number(stake) || 0));

  let effectiveStake = rawStake;
  let capped = false;

  try {
    const { db, dbApi } = await ensureFirebase();
    const claimed = await claimMatchSettlement(settlementKeyOf(room));
    if (!claimed) {
      // 이미 이 판은 정산됨 — 포인트는 건드리지 않고 잔액만 확인
      const balA = hostPid ? (await loadWallet(hostPid, names && names.A)).balance : null;
      const balB = guestPid ? (await loadWallet(guestPid, names && names.B)).balance : null;
      return { stake: rawStake, requestedStake: rawStake, capped: false, delta: { A: 0, B: 0 }, balA, balB, alreadySettled: true };
    }
    if (effectiveStake > 0 && hostPid && guestPid && winner !== 'draw') {
      const pairKey = [hostPid, guestPid].sort().join('_');
      const pairRef = dbApi.ref(db, `${P_BASE}/${todayKST()}/${pairKey}`);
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
      const wA = deltaA !== 0 ? await applyPointDeltaTx(hostPid, deltaA) : await loadWallet(hostPid, names && names.A);
      balA = wA.balance;
    }
    if (guestPid) {
      const wB = deltaB !== 0 ? await applyPointDeltaTx(guestPid, deltaB) : await loadWallet(guestPid, names && names.B);
      balB = wB.balance;
    }

    if (hostPid && guestPid) {
      await dbApi.push(dbApi.ref(db, M_BASE), {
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

/* ==========================================================================
   ② 아레나 코인 (🪙 C) · ③ 스타 젬 (💎) — 랭킹 포인트(P)와 완전 분리!
   ========================================================================== */

/** 아레나 코인 소비 (아바타 · 의상 상점 전용 — 랭킹 포인트 balance 불변!) */
export async function spendCoins(amount, reason = 'shop', pid = playerId()) {
  const cost = Math.max(0, Math.round(Number(amount) || 0));
  if (cost <= 0) return { ok: true, wallet: cachedWallet() };
  if (!pid) return { ok: false, reason: 'no_pid', wallet: cachedWallet() };
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
    let insufficient = false;
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = normalizeWallet(cur || (pid === playerId() ? cachedWallet() : null));
      if (w.coins < cost) {
        insufficient = true;
        return undefined;
      }
      return {
        ...w,
        coins: w.coins - cost,
        coinsSpent: (w.coinsSpent || 0) + cost,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx && tx.snapshot && tx.snapshot.val() ? normalizeWallet(tx.snapshot.val()) : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    if (insufficient || !(tx && tx.committed)) return { ok: false, reason: 'insufficient', wallet: finalW };
    return { ok: true, wallet: finalW, reason };
  } catch (e) {
    console.warn('[wallet] spendCoins offline fallback', e);
    const cur = cachedWallet();
    if (cur.coins < cost) return { ok: false, reason: 'insufficient', wallet: cur };
    const next = { ...cur, coins: cur.coins - cost, coinsSpent: cur.coinsSpent + cost, updatedAt: Date.now() };
    writeCache(next);
    return { ok: true, wallet: next, reason };
  }
}

/** 아레나 코인 지급 (출석 · 일일 미션 · 매 판 완주/승리 · 시즌 패스) */
export async function grantCoins(amount, reason = 'reward', pid = playerId()) {
  const bonus = Math.max(0, Math.round(Number(amount) || 0));
  if (bonus <= 0) return { ok: false, wallet: cachedWallet() };
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = normalizeWallet(cur || (pid === playerId() ? cachedWallet() : null));
      return {
        ...w,
        coins: w.coins + bonus,
        coinsEarned: (w.coinsEarned || 0) + bonus,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx && tx.snapshot && tx.snapshot.val() ? normalizeWallet(tx.snapshot.val()) : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    return { ok: true, wallet: finalW, amount: bonus, reason };
  } catch (e) {
    console.warn('[wallet] grantCoins offline fallback', e);
    const cur = cachedWallet();
    const next = { ...cur, coins: cur.coins + bonus, coinsEarned: cur.coinsEarned + bonus, updatedAt: Date.now() };
    writeCache(next);
    return { ok: true, wallet: next, amount: bonus, reason };
  }
}

/** 매 판 완료 시 코인 자동 지급 (승리 +15C / 완주 +5C · 일일 30판 상한) */
export async function rewardMatchCoins({ winner = 'draw', gameId = '' } = {}) {
  const cur = cachedWallet();
  const today = todayKST();
  const used = cur.matchCoinDay === today ? (cur.matchCoinCount || 0) : 0;
  if (used >= DAILY_MATCH_COIN_CAP) return { ok: false, capped: true, amount: 0, wallet: cur };
  const gain = winner === 'A' ? MATCH_WIN_COINS : MATCH_PLAY_COINS;
  const res = await grantCoins(gain, `match_${gameId || 'any'}`);
  if (res.ok && res.wallet) {
    const next = { ...res.wallet, matchCoinDay: today, matchCoinCount: used + 1 };
    writeCache(next);
    return { ok: true, amount: gain, wallet: next };
  }
  return { ok: false, amount: 0, wallet: cur };
}

/** 스타 젬 지급 (시즌 패스 · 시즌 상위권 보상 · 추후 유료 결제 전용 슬롯) */
export async function grantGems(amount, reason = 'season_pass', pid = playerId()) {
  const bonus = Math.max(0, Math.round(Number(amount) || 0));
  if (bonus <= 0) return { ok: false, wallet: cachedWallet() };
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = normalizeWallet(cur || (pid === playerId() ? cachedWallet() : null));
      return {
        ...w,
        gems: (w.gems || 0) + bonus,
        updatedAt: serverNow(),
      };
    });
    const finalW = tx && tx.snapshot && tx.snapshot.val() ? normalizeWallet(tx.snapshot.val()) : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    return { ok: true, wallet: finalW, amount: bonus, reason };
  } catch (e) {
    console.warn('[wallet] grantGems offline fallback', e);
    const cur = cachedWallet();
    const next = { ...cur, gems: (cur.gems || 0) + bonus, updatedAt: Date.now() };
    writeCache(next);
    return { ok: true, wallet: next, amount: bonus, reason };
  }
}

/** 스타 젬 차감 (시즌 한정 코스메틱 구매 전용 — 대전 포인트 P / 코인 C 미사용) */
export async function spendGems(amount, reason = 'season_shop', pid = playerId()) {
  const cost = Math.max(0, Math.round(Number(amount) || 0));
  if (cost <= 0) return { ok: true, wallet: cachedWallet() };
  try {
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `${W_BASE}/${pid}`);
    let insufficient = false;
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const w = normalizeWallet(cur || (pid === playerId() ? cachedWallet() : null));
      if ((w.gems || 0) < cost) {
        insufficient = true;
        return;
      }
      return {
        ...w,
        gems: (w.gems || 0) - cost,
        updatedAt: serverNow(),
      };
    });
    if (insufficient || !tx.committed) {
      return { ok: false, reason: 'insufficient', wallet: cachedWallet() };
    }
    const finalW = tx.snapshot && tx.snapshot.val() ? normalizeWallet(tx.snapshot.val()) : cachedWallet();
    if (pid === playerId()) writeCache(finalW);
    return { ok: true, wallet: finalW, spent: cost, reason };
  } catch (e) {
    console.warn('[wallet] spendGems offline fallback', e);
    const cur = cachedWallet();
    if ((cur.gems || 0) < cost) return { ok: false, reason: 'insufficient', wallet: cur };
    const next = { ...cur, gems: (cur.gems || 0) - cost, updatedAt: Date.now() };
    writeCache(next);
    return { ok: true, wallet: next, spent: cost, reason };
  }
}

// 하위 호환 alias (외부 호출 대비)
export const spendPoints = spendCoins;
export const grantRewardPoints = grantCoins;
