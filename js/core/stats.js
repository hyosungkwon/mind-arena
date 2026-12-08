/* ==========================================================================
   stats.js — 전적 집계 (history 기반 파생 계산)
   ========================================================================== */

import { loadState } from './store.js';
import { getGame } from '../data.js';

function emptyBucket() {
  return { total: 0, wins: 0, losses: 0, draws: 0, winRate: 0, streak: 0, best: 0 };
}

function finish(b) {
  b.winRate = b.total ? Math.round((b.wins / b.total) * 1000) / 10 : 0;
  return b;
}

function resultOf(m) {
  if (m.winner === 'draw') return 'draw';
  return m.winner === 'A' ? 'win' : 'loss';
}

/** history(오래된 → 최신) 로부터 승/패/무 + 현재 연승/최고 연승 계산 */
export function tally(list) {
  const b = emptyBucket();
  b.total = list.length;
  let run = 0;
  for (const m of list) {
    const r = resultOf(m);
    if (r === 'win') {
      b.wins += 1;
      run += 1;
      if (run > b.best) b.best = run;
    } else if (r === 'loss') {
      b.losses += 1;
      run = 0;
    } else {
      b.draws += 1;
      run = 0;
    }
  }
  b.streak = run;
  return finish(b);
}

export function summarize() {
  const state = loadState();
  const history = state.history.slice();

  const overall = tally(history);
  const ai = tally(history.filter((m) => m.mode === 'ai'));
  const local = tally(history.filter((m) => m.mode === 'local'));
  const online = tally(history.filter((m) => m.mode === 'online'));

  // 돌려쓰기 모드는 누가 이겼는지도 함께 집계
  const localNames = {};
  for (const m of history) {
    if (m.mode !== 'local') continue;
    const key = (m.names && m.names.A) || 'P1';
    localNames.wA = localNames.wA || 0;
    if (m.winner === 'A') localNames.wA += 1;
    if (m.winner === 'B') localNames.wB = (localNames.wB || 0) + 1;
    localNames.p1 = key;
    localNames.p2 = (m.names && m.names.B) || 'P2';
  }

  const byGame = new Map();
  const gameIds = [];
  for (const m of history) {
    if (!byGame.has(m.gameId)) {
      byGame.set(m.gameId, []);
      gameIds.push(m.gameId);
    }
    byGame.get(m.gameId).push(m);
  }
  const games = gameIds
    .map((id) => {
      const list = byGame.get(id);
      const meta = getGame(id);
      return {
        id,
        name: meta ? meta.name : id,
        lastPlayed: list[list.length - 1]?.ts || 0,
        ...tally(list),
      };
    })
    .sort((a, b) => b.lastPlayed - a.lastPlayed);

  const recent = history.slice(-14).reverse();

  return { overall, ai, local, online, localWins: localNames, games, recent, hasData: history.length > 0 };
}

export function matchLabel(m) {
  if (m.winner === 'draw') return '무승부';
  const name = (m.names && m.names[m.winner]) || (m.winner === 'A' ? 'P1' : 'P2');
  return `${name} 승`;
}

export function timeAgo(ts) {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}시간 전`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}일 전`;
  const dt = new Date(ts);
  return `${dt.getMonth() + 1}.${dt.getDate()}`;
}

/** 특정 온라인 상대와의 상대 전적(Head-to-Head) 집계 */
export function headToHead(opponentName, gameId = '') {
  const norm = String(opponentName || '').trim().toLowerCase();
  if (!norm) return { total: 0, wins: 0, losses: 0, draws: 0, winRate: 0, gameTotal: 0, gameWins: 0, gameLosses: 0, gameDraws: 0 };
  const state = loadState();
  const list = (state.history || []).filter((m) => {
    if (m.mode !== 'online') return false;
    const opp = String((m.names && m.names.B) || '').trim().toLowerCase();
    if (!opp) return false;
    if (opp === norm) return true;
    // 다인전 names.B ("유아빠·AI 베타...")에 상대 닉네임이 포함된 경우도 매칭
    return opp.split('·').map((s) => s.trim()).includes(norm);
  });
  const all = tally(list);
  const byG = gameId ? tally(list.filter((m) => m.gameId === gameId)) : emptyBucket();
  return {
    total: all.total,
    wins: all.wins,
    losses: all.losses,
    draws: all.draws,
    winRate: all.winRate,
    gameTotal: byG.total,
    gameWins: byG.wins,
    gameLosses: byG.losses,
    gameDraws: byG.draws,
  };
}

/** 온라인 상대별 전적 요약 (자주 만난 상대 순) */
export function rivalsSummary(limit = 6) {
  const state = loadState();
  const map = new Map();
  for (const m of (state.history || [])) {
    if (m.mode !== 'online') continue;
    const rawOpp = String((m.names && m.names.B) || '').trim();
    if (!rawOpp || rawOpp === '상대' || rawOpp === '참가자') continue;
    // 1:1 및 첫 번째 인간 상대 닉네임 기준으로 집계
    const primary = rawOpp.split('·')[0].trim();
    if (!primary || /^AI\b/i.test(primary)) continue;
    if (!map.has(primary)) map.set(primary, []);
    map.get(primary).push(m);
  }
  return Array.from(map.entries())
    .map(([name, list]) => ({
      name,
      lastPlayed: list[list.length - 1]?.ts || 0,
      ...tally(list),
    }))
    .sort((a, b) => (b.total - a.total) || (b.lastPlayed - a.lastPlayed))
    .slice(0, limit);
}
