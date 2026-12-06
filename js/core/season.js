/* ==========================================================================
   core/season.js — Phase 5/8 시즌제 (4주 시즌 · 시즌 랭킹 · 티어 배지 · 무배포 전환)
   · Firebase 경로 (mind_arena/ 내부만 사용):
     - mind_arena/leaderboard/__seasons/current        → 현재 시즌 ID (예: 'S1', 'S2')
     - mind_arena/leaderboard/__seasons/{seasonId}     → { id, name, startAt/startsAt, endAt/endsAt, rewards, status }
     - mind_arena/leaderboard/__season_ranks/{sid}/{pid}
   · 무배포 전환 원칙:
     - 경계 계산은 resolveCurrentSeason / getCurrentSeason 단일 함수로 통합.
     - 시즌 종료일이 지나도 클라이언트가 임의로 새 시즌을 생성하지 않는다(랭킹 오염 방지).
     - 시즌 전환/종료 시 __season_ranks/{이전시즌}은 보존(읽기 전용)하고,
       시즌 포인트만 새 시즌에서 0P로 시작하며 지갑(P·C·💎)은 그대로 이월한다.
   ========================================================================== */

import { ensureFirebase, playerId, serverNow, isDevMode } from './net.js';

export const SEASON_DAYS = 28; // 확정값: 4주 (ROADMAP.md §3.4)
const SEASON_MS = SEASON_DAYS * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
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
const CACHE_ARCHIVE_KEY = 'mind_arena_season_archive_v1';

function tabMode() {
  try { return new URLSearchParams(location.search).has('tab'); } catch { return false; }
}
function box() {
  try { return tabMode() ? sessionStorage : localStorage; } catch { return null; }
}
function persistentBox() {
  try { return localStorage; } catch { return null; }
}

