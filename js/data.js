/* ==========================================================================
   data.js — 게임 카탈로그 · 규칙서 · 버전
   ========================================================================== */

export const APP_VERSION = '1.2.0';

export const PERSONAS = [
  { id: 'cautious', name: '신중형', icon: '🧊', desc: '확실할 때만 승부' },
  { id: 'aggressive', name: '공격형', icon: '🔥', desc: '앞에서부터 압박' },
  { id: 'bluffer', name: '블러핑형', icon: '🎭', desc: '읽히지 않는 변칙' },
];

export function personaById(id) {
  return PERSONAS.find((p) => p.id === id) || PERSONAS[0];
}

export const FILTERS = [
  { id: 'all', label: '전체' },
  { id: '1', label: '1인' },
  { id: '2', label: '2인 (1:1)' },
  { id: '3-4', label: '3~4인' },
  { id: '5+', label: '5인+' },
];

const RULES_BW = `
<h4>한눈에</h4>
<p>두 사람이 <b>0~8 숫자 타일 9장</b>을 똑같이 들고, 한 장씩 내서 더 큰 숫자를 낸 쪽이 1점을 가져갑니다. 상대가 낸 숫자는 <b>경기가 끝날 때까지 공개되지 않습니다.</b></p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>타일</span><span>0~8 · 9장 (짝수 흑, 홀수 백)</span></div>
<div class="kv"><span>라운드</span><span>9라운드</span></div>
<div class="kv"><span>매 턴 제한시간</span><span>무제한 · 15 · 30 · 60초</span></div>

<h4>색 구성</h4>
<ul>
  <li><b>흑</b> — 0 · 2 · 4 · 6 · 8 (5장)</li>
  <li><b>백</b> — 1 · 3 · 5 · 7 (4장)</li>
</ul>
<p>가장 큰 8도, 가장 작은 0도 흑입니다. 그래서 흑은 &lsquo;최강이거나 버림패&rsquo;일 수 있어 읽기 어렵고, 백은 1~7 사이로 범위가 좁습니다.</p>

<h4>진행</h4>
<ul>
  <li>1라운드 선공은 무작위로 정합니다. 앱에서는 동전 던지기로 결정됩니다.</li>
  <li><b>선공</b>이 타일 1장을 뒷면으로 냅니다. 상대는 그 타일의 <b>색</b>만 알 수 있습니다.</li>
  <li><b>후공</b>이 그 색을 보고 자기 타일을 냅니다.</li>
  <li>더 큰 숫자를 낸 쪽이 <b>1점</b>. 같으면 <b>무승부(0점)</b>입니다.</li>
  <li>라운드가 끝나도 상대 숫자는 공개되지 않습니다. 공개되는 것은 <b>선공 타일의 색</b>과 <b>승패</b>뿐입니다.</li>
  <li>이긴 사람이 다음 라운드의 선공이 됩니다. 무승부면 선공이 그대로 유지됩니다.</li>
</ul>

<h4>승부</h4>
<ul>
  <li>9라운드가 끝나 점수가 높은 쪽이 승리합니다.</li>
  <li>남은 라운드를 전부 이겨도 따라잡을 수 없는 점수 차가 나면 <b>승부 확정</b> — 계속 진행하거나 바로 끝낼 수 있습니다.</li>
  <li>9라운드 결과가 동점이면 새 타일로 <b>연장전</b>. 연장전은 먼저 라운드를 이기는 쪽이 승리합니다.</li>
</ul>

<h4>이기는 감각</h4>
<p><b>이길 때는 작게, 질 때는 크게.</b> 점수는 숫자 차이와 무관하게 1점이니, 1 차이로 이기면 큰 타일을 아끼고, 질 라운드에는 가장 작은 타일을 버려 상대의 큰 타일을 태워야 합니다.</p>
<div class="callout">상대가 낸 색과 승패를 기록하면 남은 타일의 범위가 라운드마다 좁아집니다. 게임 중 &lsquo;관측 기록&rsquo;과 &lsquo;추리 노트&rsquo;가 그 계산을 도와줍니다.</div>
`;

