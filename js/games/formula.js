/* ==========================================================================
   games/formula.js — 수식 신호등 (FORMULA TRAFFIC · 1:1 수식 추리)
   · ROADMAP.md §7.3.1 ⑤ 사양 구현 (데블스 플랜 S3 결승 3회전)
   · 9칸 정답 수식 비공개 제출 (0~9 · + - × ÷ = ^, 등호 1개+, 실제 성립)
   · 매 턴 동시 9칸 추측 수식 제출 (계산이 틀려도·등호가 없어도 정보용 제출 가능)
   · 초록(자리·글자 정답) → 남는 글자 왼쪽부터 노랑(포함·자리 다름) / 빨강(없음·초과)
   · 9칸 모두 초록이면 즉시 승리, 같은 차례 동시 정답 시 재경기(최대 3연장)
   · 연산 우선순위: 제곱(^ 우결합) → 곱셈·나눗셈(좌결합) → 덧셈·뺄셈(좌결합)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const LEN = 9;
const MAX_ROUNDS = 12;
const MAX_OVERTIME = 3;
const TIMER_OPTS = [0, 30, 60, 90];

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const OPS = ['+', '-', '×', '÷', '^', '='];
const VALID_CHARS = new Set([...DIGITS, ...OPS]);
const EXPR_OPS = new Set(['+', '-', '×', '÷', '^']);

/* ==========================================================================
   정밀 수식 파서 · 검증기 (BigInt 유리수 — 부동소수점 오차 0)
   ========================================================================== */
function absBig(x) { return x < 0n ? -x : x; }
function gcdBig(a, b) {
  let x = absBig(a);
  let y = absBig(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1n;
}
function normFrac(n, d) {
  if (d === 0n) return null;
  let nn = n;
  let dd = d;
  if (dd < 0n) { nn = -nn; dd = -dd; }
  const g = gcdBig(nn, dd);
  return { n: nn / g, d: dd / g };
}
function formatFrac(f) {
  if (!f) return '?';
  if (f.d === 1n) return f.n.toString();
  const v = Number(f.n) / Number(f.d);
  if (Number.isFinite(v)) {
    const rounded = Math.round(v * 1000) / 1000;
    return String(rounded);
  }
  return `${f.n}/${f.d}`;
}

function powBigLimited(base, exp) {
  if (exp < 0n) return null;
  if (exp === 0n) return 1n;
  if (base === 0n) return 0n;
  if (base === 1n) return 1n;
  if (exp > 40n) return null;
  let res = 1n;
  let b = base;
  let e = exp;
  const LIMIT = 1000000000000000n; // 10^15
  while (e > 0n) {
    if (e & 1n) {
      res *= b;
      if (absBig(res) > LIMIT) return null;
    }
    e >>= 1n;
    if (e > 0n) {
      b *= b;
      if (absBig(b) > LIMIT) return null;
    }
  }
  return res;
}

export function normalizeFormulaChar(ch) {
  if (ch === '*') return '×';
  if (ch === '/') return '÷';
  if (ch === '−') return '-';
  if (ch === '＋') return '+';
  if (ch === '＝') return '=';
  return ch;
}

function evalExpressionSide(side) {
  if (!side) return { ok: false, reason: '등호 앞뒤에 수식이 비어 있습니다' };
  const nums = [];
  const ops = [];
  let i = 0;
  while (i < side.length) {
    const ch = side[i];
    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < side.length && side[j] >= '0' && side[j] <= '9') j += 1;
      const tok = side.slice(i, j);
      if (tok.length > 1 && tok[0] === '0') {
        return { ok: false, reason: '0으로 시작하는 두 자리 이상 수는 쓸 수 없습니다' };
      }
      nums.push({ n: BigInt(tok), d: 1n });
      i = j;
      if (i < side.length) {
        const op = side[i];
        if (!EXPR_OPS.has(op)) return { ok: false, reason: '허용되지 않은 기호입니다' };
        ops.push(op);
        i += 1;
        if (i >= side.length) return { ok: false, reason: '기호로 끝날 수 없습니다' };
      }
    } else {
      return { ok: false, reason: '기호가 연속되거나 맨 앞에 올 수 없습니다' };
    }
  }
  if (nums.length !== ops.length + 1) {
    return { ok: false, reason: '수식 형식이 올바르지 않습니다' };
  }

  // 1) 제곱(^) — 우결합 (오른쪽부터)
  for (let k = ops.length - 1; k >= 0; k -= 1) {
    if (ops[k] === '^') {
      const base = nums[k];
      const exp = nums[k + 1];
      if (base.d !== 1n || exp.d !== 1n) return { ok: false, reason: '지수 계산이 유효하지 않습니다' };
      const p = powBigLimited(base.n, exp.n);
      if (p === null) return { ok: false, reason: '제곱 값이 너무 큽니다' };
      nums.splice(k, 2, { n: p, d: 1n });
      ops.splice(k, 1);
    }
  }

  // 2) 곱셈(×) · 나눗셈(÷) — 좌결합 (왼쪽부터)
  let k = 0;
  while (k < ops.length) {
    if (ops[k] === '×' || ops[k] === '÷') {
      const a = nums[k];
      const b = nums[k + 1];
      let next = null;
      if (ops[k] === '×') {
        next = normFrac(a.n * b.n, a.d * b.d);
      } else {
        if (b.n === 0n) return { ok: false, reason: '0으로 나눌 수 없습니다' };
        next = normFrac(a.n * b.d, a.d * b.n);
      }
      if (!next) return { ok: false, reason: '계산 오류' };
      nums.splice(k, 2, next);
      ops.splice(k, 1);
    } else {
      k += 1;
    }
  }

  // 3) 덧셈(+) · 뺄셈(-) — 좌결합 (왼쪽부터)
  let cur = nums[0];
  for (let m = 0; m < ops.length; m += 1) {
    const b = nums[m + 1];
    if (ops[m] === '+') {
      cur = normFrac(cur.n * b.d + b.n * cur.d, cur.d * b.d);
    } else {
      cur = normFrac(cur.n * b.d - b.n * cur.d, cur.d * b.d);
    }
  }
  return { ok: true, value: cur };
}

/**
 * 9칸 정답 수식 검증
 * 반환: { ok, reason, summary?, value? }
 */
export function validateEquation(raw) {
  const s = String(raw || '').split('').map(normalizeFormulaChar).join('');
  if (s.length !== LEN) {
    return { ok: false, reason: `${LEN}칸을 모두 채워 주세요 (${s.length}/${LEN})` };
  }
  for (let i = 0; i < s.length; i += 1) {
    if (!VALID_CHARS.has(s[i])) return { ok: false, reason: '허용되지 않은 문자가 포함되어 있습니다' };
  }
  if (!s.includes('=')) {
    return { ok: false, reason: '등호(=)가 1개 이상 들어가야 합니다' };
  }
  const sides = s.split('=');
  const vals = [];
  for (let i = 0; i < sides.length; i += 1) {
    const ev = evalExpressionSide(sides[i]);
    if (!ev.ok) return ev;
    vals.push(ev.value);
  }
  const first = vals[0];
  const allEqual = vals.every((v) => v.n === first.n && v.d === first.d);
  const summary = vals.map(formatFrac).join(allEqual ? ' = ' : ' ≠ ');
  if (!allEqual) {
    return { ok: false, reason: `등식이 성립하지 않습니다 (${summary})`, summary };
  }
  return { ok: true, reason: `성립! (${summary})`, summary, value: first };
}

