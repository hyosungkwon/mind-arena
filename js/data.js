/* ==========================================================================
   data.js — 게임 카탈로그 · 규칙서 · 버전
   ========================================================================== */

export const APP_VERSION = '4.1.1';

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

const RULES_TP = `
<h4>한눈에</h4>
<p>20장의 <b>양면 카드</b>로 하는 베팅 심리전. 카드마다 앞면과 뒷면에 1~10 숫자가 하나씩 적혀 있습니다. 앞면은 <b>상대에게</b>, 뒷면은 <b>나에게</b> 보입니다. 그래서 나는 <b>내 뒷면</b>과 <b>상대의 앞면</b>만 알고, 내 앞면과 상대의 뒷면은 모릅니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>카드</span><span>앞면 1~10 · 뒷면 1~10 / 20장</span></div>
<div class="kv"><span>시작 칩</span><span>각 20개 (설정 10 · 20 · 30)</span></div>
<div class="kv"><span>라운드</span><span>최대 10라운드 (또는 칩 소진까지)</span></div>
<div class="kv"><span>매 턴 제한시간</span><span>무제한 · 15 · 30 · 60초</span></div>

<h4>진행</h4>
<ul>
  <li>각자 칩 1개씩 <b>앤티</b>를 넣고 카드 1장을 받습니다.</li>
  <li>카드는 앞면이 상대에게, 뒷면이 나에게 보이도록 놓입니다.</li>
  <li>베팅 순서는 매 라운드 교대합니다.</li>
  <li>차례가 되면 <b>체크</b> 또는 <b>베팅</b>(1~3칩)을 하고, 함께 <b>승부 방식</b>을 선언합니다.</li>
  <li>상대가 베팅하면 <b>콜</b> · <b>레이즈</b>(최대 2회) · <b>다이</b> 중 하나를 고릅니다.</li>
  <li>양쪽이 체크하거나 콜이 끝나면 <b>쇼다운</b> — 네 숫자를 모두 공개합니다.</li>
</ul>

<h4>승부 방식</h4>
<ul>
  <li><b>앞면 승부</b> — 두 사람의 <b>앞면</b> 숫자를 비교해 큰 쪽이 팟을 가져갑니다. 같으면 무승부로 각자 건 칩을 돌려받습니다.</li>
  <li><b>양면 승부</b> — <b>마지막으로 베팅한 쪽</b>이 앞면·뒷면을 <b>모두</b> 이겨야 팟을 가져갑니다. 하나라도 지거나 비기면 상대가 팟을 가져갑니다.</li>
  <li>아무도 베팅하지 않고 체크만 두 번 나오면 <b>앞면 승부</b>로 판정합니다.</li>
  <li>레이즈하면 승부 방식을 다시 선언할 수 있고, 마지막에 선언한 쪽의 방식이 적용됩니다.</li>
</ul>

<h4>이 앱의 규칙</h4>
<ul>
  <li>라운드가 끝나면 카드 네 숫자가 모두 공개됩니다. 남은 덱을 세어 다음 라운드 확률을 계산할 수 있습니다.</li>
  <li>게임 중 &lsquo;확률 힌트&rsquo;에서 앞면·뒷면·양면 승리 확률을 볼 수 있습니다.</li>
  <li>한쪽 칩이 0이 되거나 10라운드가 끝나면 경기 종료. 칩이 많은 쪽이 승리합니다.</li>
</ul>

<h4>이기는 감각</h4>
<p>양면은 <b>내 앞면</b>을 볼 수 없는 상태에서 &lsquo;두 판 다 이긴다&rsquo;고 선언하는 일입니다. 앞면 승률이 높고 뒷면도 자신 있을 때만, 그리고 상대가 콜하기 어려울 만큼 큰 베팅과 함께 쓰세요. 상대가 양면을 선언했다면, 상대가 두 판을 모두 이겨야 하므로 콜의 값이 생각보다 쌉니다.</p>
`;

