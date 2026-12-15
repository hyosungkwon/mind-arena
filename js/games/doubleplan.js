/* ==========================================================================
   games/doubleplan.js — 더블스 플랜 (DOUBLE PLAN · 1:1 두 배 역전 심리전)
   · ROADMAP.md §7.3.1 ⑦ 사양 구현 (데스게임 S1·S2 대표 1:1)
   · 1~12 숫자 블록 12장: 빨강(3~9 · 7장) / 검정(1·2·10·11·12 · 5장)
   · 매 세트 시작 시 12장 중 빨강 3장 + 검정 2장 = 5장을 비공개 선발
   · 선공이 블록 1장을 뒷면(색만 공개)으로 제출 → 후공이 보고 대응 → 동시 공개
   · 승패 판정 (두 배의 법칙):
       - 같은 숫자: 무승부 (0점, 선공 유지)
       - 큰 수 === 작은 수 × 2: ⚡ 더블승 (큰 수 승리!)
       - 큰 수 > 작은 수 × 2: 🔄 역전승 (작은 수 승리!)
       - 그 외 (작은 수 < 큰 수 < 작은 수 × 2): 기본승 (큰 수 승리!)
   · 세트 배점(3세트 기본 / 6세트 정통):
       - 초반(1세트 / 1~2세트): 기본·역전 1점 / 더블 1점
       - 중반(2세트 / 3~4세트): 기본·역전 1점 / 더블 2점
       - 후반(3세트 / 5~6세트): 기본·역전 2점 / 더블 4점
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, openModal, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

export const ALL_BLOCKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
export const RED_BLOCKS = [3, 4, 5, 6, 7, 8, 9];
export const BLACK_BLOCKS = [1, 2, 10, 11, 12];
const RED_PICK = 3;
const BLACK_PICK = 2;
const HAND_SIZE = RED_PICK + BLACK_PICK; // 5
const TIMER_OPTS = [0, 20, 30, 45];
const SET_OPTS = [3, 6];

export function blockColor(n) {
  return n >= 3 && n <= 9 ? 'red' : 'black';
}

export function setPoints(setIdx, totalSets) {
  const tier = totalSets === 6
    ? (setIdx <= 2 ? 1 : setIdx <= 4 ? 2 : 3)
    : (setIdx <= 1 ? 1 : setIdx === 2 ? 2 : 3);
  if (tier === 1) return { normal: 1, dbl: 1, tierLabel: '초반 배점 (기본 1 · 더블 1)' };
  if (tier === 2) return { normal: 1, dbl: 2, tierLabel: '중반 배점 (기본 1 · 더블 2)' };
  return { normal: 2, dbl: 4, tierLabel: '최종 배점 (기본 2 · 더블 4)' };
}

/**
 * 두 배의 법칙 승패 판정
 * 반환: { winner: 'A'|'B'|'draw', kind: 'draw'|'normal'|'upset'|'double', points: number }
 */
