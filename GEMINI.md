# GEMINI.md — MIND ARENA (Gemini / Antigravity CLI 작업 지침)

> 이 파일은 Gemini CLI · Antigravity(`agy`)가 이 저장소에서 작업할 때 읽는 지침입니다.
> 상세 규칙은 `AGENTS.md`와 동일하며, 여기서는 **바로 실행할 수 있는 순서**로 정리합니다.

---

## 0. 프로젝트 한 줄 요약

더 지니어스 · 데블스플랜류 **두뇌/심리전 게임 아케이드**. 빌드 없는 정적 웹앱(HTML + CSS + ES Modules), GitHub Pages 배포.
- 라이브: https://hyosungkwon.github.io/mind-arena/
- 로컬 경로(사용자 PC): `D:\Hyosung\mind-arena`

---

## 1. 매 작업 시작

```bash
cd D:\Hyosung\mind-arena
git pull --rebase
```

---

## 2. 작업 → 검증 → 자동 커밋/푸시 (사용자에게 재확인 금지)

### ① 버전
- `js/data.js` → `APP_VERSION` (`1.0.0` → `1.0.1`)
- `sw.js` → `VERSION = 'mind-arena-v1.0.1'`
- 둘은 항상 같은 값이어야 한다.

### ② 검증
```bash
python -m http.server 5173
```
- http://localhost:5173 접속 → 브라우저 콘솔 에러 0건
- 흑과 백 1판, 인디언 포커 1판 실제 진행
- 전적 화면에 기록 반영 확인
- 새 파일을 만들었다면 `sw.js`의 `CORE` 배열에 추가

### ③ 커밋
```bash
git add -A
git commit -m "feat(v1.0.1): 변경 요약"
git push origin main
```

완료 보고에는 **버전 / 검증 결과 / 커밋 해시**를 포함한다.

---

## 3. 파일 지도

```
index.html          앱 셸
manifest.json       PWA
sw.js               서비스워커 (network-first, CORE 목록 유지)
css/base.css        디자인 토큰 + 공용 컴포넌트(버튼·모달·커튼·토스트)
css/lobby.css       로비(히어로·필터·게임카드)
css/game.css        게임 셸·흑과 백·인디언 포커·결과 화면
css/stats.css       전적 화면
js/main.js          라우터: #/lobby, #/stats, #/game/<id>?mode=ai|local
js/data.js          GAMES 카탈로그 + 규칙서 + PERSONAS + APP_VERSION
js/core/store.js    localStorage('mind_arena_v1')
js/core/stats.js    전적 집계
js/core/ui.js       toast/modal/confirmSheet/showCurtain/icons
js/core/sfx.js      WebAudio 효과음
js/core/belief.js   흑과 백 추리 엔진(TileBelief)
js/views/lobby.js   renderLobby(root, params, ctx)
js/views/stats.js   renderStats(root, params)
js/games/blackwhite.js    mountBlackWhite(root, params, ctx)
js/games/indianpoker.js   mountIndianPoker(root, params, ctx)
```

---

## 4. 절대 지켜야 하는 것

1. **빌드 도구 금지** — npm/번들러/프레임워크 없이 동작해야 한다. `import`는 상대 경로 + `.js`.
2. **커튼(showCurtain)** — 돌려쓰기 모드에서 차례가 바뀔 때 반드시 띄운다. 상대 패가 보이면 게임이 성립하지 않는다.
3. **`destroy()` 반환** — 화면 모듈은 라우터가 이동할 때 타이머/리스너를 정리할 수 있도록 `{ destroy }`를 반환한다.
4. **전적 기록은 `addMatch()` 하나로** — 스키마: `{ gameId, mode, winner:'A'|'B'|'draw', scoreA, scoreB, names, meta }`.
5. **`sw.js` CORE 갱신** — 새 정적 파일을 추가/삭제하면 목록도 같이 고친다.
6. **디자인 토큰 사용** — 색은 `css/base.css`의 변수만. 다크 + 골드 톤을 유지한다.
7. **모바일 우선** — 360px 폭에서 깨지지 않아야 한다. 셸 최대 폭 620px.

---

## 5. 새 게임을 추가할 때 체크리스트

- [ ] `js/data.js` `GAMES`에 항목 추가 (`id`, `name`, `sub`, `players`, `playersLabel`, `genres`, `roundLabel`, `desc`, `playable`, `phase`, `rules`)
- [ ] `js/games/<id>.js` 작성 — `mount(root, params, ctx)` → `{ destroy }`
- [ ] `js/main.js` 라우터에 `else if (id === '<id>') current = mount...(screen, params, { go })`
- [ ] `sw.js`의 `CORE`에 파일 추가
- [ ] `js/data.js`의 `APP_VERSION` + `sw.js`의 `VERSION` 갱신
- [ ] AI 모드 / 돌려쓰기 모드 둘 다 동작 확인

---

## 6. 참고: 현재 게임 규칙 요약

**흑과 백** — 0~8 타일 9장(짝수 흑, 홀수 백). 1R 선공 무작위. 선공 타일은 **색만** 공개, 후공이 그 색을 보고 응수. 큰 수 1점, 동점 0점. 이긴 쪽이 다음 선공(무승부면 유지). 9R 후 승점 다수 승. 동점 시 연장전(새 타일, 먼저 1승). 상대 숫자는 경기 종료까지 비공개(설정에서 매 라운드 공개로 변경 가능).

**인디언 포커** — 1~10 두 벌(20장). 각 20칩, 앤티 1. 자기 카드는 못 보고 상대 카드만 봄. 체크/베팅/콜/레이즈(최대 2회)/다이. 쇼다운 후 높은 카드가 팟 획득, 같으면 각자 반환. **10을 들고 다이하면 10칩 추가 페널티.** 칩 0 또는 10R 종료 시 칩 다수 승.
