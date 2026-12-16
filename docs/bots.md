# 봇 난이도 (Phase 21-A · v7.26.0)

AI 봇의 실력을 **쉬움 / 보통 / 어려움** 3단계로 고를 수 있게 하는 공통 계층이다.
구현: [`js/core/bot.js`](../js/core/bot.js) · 검증: `node dev/botcheck.mjs` (마지막 줄 `BOTCHECK PASS`).

## 1. 난이도 정의

| level | 라벨 | noise | mistakeRate | exploreRate | bluffBias | delayMs | 설명 |
|---|---|---|---|---|---|---|---|
| `easy` | 🌱 쉬움 | 0.45 | 0.28 | 0.18 | +0.15 | 520 | 가끔 최선이 아닌 수를 둔다 |
| `normal` | ⚔️ 보통 | 0.20 | 0.08 | 0.06 | 0 | 360 | 기본 실력 (기본값 `BOT_LEVEL_DEFAULT`) |
| `hard` | 🔥 어려움 | 0.06 | 0.01 | 0.01 | −0.12 | 260 | 실수가 거의 없고 도박을 덜 한다 |

- **noise**: 후보 점수에 더하는 가우시안 잡음 비율(`|score|×noise×N(0,1)` + 평균 기준 오차).
- **mistakeRate**: 이 확률로 최선이 아닌 상위권(2~4위)을 고른다.
- **exploreRate**: 이 확률로 후보 전체에서 무작위로 고른다.
- **bluffBias**: `botBluff()`의 기본 확률에 더하는 값.
- 잘못된 값·미지정 레벨은 모두 `normal`로 처리한다(`botLevelById`).
- 모듈 안에서 `Math.random`을 직접 부르지 않는다 — `rng` 미주입 시에만 기본값으로 쓴다(`seededRng(seed)`로 재현 가능).

## 2. 성향 × 난이도

성향(`PERSONAS`)은 없애지 않고 위 값에 **배율·편향으로만** 얹는다(`botProfile(level, persona)`).

| 성향 | noise | mistakeRate | exploreRate | bluffBias | delayMs |
|---|---|---|---|---|---|
| 🧊 cautious(신중형) | ×0.80 | ×0.90 | ×0.70 | −0.10 | ×1.05 |
| 🔥 aggressive(공격형) | ×1.05 | ×1.00 | ×1.15 | +0.05 | ×0.90 |
| 🎭 bluffer(블러핑형) | ×1.15 | ×1.05 | ×1.25 | +0.20 | ×0.95 |

예) `hard + cautious` = 가장 정확하고 블러핑이 드문 봇 · `easy + bluffer` = 실수도 많고 허세도 많은 봇.

## 3. 적용 7종

| 게임 | id | 감싼 선택 지점 | 함수 |
|---|---|---|---|
| 그라데이션 | `gradation` | 선(lead)·후(follow) 통 선택 | `botPick` |
| 모노레일 | `monorail` | 후보 배치(1~3장) 최종 선택 | `botPick` |
| 엘리베이터 게임 | `elevator` | 호출 층 선택 | `botPick` |
| 의심 베팅 | `suspicionbet` | 베팅 액션 · 족보 선언 블러핑 | `botPick` · `botBluff` |
| 벽바둑 2 | `wallgo2` | 말 이동 + 벽 후보 최종 선택 | `botPick` |
| 컬러 링크 | `colorlink` | 돌 놓을 칸 선택 | `botPick` |
| 응급실 5분 대기조 | `erclinic` | 대기 환자 우선순위 배정(긴급도·골든타임·대기) | `botPick` · `seededRng` |

- 기존 점수·확률 계산은 그대로이고, **최종 선택만** 계층에 맡긴다(룰·점수·전적 형식 변경 없음).
- 시작 화면의 성향 버튼 줄 옆에 난이도 3버튼(`data-botlevel`). 선택은 `setPref('lastBotLevel')` + `setMatchPrefs(id, { botLevel })`로 저장되어 다음 판 기본값이 된다.

## 4. 미적용 60종

난이도 버튼·"준비 중" 표시를 **넣지 않았다**(빈 약속 금지). 기존 하드코딩 AI + 성향 3종 그대로다.

`blackwhite` · `blackwhite2` · `secretnumber` · `indianholdem` · `formula` · `memorymaze` · `doubleplan` · `mineforget` · `lovewins` · `indianpoker` ·
`twosidepoker` · `gyeolhap` · `samepicture` · `mathpuzzle` · `twelve` · `betrps` · `quattro` · `yut` · `minority` · `society` ·
`memento` · `wallgo` · `minusauction` · `gemauction` · `auctionbingo` · `constellation` · `fakederby` · `spymafia` · `virusgame` · `rulerace` ·
`corruptcops` · `pointgomoku` · `cardjangki` · `yuttactics` · `betblackwhite` · `secretprop` · `formulahighlow` · `russianroulette` · `heavy13` · `stormmarket` ·
`minershare` · `feastfamine` · `investdonate` · `zombietag` · `identityswap` · `loyalists` · `monsterrace` · `numberjangki` · `mancala` · `seedpoker` ·
`mysteryexchange` · `mysterysign` · `garnetthief` · `hiddenword` · `hitstay` · `piggybank` · `sniperholdem` · `minusone` · `foodchain` · `chainauction`

## 5. 다음 단계 — 게임 하나에 적용하는 방법

1. AI가 **후보를 점수로 비교해 최댓값을 고르는 지점**을 찾는다.
2. 점수 계산은 그대로 두고 `max`/`sort()[0]` 자리만 `botPick`으로 바꾼다.
3. 블러핑 여부(`Math.random() < rate`)는 `botBluff({ level, base: rate })`로 바꾼다.
4. 상태에 `botLevel`을 두고 시작 화면에 `data-botlevel` 3버튼 + `setPref('lastBotLevel')`를 단다.

```js
import { botPick, botLevelById } from '../core/bot.js';

// before
candidates.sort((a, b) => b.sc - a.sc);
return candidates[0];

// after — 점수(sc)는 그대로, 최종 선택만 난이도 계층에 맡긴다
const botLevel = botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id;
return botPick(candidates, (c) => c.sc, { level: botLevel, persona: S.persona }) || candidates[0];
```

## 6. 밸런스 주의

- **hard도 100% 최선은 아니다** — 잡음·실수율이 작게 남아 있다. 재미가 우선이다.
- 정답이 하나뿐인 퍼즐형은 `botBest`(실수율 미적용, 잡음만)를 쓴다.
- 값(표 1)은 지시서(`GEMINI_NEXT_TASKS.md` §21-A)에 고정된 값이다. 바꾸려면 먼저 문서와 `dev/botcheck.mjs` 기준을 함께 고친다.