const RULES_IP = `
<h4>한눈에</h4>
<p>1~10 카드 두 벌(20장)로 하는 베팅 심리전. <b>내 카드는 볼 수 없고, 상대 카드만 보입니다.</b> 상대 카드와 베팅으로 내 카드를 추리해야 합니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>카드</span><span>1~10 × 2벌 = 20장</span></div>
<div class="kv"><span>시작 칩</span><span>각 20개 (설정 10 · 20 · 30)</span></div>
<div class="kv"><span>라운드</span><span>최대 10라운드 (또는 칩 소진까지)</span></div>
<div class="kv"><span>매 턴 제한시간</span><span>무제한 · 15 · 30 · 60초</span></div>

<h4>진행</h4>
<ul>
  <li>각자 칩 1개씩 <b>앤티</b>를 냅니다.</li>
  <li>카드를 1장씩 받아 <b>이마에 들고</b>, 자기 카드는 보지 않습니다. 상대 카드만 보입니다.</li>
  <li>베팅 순서는 매 라운드 교대합니다.</li>
  <li>차례가 되면 <b>체크</b> 또는 <b>베팅</b>. 상대가 베팅하면 <b>콜</b> · <b>레이즈</b> · <b>다이</b> 중 하나를 고릅니다.</li>
  <li>양쪽이 체크하거나 콜이 끝나면 <b>쇼다운</b> — 카드가 높은 쪽이 팟을 가져갑니다.</li>
  <li>카드가 같으면 무승부로, 각자 건 칩을 돌려받습니다.</li>
</ul>

<h4>다이(폴드)와 10 페널티</h4>
<p>다이하면 그 라운드에 건 칩은 상대 몫이 됩니다.</p>
<div class="callout"><b>10을 들고 다이하면</b> 그 라운드에 건 칩과 별도로 <b>10칩</b>을 상대에게 더 줍니다. 10은 가장 강한 카드이니, 큰 베팅을 받았을 때 다이할지 콜할지가 이 게임의 승부처입니다. (물론 내 카드가 10인지는 아무도 모릅니다.)</div>

<h4>종료</h4>
<ul>
  <li>한쪽 칩이 0이 되거나 10라운드가 끝나면 경기 종료.</li>
  <li>칩이 많은 쪽이 승리하고, 같으면 무승부입니다.</li>
</ul>

<h4>이 앱의 규칙</h4>
<p>라운드가 끝나면 <b>두 카드가 모두 공개</b>됩니다. 다이한 카드도 공개되어, 남은 덱을 세며 다음 라운드 확률을 계산할 수 있습니다. (방송 원작은 다이한 카드를 공개하지 않습니다.)</p>
`;

