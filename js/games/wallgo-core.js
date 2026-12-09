/* ==========================================================================
   games/wallgo-core.js — 벽바둑 / 벽바둑 2 공용 보드·벽·영역 분석·AI 코어
   · wallgo.js(2~4인 기본) 및 wallgo2.js(3인 사각/원형 말·벽 수량·패스) 공용 모듈
   ========================================================================== */

export const DIRS = [
  { k: 'N', dr: -1, dc: 0, label: '↑ 위' },
  { k: 'S', dr: 1, dc: 0, label: '↓ 아래' },
  { k: 'W', dr: 0, dc: -1, label: '← 왼쪽' },
  { k: 'E', dr: 0, dc: 1, label: '→ 오른쪽' },
];

export function createWalls(n) {
  return {
    h: Array.from({ length: n - 1 }, () => Array(n).fill('')),
    v: Array.from({ length: n }, () => Array(n - 1).fill('')),
  };
}

export function cloneWalls(walls) {
  return {
    h: walls.h.map((row) => row.slice()),
    v: walls.v.map((row) => row.slice()),
  };
}

export function inBounds(r, c, n) {
  return r >= 0 && r < n && c >= 0 && c < n;
}

/** (r, c)에서 dir 방향으로 벽이 있는지 여부 (보드 외곽은 항상 true) */
export function hasWall(walls, n, r, c, dir) {
  if (dir === 'N') return r <= 0 || !!walls.h[r - 1][c];
  if (dir === 'S') return r >= n - 1 || !!walls.h[r][c];
  if (dir === 'W') return c <= 0 || !!walls.v[r][c - 1];
  if (dir === 'E') return c >= n - 1 || !!walls.v[r][c];
  return true;
}

export function setWall(walls, n, r, c, dir, seat) {
  if (dir === 'N' && r > 0) walls.h[r - 1][c] = seat;
  else if (dir === 'S' && r < n - 1) walls.h[r][c] = seat;
  else if (dir === 'W' && c > 0) walls.v[r][c - 1] = seat;
  else if (dir === 'E' && c < n - 1) walls.v[r][c] = seat;
}

export function openDirs(walls, n, r, c) {
  return DIRS.filter((d) => !hasWall(walls, n, r, c, d.k)).map((d) => d.k);
}

/** 기본 벽바둑: piece가 0~2칸 이동 가능한 좌표 목록 (벽·다른 말 통과 불가) */
export function reachableCells(pieces, walls, n, piece) {
  const occ = new Set();
  for (const p of pieces) {
    if (p.id !== piece.id) occ.add(`${p.r},${p.c}`);
  }
  const visited = new Map();
  const startKey = `${piece.r},${piece.c}`;
  visited.set(startKey, 0);
  const q = [[piece.r, piece.c, 0]];
  while (q.length) {
    const [r, c, dist] = q.shift();
    if (dist >= 2) continue;
    for (const d of DIRS) {
      if (hasWall(walls, n, r, c, d.k)) continue;
      const nr = r + d.dr;
      const nc = c + d.dc;
      if (!inBounds(nr, nc, n)) continue;
      const key = `${nr},${nc}`;
      if (occ.has(key)) continue;
      if (!visited.has(key)) {
        visited.set(key, dist + 1);
        q.push([nr, nc, dist + 1]);
      }
    }
  }
  const out = [];
  visited.forEach((dist, key) => {
    const [r, c] = key.split(',').map(Number);
    out.push({ r, c, dist });
  });
  return out;
}

/**
 * 벽바둑 2 전용 이동 규칙:
 * · 사각 말(shape === 'sq'): 상하좌우 직진 1~2칸 (방향 전환 불가)
 * · 원형 말(shape === 'ci'): 상하좌우 인접 1칸
 * · 완전히 갇혀 이동 가능한 칸이 0개이면 제자리(0칸) 허용
 */
export function reachableWallGo2Cells(pieces, walls, n, piece) {
  const occ = new Set();
  for (const p of pieces) {
    if (p.id !== piece.id) occ.add(`${p.r},${p.c}`);
  }
  const out = [];
  const maxStraight = piece.shape === 'sq' ? 2 : 1;
  for (const d of DIRS) {
    let cr = piece.r;
    let cc = piece.c;
    for (let step = 1; step <= maxStraight; step += 1) {
      if (hasWall(walls, n, cr, cc, d.k)) break;
      const nr = cr + d.dr;
      const nc = cc + d.dc;
      if (!inBounds(nr, nc, n)) break;
      if (occ.has(`${nr},${nc}`)) break;
      out.push({ r: nr, c: nc, dist: step });
      cr = nr;
      cc = nc;
    }
  }
  if (!out.length) {
    out.push({ r: piece.r, c: piece.c, dist: 0 });
  }
  return out;
}

