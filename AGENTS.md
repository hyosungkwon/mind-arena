# AGENTS.md — MIND ARENA 작업 규칙

이 저장소에서 작업하는 **모든 AI 에이전트(Antigravity `agy`, Gemini, Claude 등)** 는 아래 규칙을 매 작업마다 예외 없이 따른다.
사용자는 Windows PC에서 `D:\Hyosung\mind-arena`로 클론해 작업하며, 빌드 도구 없이 정적 파일만 사용한다.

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
- `sw.js`의 `VERSION`을 `mind-arena-v<APP_VERSION>`으로 맞춘다. (`mind-arena-v1.0.1`)
- README의 버전 표기가 있다면 함께 갱신한다.
- **배포물이 아닌 문서(`AGENTS.md`, `GEMINI.md`)만 수정한 경우에는 버전을 올리지 않아도 된다.**

### ② 검증
- 브라우저에서 열어 **콘솔 에러 0건**을 확인한다.
- 라이브(https://hyosungkwon.github.io/mind-arena/)에서 최소 1판을 실제로 진행한다.
  - 흑과 백: 타일 선택 → 결과 → 다음 라운드 → 결과 화면
  - 인디언 포커: 베팅(체크/베팅/콜/레이스/다이) → 쇼다운 → 다음 라운드
  - 전적 화면에 기록이 쌓이는지 확인
- 새 JS 파일을 추가했다면 `sw.js`의 `CORE` 배열에 반드시 추가한다.

### ③ 커밋 · 푸시

```bash
git add -A
git commit -m "feat(v1.0.1): ..." 
git push origin main
```

- 커밋 메시지 형식: `feat(vX.Y.Z): ...` / `fix(vX.Y.Z): ...` / `polish(vX.Y.Z): ...` / `chore: ...`
- 완료 보고에 **버전 · 검증 결과 · 커밋 해시**를 명시한다.

---

## 3. 아키텍처

| 경로 | 역할 |
|---|---|
| `index.html` | 앱 셸(상단바 · `#screen` · 하단 탭 · `#layer` · 토스트) |
| `js/main.js` | 부트스트랩, 해시 라우터(`#/lobby`, `#/stats`, `#/game/:id?mode=`), 설정 모달 |
| `js/data.js` | 게임 카탈로그 · 규칙서 HTML · `APP_VERSION` · `PERSONAS` |
| `js/core/store.js` | localStorage 상태(전적·이름·설정). 키: `mind_arena_v1` |
| `js/core/stats.js` | history 기반 파생 집계(승률·연승·모드/게임별) |
| `js/core/ui.js` | 토스트 · 모달 · 확인 시트 · **커튼** · 공용 아이콘 |
| `js/core/sfx.js` | WebAudio 효과음(외부 파일 없음) |
| `js/core/belief.js` | 흑과 백 추리 엔진(타일 집합 확률분포) |
| `js/views/*` | 화면 단위 렌더러 (`renderXxx(root, params, ctx) → { destroy }`) |
| `js/games/*` | 게임 모듈 (`mountXxx(root, params, ctx) → { destroy }`) |

### 규칙
- **빌드 없음**: `import` 경로는 항상 상대 경로 + `.js` 확장자까지 쓴다. 번들러·npm 의존성 금지.
- **화면 모듈은 `destroy()`를 반환**해야 한다. 라우터가 이동 시 호출하며, 타이머·이벤트 리스너를 정리한다.
- **이벤트는 root에 위임**한다. `paint()`에서 `innerHTML`을 갈아끼워도 리스너가 살아 있어야 한다.
- **상태는 localStorage**: 저장 스키마를 바꾸면 `store.js`의 `normalize()`에서 기존 저장본 마이그레이션을 처리한다.
- **전적 기록**은 `addMatch({ gameId, mode, winner, scoreA, scoreB, names, meta })` 하나로만 남긴다.
  - `winner`: `'A' | 'B' | 'draw'` (A = 사용자 또는 P1)
  - `mode`: `'ai' | 'local'`
- **한 기기 돌려쓰기**에서는 반드시 `showCurtain({ name, tag, text })`로 화면을 넘긴다. 상대 패·카드가 새면 안 된다.
- **새 게임 추가**: `data.js`의 `GAMES`에 항목 추가(+ `rules` HTML) → `js/games/<id>.js` 작성 → `main.js` 라우터에 `mount` 등록 → `sw.js`의 `CORE`에 파일 추가.
  - 현재는 `playable: true`인 게임만 카드에 버튼이 붙는다. 준비 중 게임은 `playable: false`, `phase: 2~4`.

---

## 4. 코딩 컨벤션

- **바닐라 ES2020+**, 세미콜론 사용, 2-space 들여쓰기, 문자열은 작은따옴표.
- CSS는 `css/`에 용도별로 나누고, 새 화면이면 파일을 추가한 뒤 `index.html`에 `<link>`를 넣는다.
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