export const GAMES = [
  {
    id: 'blackwhite',
    name: '흑과 백',
    sub: 'BLACK & WHITE',
    players: 2,
    playersLabel: '2인 (1:1)',
    genres: ['심리', '추리'],
    roundLabel: '9라운드',
    desc: '0~8 타일 9장. 서로의 숫자는 끝까지 숨긴 채 색과 승패만으로 남은 패를 읽어내는 심리전.',
    playable: true,
    phase: 1,
    accent: 'gold',
    rules: RULES_BW,
  },
  {
    id: 'indianpoker',
    name: '인디언 포커',
    sub: 'INDIAN POKER',
    players: 2,
    playersLabel: '2인 (1:1)',
    genres: ['베팅', '심리'],
    roundLabel: '20칩 · 10라운드',
    desc: '내 카드는 보이지 않고 상대 카드만 보인다. 베팅과 확률로 상대를 흔드는 정통 심리 베팅 게임.',
    playable: true,
    phase: 1,
    accent: 'violet',
    rules: RULES_IP,
  },

  /* ---------- Phase 2 ---------- */
  {
    id: 'twosidepoker', name: '양면 포커', sub: 'TWO-SIDED POKER', players: 2, playersLabel: '2인 (1:1)',
    genres: ['베팅', '수싸움'], roundLabel: '예정', desc: '양면에 숫자가 적힌 카드로, 어느 면을 보여줄지 고르는 베팅 심리전.',
    playable: false, phase: 2, icon: '🂠',
  },
  {
    id: 'gyeolhap', name: '결합', sub: 'COMBINE', players: 2, playersLabel: '2인 (1:1)',
    genres: ['수학', '수싸움'], roundLabel: '예정', desc: '제시된 숫자를 조합해 상대보다 먼저 만들어내는 숫자 대결.',
    playable: false, phase: 2, icon: '✚',
  },
  {
    id: 'samepicture', name: '같은 그림 찾기', sub: 'MEMORY DUEL', players: 2, playersLabel: '2인 (1:1)',
    genres: ['기억', '집중'], roundLabel: '예정', desc: '뒤집힌 카드에서 같은 그림을 먼저 찾아내는 기억력 대결.',
    playable: false, phase: 2, icon: '🃏',
  },
  {
    id: 'mathpuzzle', name: '산수 퍼즐', sub: 'ARITHMETIC', players: 1, playersLabel: '1인',
    genres: ['퍼즐', '두뇌'], roundLabel: '예정', desc: '숫자와 연산으로 답을 만들어내는 1인 두뇌 퍼즐.',
    playable: false, phase: 2, icon: '🧮',
  },

  /* ---------- Phase 3 ---------- */
  {
    id: 'twelve', name: '십이장기', sub: 'TWELVE JANGKI', players: 2, playersLabel: '2인 (1:1)',
    genres: ['전략', '보드'], roundLabel: '예정', desc: '작은 보드 위에서 말의 이동 규칙을 조합해 왕을 노리는 전략 대결.',
    playable: false, phase: 3, icon: '♟',
  },
  {
    id: 'betrps', name: '베팅 가위바위보', sub: 'BETTING RPS', players: 2, playersLabel: '2인 (1:1)',
    genres: ['베팅', '심리'], roundLabel: '예정', desc: '가위바위보에 칩을 걸어 판을 키우는 심리 베팅.',
    playable: false, phase: 3, icon: '✌',
  },
  {
    id: 'monorail', name: '모노레일', sub: 'MONORAIL', players: 2, playersLabel: '2인 (1:1)',
    genres: ['전략', '계산'], roundLabel: '예정', desc: '칸을 지나며 자원을 모으고 상대를 견제하는 경로 전략 게임.',
    playable: false, phase: 3, icon: '🚝',
  },
  {
    id: 'quattro', name: '콰트로', sub: 'QUATTRO', players: 4, playersLabel: '3~4인',
    genres: ['전략', '보드'], roundLabel: '예정', desc: '네 개를 먼저 잇는 사람이 이기는 다인 전략 게임.',
    playable: false, phase: 3, icon: '▦',
  },

  /* ---------- Phase 4 ---------- */
  {
    id: 'yut', name: '서바이벌 윷놀이', sub: 'SURVIVAL YUT', players: 4, playersLabel: '3~4인',
    genres: ['전략', '파티'], roundLabel: '예정', desc: '윷을 던져 진영을 옮기며 살아남는 다인 서바이벌.',
    playable: false, phase: 4, icon: '🥢',
  },
  {
    id: 'minority', name: '마이너리티 게임', sub: 'MINORITY GAME', players: 6, playersLabel: '5인+',
    genres: ['심리', '다인'], roundLabel: '예정', desc: '소수에 투표한 사람만 살아남는 다인 심리 게임.',
    playable: false, phase: 4, icon: '🎭',
  },
  {
    id: 'society', name: '게임 오브 소사이어티', sub: 'SOCIETY', players: 6, playersLabel: '5인+',
    genres: ['심리', '다인'], roundLabel: '예정', desc: '공동의 목표와 개인의 이익이 충돌하는 다인 협력 심리전.',
    playable: false, phase: 4, icon: '🏛',
  },
  {
    id: 'memento', name: '메멘토', sub: 'MEMENTO', players: 1, playersLabel: '1인',
    genres: ['기억', '퍼즐'], roundLabel: '예정', desc: '기억을 조각해 그림을 복원하는 1인 퍼즐.',
    playable: false, phase: 4, icon: '🧩',
  },
];

export function getGame(id) {
  return GAMES.find((g) => g.id === id) || null;
}

export function playerBucket(g) {
  if (g.players <= 1) return '1';
  if (g.players === 2) return '2';
  if (g.players <= 4) return '3-4';
  return '5+';
}

export function countByFilter(filterId) {
  if (filterId === 'all') return GAMES.length;
  return GAMES.filter((g) => playerBucket(g) === filterId).length;
}
