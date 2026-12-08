/* ==========================================================================
   games/society.js — 게임 오브 소사이어티 (SOCIETY · 4~6인 협력·배신 심리전)
   · 매 라운드 각자 보유 코인(초기 10)에서 공동 금고에 0~3코인을 비밀 기여
   · 공동 금고가 목표(인원 × 1.5 올림) 이상 모이면 1.5배 증식 후 전원 균등 분배!
   · 목표 미달 시 분배 없이 최소 기여자(배신자)에게 −2코인 벌금!
   · 목표 달성에 편승해 0코인으로 무임승차할지, 함께 지킬지 겨루는 공공재 딜레마
   · AI 대전 / 돌려쓰기(커튼) / 온라인 최대 6인(A~F) + 빈 좌석 AI 채우기
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { societyVaultSVG } from '../core/art.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [4, 5, 6];
const ROUND_COUNTS = [4, 5, 6];
const TIMER_OPTIONS = [0, 20, 30, 45];
const START_COINS = 10;

const BOT_NAMES = {
  B: 'AI 베타',
  C: 'AI 감마',
  D: 'AI 델타',
  E: 'AI 엡실론',
  F: 'AI 제타',
};

const CHAT_COOP = [
  '이번 라운드는 다 같이 2코인씩 넣어서 목표 넘기자.',
  '벌금 맞기 싫으면 최소 1~2코인은 넣어야 안전해.',
  '나는 공동 목표 먼저 채울게. 배신하지 마.',
];
const CHAT_BETRAY = [
  '다들 2코인씩 넣을 거면 조금 아껴도 되지 않을까?',
  '마지막 라운드 가까워지면 눈치 싸움이 커지겠네.',
  '누군가 0코인 낼 것 같아서 불안한데…',
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function goalFor(count) {
  return Math.ceil(count * 1.5);
}

function chooseBotContrib(bot, S) {
  const maxC = Math.min(3, Math.max(0, bot.coins));
  if (maxC === 0) return 0;
  const last = S.history[S.history.length - 1];
  const isFinal = S.round >= S.rounds;
  // 기본 협력 성향: cautious(협력), aggressive(배신 경향), bluffer(혼합)
  let base = S.persona === 'cautious' ? 2 : (S.persona === 'aggressive' ? 1 : (Math.random() < 0.5 ? 2 : 0));
  if (last && !last.success) base = Math.min(3, base + 1); // 직전 실패 시 벌금 회피하려 상향
  if (isFinal && Math.random() < 0.45) base = Math.max(0, base - 1); // 최종 라운드 배신 유혹
  const seatJitter = (bot.seat.charCodeAt(0) % 3) - 1;
  const val = Math.max(0, Math.min(maxC, base + (Math.random() < 0.35 ? seatJitter : 0)));
  return val;
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountSociety(root, params, ctx) {
  const modeParam = params.get('mode');
  const room = ctx && ctx.room;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const mode = isOnline ? 'online' : (modeParam === 'local' ? 'local' : 'ai');

  const saved = loadState();
  const savedPrefs = matchPrefs('society');
  const netSet = isOnline ? settingsOf(room.meta) : {};

  let dead = false;
  const unsubs = [];
  // 호스트 전용 비밀 기여 저장소 (개표 전까지 DB stateB에 절대 미포함!)
  let secretContribs = {};

  const S = {
    mode,
    phase: isOnline ? 'commit' : 'setup', // 'setup' | 'commit' | 'reveal' | 'end'
    seatCount: Math.max(4, Math.min(6, Number(isOnline ? (netSet.seats || room.meta.maxSeats || 5) : savedPrefs.seats) || 5)),
    rounds: Math.max(4, Math.min(6, Number(isOnline ? netSet.rounds : savedPrefs.rounds) || 5)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedPrefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, coins }
    hasBots: false,
    round: 1,
    committedSeats: [],
    chatter: [],
    lastReveal: null, // { round, goal, totalPool, bonusPool, share, success, contribs, deltas, penalized }
    history: [],
    winners: [],
    localIdx: 0,
    localNames: {
      A: saved.players.p1 || '플레이어 1',
      B: saved.players.p2 || '플레이어 2',
      C: '플레이어 3',
      D: '플레이어 4',
      E: '플레이어 5',
      F: '플레이어 6',
    },
    meName: saved.players.me || '나',
    recorded: false,
    remoteSnap: null,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, coins: 0 };
  }

  function humanList() {
    return S.participants.filter((p) => !p.isBot);
  }

  const turnTimer = createTurnTimer({
    onTick: (leftMs) => {
      const el = root.querySelector('[data-turn-timer]');
      if (el) el.textContent = `${secLeft(leftMs)}s`;
    },
    onTimeout: () => {
      if (dead || S.phase !== 'commit' || (isOnline && !isHost)) return;
      if (S.mode === 'local') {
        const cur = S.participants[S.localIdx];
        if (cur) {
          toast(`${cur.name} 시간 초과 · 1코인 자동 기여`, 1500);
          submitContrib(cur.seat, Math.min(1, cur.coins));
        }
        return;
      }
      humanList().filter((h) => secretContribs[h.seat] == null).forEach((h) => {
        secretContribs[h.seat] = Math.min(1, h.coins);
      });
      S.committedSeats = Object.keys(secretContribs);
      toast('시간 종료 · 미선택 참가자 1코인 자동 기여', 1700);
      resolveRound();
    },
  });
  const onModal = (e) => {
    if (dead) return;
    if (e.detail && e.detail.open) turnTimer.pause();
    else turnTimer.resume();
  };
  window.addEventListener('ma:modal', onModal);

  function syncTimer() {
    if (dead || S.phase !== 'commit' || !S.timerSec || (isOnline && !isHost)) {
      turnTimer.stop();
      return;
    }
    turnTimer.start(S.timerSec);
  }

  function buildParticipants() {
    if (isOnline) {
      const m = (room && room.meta) || {};
      const seatsMap = m.seats || {};
      const onlineList = typeof room.onlineSeats === 'function' ? room.onlineSeats() : ['A'];
      const want = Math.max(4, Math.min(SEAT_ORDER.length, Number(S.seatCount) || 5));
      const list = [];
      for (const st of SEAT_ORDER.slice(0, want)) {
        if (st === 'A') {
          list.push({ seat: 'A', pid: m.hostPid || '', name: m.hostName || '호스트', isBot: false, coins: START_COINS });
          continue;
        }
        const info = seatsMap[st] || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        if (info && info.pid && onlineList.includes(st)) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, coins: START_COINS });
        } else if (S.fillAi) {
          list.push({ seat: st, pid: '', name: BOT_NAMES[st] || `AI ${st}`, isBot: true, coins: START_COINS });
        }
      }
      for (const st of SEAT_ORDER) {
        if (list.length >= 4) break;
        if (!list.some((p) => p.seat === st)) {
          list.push({ seat: st, pid: '', name: BOT_NAMES[st] || `AI ${st}`, isBot: true, coins: START_COINS });
        }
      }
      S.participants = list;
      S.hasBots = list.some((p) => p.isBot);
      return;
    }

    const order = SEAT_ORDER.slice(0, S.seatCount);
    if (S.mode === 'ai') {
      S.participants = order.map((st, idx) => (
        idx === 0
          ? { seat: 'A', pid: '', name: S.meName, isBot: false, coins: START_COINS }
          : { seat: st, pid: '', name: BOT_NAMES[st] || `AI ${st}`, isBot: true, coins: START_COINS }
      ));
      S.hasBots = true;
    } else {
      S.participants = order.map((st) => ({
        seat: st,
        pid: '',
        name: S.localNames[st] || `플레이어 ${st}`,
        isBot: false,
        coins: START_COINS,
      }));
      S.hasBots = false;
    }
  }

  function makeSnapshot() {
    return {
      gameId: 'society',
      phase: S.phase,
      rounds: S.rounds,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      committedSeats: S.committedSeats,
      chatter: S.chatter,
      lastReveal: S.phase === 'commit' ? null : S.lastReveal,
      history: S.history.slice(-6),
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function pushSnap() {
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function beginRound() {
    secretContribs = {};
    S.committedSeats = [];
    S.lastReveal = null;
    S.localIdx = 0;
    const bots = S.participants.filter((p) => p.isBot);
    S.chatter = bots.slice().sort(() => Math.random() - 0.5).slice(0, Math.min(2, bots.length)).map((b) => ({
      name: b.name,
      text: Math.random() < 0.55 ? pick(CHAT_COOP) : pick(CHAT_BETRAY),
    }));
    S.phase = 'commit';
    paint();
    pushSnap();
    syncTimer();
  }

  function startMatch() {
    buildParticipants();
    S.round = 1;
    S.history = [];
    S.winners = [];
    S.recorded = false;
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    if (S.remoteSnap) resetOnlineRecord(S.remoteSnap);
    sfx.deal();
    beginRound();
  }

  function submitContrib(seat, amount) {
    if (dead || S.phase !== 'commit') return false;
    const p = pOf(seat);
    if (!p || p.isBot) return false;
    if (secretContribs[seat] != null) return false;
    const clamped = Math.max(0, Math.min(3, Math.min(p.coins, Math.round(Number(amount) || 0))));
    secretContribs[seat] = clamped;
    S.committedSeats = Object.keys(secretContribs);
    sfx.chip();

    if (S.mode === 'local') {
      const nextIdx = S.localIdx + 1;
      if (nextIdx < S.participants.length) {
        S.localIdx = nextIdx;
        const nextP = S.participants[nextIdx];
        turnTimer.stop();
        paint();
        showCurtain({
          name: nextP.name,
          tag: `ROUND ${S.round} · 비밀 기여`,
          text: `${nextP.name}님에게 화면을 넘겨주세요. 이전 선택은 가려집니다.`,
        }).then(() => {
          if (dead || S.phase !== 'commit') return;
          paint();
          syncTimer();
        });
        return true;
      }
      resolveRound();
      return true;
    }

    if (humanList().every((h) => secretContribs[h.seat] != null)) {
      resolveRound();
    } else {
      paint();
      pushSnap();
    }
    return true;
  }

  function resolveRound() {
    turnTimer.stop();
    S.participants.filter((p) => p.isBot).forEach((b) => {
      secretContribs[b.seat] = chooseBotContrib(b, S);
    });

    const contribs = {};
    let totalPool = 0;
    S.participants.forEach((p) => {
      const c = Math.max(0, Math.min(3, Math.min(p.coins, Number(secretContribs[p.seat]) || 0)));
      contribs[p.seat] = c;
      totalPool += c;
    });

    const goal = goalFor(S.participants.length);
    const success = totalPool >= goal;
    const bonusPool = success ? Math.round(totalPool * 1.5) : 0;
    const share = success ? Math.round(bonusPool / S.participants.length) : 0;

    // 목표 미달 시 최소 기여자 벌금(-2코인, 전원 동률이면 벌금 없음)
    const vals = Object.values(contribs);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const penalized = (!success && minVal < maxVal)
      ? S.participants.filter((p) => contribs[p.seat] === minVal).map((p) => p.seat)
      : [];

    const deltas = {};
    S.participants.forEach((p) => {
      const c = contribs[p.seat];
      const pen = penalized.includes(p.seat) ? 2 : 0;
      const d = (success ? share : 0) - c - pen;
      deltas[p.seat] = d;
      p.coins = Math.max(0, p.coins + d);
    });

    S.lastReveal = { round: S.round, goal, totalPool, bonusPool, share, success, contribs, deltas, penalized };
    S.history.push({ round: S.round, goal, totalPool, success, share, penalizedCount: penalized.length });

    if (S.round >= S.rounds) {
      const topCoins = Math.max(...S.participants.map((p) => p.coins));
      S.winners = S.participants.filter((p) => p.coins === topCoins).map((p) => p.seat);
      S.phase = 'end';
      recordEnd();
      if (S.mode === 'local' || S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
      if (success) sfx.point();
      else sfx.error();
    }

    paint();
    pushSnap();
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    const soleWinner = S.winners.length === 1 ? S.winners[0] : 'draw';
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'society',
          winner: soleWinner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.rounds, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => p.coins));
    const myWin = S.winners.includes('A');
    const draw = myWin && S.winners.length > 1;
    addMatch({
      gameId: 'society',
      mode: S.mode,
      winner: draw ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.coins,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.rounds, seatCount: S.participants.length, persona: S.mode === 'ai' ? S.persona : '' },
    });
  }

  /* ---------- 렌더링 ---------- */
  function renderSetup() {
    const modeLabel = S.mode === 'ai' ? 'AI 대전' : '돌려쓰기';
    const localInputs = S.mode === 'local'
      ? `<div class="qt-names">
          ${SEAT_ORDER.slice(0, S.seatCount).map((st, idx) => `
            <div class="field">
              <label>참가자 ${idx + 1}</label>
              <input class="input" data-lname="${st}" maxlength="10" value="${esc(S.localNames[st])}">
            </div>`).join('')}
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>게임 오브 소사이어티</b><span>SOCIETY · ${modeLabel}</span></div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      <div class="setup-box">
        <div class="setup-k">참여 인원</div>
        <div class="seg seg-3">
          ${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatCount === n ? 'is-active gold' : ''}">${n}인${S.mode === 'ai' ? ` (AI ${n - 1})` : ''}</button>`).join('')}
        </div>

        <div class="setup-k">라운드 수</div>
        <div class="seg seg-3">
          ${ROUND_COUNTS.map((r) => `<button type="button" data-rounds="${r}" class="${S.rounds === r ? 'is-active gold' : ''}">${r}라운드</button>`).join('')}
        </div>

        ${S.mode === 'ai' ? `
          <div class="setup-k">AI 심리 성향</div>
          <div class="seg seg-3">
            ${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}
          </div>` : localInputs}

        <div class="setup-k">선택 제한시간</div>
        <div class="seg">
          ${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t === 0 ? '무제한' : `${t}초`}</button>`).join('')}
        </div>

        <div class="setup-note">
          각자 <b>${START_COINS}코인</b>으로 시작해 매 라운드 <b>0~3코인</b>을 공동 금고에 비밀 기여합니다.
          목표(<b>${goalFor(S.seatCount)}코인</b>) 달성 시 <b>1.5배 균등 분배</b>, 실패 시 <b>최소 기여자 −2코인 벌금</b>!
        </div>

        <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">게임 시작</button>
      </div>
    </div>`;
  }

  function renderPlay() {
    const isCommit = S.phase === 'commit';
    const isReveal = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const goal = goalFor(S.participants.length);
    const localActor = S.mode === 'local' && isCommit ? S.participants[S.localIdx] : null;
    const activeSeat = S.mode === 'local' ? (localActor && localActor.seat) : mySeat;
    const actor = pOf(activeSeat);
    const alreadyCommitted = isCommit && S.committedSeats.includes(activeSeat);
    const canCommit = isCommit && !!actor && !actor.isBot && !alreadyCommitted;
    const rev = S.lastReveal;
    const stake = isOnline ? Math.max(0, Number(room.meta && room.meta.stake) || 0) : 0;

    let headline = '';
    if (isCommit) {
      if (S.mode === 'local' && localActor) headline = `${localActor.name} 차례 — 공동 금고에 비밀 기여 (목표 ${goal}코인)`;
      else if (alreadyCommitted) headline = '기여 완료! 다른 참가자들의 선택을 기다리는 중…';
      else headline = `공동 목표 ${goal}코인 · 이번 라운드 기여할 코인을 고르세요`;
    } else if (rev) {
      headline = rev.success
        ? `공동 목표 달성! (${rev.totalPool}/${rev.goal}) → 전원 +${rev.share}코인 분배!`
        : `공동 목표 실패 (${rev.totalPool}/${rev.goal}) → 최소 기여자 ${rev.penalized.length ? '−2코인 벌금!' : '전원 동률(벌금 없음)'}`;
    }

    const revBanner = (isReveal || isEnd) && rev
      ? `<div class="soc-vault ${rev.success ? 'is-ok' : 'is-fail'}">
          <div class="sv-row">
            <span class="sv-title-grp">${societyVaultSVG()}<span>공동 금고</span></span>
            <b>${rev.totalPool} / ${rev.goal} 코인</b>
          </div>
          <div class="sv-sub">${rev.success ? `1.5배 증식(${rev.bonusPool}) → 인당 +${rev.share}코인 분배` : '목표 미달 · 분배 없음 · 최소 기여자 −2코인 벌금'}</div>
        </div>`
      : `<div class="soc-vault">
          <div class="sv-row">
            <span class="sv-title-grp">${societyVaultSVG()}<span>이번 라운드 공동 목표</span></span>
            <b>${goal} 코인 이상</b>
          </div>
          <div class="sv-sub">달성 시 1.5배 균등 분배 · 실패 시 최소 기여자 −2코인 벌금</div>
        </div>`;

    const commitBtns = canCommit
      ? `<div class="soc-picks">
          ${[0, 1, 2, 3].map((v) => {
            const dis = v > actor.coins;
            const sub = v === 0 ? '무임승차' : (v === 1 ? '최소 방어' : (v === 2 ? '표준 협력' : '적극 헌신'));
            return `<button type="button" class="soc-pick ${v === 0 ? 'is-zero' : ''}" data-contrib="${v}" ${dis ? 'disabled' : ''}>
              <b>${v}</b>
              <span>${sub}</span>
            </button>`;
          }).join('')}
        </div>`
      : '';

    const sorted = S.participants.slice().sort((a, b) => b.coins - a.coins);
    const gridHtml = `<div class="mn-grid">
      ${sorted.map((p) => {
        const committed = isCommit && S.committedSeats.includes(p.seat);
        const cVal = rev && rev.contribs ? rev.contribs[p.seat] : null;
        const dVal = rev && rev.deltas ? rev.deltas[p.seat] : null;
        const pen = rev && rev.penalized && rev.penalized.includes(p.seat);
        const won = isEnd && S.winners.includes(p.seat);
        const stTxt = cVal != null
          ? `기여 ${cVal} (${dVal >= 0 ? `+${dVal}` : dVal})${pen ? ' ⚠' : ''}`
          : (committed ? '선택 완료 ✓' : '고민 중');
        return `<div class="mn-p ${p.seat === mySeat && S.mode !== 'local' ? 'is-me' : ''} ${pen ? 'is-just-out' : ''} ${won ? 'is-won' : ''}">
          <div class="mn-p-top">
            <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
            <span class="soc-coin">🪙 ${p.coins}</span>
          </div>
          <div class="soc-p-sub">${stTxt}</div>
        </div>`;
      }).join('')}
    </div>`;

    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');
    const endPanel = isEnd
      ? `<div class="result-card qt-res">
          <div class="rc-kicker">${S.winners.includes(mySeat) || S.mode === 'local' ? 'VICTORY' : 'FINISH'}</div>
          <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승` : `${esc(winNames)} 공동 1위`}</h2>
          <p class="rc-sub">${S.rounds}라운드 · 최고 보유 ${pOf(S.winners[0]).coins}코인${isOnline && stake > 0 ? (S.hasBots ? ' · AI 봇 포함(친선 0P)' : (S.winners.length === 1 ? ` · 1위 승리 보상 (${stake}P)` : ' · 공동 1위(참가 포인트 반환 0P)')) : ''}</p>
          <div class="rc-btns">
            ${isOnline
              ? (isHost
                ? `<button class="btn btn-gold" data-act="rematch" type="button">한 판 더</button>
                   <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
                : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
              : `<button class="btn btn-gold" data-act="rematch" type="button">한 판 더</button>
                 <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
                 <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
          </div>
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="나가기">${icons.back}</button>
        <div class="ghead-title">
          <b>게임 오브 소사이어티</b>
          <span>ROUND ${S.round}/${S.rounds} · ${S.participants.length}인${isOnline ? (S.hasBots ? ' · AI 채움' : ` · ${stake > 0 ? `${stake}P` : '친선'}`) : ''}</span>
        </div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner()}
      ${isEnd ? '' : turnBannerHTML(canCommit
        ? { state: 'mine', label: '기여 차례', detail: '공공 금고에 낼 코인(0~3)을 선택하세요' }
        : { state: 'wait', label: '대기 중', detail: headline })}

      <div class="qt-status ${canCommit ? 'is-my-turn' : ''} ${isEnd ? 'is-end' : ''}">
        <span class="qt-st-txt">${esc(headline)}</span>
        <span class="qt-st-meta">
          <span class="turn-timer" data-turn-timer style="${S.timerSec && isCommit ? '' : 'display:none'}">${S.timerSec ? `${S.timerSec}s` : ''}</span>
          <span class="qt-mv">R${S.round}/${S.rounds}</span>
        </span>
      </div>

      ${revBanner}
      ${isCommit && S.chatter.length ? `<div class="mn-chat">
        <div class="mn-chat-k">소사이어티 발언</div>
        ${S.chatter.map((c) => `<div class="mn-chat-line"><b>${esc(c.name)}</b><span>“${esc(c.text)}”</span></div>`).join('')}
      </div>` : ''}
      ${commitBtns}
      ${gridHtml}
      ${isReveal && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.rounds})</button>` : ''}
      ${isReveal && isOnline && !isHost ? `<p class="rc-note" style="text-align:center">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}
      ${endPanel}
    </div>`;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'setup') renderSetup();
    else renderPlay();
  }

  /* ---------- 이벤트 ---------- */
  function onClick(e) {
    if (dead) return;
    const cBtn = e.target.closest('[data-contrib]');
    if (cBtn && S.phase === 'commit') {
      const amt = Number(cBtn.dataset.contrib);
      if (isOnline && !isHost) {
        if (S.committedSeats.includes(mySeat) || actSync.isLocked()) return;
        sfx.chip();
        S.committedSeats = [...new Set([...S.committedSeats, mySeat])];
        sendAction({ t: 'contrib', d: { amount: amt }, seq: actSync.nextSeq() });
        paint();
        return;
      }
      const actor = S.mode === 'local' ? (S.participants[S.localIdx] && S.participants[S.localIdx].seat) : mySeat;
      if (actor) submitContrib(actor, amt);
      return;
    }

    const sBtn = e.target.closest('[data-seats]');
    if (sBtn) { sfx.tap(); S.seatCount = Number(sBtn.dataset.seats) || 5; setMatchPrefs('society', { seats: S.seatCount }); paint(); return; }
    const rBtn = e.target.closest('[data-rounds]');
    if (rBtn) { sfx.tap(); S.rounds = Number(rBtn.dataset.rounds) || 5; setMatchPrefs('society', { rounds: S.rounds }); paint(); return; }
    const pBtn = e.target.closest('[data-persona]');
    if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.persona; setPref('lastPersona', S.persona); paint(); return; }
    const tBtn = e.target.closest('[data-timer]');
    if (tBtn) { sfx.tap(); S.timerSec = Number(tBtn.dataset.timer) || 0; setMatchPrefs('society', { timer: S.timerSec }); paint(); return; }

    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'rules') { sfx.tap(); openRules('society'); return; }
    if (act === 'back') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'setup') { sfx.tap(); turnTimer.stop(); S.phase = 'setup'; paint(); return; }
    if (act === 'next') { sfx.tap(); S.round += 1; beginRound(); return; }
    if (act === 'start' || act === 'rematch') {
      if (S.mode === 'local' && S.phase === 'setup') {
        root.querySelectorAll('[data-lname]').forEach((inp) => {
          const st = inp.dataset.lname;
          const v = (inp.value || '').trim();
          if (st && v) S.localNames[st] = v;
        });
      }
      startMatch();
    }
  }

  root.addEventListener('click', onClick);

  /* ---------- 온라인 동기화 ---------- */
  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushSnap(); return; }
        if (act.t === 'contrib' && act.d && act.seat) {
          const ok = submitContrib(act.seat, act.d.amount);
          if (!ok && act.seq) pushSnap();
        } else if (act.seq) {
          pushSnap();
        }
      }));
      startMatch();
    } else {
      renderConnecting(root, '게임 오브 소사이어티 연결 중', '호스트의 라운드를 받아오고 있습니다');
      unsubs.push(room.onSnapshot((snap) => {
        if (dead || !snap || snap.gameId !== 'society') return;
        const { apply, rejected } = actSync.onSnapshot(snap);
        if (!apply) return;
        if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
        const wasEnd = S.phase === 'end';
        S.remoteSnap = snap;
        S.phase = snap.phase || 'commit';
        S.rounds = snap.rounds || 5;
        S.round = snap.round || 1;
        S.participants = Array.isArray(snap.participants) ? snap.participants : [];
        S.hasBots = !!snap.hasBots;
        S.committedSeats = Array.isArray(snap.committedSeats) ? snap.committedSeats : [];
        S.chatter = Array.isArray(snap.chatter) ? snap.chatter : [];
        S.lastReveal = snap.lastReveal || null;
        S.history = Array.isArray(snap.history) ? snap.history : [];
        S.winners = Array.isArray(snap.winners) ? snap.winners : [];
        S.timerSec = snap.timerSec || 0;
        if (wasEnd && S.phase === 'commit') resetOnlineRecord(S);
        paint();
        if (S.phase === 'end' && !wasEnd && S.winners.length) {
          const soleWinner = S.winners.length === 1 ? S.winners[0] : 'draw';
          if (S.winners.includes(mySeat)) sfx.win();
          else sfx.lose();
          recordMultiOnlineMatchOnce(S, {
            gameId: 'society',
            winner: soleWinner,
            mySeat,
            participants: S.participants,
            hasBots: S.hasBots,
            code: room.code,
          });
        }
      }));
      sendAction({ t: 'sync' });
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      turnTimer.destroy();
      window.removeEventListener('ma:modal', onModal);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
