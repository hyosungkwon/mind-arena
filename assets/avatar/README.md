# assets/avatar — 2등신 SD 아바타 PNG 에셋 (v1 · 2026-12-01)

> **이 폴더의 PNG는 손대지 않는다.** 그림 생성·교체는 피클(AI 비서) 담당이고,
> 안티그래비티는 **이미 있는 파일을 불러와 화면에 얹는 코드만** 쓴다.
> 아바타 그래픽을 코드(SVG·캔버스 도형)로 새로 그리지 않는다.

## 방식 — 풀세트 스킨 + 모자 (폴짝 스타일)

- **스킨 1장 = 몸 + 머리 + 얼굴 + 의상 완성본.** 11슬롯 파츠를 조립하지 않는다.
- 그 위에 **모자 1장**을 같은 좌표로 겹친다. 스킨을 바꿔도 모자 위치는 그대로다.
- 모든 파일이 **512×512 정사각 · 투명 PNG**이고, 캐릭터 위치가 파일마다 완전히 같다.

## 파일 목록

### 스킨 (`skins/`)

| 파일 | 이름 | 성격 | 크기 |
|---|---|---|---|
| `skin_dobok.png` | 수련 도복 | 기본(무료) | 57.7KB |
| `skin_dopo.png` | 청옥 도포 | 상점 | 53.5KB |
| `skin_tuxedo.png` | 골드 턱시도 | 상점 | 50.9KB |
| `skin_dragon.png` | 용린 갑주 | 한정 | 38.0KB |
| `skin_detective.png` | 명탐정 코트 | 상점 (모자 없음 → 베레모 얹기) | 53.6KB |
| `skin_strategist.png` | 아레나 전략가 | 상점 (안경 포함) | 52.1KB |

### 모자 (`hats/`)

| 파일 | 이름 | 성격 | 크기 |
|---|---|---|---|
| `hat_crown.png` | 미니 골드 왕관 | 상점 | 14.1KB |
| `hat_beret.png` | 탐정 베레모 | 상점 | 18.0KB |
| `hat_headphones.png` | 게이밍 헤드셋 | 한정 | 22.4KB |
| `hat_wizard.png` | 별빛 마법사 모자 | 상점 | 24.4KB |

합계 10장 · **384KB**.

## 캔버스 규격 (모든 파일 공통)

| 항목 | 값 |
|---|---|
| 캔버스 | **512 × 512**, 투명 배경(RGBA) |
| 캐릭터 높이 | **340px** (머리 꼭대기 y=155 ~ 발바닥 y=494) |
| 몸 중심 | x = 256 (좌우 대칭 기준) |
| 머리 | 폭 ≈ 180px, 턱/목 y ≈ 300 |
| 그림자 | **없음** (발밑 그림자는 UI에서 CSS로 그린다) |
| 배경 | 완전 투명 — 크림색·흰색 판을 넣지 않는다 |

## 화면에 얹는 법

```html
<span class="ma-avatar av-png">
  <img class="av-skin" src="./assets/avatar/skins/skin_dobok.png" alt="">
  <img class="av-hat"  src="./assets/avatar/hats/hat_crown.png"  alt="">
</span>
```

```css
.ma-avatar.av-png { position: relative; display: inline-block; width: 220px; aspect-ratio: 1/1; }
.ma-avatar.av-png img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; pointer-events: none; }
.ma-avatar.av-png .av-hat { z-index: 2; }
```

- **모자 없음**은 `<img>`를 숨기거나 `display:none` — 별도 "빈 모자" 파일을 만들지 않는다.
- 썸네일(96px·48px)도 같은 파일을 `object-fit: contain`으로 줄여 쓴다. 별도 소형 에셋 없음.
- 투명도가 있는 PNG이므로 `<img>` 위에 `filter: drop-shadow(...)`를 주면 실루엣 그림자가 예쁘게 나온다.

## 모션 (CSS로만, 이미지 프레임 애니메이션 없음)

```css
.ma-avatar.av-png { transform-origin: 50% 100%; animation: av-breath 3.2s ease-in-out infinite; }
@keyframes av-breath { 0%,100% { transform: scaleY(1.00) } 50% { transform: scaleY(1.02) translateY(-2px) } }
/* 승리·레벨업: av-bounce 0.6s / 대기실: av-sway 4s rotate(-2deg ~ 2deg) */
```

- 숨쉬기(scaleY), 바운스(translateY), 기울기(rotate)만 쓴다. **모자까지 같이 움직여야** 한다(같은 부모에 transform).
- `transform-origin: 50% 100%` — 발바닥이 축이다. 그래야 숨쉴 때 발이 뜨지 않는다.

## 에셋을 추가할 때 (피클 담당)

1. 기준 스킨 위에 `--edit`로 의상만 바꿔 생성(포즈·머리 위치·크기 고정).
2. 배경은 **외곽 flood-fill**로만 뺀다(흰 도복·밝은 얼굴이 뚫리면 안 된다). 크림색 헤일로 제거.
3. 위 좌표 규격(높이 340·발바닥 494·중심 256)으로 리사이즈 후 5bit 양자화 PNG로 저장.
4. 어두운 배경·밝은 배경 두 장에 합성해 **눈으로 검수**한 뒤 커밋.
