/* ==========================================================================
   core/art.js — MIND ARENA 오리지널 카드 · 타일 · 문양 SVG 아트 라이브러리
   · 외부 이미지 파일 없이 고해상도 인라인 SVG 문양·크레스트 제공
   · 흑과 백 / 인디언·양면 포커 / 같은 그림 찾기 / 베팅 가위바위보 / 콰트로 등 공용
   ========================================================================== */

/** MIND ARENA 시그니처 카드 뒷면 오너먼트 (포커·타일 공용) */
export function cardBackOrnament(tone = 'gold') {
  const stroke = tone === 'cyan' ? '#63e6ff' : (tone === 'violet' ? '#b49bff' : '#d9b65f');
  return `<svg class="art-orn-back" viewBox="0 0 100 140" aria-hidden="true">
    <rect x="6" y="6" width="88" height="128" rx="9" fill="none" stroke="${stroke}" stroke-width="1.2" opacity=".55"/>
    <rect x="11" y="11" width="78" height="118" rx="6" fill="none" stroke="${stroke}" stroke-width=".7" stroke-dasharray="3 3" opacity=".4"/>
    <path d="M50 22 L76 70 L50 118 L24 70 Z" fill="none" stroke="${stroke}" stroke-width="1.2" opacity=".48"/>
    <circle cx="50" cy="70" r="18" fill="none" stroke="${stroke}" stroke-width="1.3" opacity=".65"/>
    <path d="M39 77V62l11 9.5L61 62v15" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="50" cy="22" r="2.2" fill="${stroke}" opacity=".7"/>
    <circle cx="50" cy="118" r="2.2" fill="${stroke}" opacity=".7"/>
  </svg>`;
}

/** 흑과 백 전용 오리지널 문양 (흑: 옵시디언 이클립스 / 백: 아이보리 선버스트) */
export function bwCrest(isBlack) {
  if (isBlack) {
    return `<svg class="bw-crest" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="24" fill="none" stroke="rgba(217,182,95,0.42)" stroke-width="1.2" stroke-dasharray="2 3"/>
      <path d="M37 16a16 16 0 100 32 12.5 12.5 0 110-32z" fill="rgba(217,182,95,0.22)" stroke="rgba(246,225,164,0.55)" stroke-width="1.2"/>
      <path d="M32 10l2 5-2 2-2-2zM32 54l2-5-2-2-2 2zM10 32l5 2 2-2-2-2zM54 32l-5 2-2-2 2-2z" fill="rgba(217,182,95,0.45)"/>
    </svg>`;
  }
  return `<svg class="bw-crest" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="23" fill="none" stroke="rgba(30,26,18,0.24)" stroke-width="1.2"/>
    <circle cx="32" cy="32" r="13" fill="rgba(217,182,95,0.22)" stroke="rgba(145,110,36,0.5)" stroke-width="1.2"/>
    <path d="M32 7v8M32 49v8M7 32h8M49 32h8M14.5 14.5l5.5 5.5M44 44l5.5 5.5M49.5 14.5L44 20M20 44l-5.5 5.5" stroke="rgba(145,110,36,0.45)" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`;
}

/** 포커(인디언·양면) 숫자 등급별 오리지널 문양 엠블럼 */
export function pokerRankCrest(num) {
  const n = Number(num) || 0;
  if (n >= 10) {
    // 10 = 제왕 크라운 엠블럼
    return `<svg class="pk-crest is-royal" viewBox="0 0 64 64" aria-hidden="true">
      <path d="M12 44l4-22 10 10 6-14 6 14 10-10 4 22z" fill="rgba(246,225,164,0.24)" stroke="#f6e1a4" stroke-width="1.8" stroke-linejoin="round"/>
      <rect x="13" y="46" width="38" height="4" rx="2" fill="#d9b65f"/>
    </svg>`;
  }
  if (n >= 8) {
    // 8~9 = 로열 다이아 엠블럼
    return `<svg class="pk-crest is-high" viewBox="0 0 64 64" aria-hidden="true">
      <polygon points="32,10 52,32 32,54 12,32" fill="rgba(180,155,255,0.18)" stroke="#b49bff" stroke-width="1.6"/>
      <polygon points="32,19 43,32 32,45 21,32" fill="none" stroke="#f6e1a4" stroke-width="1.1" opacity=".8"/>
    </svg>`;
  }
  if (n >= 4) {
    // 4~7 = 아레나 방패 엠블럼
    return `<svg class="pk-crest is-mid" viewBox="0 0 64 64" aria-hidden="true">
      <path d="M32 10l18 7v14c0 12-7 19-18 23-11-4-18-11-18-23V17z" fill="rgba(99,230,255,0.14)" stroke="rgba(99,230,255,0.55)" stroke-width="1.5"/>
    </svg>`;
  }
  // 1~3 = 미니멀 기하 문양
  return `<svg class="pk-crest is-low" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="19" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="1.4" stroke-dasharray="4 4"/>
  </svg>`;
}

