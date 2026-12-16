/* ==========================================================================
   core/records.js — 게임별 · 난이도별 최고점 / 최단시간 랭킹 & 게임별 승수 랭킹 (v2.7.0)
   · Firebase 경로(strictly mind_arena/ 하위):
       mind_arena/game_ranks/{gameId}/{bucket}/{pid}  (기록 도전: 최고점 · 최단시간)
       mind_arena/game_wins/{gameId}/{pid}            (14종 게임별 온라인 대전 승수/승률)
   · 클라이언트 정렬 유지(보안 규칙 .indexOn 변경 불필요)
   ========================================================================== */

import { ensureFirebase, playerId, nickname, serverNow, isDevMode } from './net.js';
import { myAvatar, normalizeAvatar } from './avatar.js';
import { loadState } from './store.js';

const LOCAL_KEY = 'mind_arena_records_v1';

export const RECORD_CATALOG = [
  {
    id: 'samepicture',
    name: '같은 그림 찾기',
    metric: 'fast',
    metricLabel: '최단 시간',
    buckets: [
      { id: 'size_16', label: '보통 · 8쌍' },
      { id: 'size_20', label: '어려움 · 10쌍' },
    ],
  },
  {
    id: 'gyeolhap',
    name: '결! 합!',
    metric: 'high',
    metricLabel: '최고 점수',
    buckets: [
      { id: 'solo_60', label: '60초' },
      { id: 'solo_90', label: '90초' },
      { id: 'solo_120', label: '120초' },
    ],
  },
  {
    id: 'mathpuzzle',
    name: '산수 퍼즐',
    metric: 'high',
    metricLabel: '최고 정답',
    buckets: [
      { id: 'tiles_4', label: '쉬움 · 4타일' },
      { id: 'tiles_5', label: '보통 · 5타일' },
      { id: 'tiles_6', label: '어려움 · 6타일' },
    ],
  },
  {
    id: 'memento',
    name: '메멘토',
    metric: 'high',
    metricLabel: '최고 점수',
    buckets: [
      { id: 'grid_4', label: '보통 · 4×4' },
      { id: 'grid_5', label: '어려움 · 5×5' },
    ],
  },
  {
    id: 'erclinic',
    name: '응급실 5분 대기조',
    metric: 'high',
    metricLabel: '최고 점수',
    buckets: [
      { id: 'diff_intern', label: '🌱 인턴' },
      { id: 'diff_specialist', label: '⚔️ 전문의' },
      { id: 'diff_chief', label: '🔥 응급실장' },
    ],
  },
];

export function recordMeta(gameId) {
  return RECORD_CATALOG.find((r) => r.id === gameId) || null;
}

export function formatRecordValue(gameId, value) {
  const m = recordMeta(gameId);
  const v = Number(value) || 0;
  if (!m) return String(v);
  if (m.metric === 'fast') return `${(v / 1000).toFixed(1)}초`;
  if (gameId === 'mathpuzzle') return `${v}문제`;
  return `${v}점`;
}

function isBetter(metric, nextVal, nextTie, curVal, curTie) {
  if (curVal == null) return true;
  if (metric === 'fast') {
    if (nextVal < curVal) return true;
    if (nextVal === curVal && nextTie < (curTie ?? Infinity)) return true;
    return false;
  }
  if (nextVal > curVal) return true;
  if (nextVal === curVal && nextTie > (curTie ?? -Infinity)) return true;
  return false;
}

function readLocalMap() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalMap(map) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(map));
  } catch { /* noop */ }
}

export function localBest(gameId, bucket) {
  const map = readLocalMap();
  return (map[gameId] && map[gameId][bucket]) || null;
}

/**
 * 게임별·난이도별 기록 제출 (신기록일 때만 로컬 + Firebase 갱신)
 * · metric === 'fast' 일 때는 value = 경과 밀리초(ms), tieVal = 시도 횟수(적을수록 좋음)
 * · metric === 'high' 일 때는 value = 점수/정답 수, tieVal = 보조 점수(높을수록 좋음, 예: 완벽 복원 수 or 남은 시간)
 */
