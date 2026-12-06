# 설계 문서 — 공개 출시 준비 (Phase 8 최종 · 8-7 · 설계 전용)

> **상태**: **설계 전용(구현·과금·명칭 전환 보류 — 소유자 공개 전환 결정 후 착수)**
> **관련 문서**: `ROADMAP.md` §3.5 · §6 · §8 · `GEMINI_NEXT_TASKS.md` 작업 8-7

---

## 1. Google 로그인 — 익명 `pid` → 영구 계정 무손실 승격 설계

### 1.1 목표
- 현재 Firebase **익명 인증 + `localStorage`의 `pid`(`mind_arena_net_v1`)**로 쌓인 전적·지갑(`P·C·💎`)·시즌 랭킹·의상실(`__wardrobe`)·기록을 **단 1건도 잃지 않고** Google 영구 계정으로 승격한다.
- 승격 중 네트워크 오류·이미 다른 기기에서 연결된 Google 계정 충돌 시 **원래 익명 상태로 즉시 롤백**한다.

### 1.2 Firebase Auth 승격 흐름 (`linkWithPopup` 우선)
```text
[익명 로그인 상태 (uid_anon, local pid)]
   │
   ▼ 사용자가 "Google 계정 연동" 클릭
1. 사전 스냅샷 백업 (localStorage: mind_arena_upgrade_backup_v1)
   - localStorage('mind_arena_v1') 전체
   - 현재 wallet / wardrobe / season 캐시
   │
   ▼
2. linkWithPopup(auth.currentUser, googleProvider) 시도
   ├─ 성공: 동일 auth.uid 유지 + Google 영구 계정 승격 완료!
   │   └─ DB mind_arena/leaderboard/__accounts/{uid} = { pid, provider: 'google', linkedAt }
   │   └─ 이후 새 기기에서 signInWithPopup(googleProvider) 시 __accounts/{uid}.pid 를 조회해
   │      기존 __wallets/{pid} · __wardrobe/{pid} · __season_ranks/{sid}/{pid} 자동 복원
   │
   ├─ 실패(auth/credential-already-in-use):
   │   └─ 이미 다른 기기에 연동된 Google 계정
   │   └─ 사용자에게 선택 모달 제시:
   │      [A] 기존 Google 계정 데이터 불러오기 (현재 기기 로컬 백업 보존 후 pid 교체)
   │      [B] 취소 (익명 상태 그대로 유지 — 손실 0)
   │
   └─ 기타 실패(팝업 차단·네트워크 오류):
       └─ 롤백: 기존 익명 세션·localStorage 일절 변경 없음 + 안내 토스트
```

### 1.3 무손실 이관 대상 데이터 지도 (`mind_arena/` 내부만)
| 영역 | 현재 저장 위치 | 승격·다기기 동기화 방식 |
|---|---|---|
| 로컬 전적·설정·즐겨찾기 | `localStorage['mind_arena_v1']` | 연동 시 `mind_arena/leaderboard/__profiles/{pid}`에 암호화 없는 JSON 요약 백업, 새 기기 로그인 시 `history` ID 기준 합집합 병합 |
| 3재화 지갑 (`P·C·💎`) | `mind_arena/leaderboard/__wallets/{pid}` | `pid` 매핑 유지로 **즉시 그대로 승계** (이중 지급 없음) |
| 시즌 랭킹 | `mind_arena/leaderboard/__season_ranks/{sid}/{pid}` | `pid` 유지로 시즌 랭킹·티어 보존 |
| 의상실 보유 스킨·모자 | `mind_arena/leaderboard/__wardrobe/{pid}` | 이미 합집합(`unionArr`) 클라우드 동기화 구현 완료(`avatar.js:syncWardrobeCloud`) |
| 게임별 최고 기록 | `mind_arena/leaderboard/__game_records/{gid}/{bucket}/{pid}` | `pid` 유지 |

### 1.4 롤백 및 안전장치
- **읽기 먼저, 삭제 금지**: 승격 시 기존 익명 노드(`__wallets/{oldPid}`)를 절대 삭제하지 않는다.
- **실패 시 무변경**: `linkWithPopup`이 실패하거나 사용자가 취소하면 `localStorage`의 `pid`와 전적은 한 바이트도 수정하지 않는다.
- **탈퇴·연동 해제**: 추후 공개 시 `unlink` 또는 계정 삭제 요청 처리 절차를 개인정보처리방침에 명시한다.

---

## 2. 정산 서버 검증 (Cloud Functions) 초안 — **미도입(Spark 요금제 유지)**

> **중요**: Firebase Cloud Functions는 Blaze(종량제) 요금제 전환이 필요하다. **소유자의 공개·과금 승인 전까지는 도입하지 않는다.**