const RULES_GH = `
<h4>한눈에</h4>
<p>9장의 타일이 깔립니다. 타일마다 <b>모양 · 색 · 배경</b> 세 가지 속성이 있고, 각 속성은 3가지 중 하나입니다. 세 장을 골라 세 속성이 <b>각각 모두 같거나 모두 다르면</b> 그 세 장이 <b>합</b>입니다.</p>
<div class="kv"><span>인원</span><span>1인 타임어택 · 2인 (1:1)</span></div>
<div class="kv"><span>타일</span><span>모양 3 × 색 3 × 배경 3 = 27장</span></div>
<div class="kv"><span>보드</span><span>9장</span></div>
<div class="kv"><span>기록</span><span>1인 제한시간 60 · 90 · 120초</span></div>
<div class="kv"><span>2인</span><span>2 · 3 · 4판 · 턴 무제한 · 20 · 30 · 45초</span></div>

<h4>합! (+1)</h4>
<ul>
  <li>타일 3장을 골라 <b>합!</b>을 누릅니다. 세 속성이 모두 같거나 모두 다르면 정답입니다.</li>
  <li>정답이면 <b>+1점</b>, 고른 세 장은 보드에서 빠집니다. 남은 타일에서 다시 합을 찾습니다.</li>
  <li>틀리면 <b>-1점</b>이고 선택이 풀립니다.</li>
  <li>세 장을 모두 비우면 <b>보너스 없이</b> 새 보드로 넘어갑니다.</li>
</ul>

<h4>결! (+3)</h4>
<ul>
  <li>보드에 합이 <b>하나도 없을 때</b> 결!을 누르면 <b>+3점</b>.</li>
  <li>1인은 새 보드 9장으로, 2인은 그 판이 끝나고 다음 판으로 넘어갑니다.</li>
  <li>아직 합이 남아 있는데 결!을 누르면 <b>-1점</b>입니다.</li>
</ul>

<h4>모드</h4>
<ul>
  <li><b>1인 타임어택</b> — 제한시간 동안 최대한 많은 점수를 냅니다. 목표는 제한시간 ÷ 6 (90초 → 15점). 시간이 끝나면 종료.</li>
  <li><b>2인</b> — 정해진 판 수만큼 겨룹니다. 턴을 번갈아 합·결을 부르고, 합을 맞히든 틀리든 턴이 넘어갑니다.</li>
  <li>결!을 맞힌 사람이 그 판을 끝내고, <b>상대가 다음 판을 시작</b>합니다. 모든 판이 끝나면 점수가 높은 쪽 승리.</li>
</ul>

<div class="callout">예: 모양이 ●▲■(모두 다름) · 색이 파랑파랑파랑(모두 같음) · 배경이 어두움/중간/밝음(모두 다름) → <b>합</b>. 속성 하나라도 &lsquo;둘은 같고 하나는 다름&rsquo;이면 합이 아닙니다.</div>
`;

const RULES_MM = `
<h4>한눈에</h4>
<p>뒤집힌 타일을 <b>두 장씩</b> 뒤집어 같은 그림을 찾습니다. 맞히면 한 쌍을 가져가고 <b>한 번 더</b>, 틀리면 상대에게 턴이 넘어갑니다.</p>
<div class="kv"><span>인원</span><span>1인 타임어택 · 2인 (1:1)</span></div>
<div class="kv"><span>타일</span><span>16장 / 8쌍 · 20장 / 10쌍</span></div>
<div class="kv"><span>1인 제한시간</span><span>60 · 90 · 120초</span></div>
<div class="kv"><span>2인 매 턴</span><span>무제한 · 15 · 30 · 45초</span></div>

<h4>진행</h4>
<ul>
  <li>차례가 되면 타일 두 장을 뒤집습니다.</li>
  <li>같은 그림이면 그 두 장은 앞면으로 남고 <b>+1쌍</b>. 같은 사람이 한 번 더 뒤집습니다.</li>
  <li>다른 그림이면 잠시 보여준 뒤 다시 뒤집히고, 턴이 넘어갑니다.</li>
  <li>타일 왼쪽 위 번호는 서로 부를 때 쓰는 번호입니다.</li>
</ul>

<h4>승부</h4>
<ul>
  <li><b>1인</b> — 제한시간 안에 모든 쌍을 찾으면 기록 달성. 시간이 끝나면 찾은 쌍까지 기록합니다.</li>
  <li><b>2인</b> — 모든 쌍이 사라질 때까지 진행하고, 쌍을 더 많이 가진 쪽이 승리. 같으면 무승부.</li>
</ul>

<h4>AI 기억력</h4>
<p>AI도 한 번 본 타일을 기억하지만, 성향에 따라 정확도가 다릅니다. <b>신중형</b>은 거의 다 기억하고, <b>공격형</b>은 조금 흘리며, <b>블러핑형</b>은 자주 잊습니다. 대신 기억하지 못할 때는 과감하게 새 타일을 뒤집습니다.</p>
<div class="callout">상대가 뒤집은 타일도 나에게는 정보입니다. 어디에 무엇이 있었는지 기억해 두면 후반에 몰아서 가져올 수 있습니다.</div>
`;

const RULES_MP = `
<h4>한눈에</h4>
<p>목표 숫자와 숫자 타일 4~6개가 주어집니다. 타일 두 개와 연산자 하나를 골라 하나로 합치기를 반복해, 마지막 남은 숫자가 <b>목표</b>가 되면 성공입니다.</p>
<div class="kv"><span>인원</span><span>1인 기록 · 2인 (1:1)</span></div>
<div class="kv"><span>숫자 타일</span><span>4개 · 5개 · 6개</span></div>
<div class="kv"><span>라운드</span><span>6 · 8 · 10</span></div>
<div class="kv"><span>라운드 제한시간</span><span>60 · 90 · 120초</span></div>

<h4>계산 규칙</h4>
<ul>
  <li>사칙연산 <b>+ − × ÷</b>만 씁니다. 괄호는 자동으로 붙고, 합친 순서대로 계산됩니다.</li>
  <li><b>나눗셈</b>은 나누어떨어질 때만 됩니다. 0으로 나눌 수 없습니다.</li>
  <li><b>뺄셈</b>은 큰 수에서 작은 수를 뺄 때만 됩니다. 결과는 항상 0보다 큽니다.</li>
  <li>먼저 고른 타일이 앞, 나중에 고른 타일이 뒤입니다. 7을 먼저, 3을 나중에 고르고 −를 누르면 7−3=4.</li>
  <li>모든 숫자를 다 쓰지 않아도 남은 타일이 한 개가 되어 목표와 같으면 성공입니다.</li>
</ul>

<h4>점수</h4>
<ul>
  <li>라운드마다 목표를 만들면 <b>1점</b>. 시간이 끝나거나 포기하면 0점입니다.</li>
  <li><b>1인</b> — 목표는 라운드 수의 60% (8라운드 → 5문제).</li>
  <li><b>2인</b> — 라운드를 번갈아 진행하고, 성공한 문제가 많은 쪽이 승리합니다.</li>
</ul>

<div class="callout">막히면 <b>되돌리기</b>로 한 단계씩, <b>타일 초기화</b>로 라운드 시작 상태로 돌아갈 수 있습니다. 모든 숫자를 다 합쳐 목표와 다르면 되돌려 다른 순서를 시도하세요.</div>
`;

