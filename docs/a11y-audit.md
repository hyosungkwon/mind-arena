# MIND ARENA 접근성·모바일 사용성 감사 리포트 (`v7.28.0`)

- **측정일**: 2026-12-16
- **도구**: `dev/a11y-scan.html` (390×844 기준, 66종 전체 + 공유 UI 7영역)
- **휴리스틱 명시**: `colorOnlyHints`는 `.red/.blue/.green/.gold/.black/.white/.c-*` 등 색 클래스 중 보조 문자·도형 표기가 없는 요소를 자동 집계하는 **휴리스틱 지표**입니다. `gradation`(그라데이션)처럼 배치/플레이 안내에 색 이름과 범위가 이미 병기된 게임은 이번 보강 대상에서 제외했습니다.

## 1. 공유 UI 수정 결과 (필수)

| 영역 | 수정 전 smallTargets | 수정 후 smallTargets | 아이콘 라벨 누락 | 비고 |
|---|---:|---:|---:|---|
| `topbar` | 3 | **0** | **0** | `.brand`·`.icon-btn` 44×44px 적용 |
| `tabbar` | 0 | **0** | **0** | 기준 충족 유지 |
| `lobby` | 286 | **0** | **0** | 히어로 버튼·검색·툴버튼·필터칩·컴팩트 카드 버튼/즐겨찾기·푸터 링크 44px 적용 |
| `shopModal` | - | **0** | **0** | `.modal-close` 44×44px 적용 |
| `ranking` | 1 | **0** | **0** | `.btn-sm` 44px 적용 |
| `online` | 6 | **0** | **0** | `.wc-share-btn`·`.seg button`·`.pub-refresh-btn`·`.rank-toggle button` 44px 적용 |
| `gameHeader` | 2 | **0** | **0** | `.ghead-back`·`.icon-btn` 44×44px 적용 |

- **모달/토스트/커튼 ARIA**: `openModal`(`role="dialog"`, `aria-modal="true"`), `toast`(`role="status"`, `#toast-host aria-live="polite"`), `showCurtain`(`role="dialog"`, `aria-modal="true"`, `aria-label` 보강).
- **모션 저감(`prefers-reduced-motion: reduce`)**: `js/core/fx.js` `celebrate()`/`defeat()`에서 파티클(`.fx-conf`) 생성 중단 및 `.is-reduced` 정적 표시, `css/base.css`에서 `.fx-overlay`/배경 애니메이션 정지 확인(`particles=0`, `animationName=none`).

## 2. 색 의존 1차 보강 게임 (5종)

1. **균형의 만칼라 (`mancala`)**: 3색 구슬 점(`.mc-dot`)에 도형(`●`/`▲`/`■`) 및 `aria-label` 병기, 창고 범례(`🔴●`/`🔵▲`/`🟡■`) 일치.
2. **흑과 백 (`blackwhite`)**: 추리 노트 칸(`.inf-cell`)에 `흑`/`백` 문자 및 `aria-label` 병기.
3. **더블스 플랜 (`doubleplan`)**: 상대 남은 블록(`.dp-back`)에 `적`/`흑` 문자 및 `aria-label` 병기.
4. **베팅 흑과 백 (`betblackwhite`)**: 타일(`.bbw-tile`)에 `흑`/`백` 보조 문자 및 `aria-label` 병기.
5. **수식 신호등 (`formula`)**: 기록 칸(`.ft-cell`)·상대 신호등 점(`.ft-dot`)·범례에 `●`(정답)/`▲`(위치)/`✕`(없음) 도형 및 `aria-label` 병기.

## 3. 66종 게임별 감사 결과 표

> 수정하지 않은 게임별 작은 터치 요소(게임 보드 셀·소형 키패드 등) 및 남은 항목은 숨기지 않고 **남음**으로 기록했습니다.

