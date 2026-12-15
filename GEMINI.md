# GEMINI.md — MIND ARENA (Gemini / Antigravity CLI 작업 지침)

> 이 파일은 Gemini CLI · Antigravity(`agy`)가 이 저장소에서 작업할 때 읽는 지침입니다.
> 상세 규칙은 `AGENTS.md`와 동일하며, 여기서는 **바로 실행할 수 있는 순서**로 정리합니다.

---

## 0. 시작하기 전에 — 이 순서로 읽기

```
README.md      → 지금 되는 것 (게임 50종 · 온라인 최대 8인 · 경제/시즌 · 아바타 · 실행 방법)
ROADMAP.md     → 왜/어디로 가는가 (방향 · 구현/미구현 총괄 · §8 Phase 8~16 + 운영 트랙 · **§11 아바타 사양** · **§11.12 PNG 스킨 사양**)
AGENTS.md      → 어떻게 작업하는가 (버전 · 검증 · 커밋 · 아키텍처 · 금지 사항)
assets/avatar/README.md → 아바타 PNG 규격·파일 목록·합성·모션 코드 (그림은 피클 제작)
```

- **공유 아이디어·도구 문서**: 새 자동화·AI 도구·공통 규칙을 참고하거나 추가할 때는 비공개 저장소 `hyosungkwon/n8n-backup`의 `ideas/`를 읽는다
  (로컬 사본이 없으면 `git clone https://github.com/hyosungkwon/n8n-backup`, 있으면 `git pull`).
  - **`ideas/master-role-and-architecture.md`** — 피클(최소화) · PC Gemini/24시간 PC(최대화) · NAS n8n · 효성님 4주체 역할 구분표와 프로젝트별 적용 맵. **"이 일은 누가 하지?"가 헷갈리면 이 문서가 기준**이다.
  - **`ideas/ai-tools-and-automation.md`** — AI 도구·자동화 아이디어 카탈로그와 적용 방안(어느 기계에 올릴지).
  - **`ideas/README.md`** — 위 둘의 색인·상태 표. 적용 결과와 새 아이디어는 그 문서 §3 규칙대로 반영한다.
- **Phase 20(신규 4종 → 66종, `v7.22.0~v7.25.0`)까지 완료됐다.** 추가 게임은 소유자가 새로 지정할 때만 만든다(임의 추가 금지).
- **지금 할 작업은 `GEMINI_NEXT_TASKS.md` Phase 21**이다 — `21-A` 봇 난이도 공통 계층(`js/core/bot.js` + 대표 6종) → `21-B` 온라인 장시간·재접속·관전 → `21-C` 접근성. **게임을 더 만들지 않고 품질을 올리는 단계**다.
- **`ROADMAP.md` §11 아바타 리뉴얼은 v4.7.0~v4.7.1에서 PNG 방식으로 적용 완료**다 — 새 스킨·모자를 코드로 그리지 말고, 필요하면 §11.12 "필요 에셋"에 적어 피클에게 넘긴다.
- **UI(로비·게임 카드·상점·랭킹)를 바꾸면 커밋 전에 `npx impeccable detect`를 돌린다** (`GEMINI_NEXT_TASKS.md` 작업 9).
- **미확정 기획 값(시작 포인트·판돈·시즌 길이 등, `ROADMAP.md` §3.4)은 임의로 정하지 않는다.**
- 이 저장소에서 Gemini의 주 담당은 **그래픽·비주얼·사운드 연출**이다. 게임 로직·DB 스키마·전적 형식은 `AGENTS.md` 규칙대로 유지하고, 바꿔야 하면 먼저 `ROADMAP.md`에 적는다.

---

## 1. 프로젝트 한 줄 요약

더 지니어스 · 데블스 플랜 · 소사이어티 · 데스게임류 **두뇌/심리전 게임 아케이드**.
빌드 없는 정적 웹앱(HTML + CSS + ES Modules), GitHub Pages 배포, Firebase RTDB 기반 실시간 온라인 방.