const RULES_TWELVE = `
<h4>한눈에</h4>
<p><b>3×4(12칸)</b> 작은 보드 위에서 <b>왕(王)·장(將)·상(相)·자(子)</b> 네 종류의 기물로 겨루는 초압축 전략 보드게임입니다. 잡은 상대 기물은 내 포로가 되어 다시 보드에 내려놓을 수 있습니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>보드</span><span>3열 × 4행 (12칸)</span></div>
<div class="kv"><span>매 턴 제한시간</span><span>무제한 · 15 · 30 · 60초</span></div>

<h4>기물 이동</h4>
<ul>
  <li><b>왕(王)</b> — 앞·뒤·좌·우·대각선 <b>8방향</b> 모두 1칸.</li>
  <li><b>장(將)</b> — 앞·뒤·좌·우 <b>직선 4방향</b> 1칸.</li>
  <li><b>상(相)</b> — <b>대각선 4방향</b> 1칸.</li>
  <li><b>자(子)</b> — <b>앞으로 1칸</b>. 상대 진영(맨 위 3칸)에 들어가면 <b>후(侯)</b>로 승급합니다.</li>
  <li><b>후(侯)</b> — 뒤 대각선 2곳을 제외한 <b>6방향</b>(앞·뒤·좌·우 + 앞 대각선 2방향) 1칸.</li>
</ul>
<p>각 기물 테두리의 작은 점이 이동 가능한 방향을 바로 보여줍니다.</p>

<h4>포로 재사용</h4>
<ul>
  <li>상대 기물을 잡으면 내 포로함에 들어갑니다. (<b>후</b>를 잡으면 <b>자</b>로 돌아갑니다.)</li>
  <li>자기 차례에 기물을 움직이는 대신 포로 하나를 빈 칸에 내려놓을 수 있습니다.</li>
  <li><b>단, 상대 진영(맨 위 3칸)에는 포로를 바로 내려놓을 수 없습니다.</b></li>
</ul>

<h4>승리 조건</h4>
<ul>
  <li><b>왕 포획</b> — 상대의 <b>왕(王)</b>을 잡으면 즉시 승리합니다.</li>
  <li><b>적진 입성</b> — 내 <b>왕(王)</b>이 상대 진영(맨 위 3칸)에 들어가 <b>상대의 다음 한 턴을 버티면</b> 승리합니다.</li>
  <li>동일한 국면이 3회 반복되거나 80수에 도달하면 무승부입니다.</li>
</ul>
`;

const RULES_BETRPS = `
<h4>한눈에</h4>
<p>관전자 9명(<b>가위·바위·보 각 3장</b>)의 숨겨진 표식을 상대로, 매 라운드 <b>도전자(승부)</b>와 <b>베팅자(승/무/패 예측 베팅)</b>가 번갈아 겨루는 심리 베팅 게임입니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>관전자 덱</span><span>9명 (가위 3 · 바위 3 · 보 3)</span></div>
<div class="kv"><span>시작 칩</span><span>각 15칩 (설정 10 · 15 · 20)</span></div>
<div class="kv"><span>라운드</span><span>9라운드 (또는 칩 소진까지)</span></div>

<h4>진행</h4>
<ul>
  <li><b>1단계 · 도전자 패 선택</b> — 도전자가 이번 라운드 관전자와 겨룰 가위·바위·보를 비밀로 고릅니다.</li>
  <li><b>2단계 · 베팅자 예측</b> — 베팅자는 도전자의 패를 모르는 상태에서 <b>도전자 승 / 무승부 / 도전자 패</b> 중 하나를 고르고 1~5칩을 베팅합니다.</li>
  <li><b>공개 및 정산</b> — 관전자와 도전자의 패를 동시에 공개하고 칩을 정산합니다.</li>
</ul>

<h4>칩 정산</h4>
<ul>
  <li><b>도전자</b> — 승리 <b>+2칩</b>, 무승부 0칩, 패배 <b>−1칩</b>.</li>
  <li><b>베팅자</b> — 승/패 적중 <b>+베팅액(×1)</b>, <b>무승부 적중 +베팅액×2</b>, 예측 실패 시 <b>−베팅액</b>.</li>
</ul>
<div class="callout">공개된 관전자의 패는 상단 카운터에서 줄어듭니다. 남은 패를 세어 유리한 승부를 걸거나, 일부러 비겨 베팅자의 예측을 흔들어 보세요.</div>
`;