/**
 * 신호등 판정 (§7.3.1)
 * 1) 자리·글자 모두 맞은 칸을 먼저 green 확정
 * 2) 남은 칸은 왼쪽부터 정답 남은 문자 수만큼 yellow, 없으면 red
 */
export function evalTraffic(guessRaw, targetRaw) {
  const g = String(guessRaw || '').split('').map(normalizeFormulaChar);
  const t = String(targetRaw || '').split('').map(normalizeFormulaChar);
  const res = new Array(LEN).fill('red');
  const rem = Object.create(null);
  for (let i = 0; i < LEN; i += 1) {
    if (g[i] === t[i]) {
      res[i] = 'green';
    } else {
      rem[t[i]] = (rem[t[i]] || 0) + 1;
    }
  }
  for (let i = 0; i < LEN; i += 1) {
    if (res[i] === 'green') continue;
    const ch = g[i];
    if (rem[ch] > 0) {
      res[i] = 'yellow';
      rem[ch] -= 1;
    }
  }
  return res;
}

function isAllGreen(colors) {
  return Array.isArray(colors) && colors.length === LEN && colors.every((c) => c === 'green');
}

function trafficRank(colors) {
  let g = 0;
  let y = 0;
  for (let i = 0; i < colors.length; i += 1) {
    if (colors[i] === 'green') g += 1;
    else if (colors[i] === 'yellow') y += 1;
  }
  return { g, y, score: g * 10 + y };
}

/* ==========================================================================
   9칸 정답 수식 풀 생성기 + AI 추리 엔진
   ========================================================================== */
let cachedPool = null;

function buildEquationPool() {
  if (cachedPool) return cachedPool;
  const set = new Set();
  const add = (eq) => {
    if (eq.length === LEN && !set.has(eq) && validateEquation(eq).ok) set.add(eq);
  };

  // 엄선된 시그니처 수식 (거듭제곱 · 이중 등호 · 나눗셈 포함)
  const seeds = [
    '2^3+16=24', '2^4+19=35', '2^5-13=19', '2^6-15=49', '3^2+28=37', '3^3+18=45',
    '3^4-27=54', '4^2+39=55', '5^2+47=72', '6^2-17=19', '7^2-24=25', '8^2-37=27',
    '9^2-45=36', '2^3×12=96', '3^2×11=99', '2^4×5=80', '2^3^2=512', '2^8÷4=64',
    '3^4÷9=3^2', '4^3÷8=2^3', '2+3=5=1+4', '3+4=7=9-2', '6+2=8=4×2', '9-3=6=2×3',
    '8-5=3=9÷3', '2×4=8=5+3', '64÷8+5=13', '72÷9+8=16', '81÷9+7=16', '96÷8-5=7',
    '84÷7+9=21', '56÷7×4=32', '48÷6×9=72', '90÷5-7=11', '75÷5+8=23', '63÷9×7=49',
    '12+34=46', '15+27=42', '28+36=64', '47+38=85', '56+39=95', '128-49=79',
    '145-68=77', '104-37=67', '132-58=74', '16×7=112', '18×6=108', '24×5=120',
    '19×8=152', '27×4=108', '36×3=108', '45×3=135', '12×9=108', '14×8=112',
    '12+9×4=48', '15+8×7=71', '24+7×6=66', '35-4×6=11', '82-7×9=19', '95-8×9=23',
    '14+9=30-7', '18+6=31-7', '27-9=12+6', '34-8=19+7', '42-6=29+7', '13+8=27-6',
    '9×8-17=55', '7×9-26=37', '8×6+19=67', '9×7+18=81', '6×8-19=29', '5×9+28=73',
  ];
  seeds.forEach(add);

  // 체계적 9칸 수식 확장 생성 (약 650개)
  for (let a = 12; a <= 95; a += 3) {
    for (let b = 13; b <= 94; b += 7) {
      const s = a + b;
      if (s >= 100 && s <= 199) add(`${a}+${b}=${s}`);
      const d = a + 80 - b;
      if (a + 80 >= 100 && d >= 10 && d <= 99) add(`${a + 80}-${b}=${d}`);
    }
  }
  for (let a = 2; a <= 9; a += 1) {
    for (let b = 2; b <= 9; b += 1) {
      for (let c = 10; c <= 55; c += 5) {
        const v1 = a * b + c;
        if (v1 >= 10 && v1 <= 99) add(`${a}×${b}+${c}=${v1}`);
        const v2 = a * b + c;
        if (v2 >= 10 && v2 <= 99) add(`${c}+${a}×${b}=${v2}`);
        const v3 = a * b - c;
        if (v3 >= 10 && v3 <= 99) add(`${a}×${b}-${c}=${v3}`);
      }
      const prod = a * b;
      for (let c = 10; c <= 99; c += 9) {
        if (c > prod && c - prod >= 10) add(`${c}-${a}×${b}=${c - prod}`);
      }
    }
  }
  for (let d = 2; d <= 9; d += 1) {
    for (let q = 2; q <= 15; q += 1) {
      const a = d * q;
      if (a >= 10 && a <= 99) {
        for (let c = 2; c <= 9; c += 1) {
          if (q + c >= 10) add(`${a}÷${d}+${c}=${q + c}`);
          if (q - c >= 10) add(`${a}÷${d}-${c}=${q - c}`);
          if (q * c >= 10 && q * c <= 99) add(`${a}÷${d}×${c}=${q * c}`);
        }
      }
    }
  }
  for (let base = 2; base <= 9; base += 1) {
    for (let exp = 2; exp <= 5; exp += 1) {
      const p = Math.pow(base, exp);
      if (p > 999) continue;
      for (let c = 10; c <= 60; c += 4) {
        if (p + c >= 10 && p + c <= 99) add(`${base}^${exp}+${c}=${p + c}`);
        if (p - c >= 10 && p - c <= 99) add(`${base}^${exp}-${c}=${p - c}`);
      }
    }
  }
  for (let a = 1; a <= 9; a += 1) {
    for (let b = 1; b <= 9; b += 1) {
      const v = a + b;
      if (v <= 9) {
        for (let c = 1; c <= 9; c += 1) {
          const d = v - c;
          if (d >= 1 && d <= 9 && c !== a) add(`${a}+${b}=${v}=${c}+${d}`);
        }
      }
    }
  }

  cachedPool = Array.from(set);
  return cachedPool;
}