/**
 * Flood-fill 영역 분석:
 * · cellOwner[r][c]: 단독 점유 시 'A'..'D', 혼재/빈 영역이면 ''
 * · scores: { A: n, B: n, ... }
 * · maxRegion: { A: n, ... }
 * · separated: 어떤 컴포넌트에도 2명 이상의 플레이어 말이 공존하지 않으면 true
 */
export function analyzeTerritories(pieces, walls, n, seats) {
  const seen = Array.from({ length: n }, () => Array(n).fill(false));
  const cellOwner = Array.from({ length: n }, () => Array(n).fill(''));
  const pieceMap = new Map();
  for (const p of pieces) pieceMap.set(`${p.r},${p.c}`, p.seat);

  const scores = {};
  const maxRegion = {};
  for (const st of seats) { scores[st] = 0; maxRegion[st] = 0; }
  let separated = true;

  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (seen[r][c]) continue;
      const comp = [];
      const owners = new Set();
      const q = [[r, c]];
      seen[r][c] = true;
      while (q.length) {
        const [cr, cc] = q.shift();
        comp.push([cr, cc]);
        const ps = pieceMap.get(`${cr},${cc}`);
        if (ps) owners.add(ps);
        for (const d of DIRS) {
          if (hasWall(walls, n, cr, cc, d.k)) continue;
          const nr = cr + d.dr;
          const nc = cc + d.dc;
          if (inBounds(nr, nc, n) && !seen[nr][nc]) {
            seen[nr][nc] = true;
            q.push([nr, nc]);
          }
        }
      }
      if (owners.size === 1) {
        const [only] = owners;
        scores[only] = (scores[only] || 0) + comp.length;
        maxRegion[only] = Math.max(maxRegion[only] || 0, comp.length);
        for (const [cr, cc] of comp) cellOwner[cr][cc] = only;
      } else if (owners.size > 1) {
        separated = false;
      }
    }
  }
  return { cellOwner, scores, maxRegion, separated };
}

export function anyWallPlaceable(pieces, walls, n, reachFn = reachableCells) {
  for (const p of pieces) {
    const cells = reachFn(pieces, walls, n, p);
    for (const cell of cells) {
      if (openDirs(walls, n, cell.r, cell.c).length > 0) return true;
    }
  }
  return false;
}

/**
 * 공용 AI 후보 평가 점수
 * · threePlayerMode: true일 때 3인 상대 최대 영역 견제(내 영역 − max(상대 영역)) 비중 강화
 */
export function evaluateCandidate({
  simPieces,
  simWalls,
  n,
  seat,
  seats,
  baseInfo,
  cand,
  personaId,
  threePlayerMode = false,
}) {
  const info = analyzeTerritories(simPieces, simWalls, n, seats);
  const myScore = info.scores[seat] || 0;
  const oppSeats = seats.filter((s) => s !== seat);
  const bestOpp = Math.max(0, ...oppSeats.map((s) => info.scores[s] || 0));
  const oppDelta = bestOpp - Math.max(0, ...oppSeats.map((s) => baseInfo.scores[s] || 0));

  let sc = 0;
  if (info.separated) {
    if (myScore > bestOpp) sc += 5000 + (myScore - bestOpp) * 20;
    else if (myScore === bestOpp) sc += 100;
    else sc -= 3000 - (myScore - bestOpp) * 10;
  }

  const centerBias = -Math.abs(cand.r - (n - 1) / 2) - Math.abs(cand.c - (n - 1) / 2);
  let blockBonus = 0;
  for (const op of simPieces) {
    if (op.seat === seat) continue;
    const md = Math.abs(op.r - cand.r) + Math.abs(op.c - cand.c);
    if (md === 1) blockBonus += 6;
    else if (md === 2) blockBonus += 2.5;
  }

  if (threePlayerMode) {
    const leadMargin = myScore - bestOpp;
    const minOpp = Math.min(...oppSeats.map((s) => info.scores[s] || 0));
    sc += leadMargin * 16 - minOpp * 2;
  }

  if (personaId === 'aggressive') {
    sc += myScore * 14 - bestOpp * 18 - oppDelta * 12 + blockBonus * 2.2 + centerBias * 0.6;
  } else if (personaId === 'bluffer') {
    sc += myScore * 12 - bestOpp * 12 + blockBonus * 1.3 + centerBias * 0.8 + (Math.random() * 8 - 4);
  } else {
    sc += myScore * 18 - bestOpp * 13 + (info.maxRegion[seat] || 0) * 3 + blockBonus * 1.0 + centerBias * 1.1;
  }
  sc += Math.random() * 0.6;
  return sc;
}