const RULES_MONORAIL = `
<h4>한눈에</h4>
<p><b>6×6 보드</b> 중앙의 기차역에서 출발해, 공용 양면 레일 타일 <b>16장(직선/곡선)</b>을 차례로 놓아 <b>하나의 닫힌 순환선</b>을 완성하는 마지막 사람이 승리합니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>보드 · 타일</span><span>6×6 격자 · 양면 레일 16장</span></div>
<div class="kv"><span>매 턴 배치</span><span>일렬(같은 행 또는 열) 연속 1~3장</span></div>

<h4>배치 규칙</h4>
<ul>
  <li>차례가 되면 레일 모양(직선 2종 · 곡선 4종)을 골라 기존 타일에 연결되도록 <b>1~3장</b>을 놓습니다.</li>
  <li>같은 턴에 2장 이상 놓을 때는 <b>한 직선(같은 행 또는 같은 열)으로 연속</b>해서 놓아야 합니다.</li>
  <li>레일이 보드 바깥으로 뚫리거나 인접 타일과 어긋나게 놓을 수 없습니다.</li>
</ul>

<h4>승리와 불가능 선언</h4>
<ul>
  <li><b>순환선 완성</b> — 내 차례에 기차역을 포함한 모든 타일이 열린 끝 없이 한 고리로 닫히면 <b>즉시 승리</b>.</li>
  <li><b>불가능 선언</b> — 남은 타일로 더 이상 순환선을 만들 수 없다고 판단되면 차례 시작 시 <b>불가능!</b>을 외칠 수 있습니다.</li>
  <li>불가능이 선언되면 상대가 남은 타일로 <b>직접 순환선을 완성해 증명</b>해야 합니다. 완성하면 상대 승, 못하거나 포기하면 선언자 승리!</li>
</ul>
`;

const RULES_QUATTRO = `
<h4>한눈에</h4>
<p><b>2~4명</b>이 각자의 기물(<b>● 골드 · ▲ 시안 · ■ 바이올렛 · ◆ 코랄</b>)을 차례로 보드에 놓아, 가로·세로·대각선 어느 방향으로든 <b>4개를 먼저 연결</b>하면 승리하는 다인 전략 게임입니다.</p>
<div class="kv"><span>인원</span><span>2~4인 (AI · 돌려쓰기 · 온라인)</span></div>
<div class="kv"><span>보드 규칙</span><span>자유 4목 (7×7) · 중력 4목 (7×6)</span></div>
<div class="kv"><span>빈 좌석</span><span>온라인에서 AI 봇 자동 채우기 지원</span></div>
<div class="kv"><span>매 턴 제한시간</span><span>무제한 · 15 · 30 · 60초</span></div>

<h4>두 가지 보드 규칙</h4>
<ul>
  <li><b>자유 4목 (7×7)</b> — 빈 칸 어디든 자유롭게 기물을 놓습니다. 3~4명이 동시에 서로의 3목을 견제하는 수싸움이 핵심입니다.</li>
  <li><b>중력 4목 (7×6)</b> — 원하는 열을 탭하면 기물이 그 열의 가장 아래 빈 칸으로 떨어집니다. 상대에게 위 칸을 내주지 않는 계산이 중요합니다.</li>
</ul>

<h4>다인 포인트 정산</h4>
<ul>
  <li>사람만 참여한 3~4인 온라인 판돈 경기는 <b>1위 독식 100%</b> (패자는 각 판돈만큼 차감, 승자가 합산 획득)입니다.</li>
  <li>빈 좌석에 <b>AI 봇이 포함된 경기는 자동으로 친선(0P · 랭킹 제외)</b>으로 처리됩니다.</li>
</ul>
`;

const RULES_MINORITY = `
<h4>한눈에</h4>
<p><b>5~7명</b>의 참가자가 매 라운드 <b>YES / NO</b> 중 하나에 비밀 투표합니다. <b>더 적은 표를 받은 쪽(소수)만 생존</b>하고, 다수 쪽은 전원 탈락하는 심리 생존 게임입니다.</p>
<div class="kv"><span>인원</span><span>5~7인 (온라인 최대 6인 + AI 채우기)</span></div>
<div class="kv"><span>투표</span><span>매 라운드 YES / NO 동시 비밀 투표</span></div>
<div class="kv"><span>재투표</span><span>동률 또는 만장일치 시 전원 생존 후 재투표</span></div>
<div class="kv"><span>종료</span><span>최후 1~2인 생존 시 즉시 종료</span></div>

<h4>진행</h4>
<ul>
  <li>매 라운드 테이블의 심리 발언과 직전 라운드 표 분포를 참고해 <b>YES</b> 또는 <b>NO</b>에 비밀 투표합니다.</li>
  <li>생존자 전원이 투표하면 동시에 개표합니다.</li>
  <li><b>소수 측 생존 · 다수 측 탈락</b> — 예: YES 2표 vs NO 4표면 YES 2명만 생존합니다.</li>
  <li><b>동률(예: 3:3) 또는 만장일치(예: 6:0)</b>가 나오면 탈락자 없이 바로 다음 라운드 재투표로 넘어갑니다.</li>
</ul>

<h4>승리와 다인 정산</h4>
<ul>
  <li>생존자가 <b>1명</b> 남으면 단독 우승, <b>2명</b>이 동시에 남으면 공동 생존 우승입니다.</li>
  <li>사람만 참여한 온라인 판돈 경기는 단독 우승 시 <b>1위 독식 100%</b>, 공동 생존 시 <b>0P 반환</b>으로 정산됩니다. AI 봇이 포함된 경기는 자동으로 친선(0P · 랭킹 제외) 처리됩니다.</li>
</ul>
`;

