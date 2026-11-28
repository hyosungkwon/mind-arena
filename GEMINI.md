# GEMINI.md — MIND ARENA (Gemini / Antigravity CLI 작업 지침)

> 이 파일은 Gemini CLI · Antigravity(`agy`)가 이 저장소에서 작업할 때 읽는 지침입니다.
> 상세 규칙은 `AGENTS.md`와 동일하며, 여기서는 **바로 실행할 수 있는 순서**로 정리합니다.

---

## 0. 시작하기 전에 — 이 순서로 읽기

```
README.md      → 지금 되는 것 (게임 6종 · 온라인 방 · 전적 · 실행 방법)
ROADMAP.md     → 왜/어디로 가는가 (포인트 경제 · 랭킹 · 시즌 · 순차 오픈 · 역할 분담 · 전체 게임 리스트 · 다음 작업)
AGENTS.md      → 어떻게 작업하는가 (버전 · 검증 · 커밋 · 아키텍처 · 금지 사항)
```

- **다음에 할 일은 `ROADMAP.md` §8(Phase 3~8)에서 고른다.** 새 방향을 임의로 만들지 않는다.
- **미확정 기획 값(시작 포인트·판돈·시즌 길이 등, `ROADMAP.md` §3.4)은 임의로 정하지 않는다.**
- **이 저장소에서 Gemini의 주 담당은 그래픽·비주얼·사운드 연출 고도화**다. 게임 로직·DB 스키마·전적 형식은 `AGENTS.md` 규칙대로 유지하고, 바꿔야 하면 먼저 `ROADMAP.md`에 적는다.

---

## 1. 프로젝트 한 줄 요약

더 지니어스 · 데블스 플랜 · 소사이어티 · 데스게임류 **두뇌/심리전 게임 아케이드**.
빌드 없는 정적 웹앱(HTML + CSS + ES Modules), GitHub Pages 배포, Firebase RTDB 기반 실시간 온라인 방.

- 라이브: https://hyosungkwon.github.io/mind-arena/
- 로컬 경로(사용자 PC): `D:\Hyosung\mind-arena`
- 현재 버전: **v1.4.0** (`js/data.js` `APP_VERSION`, `sw.js` `VERSION`)

---

## 2. 매 작업 시작

```bash
cd D:\Hyosung\mind-arena
git pull --rebase
```

---

## 3. 작업 → 검증 → 자동 커밋/푸시 (사용자에게 재확인 금지)

### ① 버전
- `js/data.js` → `APP_VERSION` (`1.4.0` → `1.4.1`)
- `sw.js` → `VERSION = 'mind-arena-v1.4.1'`
- 둘은 항상 같은 값이어야 한다.
- **문서(`ROADMAP.md`/`AGENTS.md`/`GEMINI.md`)만 수정하면 버전을 올리지 않는다.**

### ② 검증
```bash
python -m http.server 5173
```
- http://localhost:5173 접속 → 브라우저 콘솔 에러 0건
- 흑과 백 1판, 인디언 포커 1판 실제 진행
- 전적 화면에 기록 반영 확인
- **온라인 변경 시**: 같은 주소에 `?tab=1`을 붙인 탭을 하나 더 열어 2인 대전 1판
- 390×844(`dev/preview.html`)에서 가로 넘침 0 확인
- 새 파일을 만들었다면 `sw.js`의 `CORE` 배열에 추가

### ③ 커밋
```bash
git add -A
git commit -m "feat(v1.4.1): 변경 요약"
git push origin main
```

완료 보고에는 **버전 / 검증 결과 / 커밋 해시**를 포함한다.

---

## 4. 파일 지도