/** 베팅 가위바위보 오리지널 각인 메달리온 SVG */
export function rpsEmblem(kind) {
  if (kind === 'scissors') {
    return `<svg class="rps-emblem" viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r="24" fill="rgba(99,230,255,0.1)" stroke="rgba(99,230,255,0.55)" stroke-width="1.6"/>
      <path d="M19 15l18 24M37 15L19 39" stroke="#63e6ff" stroke-width="3" stroke-linecap="round"/>
      <circle cx="19" cy="41" r="4.2" fill="none" stroke="#f6e1a4" stroke-width="2.2"/>
      <circle cx="37" cy="41" r="4.2" fill="none" stroke="#f6e1a4" stroke-width="2.2"/>
    </svg>`;
  }
  if (kind === 'rock') {
    return `<svg class="rps-emblem" viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r="24" fill="rgba(255,95,109,0.12)" stroke="rgba(255,95,109,0.55)" stroke-width="1.6"/>
      <polygon points="28,12 42,20 40,36 28,44 16,36 14,20" fill="rgba(255,155,166,0.24)" stroke="#ff8d99" stroke-width="2.4" stroke-linejoin="round"/>
      <polygon points="28,19 35,24 34,33 28,37 22,33 21,24" fill="#f6e1a4" opacity=".65"/>
    </svg>`;
  }
  return `<svg class="rps-emblem" viewBox="0 0 56 56" aria-hidden="true">
    <circle cx="28" cy="28" r="24" fill="rgba(217,182,95,0.12)" stroke="rgba(217,182,95,0.6)" stroke-width="1.6"/>
    <path d="M18 33V20a2 2 0 114 0v9m0-12a2 2 0 114 0v12m0-11a2 2 0 114 0v11m0-9a2 2 0 114 0v14c0 6-4 9-9 9h-2c-5 0-8-4-8-9v-6" fill="rgba(246,225,164,0.2)" stroke="#f6e1a4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

/** 같은 그림 찾기(Memory Duel) 전용 10종 오리지널 아레나 크레스트 문양 */
export const MEMORY_CRESTS = [
  { id: 'crown', name: '로열 크라운', col: '#f6e1a4', svg: '<path d="M10 38l4-18 8 8 6-12 6 12 8-8 4 18z" fill="currentColor"/><rect x="11" y="40" width="34" height="4" rx="2" fill="currentColor"/>' },
  { id: 'fox', name: '여우 문양', col: '#ffae5c', svg: '<path d="M12 14l9 7h14l9-7-3 18-13 13-13-13z" fill="currentColor"/><circle cx="22" cy="28" r="2.2" fill="#10121a"/><circle cx="34" cy="28" r="2.2" fill="#10121a"/>' },
  { id: 'owl', name: '심야 부엉이', col: '#b49bff', svg: '<path d="M15 15l6 4h14l6-4-1 18c0 6-5 11-12 11s-12-5-12-11z" fill="currentColor"/><circle cx="23" cy="28" r="3.6" fill="#10121a"/><circle cx="33" cy="28" r="3.6" fill="#10121a"/>' },
  { id: 'diamond', name: '프리즘 다이아', col: '#63e6ff', svg: '<path d="M17 14h22l8 11-19 20-19-20z" fill="currentColor"/><path d="M9 25h38" stroke="#10121a" stroke-width="2" opacity=".55"/>' },
  { id: 'phoenix', name: '불사조', col: '#ff6b7c', svg: '<path d="M28 10l4 10 13-6-6 12 6 6-13-2-4 15-4-15-13 2 6-6-6-12 13 6z" fill="currentColor"/>' },
  { id: 'compass', name: '나침반 별', col: '#3fe0a1', svg: '<circle cx="28" cy="28" r="18" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M28 11l4.5 12.5L45 28l-12.5 4.5L28 45l-4.5-12.5L11 28l12.5-4.5z" fill="currentColor"/>' },
  { id: 'moon', name: '초승달', col: '#ffe29a', svg: '<path d="M35 12a16 16 0 100 32 13 13 0 110-32z" fill="currentColor"/><circle cx="37" cy="23" r="2.5" fill="#fff"/>' },
  { id: 'key', name: '비밀 열쇠', col: '#7ec8ff', svg: '<circle cx="20" cy="22" r="8" fill="none" stroke="currentColor" stroke-width="3.2"/><path d="M26 28l16 16M35 37l4-4M39 41l4-4" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/>' },
  { id: 'eye', name: '통찰의 눈', col: '#d4b8ff', svg: '<path d="M8 28s8-11 20-11 20 11 20 11-8 11-20 11S8 28 8 28z" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="28" cy="28" r="6" fill="currentColor"/>' },
  { id: 'hourglass', name: '모래시계', col: '#69f0bc', svg: '<path d="M16 12h24M16 44h24M19 12c0 9 9 11 9 16s-9 7-9 16M37 12c0 9-9 11-9 16s9 7 9 16" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>' },
];

export function renderMemoryCrest(idx) {
  const c = MEMORY_CRESTS[idx % MEMORY_CRESTS.length];
  return `<svg class="mm-crest-svg" viewBox="0 0 56 56" style="color:${c.col}" aria-hidden="true">${c.svg}</svg>`;
}

/** 십이장기 기물 뒷면 은은한 전통 문양 워터마크 */
export function twelveCrest(type) {
  if (type === 'K') {
    return '<svg class="tj-wm" viewBox="0 0 48 48" aria-hidden="true"><path d="M10 34l4-16 6 7 4-10 4 10 6-7 4 16z" fill="currentColor" opacity=".16"/></svg>';
  }
  if (type === 'R') {
    return '<svg class="tj-wm" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 6v36M6 24h36" stroke="currentColor" stroke-width="4" opacity=".13"/></svg>';
  }
  if (type === 'B') {
    return '<svg class="tj-wm" viewBox="0 0 48 48" aria-hidden="true"><path d="M10 10l28 28M38 10L10 38" stroke="currentColor" stroke-width="4" opacity=".13"/></svg>';
  }
  if (type === 'G') {
    return '<svg class="tj-wm" viewBox="0 0 48 48" aria-hidden="true"><polygon points="24,6 40,20 34,40 14,40 8,20" fill="currentColor" opacity=".14"/></svg>';
  }
  return '<svg class="tj-wm" viewBox="0 0 48 48" aria-hidden="true"><polygon points="24,10 36,36 12,36" fill="currentColor" opacity=".12"/></svg>';
}

/** 콰트로 보석 커팅 4종 엠블럼 돌 */
export function quattroGem(seat) {
  if (seat === 'A') {
    return '<svg class="qt-gem" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="10" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="18" cy="18" r="4.5" fill="currentColor"/><path d="M18 4v4M18 28v4M4 18h4M28 18h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  }
  if (seat === 'B') {
    return '<svg class="qt-gem" viewBox="0 0 36 36" aria-hidden="true"><polygon points="18,6 30,27 6,27" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><polygon points="18,13 23,23 13,23" fill="currentColor"/></svg>';
  }
  if (seat === 'C') {
    return '<svg class="qt-gem" viewBox="0 0 36 36" aria-hidden="true"><rect x="8" y="8" width="20" height="20" rx="4" fill="none" stroke="currentColor" stroke-width="2.4"/><rect x="13.5" y="13.5" width="9" height="9" rx="2" fill="currentColor"/></svg>';
  }
  return '<svg class="qt-gem" viewBox="0 0 36 36" aria-hidden="true"><polygon points="18,5 31,18 18,31 5,18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><polygon points="18,12 24,18 18,24 12,18" fill="currentColor"/></svg>';
}

/** 마이너리티 게임 봉랍 인장 워터마크 */
export function waxSealSVG() {
  return '<svg class="mn-seal" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="4 3" opacity=".32"/><circle cx="32" cy="32" r="16" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".28"/><path d="M22 37V25l10 8 10-8v12" fill="none" stroke="currentColor" stroke-width="2.2" opacity=".28" stroke-linejoin="round"/></svg>';
}

/** 게임 오브 소사이어티 황금 금고 문양 */
export function societyVaultSVG() {
  return '<svg class="soc-vault-ico" viewBox="0 0 40 40" aria-hidden="true"><rect x="4" y="6" width="32" height="28" rx="6" fill="rgba(217,182,95,0.14)" stroke="#d9b65f" stroke-width="2"/><circle cx="20" cy="20" r="7.5" fill="none" stroke="#f6e1a4" stroke-width="2"/><path d="M20 12.5v15M12.5 20h15" stroke="#d9b65f" stroke-width="1.6"/><circle cx="20" cy="20" r="2.5" fill="#f6e1a4"/></svg>';
}
