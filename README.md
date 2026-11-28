# MIND ARENA — 두뇌·심리전 아케이드

더 지니어스 · 데블스플랜 · 소사이어티 · 데스게임류 **두뇌/심리전 게임 아케이드**.
빌드 도구 없이 정적 파일(HTML + CSS + ES Modules)만으로 동작하며, GitHub Pages에 그대로 배포됩니다.

- **라이브**: https://hyosungkwon.github.io/mind-arena/
- **저장소**: https://github.com/hyosungkwon/mind-arena

---

## 지금 플레이 가능 (Phase 1)

| 게임 | 인원 | 핵심 |
|---|---|---|
| **흑과 백** | 2인 | 0~8 타일 9장. 선공은 색만 공개, 상대 숫자는 경기 종료까지 비공개. 9라운드 승점제. |
| **인디언 포커** | 2인 | 1~10 두 벌. 내 카드는 못 보고 상대 카드만 보는 베팅 심리전. 20칩 · 10라운드. |

두 게임 모두 **AI 대전**(신중형 / 공격형 / 블러핑형)과 **한 기기 돌려쓰기**(프라이버시 커튼)를 지원합니다.

## 주요 기능

- **로비**: 인원 필터(전체 / 1인 / 2인 / 3~4인 / 5인+)와 Phase 2~4 준비 중 게임 미리보기
- **전적 관리**: 총 경기 · 승/패/무 · 승률 · 현재 연승 · 최고 연승 · 모드별(AI/돌려쓰기) · 게임별 · 최근 14경기 · 초기화
- **플레이어 이름**: AI 대전 / 돌려쓰기 P1·P2 이름 편집 (localStorage)
- **규칙서**: 로비 카드와 게임 헤더 어디서든 모달로 확인
- **추리 엔진**: 흑과 백 — 공개 정보(선공 색·승패)만으로 상대 남은 패의 확률분포를 베이즈 필터링
- **경기 설정 시트**: 시작 전에 대전 방식 · AI 성향 · 매 턴 제한시간(무제한/15/30/60초) · 게임별 옵션(흑과 백 상대 숫자 공개, 인디언 포커 시작 칩·종료 조건)을 고르고, `바로 시작`으로 지난 설정 그대로 입장
- **매 턴 제한시간**: 차례가 오면 헤더에 카운트다운 배지와 진행 바(10초 이하 주황, 5초 이하 빨강). 시간 초과 시 흑과 백은 남은 타일 자동 제출, 인디언 포커는 자동 체크/다이. 한 기기 돌려쓰기는 프라이버시 커튼을 넘긴 뒤 시작하고, 규칙서 모달·탭 전환 중에는 멈춥니다.
- **PWA**: 오프라인 캐시 + 홈 화면 설치

## 구조

```
index.html
manifest.json
sw.js                    # network-first 서비스 워커
css/
  base.css               # 토큰·레이아웃 셸·공용 컴포넌트
  lobby.css              # 히어로·필터·게임 카드
  game.css               # 게임 셸·흑과 백·인디언 포커
  stats.css              # 전적 화면
js/
  main.js                # 부트스트랩 · 해시 라우터 · 설정
  data.js                # 게임 카탈로그 · 규칙서 · 버전
  core/
    store.js             # localStorage 상태 (전적·이름·설정)
    stats.js             # 전적 집계
    ui.js                # 토스트 · 모달 · 커튼 · 아이콘
    sfx.js               # WebAudio 효과음
    belief.js            # 흑과 백 추리 엔진
    turn-timer.js        # 매 턴 제한시간 카운트다운
  views/
    lobby.js             # 로비 화면
    stats.js             # 전적 화면
  games/
    blackwhite.js        # 흑과 백
    indianpoker.js       # 인디언 포커
```

## 로컬 실행

ES Modules를 쓰므로 `file://`로 열면 동작하지 않습니다. 간단한 정적 서버로 여세요.

```bash
python -m http.server 5173
# http://localhost:5173
```

### 모바일 뷰 미리보기
`dev/preview.html`은 앱을 390×844 아이프레임에 띄워 폰 화면 그대로 확인하는 페이지입니다.
- https://hyosungkwon.github.io/mind-arena/dev/preview.html
- 특정 화면: `dev/preview.html?h=%23/game/blackwhite%3Fmode%3Dai` (`h` = 앱 해시)

## 배포

`main` 브랜치 루트가 그대로 GitHub Pages로 배포됩니다. 빌드 단계는 없습니다.

```bash
git pull --rebase
git add -A
git commit -m "feat(v1.0.1): ..."
git push origin main
```

## 로드맵

- **Phase 1 (완료)** — 로비/전적/규칙 · 흑과 백 · 인디언 포커
- **Phase 2** — 양면 포커 · 결합 · 같은 그림 찾기 · 산수 퍼즐
- **Phase 3** — 십이장기 · 베팅 가위바위보 · 모노레일 · 콰트로
- **Phase 4** — 서바이벌 윷놀이 · 마이너리티 게임 · 게임 오브 소사이어티 · 메멘토