```
index.html          앱 셸
manifest.json       PWA
sw.js               서비스워커 (network-first, CORE 목록 유지)
css/base.css        디자인 토큰 + 공용 컴포넌트(버튼·모달·커튼·토스트)
css/lobby.css       로비(히어로·필터·게임카드)
css/game.css        게임 셸·흑과 백·인디언 포커·결과 화면
css/stats.css       전적 화면
css/online.css      온라인 허브·대기실·랭킹
js/main.js          라우터: #/lobby, #/stats, #/online, #/game/<id>?mode=ai|local|online
js/data.js          GAMES 카탈로그(14종) + 규칙서 + PERSONAS + APP_VERSION
js/core/store.js    localStorage('mind_arena_v1')
js/core/stats.js    전적 집계
js/core/ui.js       toast/modal/confirmSheet/showCurtain/icons
js/core/sfx.js      WebAudio 효과음
js/core/belief.js   흑과 백 추리 엔진(TileBelief)
js/core/turn-timer.js  매 턴 제한시간
js/core/net.js      Firebase 연결·방 코드·세션·하트비트·마스킹 스냅샷·랭킹
js/core/netplay.js  온라인 대전 공용(호스트/게스트 기록·연결·결과)
js/views/lobby.js   renderLobby(root, params, ctx)
js/views/stats.js   renderStats(root, params)        (+ 온라인 랭킹 탭)
js/views/online.js  온라인 허브·대기실
js/games/blackwhite.js    mountBlackWhite
js/games/indianpoker.js   mountIndianPoker
js/games/twosidepoker.js  mountTwoSidePoker
js/games/gyeolhap.js      mountGyeolHap
js/games/samepicture.js   mountSamePicture
js/games/mathpuzzle.js    mountMathPuzzle
dev/preview.html    390×844 미리보기 (?h=해시)
dev/firebase-rules.backup.json  보안 규칙 백업
```

---

## 5. 절대 지켜야 하는 것

1. **빌드 도구 금지** — npm/번들러/프레임워크 없이 동작해야 한다. `import`는 상대 경로 + `.js`.
2. **커튼(showCurtain)** — 돌려쓰기 모드에서 차례가 바뀔 때 반드시 띄운다. 상대 패가 보이면 게임이 성립하지 않는다.
3. **`destroy()` 반환** — 화면 모듈은 라우터가 이동할 때 타이머·리스너·네트워크 구독을 정리할 수 있도록 `{ destroy }`를 반환한다.
4. **전적 기록은 `addMatch()` 하나로** — 스키마: `{ gameId, mode:'ai'|'local'|'online', winner:'A'|'B'|'draw', scoreA, scoreB, names, meta }`.
5. **`sw.js` CORE 갱신** — 새 정적 파일을 추가/삭제하면 목록도 같이 고친다.
6. **디자인 토큰 사용** — 색은 `css/base.css`의 변수만. 다크 + 골드 톤을 유지한다.
7. **모바일 우선** — 360px 폭에서 깨지지 않아야 한다. 셸 최대 폭 620px.
8. **Firebase 경계** — `mind_arena/rooms`, `mind_arena/leaderboard`만 쓴다. `users/`, `rpg/`, `rpg_rankings/` 등 기존 데이터·보안 규칙은 건드리지 않는다.
9. **온라인 마스킹** — 게스트에게 상대 타일 숫자·상대 카드·남은 덱을 절대 보내지 않는다(DB에도 저장 금지).

---

## 6. 새 게임을 추가할 때 체크리스트

- [ ] `ROADMAP.md` §7 표에 게임 등록(인원·출처·메커니즘·상태)
- [ ] `js/data.js` `GAMES`에 항목 추가 (`id`, `name`, `sub`, `players`, `playersLabel`, `genres`, `roundLabel`, `desc`, `playable`, `phase`, `rules`)
- [ ] `js/games/<id>.js` 작성 — `mount(root, params, ctx)` → `{ destroy }`
- [ ] `js/main.js` 라우터에 `else if (id === '<id>') current = mount...(screen, params, { go })`
- [ ] `sw.js`의 `CORE`에 파일 추가
- [ ] `js/data.js`의 `APP_VERSION` + `sw.js`의 `VERSION` 갱신
- [ ] AI 모드 / 돌려쓰기 모드 / 온라인 모드 셋 다 동작 확인
- [ ] `ROADMAP.md` §7 상태를 `구현 완료`로 갱신

