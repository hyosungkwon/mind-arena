/* ==========================================================================
   dev/botcheck.mjs — js/core/bot.js 결정론·난이도 격차 검증 (의존성 0)
   실행: node dev/botcheck.mjs
   ========================================================================== */

import {
  BOT_LEVELS,
  BOT_LEVEL_DEFAULT,
  botLevelById,
  botProfile,
  seededRng,
  botPick,
  botBest,
  botBluff,
} from '../js/core/bot.js';
import { GAMES } from '../js/data.js';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail });
}

/* 0. 카탈로그 67종 불변 확인 (erclinic 소유자 지정 예외 포함) */
check('GAMES.length === 67', GAMES.length === 67, `actual=${GAMES.length}`);

/* 1. 레벨 미지정·잘못된 값 → normal 기본값 & 표 값 검증 */
const defOk = BOT_LEVEL_DEFAULT === 'normal'
  && BOT_LEVELS.map((l) => l.id).join(',') === 'easy,normal,hard'
  && botLevelById(undefined).id === 'normal'
  && botLevelById(null).id === 'normal'
  && botLevelById('unknown').id === 'normal'
  && botLevelById('').id === 'normal';
const pEasy = botProfile('easy');
const pNorm = botProfile('normal');
const pHard = botProfile('hard');
const pInv = botProfile('not-a-level');
const tableOk = pEasy.noise === 0.45 && pEasy.mistakeRate === 0.28 && pEasy.exploreRate === 0.18 && pEasy.bluffBias === 0.15 && pEasy.delayMs === 520
  && pNorm.noise === 0.20 && pNorm.mistakeRate === 0.08 && pNorm.exploreRate === 0.06 && pNorm.bluffBias === 0 && pNorm.delayMs === 360
  && pHard.noise === 0.06 && pHard.mistakeRate === 0.01 && pHard.exploreRate === 0.01 && pHard.bluffBias === -0.12 && pHard.delayMs === 260
  && pInv.noise === pNorm.noise && pInv.mistakeRate === pNorm.mistakeRate;
check('잘못된 레벨→normal & 프로파일 표 일치', defOk && tableOk, `defOk=${defOk}, tableOk=${tableOk}`);

/* 2. 재현성: 같은 seed·같은 입력이면 같은 선택 3회 */
const sampleOpts = [
  { id: 'A', score: 100 },
  { id: 'B', score: 82 },
  { id: 'C', score: 65 },
  { id: 'D', score: 40 },
  { id: 'E', score: 15 },
];
const scoreFn = (o) => o.score;
let reproOk = true;
const reproRuns = [];
for (const seed of [42, 1337, 20261210]) {
  const run = () => {
    const rng = seededRng(seed);
    const seq = [];
    for (let i = 0; i < 20; i += 1) {
      const p = botPick(sampleOpts, scoreFn, { level: 'normal', persona: 'cautious', rng });
      const b = botBest(sampleOpts, scoreFn, { level: 'easy', persona: 'aggressive', rng });
      const f = botBluff({ level: 'normal', persona: 'bluffer', rng });
      seq.push(`${p.id}:${b.id}:${f ? 1 : 0}`);
    }
    return seq.join(',');
  };
  const r1 = run();
  const r2 = run();
  const r3 = run();
  if (!(r1 === r2 && r2 === r3)) reproOk = false;
  reproRuns.push(seed);
}
check('결정론 재현성 3회 (seed 3종×3회)', reproOk, `seeds=[${reproRuns.join(',')}]`);

/* 3. easy < normal < hard 더 나은 옵션 선택 비율 (1,000회 시뮬, 각 단계 격차 ≥ 5%p) */
const N_SIM = 1000;
const rates = {};
for (const lv of ['easy', 'normal', 'hard']) {
  const rng = seededRng(`tier-${lv}`);
  let bestCount = 0;
  for (let i = 0; i < N_SIM; i += 1) {
    const picked = botPick(sampleOpts, scoreFn, { level: lv, rng });
    if (picked.id === 'A') bestCount += 1;
  }
  rates[lv] = (bestCount / N_SIM) * 100;
}
const gapEN = rates.normal - rates.easy;
const gapNH = rates.hard - rates.normal;
const tierOk = rates.easy < rates.normal && rates.normal < rates.hard && gapEN >= 5 && gapNH >= 5;
check(
  '난이도 격차 easy < normal < hard (각 ≥5%p)',
  tierOk,
  `easy=${rates.easy.toFixed(1)}%, normal=${rates.normal.toFixed(1)}%(+${gapEN.toFixed(1)}%p), hard=${rates.hard.toFixed(1)}%(+${gapNH.toFixed(1)}%p)`,
);

/* 4. mistakeRate: easy 최선 아님 ≥ 20% · hard 최선 아님 ≤ 5% */
const wideOpts = [
  { id: 'BEST', score: 1000 },
  { id: 'OK1', score: 200 },
  { id: 'OK2', score: 150 },
  { id: 'OK3', score: 100 },
  { id: 'BAD', score: 10 },
];
const missRate = {};
for (const lv of ['easy', 'hard']) {
  const rng = seededRng(`mistake-${lv}`);
  let nonBest = 0;
  for (let i = 0; i < N_SIM; i += 1) {
    const picked = botPick(wideOpts, scoreFn, { level: lv, rng });
    if (picked.id !== 'BEST') nonBest += 1;
  }
  missRate[lv] = (nonBest / N_SIM) * 100;
}
const mistakeOk = missRate.easy >= 20 && missRate.hard <= 5;
check(
  'mistakeRate (easy≥20% · hard≤5%)',
  mistakeOk,
  `easyNonBest=${missRate.easy.toFixed(1)}%, hardNonBest=${missRate.hard.toFixed(1)}%`,
);

/* 5. botBluff: bluffer 성향이 cautious보다 블러핑 多 (각 2,000회) */
const N_BLUFF = 2000;
const bluffCounts = {};
for (const persona of ['cautious', 'bluffer']) {
  const rng = seededRng(`bluff-${persona}`);
  let cnt = 0;
  for (let i = 0; i < N_BLUFF; i += 1) {
    if (botBluff({ level: 'normal', persona, rng })) cnt += 1;
  }
  bluffCounts[persona] = (cnt / N_BLUFF) * 100;
}
const bluffOk = bluffCounts.bluffer > bluffCounts.cautious + 10;
check(
  'botBluff (bluffer > cautious, 각 2,000회)',
  bluffOk,
  `cautious=${bluffCounts.cautious.toFixed(1)}%, bluffer=${bluffCounts.bluffer.toFixed(1)}%`,
);

/* 결과 표 출력 */
const pad = (s, n) => String(s).padEnd(n, ' ');
console.log('--------------------------------------------------------------------------------');
console.log(`${pad('RESULT', 8)} | ${pad('CHECK', 42)} | DETAIL`);
console.log('--------------------------------------------------------------------------------');
for (const r of results) {
  console.log(`${pad(r.pass ? 'PASS' : 'FAIL', 8)} | ${pad(r.name, 42)} | ${r.detail}`);
}
console.log('--------------------------------------------------------------------------------');

const allPass = results.every((r) => r.pass);
console.log(allPass ? 'BOTCHECK PASS' : 'BOTCHECK FAIL');
process.exit(allPass ? 0 : 1);