const RULES_YUT = `
<h4>한눈에</h4>
<p><b>2~4명</b>이 정통 29칸 윷판에서 윷을 던져 자신의 말 <b>2~3개를 먼저 모두 완주</b>시키면 승리하는 전략 보드게임입니다.</p>
<div class="kv"><span>인원</span><span>2~4인 (AI · 돌려쓰기 · 온라인)</span></div>
<div class="kv"><span>윷 결과</span><span>빽도(−1) · 도(+1) · 개(+2) · 걸(+3) · 윷(+4) · 모(+5)</span></div>
<div class="kv"><span>특수 규칙</span><span>지름길 분기 · 업기 · 잡기(+1회) · 윷/모(+1회)</span></div>

<h4>핵심 전략</h4>
<ul>
  <li><b>지름길</b> — 우상(5번)·좌상(10번)·중앙(22번) 칸에 정확히 멈추면 다음 이동 때 대각선 지름길로 빠르게 골인할 수 있습니다.</li>
  <li><b>잡기와 보너스</b> — 상대 말이 있는 칸에 도착하면 상대 말을 출발점으로 돌려보내고 <b>윷을 한 번 더</b> 던집니다.</li>
  <li><b>업기</b> — 내 말이 있는 칸에 도착하면 말들이 하나로 합쳐져 동시에 이동하고 함께 완주합니다.</li>
</ul>
`;

const RULES_SOCIETY = `
<h4>한눈에</h4>
<p><b>4~6명</b>이 각자 10코인으로 시작해 매 라운드 <b>공동 금고에 0~3코인을 비밀 기여</b>하는 협력·배신 심리전입니다.</p>
<div class="kv"><span>인원</span><span>4~6인 (온라인 최대 6인 + AI 채우기)</span></div>
<div class="kv"><span>라운드</span><span>4 · 5 · 6라운드</span></div>
<div class="kv"><span>공동 목표</span><span>인원 × 1.5 코인 이상</span></div>

<h4>정산 규칙</h4>
<ul>
  <li><b>목표 달성</b> — 공동 금고에 목표 이상이 모이면 <b>1.5배로 불어나 전원에게 균등 배당</b>됩니다.</li>
  <li><b>목표 미달</b> — 배당 없이 <b>가장 적게 기여한 참가자(최소 기여자)에게 −2코인 벌금</b>이 부과됩니다.</li>
  <li><b>심리전</b> — 남들이 채워줄 것 같으면 0코인으로 무임승차해 큰 수익을 얻을 수 있지만, 다들 배신하면 벌금을 맞습니다. 최종 코인이 가장 많은 사람이 우승!</li>
</ul>
`;

const RULES_MEMENTO = `
<h4>한눈에</h4>
<p>4×4 또는 5×5 보드에 잠시 빛나는 <b>기억 조각 패턴</b>을 암기한 뒤, 숨겨진 보드에서 똑같이 복원하는 기억력 퍼즐입니다.</p>
<div class="kv"><span>인원</span><span>1인 기록 · AI 대결 · 돌려쓰기 · 온라인 1:1</span></div>
<div class="kv"><span>점수</span><span>조각 적중 +20 · 오답 −10 · 완벽 복원 +40 보너스</span></div>
<div class="kv"><span>진행</span><span>라운드마다 조각이 1개씩 증가 (4~6라운드)</span></div>
`;

const RULES_WALLGO = `
<h4>한눈에</h4>
<p>5×5 또는 7×7 보드 위에서 2~4명이 <b>말을 이동하고 벽을 세워</b> 자기만의 독립 영토를 가장 넓게 확보하는 전략 보드게임입니다.</p>
<div class="kv"><span>인원</span><span>2~4인 (각 2말 · AI 채우기 지원)</span></div>
<div class="kv"><span>보드</span><span>5×5 (빠름) · 7×7 (정통)</span></div>
<h4>매 턴 진행 (2단계)</h4>
<ol>
  <li><b>1단계 · 이동 (0~2칸)</b>: 내 말 1개를 골라 벽과 다른 말을 통과하지 않고 상하좌우로 0칸(제자리), 1칸, 또는 2칸 이동합니다.</li>
  <li><b>2단계 · 벽 설치 (1개)</b>: 방금 이동한 말의 상·하·좌·우 중 빈 변 1곳에 내 색상의 벽을 세웁니다.</li>
</ol>
<h4>종료와 승리</h4>
<ul>
  <li>보드 위의 모든 영역이 벽으로 나뉘어 <b>어떤 두 플레이어의 말도 서로 만날 수 없게 되면</b> 즉시 종료됩니다.</li>
  <li>내 말만 들어 있는 <b>단독 점유 영토 칸 수의 총합</b>이 가장 큰 플레이어가 승리합니다! (동점이면 단일 최대 영토 크기 비교)</li>
</ul>`;