- 라이브: https://hyosungkwon.github.io/mind-arena/
- 현재 버전: **v7.27.0** (`js/data.js` `APP_VERSION` = `sw.js` `VERSION`) — Phase 21-B 온라인 장시간·재접속·관전 안정화(`docs/online-soak.md`) 완료
- 게임: **66종 전부 플레이 가능**(AI · 온라인 2~8인) — Phase 1~20 완료 · 66종 390/360px & 9종 멀티 온라인 & Impeccable ALL-PASS(`v7.25.0`)
- 경제: 포인트 `P`(참가 포인트·랭킹) · 코인 `C`(의상) · 젬 `💎`(시즌 보상) — 3재화 분리
- 성장: 4주 시즌 · 12단계 시즌 패스 · 일일 미션 3종 · 7일 출석 · 칭호 11종
- 아바타: **2등신 SD 「풀세트 스킨 + 모자」 PNG** (`js/core/avatar-skins.js` + `assets/avatar/` — 스킨 10장(남 6·여 4) · 모자 4장, v4.7.1 완료, §7.4) — 스킨 1장 + 모자 1장을 겹쳐 그린다.

---

## 2. 매 작업 시작

```bash
git pull --rebase
```

---

## 3. 작업 → 검증 → 자동 커밋/푸시 (사용자에게 재확인 금지)

### ① 버전
- `js/data.js` → `APP_VERSION` / `sw.js` → `VERSION = 'mind-arena-v<같은 값>'`
- 버그·문구·스타일은 패치, 기능·새 게임·새 화면은 마이너, 구조 개편은 메이저
- **문서(`ROADMAP.md`/`AGENTS.md`/`GEMINI.md`)만 수정하면 버전을 올리지 않는다.**
- **아바타 개편은 §11.10 완료 기준을 모두 통과한 뒤에만 v4.0.0을 올린다.**

### ② 검증
```bash
python -m http.server 5173
```
- http://localhost:5173 접속 → 브라우저 콘솔 에러 0건
- 라이브에서 최소 1판 실제 진행(AI 또는 돌려쓰기) + 전적 반영 확인
- **온라인 변경 시**: 같은 주소에 `?tab=1`을 붙인 탭을 하나 더 열어 2인 이상 1판
- 390×844(`dev/preview.html`)에서 가로 넘침 0 (`scrollWidth == clientWidth`)
- 새 파일을 만들었다면 `sw.js`의 `CORE` 배열에 추가
- 토스트·모달을 건드렸다면: **토스트 2개를 연속으로 띄우고 3초 뒤 DOM에 남아 있지 않은지** 확인(`document.querySelectorAll('#toast-host .toast').length === 0`)

### ③ 커밋
```bash
git add -A
git commit -m "feat(vX.Y.Z): 변경 요약"
git push origin main
```

완료 보고에는 **버전 / 검증 결과 / 커밋 해시**를 포함한다.

---

## 4. 파일 지도

```
index.html          앱 셸 (#screen · #tabbar · #layer · #toast-host)
manifest.json       PWA
sw.js               서비스워커 (network-first, CORE 목록 유지)
css/base.css        디자인 토큰 + 공용 컴포넌트(버튼·모달·커튼·**토스트**·아바타)
css/lobby.css       로비(히어로·필터·게임카드·아바타 스트립)
css/game.css        게임 셸·보드·결과 화면
css/stats.css       전적·랭킹
css/online.css      온라인 허브·대기실·관전
js/main.js          라우터: #/lobby, #/stats, #/online, #/room, #/game/<id>?mode=ai|local|online
js/data.js          GAMES 카탈로그(50종) + 규칙서 + PERSONAS + APP_VERSION
js/core/store.js    localStorage('mind_arena_v1')  ← 아바타 마이그레이션 위치(§11.8)
js/core/stats.js    전적 집계
js/core/ui.js       toast / modal / confirmSheet / curtain / icons
js/core/sfx.js      WebAudio 효과음·BGM
js/core/fx.js       컨페티·비네트 연출
js/core/avatar.js   아바타 카탈로그·렌더러·의상실 모달  ← **§11 / §11.12 개편 대상**
assets/avatar/      2등신 SD 스킨 6 · 모자 4 (512×512 투명 PNG — 그림은 피클 담당, 코드는 읽기만)
js/core/art.js      게임별 카드·타일 아트
js/core/belief.js   흑과 백 추리 엔진
js/core/turn-timer.js  매 턴 제한시간
js/core/net.js      Firebase 연결·방 코드·세션·하트비트·마스킹 스냅샷
js/core/netplay.js  온라인 대전 공용(호스트/게스트 기록·연결·결과)
js/core/wallet.js   3재화 지갑·참가 포인트·정산
js/core/season.js   시즌 메타·랭킹
js/core/seasonpass.js 12단계 시즌 패스
js/core/missions.js 일일 미션·출석·칭호
js/core/records.js  게임별·난이도별 기록
js/core/social.js   인게임 이모티콘·채팅
js/core/share.js    전적·시즌 공유 카드(PNG)
js/views/lobby.js   renderLobby / 규칙서
js/views/stats.js   renderStats (+ 온라인 랭킹)
js/views/online.js  온라인 허브·대기실·관전
js/games/*.js       50종 게임 모듈 mountXxx(root, params, ctx) → { destroy } (동적 import)
dev/preview.html    390×844 미리보기 (?h=해시)
dev/firebase-rules.backup.json  보안 규칙 백업
```

