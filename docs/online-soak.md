# MIND ARENA — 온라인 장시간·재접속·관전 소크 실측 리포트 (Phase 21-B · v7.27.0)

> **측정일**: 2026-12-16
> **대상 버전**: `v7.27.0` (`APP_VERSION` = `sw.js` `VERSION`)
> **실행 환경**: Windows 11 · Python `http.server 5173` · Chromium Headless (Playwright) · Firebase Realtime Database (`korea-land-4e0c2`, `?dev=1` 랭킹 미오염 모드) · 390×844 / 360×779 뷰포트

---

## 1. 8인 방 소크 하네스 실측 (`dev/preview.html?soak=1`)

- **시나리오**: 방 1개(`elevator`, 8석 = 사람 1 + AI 7, 매 턴 30초 타이머) → **3판 연속 자동 완주**, 1판 2라운드에 **네트워크 끊김 1회**, 1판 3라운드(타이머 경과 후)에 **전체 새로고침 1회** 주입 → 방 정리 후 `stateB` 구독 해제 누수 점검.
- **실측 방 코드**: `GS8S73`

| 측정 항목 | 기준 | 실측값 | 판정 |
|---|---|---|---|
| 연속 완주 | 3판 / 3판 | **3 / 3판** (각 7라운드: 4,761ms · 11ms · 12ms) | ✅ PASS |
| 끊김 주입 → 복원 시간 | < 2,000ms · 배너 해제 | **0ms** (`#net-status` 즉시 해제) | ✅ PASS |
| 새로고침 주입 → 복원 시간 | < 2,000ms | **1,142ms** | ✅ PASS |
| 라운드 스냅샷 복원 | 동일 라운드 유지 | **3R → 3R** (`stateB` 재적용) | ✅ PASS |
| 턴 타이머 남은 시간 복원 | 처음부터(30s) 재시작 금지 | **23초 → 22초** (남은 시간 유지) | ✅ PASS |
| `actSeq` 되감기 | 0건 | **0건** | ✅ PASS |
| 평균 프레임(FPS) | > 30fps | **59fps** | ✅ PASS |
| `stateB` 구독 해제 누수 | 0건 (`activeSession: false`) | **0건** (`stateListeners: 0`, `fbUnsubs: 0`) | ✅ PASS |
| 콘솔 오류 | 0건 | **0건** | ✅ PASS |

---

## 2. 호스트 · 게스트 · 관전자 새로고침 3×3 매트릭스

- **실측 방 코드**: `VYLD5Z` (진행 중·대기실), `2B3H5K` (7라운드 완주 후 종료 방)
- **메커니즘**: `sessionStorage` `'ma_room'` (`{ room, seat, role, updatedAt }`) 기반 자동 재입장(`resumeRoomDetailed`) · `createActSync` 호스트/게스트/관전자 단조 `actSeq` 유지 · `turn-timer.js` 남은 마감 시각(`ma_tt_<CODE>`) 복원 · 종료/닫힌 방은 `ma_room` 정리 후 `"방이 끝났습니다"` 토스트 1줄 + `#/lobby` 이동.

| 방 상태 \ 역할 | 호스트 (`A`) | 게스트 (`B`) | 관전자 (`SPEC`) |
|---|---|---|---|
| **대기실 (`lobby`) 새로고침** | ✅ 자동 재입장 (`#/room/CODE`, 시작 버튼 유지) | ✅ 자동 재입장 (`#/room/CODE`, 준비 상태 유지) | ✅ 자동 재입장 (`#/room/CODE`, 관전 대기 유지) |
| **진행 중 (`playing`) 새로고침** | ✅ **1,102ms** · `stateB`+타이머 복원 · 배너 해제 | ✅ **1,100ms** · `stateB`+`priv/B` 재구독 · 배너 해제 | ✅ **1,115ms** · `stateB` 재적용 · `priv/*` 구독 **0건** |
| **종료 방 (`ended`) 새로고침** | ✅ 재입장 차단 · `"방이 끝났습니다"` 토스트 → `#/lobby` | ✅ 재입장 차단 · `"방이 끝났습니다"` 토스트 → `#/lobby` | ✅ 재입장 차단 · `"방이 끝났습니다"` 토스트 → `#/lobby` |

---

## 3. 관전 모드 마감 검증 (3케이스 + 호스트 이탈)

| 케이스 | 검증 내용 | 콘솔 오류 | 판정 |
|---|---|---|---|
| 관전자 입장 | 진행 중 방 관전 입장 → `#ma-spec-bar` 표시 · `privListeners === 0` (마스킹 유지) | 0 | ✅ PASS |
| 관전자 나가기 | `#ma-spec-leave` 클릭 → 세션·배너·관전 바 정리 후 `#/online` 복귀 | 0 | ✅ PASS |
| 관전자 새로고침 | `ma_room`(`role: 'spectator'`)으로 자동 재입장 · `privListeners === 0` 유지 | 0 | ✅ PASS |
| 호스트 이탈(유령 화면 방지) | 호스트 방 종료/이탈(`meta.status === 'closed'` 또는 `abandon.seat === 'A'` 또는 15초 오프라인) → 관전 세션 자동 정리 + 토스트 + `#/online` | 0 | ✅ PASS |

---

## 4. 2탭 온라인 (`?dev=1&tab=0/1`) · 전수 벤치 · Impeccable 요약

| 검증 항목 | 결과 |
|---|---|
| `elevator` 2탭 + 관전자 (방 `2B3H5K`) | 7라운드 완주(호스트·게스트·관전자 모두 결과 카드 도달) · `stateB` `targets`/`calls` 미노출 · 관전자 `priv` 0 · 콘솔 0 |
| `wallgo2` 2탭 (방 `53R4XG`) | 시작·보드 동기화 정상 · 게스트 명시적 이탈 → 호스트 몰수승 카드 표시 · 로컬 전적 정산 **1회** · 콘솔 0 |
| `dev/preview.html?bench=1` (390×844) | **66/66 ALL-PASS** (107/107 체크포인트 · 넘침 0 · 클립 0 · 콘솔 0 · `GAMES.length === 66`) |
| `dev/preview.html?bench=1&w=360` (360×779) | **66/66 ALL-PASS** (107/107 체크포인트 · 넘침 0 · 클립 0 · 콘솔 0) |
| `npx impeccable detect` (정적 + 390×844 4라우트 + 1280×800) | **6/6 대상 전부 exit 0** (anti-pattern 0건) |
