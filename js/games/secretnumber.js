/* ==========================================================================
   games/secretnumber.js — 시크릿 넘버 (SECRET NUMBER · 1:1 추리)
   · 두 사람 모두 자기 번호를 모른다 (1~100)
   · 시작 단서: 자기 번호의 일의 자리 (본인에게만)
   · 티켓 4종(+ · × · ÷ · 0)을 4라운드에 걸쳐 하나씩, 동시에 비공개 선택
   · 자기 티켓으로 계산한 단서를 자기에게만 받는다
   · 4라운드 뒤 내 번호(+5/−5)와 상대 번호(+1/−1)를 제출
   · 앱 규칙: 방송 원작(다인 콘택트)을 1:1로 옮긴 적응 규칙
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, sleep, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const ROUNDS = 4;
const PICK_SECONDS = [0, 30, 60, 120];

const TICKETS = [
  { id: 'add', sym: '+', name: '더하기', desc: '두 번호의 합 (20 이하면 3~20 사이, 180 이상이면 180~199 사이)' },
  { id: 'mul', sym: '×', name: '곱하기', desc: '두 번호 곱의 일의 자리' },
  { id: 'div', sym: '÷', name: '나누기', desc: '큰 수 ÷ 작은 수의 몫 (나머지 버림)' },
  { id: 'zero', sym: '0', name: '0', desc: '두 번호 사이 정수에 들어 있는 0의 개수' },
];

const TICKET_KO = { add: '더하기', mul: '곱하기', div: '나누기', zero: '0' };

function randInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/** 티켓 단서 값 (문자열로 비교) */
export function clueValue(ticket, x, y) {
  const a = Number(x);
  const b = Number(y);
  if (ticket === 'add') {
    const s = a + b;
    if (s <= 20) return '3~20 사이';
    if (s >= 180) return '180~199 사이';
    return String(s);
  }
  if (ticket === 'mul') return String((a * b) % 10);
  if (ticket === 'div') {
    const hi = Math.max(a, b);
    const lo = Math.min(a, b);
    return String(Math.floor(hi / lo));
  }
  if (ticket === 'zero') {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    let n = 0;
    for (let v = lo + 1; v < hi; v += 1) {
      const m = String(v).match(/0/g);
      if (m) n += m.length;
    }
    return String(n);
  }
  return '?';
}

function clueText(ticket, value) {
  if (ticket === 'add') {
    if (value === '3~20 사이' || value === '180~199 사이') return value;
    return `두 번호의 합 = ${value}`;
  }
  if (ticket === 'mul') return `곱의 일의 자리 = ${value}`;
  if (ticket === 'div') return `큰 수 ÷ 작은 수의 몫 = ${value}`;
  return `사이의 0 개수 = ${value}`;
}