const RULES_MINUSAUCTION = `
<h4>한눈에</h4>
<p><b>3~35 마이너스 카드 33장 중 9장을 비공개로 빼고</b> 남은 24장으로 겨루는 3~5인 심리 경매 게임입니다.</p>
<div class="kv"><span>인원</span><span>3~5인 (AI 채우기 지원)</span></div>
<div class="kv"><span>시작 칩</span><span>3~4인 11칩 · 5인 9칩</span></div>
<h4>매 턴 선택 (2가지)</h4>
<ul>
  <li><b>칩 1개 내고 패스</b>: 내 칩 1개를 카드 위에 올려두고 다음 사람에게 넘깁니다. (칩이 0이면 패스 불가)</li>
  <li><b>카드 가져오기</b>: 중앙의 마이너스 카드와 그 위에 쌓인 칩을 모두 가져옵니다. 가져간 사람이 다음 카드의 선공이 됩니다.</li>
</ul>
<h4>연속 숫자 묶음 · 승리 조건</h4>
<ul>
  <li>내가 가진 카드 중 <b>연속된 숫자(예: -18, -19, -20)</b>는 <b>가장 작은 숫자(-18) 1개만 감점</b>됩니다!</li>
  <li>남은 칩 1개는 <b>+1점</b>으로 계산하며, <code>보유 칩 - 감점 합</code>이 가장 높은 플레이어가 우승합니다.</li>
</ul>`;

const RULES_SN = `
<h4>한눈에</h4>
<p>두 사람이 <b>1~100 중 하나</b>를 고유번호로 받습니다. <b>본인을 포함해 아무도 그 번호를 모릅니다.</b> 티켓으로 단서를 받아 <b>내 번호</b>를 추리하는 게임입니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>고유번호</span><span>1~100 (본인도 모름)</span></div>
<div class="kv"><span>라운드</span><span>4라운드 · 티켓 4종</span></div>
<div class="kv"><span>점수</span><span>내 번호 ±5 · 상대 번호 ±1</span></div>

<h4>시작 단서</h4>
<p>각자 <b>자기 번호의 일의 자리</b>를 본인에게만 비공개로 받습니다. (예: &lsquo;끝자리 7&rsquo;)</p>

<h4>티켓 4종</h4>
<ul>
  <li><b>더하기</b> — 두 번호의 합. 단 합이 <b>20 이하면 &lsquo;3~20 사이&rsquo;</b>, <b>180 이상이면 &lsquo;180~199 사이&rsquo;</b>로만 알려줍니다.</li>
  <li><b>곱하기</b> — 두 번호를 곱한 값의 <b>일의 자리</b>.</li>
  <li><b>나누기</b> — 큰 수를 작은 수로 나눈 <b>몫</b>(나머지 버림).</li>
  <li><b>0</b> — 두 번호 <b>사이에 있는 정수에 들어 있는 0의 개수</b>(두 번호 자신은 세지 않음).</li>
</ul>

<h4>진행</h4>
<ul>
  <li>매 라운드 두 사람이 <b>동시에 티켓 1장을 비공개로</b> 고릅니다.</li>
  <li>각자 <b>자기가 고른 티켓으로 계산한 단서</b>를 자기에게만 받습니다. 같은 티켓을 고르면 같은 값이 나옵니다.</li>
  <li>티켓은 한 장씩만 쓰므로 <b>4라운드에 4장을 모두</b> 쓰게 됩니다.</li>
  <li>4라운드가 끝나면 <b>내 번호</b>와 <b>상대 번호</b>(선택)를 제출합니다.</li>
</ul>

<h4>정답과 승부</h4>
<ul>
  <li>내 번호를 맞히면 <b>+5</b>, 틀리면 <b>−5</b>.</li>
  <li>상대 번호를 맞히면 <b>+1</b>, 틀리면 <b>−1</b>. 비워두면 0.</li>
  <li>점수가 높은 쪽이 승리. 동점이면 ① 내 번호 정답 ② 상대 번호 정답 순으로 우선하고, 그래도 같으면 무승부입니다.</li>
</ul>

<h4>추리 노트</h4>
<p>게임 중 <b>추리 노트</b>가 내 끝자리와 받은 단서로 가능한 번호 후보를 계산해 보여줍니다. 후보 아래 숫자는 남은 경우의 수이고, <b>1</b>이면 확정입니다.</p>

<div class="callout"><b>이 앱의 규칙</b> — 방송 원작은 여러 명이 콘택트룸에서 티켓을 맞춰 내는 다인 게임입니다. 이 앱은 1:1로 옮기면서 ① 시작 단서(내 끝자리) ② 동시 비공개 티켓 ③ 4라운드 ④ 내·상대 번호 제출로 규칙을 정했습니다. 티켓의 계산 방식과 점수는 원작을 그대로 따릅니다.</div>
`;