---

## 5. 절대 지켜야 하는 것

1. **빌드 도구 금지** — npm/번들러/프레임워크 없이 동작해야 한다. `import`는 상대 경로 + `.js`.
2. **커튼(showCurtain)** — 돌려쓰기 모드에서 차례가 바뀔 때 반드시 띄운다.
3. **`destroy()` 반환** — 화면 모듈은 라우터가 이동할 때 타이머·리스너·네트워크 구독을 정리할 수 있도록 `{ destroy }`를 반환한다.
4. **전적 기록은 `addMatch()` 하나로** — `{ gameId, mode:'ai'|'local'|'online', winner:'A'|'B'|'draw', scoreA, scoreB, names, meta }`.
5. **`sw.js` CORE 갱신** — 새 정적 파일(아바타 파츠 포함)을 추가/삭제하면 목록도 같이 고친다.
6. **디자인 토큰 사용** — 색은 `css/base.css`의 변수만. 다크 + 골드 톤 유지.
7. **모바일 우선** — 360px 폭에서 깨지지 않아야 한다. 셸 최대 폭 620px.
8. **Firebase 경계** — `mind_arena/rooms`, `mind_arena/leaderboard`만 쓴다. `users/`, `rpg/`, `rpg_rankings/` 등 기존 데이터·보안 규칙은 건드리지 않는다.
9. **온라인 마스킹** — 게스트에게 상대 타일 숫자·상대 카드·남은 덱을 절대 보내지 않는다(DB에도 저장 금지).
10. **토스트** — 토스트마다 자기 타이머를 쓴다. 전역 타이머 공유 금지(과거 이 버그로 토스트가 화면에 영구히 남았다). 동시 3개 제한, `pointer-events: none` 유지.
11. **화면 전환 정리** — 라우터 `teardown()`이 모달·커튼·레이어 잔여물을 정리한다. 새 화면 위에 레이어가 남으면 안 된다.
12. **게스트 화면 반영(2026-12-05 추가)** — 온라인에서 게스트(B~F)의 조작은 ① 로컬 선반영 + 즉시 `paint` ② `sendAction` ③ 다음 스냅샷의 `lastActSeq`로 잠금 해제 순서로 처리한다. 선반영 중인 요소는 "전송 중" 표시를 하고, 호스트가 거절하면 토스트로 알린다. 스냅샷에 `busy:false` 상수를 싣지 않는다. **CSS 금지**: 그리드 `1fr` 트랙 안에서 `aspect-ratio`와 `min-height`·`min-width`(0이 아닌 값)를 함께 쓰지 않는다(그라데이션 상대 통 92px 넘침 원인). 상세: `GEMINI_NEXT_TASKS.md` 작업 0.

---

## 6. 새 게임을 추가할 때 체크리스트

- [ ] `ROADMAP.md` §7 표에 게임 등록(인원·출처·메커니즘·상태 ⏳)
- [ ] `js/data.js` `GAMES`에 항목 추가 (`id`, `name`, `sub`, `players`, `playersLabel`, `genres`, `roundLabel`, `desc`, `playable`, `phase`, `rules`)
- [ ] `js/games/<id>.js` 작성 — `mount(root, params, ctx)` → `{ destroy }`
- [ ] `js/main.js` 라우터에 `else if (id === '<id>') current = mount...(screen, params, gameCtx)`
- [ ] `sw.js`의 `CORE`에 파일 추가
- [ ] `js/data.js`의 `APP_VERSION` + `sw.js`의 `VERSION` 갱신
- [ ] AI 모드 / 돌려쓰기 모드 / 온라인 모드 셋 다 동작 확인 (온라인 좌석 옵션은 `js/views/online.js` `MATCH_DEFAULTS`)
- [ ] `ROADMAP.md` §7.1 상태를 ✅로, §7.2 총괄표 숫자 갱신