function toTimestamp(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  const parsed = Date.parse(String(v));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function seasonNumber(season) {
  if (!season) return 1;
  if (typeof season.num === 'number' && season.num > 0) return season.num;
  const raw = String(season.id || season.name || 'S1');
  const m = raw.match(/(\d+)/);
  return m ? Math.max(1, parseInt(m[1], 10)) : 1;
}

export function normalizeSeasonMeta(id, raw = {}) {
  const sid = String(id || (raw && raw.id) || 'S1').trim() || 'S1';
  const obj = raw && typeof raw === 'object' ? raw : {};
  const startsAt = toTimestamp(obj.startsAt != null ? obj.startsAt : obj.startAt);
  const endsAt = toTimestamp(obj.endsAt != null ? obj.endsAt : obj.endAt);
  const numMatch = sid.match(/(\d+)/);
  const num = numMatch ? Math.max(1, parseInt(numMatch[1], 10)) : 1;
  return {
    ...obj,
    id: sid,
    num,
    name: obj.name ? String(obj.name) : `SEASON ${num}`,
    startsAt,
    endsAt,
    startAt: startsAt,
    endAt: endsAt,
    rewards: obj.rewards || null,
    status: obj.status || 'active',
  };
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

export function seasonDaysLeft(season, now = serverNow()) {
  if (!season) return SEASON_DAYS;
  if (season.isExpired || season.status === 'ended') return 0;
  const end = toTimestamp(season.endsAt != null ? season.endsAt : season.endAt);
  if (!end) return SEASON_DAYS;
  const diff = end - now;
  if (diff <= 0) return 0;
  return Math.ceil(diff / DAY_MS);
}

export function isSeasonEndingSoon(season, now = serverNow()) {
  const days = seasonDaysLeft(season, now);
  return days > 0 && days <= 3;
}

export function daysLeftLabel(season, now = serverNow()) {
  const days = seasonDaysLeft(season, now);
  if (days <= 0) return '종료';
  return `D-${days}`;
}

export function seasonBannerText(season, now = serverNow()) {
  const n = seasonNumber(season);
  const days = seasonDaysLeft(season, now);
  if (days <= 0) return `시즌 ${n} · 종료`;
  if (days <= 3) return `시즌 ${n} · 마지막 ${days}일`;
  return `시즌 ${n} · 남은 ${days}일`;
}

export function defaultSeason(now = serverNow()) {
  return normalizeSeasonMeta('S1', {
    id: 'S1',
    name: 'SEASON 1',
    startsAt: now,
    endsAt: now + SEASON_MS,
    status: 'active',
  });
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

/**
 * 단일 시즌 경계 계산 함수 (순수 함수 — 단위 테스트·클라이언트 공용)
 * - __seasons/current 를 우선 확인하고 startAt <= now < endAt 면 그대로 반환
 * - 없거나 만료면 __seasons 목록에서 startAt <= now < endAt 인 활성 시즌을 탐색
 * - 활성 시즌이 없으면 가장 최근 종료 시즌을 status:'ended', isExpired:true 로 반환
 *   (클라이언트가 임의로 새 시즌을 생성하지 않는다)
 */
export function resolveCurrentSeason(seasonsMap, now = serverNow()) {
  if (!seasonsMap || typeof seasonsMap !== 'object') {
    return { ...defaultSeason(now), isExpired: false, isFallback: true };
  }

  const currentId = typeof seasonsMap.current === 'string'
    ? seasonsMap.current.trim()
    : (seasonsMap.current && typeof seasonsMap.current === 'object' && seasonsMap.current.id
      ? String(seasonsMap.current.id).trim()
      : '');

  const entries = [];
  for (const [k, v] of Object.entries(seasonsMap)) {
    if (k === 'current' || !v || typeof v !== 'object') continue;
    entries.push(normalizeSeasonMeta(k, v));
  }

  const isInWindow = (m) => {
    if (!m || m.status === 'ended') return false;
    const s = m.startsAt || 0;
    const e = m.endsAt || 0;
    if (s && now < s) return false;
    if (e && now >= e) return false;
    return true;
  };

  // 1) current 지정 시즌이 유효 기간 내면 우선 채택
  if (currentId) {
    const cur = entries.find((m) => m.id === currentId);
    if (cur && isInWindow(cur)) {
      return { ...cur, status: 'active', isExpired: false };
    }
  }

  // 2) current가 없거나 만료되었으면 startAt <= now < endAt 인 다른 시즌 탐색
  const activeCandidates = entries
    .filter((m) => m.startsAt > 0 && m.endsAt > 0 && m.startsAt <= now && now < m.endsAt && m.status !== 'ended')
    .sort((a, b) => (b.startsAt - a.startsAt) || (b.num - a.num));
  if (activeCandidates.length) {
    return { ...activeCandidates[0], status: 'active', isExpired: false };
  }

  // 3) 활성 시즌이 없으면 current(만료) 또는 가장 최신 시즌을 종료 상태로 반환 (새 시즌 임의 생성 금지)
  if (currentId) {
    const cur = entries.find((m) => m.id === currentId);
    if (cur) {
      return { ...cur, status: 'ended', isExpired: true };
    }
  }
  if (entries.length) {
    const latest = entries.slice().sort((a, b) => (b.endsAt - a.endsAt) || (b.num - a.num))[0];
    const expired = !isInWindow(latest);
    return { ...latest, status: expired ? 'ended' : 'active', isExpired: expired };
  }

  // DB에 시즌 데이터가 전혀 없는 최초 환경
  return { ...defaultSeason(now), isExpired: false, isFallback: true };
}

/* ---------- 로컬 시즌 아카이브 (종료 시즌 순위·배지·타이틀 1회 확정 저장) ---------- */
export function seasonArchive() {
  const s = persistentBox();
  if (!s) return {};
  try {
    const raw = s.getItem(CACHE_ARCHIVE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSeasonArchive(map) {
  const s = persistentBox();
  if (!s || !map) return;
  try { s.setItem(CACHE_ARCHIVE_KEY, JSON.stringify(map)); } catch { /* noop */ }
}

export function highestArchivedSeasonPeak() {
  const arch = seasonArchive();
  let best = 0;
  for (const rec of Object.values(arch)) {
    if (!rec || typeof rec !== 'object') continue;
    const p = Math.max(Number(rec.peak) || 0, Number(rec.points) || 0);
    if (p > best) best = p;
  }
  return best;
}

export function hasSeasonTop3Badge() {
  const arch = seasonArchive();
  return Object.values(arch).some((rec) => rec && rec.top3);
}

/**
 * 종료된 시즌 1회 정산 (읽기 전용으로 __season_ranks/{sid} 보존):
 * ① 순위 확정 ② 상위권 배지·티어 아카이브 저장 ③ 지갑(P·C·💎)은 건드리지 않음
 */
export async function finalizeEndedSeason(seasonId, pid = playerId()) {
  if (!seasonId || !pid) return null;
  const arch = seasonArchive();
  if (arch[seasonId]) return arch[seasonId];

  try {
    const rows = await fetchSeasonLeaderboard(seasonId, 500);
    const idx = rows.findIndex((r) => r.pid === pid);
    const me = idx >= 0 ? rows[idx] : null;
    const rank = idx >= 0 ? idx + 1 : 0;
    const peak = me ? Math.max(Number(me.peak) || 0, Number(me.points) || 0) : 0;
    const tier = tierOf(peak);
    const entry = {
      seasonId,
      rank,
      totalPlayers: rows.length,
      points: me ? (Number(me.points) || 0) : 0,
      peak,
      games: me ? (Number(me.games) || 0) : 0,
      wins: me ? (Number(me.wins) || 0) : 0,
      tier: tier.id,
      tierName: tier.name,
      tierIco: tier.ico,
      top3: rank > 0 && rank <= 3 && (me ? (me.games || 0) > 0 : false),
      finalizedAt: serverNow(),
    };
    const next = { ...arch, [seasonId]: entry };
    writeSeasonArchive(next);
    return entry;
  } catch (e) {
    console.warn('[season] finalize failed', e);
    return null;
  }
}

export function cachedSeason() {
  const s = box();
  if (!s) return defaultSeason();
  try {
    const raw = s.getItem(CACHE_SEASON_KEY);
    if (!raw) return defaultSeason();
    const parsed = JSON.parse(raw);
    return normalizeSeasonMeta(parsed.id || 'S1', parsed);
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

/**
 * 현재 시즌 조회 단일 진입점 (무배포 전환)
 * - DB mind_arena/leaderboard/__seasons 전체를 1회 읽어 resolveCurrentSeason(map, now) 실행
 * - 이전 캐시 시즌과 달라지거나 만료되면 종료 정산(finalizeEndedSeason)을 1회 실행하고
 *   새 시즌 포인트는 0P로 시작(지갑은 이월, __season_ranks/{이전시즌} 보존)
 */
export async function getCurrentSeason(now = serverNow()) {
  const prevCached = cachedSeason();
  try {
    const { db, dbApi } = await ensureFirebase();
    const rootSnap = await dbApi.get(dbApi.ref(db, 'mind_arena/leaderboard/__seasons'));
    const rawMap = rootSnap.exists() ? rootSnap.val() : null;
    const resolved = resolveCurrentSeason(rawMap, now);

    const switched = !!(prevCached && prevCached.id && resolved.id && prevCached.id !== resolved.id);
    writeSeasonCache(resolved);

    if (switched) {
      // 새 시즌 전환: 시즌 포인트 캐시만 0P로 리셋(지갑은 그대로 이월), 이전 시즌 랭킹 아카이브 확정
      writeMySeasonCache(defaultMySeason(resolved.id));
      finalizeEndedSeason(prevCached.id).catch(() => {});
      try {
        window.dispatchEvent(new CustomEvent('ma:season-change', { detail: { prev: prevCached, next: resolved } }));
      } catch { /* noop */ }
    } else if (resolved.isExpired) {
      finalizeEndedSeason(resolved.id).catch(() => {});
    }

    return resolved;
  } catch (e) {
    console.warn('[season] load fallback', e);
    return prevCached;
  }
}

/** 하위 호환 별칭 (기존 호출부 유지) */
export async function loadCurrentSeason() {
  return getCurrentSeason(serverNow());
}

/** 내 현재 시즌 성적 로드 (새 시즌이면 자동으로 0P부터 시작, 지갑은 그대로 유지) */
export async function loadMySeason(pid = playerId(), seasonMeta = null) {
  const season = seasonMeta || await getCurrentSeason();
  const sid = season.id || 'S1';
  if (!pid) return defaultMySeason(sid);
  try {
    const { db, dbApi } = await ensureFirebase();
    const snap = await dbApi.get(dbApi.ref(db, `mind_arena/leaderboard/__season_ranks/${sid}/${pid}`));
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
  if (!pid || isDevMode()) return null;
  const active = await getCurrentSeason();
  if (active.isExpired || active.status === 'ended') {
    // 종료된 시즌에는 임의로 새 시즌을 생성하거나 점수를 오염시키지 않는다
    await finalizeEndedSeason(active.id, pid);
    return null;
  }
  const sid = seasonId || active.id || 'S1';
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
    const userRef = dbApi.ref(db, `mind_arena/leaderboard/__season_ranks/${sid}/${pid}`);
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
    if (saved && pid === playerId()) {
      writeMySeasonCache(saved);
    }
    return saved;
  } catch (e) {
    console.warn('[season] record failed', e);
    return null;
  }
}

/** 현재 시즌 랭킹 조회 (시즌 포인트 → 승률 → 경기 수 순, 클라이언트 정렬) */
export async function fetchSeasonLeaderboard(seasonId = null, limit = 20) {
  const sid = seasonId || (await getCurrentSeason()).id || 'S1';
  const { db, dbApi } = await ensureFirebase();
  const snap = await dbApi.get(dbApi.ref(db, `mind_arena/leaderboard/__season_ranks/${sid}`));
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
