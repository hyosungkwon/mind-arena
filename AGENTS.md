# AGENTS.md — MIND ARENA 작업 규칙

이 저장소에서 작업하는 **모든 AI 에이전트(Antigravity `agy`, Gemini, Claude 등)** 는 아래 규칙을 매 작업마다 예외 없이 따른다.
사용자는 Windows PC에서 `D:\Hyosung\mind-arena`로 클론해 작업하며, 빌드 도구 없이 정적 파일만 사용한다.

---

## 0. 작업 시작 전 필수 독서 (2026-11-28 추가)

파일을 열기 전에 **이 순서로** 읽는다.

1. `README.md` — 지금 플레이 가능한 게임·기능·실행 방법
2. **`ROADMAP.md`** — 마스터 기획서. 전체 방향(포인트 경제·랭킹·시즌·순차 오픈·역할 분담·저작권·전체 게임 리스트)과 **다음에 할 일**
3. `AGENTS.md` (이 문서) — 작업 규칙

- **공유 아이디어·도구 문서**: 새 자동화·AI 도구·공통 규칙을 참고하거나 추가할 때는 비공개 저장소 `hyosungkwon/n8n-backup`의 `ideas/`를 읽는다
  (로컬 사본이 없으면 `git clone https://github.com/hyosungkwon/n8n-backup`, 있으면 `git pull`).
  - **`ideas/master-role-and-architecture.md`** — 피클(최소화)·PC Gemini/24시간 PC(최대화)·NAS n8n·효성님 4주체 역할 구분과 프로젝트별 적용 맵. **"이 일은 누가 하지?"가 헷갈리면 이 문서가 기준**이다.
  - **`ideas/ai-tools-and-automation.md`** — AI 도구·자동화 아이디어 카탈로그와 적용 방안(어느 기계에 올릴지).
  - **`ideas/README.md`** — 위 둘의 색인·상태 표. 적용 결과와 새 아이디어는 그 문서 §3 규칙대로 반영한다.
- **UI(로비·게임 카드·상점·랭킹)를 바꾸면 커밋 전에 `npx impeccable detect`를 돌린다** (`GEMINI_NEXT_TASKS.md` 작업 9). 390/360px 넘침 0·콘솔 0과 함께 통과시킨다.
- **다음 기능 작업은 `ROADMAP.md` §8(단계별 로드맵)에서 고른다.** 브레인스토밍으로 방향을 새로 만들지 않는다.
- `ROADMAP.md` §3.4의 **미확정 값(시작 포인트·판돈·시즌 길이 등)은 임의로 정하지 않는다.** 제안만 하고 사용자 확인을 받는다.
- 그래픽·비주얼·사운드 고도화는 PC Gemini 담당이다(§5 역할 분담). 로직·DB 스키마를 그래픽 작업 명목으로 바꾸지 않는다.
- **아바타 작업은 `ROADMAP.md` §11 사양을 먼저 읽는다.** 원형 뱃지형 초상은 아바타가 아니라 프로필 아이콘이다. 목표는 「바람의나라·도깨비의 세계」식 **전신/반신 SD 캐릭터 + 슬롯 레이어 의상**이며, 지금의 뱃지형을 유지·확대하는 작업은 개편이 아니다.
- **아바타 그래픽은 그림(PNG) 에셋이다 — 코드로 그리지 않는다 (2026-12-01 소유자 확정).** 방식은 **풀세트 스킨 + 모자**(폴짝 스타일)로 정해졌다. `assets/avatar/skins/*.png`(6장)와 `assets/avatar/hats/*.png`(4장)를 불러와 겹치는 것이 전부이며, 상세 규격은 **`assets/avatar/README.md`** 와 `ROADMAP.md` **§11.12**에 있다.

---

## 1. 작업 시작 전 (필수)

```bash
git pull --rebase
```