| # | 게임 | small | label | colorOnly* | 비고 |
|---:|---|---:|---:|---:|---|
| 1 | 흑과 백 (`blackwhite`) | 0 | 0 | 0 | 1차 색 보강 완료 (추리 노트 흑/백 문자 + aria-label 병기) |
| 2 | 흑과 백 II (`blackwhite2`) | 8 | 0 | 0 | 남음: small 8(button.bw2-preset(49x40), button.bw2-preset(49x40)) |
| 3 | 시크릿 넘버 (`secretnumber`) | 0 | 0 | 0 | 양호 |
| 4 | 인디언 홀덤 (`indianholdem`) | 0 | 0 | 0 | 양호 |
| 5 | 그라데이션 (`gradation`) | 10 | 0 | 14 | 배치/안내에 색 문자 이미 병기(미수정 · 남음) / 남음: small 10(button.gd-cube(32x44)) |
| 6 | 수식 신호등 (`formula`) | 27 | 6 | 0 | 1차 색 보강 완료 (신호등 ●/▲/✕ + aria-label 병기) / 남음: small 27(button.ft-cell.is-input(33x38)) · label 6(button.ft-key.is-op) |
| 7 | 기억의 미로 (`memorymaze`) | 4 | 0 | 0 | 남음: small 4(button.mmz-dir.up(40x38), button.mmz-dir.left(40x38)) |
| 8 | 더블스 플랜 (`doubleplan`) | 0 | 0 | 0 | 1차 색 보강 완료 (상대 남은 블록 적/흑 문자 + aria-label 병기) |
| 9 | 망각의 지뢰 (`mineforget`) | 121 | 0 | 0 | 남음: small 121(button.mf-cell.is-treasure(29x29), button.mf-cell(29x29)) |
| 10 | 러브 윈즈 올 (`lovewins`) | 0 | 0 | 0 | 양호 |
| 11 | 컬러 링크 (`colorlink`) | 0 | 0 | 0 | 양호 |
| 12 | 인디언 포커 (`indianpoker`) | 0 | 0 | 0 | 양호 |
| 13 | 양면 포커 (`twosidepoker`) | 0 | 0 | 0 | 양호 |
| 14 | 결! 합! (`gyeolhap`) | 0 | 0 | 0 | 양호 |
| 15 | 같은 그림 찾기 (`samepicture`) | 0 | 0 | 0 | 양호 |
| 16 | 산수 퍼즐 (`mathpuzzle`) | 0 | 0 | 0 | 양호 |
| 17 | 십이장기 (`twelve`) | 0 | 0 | 0 | 양호 |
| 18 | 예측 가위바위보 (`betrps`) | 0 | 0 | 0 | 양호 |
| 19 | 모노레일 (`monorail`) | 0 | 0 | 0 | 양호 |
| 20 | 콰트로 (`quattro`) | 50 | 0 | 0 | 남음: small 50(button.ghead-rule(16x6), button.qt-cell(43x43)) |
| 21 | 서바이벌 윷놀이 (`yut`) | 1 | 0 | 0 | 남음: small 1(button.ghead-rule(16x6)) |
| 22 | 마이너리티 게임 (`minority`) | 1 | 0 | 0 | 남음: small 1(button.ghead-rule(16x6)) |
| 23 | 게임 오브 소사이어티 (`society`) | 1 | 0 | 0 | 남음: small 1(button.ghead-rule(16x6)) |
| 24 | 메멘토 (`memento`) | 1 | 0 | 0 | 남음: small 1(button.ghead-rule(16x6)) |
| 25 | 벽바둑 (`wallgo`) | 0 | 0 | 0 | 양호 |
| 26 | 마이너스 경매 (`minusauction`) | 0 | 0 | 0 | 양호 |
| 27 | 보석 경매 (`gemauction`) | 0 | 0 | 0 | 양호 |
| 28 | 경매 빙고 (`auctionbingo`) | 0 | 0 | 0 | 양호 |
| 29 | 별자리 게임 (`constellation`) | 0 | 0 | 1 | 남음: colorOnly 1(span.cs-sky-ico) |
| 30 | 사기 경마 (`fakederby`) | 5 | 0 | 0 | 남음: small 5(button.fd-sec-btn.is-sel(61x31), button.fd-sec-btn(61x31)) |
| 31 | 스파이 / 마피아 (`spymafia`) | 6 | 0 | 0 | 남음: small 6(button.sm-tbtn.is-sel(160x40), button.sm-tbtn(160x40)) |
| 32 | 바이러스 게임 (`virusgame`) | 5 | 0 | 0 | 남음: small 5(button.sm-tbtn.is-sel(160x40), button.sm-tbtn(160x40)) |
| 33 | 규칙 레이스 (`rulerace`) | 0 | 0 | 0 | 양호 |
| 34 | 부패 경찰 (`corruptcops`) | 2 | 0 | 0 | 남음: small 2(button.sm-tbtn.is-sel(160x40), button.sm-tbtn(160x40)) |
| 35 | 포인트 오목 (`pointgomoku`) | 82 | 0 | 0 | 남음: small 82(button.pg-cell(35x35), button.pg-cell.can-tap(35x35)) |
| 36 | 카드 장기 (`cardjangki`) | 0 | 17 | 0 | 남음: label 17(button.cj-cell.is-goal, button.cj-cell) |
| 37 | 전략 윷놀이 (`yuttactics`) | 0 | 0 | 0 | 양호 |
| 38 | 베팅 흑과 백 (`betblackwhite`) | 9 | 0 | 0 | 1차 색 보강 완료 (타일 흑/백 문자 + aria-label 병기) / 남음: small 9(button.bbw-tile.is-W(34x49), button.bbw-tile.is-B(34x49)) |
| 39 | 천기누설 (`secretprop`) | 9 | 0 | 0 | 남음: small 9(button.sp-card.col-R(33x53), button.sp-card.col-B(33x53)) |
| 40 | 수식 하이로우 (`formulahighlow`) | 1 | 0 | 0 | 남음: small 1(button.fhl-fbtn.is-sel(163x37)) |
| 41 | 러시안 룰렛 (`russianroulette`) | 0 | 0 | 0 | 양호 |
| 42 | 무거운 13 (`heavy13`) | 0 | 0 | 0 | 양호 |
| 43 | 폭풍의 증권시장 (`stormmarket`) | 0 | 0 | 0 | 양호 |
| 44 | 광부 게임 (`minershare`) | 0 | 0 | 0 | 양호 |
| 45 | 풍요와 기근 (`feastfamine`) | 0 | 0 | 0 | 양호 |
| 46 | 투자와 기부 (`investdonate`) | 0 | 0 | 0 | 양호 |
| 47 | 좀비 게임 (`zombietag`) | 0 | 0 | 0 | 양호 |
| 48 | 신분교환 (`identityswap`) | 0 | 0 | 0 | 양호 |
| 49 | 충신과 역적 (`loyalists`) | 0 | 0 | 0 | 양호 |
| 50 | 호러 레이스 (`monsterrace`) | 10 | 10 | 0 | 남음: small 10(button.btn.btn-ghost(35x44), button.btn.btn-gold(39x44)) · label 10(button.btn.btn-ghost, button.btn.btn-gold) |
| 51 | 숫자 장기 (`numberjangki`) | 0 | 13 | 0 | 남음: label 13(button.nj-cell.is-goal) |
| 52 | 균형의 만칼라 (`mancala`) | 0 | 0 | 0 | 1차 색 보강 완료 (구슬 ●/▲/■ + aria-label 병기) |
| 53 | 시드 포커 (`seedpoker`) | 0 | 0 | 0 | 양호 |
| 54 | 미스터리 거래소 (`mysteryexchange`) | 8 | 8 | 0 | 남음: small 8(button.btn.btn-ghost(35x44), button.btn.btn-gold(39x44)) · label 8(button.btn.btn-ghost, button.btn.btn-gold) |
| 55 | 미스터리 사인 (`mysterysign`) | 4 | 4 | 0 | 남음: small 4(button.btn.btn-ghost(38x44), button.btn.btn-ghost(38x44)) · label 4(button.btn.btn-ghost, button.btn.btn-ghost) |
| 56 | 가넷도둑 (`garnetthief`) | 0 | 0 | 0 | 양호 |
| 57 | 히든 워드 (`hiddenword`) | 43 | 0 | 0 | 남음: small 43(button.hw-cat-btn.is-on(40x27), button.hw-cat-btn(58x27)) |
| 58 | HIT, STAY (`hitstay`) | 0 | 0 | 0 | 양호 |
| 59 | 돼지 저금통 (`piggybank`) | 0 | 0 | 0 | 양호 |
| 60 | 저격 홀덤 (`sniperholdem`) | 0 | 0 | 0 | 양호 |
| 61 | 하나 빼기 (`minusone`) | 0 | 0 | 0 | 양호 |
| 62 | 먹이사슬 (`foodchain`) | 0 | 0 | 0 | 양호 |
| 63 | 벽바둑 2 (`wallgo2`) | 0 | 0 | 0 | 양호 |
| 64 | 체인 옥션 (`chainauction`) | 0 | 0 | 0 | 양호 |
| 65 | 의심 베팅 (`suspicionbet`) | 0 | 0 | 0 | 양호 |
| 66 | 엘리베이터 게임 (`elevator`) | 0 | 0 | 0 | 양호 |

**요약**: 66종 스캔 완료 (콘솔 오류 0건) · 공유 UI smallTargets **0** · 아이콘 버튼 라벨 누락 **0** · 게임 내부 `smallTargets > 0` 남음 22종 · `iconButtonsNoLabel > 0` 남음 6종.