---

## 7. 아바타 리뉴얼 작업 지침 (v4.7.0~v4.7.1 **적용 완료** · 이후 참조용 · `ROADMAP.md` §11 요약)

> **2026-12-01 소유자 확정: 방식은 「풀세트 스킨 + 모자」(폴짝 스타일)다.** 그림은 이미 `assets/avatar/`에 커밋되어 있으니 **새로 그리지 말고 불러오기만 한다.** 규격·파일 목록은 `assets/avatar/README.md`, 사양은 `ROADMAP.md` §11.12, 작업 순서는 이 문서 §7.4.

### 7.1 목표
- **전신/반신 SD 2.5D 캐릭터 본체** + 슬롯별 의상 레이어(상의·하의·모자·망토·신발·무기·소품).
- 뱃지형 초상은 **작은 자리(≤48px)의 프로필 아이콘으로만** 남긴다.

### 7.2 작업 순서
1. **에셋 규격** — 512×768 고정 캔버스, 발바닥 y=744, 투명 WebP(q≈90), 전 파츠 동일 포즈(정면 3/4, 팔 내림). §11.6 표를 그대로 따른다.
2. **파츠 매니페스트** — `js/core/avatar2-parts.js` 신규. `{ id, slot, name, kind, price, unlock?, img }`. 슬롯: `body·skin·hair·face·top·bottom·shoes·hat·cape·weapon·accessory`.
3. **렌더러** — `renderAvatarSVG(raw, { size, cls })` **시그니처 유지**, 내부만 레이어 `<img>` 스택으로 교체. z-order는 §11.3 표 고정.
4. **의상실 UI** — `openAvatarModal` 탭을 `캐릭터 / 의상 / 프레임·배경 / 보유·해금`으로 재구성. 상단 전신 미리보기 220px.
5. **마이그레이션** — `store.js` `normalize()`에서 v1 → v2 1회 변환(§11.8). 보유 아이템 손실 0.
6. **검증** — §11.10 체크리스트 전부.

### 7.3 절대 하지 말 것
- 게임 로직·전적 스키마·지갑 경로를 아바타 명목으로 바꾸지 않는다.
- 기존 초상 이미지를 원형으로 크게 키워 "전신 캐릭터"라고 하지 않는다.
- 방송 캐릭터·의상 복제, 실사풍 이미지, 상표·로고를 넣지 않는다.
- 첫 릴리스에서 파츠 33종(§11.5)을 넘기지 않는다.
- **아바타·의상실 캐릭터를 SVG·캔버스 도형으로 새로 그리지 않는다.** `assets/avatar/`의 PNG를 쓰지 않고 코드로 그린 캐릭터는 개편이 아니다(§7.4).

### 7.4 PNG 에셋 방식 작업 순서 (2026-12-01 확정 · **v4.7.0에서 적용 완료**)

**들어온 것**: `assets/avatar/skins/*.png` 6장(수련 도복·청옥 도포·골드 턱시도·용린 갑주·명탐정 코트·아레나 전략가) + `assets/avatar/hats/*.png` 4장(미니 왕관·탐정 베레모·게이밍 헤드셋·별빛 마법사 모자). 모두 **512×512 투명 PNG**, 캐릭터 높이 340px·발바닥 y=494·몸 중심 x=256으로 좌표가 완전히 같다.

1. `git pull` 로 PNG를 받는다. **파일을 수정·리사이즈·재저장하지 않는다.**
2. **매니페스트**: `js/core/avatar-skins.js`(신규)에 스킨·모자 목록을 만든다.
   ```js
   export const SKINS = [
     { id: 'dobok', name: '수련 도복', kind: 'free', price: 0, img: './assets/avatar/skins/skin_dobok.png' },
     { id: 'dopo', name: '청옥 도포', kind: 'shop', price: 180, img: './assets/avatar/skins/skin_dopo.png' },
     /* tuxedo · dragon(한정) · detective · strategist */
   ];
   export const HATS = [
     { id: 'none', name: '모자 없음', kind: 'free', price: 0, img: null },
     { id: 'crown', name: '미니 골드 왕관', kind: 'shop', price: 150, img: './assets/avatar/hats/hat_crown.png' },
     /* beret · headphones(한정) · wizard */
   ];
   export const DEFAULT_LOOK = { skin: 'dobok', hat: 'none' };
   ```
