/* ==========================================================================
   games/minority.js — 마이너리티 게임 (MINORITY GAME · 5~7인 소수결 생존전)
   · 매 라운드 생존자 전원이 YES / NO 중 하나에 비밀 투표
   · 적은 쪽(소수)만 생존, 다수는 탈락 (동률·만장일치 시 재투표)
   · 최후 1~2인 생존 시 종료 (1인 단독 승 / 2인 공동 생존)
   · AI 대전 / 한 기기 돌려쓰기(커튼) / 온라인 최대 6인(A~F) + 빈 좌석 AI 채우기
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { waxSealSVG } from '../core/art.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const ALL_SEATS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
const SEAT_COUNTS = [5, 6, 7];
const TIMER_OPTIONS = [0, 15, 30, 45];

const BOT_NAMES = {
  B: 'AI 베타',
  C: 'AI 감마',
  D: 'AI 델타',
  E: 'AI 엡실론',
  F: 'AI 제타',
  G: 'AI 에타',
};

const HINTS_Y = [
  '이번엔 다들 NO로 몰릴 것 같은데…',
  '직전 흐름 보면 YES가 소수일 듯.',
  '나는 과감하게 YES 쪽에 걸어본다.',
  '소수는 언제나 YES에 숨어 있지.',
];
const HINTS_N = [
  '다들 YES 누를 타이밍이야. 나는 NO.',
  '초반엔 NO가 의외로 적게 나오더라.',
  '이번 판은 NO가 안전해 보여.',
  '감으로 간다. 이번엔 NO 쪽.',
];
const HINTS_NEUTRAL = [
  '눈치 싸움이네… 직전과 반대로 갈까.',
  '아무도 안 믿어. 내 직감대로 누른다.',
  '동률만 피하면 살아남을 수 있어.',
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function buildRoundChatter(aliveParticipants, lastRound, persona) {
  const bots = aliveParticipants.filter((p) => p.isBot);
  if (!bots.length) return [];
  const shuffled = bots.slice().sort(() => Math.random() - 0.5).slice(0, Math.min(2, bots.length));
  return shuffled.map((b) => {
    const lean = Math.random() < 0.45 ? 'Y' : (Math.random() < 0.8 ? 'N' : '');
    const text = lean === 'Y' ? pick(HINTS_Y) : (lean === 'N' ? pick(HINTS_N) : pick(HINTS_NEUTRAL));
    const truthful = persona === 'bluffer' ? (Math.random() < 0.35) : (Math.random() < 0.62);
    return { seat: b.seat, name: b.name, text, lean, truthful };
  });
}

function chooseBotVote(bot, chatter, history, persona) {
  // 1) 발언한 봇은 성향에 따라 진실/블러프 반영
  const said = chatter.find((c) => c.seat === bot.seat);
  if (said && said.lean) {
    if (said.truthful) return said.lean;
    return said.lean === 'Y' ? 'N' : 'Y';
  }
  // 2) 직전 라운드 소수 쪽 추종/반전 혼합
  const last = history[history.length - 1];
  let probY = 0.5;
  if (last && last.minority) {
    if (persona === 'cautious') probY = last.minority === 'Y' ? 0.42 : 0.58; // 직전 소수에 몰릴 것이라 보고 반대로
    else if (persona === 'aggressive') probY = last.minority === 'Y' ? 0.62 : 0.38;
    else probY = 0.5 + (Math.random() - 0.5) * 0.36;
  }
  // 약간의 개성 오프셋 (모두 같은 쪽으로 몰리지 않게)
  const seatBias = ((bot.seat.charCodeAt(0) % 3) - 1) * 0.06;
  return Math.random() < Math.max(0.15, Math.min(0.85, probY + seatBias)) ? 'Y' : 'N';
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountMinority(root, params, ctx) {
  const modeParam = params.get('mode');
  const room = ctx && ctx.room;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const mode = isOnline ? 'online' : (modeParam === 'local' ? 'local' : 'ai');

  const saved = loadState();
  const savedPrefs = matchPrefs('minority');
  const netSet = isOnline ? settingsOf(room.meta) : {};

  let dead = false;
  const unsubs = [];

  // 호스트 전용 비밀 투표 저장소 (DB stateB에는 개표 전까지 절대 노출 금지!)
  let secretVotes = {};

  const S = {
    mode,
    phase: isOnline ? 'vote' : 'setup', // 'setup' | 'vote' | 'reveal' | 'end'
    seatCount: Math.max(5, Math.min(isOnline ? 6 : 7, Number(isOnline ? (netSet.seats || room.meta.maxSeats || 6) : savedPrefs.seats) || 6)),
    fillAi: isOnline ? (netSet.fillAi !== false) : true,
    timerSec: Number(isOnline ? (netSet.timer ?? 30) : (savedPrefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, alive }
    hasBots: false,
    round: 1,
    votedSeats: [], // 공개 가능한 "투표 완료 좌석 목록"
    chatter: [], // 라운드 심리 발언 (공개 정보만)
    lastReveal: null, // { round, votes: {A:'Y',...}, yesSeats, noSeats, outcome:'Y'|'N'|'tie'|'unanimous', eliminated:[] }
    history: [], // [{ round, yes, no, minority, eliminatedCount }]
    winners: [], // 생존 승자 좌석 배열 (1명 또는 2명)
    localVoterIdx: 0, // local 모드에서 현재 투표할 생존자 인덱스
    localNames: {
      A: saved.players.p1 || '플레이어 1',
      B: saved.players.p2 || '플레이어 2',
      C: '플레이어 3',
      D: '플레이어 4',
      E: '플레이어 5',
      F: '플레이어 6',
      G: '플레이어 7',
    },
    meName: saved.players.me || '나',
    recorded: false,
    remoteSnap: null,
  };

  function aliveList() {
    return S.participants.filter((p) => p.alive);
  }

  function aliveHumans() {
    return S.participants.filter((p) => p.alive && !p.isBot);
  }

  function participantOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, alive: false };
  }

  const turnTimer = createTurnTimer({
    onTick: (leftMs) => {
      const el = root.querySelector('[data-turn-timer]');
      if (el) el.textContent = `${secLeft(leftMs)}s`;
    },
    onTimeout: () => {
      if (dead || S.phase !== 'vote') return;
      if (isOnline && !isHost) return;
      if (S.mode === 'local') {
        const alive = aliveList();
        const voter = alive[S.localVoterIdx];
        if (voter) {
          toast(`${voter.name} 시간 초과 · 자동 투표`, 1500);
          submitVote(voter.seat, Math.random() < 0.5 ? 'Y' : 'N');
        }
        return;
      }
      // AI 또는 온라인: 미투표 생존자 자동 투표 후 즉시 개표
      const pending = aliveHumans().filter((p) => !secretVotes[p.seat]);
      pending.forEach((p) => { secretVotes[p.seat] = Math.random() < 0.5 ? 'Y' : 'N'; });
      S.votedSeats = Object.keys(secretVotes);
      toast('투표 시간 종료 · 미투표자 자동 투표 후 개표합니다', 1800);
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
    if (dead || S.phase !== 'vote' || !S.timerSec) {
      turnTimer.stop();
      return;
    }
    if (isOnline && !isHost) {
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
      const want = Math.max(5, Math.min(SEAT_ORDER.length, Number(S.seatCount) || 6));
      const list = [];
      for (const st of SEAT_ORDER.slice(0, want)) {
        if (st === 'A') {
          list.push({ seat: 'A', pid: m.hostPid || '', name: m.hostName || '호스트', isBot: false, alive: true });
          continue;
        }
        const info = seatsMap[st] || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const isJoined = !!(info && info.pid && onlineList.includes(st));
        if (isJoined) {
          list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, alive: true });
        } else if (S.fillAi) {
          list.push({ seat: st, pid: '', name: BOT_NAMES[st] || `AI ${st}`, isBot: true, alive: true });
        }
      }
      // 소수결은 최소 3인 이상 필요 — 사람만으로 부족하면 AI 보충
      for (const st of SEAT_ORDER) {
        if (list.length >= 5) break;
        if (!list.some((p) => p.seat === st)) {
          list.push({ seat: st, pid: '', name: BOT_NAMES[st] || `AI ${st}`, isBot: true, alive: true });
        }
      }
      S.participants = list;
      S.hasBots = list.some((p) => p.isBot);
      return;
    }

    const want = Math.max(5, Math.min(7, S.seatCount));
    const order = ALL_SEATS.slice(0, want);
    if (S.mode === 'ai') {
      S.participants = order.map((st, idx) => (
        idx === 0
          ? { seat: 'A', pid: '', name: S.meName, isBot: false, alive: true }
          : { seat: st, pid: '', name: BOT_NAMES[st] || `AI ${st}`, isBot: true, alive: true }
      ));
      S.hasBots = true;
    } else {
      S.participants = order.map((st) => ({
        seat: st,
        pid: '',
        name: S.localNames[st] || `플레이어 ${st}`,
        isBot: false,
        alive: true,
      }));
      S.hasBots = false;
    }
  }

  function makeSnapshot() {
    // 주의: vote 단계에서는 secretVotes를 절대 스냅샷에 담지 않는다!
    return {
      gameId: 'minority',
      phase: S.phase,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      votedSeats: S.votedSeats,
      chatter: S.chatter.map(({ seat, name, text }) => ({ seat, name, text })),
      lastReveal: S.phase === 'vote' ? null : S.lastReveal,
      history: S.history.slice(-8),
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function pushSnap() {
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function beginRound() {
    secretVotes = {};
    S.votedSeats = [];
    S.lastReveal = null;
    S.localVoterIdx = 0;
    S.chatter = buildRoundChatter(aliveList(), S.history[S.history.length - 1], S.persona);
    S.phase = 'vote';

    // 생존자 중 사람이 0명(AI만 남음)이면 즉시 AI 라운드 개표
    if (aliveHumans().length === 0) {
      resolveRound();
      return;
    }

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

  function submitVote(seat, choice) {
    if (dead || S.phase !== 'vote') return false;
    if (choice !== 'Y' && choice !== 'N') return false;
    const p = participantOf(seat);
    if (!p || !p.alive || p.isBot) return false;
    if (secretVotes[seat]) return false;

    secretVotes[seat] = choice;
    S.votedSeats = Object.keys(secretVotes);
    sfx.place();

    if (S.mode === 'local') {
      const alive = aliveList();
      const nextIdx = S.localVoterIdx + 1;
      if (nextIdx < alive.length) {
        S.localVoterIdx = nextIdx;
        const nextP = alive[nextIdx];
        turnTimer.stop();
        paint();
        showCurtain({
          name: nextP.name,
          tag: `ROUND ${S.round} · 비밀 투표`,
          text: `${nextP.name}님에게 화면을 넘겨주세요. 이전 투표는 가려집니다.`,
        }).then(() => {
          if (dead || S.phase !== 'vote') return;
          paint();
          syncTimer();
        });
        return true;
      }
      resolveRound();
      return true;
    }

    // AI / 온라인: 생존 중인 모든 인간 플레이어가 투표 완료했는지 체크
    const allHumansVoted = aliveHumans().every((h) => !!secretVotes[h.seat]);
    if (allHumansVoted) {
      resolveRound();
    } else {
      paint();
      pushSnap();
    }
    return true;
  }

  function resolveRound() {
    turnTimer.stop();
    const alive = aliveList();
    // AI 봇 투표 생성
    alive.filter((p) => p.isBot).forEach((b) => {
      secretVotes[b.seat] = chooseBotVote(b, S.chatter, S.history, S.persona);
    });

    const yesSeats = [];
    const noSeats = [];
    const revealedVotes = {};
    alive.forEach((p) => {
      const v = secretVotes[p.seat] || 'Y';
      revealedVotes[p.seat] = v;
      if (v === 'Y') yesSeats.push(p.seat);
      else noSeats.push(p.seat);
    });

    let outcome = 'tie';
    let eliminated = [];
    let minority = '';

    if (yesSeats.length === 0 || noSeats.length === 0) {
      outcome = 'unanimous';
      sfx.draw();
    } else if (yesSeats.length === noSeats.length) {
      outcome = 'tie';
      sfx.draw();
    } else if (yesSeats.length < noSeats.length) {
      outcome = 'Y';
      minority = 'Y';
      eliminated = noSeats;
    } else {
      outcome = 'N';
      minority = 'N';
      eliminated = yesSeats;
    }

    eliminated.forEach((st) => {
      const target = S.participants.find((p) => p.seat === st);
      if (target) target.alive = false;
    });

    S.lastReveal = {
      round: S.round,
      votes: revealedVotes,
      yesSeats,
      noSeats,
      outcome,
      eliminated,
    };
    S.history.push({
      round: S.round,
      yes: yesSeats.length,
      no: noSeats.length,
      minority,
      outcome,
      eliminatedCount: eliminated.length,
    });

    const survivors = aliveList();
    if (survivors.length <= 2) {
      S.winners = survivors.map((p) => p.seat);
      S.phase = 'end';
      recordEnd();
      if (S.mode === 'local' || S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
      if (eliminated.length) {
        if (eliminated.includes(mySeat) && S.mode !== 'local') sfx.error();
        else sfx.point();
      }
    }

    paint();
    pushSnap();
  }

  function fastForwardAi() {
    if (dead || S.mode !== 'ai') return;
    let guard = 0;
    while (S.phase !== 'end' && guard < 20) {
      guard += 1;
      S.round += 1;
      secretVotes = {};
      S.chatter = buildRoundChatter(aliveList(), S.history[S.history.length - 1], S.persona);
      resolveRound();
    }
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    const soleWinner = S.winners.length === 1 ? S.winners[0] : 'draw';
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'minority',
          winner: soleWinner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: {
            rounds: S.round,
            winners: S.winners,
            seatCount: S.participants.length,
          },
        });
      }
      return;
    }

    const me = participantOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A').map((p) => p.name).join('·');
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'minority',
      mode: S.mode,
      winner: myWin ? 'A' : 'B',
      scoreA: myWin ? 1 : 0,
      scoreB: myWin ? 0 : 1,
      names: { A: me.name, B: others || '참가자' },
      meta: {
        rounds: S.round,
        seatCount: S.participants.length,
        winners: S.winners,
        persona: S.mode === 'ai' ? S.persona : '',
      },
    });
  }

  /* ---------- 렌더링 ---------- */
  function renderSetup() {
    const modeLabel = S.mode === 'ai' ? 'AI 대전' : '돌려쓰기';
    const localInputs = S.mode === 'local'
      ? `<div class="qt-names">
          ${ALL_SEATS.slice(0, S.seatCount).map((st, idx) => `
            <div class="field">
              <label>참가자 ${idx + 1}</label>
              <input class="input" data-lname="${st}" maxlength="10" value="${esc(S.localNames[st])}">
            </div>`).join('')}
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>마이너리티 게임</b><span>MINORITY GAME · ${modeLabel}</span></div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      <div class="setup-box">
        <div class="setup-k">참여 인원</div>
        <div class="seg seg-3">
          ${SEAT_COUNTS.map((n) => `
            <button type="button" data-seats="${n}" class="${S.seatCount === n ? 'is-active gold' : ''}">
              ${n}인${S.mode === 'ai' ? ` (AI ${n - 1})` : ''}
            </button>`).join('')}
        </div>

        ${S.mode === 'ai' ? `
          <div class="setup-k">AI 심리 성향</div>
          <div class="seg seg-3">
            ${PERSONAS.map((p) => `
              <button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">
                ${p.icon} ${esc(p.name)}
              </button>`).join('')}
          </div>` : localInputs}

        <div class="setup-k">투표 제한시간</div>
        <div class="seg">
          ${TIMER_OPTIONS.map((t) => `
            <button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">
              ${t === 0 ? '무제한' : `${t}초`}
            </button>`).join('')}
        </div>

        <div class="setup-note">
          매 라운드 <b>YES / NO</b> 중 <b>소수 쪽에 투표한 사람만 생존</b>합니다.
          동률이나 만장일치면 재투표하며, 최후 <b>1~2인</b>이 남을 때까지 생존 경쟁을 벌입니다.
        </div>

        <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">게임 시작</button>
      </div>
    </div>`;
  }

  function renderPlay() {
    const alive = aliveList();
    const isVote = S.phase === 'vote';
    const isReveal = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const rev = S.lastReveal;
    const me = participantOf(mySeat);
    const localVoter = S.mode === 'local' && isVote ? alive[S.localVoterIdx] : null;
    const activeSeat = S.mode === 'local' ? (localVoter && localVoter.seat) : mySeat;
    const myVoted = isVote && S.votedSeats.includes(activeSeat);
    const canVote = isVote && (S.mode === 'local' ? !!localVoter : (me.alive && !myVoted));
    const stake = isOnline ? Math.max(0, Number(room.meta && room.meta.stake) || 0) : 0;

    let headline = '';
    if (isVote) {
      if (S.mode === 'local' && localVoter) headline = `${localVoter.name}님 차례 — YES 또는 NO 비밀 투표`;
      else if (!me.alive) headline = '탈락 상태 · 생존자들의 투표를 관전하는 중…';
      else if (myVoted) headline = '투표 완료! 다른 생존자들의 선택을 기다리는 중…';
      else headline = '소수 쪽을 예측해 비밀 투표하세요';
    } else if (rev) {
      if (rev.outcome === 'unanimous') headline = '만장일치! 전원 생존 · 재투표합니다';
      else if (rev.outcome === 'tie') headline = `동률 (${rev.yesSeats.length}:${rev.noSeats.length})! 전원 생존 · 재투표합니다`;
      else headline = `${rev.outcome === 'Y' ? 'YES' : 'NO'} 소수 승리! (${rev.outcome === 'Y' ? rev.yesSeats.length : rev.noSeats.length}명 생존 · ${rev.eliminated.length}명 탈락)`;
    }

    const chatterHtml = isVote && S.chatter.length
      ? `<div class="mn-chat">
          <div class="mn-chat-k">테이블 심리 발언</div>
          ${S.chatter.map((c) => `<div class="mn-chat-line"><b>${esc(c.name)}</b><span>“${esc(c.text)}”</span></div>`).join('')}
        </div>`
      : '';

    const tallyHtml = (isReveal || isEnd) && rev
      ? `<div class="mn-tally">
          <div class="mn-t-box yes ${rev.outcome === 'Y' ? 'is-win' : ''}">
            <span class="mn-t-lbl">YES</span>
            <b class="mn-t-num">${rev.yesSeats.length}표</b>
          </div>
          <div class="mn-t-vs">VS</div>
          <div class="mn-t-box no ${rev.outcome === 'N' ? 'is-win' : ''}">
            <span class="mn-t-lbl">NO</span>
            <b class="mn-t-num">${rev.noSeats.length}표</b>
          </div>
        </div>`
      : '';

    const playersHtml = `<div class="mn-grid">
      ${S.participants.map((p) => {
        const voted = isVote && S.votedSeats.includes(p.seat);
        const revVote = rev && rev.votes ? rev.votes[p.seat] : '';
        const justOut = rev && rev.eliminated && rev.eliminated.includes(p.seat);
        const won = isEnd && S.winners.includes(p.seat);
        let badge = p.alive ? (voted ? '투표 완료' : '생존') : '탈락';
        if (revVote) badge = `${revVote === 'Y' ? 'YES' : 'NO'} · ${justOut ? '탈락' : '생존'}`;
        if (won) badge = '최후 생존';
        return `<div class="mn-p ${p.alive ? 'is-alive' : 'is-out'} ${justOut ? 'is-just-out' : ''} ${won ? 'is-won' : ''} ${p.seat === mySeat && S.mode !== 'local' ? 'is-me' : ''}">
          <div class="mn-p-top">
            <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
            <span class="mn-p-st ${revVote === 'Y' ? 'v-yes' : (revVote === 'N' ? 'v-no' : '')}">${badge}</span>
          </div>
        </div>`;
      }).join('')}
    </div>`;

    const voteButtons = canVote
      ? `<div class="mn-vote-row">
          <button class="mn-vote-btn yes has-art" data-vote="Y" type="button">
            ${waxSealSVG()}
            <b>YES</b>
            <span>소수는 YES다</span>
          </button>
          <button class="mn-vote-btn no has-art" data-vote="N" type="button">
            ${waxSealSVG()}
            <b>NO</b>
            <span>소수는 NO다</span>
          </button>
        </div>`
      : '';

    const revealActions = isReveal
      ? `<div class="mn-actions">
          ${(!isOnline || isHost)
            ? `<button class="btn btn-gold btn-block btn-lg" data-act="next" type="button">다음 라운드 (생존 ${alive.length}명)</button>`
            : `<p class="rc-note" style="text-align:center">호스트가 다음 라운드를 시작하기를 기다리는 중…</p>`}
          ${S.mode === 'ai' && !me.alive
            ? `<button class="btn btn-ghost btn-block" data-act="ff" type="button">남은 AI 대결 결과 바로 보기</button>`
            : ''}
        </div>`
      : '';

    const winNames = S.winners.map((st) => participantOf(st).name).join(' · ');
    const endPanel = isEnd
      ? `<div class="result-card qt-res">
          <div class="rc-kicker">${S.winners.includes(mySeat) || S.mode === 'local' ? 'SURVIVED' : 'ELIMINATED'}</div>
          <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 단독 생존` : `${esc(winNames)} 공동 생존`}</h2>
          <p class="rc-sub">총 ${S.round}라운드 · ${S.participants.length}인 참가${isOnline && stake > 0 ? (S.hasBots ? ' · AI 봇 포함(친선 0P)' : (S.winners.length === 1 ? ` · 단독 우승 보상 (${stake}P)` : ' · 공동 생존(참가 포인트 반환 0P)')) : ''}</p>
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

    const histHtml = S.history.length
      ? `<div class="qt-log">
          ${S.history.slice(-4).reverse().map((h) => {
            const label = h.outcome === 'unanimous' ? '만장일치 재투표'
              : h.outcome === 'tie' ? '동률 재투표'
                : `${h.minority === 'Y' ? 'YES' : 'NO'} 생존 (${h.eliminatedCount}명 탈락)`;
            return `<span>R${h.round} · YES ${h.yes} vs NO ${h.no} → ${label}</span>`;
          }).join('')}
        </div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="나가기">${icons.back}</button>
        <div class="ghead-title">
          <b>마이너리티 게임</b>
          <span>ROUND ${S.round} · 생존 ${alive.length}/${S.participants.length}${isOnline ? (S.hasBots ? ' · AI 채움' : ` · ${stake > 0 ? `${stake}P` : '친선'}`) : ''}</span>
        </div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner()}
      ${isEnd ? '' : turnBannerHTML(canVote
        ? { state: 'mine', label: '투표 차례', detail: 'YES / NO 비밀 투표를 선택하세요' }
        : { state: 'wait', label: '대기 중', detail: headline })}

      <div class="qt-status ${canVote ? 'is-my-turn' : ''} ${isEnd ? 'is-end' : ''}">
        <span class="qt-st-txt">${esc(headline)}</span>
        <span class="qt-st-meta">
          <span class="turn-timer" data-turn-timer style="${S.timerSec && isVote ? '' : 'display:none'}">${S.timerSec ? `${S.timerSec}s` : ''}</span>
          <span class="qt-mv">R${S.round}</span>
        </span>
      </div>

      ${tallyHtml}
      ${chatterHtml}
      ${voteButtons}
      ${playersHtml}
      ${revealActions}
      ${endPanel}
      ${histHtml}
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
    const voteBtn = e.target.closest('[data-vote]');
    if (voteBtn && S.phase === 'vote') {
      const choice = voteBtn.dataset.vote;
      if (isOnline && !isHost) {
        const me = participantOf(mySeat);
        if (!me.alive || S.votedSeats.includes(mySeat) || actSync.isLocked()) return;
        sfx.place();
        S.votedSeats = [...new Set([...S.votedSeats, mySeat])];
        sendAction({ t: 'vote', d: { choice }, seq: actSync.nextSeq() });
        paint();
        return;
      }
      const actor = S.mode === 'local' ? (aliveList()[S.localVoterIdx] && aliveList()[S.localVoterIdx].seat) : mySeat;
      if (actor) submitVote(actor, choice);
      return;
    }

    const seatBtn = e.target.closest('[data-seats]');
    if (seatBtn) {
      sfx.tap();
      S.seatCount = Number(seatBtn.dataset.seats) || 6;
      setMatchPrefs('minority', { seats: S.seatCount });
      paint();
      return;
    }
    const pBtn = e.target.closest('[data-persona]');
    if (pBtn) {
      sfx.tap();
      S.persona = pBtn.dataset.persona;
      setPref('lastPersona', S.persona);
      paint();
      return;
    }
    const tBtn = e.target.closest('[data-timer]');
    if (tBtn) {
      sfx.tap();
      S.timerSec = Number(tBtn.dataset.timer) || 0;
      setMatchPrefs('minority', { timer: S.timerSec });
      paint();
      return;
    }

    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'rules') { sfx.tap(); openRules('minority'); return; }
    if (act === 'back') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'setup') { sfx.tap(); turnTimer.stop(); S.phase = 'setup'; paint(); return; }
    if (act === 'next') {
      if (S.phase !== 'reveal') return;
      sfx.tap();
      S.round += 1;
      beginRound();
      return;
    }
    if (act === 'ff') {
      sfx.tap();
      fastForwardAi();
      return;
    }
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
        if (act.t === 'sync') {
          pushSnap();
          return;
        }
        if (act.t === 'vote' && act.d && act.seat) {
          const ok = submitVote(act.seat, act.d.choice);
          if (!ok && act.seq) pushSnap();
        } else if (act.seq) {
          pushSnap();
        }
      }));
      startMatch();
    } else {
      renderConnecting(root, '마이너리티 게임 연결 중', '호스트의 라운드를 받아오고 있습니다');
      unsubs.push(room.onSnapshot((snap) => {
        if (dead || !snap || snap.gameId !== 'minority') return;
        const { apply, rejected } = actSync.onSnapshot(snap);
        if (!apply) return;
        if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
        const wasEnd = S.phase === 'end';
        S.remoteSnap = snap;
        S.phase = snap.phase || 'vote';
        S.round = snap.round || 1;
        S.participants = Array.isArray(snap.participants) ? snap.participants : [];
        S.hasBots = !!snap.hasBots;
        S.votedSeats = Array.isArray(snap.votedSeats) ? snap.votedSeats : [];
        S.chatter = Array.isArray(snap.chatter) ? snap.chatter : [];
        S.lastReveal = snap.lastReveal || null;
        S.history = Array.isArray(snap.history) ? snap.history : [];
        S.winners = Array.isArray(snap.winners) ? snap.winners : [];
        S.timerSec = snap.timerSec || 0;
        if (wasEnd && S.phase === 'vote') resetOnlineRecord(S);
        paint();
        if (S.phase === 'end' && !wasEnd && S.winners.length) {
          const soleWinner = S.winners.length === 1 ? S.winners[0] : 'draw';
          if (S.winners.includes(mySeat)) sfx.win();
          else sfx.lose();
          recordMultiOnlineMatchOnce(S, {
            gameId: 'minority',
            winner: soleWinner,
            mySeat,
            participants: S.participants,
            hasBots: S.hasBots,
            code: room.code,
            extra: { rounds: S.round, winners: S.winners },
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