---

## 7. 참고: 현재 게임 규칙 요약

**흑과 백** — 0~8 타일 9장(짝수 흑, 홀수 백). 1R 선공 무작위. 선공 타일은 **색만** 공개, 후공이 그 색을 보고 응수. 큰 수 1점, 동점 0점. 이긴 쪽이 다음 선공(무승부면 유지). 9R 후 승점 다수 승. 동점 시 연장전(새 타일, 먼저 1승). 상대 숫자는 경기 종료까지 비공개(설정에서 매 라운드 공개로 변경 가능).

**인디언 포커** — 1~10 두 벌(20장). 각 20칩, 앤티 1. 자기 카드는 못 보고 상대 카드만 봄. 체크/베팅/콜/레이즈(최대 2회)/다이. 쇼다운 후 높은 카드가 팟 획득, 같으면 각자 반환. **10을 들고 다이하면 10칩 추가 페널티.** 칩 0 또는 10R 종료 시 칩 다수 승.

**양면 포커** — 앞면·뒷면이 짝지어진 20장. 내 뒷면과 상대 앞면만 보인다. 앞면/양면(두 판 모두 승리) 베팅으로 겨루고, 상대 칩을 모두 따면 승리.

**결! 합!** — 모양·색·배경 3속성이 모두 같거나 모두 다른 세 장을 찾아 `합!`(+1). 보드에 합이 없으면 `결!`(+3). 합 성공 시 세 장 제거. 1인 타임어택·2인 대결·3판.

**같은 그림 찾기** — 16~20장 타일에서 같은 그림 두 장을 찾는 기억력 대결. 1인 타임어택·AI 기억력·돌려쓰기.

**산수 퍼즐** — 목표 숫자와 숫자 타일 4~6개, 사칙연산으로 수식을 만들어 목표를 맞힌다. 1인 기록·2인 대결·8라운드.

### 온라인 방 (v1.4.0)
- 6자리 코드 생성/입장, `?room=CODE` 초대 링크, 대기실에서 게임·설정 선택 → 게스트 준비 → 시작
- 호스트(A) 권한 진행, 게스트(B)는 마스킹된 `stateB` 스냅샷만 수신, 액션은 `acts`로 단방향
- 5초 하트비트(45초 유예), 재접속 시 재동기화, 턴 타이머·결과 양쪽 동기화
- `mind_arena/leaderboard/{pid}`에 승/패/무·승률·연승 기록 → `전적 관리 > 온라인 랭킹`

---

## 8. 다음 작업 대기열 (ROADMAP §8 발췌)

1. **Phase 3**: 십이장기 → 베팅 가위바위보 → 모노레일 → 콰트로 (각각 AI·돌려쓰기·온라인)
2. **Phase 4**: 포인트 지갑·판돈·정산·일일 리필
3. **Phase 5**: 시즌제(시즌 랭킹·배지)
4. **Phase 6**: 3~4인 좌석 구조 확장(보석 경매/콰트로)
5. **Phase 7**: 비주얼·사운드 고도화 ← **Gemini 주 담당**

착수 전 `ROADMAP.md` §10(열린 질문)에서 아직 정해지지 않은 값을 확인한다.

---

## 9. 하지 말 것

- 방송 프로그램명·로고·고유 게임명·BGM·출연진 이미지를 새로 넣지 않는다. (`ROADMAP.md` §6)
- 포인트를 현금 환전·양도 가능한 재화로 설계하지 않는다.
- `mind_arena/` 밖의 Firebase 데이터·보안 규칙을 수정하지 않는다.
- 사용자 확인 없이 전적 초기화·이름 변경을 실행하지 않는다.
- `sw.js`를 cache-first로 바꾸지 않는다.