export async function submitGameRecord({ gameId, bucket, value, sub = '', tieVal = 0 }) {
  const meta = recordMeta(gameId);
  if (!meta || !bucket || !Number.isFinite(Number(value))) return { isNewBest: false, best: null };
  const val = Math.round(Number(value));
  if (meta.metric === 'fast' && val <= 0) return { isNewBest: false, best: null };
  if (meta.metric === 'high' && val <= 0) return { isNewBest: false, best: null };

  const curLocal = localBest(gameId, bucket);
  const improvedLocal = isBetter(meta.metric, val, tieVal, curLocal ? curLocal.value : null, curLocal ? curLocal.tieVal : null);

  const nm = nickname() || (loadState().players && loadState().players.me) || '플레이어';
  const av = myAvatar();
  const entry = {
    name: String(nm).slice(0, 10),
    avatar: av,
    value: val,
    tieVal: Number(tieVal) || 0,
    sub: String(sub || '').slice(0, 28),
    metric: meta.metric,
    updatedAt: Date.now(),
  };

  if (improvedLocal) {
    const map = readLocalMap();
    if (!map[gameId]) map[gameId] = {};
    map[gameId][bucket] = entry;
    writeLocalMap(map);
  }

  let isNewBest = improvedLocal;
  if (isDevMode()) {
    return { isNewBest, best: isNewBest ? entry : (curLocal || entry) };
  }
  try {
    const pid = playerId();
    const { db, dbApi } = await ensureFirebase();
    const ref = dbApi.ref(db, `mind_arena/leaderboard/__records/${gameId}/${bucket}/${pid}`);
    const tx = await dbApi.runTransaction(ref, (cur) => {
      const c = cur && typeof cur === 'object' ? cur : null;
      if (c && !isBetter(meta.metric, val, tieVal, c.value, c.tieVal)) {
        return; // undefined → 트랜잭션 중단(기존 최고 기록 유지)
      }
      return {
        ...entry,
        updatedAt: serverNow(),
      };
    });
    isNewBest = !!(tx && tx.committed);
  } catch (e) {
    console.warn('[records] submit failed', e);
  }

  return { isNewBest, best: isNewBest ? entry : (curLocal || entry) };
}

/** 게임별·난이도별 온라인 TOP N 기록 조회 */
export async function fetchGameRecords(gameId, bucket, limit = 20) {
  const meta = recordMeta(gameId);
  if (!meta) return [];
  const { db, dbApi } = await ensureFirebase();
  const snap = await dbApi.get(dbApi.ref(db, `mind_arena/leaderboard/__records/${gameId}/${bucket}`));
  const rows = [];
  snap.forEach((child) => {
    const v = child.val() || {};
    if (v.value == null) return;
    rows.push({
      pid: child.key,
      name: v.name || '플레이어',
      avatar: normalizeAvatar(v.avatar),
      value: Number(v.value),
      tieVal: Number(v.tieVal) || 0,
      sub: v.sub || '',
      updatedAt: v.updatedAt || 0,
    });
  });
  return rows.sort((a, b) => {
    if (meta.metric === 'fast') {
      return (a.value - b.value) || (a.tieVal - b.tieVal) || (a.updatedAt - b.updatedAt);
    }
    return (b.value - a.value) || (b.tieVal - a.tieVal) || (a.updatedAt - b.updatedAt);
  }).slice(0, limit);
}

/** 14종 게임별 온라인 대전 승수/승률 기록 (netplay.js에서 호출) */
export async function recordGameWin({ gameId, pid, name, avatar = null, win, loss, draw, score = 0 }) {
  if (!gameId || !pid || isDevMode()) return;
  try {
    const { db, dbApi } = await ensureFirebase();
    await dbApi.runTransaction(dbApi.ref(db, `mind_arena/leaderboard/__wins/${gameId}/${pid}`), (cur) => {
      const e = cur && typeof cur === 'object' ? cur : {};
      return {
        name: String(name || e.name || '플레이어').slice(0, 10),
        avatar: avatar || e.avatar || null,
        wins: (e.wins || 0) + (win ? 1 : 0),
        losses: (e.losses || 0) + (loss ? 1 : 0),
        draws: (e.draws || 0) + (draw ? 1 : 0),
        games: (e.games || 0) + 1,
        bestScore: Math.max(e.bestScore || 0, Number(score) || 0),
        updatedAt: serverNow(),
      };
    });
  } catch (e) {
    console.warn('[records] game win failed', e);
  }
}

/** 특정 게임의 온라인 대전 승수/승률 TOP N 조회 */
export async function fetchGameWinRanks(gameId, limit = 20) {
  if (!gameId) return [];
  const { db, dbApi } = await ensureFirebase();
  const snap = await dbApi.get(dbApi.ref(db, `mind_arena/leaderboard/__wins/${gameId}`));
  const rows = [];
  snap.forEach((child) => {
    const v = child.val() || {};
    const games = v.games || 0;
    const wins = v.wins || 0;
    rows.push({
      pid: child.key,
      name: v.name || '플레이어',
      avatar: normalizeAvatar(v.avatar),
      wins,
      losses: v.losses || 0,
      draws: v.draws || 0,
      games,
      bestScore: v.bestScore || 0,
      winRate: games ? wins / games : 0,
      updatedAt: v.updatedAt || 0,
    });
  });
  return rows.sort((a, b) => (b.wins - a.wins) || (b.winRate - a.winRate) || (b.games - a.games) || (a.updatedAt - b.updatedAt)).slice(0, limit);
}
