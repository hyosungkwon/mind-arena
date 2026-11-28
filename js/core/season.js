/* ==========================================================================
   core/season.js — Phase 5 시즌제 (4주 시즌 · 시즌 랭킹 · 티어 배지 · 무배포 전환)
   · Firebase 경로 (mind_arena/ 내부만 사용):
     - mind_arena/seasons/current            → 현재 시즌 ID (예: 'S1')
     - mind_arena/seasons/{seasonId}         → { id, name, startsAt, endsAt, status }
     - mind_arena/season_ranks/{seasonId}/{pid}
     - mind_arena/users/{pid}/season/{seasonId}
   · 시즌 종료 시 시즌 포인트만 초기화(새 seasonId에서 0P 시작), 지갑(wallet)은 이월.
   ========================================================================== */

import { ensureFirebase, playerId, nickname, serverNow } from './net.js';

export const SEASON_DAYS = 28; // 확정값: 4주 (ROADMAP.md §3.4)
const SEASON_MS = SEASON_DAYS * 24 * 3600 * 1000;
const FRIENDLY_WIN_SP = 10; // 친선(0P) 승리 시 소량 시즌 활동 포인트

export const TIERS = [
  { id: 'grandmaster', name: '그랜드마스터', ico: '👑', min: 1000, cls: 'tier-gm' },
  { id: 'diamond', name: '다이아몬드', ico: '💎', min: 600, cls: 'tier-dia' },
  { id: 'platinum', name: '플래티넘', ico: '🔷', min: 350, cls: 'tier-plat' },
  { id: 'gold', name: '골드', ico: '🥇', min: 180, cls: 'tier-gold' },
  { id: 'silver', name: '실버', ico: '🥈', min: 60, cls: 'tier-silver' },
  { id: 'bronze', name: '브론즈', ico: '🥉', min: 0, cls: 'tier-bronze' },
];

const CACHE_SEASON_KEY = 'mind_arena_season_v1';
const CACHE_MY_KEY = 'mind_arena_my_season_v1';

function tabMode() {
  try { return new URLSearchParams(location.search).has('tab'); } catch { return false; }
}
function box() {
  try { return tabMode() ? sessionStorage : localStorage; } catch { return null; }
}

export function tierOf(points = 0) {
  const p = Math.max(0, Number(points) || 0);
  return TIERS.find((t) => p >= t.min) || TIERS[TIERS.length - 1];
}

export function nextTierOf(points = 0) {
  const p = Math.max(0, Number(points) || 0);
  const rev = TIERS.slice().reverse();
  return rev.find((t) => t.min > p) || null;
}

export function daysLeftLabel(season, now = serverNow()) {
  if (!season || !season.endsAt) return 'D-28';
  const diff = season.endsAt - now;
  if (diff <= 0) return '종료';
  const days = Math.ceil(diff / (24 * 3600 * 1000));
  return `D-${days}`;
}

export function defaultSeason() {
  const now = serverNow();
  return {
    id: 'S1',
    name: 'SEASON 1',
    startsAt: now,
    endsAt: now + SEASON_MS,
    status: 'active',
  };
}

export function defaultMySeason(seasonId = 'S1') {
  return {
    seasonId,
    points: 0,
    peak: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    games: 0,
    streak: 0,
    best: 0,
    updatedAt: 0,
  };
}

export function cachedSeason() {
  const s = box();
  if (!s) return defaultSeason();
  try {
    const raw = s.getItem(CACHE_SEASON_KEY);
    return raw ? { ...defaultSeason(), ...JSON.parse(raw) } : defaultSeason();
  } catch {
    return defaultSeason();
  }
}

export function cachedMySeason(seasonId = null) {
  const s = box();
  const sid = seasonId || cachedSeason().id;
  if (!s) return defaultMySeason(sid);
  try {
    const raw = s.getItem(CACHE_MY_KEY);
    if (!raw) return defaultMySeason(sid);
    const parsed = JSON.parse(raw);
    if (parsed.seasonId !== sid) return defaultMySeason(sid);
    return { ...defaultMySeason(sid), ...parsed };
  } catch {
    return defaultMySeason(sid);
  }
}

function writeSeasonCache(meta) {
  const s = box();
  if (!s || !meta) return;
  try { s.setItem(CACHE_SEASON_KEY, JSON.stringify(meta)); } catch { /* noop */ }
}

function writeMySeasonCache(rec) {
  const s = box();
  if (!s || !rec) return;
  try { s.setItem(CACHE_MY_KEY, JSON.stringify(rec)); } catch { /* noop */ }
}