export function generateSecretEquation(personaId = 'cautious') {
  const pool = buildEquationPool();
  if (personaId === 'bluffer') {
    const tricky = pool.filter((e) => e.includes('^') || e.split('=').length > 2 || e.includes('÷'));
    if (tricky.length) return tricky[Math.floor(Math.random() * tricky.length)];
  } else if (personaId === 'aggressive') {
    const punchy = pool.filter((e) => e.includes('×') || e.includes('^'));
    if (punchy.length) return punchy[Math.floor(Math.random() * punchy.length)];
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

function matchesAllHistory(cand, history) {
  for (let i = 0; i < history.length; i += 1) {
    const fb = evalTraffic(history[i].eq, cand);
    const exp = history[i].colors;
    for (let k = 0; k < LEN; k += 1) {
      if (fb[k] !== exp[k]) return false;
    }
  }
  return true;
}

function analyzeConstraints(history) {
  const fixed = new Array(LEN).fill(null);
  const bannedAt = Array.from({ length: LEN }, () => new Set());
  const minCount = Object.create(null);
  const maxCount = Object.create(null);
  const triedChars = new Set();

  for (const row of history) {
    const eq = row.eq;
    const cols = row.colors;
    const gyCount = Object.create(null);
    const hasRed = Object.create(null);

    for (let i = 0; i < LEN; i += 1) {
      const ch = eq[i];
      triedChars.add(ch);
      if (cols[i] === 'green') {
        fixed[i] = ch;
        gyCount[ch] = (gyCount[ch] || 0) + 1;
      } else if (cols[i] === 'yellow') {
        bannedAt[i].add(ch);
        gyCount[ch] = (gyCount[ch] || 0) + 1;
      } else {
        bannedAt[i].add(ch);
        hasRed[ch] = true;
      }
    }
    for (const ch of Object.keys(gyCount)) {
      minCount[ch] = Math.max(minCount[ch] || 0, gyCount[ch]);
    }
    for (const ch of Object.keys(hasRed)) {
      const cap = gyCount[ch] || 0;
      maxCount[ch] = maxCount[ch] == null ? cap : Math.min(maxCount[ch], cap);
      if (cap === 0) {
        for (let i = 0; i < LEN; i += 1) bannedAt[i].add(ch);
      }
    }
  }
  return { fixed, bannedAt, minCount, maxCount, triedChars };
}

/**
 * 제약 조건을 만족하는 9칸 수식을 빠르게 백트래킹 탐색 (풀이 후보에 없을 때 폴백)
 */
function synthesizeEquation(history, budget = 4500) {
  const { fixed, bannedAt, minCount, maxCount } = analyzeConstraints(history);
  const allowedChars = [...DIGITS, ...OPS].filter((c) => maxCount[c] !== 0);
  const reqTotal = Object.values(minCount).reduce((a, b) => a + b, 0);
  if (reqTotal > LEN) return null;

  const cur = fixed.slice();
  const used = Object.create(null);
  for (let i = 0; i < LEN; i += 1) {
    if (cur[i]) used[cur[i]] = (used[cur[i]] || 0) + 1;
  }

  let steps = 0;
  let found = null;

  function dfs(pos) {
    if (found || steps >= budget) return;
    steps += 1;
    if (pos === LEN) {
      const eq = cur.join('');
      if (validateEquation(eq).ok && matchesAllHistory(eq, history)) {
        found = eq;
      }
      return;
    }
    if (fixed[pos]) {
      dfs(pos + 1);
      return;
    }
    const prev = pos > 0 ? cur[pos - 1] : null;
    const prevIsOp = prev !== null && OPS.includes(prev);

    // 남은 필수 문자 우선 정렬
    const cands = allowedChars.filter((ch) => {
      if (bannedAt[pos].has(ch)) return false;
      if (maxCount[ch] != null && (used[ch] || 0) >= maxCount[ch]) return false;
      const isOp = OPS.includes(ch);
      if (isOp && (pos === 0 || pos === LEN - 1 || prevIsOp)) return false;
      if (pos > 0 && prev === '0' && !isOp) {
        // 선행 0 방지: 직전이 단독 0인 자리(앞이 없거나 연산자)면 숫자 불가
        if (pos === 1 || OPS.includes(cur[pos - 2])) return false;
      }
      return true;
    });

    // 아직 부족한 필수 문자를 앞으로 배치
    cands.sort((a, b) => {
      const needA = (minCount[a] || 0) - (used[a] || 0);
      const needB = (minCount[b] || 0) - (used[b] || 0);
      if (needA !== needB) return needB - needA;
      return Math.random() - 0.5;
    });

    // 남은 빈 칸으로 필수 문자들을 다 채울 수 있는지 가지치기
    let remSlots = 0;
    for (let j = pos; j < LEN; j += 1) if (!fixed[j]) remSlots += 1;
    let remNeed = 0;
    for (const ch of Object.keys(minCount)) {
      const d = (minCount[ch] || 0) - (used[ch] || 0);
      if (d > 0) remNeed += d;
    }
    if (remNeed > remSlots) return;

    for (let i = 0; i < cands.length; i += 1) {
      const ch = cands[i];
      cur[pos] = ch;
      used[ch] = (used[ch] || 0) + 1;
      dfs(pos + 1);
      used[ch] -= 1;
      cur[pos] = null;
      if (found || steps >= budget) return;
    }
  }

  dfs(0);
  return found;
}

function buildInfoProbe(history) {
  const { fixed, bannedAt, minCount, maxCount, triedChars } = analyzeConstraints(history);
  const untried = [...DIGITS, ...OPS].filter((c) => !triedChars.has(c));
  if (untried.length >= 4) {
    const arr = untried.slice(0, LEN);
    // 아직 확정 안 된 노랑 문자를 섞어 위치 정보도 함께 얻음
    const yellows = Object.keys(minCount).filter((c) => {
      let gc = 0;
      for (let i = 0; i < LEN; i += 1) if (fixed[i] === c) gc += 1;
      return gc < minCount[c];
    });
    while (arr.length < LEN) {
      const pick = yellows[arr.length % Math.max(1, yellows.length)] || DIGITS[arr.length % 10];
      arr.push(pick);
    }
    return arr.slice(0, LEN).join('');
  }
  // 자리 확정용 프로브: 이미 찾은 문자들을 bannedAt 피해서 배치
  const out = fixed.slice();
  const bag = [];
  for (const ch of Object.keys(minCount)) {
    let gc = 0;
    for (let i = 0; i < LEN; i += 1) if (fixed[i] === ch) gc += 1;
    for (let k = gc; k < minCount[ch]; k += 1) bag.push(ch);
  }
  const fallbackPool = [...DIGITS, ...OPS].filter((c) => maxCount[c] !== 0);
  for (let i = 0; i < LEN; i += 1) {
    if (out[i]) continue;
    const idx = bag.findIndex((c) => !bannedAt[i].has(c));
    if (idx >= 0) {
      out[i] = bag.splice(idx, 1)[0];
    } else {
      const alt = fallbackPool.find((c) => !bannedAt[i].has(c)) || DIGITS[i];
      out[i] = alt;
    }
  }
  return out.join('');
}

function chooseAiGuess(history, personaId, round) {
  const pool = buildEquationPool();
  // 1라운드: 고정보 프로브 (제출 수식은 틀려도 된다는 §7.3.1 룰 활용!)
  if (history.length === 0) {
    if (personaId === 'cautious') return '12+34×5=6';
    if (personaId === 'bluffer') return '2^3+45=67';
    return '12×3-4=56';
  }
  // 신중형은 2라운드에도 미탐색 문자 7~9개를 한 번에 프로브
  if (history.length === 1 && personaId === 'cautious') {
    return '78÷90-^=1';
  }

  // 풀에서 조건 100% 일치 후보 탐색
  const matched = pool.filter((eq) => matchesAllHistory(eq, history));
  if (matched.length === 1) return matched[0];
  if (matched.length > 1) {
    // 블러핑형은 가끔 정보 프로브로 흔듦
    if (personaId === 'bluffer' && round <= 3 && Math.random() < 0.3) {
      return buildInfoProbe(history);
    }
    return matched[Math.floor(Math.random() * matched.length)];
  }

  // 풀에 없으면 백트래킹으로 실시간 합성
  const synth = synthesizeEquation(history, round >= 4 ? 7000 : 3500);
  if (synth) return synth;

  // 아직 정보 부족이면 정보 프로브
  return buildInfoProbe(history);
}

/* ==========================================================================
   키패드 누적 신호등 상태 계산 (green > yellow > red)
   ========================================================================== */
function keypadStates(history) {
  const rank = { red: 1, yellow: 2, green: 3 };
  const map = Object.create(null);
  for (const row of history || []) {
    for (let i = 0; i < LEN; i += 1) {
      const ch = row.eq[i];
      const st = row.colors[i];
      if (!map[ch] || rank[st] > rank[map[ch]]) map[ch] = st;
    }
  }
  return map;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountFormula(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('formula');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    overtime: 0,
    round: 1,
    phase: 'secret', // 'secret' | 'guess'
    viewer: 'A',
    secrets: { A: '', B: '' },
    history: { A: [], B: [] }, // [{ round, eq, colors }]
    pending: { A: null, B: null },
    oppColors: [], // 게스트 전용: 상대 라운드별 신호등 색 배열
    oppSecretSet: false,
    oppPending: false,
    draft: new Array(LEN).fill(''),
    cursor: 0,
    lastNotice: '',
    finalWinner: null,
    score: { A: 0, B: 0 },
    thinking: false,
    busy: false,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);

  function wait(ms) {
    return new Promise((res) => {
      const t = window.setTimeout(() => { if (!dead) res(); }, ms);
      timers.add(t);
    });
  }
  function clearTimers() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  }

  function resetDraft(str = '') {
    const arr = new Array(LEN).fill('');
    for (let i = 0; i < Math.min(LEN, str.length); i += 1) arr[i] = str[i];
    S.draft = arr;
    S.cursor = Math.min(LEN - 1, str.length);
  }

  /* ---------- 제한시간 ---------- */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function canActNow(p) {
    if (S.screen !== 'play' || S.thinking || S.busy) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.phase === 'secret') return !S.secrets[p];
    if (S.phase === 'guess') return !S.pending[p];
    return false;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return canActNow(S.viewer);
  }

  function syncTimer() {
    if (dead || timer.paused) return;
    if (needsHumanNow()) {
      if (!timer.running) timer.start(S.timerSec);
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
    if (S.thinking) return '상대 사고 중';
    if (S.phase === 'secret') return '정답 수식 제출';
    if (S.phase === 'guess') return `R${S.round} 수식 추리`;
    return '대기';
  }

  function timerHTML() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return '';
    return `<div class="turn-timer" data-tt>
      <span class="tt-ico" aria-hidden="true">⏱</span>
      <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
      <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
      <span class="tt-cap">${esc(timerCap())}</span>
    </div>`;
  }

  function paintTimer() {
    if (dead) return;
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const active = snap.running || snap.paused;
    const totalMs = snap.total || S.timerSec * 1000;
    const left = active ? snap.left : totalMs;
    const pct = active ? Math.max(0, Math.min(1, left / (totalMs || 1))) : 1;
    host.classList.toggle('is-idle', !active);
    host.classList.toggle('danger', active && left <= 5000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTimeout() {
    if (dead) return;
    const p = S.viewer;
    if (!canActNow(p)) return;
    if (S.phase === 'secret') {
      const autoEq = generateSecretEquation('cautious');
      toast('시간 초과 · 추천 정답 수식 자동 제출', 2200);
      submitSecret(p, autoEq);
      return;
    }
    if (S.phase === 'guess') {
      const filled = S.draft.map((c, idx) => c || DIGITS[(idx + S.round) % 10]).join('');
      toast('시간 초과 · 현재 수식 자동 제출', 2200);
      submitGuess(p, filled);
    }
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     매치 생명주기
     ====================================================================== */
  function startRoundBlock(keepOvertime = false) {
    clearTimers();
    timer.stop();
    if (!keepOvertime) S.overtime = 0;
    S.round = 1;
    S.phase = 'secret';
    S.viewer = online ? seat : 'A';
    S.secrets = { A: '', B: '' };
    S.history = { A: [], B: [] };
    S.pending = { A: null, B: null };
    S.oppColors = [];
    S.oppSecretSet = false;
    S.oppPending = false;
    S.thinking = false;
    S.busy = false;
    resetDraft('');
    if (S.mode === 'ai') {
      S.secrets.B = generateSecretEquation(S.persona);
    }
  }

  function newMatch() {
    const st = loadState();
    if (online) {
      S.names = { A: room.meta.hostName || '호스트', B: room.meta.guestName || '게스트' };
      resetOnlineRecord(S);
    } else if (S.mode === 'ai') {
      S.names = { A: st.players.me || '나', B: `AI · ${persona().name}` };
    } else {
      S.names = { A: st.players.p1 || '플레이어 1', B: st.players.p2 || '플레이어 2' };
    }
    S.screen = 'play';
    S.finalWinner = null;
    S.score = { A: 0, B: 0 };
    S.lastNotice = '9칸 정답 수식을 만들어 비공개 제출하세요.';
    startRoundBlock(false);
    paint();
  }

  async function submitSecret(p, rawEq) {
    if (dead || S.phase !== 'secret' || S.secrets[p]) return;
    const eq = String(rawEq || '').split('').map(normalizeFormulaChar).join('');
    const check = validateEquation(eq);
    if (!check.ok) {
      sfx.tap();
      toast(check.reason, 2200);
      return;
    }

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.secrets.B = eq;
      const seq = actSync.nextSeq();
      sfx.place();
      paint();
      sendAction({ t: 'secret', eq, seq });
      return;
    }

    S.secrets[p] = eq;
    sfx.place();
    resetDraft('');

    if (S.mode === 'local' && p === 'A' && !S.secrets.B) {
      timer.stop();
      S.viewer = 'B';
      await showCurtain({
        name: nameOf('B'),
        tag: 'SECRET EQUATION',
        text: `<b>${esc(nameOf('A'))}</b>님이 정답 수식을 제출했습니다.<br>화면을 넘겨 <b>${esc(nameOf('B'))}</b>님의 9칸 정답 수식을 입력하세요.`,
      });
      if (dead) return;
      paint();
      return;
    }

    if (S.secrets.A && S.secrets.B) {
      S.phase = 'guess';
      S.round = 1;
      S.lastNotice = '양쪽 정답 수식 제출 완료! 이제 상대의 수식을 추리하세요.';
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = 'A';
        await showCurtain({
          name: nameOf('A'),
          tag: 'ROUND 1',
          text: `두 사람 모두 정답 수식을 확정했습니다.<br><b>${esc(nameOf('A'))}</b>님부터 1라운드 추측 수식을 입력하세요.`,
        });
        if (dead) return;
      }
      sfx.point();
      paint();
      return;
    }

    // 온라인 호스트가 먼저 제출 → 게스트 대기
    S.lastNotice = `${nameOf('B')}님의 정답 수식을 기다리는 중…`;
    paint();
  }

  async function submitGuess(p, rawEq) {
    if (dead || S.phase !== 'guess' || S.pending[p]) return;
    const eq = String(rawEq || '').split('').map(normalizeFormulaChar).join('');
    if (eq.length !== LEN || eq.split('').some((c) => !VALID_CHARS.has(c))) {
      sfx.tap();
      toast(`${LEN}칸을 모두 채워 주세요 (계산이 틀려도 제출 가능)`, 2000);
      return;
    }

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.pending.B = eq;
      const seq = actSync.nextSeq();
      sfx.place();
      paint();
      sendAction({ t: 'guess', eq, seq });
      return;
    }

    S.pending[p] = eq;
    sfx.place();
    resetDraft('');

    if (S.mode === 'ai' && p === 'A') {
      timer.stop();
      S.thinking = true;
      paint();
      await wait(620 + Math.random() * 480);
      if (dead) return;
      S.thinking = false;
      S.pending.B = chooseAiGuess(S.history.B, S.persona, S.round);
      await resolveRound();
      return;
    }

    if (S.mode === 'local' && p === 'A' && !S.pending.B) {
      timer.stop();
      S.viewer = 'B';
      await showCurtain({
        name: nameOf('B'),
        tag: `ROUND ${S.round}`,
        text: `<b>${esc(nameOf('A'))}</b>님이 R${S.round} 수식을 제출했습니다.<br>화면을 넘겨 <b>${esc(nameOf('B'))}</b>님의 추측을 입력하세요.`,
      });
      if (dead) return;
      paint();
      return;
    }

    if (S.pending.A && S.pending.B) {
      await resolveRound();
      return;
    }

    S.lastNotice = `${nameOf('B')}님의 R${S.round} 추측을 기다리는 중…`;
    paint();
  }

  async function resolveRound() {
    if (dead || !S.pending.A || !S.pending.B) return;
    const gA = S.pending.A;
    const gB = S.pending.B;
    const cA = evalTraffic(gA, S.secrets.B);
    const cB = evalTraffic(gB, S.secrets.A);

    S.history.A.push({ round: S.round, eq: gA, colors: cA });
    S.history.B.push({ round: S.round, eq: gB, colors: cB });
    S.pending = { A: null, B: null };

    const winA = isAllGreen(cA);
    const winB = isAllGreen(cB);

    if (winA && !winB) {
      finishMatch('A', `R${S.round}에서 ${nameOf('A')}님이 9칸 모두 초록을 달성했습니다!`);
      return;
    }
    if (winB && !winA) {
      finishMatch('B', `R${S.round}에서 ${nameOf('B')}님이 9칸 모두 초록을 달성했습니다!`);
      return;
    }
    if (winA && winB) {
      if (S.overtime >= MAX_OVERTIME) {
        finishMatch('draw', `${MAX_OVERTIME}연장까지 동시 정답으로 무승부!`);
        return;
      }
      S.overtime += 1;
      S.lastNotice = `⚡ 양쪽 모두 R${S.round} 동시 정답! 연장 ${S.overtime}차전 — 새 정답 수식을 제출하세요.`;
      sfx.draw();
      toast(`⚡ 동시 정답! 연장 ${S.overtime}차전 재경기`, 2400);
      startRoundBlock(true);
      if (S.mode === 'local') {
        await showCurtain({
          name: nameOf('A'),
          tag: `OVERTIME ${S.overtime}`,
          text: `두 사람 모두 같은 차례에 정답을 맞혔습니다!<br>연장 ${S.overtime}차전: <b>${esc(nameOf('A'))}</b>님부터 새 정답 수식을 제출하세요.`,
        });
        if (dead) return;
      }
      paint();
      return;
    }

    if (S.round >= MAX_ROUNDS) {
      const bestOf = (hist) => hist.reduce((best, r) => {
        const rk = trafficRank(r.colors);
        return rk.score > best.score ? rk : best;
      }, { g: 0, y: 0, score: 0 });
      const bA = bestOf(S.history.A);
      const bB = bestOf(S.history.B);
      const w = bA.g !== bB.g ? (bA.g > bB.g ? 'A' : 'B') : (bA.y !== bB.y ? (bA.y > bB.y ? 'A' : 'B') : 'draw');
      finishMatch(w, `${MAX_ROUNDS}라운드 종료 — 최고 신호등 기록 판정 (A ${bA.g}초록 ${bA.y}노랑 · B ${bB.g}초록 ${bB.y}노랑)`);
      return;
    }

    S.round += 1;
    const rA = trafficRank(cA);
    const rB = trafficRank(cB);
    S.lastNotice = `R${S.round - 1} 판정 완료 · ${nameOf('A')} ${rA.g}초록 ${rA.y}노랑 / ${nameOf('B')} ${rB.g}초록 ${rB.y}노랑`;
    sfx.flip();

    if (S.mode === 'local') {
      timer.stop();
      S.viewer = 'A';
      await showCurtain({
        name: nameOf('A'),
        tag: `ROUND ${S.round}`,
        text: `R${S.round - 1} 신호등이 판정되었습니다.<br>화면을 넘겨 <b>${esc(nameOf('A'))}</b>님의 결과를 확인하고 R${S.round}을 진행하세요.`,
      });
      if (dead) return;
    }
    paint();
  }

  function finishMatch(w, reason) {
    if (S.screen === 'result') return;
    const bestG = (hist) => hist.reduce((m, r) => Math.max(m, trafficRank(r.colors).g), 0);
    S.score = { A: bestG(S.history.A), B: bestG(S.history.B) };
    S.finalWinner = w;
    S.lastNotice = reason;
    S.screen = 'result';
    clearTimers();
    timer.stop();

    const meta = {
      persona: S.persona,
      personaName: persona().name,
      rounds: S.round,
      overtime: S.overtime,
      secrets: { ...S.secrets },
    };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'formula',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { rounds: S.round, overtime: S.overtime, secrets: { ...S.secrets } },
      });
    } else {
      addMatch({
        gameId: 'formula',
        mode: S.mode,
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        meta,
      });
    }
    if (w === 'A' || (S.mode === 'local' && w !== 'draw')) sfx.win();
    else if (w === 'draw') sfx.draw();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     온라인 마스킹 스냅샷 (상대 비밀 수식·추측 글자 절대 전송 금지)
     ====================================================================== */
  function guestSnapshot() {
    const reveal = S.screen === 'result';
    return {
      gameId: 'formula',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      overtime: S.overtime,
      round: S.round,
      phase: S.phase,
      names: { ...S.names },
      mySecret: S.secrets.B,
      oppSecretSet: !!S.secrets.A,
      myHistory: S.history.B.slice(),
      oppColors: S.history.A.map((r) => ({ round: r.round, colors: r.colors })),
      myPending: !!S.pending.B,
      oppPending: !!S.pending.A,
      lastNotice: S.lastNotice,
      reveal,
      secrets: reveal ? { ...S.secrets } : null,
      allHistory: reveal ? { A: S.history.A.slice(), B: S.history.B.slice() } : null,
      score: reveal ? { ...S.score } : null,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      busy: !!S.busy,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'formula') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const prevPhase = S.phase;
    const prevRound = S.round;
    const prevOt = S.overtime;

    S.screen = snap.screen;
    S.overtime = snap.overtime || 0;
    S.round = snap.round || 1;
    S.phase = snap.phase || 'secret';
    S.names = snap.names || S.names;
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    S.secrets = snap.reveal && snap.secrets ? { ...snap.secrets } : { A: '', B: snap.mySecret || '' };
    S.history = snap.reveal && snap.allHistory
      ? { A: snap.allHistory.A || [], B: snap.allHistory.B || [] }
      : { A: [], B: snap.myHistory || [] };
    S.oppColors = snap.oppColors || [];
    S.oppSecretSet = !!snap.oppSecretSet;
    S.pending = { A: snap.oppPending ? 'LOCKED' : null, B: snap.myPending ? 'LOCKED' : null };
    S.oppPending = !!snap.oppPending;
    S.lastNotice = snap.lastNotice || '';
    S.finalWinner = snap.finalWinner || null;
    S.score = snap.score || S.score;
    S.timerSec = snap.timerSec || 0;
    S.busy = !!snap.busy;
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 제출할 수 없습니다 — 화면이 갱신되었습니다', 2200);
    }

    if (prevPhase !== S.phase || prevRound !== S.round || prevOt !== S.overtime) {
      resetDraft('');
    }
    if (snap.screen === 'play' && snap.phase === 'secret' && !snap.mySecret) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'formula',
        winner: snap.finalWinner,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: S.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    paint();
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  function paint() {
    if (dead) return;
    if (S.screen === 'wait') {
      renderConnecting(root, `${nameOf('A')}님과 연결 중`, '경기가 시작되면 화면이 바뀝니다');
      return;
    }
    if (S.screen === 'setup') renderSetup();
    else if (S.screen === 'result') renderResult();
    else renderGame();
    syncTimer();
    paintTimer();
    if (online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">FORMULA TRAFFIC</div>
        <h1>수식 신호등${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 ---------- */
  function setupRows() {
    const st = loadState();
    const rows = [
      { k: '대전 방식', v: S.mode === 'ai' ? `AI 대전 · ${persona().name}` : `돌려쓰기 (${st.players.p1} vs ${st.players.p2})` },
      { k: '매 턴 제한시간', v: S.timerSec > 0 ? `${S.timerSec}초` : '무제한' },
      { k: '규칙', v: '9칸 정답 수식 · 초록/노랑/빨강 신호등' },
    ];
    return rows.map((r) => `<div class="ms-row"><span>${r.k}</span><b>${esc(r.v)}</b></div>`).join('');
  }

  function renderSetup() {
    shell(`
      ${head('경기 설정')}
      <section class="setup">
        <div class="setup-intro">
          <div class="k">9-SLOT EQUATION DEDUCTION</div>
          <h2>상대의 9칸 수식을 신호등으로 해독하라</h2>
          <p>각자 성립하는 <b>9칸 정답 수식</b>을 숨긴 뒤, 매 차례 9칸 수식을 던져 <b>초록 · 노랑 · 빨강</b> 신호등으로 상대의 수식을 먼저 맞히면 승리합니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-head"><span>경기 설정</span><em>변경 ›</em></div>
          <div class="ms-rows">${setupRows()}</div>
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </section>
    `);
  }

  function openOptions() {
    const api = openModal({
      kicker: 'MATCH OPTIONS',
      title: '경기 설정',
      body: `<div id="ft-opt-body"></div>`,
      foot: `<button class="btn btn-gold btn-block" data-act="done" type="button">적용</button>`,
    });
    setupApi = api;
    const host = api.body.querySelector('#ft-opt-body');

    function draw() {
      host.innerHTML = `
        <div class="opt-group">
          <label>대전 방식</label>
          <div class="seg">
            <button type="button" data-omode="ai" class="is-active gold">AI 대전</button>
            <button type="button" data-omode="online" class="">온라인 방</button>
          </div>
        </div>
        ${S.mode === 'ai' ? `
          <div class="opt-group">
            <label>AI 성향</label>
            <div class="seg">
              ${PERSONAS.map((p) => `<button type="button" data-op="${p.id}" class="${S.persona === p.id ? 'is-active' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="opt-group">
          <label>매 턴 제한시간</label>
          <div class="seg">
            ${TIMER_OPTS.map((s) => `<button type="button" data-ot="${s}" class="${S.timerSec === s ? 'is-active' : ''}">${s === 0 ? '무제한' : `${s}초`}</button>`).join('')}
          </div>
        </div>
      `;
    }

    host.addEventListener('click', (e) => {
      const mBtn = e.target.closest('[data-omode]');
      if (mBtn) { sfx.tap(); if (mBtn.dataset.omode === 'online') { api.close(); ctx.go('#/online?game=formula'); return; } S.mode = 'ai'; draw(); return; }
      const pBtn = e.target.closest('[data-op]');
      if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.op; setPref('lastPersona', S.persona); draw(); return; }
      const tBtn = e.target.closest('[data-ot]');
      if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.ot) || 0; setMatchPrefs('formula', { timer: S.timerSec }); draw(); }
    });

    api.foot.querySelector('[data-act="done"]').addEventListener('click', () => {
      sfx.tap();
      api.close();
      setupApi = null;
      paint();
    });
    draw();
  }

  /* ---------- 플레이 화면 ---------- */
  function renderGame() {
    const me = S.viewer;
    const opp = other(me);
    const myHist = S.history[me] || [];
    const oppHistColors = online && !isHost
      ? S.oppColors
      : (S.history[opp] || []).map((r) => ({ round: r.round, colors: r.colors }));

    const myBest = myHist.reduce((m, r) => Math.max(m, trafficRank(r.colors).g), 0);
    const oppBest = oppHistColors.reduce((m, r) => Math.max(m, trafficRank(r.colors).g), 0);
    const draftStr = S.draft.join('');
    const filledCnt = S.draft.filter(Boolean).length;
    const secretEval = S.phase === 'secret' ? validateEquation(draftStr) : null;
    const waitingOpp = !canActNow(me);
    const keySt = S.phase === 'guess' ? keypadStates(myHist) : Object.create(null);

    const otTag = S.overtime > 0 ? ` · 연장 ${S.overtime}차` : '';
    const sub = S.phase === 'secret' ? `정답 수식 제출${otTag}` : `R${S.round}/${MAX_ROUNDS}${otTag}`;

    shell(`
      ${head(sub)}
      ${online ? onlineBanner(room) : ''}
      ${waitingOpp
        ? turnBannerHTML({ state: 'wait', label: '제출 완료', detail: '상대의 입력을 기다리는 중…' })
        : turnBannerHTML({ state: 'mine', label: S.phase === 'secret' ? '정답 수식 입력' : '내 차례 · 추리', detail: S.phase === 'secret' ? '9칸 정답 수식을 완성해 제출하세요' : '9칸 추측 수식을 입력해 제출하세요' })}
      ${timerHTML()}

      <div class="ft-top-hud">
        <div class="ft-player is-me">
          <span class="ft-pl-k">${esc(nameOf(me))} (나)</span>
          <b>${S.phase === 'secret' ? (S.secrets[me] ? '제출 완료 ✓' : '작성 중…') : `최고 ${myBest}/9 초록`}</b>
        </div>
        <div class="ft-round-pill">${S.phase === 'secret' ? 'SECRET' : `R${S.round}`}</div>
        <div class="ft-player is-opp">
          <span class="ft-pl-k">${esc(nameOf(opp))}</span>
          <b>${S.phase === 'secret'
            ? ((online && !isHost ? S.oppSecretSet : !!S.secrets[opp]) ? '제출 완료 ✓' : '작성 중…')
            : (S.thinking ? '추리 중…' : `최고 ${oppBest}/9 초록`)}</b>
        </div>
      </div>

      ${S.lastNotice ? `<div class="ft-notice">${esc(S.lastNotice)}</div>` : ''}

      ${S.phase === 'secret' ? `
        <section class="ft-secret-card">
          <div class="ft-sec-head">
            <span>내 9칸 정답 수식 (상대 비공개)</span>
            <button type="button" class="btn btn-ghost btn-sm" data-act="sample" ${waitingOpp ? 'disabled' : ''}>🎲 추천 수식</button>
          </div>
          <p class="ft-sec-tip">0~9와 <b>+ - × ÷ = ^</b>로 <b>실제 성립하는 9칸 등식</b>을 만드세요. 기호 연속·선행 0(예: 05)은 금지입니다.</p>
          <div class="ft-row ft-input-row">
            ${S.draft.map((ch, idx) => `
              <button type="button" class="ft-cell is-input ${idx === S.cursor ? 'is-cursor' : ''} ${ch ? 'is-filled' : ''}" data-pos="${idx}" aria-label="${idx + 1}번째 칸${ch ? ` (${esc(ch)})` : ' (비어 있음)'}" ${waitingOpp ? 'disabled' : ''}>${esc(ch)}</button>
            `).join('')}
          </div>
          <div class="ft-valid-bar ${secretEval && secretEval.ok ? 'is-ok' : (filledCnt === LEN ? 'is-err' : '')}">
            ${waitingOpp
              ? `내 정답 수식: <b>${esc(S.secrets[me])}</b> · 상대 제출 대기 중…`
              : esc(secretEval ? secretEval.reason : '')}
          </div>
        </section>
      ` : `
        <div class="ft-my-secret-bar">
          <span>내 비밀 수식</span>
          <b>${esc(S.secrets[me])}</b>
        </div>

        <section class="ft-board">
          <div class="ft-board-head">
            <span>내 추리 기록 (${myHist.length}회)</span>
            <span class="ft-legend"><i>🟢● 정답</i><i>🟡▲ 위치</i><i>🔴✕ 없음</i></span>
          </div>
          ${myHist.length === 0
            ? `<div class="ft-empty">아직 제출한 수식이 없습니다.<br>첫 턴에는 <b>계산이 틀려도</b> 다양한 숫자·기호로 정보를 탐색해 보세요!</div>`
            : `<div class="ft-hist-list">
                ${myHist.map((r) => `
                  <div class="ft-hist-row">
                    <span class="ft-rno">R${r.round}</span>
                    <div class="ft-row">
                      ${r.eq.split('').map((ch, i) => {
                        const c = r.colors[i];
                        const mk = c === 'green' ? '●' : (c === 'yellow' ? '▲' : '✕');
                        const ko = c === 'green' ? '정답' : (c === 'yellow' ? '위치 다름' : '없음');
                        return `<span class="ft-cell c-${c}" aria-label="${esc(ch)} ${ko}">${esc(ch)}<i class="ft-mark" aria-hidden="true">${mk}</i></span>`;
                      }).join('')}
                    </div>
                  </div>
                `).join('')}
              </div>`}
          ${oppHistColors.length ? `
            <div class="ft-opp-strip">
              <span>${esc(nameOf(opp))} 최근 신호등 (R${oppHistColors[oppHistColors.length - 1].round})</span>
              <div class="ft-opp-dots">
                ${oppHistColors[oppHistColors.length - 1].colors.map((c) => {
                  const mk = c === 'green' ? '●' : (c === 'yellow' ? '▲' : '✕');
                  const ko = c === 'green' ? '정답' : (c === 'yellow' ? '위치 다름' : '없음');
                  return `<i class="ft-dot c-${c}" aria-label="${ko}">${mk}</i>`;
                }).join('')}
              </div>
            </div>
          ` : ''}
        </section>

        <section class="ft-guess-box">
          <div class="ft-sec-head">
            <span>R${S.round} 추측 입력 (등호·성립 무관)</span>
            <span class="ft-cnt">${filledCnt}/${LEN}</span>
          </div>
          <div class="ft-row ft-input-row">
            ${S.draft.map((ch, idx) => `
              <button type="button" class="ft-cell is-input ${idx === S.cursor ? 'is-cursor' : ''} ${ch ? 'is-filled' : ''}" data-pos="${idx}" aria-label="${idx + 1}번째 칸${ch ? ` (${esc(ch)})` : ' (비어 있음)'}" ${waitingOpp ? 'disabled' : ''}>${esc(ch)}</button>
            `).join('')}
          </div>
        </section>
      `}

      <section class="ft-keypad ${waitingOpp ? 'is-disabled' : ''}">
        <div class="ft-kp-digits">
          ${DIGITS.map((d) => `<button type="button" class="ft-key ${keySt[d] ? `k-${keySt[d]}` : ''}" data-key="${d}" ${waitingOpp ? 'disabled' : ''}>${d}</button>`).join('')}
        </div>
        <div class="ft-kp-ops">
          ${OPS.map((o) => `<button type="button" class="ft-key is-op ${keySt[o] ? `k-${keySt[o]}` : ''}" data-key="${o}" ${waitingOpp ? 'disabled' : ''}>${o}</button>`).join('')}
          <button type="button" class="ft-key is-util" data-act="back-key" aria-label="지우기" ${waitingOpp ? 'disabled' : ''}>⌫</button>
          <button type="button" class="ft-key is-util" data-act="clear-key" ${waitingOpp ? 'disabled' : ''}>C</button>
        </div>
        <button type="button" class="btn btn-gold btn-block ft-submit-btn" data-act="submit"
          ${waitingOpp || (S.phase === 'secret' ? !(secretEval && secretEval.ok) : filledCnt !== LEN) ? 'disabled' : ''}>
          ${waitingOpp
            ? '상대 입력 대기 중…'
            : (S.phase === 'secret' ? '정답 수식 확정 · 제출' : `R${S.round} 추측 제출`)}
        </button>
      </section>
    `);
  }

  /* ---------- 결과 화면 ---------- */
  function renderResult() {
    const w = S.finalWinner;
    const isMeWin = online ? w === seat : (S.mode === 'ai' ? w === 'A' : w !== 'draw');
    const title = w === 'draw'
      ? '무승부'
      : (online || S.mode === 'ai')
        ? (isMeWin ? '승리!' : '패배')
        : `${nameOf(w)} 승리!`;

    shell(`
      ${head('경기 결과')}
      <section class="result-card ${w === 'draw' ? 'is-draw' : (isMeWin ? 'is-win' : 'is-lose')}">
        <div class="res-k">${S.overtime > 0 ? `연장 ${S.overtime}차전 · ` : ''}${S.round}라운드 결판</div>
        <h2 class="res-title">${esc(title)}</h2>
        <p class="res-sub">${esc(S.lastNotice)}</p>

        <div class="ft-reveal-box">
          <div class="ft-rev-item">
            <span>${esc(nameOf('A'))}의 정답 수식</span>
            <div class="ft-row">
              ${(S.secrets.A || '').split('').map((ch) => `<span class="ft-cell c-green">${esc(ch)}</span>`).join('')}
            </div>
            <small>${S.history.B.length}회 추리 · 최고 ${S.score.B}/9 초록</small>
          </div>
          <div class="ft-rev-item">
            <span>${esc(nameOf('B'))}의 정답 수식</span>
            <div class="ft-row">
              ${(S.secrets.B || '').split('').map((ch) => `<span class="ft-cell c-green">${esc(ch)}</span>`).join('')}
            </div>
            <small>${S.history.A.length}회 추리 · 최고 ${S.score.A}/9 초록</small>
          </div>
        </div>

        <div class="res-actions">
          ${online
            ? `<button class="btn btn-gold btn-block btn-lg" data-act="room" type="button">대기실로 돌아가기</button>`
            : `<button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 겨루기</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
               <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>`}
        </div>
      </section>
    `);
  }

  /* ======================================================================
     입력 처리 (터치 + 데스크톱 키보드)
     ====================================================================== */
  function insertChar(ch) {
    if (!canActNow(S.viewer)) return;
    const norm = normalizeFormulaChar(ch);
    if (!VALID_CHARS.has(norm)) return;
    sfx.tap();
    S.draft[S.cursor] = norm;
    // 다음 빈 칸 또는 다음 인덱스로 커서 이동
    const nextEmpty = S.draft.findIndex((c, idx) => idx > S.cursor && !c);
    if (nextEmpty >= 0) S.cursor = nextEmpty;
    else if (S.cursor < LEN - 1) S.cursor += 1;
    paint();
  }

  function backspaceChar() {
    if (!canActNow(S.viewer)) return;
    sfx.tap();
    if (S.draft[S.cursor]) {
      S.draft[S.cursor] = '';
    } else if (S.cursor > 0) {
      S.cursor -= 1;
      S.draft[S.cursor] = '';
    }
    paint();
  }

  function onKeyDown(e) {
    if (dead || S.screen !== 'play' || !canActNow(S.viewer)) return;
    if (document.querySelector('#layer .modal-back, #layer .curtain')) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;

    const k = normalizeFormulaChar(e.key);
    if (VALID_CHARS.has(k)) {
      e.preventDefault();
      insertChar(k);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      backspaceChar();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      S.cursor = Math.max(0, S.cursor - 1);
      paint();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      S.cursor = Math.min(LEN - 1, S.cursor + 1);
      paint();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const str = S.draft.join('');
      if (S.phase === 'secret') submitSecret(S.viewer, str);
      else if (S.phase === 'guess') submitGuess(S.viewer, str);
    }
  }
  window.addEventListener('keydown', onKeyDown);

  function onClick(e) {
    const posBtn = e.target.closest('[data-pos]');
    if (posBtn && canActNow(S.viewer)) {
      sfx.tap();
      S.cursor = Number(posBtn.dataset.pos) || 0;
      paint();
      return;
    }
    const keyBtn = e.target.closest('[data-key]');
    if (keyBtn) {
      insertChar(keyBtn.dataset.key);
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'back') {
      sfx.tap();
      if (online) backToRoom(ctx, room);
      else ctx.go('#/lobby');
      return;
    }
    if (act === 'rules') {
      sfx.tap();
      openRules('formula');
      return;
    }
    if (act === 'options') {
      sfx.tap();
      openOptions();
      return;
    }
    if (act === 'start' || act === 'rematch') {
      sfx.tap();
      newMatch();
      return;
    }
    if (act === 'setup') {
      sfx.tap();
      S.screen = 'setup';
      paint();
      return;
    }
    if (act === 'lobby') {
      sfx.tap();
      ctx.go('#/lobby');
      return;
    }
    if (act === 'room') {
      sfx.tap();
      backToRoom(ctx, room);
      return;
    }
    if (act === 'sample') {
      if (!canActNow(S.viewer) || S.phase !== 'secret') return;
      sfx.flip();
      resetDraft(generateSecretEquation('cautious'));
      paint();
      return;
    }
    if (act === 'back-key') {
      backspaceChar();
      return;
    }
    if (act === 'clear-key') {
      if (!canActNow(S.viewer)) return;
      sfx.tap();
      resetDraft('');
      paint();
      return;
    }
    if (act === 'submit') {
      const str = S.draft.join('');
      if (S.phase === 'secret') submitSecret(S.viewer, str);
      else if (S.phase === 'guess') submitGuess(S.viewer, str);
    }
  }
  root.addEventListener('click', onClick);

  /* ======================================================================
     온라인 리스너 연결
     ====================================================================== */
  const netUnsubs = [];
  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'secret') submitSecret('B', a.eq);
        else if (a.t === 'guess') submitGuess('B', a.eq);
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        else if (!a.seq) return;
        publishState(guestSnapshot());
        flushPublish();
      }));
      newMatch();
    } else {
      S.screen = 'wait';
      S.viewer = 'B';
      netUnsubs.push(room.onSnapshot(applySnapshot));
      paint();
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      netUnsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
      clearTimers();
      timer.destroy();
      root.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('ma:modal', onModalEvent);
      if (setupApi) { try { setupApi.close(); } catch { /* noop */ } }
    },
  };
}