- 파일을 열거나 수정하기 **전에** 반드시 실행한다.
- 충돌이나 미커밋 변경이 있으면 원인을 확인하고 정리한 뒤 시작한다.
- 작업 트리가 깨끗한 상태에서 시작하는 것이 원칙이다.

---

## 2. 자동 커밋 · 푸시 (재확인 없이 끝까지)

작업이 끝나면 사용자에게 다시 묻지 않고 아래 순서를 **자동으로** 수행한다.

### ① 버전 올리기
- `js/data.js`의 `APP_VERSION`을 올린다.
  - 버그 수정 · 문구 · 스타일: 패치 (`1.0.0` → `1.0.1`)
  - 새 기능 · 새 게임 화면: 마이너 (`1.0.x` → `1.1.0`)
  - 구조 개편: 메이저
- `sw.js`의 `VERSION`을 `mind-arena-v<APP_VERSION>`으로 맞춘다. (`mind-arena-v1.4.0`)
- README의 버전 표기가 있다면 함께 갱신한다.
- **배포물이 아닌 문서(`ROADMAP.md`, `AGENTS.md`, `GEMINI.md`)만 수정한 경우에는 버전을 올리지 않아도 된다.**

### ② 검증
- 브라우저에서 열어 **콘솔 에러 0건**을 확인한다.
- 라이브(https://hyosungkwon.github.io/mind-arena/)에서 최소 1판을 실제로 진행한다.
  - 흑과 백: 타일 선택 → 결과 → 다음 라운드 → 결과 화면
  - 인디언 포커: 베팅(체크/베팅/콜/레이스/다이) → 쇼다운 → 다음 라운드
  - 전적 화면에 기록이 쌓이는지 확인
- **온라인 변경 시**: `?tab=1`로 두 번째 탭을 열어 2인 대전을 실제로 1판 진행한다(§3.5).
- 390×844 뷰포트에서 가로 넘침이 없는지 확인한다(`scrollWidth == clientWidth`).
- 새 JS 파일을 추가했다면 `sw.js`의 `CORE` 배열에 반드시 추가한다.

### ③ 커밋 · 푸시

```bash
git add -A
git commit -m "feat(v1.0.1): ..." 
git push origin main
```

- 커밋 메시지 형식: `feat(vX.Y.Z): ...` / `fix(vX.Y.Z): ...` / `polish(vX.Y.Z): ...` / `docs: ...` / `chore: ...`
- 완료 보고에 **버전 · 검증 결과 · 커밋 해시**를 명시한다.

---

## 3. 아키텍처

| 경로 | 역할 |
|---|---|
| `index.html` | 앱 셸(상단바 · `#screen` · 하단 탭 · `#layer` · 토스트) |
| `js/main.js` | 부트스트랩, 해시 라우터(`#/lobby`, `#/stats`, `#/online`, `#/game/:id?mode=`), 설정 모달 |
| `js/data.js` | 게임 카탈로그(**20종**) · 규칙서 HTML · `APP_VERSION` · `PERSONAS` · 인원 필터 |
| `js/core/store.js` | localStorage 상태(전적·이름·설정). 키: `mind_arena_v1` |
| `js/core/stats.js` | history 기반 파생 집계(승률·연승·모드/게임별) |
| `js/core/ui.js` | 토스트(토스트별 타이머) · 모달 · 확인 시트 · **커튼** · 공용 아이콘 |
| `js/core/sfx.js` | WebAudio 효과음(외부 파일 없음) |
| `js/core/belief.js` | 흑과 백 추리 엔진(타일 집합 확률분포) |
| `js/core/avatar.js` | 아바타 카탈로그 · 렌더러 · 의상실 모달 (**§11 개편 대상**) |
| `js/core/wallet.js` · `season.js` · `seasonpass.js` · `missions.js` · `records.js` · `share.js` · `social.js` · `art.js` · `fx.js` | 3재화 지갑·시즌·패스·미션/칭호·기록·공유카드·이모티콘/채팅·게임 아트·연출 |
| `js/core/turn-timer.js` | 매 턴 제한시간 카운트다운(커튼·모달 중 정지) |
| `js/core/net.js` | Firebase 연결 · 6자리 방 코드 · 세션 · 하트비트 · 마스킹 스냅샷 · 액션 · 온라인 랭킹 |
| `js/core/netplay.js` | 온라인 대전 공용(호스트/게스트 기록·연결 상태·결과 처리) |
| `js/core/online-guard.js` | 온라인 이탈·연결 끊김 감시(15초 유예 → 몰수승/몰수패, 정산 1회 보장) |
| `js/views/*` | 화면 단위 렌더러 (`renderXxx(root, params, ctx) → { destroy }`) — `lobby`, `stats`, `online` |
| `js/games/*` | 게임 모듈 (`mountXxx(root, params, ctx) → { destroy }`) — **20종**: `blackwhite`, `blackwhite2`, `secretnumber`, `indianpoker`, `indianholdem`, `twosidepoker`, `gyeolhap`, `samepicture`, `mathpuzzle`, `twelve`, `betrps`, `monorail`, `quattro`, `yut`, `minority`, `society`, `memento`, `wallgo`, `minusauction`, `gradation` |

### 규칙
- **빌드 없음**: `import` 경로는 항상 상대 경로 + `.js` 확장자까지 쓴다. 번들러·npm 의존성 금지.
- **화면 모듈은 `destroy()`를 반환**해야 한다. 라우터가 이동 시 호출하며, 타이머·이벤트 리스너·네트워크 구독을 정리한다.
- **토스트는 토스트마다 자기 타이머**를 갖는다(전역 타이머 공유 금지 — v3.4.1에서 고친 버그). 동시 최대 3개, `pointer-events: none`, 애니메이션 미발생 대비 강제 제거 타이머 유지.
- **화면 전환 시 모달·커튼·레이어 잔여물은 라우터 `teardown()`이 정리**한다. 새 화면이 레이어에 덮이면 안 된다.
- **이벤트는 root에 위임**한다. `paint()`에서 `innerHTML`을 갈아끼워도 리스너가 살아 있어야 한다.
- **상태는 localStorage**: 저장 스키마를 바꾸면 `store.js`의 `normalize()`에서 기존 저장본 마이그레이션을 처리한다.
- **전적 기록**은 `addMatch({ gameId, mode, winner, scoreA, scoreB, names, meta })` 하나로만 남긴다.
  - `winner`: `'A' | 'B' | 'draw'` (A = 사용자 또는 P1)
  - **`mode`: `'ai' | 'local' | 'online'`** (v1.4.0에서 `online` 추가 — 과거 데이터 호환 유지)
- **한 기기 돌려쓰기**에서는 반드시 `showCurtain({ name, tag, text })`로 화면을 넘긴다. 상대 패·카드가 새면 안 된다.
- **온라인은 호스트 권한 구조**: 호스트(A)가 게임 상태를 갖고, 게스트(B)에게는 **자기 화면용 마스킹 스냅샷만** `stateB`로 게시한다. 상대 타일 숫자·상대 카드·남은 덱은 **DB에도 기록하지 않는다**. 게스트 액션은 `acts`로 호스트에 전달한다.
- **새 게임 추가**: `data.js`의 `GAMES`에 항목 추가(+ `rules` HTML) → `js/games/<id>.js` 작성 → `main.js` 라우터에 `mount` 등록 → `sw.js`의 `CORE`에 파일 추가 → **`ROADMAP.md` §7 표 상태 갱신**.
  - 현재 카탈로그 20종은 전부 `playable: true`. 새 게임은 `playable: false`로 먼저 넣고 검증 후 연다.
- **아바타 파츠 추가**: `js/core/avatar2-parts.js` 매니페스트 + `assets/avatar2/{slot}/` + `sw.js` `CORE` + `ROADMAP.md` §11.5 파츠 수 갱신. 에셋 규격(512×768·동일 포즈·투명 WebP)을 벗어나면 합성에서 어긋난다.

### 3.5 온라인 기술 상세 (v1.4.0 → v3.4.1)

- **Firebase 프로젝트**: `korea-land-4e0c2` — 기존 부동산/RPG 서비스와 **같은 프로젝트의 하위 경로**만 사용한다.
- **경로**: `mind_arena/rooms/{CODE}`(meta·beats·stateB·acts), `mind_arena/leaderboard/{pid}`.
- **절대 금지**: `users/`, `rankings/`, `companies/`, `board/`, `chat/`, `rpg/`, `rpg_rankings/` 등 **`mind_arena/` 밖의 데이터는 읽기만**. 보안 규칙도 `mind_arena` 경로만 건드린다. 백업은 `dev/firebase-rules.backup.json`.
- **인증**: Firebase **익명 로그인**만 사용(이메일·비밀번호 없음). 신원은 `localStorage`의 `mind_arena_net_v1`(`pid`, `nickname`).
- **방 코드**: 6자리, 혼동 문자 제외(`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`). 초대 링크는 `?room=CODE`.
- **하트비트**: 5초 주기, 45초 유예. 백그라운드 탭은 타이머가 조여져 끊김 배너가 뜰 수 있다(실사용 두 기기에서는 없음).
- **한 기기 2인 테스트**: 주소 뒤에 **`?tab=1`** 을 붙여 새 탭을 열면 그 탭만 별도 `playerId`·닉네임을 써서 같은 브라우저의 다른 탭과 대전할 수 있다. (같은 브라우저의 두 번째 창이 그냥 들어오면 `same_browser`로 거부된다.)
- **랭킹**: `recordLeaderboard({ pid, name, win, loss, draw })` 트랜잭션. 필드 `name, wins, losses, draws, games, streak, best, updatedAt`. `.indexOn`을 추가하지 않기 위해 **클라이언트 정렬**을 유지한다(규칙 변경 최소화).
- **좌석**: 최대 6석(A~F). 게임별 인원 옵션은 `js/views/online.js`의 `MATCH_DEFAULTS`(quattro·yut·wallgo 2~4 / society 4~6 / minority 5~6 / minusauction 3~5).
- **공개 방·관전**: `leaderboard/__public_rooms` 목록, 관전자는 마스킹 스냅샷만 수신.
- **게스트 체감 속도(2026-12-05 점검)**: 게스트 조작은 `sendAction` → `acts` → 호스트 처리 → `publishState`(90ms 디바운스) → `stateB` → 게스트 `paint` 로 **최소 2왕복**이다. 그래서 게스트는 **낙관적 반영**(로컬 선반영 + `paint`)과 **액션 순번 잠금**(`actSeq`↔`lastActSeq`)을 반드시 갖춘다. 스냅샷에 `busy:false`를 고정으로 싣지 않는다(중복 입력 원인). 상세·게임별 증상은 `GEMINI_NEXT_TASKS.md` 작업 0.
- **알려진 한계**: 호스트가 나가면 판 종료(호스트 이전 없음), 호스트 클라이언트가 권한자(서버 검증 없음). 포인트 정산을 붙이기 전 `ROADMAP.md` §3.5의 검증 방안을 먼저 검토한다.

### 3.6 아바타 그래픽 규칙 — PNG 에셋 (2026-12-01 확정 · v4.7.0 적용 완료, `assets/avatar/`)

**적용 대상**: 의상실·로비·대기실·게임 화면·전적 카드에 나오는 캐릭터 그림 전부.

- **금지: 아바타/의상실 캐릭터를 SVG·캔버스 도형으로 새로 그리는 것.** 색·선·비율을 코드로 흉내 내면 지금과 같은 뻣뻣한 그림이 된다(소유자 지적 2026-11-30: "아바타 만들래도 귀엽지 않지").
- **사용: `assets/avatar/skins/*.png` + `assets/avatar/hats/*.png`** — 512×512 투명 PNG 10장. 스킨 1장이 캐릭터 완성본이고, 그 위에 모자 1장을 같은 좌표로 겹친다.
- **역할 분담**
  - **피클(AI 비서)**: 2등신 SD 스타일 일관성을 유지해 PNG를 생성·투명화·검수하고 `assets/avatar/`에 커밋·푸시한다. 파일명·규격(512×512·높이 340·발바닥 y=494·중심 x=256)을 지킨다.
  - **안티그래비티(코드)**: `git pull` 후 PNG를 불러와 화면에 얹는 코드만 쓴다 — 스킨+모자 합성, `breathing`·`bounce`·`sway` 모션, 장착/상점 로직, `sw.js` `CORE` 등록, 마이그레이션.
- **새 그림이 필요하면 코드로 대신하지 말고 `ROADMAP.md` §11.12에 "필요 에셋"으로 적고 피클에게 요청한다.** 임시로라도 SVG 도형으로 때우지 않는다.
- `assets/avatar2/`(512×768 슬롯 파츠 33종)는 **마이그레이션·구버전 데이터 호환용으로만 남긴다.** v4.7.0부터 화면은 `assets/avatar/`만 쓰고, 두 에셋을 한 화면에서 섞지 않는다.
- **구현 위치(v4.7.0)**: 매니페스트 `js/core/avatar-skins.js` · 렌더러/의상실 `js/core/avatar.js` · 스타일 `css/avatar.css` · 저장 `players.look`. 새 스킨·모자를 추가하면 `SKINS`/`HATS` 배열과 `sw.js` `CORE`를 같은 커밋에서 갱신한다.

---

## 4. 코딩 컨벤션

- **바닐라 ES2020+**, 세미콜론 사용, 2-space 들여쓰기, 문자열은 작은따옴표.
- CSS는 `css/`에 용도별로 나누고, 새 화면이면 파일을 추가한 뒤 `index.html`에 `<link>`를 넣는다. (`base.css`, `lobby.css`, `game.css`, `stats.css`, `online.css`)
- 색·간격은 `css/base.css`의 CSS 변수(`--gold`, `--panel`, `--line` …)만 사용한다. 임의 색상 하드코딩 금지.
- 한국어 UI 문구는 **짧고 또렷하게**, 존댓말. 숫자·라벨은 대문자 트래킹(`letter-spacing`)을 활용한다.
- 접근성: 클릭 요소는 `<button>`, 아이콘 전용 버튼에는 `aria-label`을 단다.
- **모바일 우선**: 기준 뷰포트 360~430px, 셸 최대 폭 `620px`.

---

## 5. 하지 말 것

- `file://`에서 동작한다고 가정하지 말 것 (ES Modules).
- 사용자 확인 없이 **전적 초기화·이름 변경을 실행**하지 말 것 (UI에서 사용자가 눌러야 한다).
- `sw.js`의 network-first 전략을 cache-first로 바꾸지 말 것 (배포 직후 구버전이 남는다).
- 외부 CDN에 런타임 의존성을 추가하지 말 것 (폰트 링크 정도만 허용, 실패해도 레이아웃이 유지되어야 한다).
- **`mind_arena/` 밖의 Firebase 데이터·보안 규칙을 수정하지 말 것.**
- **방송 프로그램명·로고·고유 게임명·BGM·출연진 이미지를 새로 넣지 말 것.** (자세한 기준과 오리지널 명칭 매핑: `ROADMAP.md` §6)
- 포인트를 **현금 환전·양도 가능한 재화**처럼 설계하지 말 것.
- **캐릭터·아바타 그림을 SVG/캔버스 코드로 새로 그리지 말 것** (`assets/avatar/` PNG만 사용 — §3.6). PNG를 코드로 다시 그려 대체하면 그 작업은 반려한다.
