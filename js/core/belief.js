/* ==========================================================================
   belief.js — 흑과 백 추리 엔진
   상대가 가진 타일 집합의 확률분포를 '관측(선공 색 / 승패)'만으로 갱신한다.
   상태 = 남은 타일 집합(최대 C(9,4)=126개) → 정확한 베이즈 필터링.
   ========================================================================== */

export const TILES = [0, 1, 2, 3, 4, 5, 6, 7, 8];
export const colorOf = (n) => (n % 2 === 0 ? 'black' : 'white');
export const COLOR_KO = { black: '흑', white: '백' };

const KEY_ALL = '012345678';

function normalize(map) {
  let sum = 0;
  for (const v of map.values()) sum += v;
  if (sum <= 0) return map;
  for (const [k, v] of map) map.set(k, v / sum);
  return map;
}

function combinations(arr, k) {
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === k) {
      out.push(acc.slice());
      return;
    }
    for (let i = start; i < arr.length; i += 1) {
      acc.push(arr[i]);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

export class TileBelief {
  constructor(size = 9) {
    this.states = new Map([[KEY_ALL, 1]]);
    this.size = size;
  }

  get stateCount() {
    return this.states.size;
  }

  _transition(pred) {
    const next = new Map();
    for (const [key, p] of this.states) {
      const tiles = key.split('').map(Number);
      const cands = tiles.filter(pred);
      if (!cands.length) continue;
      const share = p / cands.length;
      for (const t of cands) {
        const nk = key.replace(String(t), '');
        next.set(nk, (next.get(nk) || 0) + share);
      }
    }
    this.size = Math.max(0, this.size - 1);
    if (!next.size) {
      // 관측과 모순 → 크기 기준 균등 재시드(안전장치)
      this.states = new Map();
      combinations(TILES, Math.max(0, this.size)).forEach((c) => {
        this.states.set(c.join(''), 1);
      });
      normalize(this.states);
      return;
    }
    this.states = normalize(next);
  }

  /** 상대가 선공으로 'color' 타일을 냈다 */
  observeLead(color) {
    this._transition((t) => colorOf(t) === color);
  }

  /** 상대가 후공으로 낸 타일이 내 타일 대비 'gt'|'lt'|'eq' 였다 */
  observeConstraint(myTile, cmp) {
    if (cmp === 'gt') this._transition((t) => t > myTile);
    else if (cmp === 'lt') this._transition((t) => t < myTile);
    else if (cmp === 'eq') this._transition((t) => t === myTile);
    else this._transition(() => true);
  }

  /** 상대 타일이 정확히 공개됐다 */
  observeExact(tile) {
    this._transition((t) => t === tile);
  }

  /**
   * 상대가 다음에 낼 타일의 확률분포.
   * color를 주면 그 색으로 조건부화한다(선공 색 공개 상황).
   */
  predict(color = null) {
    const d = new Array(9).fill(0);
    for (const [key, p] of this.states) {
      const tiles = key.split('').map(Number).filter((t) => !color || colorOf(t) === color);
      if (!tiles.length) continue;
      const share = p / tiles.length;
      for (const t of tiles) d[t] += share;
    }
    const sum = d.reduce((a, b) => a + b, 0);
    return sum > 0 ? d.map((v) => v / sum) : d;
  }

  /** 상대가 특정 색을 몇 장 남겼을 확률 */
  colorShare() {
    let black = 0;
    let white = 0;
    for (const [key, p] of this.states) {
      const tiles = key.split('').map(Number);
      const b = tiles.filter((t) => colorOf(t) === 'black').length;
      black += p * b;
      white += p * (tiles.length - b);
    }
    return { black, white };
  }

  /** 남은 타일 수 기대값 */
  expectedCount() {
    let n = 0;
    for (const [key, p] of this.states) n += p * key.length;
    return n;
  }

  /** 상대가 아직 이 값을 갖고 있을 확률 */
  hasProbability(tile) {
    let p = 0;
    for (const [key, prob] of this.states) if (key.includes(String(tile))) p += prob;
    return p;
  }
}