3. **합성**: 스킨 `<img>` 1장 + 모자 `<img>` 1장을 겹친다. 마크업·CSS는 `assets/avatar/README.md`의 `.ma-avatar.av-png` 그대로. 모자 없으면 `<img>`를 렌더하지 않는다.
4. **모션**: CSS 키프레임으로 숨쉬기(scaleY 1.00↔1.02, 3.2s)·바운스(translateY 0↔-4px)·기울기(rotate ±2deg). 스킨과 모자가 **같은 부모**에 있어야 같이 움직인다. `transform-origin: 50% 100%`, `prefers-reduced-motion`에서는 끈다.
5. **적용 위치**: 의상실 미리보기(220px) → 로비 아바타 스트립(96~120px) → 온라인 대기실·좌석(72~96px) → 게임 결과·전적 카드. 작은 자리(≤48px)만 기존 `renderAvatarBadge()` 뱃지 폴백.
6. **저장·마이그레이션**: `localStorage` `mind_arena_v1` → `players.look = { skin, hat }` 추가. 기존 `avatar`(v2 11슬롯)·`wardrobe`는 지우지 말고, 첫 실행 시 `top`/`hat` id를 가장 가까운 스킨·모자로 매핑해 `look`을 1회 만든다(보유 아이템 손실 0).
7. **상점·해금**: 기존 `evaluateItemStatus` 규칙을 그대로 재사용한다(코인 C 구매 · 한정판은 시즌 피크/승수 조건). 가격은 `ROADMAP.md` §11.12 표를 쓰고 **임의로 바꾸지 않는다.**
8. **마무리**: `sw.js` `CORE`에 PNG 10장 등록 + `APP_VERSION`/`VERSION` 갱신(예: `v4.7.0`), `ROADMAP.md` §11.12 체크리스트 갱신, 390×844에서 가로 넘침 0·콘솔 에러 0 확인.

> 새 스킨·모자가 필요하면 직접 그리지 말고 `ROADMAP.md` §11.12 "필요 에셋"에 적어 피클에게 넘긴다. 그림은 피클 담당, 코드는 이쪽 담당이다.

---

## 8. 다음 작업 대기열 (2026-12-09 현행 · 상세는 `GEMINI_NEXT_TASKS.md`)

> 게임 확장(트랙 A)은 **Phase 19 4종으로 62종 완료**(v7.21.0). 지금은 **Phase 20(신규 4종 → 66종) + 트랙 B(품질·운영)** 이다.

1. **Phase 20 (지금 할 작업)** — `GEMINI_NEXT_TASKS.md` Phase 20: 20-1 룰 대조표(`ROADMAP.md` §7.9) → 20-2~20-5 신규 4종(`wallgo2`·`chainauction`·`suspicionbet`·`elevator`, 1종 = 1 커밋 + 마이너 버전) → 20-6 전수 390/360 66종 ALL-PASS · 멀티 온라인 2탭 9종 · impeccable 0건
2. **작업 8 잔여** — 8-2 시즌 2 무배포 전환(코드 완료 · **소유자 DB `__seasons/current` 전환만 남음**) · 8-3 아바타 시즌 2(PNG 입고 후 매니페스트 등록) · 8-4 온라인 잔여
3. **트랙 B 운영 3단계** — Google 로그인 연동·정산 서버 검증·오리지널 명칭 전환(공개 출시, Phase 8 최종). 설계는 `docs/design-public-launch.md`에 있다
4. **추가 게임은 Phase 20 이후 동결** — 새 게임은 소유자가 새로 지정할 때만(임의 추가 금지)

착수 전 `ROADMAP.md` §10(열린 질문)과 §3.4(미확정 값)를 확인하고, 소유자 결정 없는 값은 임의로 정하지 않는다.

---

## 9. 하지 말 것

- 방송 프로그램명·로고·고유 게임명·BGM·출연진 이미지를 새로 넣지 않는다. (`ROADMAP.md` §6)
- 포인트를 현금 환전·양도 가능한 재화로 설계하지 않는다.
- `mind_arena/` 밖의 Firebase 데이터·보안 규칙을 수정하지 않는다.
- 사용자 확인 없이 전적 초기화·이름 변경을 실행하지 않는다.
- `sw.js`를 cache-first로 바꾸지 않는다.