export function mountSecretNumber(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('secretnumber');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    names: { A: '', B: '' },
    numbers: { A: 0, B: 0 },
    ones: { A: 0, B: 0 },
    tickets: { A: [], B: [] },
    clues: { A: [], B: [] },
    picks: { A: null, B: null },
    round: 1,
    phase: 'pick',
    viewer: 'A',
    guesses: { A: { own: '', opp: '' }, B: { own: '', opp: '' } },
    guessDraft: { own: '', opp: '' },
    score: { A: 0, B: 0 },
    finalWinner: null,
    busy: false,
    thinking: false,
    noteOpen: false,
    clueModalOpen: false,
  };

  if (online && room.seat === 'B') S.timerSec = 0;

  let dead = false;
  let setupApi = null;
  const timers = new Set();

  const other = (p) => (p === 'A' ? 'B' : 'A');
  const nameOf = (p) => S.names[p] || (p === 'A' ? 'P1' : 'P2');
  const persona = () => personaById(S.persona);

  function wait(ms) {
    return new Promise((res) => {
      const t = window.setTimeout(() => { if (!dead) res(); }, ms);
      timers.add(t);
    });
  }
  function clearTimers() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  }

  /* ======================================================================
     추리 엔진 — 내가 받은 단서 + 내 끝자리로 가능한 (내 번호, 상대 번호) 계산
     ====================================================================== */
  function candidatesFor(me) {
    const d = S.ones[me];
    const clues = S.clues[me] || [];
    const out = [];
    for (let x = 1; x <= 100; x += 1) {
      if (x % 10 !== d) continue;
      for (let y = 1; y <= 100; y += 1) {
        let ok = true;
        for (let i = 0; i < clues.length; i += 1) {
          if (clueValue(clues[i].ticket, x, y) !== clues[i].value) { ok = false; break; }
        }
        if (ok) out.push([x, y]);
      }
    }
    return out;
  }

  function candidateSummary(me) {
    const cands = candidatesFor(me);
    const mine = new Map();
    const theirs = new Map();
    cands.forEach(([x, y]) => {
      mine.set(x, (mine.get(x) || 0) + 1);
      theirs.set(y, (theirs.get(y) || 0) + 1);
    });
    return { cands, mine, theirs };
  }

  /* ======================================================================
     제한시간
     ====================================================================== */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function needsHumanNow() {
    if (dead || S.screen !== 'play') return false;
    if (!(S.timerSec > 0)) return false;
    if (S.phase === 'guess') return true;
    if (S.phase === 'pick') return canPickNow(S.viewer);
    return false;
  }

  function syncTimer() {
    if (dead || timer.paused) return;
    if (needsHumanNow()) {
      if (!timer.running) timer.start(S.timerSec);
    } else if (timer.running) {
      timer.stop();
    }
  }

  function timerCap() {
    if (S.thinking) return '상대 사고 중';
    if (S.phase === 'guess') return '정답 제출';
    if (S.phase === 'pick') return '티켓 선택';
    return '대기';
  }

  function timerHTML() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return '';
    return `<div class="turn-timer" data-tt>
      <span class="tt-ico" aria-hidden="true">⏱</span>
      <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
      <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
      <span class="tt-cap">${esc(timerCap())}</span>
    </div>`;
  }

  function paintTimer() {
    if (dead) return;
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const active = snap.running || snap.paused;
    const totalMs = snap.total || S.timerSec * 1000;
    const left = active ? snap.left : totalMs;
    const pct = active ? Math.max(0, Math.min(1, left / (totalMs || 1))) : 1;
    host.classList.toggle('is-idle', !active);
    host.classList.toggle('danger', active && left <= 5000);
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${(pct * 100).toFixed(1)}%`;
  }

  function onTimeout() {
    if (dead) { return; }
    if (S.phase === 'pick') {
      const left = S.tickets[S.viewer] || [];
      if (!left.length) return;
      toast('시간 초과 · 남은 티켓 자동 선택', 2200);
      pickTicket(S.viewer, left[Math.floor(Math.random() * left.length)]);
      return;
    }
    if (S.phase === 'guess') {
      toast('시간 초과 · 정답 자동 제출', 2200);
      submitGuess(S.viewer, { own: null, opp: null });
    }
  }

  function onModalEvent(e) {
    if (dead) return;
    if (e.detail && e.detail.open) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvent);

  /* ======================================================================
     매치 생명주기
     ====================================================================== */
  function newMatch() {
    clearTimers();
    timer.stop();
    closeSetupSheet();
    if (!online) setMatchPrefs('secretnumber', { timer: S.timerSec });
    if (S.mode === 'ai') setPref('lastPersona', S.persona);

    const st = loadState();
    const rm = (room && room.meta) || {};
    S.names = online
      ? { A: rm.hostName || '호스트', B: rm.guestName || '게스트' }
      : {
        A: S.mode === 'local' ? st.players.p1 : st.players.me,
        B: S.mode === 'local' ? st.players.p2 : `AI · ${persona().name}`,
      };

    let a = randInt(1, 100);
    let b = randInt(1, 100);
    while (b === a) b = randInt(1, 100);
    S.numbers = { A: a, B: b };
    S.ones = { A: a % 10, B: b % 10 };
    S.tickets = { A: TICKETS.map((t) => t.id), B: TICKETS.map((t) => t.id) };
    S.clues = { A: [], B: [] };
    S.picks = { A: null, B: null };
    S.round = 1;
    S.phase = 'pick';
    S.guesses = { A: { own: '', opp: '' }, B: { own: '', opp: '' } };
    S.guessDraft = { own: '', opp: '' };
    S.score = { A: 0, B: 0 };
    S.finalWinner = null;
    S.screen = 'play';
    S.busy = false;
    S.thinking = false;
    S.viewer = online ? seat : 'A';
    S.busy = S.mode === 'local';
    paint();
    if (S.mode === 'local') localRoundStart();
  }

  async function localRoundStart() {
    S.busy = true;
    paint();
    await showCurtain({
      name: nameOf('A'),
      tag: `ROUND ${S.round} · 콘택트`,
      text: '두 사람이 <b>같은 라운드에 티켓 1장</b>을 냅니다.<br>단서는 각자에게만 공개됩니다.',
      hint: '화면을 터치해 티켓을 고르세요',
    });
    if (dead) return;
    S.busy = false;
    openPickModal('A');
  }

  /* ======================================================================
     티켓 선택 → 단서
     ====================================================================== */
  function canPickNow(p) {
    if (S.busy || S.screen !== 'play' || S.phase !== 'pick') return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.picks[p]) return false;
    return (S.tickets[p] || []).length > 0;
  }

  function pickTicket(player, ticket) {
    if (dead || !canPickNow(player)) return;
    if (!(S.tickets[player] || []).includes(ticket)) return;
    if (online && !isHost) {
      if (player !== seat || actSync.isLocked()) return;
      S.tickets[player] = S.tickets[player].filter((t) => t !== ticket);
      S.picks[player] = ticket;
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'pick', ticket, seq });
      paint(false);
      return;
    }
    S.tickets[player] = S.tickets[player].filter((t) => t !== ticket);
    S.picks[player] = ticket;
    sfx.tap();

    if (player === 'A' && S.mode === 'local') {
      openPickModal('B');
      return;
    }
    if (S.mode === 'ai' && player === 'A') {
      // AI 차례
      aiPick();
      return;
    }
    finishPick();
  }

  async function aiPick() {
    if (dead) return;
    S.thinking = true;
    paint();
    await wait(780 + Math.random() * 700);
    if (dead) return;
    S.thinking = false;
    const left = S.tickets.B;
    if (!left.length) { finishPick(); return; }
    const ticket = chooseAiTicket(left);
    S.tickets.B = left.filter((t) => t !== ticket);
    S.picks.B = ticket;
    sfx.tap();
    finishPick();
  }

  function chooseAiTicket(left) {
    const tune = S.persona;
    const cands = candidatesFor('B');
    if (!cands.length) return left[0];
    let best = left[0];
    let bestCost = Infinity;
    left.forEach((t) => {
      const groups = new Map();
      cands.forEach(([x, y]) => {
        const v = clueValue(t, x, y);
        groups.set(v, (groups.get(v) || 0) + 1);
      });
      let expected = 0;
      groups.forEach((n) => { expected += (n * n) / cands.length; });
      const noise = tune === 'bluffer' ? Math.random() * 260 : tune === 'aggressive' ? Math.random() * 90 : Math.random() * 40;
      if (expected + noise < bestCost) { bestCost = expected + noise; best = t; }
    });
    return best;
  }

  function finishPick() {
    const a = S.picks.A;
    const b = S.picks.B;
    if (!a || !b) return;
    S.clues.A.push({ round: S.round, ticket: a, value: clueValue(a, S.numbers.A, S.numbers.B) });
    S.clues.B.push({ round: S.round, ticket: b, value: clueValue(b, S.numbers.B, S.numbers.A) });
    S.phase = 'clue';
    S.viewer = online ? seat : 'A';
    paint();
    afterClues();
  }

  async function afterClues() {
    if (S.mode === 'local') {
      await sleep(120);
      if (dead) return;
      await openClueModal('A');
      if (dead) return;
      await openClueModal('B');
      if (dead) return;
    } else if (S.mode === 'ai') {
      await sleep(1100);
      if (dead) return;
    }
    S.picks = { A: null, B: null };
    if (S.round >= ROUNDS) {
      S.phase = 'guess';
      S.guessDraft = { own: '', opp: '' };
      paint();
      if (S.mode === 'local') openGuessModal('A');
      return;
    }
    S.round += 1;
    S.phase = 'pick';
    paint();
    if (S.mode === 'local') localRoundStart();
  }

  /* ---------- 로컬: 비공개 모달 ---------- */
  function openPickModal(p) {
    if (dead) return;
    const left = S.tickets[p] || [];
    const api = openModal({
      kicker: `ROUND ${S.round} · CONTACT`,
      title: `${nameOf(p)} · 티켓 선택`,
      className: 'sn-pick-modal',
      body: `<p class="sn-modal-note">상대에게 보이지 않게 티켓 1장을 고르세요.</p>
        <div class="sn-ticket-grid">
          ${TICKETS.map((t) => {
            const has = left.includes(t.id);
            return `<button class="sn-ticket ${has ? '' : 'is-used'}" type="button" data-ticket="${t.id}" ${has ? '' : 'disabled'}>
              <span class="sn-tk-sym">${t.sym}</span>
              <span class="sn-tk-name">${t.name}</span>
              <span class="sn-tk-desc">${esc(t.desc)}</span>
            </button>`;
          }).join('')}
        </div>`,
      foot: `<button class="btn btn-ghost btn-block" data-act="close" type="button">닫기</button>`,
    });
    api.body.addEventListener('click', (e) => {
      const el = e.target.closest('[data-ticket]');
      if (!el || el.disabled) return;
      const t = el.dataset.ticket;
      api.close();
      pickTicket(p, t);
    });
    api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
    api.setOnClose(() => {
      if (!dead && !S.picks[p] && S.screen === 'play' && S.phase === 'pick') {
        window.setTimeout(() => { if (!dead && !S.picks[p]) openPickModal(p); }, 220);
      }
    });
  }

  function openClueModal(p) {
    return new Promise((resolve) => {
      const clue = S.clues[p][S.clues[p].length - 1];
      if (!clue) { resolve(); return; }
      let done = false;
      const api = openModal({
        kicker: `ROUND ${S.round} · ${nameOf(p)}`,
        title: '받은 단서',
        className: 'sn-clue-modal',
        body: `<div class="sn-clue-big">
            <span class="sn-clue-tk">${TICKETS.find((t) => t.id === clue.ticket).sym}</span>
            <b>${esc(clueText(clue.ticket, clue.value))}</b>
          </div>
          <p class="sn-modal-note">이 단서는 <b>${esc(nameOf(p))}</b>만 봅니다. 확인했으면 닫아 주세요.</p>`,
        foot: `<button class="btn btn-gold btn-block" data-act="ok" type="button">확인</button>`,
      });
      api.setOnClose(() => { if (!done) { done = true; resolve(); } });
      api.foot.querySelector('[data-act="ok"]').addEventListener('click', () => {
        done = true;
        api.close();
        resolve();
      });
    });
  }

  /* ======================================================================
     정답 제출
     ====================================================================== */
  function submitGuess(player, draft) {
    if (dead || S.phase !== 'guess' || S.screen !== 'play') return;
    if (S.guesses[player] && S.guesses[player].own !== '') return;
    if (online && !isHost) {
      if (player !== seat || actSync.isLocked()) return;
      const own = draft.own === '' || draft.own == null ? '' : Math.max(1, Math.min(100, Math.round(Number(draft.own))));
      const opp = draft.opp === '' || draft.opp == null ? '' : Math.max(1, Math.min(100, Math.round(Number(draft.opp))));
      S.guesses.B = { own, opp };
      const seq = actSync.nextSeq();
      sfx.tap();
      sendAction({ t: 'guess', own: draft.own, opp: draft.opp, seq });
      paint(false);
      return;
    }
    const own = draft.own === '' || draft.own == null ? '' : Math.max(1, Math.min(100, Math.round(Number(draft.own))));
    const opp = draft.opp === '' || draft.opp == null ? '' : Math.max(1, Math.min(100, Math.round(Number(draft.opp))));
    S.guesses[player] = { own, opp };
    sfx.tap();
    paint();

    if (S.mode === 'ai' && player === 'A') { aiGuess(); return; }
    if (S.mode === 'local' && player === 'A') { openGuessModal('B'); return; }
    if (S.mode === 'local' && player === 'B') { finishMatch(); return; }
    maybeFinish();
  }

  function maybeFinish() {
    const aDone = S.guesses.A && S.guesses.A.own !== '';
    const bDone = S.guesses.B && S.guesses.B.own !== '';
    if (S.mode === 'online' && isHost && aDone && bDone) finishMatch();
  }

  function openGuessModal(p) {
    if (dead) return;
    const api = openModal({
      kicker: `${nameOf(p)} · FINAL ANSWER`,
      title: '최종 정답 제출',
      className: 'sn-guess-modal',
      body: `<p class="sn-modal-note">상대에게 보이지 않게 입력하세요. 내 번호 <b>+5/−5</b> · 상대 번호 <b>+1/−1</b></p>${guessFormHTML(p)}`,
      foot: `<button class="btn btn-gold btn-block" data-act="submit" type="button">제출</button>`,
    });
    api.foot.querySelector('[data-act="submit"]').addEventListener('click', () => {
      const own = api.body.querySelector('[data-g="own"]').value;
      const opp = api.body.querySelector('[data-g="opp"]').value;
      api.close();
      submitGuess(p, { own: own === '' ? null : own, opp: opp === '' ? null : opp });
    });
  }

  async function aiGuess() {
    if (dead) return;
    S.thinking = true;
    paint();
    await wait(900 + Math.random() * 600);
    if (dead) return;
    S.thinking = false;
    const { cands, mine, theirs } = candidateSummary('B');
    let own = '';
    let opp = '';
    if (cands.length) {
      let bestX = null;
      let bestN = -1;
      mine.forEach((n, x) => { if (n > bestN) { bestN = n; bestX = x; } });
      let bestY = null;
      let bestM = -1;
      cands.forEach(([x, y]) => {
        if (bestX != null && x !== bestX) return;
        const n = theirs.get(y) || 0;
        if (n > bestM) { bestM = n; bestY = y; }
      });
      own = bestX;
      opp = bestY == null ? '' : bestY;
      // 성향: 블러핑형은 가끔 후보 밖으로 흔든다
      if (S.persona === 'bluffer' && Math.random() < 0.25) {
        own = Math.max(1, Math.min(100, own + randInt(-9, 9)));
      }
    }
    S.guesses.B = { own, opp };
    finishMatch();
  }

  function computeScores() {
    const sc = { A: 0, B: 0 };
    ['A', 'B'].forEach((p) => {
      const g = S.guesses[p] || {};
      if (g.own === '' || g.own == null) sc[p] -= 5;
      else sc[p] += Number(g.own) === S.numbers[p] ? 5 : -5;
      if (g.opp !== '' && g.opp != null) sc[p] += Number(g.opp) === S.numbers[other(p)] ? 1 : -1;
    });
    return sc;
  }

  function finishMatch() {
    if (S.screen === 'result' || S.phase !== 'guess') return;
    S.score = computeScores();
    let w = S.score.A > S.score.B ? 'A' : S.score.B > S.score.A ? 'B' : 'draw';
    if (w === 'draw') {
      const okA = Number(S.guesses.A.own) === S.numbers.A;
      const okB = Number(S.guesses.B.own) === S.numbers.B;
      if (okA !== okB) w = okA ? 'A' : 'B';
      else {
        const oA = S.guesses.A.opp !== '' && Number(S.guesses.A.opp) === S.numbers.B;
        const oB = S.guesses.B.opp !== '' && Number(S.guesses.B.opp) === S.numbers.A;
        if (oA !== oB) w = oA ? 'A' : 'B';
      }
    }
    S.finalWinner = w;
    S.screen = 'result';
    clearTimers();
    timer.stop();

    const meta = { persona: S.persona, personaName: persona().name, numbers: { ...S.numbers } };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'secretnumber',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { numbers: { ...S.numbers } },
      });
    } else {
      addMatch({
        gameId: 'secretnumber',
        mode: S.mode,
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        meta,
      });
    }
    if (w === 'A' || (S.mode === 'local' && w !== 'draw')) sfx.win();
    else if (w === 'draw') sfx.draw();
    else sfx.lose();
    paint();
  }

  /* ======================================================================
     온라인 동기화
     ====================================================================== */
  function guestSnapshot() {
    const reveal = S.screen === 'result';
    return {
      gameId: 'secretnumber',
      screen: S.screen,
      mode: 'online',
      viewer: 'B',
      round: S.round,
      phase: S.phase,
      names: { ...S.names },
      onesSelf: S.ones.B,
      ticketsSelf: S.tickets.B.slice(),
      cluesSelf: S.clues.B.slice(),
      oppTickets: S.tickets.A.length,
      myPick: S.picks.B,
      myGuess: S.guesses.B,
      thinking: !!S.thinking,
      busy: !!S.busy,
      reveal,
      numbers: reveal ? { ...S.numbers } : null,
      guesses: reveal ? { ...S.guesses } : null,
      score: reveal ? { ...S.score } : null,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'secretnumber') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    Object.assign(S, snap);
    S.viewer = 'B';
    S.mode = 'online';
    S.online = true;
    S.seat = 'B';
    S.ones = { A: 0, B: snap.onesSelf };
    S.tickets = { A: new Array(snap.oppTickets || 0), B: snap.ticketsSelf || [] };
    S.clues = { A: [], B: snap.cluesSelf || [] };
    S.picks = { A: null, B: snap.myPick || null };
    S.guesses = { A: {}, B: snap.myGuess || { own: '', opp: '' } };
    if (snap.screen === 'play' && snap.round === 1 && snap.phase === 'pick' && !(snap.cluesSelf || []).length) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'secretnumber',
        winner: snap.finalWinner,
        scoreA: snap.score.A,
        scoreB: snap.score.B,
        names: snap.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 제출할 수 없습니다 — 화면이 갱신되었습니다', 2200);
    }
    paint(false);
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  function paint(publish = true) {
    if (dead) return;
    if (S.screen === 'wait') {
      renderConnecting(root, `${nameOf('A')}님과 연결 중`, '경기가 시작되면 화면이 바뀝니다');
      return;
    }
    if (S.screen === 'setup') renderSetup();
    else if (S.screen === 'result') renderResult();
    else renderGame();
    syncTimer();
    paintTimer();
    if (publish && online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">SECRET NUMBER</div>
        <h1>시크릿 넘버${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  /* ---------- 설정 ---------- */
  function setupRows() {
    const st = loadState();
    const local = S.mode === 'local';
    return [
      ['대전 방식', local ? '한 기기 돌려쓰기' : `AI 대전 · ${persona().name}`],
      ['라운드', `${ROUNDS}라운드 (티켓 ${TICKETS.length}종)`],
      ['매 턴 제한시간', S.timerSec > 0 ? `${S.timerSec}초` : '무제한'],
      ['플레이어', local ? `${st.players.p1} · ${st.players.p2}` : `${st.players.me} vs AI · ${persona().name}`],
    ];
  }

  function renderSetup() {
    shell(`
      ${head(`1~100 · ${ROUNDS}라운드`)}
      <div class="setup">
        <div class="setup-hero">
          <span class="eyebrow">MATCH SETUP</span>
          <h2>내 번호를 알아내세요</h2>
          <p>두 사람 모두 <b>자기 번호를 모릅니다.</b><br>티켓으로 단서를 얻어 내 번호와 상대 번호를 추리하세요.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-card-head"><span>경기 설정</span><span class="ms-edit">변경 ›</span></div>
          ${setupRows().map(([k, v]) => `<div class="ms-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <div style="height:6px"></div>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </div>
    `);
  }

  function sheetBodyHTML() {
    const local = S.mode === 'local';
    const st = loadState();
    return `
      <div class="ms-quick-note">지난 설정 — <b>${matchPrefs('secretnumber').timer > 0 ? `${matchPrefs('secretnumber').timer}초` : '무제한'}</b></div>

      <div class="setup-block">
        <div class="lbl">대전 방식</div>
        <div class="seg seg-2">
          <button type="button" data-mode="ai" class="is-active gold">AI 대전</button>
          <button type="button" data-mode="online" class="">온라인 방</button>
        </div>
      </div>

      <div class="setup-block ${local ? 'hide' : ''}">
        <div class="lbl">AI 성향</div>
        <div class="persona-grid">
          ${PERSONAS.map((p2) => `
            <button class="persona ${p2.id === S.persona ? 'is-active' : ''}" data-persona="${p2.id}" type="button">
              <span class="p-ico">${p2.icon}</span>
              <span class="p-name">${esc(p2.name)}</span>
              <span class="p-desc">${esc(p2.desc)}</span>
            </button>`).join('')}
        </div>
      </div>

      <div class="setup-block">
        <div class="lbl">매 턴 제한시간</div>
        <div class="seg seg-4">
          ${PICK_SECONDS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t > 0 ? `${t}초` : '무제한'}</button>`).join('')}
        </div>
        <p class="seg-note">티켓을 고르는 시간과 정답을 쓰는 시간에 카운트다운이 걸립니다. 끝나면 남은 티켓 하나와 빈 정답이 자동 제출됩니다.</p>
      </div>

      <div class="setup-block">
        <div class="lbl">플레이어</div>
        <div class="setup-note">
          ${local
            ? `<b>${esc(st.players.p1)}</b> · <b>${esc(st.players.p2)}</b> — 티켓과 단서는 모달로 가려서 확인합니다.`
            : `<b>${esc(st.players.me)}</b> vs <b>AI · ${esc(persona().name)}</b>`}
        </div>
      </div>`;
  }

  function closeSetupSheet() {
    const api = setupApi;
    setupApi = null;
    if (api) api.close();
  }

  function openSetupSheet() {
    if (setupApi || dead) return;
    const api = openModal({
      kicker: 'MATCH SETUP',
      title: '시크릿 넘버 · 경기 설정',
      className: 'setup-sheet',
      body: sheetBodyHTML(),
      foot: `<button class="btn btn-ghost" data-sheet="quick" type="button">바로 시작</button>
             <button class="btn btn-gold" data-sheet="start" type="button">대전 시작</button>`,
    });
    setupApi = api;
    api.setOnClose(() => {
      if (setupApi === api) setupApi = null;
      if (!dead && S.screen === 'setup') paint();
    });
    api.body.addEventListener('click', (e) => {
      const modeEl = e.target.closest('[data-mode]');
      if (modeEl) {
        sfx.tap();
        if (modeEl.dataset.mode === 'online') {
          api.close();
          ctx.go('#/online?game=secretnumber');
          return;
        }
        S.mode = modeEl.dataset.mode === 'local' ? 'local' : 'ai';
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const pEl = e.target.closest('[data-persona]');
      if (pEl) {
        sfx.tap();
        S.persona = pEl.dataset.persona;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
        return;
      }
      const tEl = e.target.closest('[data-timer]');
      if (tEl) {
        sfx.tap();
        S.timerSec = Number(tEl.dataset.timer) || 0;
        api.body.innerHTML = sheetBodyHTML();
        if (S.screen === 'setup') paint();
      }
    });
    api.foot.querySelector('[data-sheet="quick"]').addEventListener('click', () => {
      sfx.tap();
      S.timerSec = Number(matchPrefs('secretnumber').timer) || 0;
      newMatch();
    });
    api.foot.querySelector('[data-sheet="start"]').addEventListener('click', () => {
      sfx.tap();
      newMatch();
    });
  }

  /* ---------- 게임 화면 ---------- */
  function ticketChipHTML(t, used) {
    return `<span class="sn-chip ${used ? 'is-used' : ''}">
      <b>${t.sym}</b><i>${TICKET_KO[t.id]}</i>
    </span>`;
  }

  function myTicketSetHTML(p) {
    const left = S.tickets[p] || [];
    const usable = canPickNow(p);
    return `<div class="sn-tickets">
      ${TICKETS.map((t) => {
        const has = left.includes(t.id);
        return `<button class="sn-ticket ${has ? '' : 'is-used'}" type="button" data-ticket="${t.id}"
          ${has && usable ? '' : 'disabled'}>
          <span class="sn-tk-sym">${t.sym}</span>
          <span class="sn-tk-name">${TICKET_KO[t.id]}</span>
        </button>`;
      }).join('')}
    </div>`;
  }

  function clueListHTML(p) {
    const clues = S.clues[p] || [];
    if (!clues.length) return `<div class="sn-empty">아직 받은 단서가 없습니다</div>`;
    return `<div class="sn-clue-list">
      ${clues.map((c) => {
        const t = TICKETS.find((x) => x.id === c.ticket);
        return `<div class="sn-clue-row">
          <span class="sn-clue-tk">${t ? t.sym : '?'}</span>
          <span class="sn-clue-txt">${esc(clueText(c.ticket, c.value))}</span>
          <span class="sn-clue-r">R${c.round}</span>
        </div>`;
      }).join('')}
    </div>`;
  }

  function noteHTML(p) {
    const { cands, mine } = candidateSummary(p);
    const list = [...mine.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const total = mine.size;
    return `<details class="log-box" ${S.noteOpen ? 'open' : ''}>
      <summary>추리 노트 · 내 번호 후보 ${total}가지<span class="chev">▾</span></summary>
      <div class="sn-note">
        <div class="sn-note-head">
          <span>끝자리 <b>${S.ones[p]}</b> + 단서 ${(S.clues[p] || []).length}개로 계산</span>
          <span>가능한 조합 <b>${cands.length}</b></span>
        </div>
        ${list.length ? `<div class="sn-cand-row">
          ${list.map(([x, n]) => `<span class="sn-cand ${n === 1 ? 'is-sure' : ''}">${x}<i>${n}</i></span>`).join('')}
        </div>` : '<div class="sn-empty">단서가 서로 맞지 않습니다. 다시 확인해 주세요.</div>'}
        <p class="infer-note">숫자 아래 작은 값은 그 번호가 남은 경우의 수입니다. <b>1</b>이면 확정입니다. 단서는 나만 볼 수 있습니다.</p>
      </div>
    </details>`;
  }

  function guessFormHTML(p) {
    const g = S.guesses[p] || { own: '', opp: '' };
    const isLocalB = S.mode === 'local' && p === 'B';
    return `<div class="sn-guess-form">
      <div class="field">
        <label for="sn-own">내 번호 (1~100)</label>
        <input class="input" id="sn-own" data-g="own" type="number" min="1" max="100" inputmode="numeric"
          value="${esc(String(g.own == null ? '' : g.own))}" placeholder="1~100">
      </div>
      <div class="field">
        <label for="sn-opp">상대 번호 (선택 · 맞히면 +1)</label>
        <input class="input" id="sn-opp" data-g="opp" type="number" min="1" max="100" inputmode="numeric"
          value="${esc(String(g.opp == null ? '' : g.opp))}" placeholder="모르면 비워두세요">
      </div>
      ${isLocalB ? '' : ''}
    </div>`;
  }

  function guessPanelHTML() {
    if (S.phase !== 'guess') return '';
    const p = S.viewer;
    const ownDone = S.guesses[p] && S.guesses[p].own !== '';
    if (S.thinking) return `<div class="sn-wait">상대가 정답을 쓰고 있습니다…</div>`;
    if (ownDone) return `<div class="sn-wait">정답을 제출했습니다. 상대를 기다리는 중…</div>`;
    return `<div class="sn-guessbox">
      <div class="sn-guess-head"><span>최종 정답</span><span class="sn-guess-hint">내 번호 ±5 · 상대 번호 ±1</span></div>
      ${guessFormHTML(p)}
      <button class="btn btn-gold btn-block btn-lg" data-act="submit-guess" type="button">정답 제출</button>
    </div>`;
  }

  function renderGame() {
    const p = S.viewer;
    const guessPhase = S.phase === 'guess';
    const myGuessed = !!(S.guesses[p] && S.guesses[p].own !== '');
    const tb = guessPhase
      ? (myGuessed
        ? turnBannerHTML({ state: 'wait', label: '정답 제출 완료', detail: '상대의 제출을 기다리는 중…' })
        : turnBannerHTML({ state: 'mine', label: '최종 정답', detail: '내 번호를 추리해 제출하세요' }))
      : canPickNow(p)
        ? turnBannerHTML({ state: 'mine', detail: '콘택트 티켓 1장을 선택하세요' })
        : turnBannerHTML({ state: 'opp', detail: `${nameOf(other(p))}님의 선택을 기다리는 중…` });
    shell(`
      ${head(guessPhase ? 'FINAL ANSWER' : `R${S.round}/${ROUNDS}`)}
      ${onlineBanner()}
      ${tb}
      ${timerHTML()}

      <div class="sn-board">
        <div class="sn-row">
          <div class="sn-me">
            <span class="sn-lbl">내 번호</span>
            <span class="sn-q">?</span>
            <span class="sn-ones">끝자리 <b>${S.ones[p]}</b></span>
          </div>
          <div class="sn-mid">
            <span class="sn-round">${guessPhase ? 'ANSWER' : `ROUND ${S.round}`}</span>
            <span class="sn-prog">
              ${Array.from({ length: ROUNDS }).map((_, i) => `<i class="${i < (S.clues[p] || []).length ? 'is-done' : i === S.clues[p].length && !guessPhase ? 'is-now' : ''}"></i>`).join('')}
            </span>
          </div>
          <div class="sn-opp">
            <span class="sn-lbl">상대</span>
            <span class="sn-q">?</span>
            <span class="sn-tk-left">티켓 ${(S.tickets.A || []).length}장</span>
          </div>
        </div>

        <div class="sn-clue-box">
          <div class="sn-sec-head"><span>내가 받은 단서</span><span>${(S.clues[p] || []).length}/${ROUNDS}</span></div>
          ${clueListHTML(p)}
        </div>
      </div>

      ${guessPhase ? guessPanelHTML() : `
        <div class="sn-pick-area">
          <div class="sn-sec-head"><span>${canPickNow(p) ? '티켓 1장을 고르세요' : (S.thinking ? '상대가 티켓을 고르는 중…' : '콘택트 대기 중…')}</span><span>남은 ${(S.tickets[p] || []).length}장</span></div>
          ${myTicketSetHTML(p)}
          <p class="seg-note">같은 라운드에 둘 다 티켓을 냅니다. 내가 고른 티켓으로 계산한 <b>단서가 나에게만</b> 옵니다.</p>
        </div>
      `}

      ${noteHTML(p)}
    `);
  }

  /* ---------- 결과 ---------- */
  function renderResult() {
    const w = S.finalWinner;
    const local = S.mode === 'local';
    const myWin = online ? w === seat : w === 'A';
    const title = w === 'draw' ? '무승부' : local ? `${nameOf(w)} 승리` : myWin ? '승리' : '패배';
    const cls = w === 'draw' ? 'draw' : (!local && !myWin) ? 'lose' : 'win';

    const rows = ['A', 'B'].map((p) => {
      const g = S.guesses[p] || {};
      const ownOk = Number(g.own) === S.numbers[p];
      const oppOk = g.opp !== '' && Number(g.opp) === S.numbers[other(p)];
      return `<div class="sn-res-row">
        <span class="sn-res-name">${esc(nameOf(p))}</span>
        <span class="sn-res-num">정답 <b>${S.numbers[p]}</b></span>
        <span class="sn-res-ans">${esc(String(g.own == null || g.own === '' ? '—' : g.own))} <i class="${ownOk ? 'ok' : 'no'}">${ownOk ? '+5' : '−5'}</i></span>
        <span class="sn-res-ans">${esc(String(g.opp == null || g.opp === '' ? '—' : g.opp))} <i class="${oppOk ? 'ok' : 'no'}">${oppOk ? '+1' : (g.opp === '' || g.opp == null ? '0' : '−1')}</i></span>
      </div>`;
    }).join('');

    const clues = ['A', 'B'].map((p) => `<div class="sn-res-clue">
        <span class="sn-res-name">${esc(nameOf(p))}</span>
        <span class="sn-res-clue-list">${(S.clues[p] || []).map((c) => {
          const t = TICKETS.find((x) => x.id === c.ticket);
          return `<span class="sn-mini-clue"><b>${t ? t.sym : '?'}</b>${esc(clueText(c.ticket, c.value))}</span>`;
        }).join('')}</span>
      </div>`).join('');

    shell(`
      ${head('1~100 추리')}
      <div class="result-screen">
        <div class="confetti">${Array.from({ length: 12 }).map((_, i) => `<i style="--dx:${(Math.random() * 220 - 110).toFixed(0)}px;--dy:${(120 + Math.random() * 160).toFixed(0)}px;animation-delay:${(i * 0.05).toFixed(2)}s;background:${['#d9b65f', '#b49bff', '#63e6ff', '#3fe0a1'][i % 4]}"></i>`).join('')}</div>
        <div class="rs-badge">MATCH RESULT</div>
        <div class="rs-title ${cls}">${esc(title)}</div>
        <p class="rs-sub">${w === 'draw' ? '점수와 정답이 모두 같았습니다.' : `${esc(nameOf(w))}님이 ${S.score[w]} : ${S.score[other(w)]}로 이겼습니다.`}</p>

        <div class="rs-score">
          <div class="rsp me"><span class="n">${S.score.A}</span><span class="l">${esc(nameOf('A'))}</span></div>
          <span class="dash">:</span>
          <div class="rsp them"><span class="n">${S.score.B}</span><span class="l">${esc(nameOf('B'))}</span></div>
        </div>

        <div class="rs-recap">
          <div class="rc-head">정답 공개</div>
          <div class="sn-res-head"><span>이름</span><span>실제 번호</span><span>내 번호 제출</span><span>상대 번호 제출</span></div>
          ${rows}
        </div>

        <div class="rs-recap" style="margin-top:10px">
          <div class="rc-head">받은 단서</div>
          ${clues}
        </div>

        <div class="rs-actions">
          <button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 겨루기</button>
          <div class="row">
            <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
            <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>
          </div>
        </div>
      </div>
    `);
  }

  /* ======================================================================
     이벤트
     ====================================================================== */
  function onClick(e) {
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const a = actEl.dataset.act;
      if (a === 'back' || a === 'lobby') {
        sfx.tap();
        if (online) { backToRoom(ctx, room); return; }
        ctx.go('#/lobby');
        return;
      }
      if (a === 'rules') { sfx.tap(); openRules('secretnumber'); return; }
      if (a === 'start') {
        sfx.tap();
        if (online) return;
        newMatch();
        return;
      }
      if (a === 'options') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        openSetupSheet();
        return;
      }
      if (a === 'submit-guess') {
        if (S.phase !== 'guess') return;
        const own = root.querySelector('[data-g="own"]');
        const opp = root.querySelector('[data-g="opp"]');
        if (!own || own.value === '') { toast('내 번호를 입력해 주세요', 2000); return; }
        sfx.tap();
        submitGuess(S.viewer, { own: own.value, opp: opp ? opp.value : null });
        return;
      }
      if (a === 'rematch') {
        sfx.tap();
        if (online && !isHost) { if (actSync.isLocked()) return; sendAction({ t: 'rematch', seq: actSync.nextSeq() }); paint(false); return; }
        newMatch();
        return;
      }
      if (a === 'setup') {
        sfx.tap();
        if (online) { toast('경기 설정은 방 대기실에서 바꿀 수 있습니다', 2000); return; }
        S.screen = 'setup';
        paint();
        openSetupSheet();
        return;
      }
    }

    const tk = e.target.closest('[data-ticket]');
    if (tk && !tk.disabled) {
      if (!canPickNow(S.viewer)) return;
      pickTicket(S.viewer, tk.dataset.ticket);
    }
  }

  root.addEventListener('click', onClick);
  const netUnsubs = [];

  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'pick') pickTicket('B', a.ticket);
        else if (a.t === 'guess') submitGuess('B', { own: a.own, opp: a.opp });
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        else if (!a.seq) return;
        publishState(guestSnapshot());
        flushPublish();
      }));
      newMatch();
      // 호스트도 자기 정답을 제출해야 결과가 난다
    } else {
      S.screen = 'wait';
      S.viewer = 'B';
      netUnsubs.push(room.onSnapshot(applySnapshot));
      paint();
    }
  } else {
    paint();
    if (S.screen === 'setup') openSetupSheet();
  }

  return {
    destroy() {
      dead = true;
      netUnsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
      clearTimers();
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvent);
      closeSetupSheet();
      root.removeEventListener('click', onClick);
    },
  };
}
