# 설계 문서 — 좌석별 스냅샷(`stateB/{seat}`) 분리안 (8-4 · 설계 전용)

> **상태**: **설계 전용(구현 보류 — 소유자 승인 후 착수)**
> **관련 문서**: `ROADMAP.md` §2.5 · `GEMINI_NEXT_TASKS.md` 작업 8-4 #4
> **원칙**: `memento`·`minusauction`처럼 기존 마스킹으로 이미 우회한 2건은 그대로 유지하며, 본 문서는 향후 다인 비대칭 정보 게임이 더 늘어날 때를 대비한 구조 설계와 트레이드오프를 정리한다.

---

## 1. 배경 및 현재 구조의 한계

현재 온라인 방(`mind_arena/rooms/{CODE}`)은 두 개의 상태 채널을 사용한다.

| 경로 | 대상 | 특성 |
|---|---|---|
| `stateB` | 게스트 전원(B~H) + 관전자(SPEC) | **단일 노드** — 호스트가 1회 쓰기로 공용 마스킹 스냅샷 배포 |
| `priv/{seat}` | 특정 게스트 1명(B~H) | **좌석별 보조 채널** — 비밀 역할·개인 단서·비밀 카드만 별도 전송 (관전자·타 좌석 미구독) |

### 현재 구조(`stateB` + `priv/{seat}`)로 해결된 것
- `spymafia` · `virusgame` · `corruptcops` · `stormmarket` · `zombietag` · `identityswap` · `loyalists` 등 8인 게임은 **공용 보드는 `stateB`**, **개인 비밀(역할·단서·카드)은 `priv/{seat}`**로 분리해 관전자 유출 0건·쓰기량 최소화를 달성했다.

### 현재 구조의 한계
1. **원자적 동기화 부재**: `stateB`와 `priv/{seat}`가 서로 다른 경로라 라운드 전환 직후 100~300ms 동안 `stateB`는 R2인데 `priv/{seat}`는 R1인 일시적 불일치가 생길 수 있다(게임별 `round` 비교 가드 필요).
2. **좌석별 다른 뷰가 필요한 게임**: 예) 각 플레이어마다 보이는 숫자·손패·시야 범위가 전부 다른 포커/경매/트레이딩 게임에서는 공용 스냅샷 `stateB`에서 모든 개인 값을 지운 뒤 `priv/{seat}`에 별도 스키마를 중복 유지해야 한다.
3. **클라이언트 분기 복잡도**: 게스트가 `onSnapshot`과 `onPrivate`를 따로 합쳐야 한다.

---

## 2. 제안 구조 — `stateB/{seat}` 분리안

### 2.1 DB 경로 설계 (`mind_arena/rooms/{CODE}` 내부만)
```text
mind_arena/rooms/{CODE}/
  meta
  beats/{A..H}
  specs/{pid}
  acts/{pushId}
  statePub            ← 관전자(SPEC) 전용 완전 마스킹 스냅샷 (비공개 값 0건)
  stateBySeat/
    B                 ← 좌석 B 전용 스냅샷 (공용 + B의 개인 패/역할 포함)
    C                 ← 좌석 C 전용 스냅샷
    ...
    H                 ← 좌석 H 전용 스냅샷
```
- **하위 호환**: 기존 `stateB`는 단일 스냅샷 게임(48종)이 계속 사용하고, **`perSeat: true` 옵션을 켠 게임만** `stateBySeat/{seat}` + `statePub`를 쓴다.
- **호스트 API**: `publishSeatStates(builderFn)` — 호스트가 `builderFn(seat)`를 호출해 실제 사람 좌석(`!isBot && seat !== 'A'`)과 `'SPEC'`에 대해 스냅샷을 생성하고, Firebase `update(roomRef, multiPathPatch)` **단일 multi-path update**로 원자적 게시한다.

---

## 3. 비용 및 트레이드오프 분석 (필수 검토)

| 항목 | 현재 (`stateB` 1노드 + 선택적 `priv/{seat}`) | 분리안 (`stateBySeat/{seat}` + `statePub`) |
|---|---|---|
| **호스트 1회 턴 쓰기량** | `stateB` 1건 (약 2~4KB) + 라운드 시작 시 `priv` 1~7건 | 사람 좌석 수 + 관전자 1건 (**최대 8배 쓰기량**, 8인 풀방 시 1턴당 16~32KB) |
| **RTDB 대역폭 (Spark 무료 한도 10GB/월)** | 8인 1판(30턴) ≈ 0.8~1.2MB (월 ~8,000판 여유) | 8인 1판(30턴) ≈ 4~6MB (월 ~1,600판 수준으로 감소) |
| **클라이언트 다운로드량** | 게스트는 `stateB` + 자기 `priv`만 수신 | 게스트는 자기 `stateBySeat/{seat}` 1개만 수신 (**동일 또는 소폭 감소**) |
| **라운드 전환 원자성** | `stateB` / `priv` 2경로 비동기 | 단일 `update()` 호출로 **100% 원자적** |
| **보안 규칙 (RTDB Rules)** | `priv/{seat}` 읽기 제한 가능 | `stateBySeat/{seat}`에 `auth.uid === room.seats[seat].uid` 적용 시 **서버 측 완벽 격리** |
| **코드 복잡도** | 게임마다 `onPrivate` 병합 필요 | 게스트는 `onSnapshot` 1개만 구독 |

### Spark 요금제 기준 실용 절충안 (권장)
1. **전체 게임 일괄 전환 금지** — 1:1 게임(2인)과 공용 보드 게임은 기존 `stateB` 1노드를 그대로 유지한다.
2. **사람 좌석만 쓰기(AI 봇 좌석 제외)** — 8인 방이라도 사람이 2~3명이면 실제 쓰기는 2~3배에 그친다.
3. **관전자가 0명이면 `statePub` 생략** — `session.spectatorCount > 0`일 때만 `statePub`를 갱신한다.
4. **기존 우회 2건 보존** — `memento`·`minusauction`의 현행 마스킹은 검증 완료 상태이므로 변경하지 않는다.

---

## 4. 단계적 마이그레이션 계획 (소유자 승인 시)

1. **1단계 (`js/core/net.js`)**: `publishSeatStates(map)` 및 `openSession` 내 `stateBySeat/{seat}`(관전자는 `statePub`) 선택 구독 추가 — 기존 `stateB`/`priv/{seat}` 100% 하위 호환 유지.
2. **2단계 (신규 다인 비대칭 게임부터 시범 적용)**: Phase 17 이후 새 다인 게임(예: `미스터리 거래소`·`시드 포커`)에 `perSeat: true` 적용 후 8인 부하 측정.
3. **3단계 (공개 출시 시 RTDB 보안 규칙 강화)**: 익명/Google `auth.uid`를 `meta.seats[seat].uid`에 기록하고 `stateBySeat/{seat}`의 `.read` 규칙을 본인 좌석으로 제한(`mind_arena/rooms` 하위만 수정).