export function judgeDuel(aVal, bVal, setIdx = 1, totalSets = 3) {
  const a = Number(aVal);
  const b = Number(bVal);
  const pt = setPoints(setIdx, totalSets);
  if (a === b) return { winner: 'draw', kind: 'draw', points: 0, label: '무승부' };
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  const hiSide = a > b ? 'A' : 'B';
  const loSide = a > b ? 'B' : 'A';
  if (hi === lo * 2) {
    return { winner: hiSide, kind: 'double', points: pt.dbl, label: `⚡ 더블승 (+${pt.dbl}점)` };
  }
  if (hi > lo * 2) {
    return { winner: loSide, kind: 'upset', points: pt.normal, label: `🔄 역전승 (+${pt.normal}점)` };
  }
  return { winner: hiSide, kind: 'normal', points: pt.normal, label: `기본승 (+${pt.normal}점)` };
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

export function autoPickHand(personaId = 'cautious') {
  let reds;
  let blacks;
  if (personaId === 'aggressive') {
    // 공격형: 큰 수 + 더블승(6·12, 5·10, 4·8) 노림
    reds = shuffle([4, 5, 6, 8, 9]).slice(0, RED_PICK);
    blacks = shuffle([10, 11, 12, 2]).slice(0, BLACK_PICK);
  } else if (personaId === 'bluffer') {
    // 블러핑형: 양극단(1·2 + 11·12)으로 역전승 함정
    reds = shuffle([3, 4, 6, 7, 9]).slice(0, RED_PICK);
    blacks = [shuffle([1, 2])[0], shuffle([10, 11, 12])[0]];
  } else {
    // 신중형: 균형 잡힌 조합
    reds = shuffle(RED_BLOCKS).slice(0, RED_PICK);
    blacks = shuffle(BLACK_BLOCKS).slice(0, BLACK_PICK);
  }
  return [...reds, ...blacks].sort((x, y) => x - y);
}

function aiChooseCard({ myHand, oppSeenColors, leadColor, isLead, setIdx, totalSets, personaId }) {
  if (!myHand.length) return null;
  if (myHand.length === 1) return myHand[0];

  if (!isLead && leadColor) {
    // 후공: 상대 선공의 색(red: 3~9, black: 1·2·10·11·12)에 대한 기대값 계산
    const pool = leadColor === 'red' ? RED_BLOCKS : BLACK_BLOCKS;
    const scored = myHand.map((my) => {
      let ev = 0;
      for (let i = 0; i < pool.length; i += 1) {
        const res = judgeDuel(pool[i], my, setIdx, totalSets);
        if (res.winner === 'B') ev += res.points;
        else if (res.winner === 'A') ev -= res.points;
      }
      ev /= pool.length;
      if (personaId === 'aggressive' && my >= 8) ev += 0.15;
      if (personaId === 'bluffer') ev += (Math.random() - 0.5) * 0.45;
      else ev += (Math.random() - 0.5) * 0.15;
      return { my, ev };
    });
    scored.sort((x, y) => y.ev - x.ev);
    return scored[0].my;
  }

  // 선공: 상대가 아직 안 낸 색 분포를 추정해 평균 기대값이 높은 카드 선택
  const remRed = Math.max(0, RED_PICK - oppSeenColors.red);
  const remBlack = Math.max(0, BLACK_PICK - oppSeenColors.black);
  const oppPool = [
    ...(remRed > 0 ? RED_BLOCKS : []),
    ...(remBlack > 0 ? BLACK_BLOCKS : []),
  ];
  const pool = oppPool.length ? oppPool : ALL_BLOCKS;
  const scored = myHand.map((my) => {
    let ev = 0;
    for (let i = 0; i < pool.length; i += 1) {
      const res = judgeDuel(my, pool[i], setIdx, totalSets);
      if (res.winner === 'A') ev += res.points;
      else if (res.winner === 'B') ev -= res.points;
    }
    ev /= pool.length;
    if (personaId === 'bluffer' && blockColor(my) === 'black') ev += 0.2;
    ev += (Math.random() - 0.5) * (personaId === 'cautious' ? 0.12 : 0.35);
    return { my, ev };
  });
  scored.sort((x, y) => y.ev - x.ev);
  return scored[0].my;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountDoublePlan(root, params, ctx) {
  const saved = loadState();
  const room = (ctx && ctx.room) || null;
  const modeParam = params.get('mode');
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'online' && room ? 'online' : 'ai');
  const online = mode === 'online';
  const isHost = online && room.seat === 'A';
  const seat = online ? room.seat : 'A';
  const actSync = createActSync({ seat, isHost });
  const prefs = online ? { ...settingsOf(room.meta) } : matchPrefs('doubleplan');

  const S = {
    screen: 'setup',
    mode,
    online,
    seat,
    persona: params.get('persona') || saved.prefs.lastPersona || 'cautious',
    timerSec: Number(prefs.timer) || 0,
    totalSets: Number(prefs.sets) === 6 ? 6 : 3,
    names: { A: '', B: '' },
    setIdx: 1,
    round: 1,
    phase: 'draft', // 'draft' | 'lead' | 'follow' | 'reveal'
    viewer: 'A',
    lead: 'A',
    score: { A: 0, B: 0 },
    doubles: { A: 0, B: 0 },
    upsets: { A: 0, B: 0 },
    draftPick: [], // 현재 viewer의 선발 중 배열
    hands: { A: null, B: null }, // 선발 완료 시 남은 블록 배열
    oppHandColors: { red: RED_PICK, black: BLACK_PICK }, // 게스트용 상대 남은 색 수
    oppDraftReady: false,
    leadCard: null, // 선공이 낸 실제 숫자 (호스트/로컬)
    leadColor: null, // 공개된 선공 색 ('red'|'black')
    followCard: null,
    lastRound: null, // { setIdx, round, lead, cardA, cardB, winner, kind, points, label }
    log: [],
    lastNotice: '',
    finalWinner: null,
    thinking: false,
    busy: false,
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

  /* ---------- 제한시간 ---------- */
  const timer = createTurnTimer({
    onTick: () => paintTimer(),
    onTimeout: () => onTimeout(),
  });

  function canActNow(p) {
    if (S.screen !== 'play' || S.thinking || S.busy) return false;
    if (online && !isHost && actSync.isLocked()) return false;
    if (S.phase === 'draft') return !S.hands[p];
    if (S.phase === 'lead') return S.lead === p;
    if (S.phase === 'follow') return other(S.lead) === p;
    return false;
  }

  function needsHumanNow() {
    if (dead || S.screen !== 'play' || !(S.timerSec > 0)) return false;
    return canActNow(S.viewer);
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
    if (S.thinking) return 'AI 생각 중';
    if (S.phase === 'draft') return `세트 ${S.setIdx} 블록 선발`;
    if (S.phase === 'lead') return `${nameOf(S.lead)} 선공`;
    if (S.phase === 'follow') return `${nameOf(other(S.lead))} 대응`;
    return '결과 확인';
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
    if (dead || !canActNow(S.viewer)) return;
    const p = S.viewer;
    if (S.phase === 'draft') {
      toast('시간 초과 · 블록 5장 자동 선발', 2000);
      confirmDraft(p, autoPickHand('cautious'));
      return;
    }
    const hand = S.hands[p] || [];
    if (!hand.length) return;
    const pick = hand[Math.floor(Math.random() * hand.length)];
    toast('시간 초과 · 블록 자동 제출', 1800);
    playCard(p, pick);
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
  function startSet(setIdx) {
    S.setIdx = setIdx;
    S.round = 1;
    S.phase = 'draft';
    S.viewer = online ? seat : 'A';
    S.hands = { A: null, B: null };
    S.draftPick = [];
    S.leadCard = null;
    S.leadColor = null;
    S.followCard = null;
    S.lastRound = null;
    S.thinking = false;
    S.busy = false;
    S.oppDraftReady = false;
    S.oppHandColors = { red: RED_PICK, black: BLACK_PICK };
    const pt = setPoints(setIdx, S.totalSets);
    S.lastNotice = `세트 ${setIdx}/${S.totalSets} 시작 · ${pt.tierLabel} · 빨강 3장 + 검정 2장을 선발하세요.`;
    if (S.mode === 'ai') {
      S.hands.B = autoPickHand(S.persona);
    }
  }

  function newMatch() {
    clearTimers();
    timer.stop();
    const st = loadState();
    if (online) {
      S.names = { A: room.meta.hostName || '호스트', B: room.meta.guestName || '게스트' };
      resetOnlineRecord(S);
    } else if (S.mode === 'ai') {
      S.names = { A: st.players.me || '나', B: `AI · ${persona().name}` };
    } else {
      S.names = { A: st.players.p1 || '플레이어 1', B: st.players.p2 || '플레이어 2' };
    }
    S.screen = 'play';
    S.lead = Math.random() < 0.5 ? 'A' : 'B';
    S.score = { A: 0, B: 0 };
    S.doubles = { A: 0, B: 0 };
    S.upsets = { A: 0, B: 0 };
    S.log = [];
    S.finalWinner = null;
    startSet(1);
    paint();
  }

  function validateDraft(arr) {
    if (!Array.isArray(arr) || arr.length !== HAND_SIZE) return false;
    const uniq = new Set(arr.map(Number));
    if (uniq.size !== HAND_SIZE) return false;
    let r = 0;
    let b = 0;
    for (const v of uniq) {
      if (v < 1 || v > 12 || !Number.isInteger(v)) return false;
      if (blockColor(v) === 'red') r += 1;
      else b += 1;
    }
    return r === RED_PICK && b === BLACK_PICK;
  }

  async function confirmDraft(p, cards) {
    if (dead || S.phase !== 'draft' || S.hands[p]) return;
    if (!validateDraft(cards)) {
      sfx.tap();
      toast(`빨강(3~9) ${RED_PICK}장 + 검정(1·2·10~12) ${BLACK_PICK}장을 골라 주세요`, 2200);
      return;
    }
    const sorted = cards.map(Number).sort((a, b) => a - b);

    if (online && !isHost) {
      if (actSync.isLocked()) return;
      S.hands.B = sorted;
      const seq = actSync.nextSeq();
      sfx.place();
      paint(false);
      sendAction({ t: 'draft', cards: sorted, seq });
      return;
    }

    S.hands[p] = sorted;
    S.draftPick = [];
    sfx.place();

    if (S.mode === 'local' && p === 'A' && !S.hands.B) {
      timer.stop();
      S.viewer = 'B';
      await showCurtain({
        name: nameOf('B'),
        tag: `SET ${S.setIdx} · DRAFT`,
        text: `<b>${esc(nameOf('A'))}</b>님이 블록 5장을 선발했습니다.<br>화면을 넘겨 <b>${esc(nameOf('B'))}</b>님의 빨강 3 · 검정 2장을 선발하세요.`,
      });
      if (dead) return;
      paint();
      return;
    }

    if (S.hands.A && S.hands.B) {
      S.phase = 'lead';
      S.round = 1;
      S.lastNotice = `세트 ${S.setIdx} R1 · ${nameOf(S.lead)}님 선공! 낼 블록을 선택하세요.`;
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = S.lead;
        await showCurtain({
          name: nameOf(S.lead),
          tag: `SET ${S.setIdx} · R1`,
          text: `양쪽 블록 선발 완료!<br>선공인 <b>${esc(nameOf(S.lead))}</b>님부터 블록을 제출하세요.`,
        });
        if (dead) return;
      }
      sfx.point();
      paint();
      if (S.mode === 'ai' && S.lead === 'B') runAiMove();
      return;
    }

    S.lastNotice = `${nameOf('B')}님의 블록 선발을 기다리는 중…`;
    paint();
  }

  async function playCard(p, val) {
    if (dead || S.screen !== 'play' || S.busy) return;
    const num = Number(val);
    const hand = S.hands[p] || [];
    if (!hand.includes(num)) return;

    if (online && !isHost) {
      if ((S.phase === 'lead' && S.lead !== 'B') || (S.phase === 'follow' && S.lead === 'B') || actSync.isLocked()) return;
      S.hands.B = hand.filter((x) => x !== num);
      const seq = actSync.nextSeq();
      sfx.place();
      paint(false);
      sendAction({ t: 'play', card: num, seq });
      return;
    }

    if (S.phase === 'lead' && S.lead === p) {
      S.hands[p] = hand.filter((x) => x !== num);
      S.leadCard = num;
      S.leadColor = blockColor(num);
      S.phase = 'follow';
      const follower = other(p);
      S.lastNotice = `${nameOf(p)}님이 ${S.leadColor === 'red' ? '🔴 빨강(3~9)' : '⬛ 검정(1·2·10~12)'} 블록을 냈습니다. ${nameOf(follower)}님이 대응하세요!`;
      sfx.place();

      if (S.mode === 'local') {
        timer.stop();
        S.viewer = follower;
        await showCurtain({
          name: nameOf(follower),
          tag: `SET ${S.setIdx} · R${S.round}`,
          text: `<b>${esc(nameOf(p))}</b>님이 <b>${S.leadColor === 'red' ? '빨강' : '검정'}</b> 블록을 냈습니다.<br>화면을 넘겨 <b>${esc(nameOf(follower))}</b>님이 대응 블록을 고르세요.`,
        });
        if (dead) return;
      }
      paint();
      if (S.mode === 'ai' && follower === 'B') runAiMove();
      return;
    }

    if (S.phase === 'follow' && other(S.lead) === p) {
      S.hands[p] = hand.filter((x) => x !== num);
      S.followCard = num;
      const cardA = S.lead === 'A' ? S.leadCard : S.followCard;
      const cardB = S.lead === 'B' ? S.leadCard : S.followCard;
      const res = judgeDuel(cardA, cardB, S.setIdx, S.totalSets);
      if (res.winner === 'A') {
        S.score.A += res.points;
        if (res.kind === 'double') S.doubles.A += 1;
        if (res.kind === 'upset') S.upsets.A += 1;
        S.lead = 'A';
      } else if (res.winner === 'B') {
        S.score.B += res.points;
        if (res.kind === 'double') S.doubles.B += 1;
        if (res.kind === 'upset') S.upsets.B += 1;
        S.lead = 'B';
      }
      S.lastRound = {
        setIdx: S.setIdx,
        round: S.round,
        cardA,
        cardB,
        winner: res.winner,
        kind: res.kind,
        points: res.points,
        label: res.label,
      };
      S.log.push(S.lastRound);
      S.phase = 'reveal';
      S.lastNotice = res.winner === 'draw'
        ? `R${S.round} 무승부 (${cardA} vs ${cardB}) · 선공 유지`
        : `R${S.round} ${nameOf(res.winner)} ${res.label} (${cardA} vs ${cardB})`;
      if (res.kind === 'double' || res.kind === 'upset') sfx.win();
      else if (res.winner === 'draw') sfx.draw();
      else sfx.flip();
      paint();
    }
  }

  async function nextStep() {
    if (dead || S.phase !== 'reveal') return;
    if (online && !isHost) {
      if (actSync.isLocked()) return;
      sendAction({ t: 'next', seq: actSync.nextSeq() });
      paint(false);
      return;
    }

    if (S.round < HAND_SIZE) {
      S.round += 1;
      S.phase = 'lead';
      S.leadCard = null;
      S.leadColor = null;
      S.followCard = null;
      S.lastNotice = `세트 ${S.setIdx} R${S.round} · ${nameOf(S.lead)}님 선공!`;
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = S.lead;
        await showCurtain({
          name: nameOf(S.lead),
          tag: `SET ${S.setIdx} · R${S.round}`,
          text: `화면을 넘겨 선공인 <b>${esc(nameOf(S.lead))}</b>님의 블록을 선택하세요.`,
        });
        if (dead) return;
      }
      paint();
      if (S.mode === 'ai' && S.lead === 'B') runAiMove();
      return;
    }

    // 세트 종료
    if (S.setIdx < S.totalSets) {
      startSet(S.setIdx + 1);
      if (S.mode === 'local') {
        timer.stop();
        S.viewer = 'A';
        await showCurtain({
          name: nameOf('A'),
          tag: `SET ${S.setIdx} · DRAFT`,
          text: `세트 ${S.setIdx} 시작! (${esc(setPoints(S.setIdx, S.totalSets).tierLabel)})<br><b>${esc(nameOf('A'))}</b>님부터 블록 5장을 선발하세요.`,
        });
        if (dead) return;
      }
      paint();
      return;
    }

    finishMatch();
  }

  async function runAiMove() {
    if (dead || S.screen !== 'play' || S.mode !== 'ai') return;
    const isLead = S.phase === 'lead' && S.lead === 'B';
    const isFollow = S.phase === 'follow' && S.lead === 'A';
    if (!isLead && !isFollow) return;
    S.thinking = true;
    paint();
    await wait(580 + Math.random() * 420);
    if (dead || S.screen !== 'play') return;
    S.thinking = false;

    const seenInSet = S.log.filter((r) => r.setIdx === S.setIdx);
    const oppSeenColors = {
      red: seenInSet.filter((r) => blockColor(r.cardA) === 'red').length,
      black: seenInSet.filter((r) => blockColor(r.cardA) === 'black').length,
    };
    const pick = aiChooseCard({
      myHand: S.hands.B || [],
      oppSeenColors,
      leadColor: S.leadColor,
      isLead,
      setIdx: S.setIdx,
      totalSets: S.totalSets,
      personaId: S.persona,
    });
    if (pick != null) playCard('B', pick);
  }

  function finishMatch() {
    if (S.screen === 'result') return;
    let w = S.score.A > S.score.B ? 'A' : (S.score.B > S.score.A ? 'B' : 'draw');
    if (w === 'draw') {
      if (S.doubles.A !== S.doubles.B) w = S.doubles.A > S.doubles.B ? 'A' : 'B';
      else if (S.upsets.A !== S.upsets.B) w = S.upsets.A > S.upsets.B ? 'A' : 'B';
    }
    S.finalWinner = w;
    S.screen = 'result';
    clearTimers();
    timer.stop();

    const meta = {
      persona: S.persona,
      personaName: persona().name,
      totalSets: S.totalSets,
      doubles: { ...S.doubles },
      upsets: { ...S.upsets },
    };
    if (online) {
      finishOnlineMatch({
        room,
        gameId: 'doubleplan',
        winner: w,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: { ...S.names },
        extra: { doubles: { ...S.doubles }, upsets: { ...S.upsets } },
      });
    } else {
      addMatch({
        gameId: 'doubleplan',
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
     온라인 마스킹 스냅샷 (상대 보유 숫자·선공 숨김 숫자 절대 전송 금지!)
     ====================================================================== */
  function guestSnapshot() {
    const handA = S.hands.A || [];
    return {
      gameId: 'doubleplan',
      screen: S.screen,
      mode: 'online',
      totalSets: S.totalSets,
      setIdx: S.setIdx,
      round: S.round,
      phase: S.phase,
      lead: S.lead,
      names: { ...S.names },
      score: { ...S.score },
      doubles: { ...S.doubles },
      upsets: { ...S.upsets },
      myHand: S.hands.B ? S.hands.B.slice() : null,
      oppDraftReady: !!S.hands.A,
      oppHandColors: {
        red: handA.filter((n) => blockColor(n) === 'red').length,
        black: handA.filter((n) => blockColor(n) === 'black').length,
      },
      leadColor: S.leadColor,
      lastRound: S.lastRound ? { ...S.lastRound } : null,
      log: S.log.slice(-15),
      lastNotice: S.lastNotice,
      finalWinner: S.finalWinner,
      timerSec: S.timerSec,
      busy: !!S.busy,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || !snap.screen || dead) return;
    if (snap.gameId && snap.gameId !== 'doubleplan') return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasResult = S.screen === 'result';
    const prevSet = S.setIdx;

    S.screen = snap.screen;
    S.totalSets = snap.totalSets || 3;
    S.setIdx = snap.setIdx || 1;
    S.round = snap.round || 1;
    S.phase = snap.phase || 'draft';
    S.lead = snap.lead || 'A';
    S.names = snap.names || S.names;
    S.score = snap.score || S.score;
    S.doubles = snap.doubles || S.doubles;
    S.upsets = snap.upsets || S.upsets;
    S.viewer = 'B';
    S.hands = { A: null, B: snap.myHand ? snap.myHand.slice() : null };
    S.oppDraftReady = !!snap.oppDraftReady;
    S.oppHandColors = snap.oppHandColors || { red: 0, black: 0 };
    S.leadColor = snap.leadColor || null;
    S.lastRound = snap.lastRound || null;
    S.log = snap.log || [];
    S.lastNotice = snap.lastNotice || '';
    S.finalWinner = snap.finalWinner || null;
    S.timerSec = snap.timerSec || 0;
    S.busy = !!snap.busy;
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '지금은 실행할 수 없습니다 — 화면이 갱신되었습니다', 2200);
    }

    if (prevSet !== S.setIdx && S.phase === 'draft') S.draftPick = [];
    if (snap.screen === 'play' && snap.setIdx === 1 && snap.phase === 'draft' && !snap.myHand) resetOnlineRecord(S);
    if (snap.screen === 'result' && !wasResult) {
      recordOnlineMatchOnce(S, {
        gameId: 'doubleplan',
        winner: snap.finalWinner,
        scoreA: S.score.A,
        scoreB: S.score.B,
        names: S.names,
        code: room.code,
      });
      if (snap.finalWinner === 'B') sfx.win();
      else if (snap.finalWinner === 'A') sfx.lose();
      else sfx.draw();
    }
    paint(false);
  }

  /* ======================================================================
     렌더
     ====================================================================== */
  function paint(doPublish = true) {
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
    if (doPublish && online && isHost) publishState(guestSnapshot());
  }

  function shell(inner) {
    root.innerHTML = `<div class="game-shell">${inner}</div>`;
  }

  function head(sub) {
    return `<div class="ghead">
      <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
      <div class="ghead-title">
        <div class="k">DOUBLE PLAN</div>
        <h1>더블스 플랜${sub ? `<small>${esc(sub)}</small>` : ''}</h1>
      </div>
      <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
    </div>`;
  }

  function setupRows() {
    const st = loadState();
    return [
      { k: '대전 방식', v: S.mode === 'ai' ? `AI 대전 · ${persona().name}` : `돌려쓰기 (${st.players.p1} vs ${st.players.p2})` },
      { k: '세트 구성', v: `${S.totalSets}세트 (세트당 5라운드 · 빨강3+검정2)` },
      { k: '매 턴 제한시간', v: S.timerSec > 0 ? `${S.timerSec}초` : '무제한' },
    ].map((r) => `<div class="ms-row"><span>${r.k}</span><b>${esc(r.v)}</b></div>`).join('');
  }

  function renderSetup() {
    shell(`
      ${head('경기 설정')}
      <section class="setup">
        <div class="setup-intro">
          <div class="k">×2 REVERSAL &amp; DOUBLE WIN</div>
          <h2>두 배를 넘으면 역전, 정확히 두 배면 대박</h2>
          <p><b>빨강(3~9) 3장</b>과 <b>검정(1·2·10·11·12) 2장</b>을 숨겨 뽑은 뒤, 상대의 뒷면 색만 보고 승부합니다. 후반 세트 <b>더블승은 4점</b>을 한 번에 가져갑니다.</p>
        </div>

        <div class="ms-card" data-act="options" role="button" tabindex="0">
          <div class="ms-head"><span>경기 설정</span><em>변경 ›</em></div>
          <div class="ms-rows">${setupRows()}</div>
        </div>

        <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        <button class="btn btn-ghost btn-block" data-act="rules" type="button">${icons.book} 규칙 자세히 보기</button>
      </section>
    `);
  }

  function openOptions() {
    const api = openModal({
      kicker: 'MATCH OPTIONS',
      title: '경기 설정',
      body: `<div id="dp-opt-body"></div>`,
      foot: `<button class="btn btn-gold btn-block" data-act="done" type="button">적용</button>`,
    });
    setupApi = api;
    const host = api.body.querySelector('#dp-opt-body');

    function draw() {
      host.innerHTML = `
        <div class="opt-group">
          <label>대전 방식</label>
          <div class="seg">
            <button type="button" data-omode="ai" class="is-active gold">AI 대전</button>
            <button type="button" data-omode="online" class="">온라인 방</button>
          </div>
        </div>
        ${S.mode === 'ai' ? `
          <div class="opt-group">
            <label>AI 성향</label>
            <div class="seg">
              ${PERSONAS.map((p) => `<button type="button" data-op="${p.id}" class="${S.persona === p.id ? 'is-active' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="opt-group">
          <label>세트 수</label>
          <div class="seg">
            ${SET_OPTS.map((n) => `<button type="button" data-oset="${n}" class="${S.totalSets === n ? 'is-active' : ''}">${n}세트 (${n === 3 ? '빠름 · 15R' : '정통 · 30R'})</button>`).join('')}
          </div>
        </div>
        <div class="opt-group">
          <label>매 턴 제한시간</label>
          <div class="seg">
            ${TIMER_OPTS.map((s) => `<button type="button" data-ot="${s}" class="${S.timerSec === s ? 'is-active' : ''}">${s === 0 ? '무제한' : `${s}초`}</button>`).join('')}
          </div>
        </div>
      `;
    }

    host.addEventListener('click', (e) => {
      const mBtn = e.target.closest('[data-omode]');
      if (mBtn) { sfx.tap(); if (mBtn.dataset.omode === 'online') { api.close(); ctx.go('#/online?game=doubleplan'); return; } S.mode = 'ai'; draw(); return; }
      const pBtn = e.target.closest('[data-op]');
      if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.op; setPref('lastPersona', S.persona); draw(); return; }
      const sBtn = e.target.closest('[data-oset]');
      if (sBtn) { sfx.tap(); S.totalSets = Number(sBtn.dataset.oset) === 6 ? 6 : 3; setMatchPrefs('doubleplan', { sets: S.totalSets }); draw(); return; }
      const tBtn = e.target.closest('[data-ot]');
      if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.ot) || 0; setMatchPrefs('doubleplan', { timer: S.timerSec }); draw(); }
    });

    api.foot.querySelector('[data-act="done"]').addEventListener('click', () => {
      sfx.tap();
      api.close();
      setupApi = null;
      paint();
    });
    draw();
  }

  function renderGame() {
    const me = S.viewer;
    const opp = other(me);
    const pt = setPoints(S.setIdx, S.totalSets);
    const myHand = S.hands[me] || [];
    const oppColors = online && !isHost
      ? S.oppHandColors
      : {
          red: (S.hands[opp] || []).filter((n) => blockColor(n) === 'red').length,
          black: (S.hands[opp] || []).filter((n) => blockColor(n) === 'black').length,
        };
    const canAct = canActNow(me);

    const redCnt = S.draftPick.filter((n) => blockColor(n) === 'red').length;
    const blkCnt = S.draftPick.filter((n) => blockColor(n) === 'black').length;

    let bodyHtml = '';
    if (S.phase === 'draft') {
      const waiting = !!S.hands[me];
      bodyHtml = `
        <section class="dp-draft-card">
          <div class="dp-sec-head">
            <span>세트 ${S.setIdx} 블록 선발 (${esc(nameOf(me))})</span>
            <button type="button" class="btn btn-ghost btn-sm" data-act="auto-draft" ${waiting ? 'disabled' : ''}>🎲 자동 선발</button>
          </div>
          <div class="dp-quota">
            <span class="is-red ${redCnt === RED_PICK ? 'is-ok' : ''}">🔴 빨강(3~9): <b>${redCnt}/${RED_PICK}</b></span>
            <span class="is-blk ${blkCnt === BLACK_PICK ? 'is-ok' : ''}">⬛ 검정(1·2·10~12): <b>${blkCnt}/${BLACK_PICK}</b></span>
          </div>
          <div class="dp-pool">
            ${ALL_BLOCKS.map((n) => {
              const col = blockColor(n);
              const sel = S.draftPick.includes(n);
              const full = !sel && ((col === 'red' && redCnt >= RED_PICK) || (col === 'black' && blkCnt >= BLACK_PICK));
              return `<button type="button" class="dp-blk c-${col} ${sel ? 'is-sel' : ''}" data-draft="${n}" ${waiting || full ? 'disabled' : ''}>
                <b>${n}</b>
                <i>${col === 'red' ? 'RED' : 'BLK'}</i>
              </button>`;
            }).join('')}
          </div>
          <button type="button" class="btn btn-gold btn-block dp-confirm-btn" data-act="confirm-draft" ${waiting || !validateDraft(S.draftPick) ? 'disabled' : ''}>
            ${waiting ? '상대 선발 대기 중…' : '5장 확정 · 세트 시작'}
          </button>
        </section>
      `;
    } else {
      const lr = S.lastRound;
      const myShow = S.phase === 'reveal' && lr ? (me === 'A' ? lr.cardA : lr.cardB) : (S.phase === 'follow' && S.lead === me ? S.leadCard : null);
      const oppShow = S.phase === 'reveal' && lr ? (opp === 'A' ? lr.cardA : lr.cardB) : null;
      const oppHiddenColor = S.phase === 'follow' && S.lead === opp ? S.leadColor : null;

      bodyHtml = `
        <section class="dp-arena">
          <div class="dp-opp-rack">
            <span>${esc(nameOf(opp))} 남은 블록</span>
            <div class="dp-mini-backs">
              ${Array.from({ length: oppColors.red }, () => '<i class="dp-back c-red" aria-label="빨강 블록">적</i>').join('')}
              ${Array.from({ length: oppColors.black }, () => '<i class="dp-back c-black" aria-label="검정 블록">흑</i>').join('')}
            </div>
          </div>

          <div class="dp-stage">
            <div class="dp-slot">
              <span class="dp-slot-k">${esc(nameOf(me))}</span>
              ${myShow != null
                ? `<div class="dp-card c-${blockColor(myShow)}"><b>${myShow}</b><i>${blockColor(myShow) === 'red' ? '빨강' : '검정'}</i></div>`
                : `<div class="dp-card is-empty">?</div>`}
            </div>
            <div class="dp-vs">VS</div>
            <div class="dp-slot">
              <span class="dp-slot-k">${esc(nameOf(opp))}</span>
              ${oppShow != null
                ? `<div class="dp-card c-${blockColor(oppShow)}"><b>${oppShow}</b><i>${blockColor(oppShow) === 'red' ? '빨강' : '검정'}</i></div>`
                : oppHiddenColor
                  ? `<div class="dp-card is-hidden c-${oppHiddenColor}"><b>?</b><i>${oppHiddenColor === 'red' ? '🔴 빨강 (3~9)' : '⬛ 검정 (1·2·10~12)'}</i></div>`
                  : `<div class="dp-card is-empty">?</div>`}
            </div>
          </div>

          ${S.phase === 'reveal' && lr ? `
            <div class="dp-reveal-banner k-${lr.kind}">
              <b>${esc(lr.winner === 'draw' ? '무승부' : `${nameOf(lr.winner)} ${lr.label}`)}</b>
              <span>${lr.kind === 'double' ? '정확히 2배! 큰 수의 더블승' : lr.kind === 'upset' ? '2배 초과! 작은 수의 역전승' : lr.kind === 'normal' ? '큰 수의 기본승' : '같은 숫자 · 선공 유지'}</span>
            </div>
            <button type="button" class="btn btn-gold btn-block" data-act="next">
              ${S.round < HAND_SIZE ? `다음 라운드 (R${S.round + 1})` : (S.setIdx < S.totalSets ? `다음 세트 (세트 ${S.setIdx + 1})` : '최종 결과 보기')}
            </button>
          ` : `
            <div class="dp-rule-mini">
              <span>기본승 <b>+${pt.normal}</b></span>
              <span>🔄 역전(&gt;×2) <b>+${pt.normal}</b></span>
              <span>⚡ 더블(=×2) <b>+${pt.dbl}</b></span>
            </div>
          `}
        </section>

        <section class="dp-hand-wrap">
          <div class="dp-sec-head">
            <span>내 남은 블록 (${myHand.length}장)</span>
            <span class="dp-turn-tag">${canAct ? (S.phase === 'lead' ? '선공 차례' : '대응 차례') : (S.phase === 'reveal' ? '판정 완료' : '상대 대기 중')}</span>
          </div>
          <div class="dp-hand">
            ${myHand.map((n) => `
              <button type="button" class="dp-blk is-hand c-${blockColor(n)}" data-play="${n}" ${canAct ? '' : 'disabled'}>
                <b>${n}</b>
                <i>${blockColor(n) === 'red' ? 'RED' : 'BLK'}</i>
              </button>
            `).join('')}
          </div>
        </section>
      `;
    }

    const recent = S.log.filter((r) => r.setIdx === S.setIdx);
    shell(`
      ${head(`세트 ${S.setIdx}/${S.totalSets} · R${S.round}`)}
      ${online ? onlineBanner(room) : ''}
      ${S.phase === 'reveal'
        ? turnBannerHTML({ state: 'wait', label: '판정 완료', detail: '결과를 확인하세요' })
        : canAct
          ? turnBannerHTML({ state: 'mine', label: S.phase === 'draft' ? '블록 선발' : '내 차례', detail: S.phase === 'draft' ? '빨강 3장 · 검정 2장을 선발하세요' : (S.phase === 'lead' ? '선공 · 낼 블록을 선택하세요' : '후공 · 대응할 블록을 선택하세요') })
          : turnBannerHTML({ state: S.phase === 'draft' ? 'wait' : 'opp', label: S.phase === 'draft' ? '선발 완료' : '상대 차례', detail: S.phase === 'draft' ? '상대의 블록 선발을 기다리는 중…' : `${nameOf(other(me))}님이 블록을 고르는 중…` })}
      ${timerHTML()}

      <div class="dp-hud">
        <div class="dp-pl ${S.lead === 'A' ? 'is-lead' : ''}">
          <span>${esc(nameOf('A'))}${S.lead === 'A' ? ' ★선' : ''}</span>
          <b>${S.score.A}<i>점</i></b>
        </div>
        <div class="dp-tier-pill">
          <span>SET ${S.setIdx}/${S.totalSets}</span>
          <b>×2 = ${pt.dbl}점</b>
        </div>
        <div class="dp-pl is-r ${S.lead === 'B' ? 'is-lead' : ''}">
          <span>${esc(nameOf('B'))}${S.lead === 'B' ? ' ★선' : ''}</span>
          <b>${S.score.B}<i>점</i></b>
        </div>
      </div>

      ${S.lastNotice ? `<div class="dp-notice">${esc(S.lastNotice)}</div>` : ''}
      ${bodyHtml}

      ${recent.length ? `
        <div class="dp-mini-log">
          ${recent.map((r) => `
            <div class="dp-ml-row">
              <span>R${r.round}</span>
              <b>${r.cardA} vs ${r.cardB}</b>
              <em class="k-${r.kind}">${r.winner === 'draw' ? '무승부' : `${esc(nameOf(r.winner))} +${r.points}`}</em>
            </div>
          `).join('')}
        </div>
      ` : ''}
    `);
  }

  function renderResult() {
    const w = S.finalWinner;
    const isMeWin = online ? w === seat : (S.mode === 'ai' ? w === 'A' : w !== 'draw');
    const title = w === 'draw'
      ? '무승부'
      : (online || S.mode === 'ai')
        ? (isMeWin ? '승리!' : '패배')
        : `${nameOf(w)} 승리!`;

    shell(`
      ${head('경기 결과')}
      <section class="result-card ${w === 'draw' ? 'is-draw' : (isMeWin ? 'is-win' : 'is-lose')}">
        <div class="res-k">${S.totalSets}세트 완주 · 최종 점수</div>
        <h2 class="res-title">${esc(title)}</h2>
        <div class="dp-res-scores">
          <div><span>${esc(nameOf('A'))}</span><b>${S.score.A}점</b><small>⚡더블 ${S.doubles.A} · 🔄역전 ${S.upsets.A}</small></div>
          <div><span>${esc(nameOf('B'))}</span><b>${S.score.B}점</b><small>⚡더블 ${S.doubles.B} · 🔄역전 ${S.upsets.B}</small></div>
        </div>
        <div class="res-actions">
          ${online
            ? `<button class="btn btn-gold btn-block btn-lg" data-act="room" type="button">대기실로 돌아가기</button>`
            : `<button class="btn btn-gold btn-block btn-lg" data-act="rematch" type="button">다시 겨루기</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정</button>
               <button class="btn btn-ghost" data-act="lobby" type="button">로비로</button>`}
        </div>
      </section>
    `);
  }

  /* ======================================================================
     이벤트 위임
     ====================================================================== */
  function onClick(e) {
    const dBtn = e.target.closest('[data-draft]');
    if (dBtn && !dBtn.disabled && canActNow(S.viewer) && S.phase === 'draft') {
      const n = Number(dBtn.dataset.draft);
      sfx.tap();
      if (S.draftPick.includes(n)) {
        S.draftPick = S.draftPick.filter((x) => x !== n);
      } else {
        S.draftPick = [...S.draftPick, n].sort((a, b) => a - b);
      }
      paint(false);
      return;
    }
    const pBtn = e.target.closest('[data-play]');
    if (pBtn && !pBtn.disabled && canActNow(S.viewer)) {
      playCard(S.viewer, Number(pBtn.dataset.play));
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'back') { sfx.tap(); if (online) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
    if (act === 'rules') { sfx.tap(); openRules('doubleplan'); return; }
    if (act === 'options') { sfx.tap(); openOptions(); return; }
    if (act === 'start' || act === 'rematch') { sfx.tap(); newMatch(); return; }
    if (act === 'setup') { sfx.tap(); S.screen = 'setup'; paint(); return; }
    if (act === 'lobby') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'auto-draft') {
      if (!canActNow(S.viewer) || S.phase !== 'draft') return;
      sfx.flip();
      S.draftPick = autoPickHand('cautious');
      paint(false);
      return;
    }
    if (act === 'confirm-draft') { confirmDraft(S.viewer, S.draftPick); return; }
    if (act === 'next') { sfx.tap(); nextStep(); }
  }
  root.addEventListener('click', onClick);

  /* ======================================================================
     온라인 리스너
     ====================================================================== */
  const netUnsubs = [];
  if (online) {
    const rm = (room && room.meta) || {};
    S.names = { A: rm.hostName || '호스트', B: rm.guestName || '게스트' };
    netUnsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      netUnsubs.push(room.onAction((a) => {
        if (dead || !a) return;
        actSync.ackHost(a);
        if (a.t === 'draft') confirmDraft('B', a.cards);
        else if (a.t === 'play') playCard('B', a.card);
        else if (a.t === 'next') nextStep();
        else if (a.t === 'rematch' && S.screen === 'result') { actSync.clearRejectHost(); newMatch(); }
        else if (!a.seq) return;
        publishState(guestSnapshot());
        flushPublish();
      }));
      newMatch();
    } else {
      S.screen = 'wait';
      S.viewer = 'B';
      netUnsubs.push(room.onSnapshot(applySnapshot));
      paint(false);
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      netUnsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
      clearTimers();
      timer.destroy();
      root.removeEventListener('click', onClick);
      window.removeEventListener('ma:modal', onModalEvent);
      if (setupApi) { try { setupApi.close(); } catch { /* noop */ } }
    },
  };
}