const RULES_BW2 = `
<h4>한눈에</h4>
<p>두 사람이 <b>99포인트</b>씩 받고 <b>9라운드</b> 동안 원하는 만큼 포인트를 걸어 겨룹니다. 상대가 건 숫자는 보이지 않고, <b>한 자릿수인지(흑) 두 자릿수인지(백)</b>와 <b>남은 포인트 표시등</b>만 보입니다.</p>
<div class="kv"><span>인원</span><span>2인 (1:1)</span></div>
<div class="kv"><span>포인트</span><span>각 99P · 9라운드</span></div>
<div class="kv"><span>승리</span><span>먼저 5점 (9라운드 종료 시 승점 비교)</span></div>
<div class="kv"><span>매 턴 제한시간</span><span>무제한 · 15 · 30 · 60초</span></div>

<h4>진행</h4>
<ul>
  <li>1라운드 선공은 무작위. 이후 <b>라운드를 이긴 사람이 다음 선공</b>이 됩니다. 무승부면 선공이 그대로 유지됩니다.</li>
  <li><b>선공</b>이 0 ~ 남은 포인트 전부 중 원하는 만큼 몰래 냅니다.</li>
  <li>낸 포인트는 소멸하고, <b>자릿수만 색으로</b> 공개됩니다. <b>흑 = 0~9</b>, <b>백 = 10 이상</b>.</li>
  <li>남은 포인트는 <b>5간 표시등</b>(0~19 / 20~39 / 40~59 / 60~79 / 80~99)으로 상대에게 보입니다. <b>선공이 포인트를 확정하는 순간</b> 표시등이 갱신되므로, 후공은 그 변화를 본 뒤에 정합니다.</li>
  <li>더 많이 낸 쪽이 <b>승점 1점</b>과 다음 라운드 선공. 같으면 승점 없음·선공 유지.</li>
</ul>

<h4>승부</h4>
<ul>
  <li><b>먼저 5점</b>을 얻으면 그 자리에서 승리합니다.</li>
  <li>9라운드가 끝나면 승점이 높은 쪽이 승리. 남은 라운드를 전부 이겨도 따라잡을 수 없으면 그 자리에서 끝납니다.</li>
  <li>9라운드 뒤 승점이 같으면 남은 포인트를 버리고 <b>둘 다 새로 33포인트</b>로 <b>최대 3라운드 연장</b>. <b>먼저 2승</b>하면 승리, 3라운드 뒤에도 같으면 무승부입니다.</li>
</ul>

<h4>읽는 법</h4>
<ul>
  <li><b>흑(0~9)</b>은 10 한 장으로 반드시 이길 수 있습니다. 다만 상대가 0을 냈다면 10을 주고 1점을 산 셈입니다.</li>
  <li><b>표시등이 꺼지는 순간</b>이 정보입니다. 예를 들어 5칸에서 4칸으로 내려갔다면 상대는 1~39P를 쓴 것이고, 색까지 흑이라면 <b>1~9P</b>로 좁혀집니다.</li>
  <li>이긴 사람이 다음 선공이라 <b>정보를 먼저 내놓는 부담</b>을 집니다. 아껴 이기고, 질 판은 작게 지는 것이 기본입니다.</li>
</ul>

<div class="callout">이 앱은 방송 규칙(99P·9R·5점 선취·5간 표시등·동점 시 33P·3R 연장)을 그대로 따릅니다. 정확한 포인트는 경기 종료 후 라운드 복기에서 모두 공개됩니다.</div>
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
    id: 'blackwhite2',
    name: '흑과 백 II',
    sub: 'BLACK & WHITE: 99',
    players: 2,
    playersLabel: '2인 (1:1)',
    genres: ['베팅', '심리'],
    roundLabel: '99P · 9라운드',
    desc: '99포인트를 아홉 판에 나눠 걸고, 자릿수 색과 남은 포인트 표시등만 보고 상대의 숫자를 읽어내는 심리 베팅.',
    playable: true,
    phase: 5,
    accent: 'gold',
    icon: '◐',
    rules: RULES_BW2,
  },
  {
    id: 'secretnumber',
    name: '시크릿 넘버',
    sub: 'SECRET NUMBER',
    players: 2,
    playersLabel: '2인 (1:1)',
    genres: ['추리', '심리'],
    roundLabel: '1~100 · 4라운드',
    desc: '내 번호는 나도 모른다. 티켓 단서와 내 끝자리만으로 1~100 사이 내 번호를 추리해 맞히는 1:1 두뇌전.',
    playable: true,
    phase: 5,
    accent: 'violet',
    icon: '?',
    rules: RULES_SN,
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
    genres: ['베팅', '수싸움'], roundLabel: '20칩 · 10라운드',
    desc: '내 뒷면과 상대 앞면만 보이는 양면 카드. 앞면 승부인지, 두 면을 모두 이겨야 하는 양면 승부인지 선언하며 팟을 키웁니다.',
    playable: true, phase: 2, accent: 'cyan', rules: RULES_TP,
  },
  {
    id: 'gyeolhap', name: '결! 합!', sub: 'GYEOL! HAP!', players: 2, playersLabel: '1~2인',
    genres: ['두뇌', '순발력'], roundLabel: '타임어택 · 3판',
    desc: '모양·색·배경이 모두 같거나 모두 다른 세 장을 찾아 합! 더 이상 없으면 결!로 +3점. 1인 기록과 2인 대결.',
    playable: true, phase: 2, accent: 'gold', rules: RULES_GH,
  },
  {
    id: 'samepicture', name: '같은 그림 찾기', sub: 'MEMORY DUEL', players: 2, playersLabel: '1~2인',
    genres: ['기억', '집중'], roundLabel: '8~10쌍',
    desc: '뒤집힌 타일에서 같은 그림 두 장을 찾아내는 기억력 대결. 맞히면 한 번 더, 틀리면 턴이 넘어갑니다.',
    playable: true, phase: 2, accent: 'violet', rules: RULES_MM,
  },
  {
    id: 'mathpuzzle', name: '산수 퍼즐', sub: 'ARITHMETIC', players: 1, playersLabel: '1~2인',
    genres: ['퍼즐', '계산'], roundLabel: '8라운드',
    desc: '목표 숫자와 숫자 타일, 사칙연산으로 수식을 만들어 목표를 맞히는 두뇌 퍼즐. 1인 기록과 2인 대결.',
    playable: true, phase: 2, accent: 'green', rules: RULES_MP,
  },

  /* ---------- Phase 3 ---------- */
  {
    id: 'twelve', name: '십이장기', sub: 'TWELVE JANGKI', players: 2, playersLabel: '2인 (1:1)',
    genres: ['전략', '보드'], roundLabel: '3×4 보드 · 승부까지',
    desc: '12칸 보드 위에서 왕·장·상·자와 포로 재사용으로 수싸움을 벌이는 초압축 전략 대결.',
    playable: true, phase: 3, accent: 'red', icon: '♟', rules: RULES_TWELVE,
  },
  {
    id: 'betrps', name: '베팅 가위바위보', sub: 'BETTING RPS', players: 2, playersLabel: '2인 (1:1)',
    genres: ['베팅', '심리'], roundLabel: '15칩 · 9라운드',
    desc: '숨겨진 관전자 9명의 패를 카운팅하며 승부 패 선택과 승·무·패 베팅을 번갈아 겨루는 심리전.',
    playable: true, phase: 3, accent: 'violet', icon: '✌', rules: RULES_BETRPS,
  },
  {
    id: 'monorail', name: '모노레일', sub: 'MONORAIL', players: 2, playersLabel: '2인 (1:1)',
    genres: ['전략', '계산'], roundLabel: '6×6 보드 · 16타일',
    desc: '직선·곡선 레일 타일을 일렬로 1~3장 놓아 순환선을 닫거나, 불가능 선언으로 상대를 몰아넣는 전략 게임.',
    playable: true, phase: 3, accent: 'cyan', icon: '🚝', rules: RULES_MONORAIL,
  },
  {
    id: 'quattro', name: '콰트로', sub: 'QUATTRO', players: 4, playersLabel: '2~4인',
    genres: ['전략', '보드'], roundLabel: '7×7 · 2~4인',
    desc: '자유 4목(7×7)과 중력 4목(7×6)에서 2~4명이 서로의 줄을 끊으며 4개를 먼저 잇는 다인 전략 게임.',
    playable: true, phase: 3, accent: 'gold', icon: '▦', rules: RULES_QUATTRO,
  },

  /* ---------- Phase 4 (완료) ---------- */
  {
    id: 'yut', name: '서바이벌 윷놀이', sub: 'SURVIVAL YUT', players: 4, playersLabel: '2~4인',
    genres: ['전략', '파티'], roundLabel: '2~4인 · 말 2~3개',
    desc: '29칸 정통 윷판에서 지름길·업기·잡기 보너스로 먼저 말을 완주시키는 다인 전략 윷놀이.',
    playable: true, phase: 4, accent: 'gold', icon: '🥢', rules: RULES_YUT,
  },
  {
    id: 'minority', name: '마이너리티 게임', sub: 'MINORITY GAME', players: 6, playersLabel: '5~7인',
    genres: ['심리', '다인'], roundLabel: '소수결 · 생존전',
    desc: '매 라운드 YES/NO 비밀 투표에서 적은 쪽(소수)만 살아남는 5~7인 심리 생존 게임. 빈 좌석 AI 채우기 지원.',
    playable: true, phase: 4, accent: 'violet', icon: '🎭', rules: RULES_MINORITY,
  },
  {
    id: 'society', name: '게임 오브 소사이어티', sub: 'SOCIETY', players: 6, playersLabel: '4~6인',
    genres: ['심리', '다인'], roundLabel: '5라운드 · 공공재',
    desc: '공동 목표 달성과 무임승차(배신) 사이에서 매 라운드 0~3코인을 비밀 기여하는 다인 협력 심리전.',
    playable: true, phase: 4, accent: 'cyan', icon: '🏛', rules: RULES_SOCIETY,
  },
  {
    id: 'memento', name: '메멘토', sub: 'MEMENTO', players: 1, playersLabel: '1~2인',
    genres: ['기억', '퍼즐'], roundLabel: '4×4~5×5 · 5라운드',
    desc: '잠시 빛나는 기억 조각 패턴을 암기해 똑같이 복원하는 두뇌 퍼즐. 1인 기록·AI·온라인 1:1 대결.',
    playable: true, phase: 4, accent: 'green', icon: '🧩', rules: RULES_MEMENTO,
  },
  {
    id: 'wallgo', name: '벽바둑', sub: 'WALL GO', players: 4, playersLabel: '2~4인',
    genres: ['전략', '보드'], roundLabel: '7×7 · 영역 분할',
    desc: '매 턴 말을 0~2칸 이동하고 사방 중 한 곳에 벽을 세워 자기만의 단독 영토를 가장 넓게 가두는 전략 보드게임.',
    playable: true, phase: 4, accent: 'cyan', icon: '🧱', rules: RULES_WALLGO,
  },
  {
    id: 'minusauction', name: '마이너스 경매', sub: 'MINUS AUCTION', players: 5, playersLabel: '3~5인',
    genres: ['경매', '심리'], roundLabel: '24장 · 연속 감면',
    desc: '칩을 내고 넘길지, 쌓인 칩과 함께 연속 숫자로 낚아챌지 눈치싸움을 벌이는 3~5인 대표 심리 경매전.',
    playable: true, phase: 4, accent: 'crimson', icon: '🏷', rules: RULES_MINUSAUCTION,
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