### 2.1 도입 시점 판단 기준
- 무료·지인/가족 공유 단계: 현행 호스트 권한 + `claimMatchSettlement` 1회 정산 잠금 + 일일 5판 상한으로 충분.
- 외부 공개(DAU 100+ 또는 시즌 실물/유료 상품 연계 시): 클라이언트 조작 방지를 위해 Cloud Functions 도입 검토.

### 2.2 예상 비용 (Blaze 무료 할당량 기준)
- 월 200만 호출 · 400,000 GB-초 무료(Firebase Functions v2 기준).
- DAU 200명 × 일 5판 = 월 30,000판 정산 → **월 호출 ~30,000건(무료 한도의 1.5%)**, 예상 과금 **$0~1/월 이하**(단, 트래픽 폭주 대비 예산 알림 $5 상한 필수 설정).

### 2.3 서버 검증 항목 초안 (`onMatchEnd` / `settleMatch` Callable)
1. **참가자 신원 검증**: `context.auth.uid`가 `rooms/{code}/meta/seats`의 실제 참가자인지 확인.
2. **1회 정산 보장**: `settlements/{roomCode}_{startedAt}` 트랜잭션으로 중복 정산 차단.
3. **포인트 증감 상한 검증**:
   - 참가 포인트(`stake`)가 허용 목록(`0 | 50 | 200`)인지 확인.
   - 양쪽 지갑 잔액이 `stake` 이상인지 서버에서 직접 확인 후 차감/가산.
   - 같은 상대 일일 5판 상한을 서버 원장 기준으로 강제.
4. **시즌 랭킹 정합성**:
   - `__seasons/current` 및 `startAt <= now < endAt`를 서버 시각으로 판정.
   - 종료된 시즌에는 포인트 기록 차단.
   - 클라이언트에서 `__wallets`, `__season_ranks` 직접 쓰기 금지(`.write: false`), Functions Admin SDK만 쓰기 허용.
5. **어뷰징 탐지**: 10초 미만 초단기 반복 몰수/항복 패턴 자동 무효 처리(0P 정산).

---

## 3. 이용약관 · 개인정보처리방침 초안 (공개 출시용)

> 아래 초안은 서비스 공개 시 `index.html` 설정 모달 및 별도 안내 페이지에 반영할 표준 문안이며, 상업 출시·스토어 등록 전 최종 법률 검토를 권장한다.

### 3.1 이용약관 핵심 조항 (초안)
1. **서비스 성격**: MIND ARENA는 두뇌·추리·심리전 기반의 비상업/엔터테인먼트 웹 게임 아케이드이다.
2. **비현금 가상 재화 고지 (필수 불변 원칙)**:
   - 앱 내 모든 재화 — **대전 포인트(P)**, **아레나 코인(C)**, **스타 젬(💎)**, 게임 내 칩·골드 — 는 게임 진행, 랭킹, 순수 치장(아바타·의상) 목적의 **비현금 가상 재화**이다.
   - 어떠한 경우에도 **현금 환전, 외부 거래, 타인 양도, 경품 교환**을 지원하지 않으며, 재산적 가치를 가지지 않는다.
3. **공정 플레이 및 제재**:
   - 비정상적 스크립트, 데이터 변조, 어뷰징(반복 고의 패배 등)이 확인될 경우 사전 통보 없이 랭킹 제외·기록 초기화·이용 제한 조치를 할 수 있다.
4. **서비스 변경 및 종료**:
   - 시즌 일정, 게임 밸런스, 랭킹 규칙은 운영상 필요에 따라 변경될 수 있으며, 시즌 종료 시 시즌 포인트는 초기화되고 보유 지갑(P·C·💎)은 이월된다.

### 3.2 개인정보처리방침 핵심 조항 (초안)
1. **수집 항목**:
   - 현재(익명 모드): 사용자가 직접 입력한 닉네임, Firebase 익명 인증 식별자(UID), 게임 전적·포인트·시즌 랭킹·아바타 설정. (이메일·전화번호·실명 등 개인식별정보 미수집)
   - 향후(Google 로그인 선택 시): Google 계정 기본 식별자(UID) 및 연동 여부(이메일 주소는 계정 복구 확인 외 마케팅 미사용).
2. **수집 및 이용 목적**:
   - 실시간 온라인 방 매칭, 랭킹·시즌 집계, 지갑·의상실 데이터 동기화, 부정 이용 방지.
3. **보관 위치 및 위탁**:
   - 기기 로컬 저장소(`localStorage`/`sessionStorage`) 및 Google Firebase Realtime Database / Authentication.
4. **이용자의 권리 및 삭제**:
   - 로컬 전적은 앱 내 `전적 관리 > 전적 초기화` 또는 브라우저 데이터 삭제로 언제든 즉시 제거할 수 있다.
   - 온라인 랭킹·계정 데이터 삭제 요청 시 운영자 문의 채널을 통해 지체 없이 파기한다.
5. **아동 보호 및 쿠키**:
   - 광고 추적 쿠키나 제3자 마케팅 SDK를 사용하지 않는다.