/** 현재 활성 시즌 메타 로드 (DB에 없으면 S1 4주 시즌 자동 초기화; DB 값만 바꾸면 무배포 전환) */
export async function loadCurrentSeason() {
  try {
    const { db, dbApi } = await ensureFirebase();
    const curRef = dbApi.ref(db, 'mind_arena/seasons/current');
    const curSnap = await dbApi.get(curRef);
    let sid = curSnap.exists() && curSnap.val() ? String(curSnap.val()).trim() : '';

    if (!sid) {
      sid = 'S1';
      await dbApi.runTransaction(curRef, (v) => (v ? v : 'S1'));
    }

    const metaRef = dbApi.ref(db, `mind_arena/seasons/${sid}`);
    const metaSnap = await dbApi.get(metaRef);
    let meta;
    if (metaSnap.exists() && metaSnap.val() && typeof metaSnap.val() === 'object') {
      meta = { id: sid, name: `SEASON ${sid.replace(/^S/i, '') || sid}`, ...metaSnap.val() };
    } else {
      const now = serverNow();
      const created = {
        id: sid,
        name: `SEASON ${sid.replace(/^S/i, '') || sid}`,
        startsAt: now,
        endsAt: now + SEASON_MS,
        status: 'active',
      };
      const tx = await dbApi.runTransaction(metaRef, (cur) => (cur && typeof cur === 'object' ? cur : created));
      meta = { ...created, ...(tx.snapshot.val() || {}) };
    }
    writeSeasonCache(meta);
    return meta;
  } catch (e) {
    console.warn('[season] load fallback', e);
    return cachedSeason();
  }
}

/** 내 현재 시즌 성적 로드 (새 시즌이면 자동으로 0P부터 시작, 지갑은 그대로 유지) */
export async function loadMySeason(pid = playerId(), seasonMeta = null) {
  const season = seasonMeta || await loadCurrentSeason();
  const sid = season.id || 'S1';
  if (!pid) return defaultMySeason(sid);
  try {
    const { db, dbApi } = await ensureFirebase();
    const snap = await dbApi.get(dbApi.ref(db, `mind_arena/users/${pid}/season/${sid}`));
    const rec = snap.exists() && snap.val()
      ? { ...defaultMySeason(sid), ...snap.val(), seasonId: sid }
      : defaultMySeason(sid);
    if (pid === playerId()) writeMySeasonCache(rec);
    return rec;
  } catch (e) {
    console.warn('[season] my record fallback', e);
    return pid === playerId() ? cachedMySeason(sid) : defaultMySeason(sid);
  }
}

/** 경기 종료 시 시즌 포인트·피크·전적 반영 (호스트가 양쪽 pid에 호출) */
export async function recordSeasonMatch({ seasonId, pid, name, win, loss, draw, stake = 0, capped = false }) {
  if (!pid) return null;
  const sid = seasonId || (await loadCurrentSeason()).id || 'S1';
  const rawStake = Math.max(0, Math.round(Number(stake) || 0));

  let spDelta = 0;
  if (!capped) {
    if (rawStake > 0) {
      if (win) spDelta = rawStake;
      else if (loss) spDelta = -rawStake;
    } else if (win) {
      spDelta = FRIENDLY_WIN_SP;
    }
  }

  try {
    const { db, dbApi } = await ensureFirebase();
    const userRef = dbApi.ref(db, `mind_arena/users/${pid}/season/${sid}`);
    const tx = await dbApi.runTransaction(userRef, (cur) => {
      const e = cur && typeof cur === 'object' ? cur : defaultMySeason(sid);
      const nextPts = Math.max(0, (Number(e.points) || 0) + spDelta);
      const nextPeak = Math.max(Number(e.peak) || 0, nextPts);
      const streak = win ? ((e.streak || 0) + 1) : (draw ? (e.streak || 0) : 0);
      return {
        seasonId: sid,
        name: String(name || e.name || '플레이어').slice(0, 10),
        points: nextPts,
        peak: nextPeak,
        wins: (e.wins || 0) + (win ? 1 : 0),
        losses: (e.losses || 0) + (loss ? 1 : 0),
        draws: (e.draws || 0) + (draw ? 1 : 0),
        games: (e.games || 0) + 1,
        streak,
        best: Math.max(e.best || 0, streak),
        tier: tierOf(nextPeak).id,
        updatedAt: serverNow(),
      };
    });
    const saved = tx.snapshot && tx.snapshot.val() ? tx.snapshot.val() : null;
    if (saved) {
      await dbApi.set(dbApi.ref(db, `mind_arena/season_ranks/${sid}/${pid}`), {
        name: saved.name,
        points: saved.points,
        peak: saved.peak,
        wins: saved.wins,
        losses: saved.losses,
        draws: saved.draws,
        games: saved.games,
        streak: saved.streak,
        best: saved.best,
        tier: saved.tier,
        updatedAt: saved.updatedAt,
      }).catch(() => {});
      if (pid === playerId()) writeMySeasonCache(saved);
    }
    return saved;
  } catch (e) {
    console.warn('[season] record failed', e);
    return null;
  }
}

/** 현재 시즌 랭킹 조회 (시즌 포인트 → 승률 → 경기 수 순, 클라이언트 정렬) */
export async function fetchSeasonLeaderboard(seasonId = null, limit = 20) {
  const sid = seasonId || (await loadCurrentSeason()).id || 'S1';
  const { db, dbApi } = await ensureFirebase();
  const snap = await dbApi.get(dbApi.ref(db, `mind_arena/season_ranks/${sid}`));
  const rows = [];
  snap.forEach((child) => {
    const v = child.val() || {};
    const games = v.games || 0;
    const wins = v.wins || 0;
    rows.push({
      pid: child.key,
      ...v,
      points: Number(v.points) || 0,
      peak: Number(v.peak) || 0,
      winRate: games ? wins / games : 0,
    });
  });
  return rows
    .sort((a, b) => (b.points - a.points)
      || (b.winRate - a.winRate)
      || ((b.games || 0) - (a.games || 0))
      || ((a.updatedAt || 0) - (b.updatedAt || 0)))
    .slice(0, limit);
}
