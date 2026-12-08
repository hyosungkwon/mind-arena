/* ==========================================================================
   games/hiddenword.js — 히든 워드 (HIDDEN WORD · 데블스 플랜 S3 · 2~6인)
   · 매 라운드 36개 단어 사전 중 1개의 숨겨진 정답 단어가 호스트에 비밀 배정된다.
   · 참가자들이 번갈아 후보 단어를 탐색하면 정답과의 의미 유사도(0~100%)가 공유 보드에 공개!
   · 최고 유사도를 갱신하면 단서 보너스 +1점, 100% 정답을 맞히면 즉시 라운드 승리(+5점)!
   · 3회 탐색 후 글자수 힌트, 6회 탐색 후 초성 힌트가 단계적으로 개방된다.
   · AI 대전 / 온라인 2~6인 실시간 (정답 호스트 마스킹 + createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [2, 3, 4, 5, 6];
const ROUND_OPTS = [2, 3, 4];
const MAX_PROBES = 10;
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타'];

const CATS = [
  { id: 'all',    label: '전체' },
  { id: 'nature', label: '🌿 자연' },
  { id: 'food',   label: '🍽️ 음식' },
  { id: 'city',   label: '🏙️ 도시' },
  { id: 'mind',   label: '💭 감정' },
  { id: 'item',   label: '🗝️ 사물' },
  { id: 'animal', label: '🦊 동물' },
];

export const WORD_BANK = [
  // 자연 (6)
  { id: 0,  w: '바다',   cat: 'nature', cho: 'ㅂㄷ', tags: ['물', '넓음', '푸름', '여행', '자연'] },
  { id: 1,  w: '태양',   cat: 'nature', cho: 'ㅌㅇ', tags: ['빛', '열기', '하늘', '낮', '자연'] },
  { id: 2,  w: '눈보라', cat: 'nature', cho: 'ㄴㅂㄹ', tags: ['겨울', '차가움', '바람', '하양', '자연'] },
  { id: 3,  w: '화산',   cat: 'nature', cho: 'ㅎㅅ', tags: ['열기', '불', '산', '위험', '자연'] },
  { id: 4,  w: '별빛',   cat: 'nature', cho: 'ㅂㅂ', tags: ['빛', '밤', '하늘', '소원', '자연'] },
  { id: 5,  w: '숲속',   cat: 'nature', cho: 'ㅅㅅ', tags: ['초록', '나무', '고요', '산', '자연'] },
  // 음식 (6)
  { id: 6,  w: '커피',   cat: 'food',   cho: 'ㅋㅍ', tags: ['열기', '향기', '낮', '휴식', '음료'] },
  { id: 7,  w: '라멘',   cat: 'food',   cho: 'ㄹㅁ', tags: ['열기', '면', '국물', '식사', '밤'] },
  { id: 8,  w: '초콜릿', cat: 'food',   cho: 'ㅊㅋㄹ', tags: ['달콤', '선물', '휴식', '겨울', '향기'] },
  { id: 9,  w: '사과',   cat: 'food',   cho: 'ㅅㄱ', tags: ['달콤', '붉음', '나무', '과일', '아침'] },
  { id: 10, w: '케이크', cat: 'food',   cho: 'ㅋㅇㅋ', tags: ['달콤', '축하', '선물', '불', '파티'] },
  { id: 11, w: '김치',   cat: 'food',   cho: 'ㄱㅊ', tags: ['붉음', '매움', '식사', '전통', '발효'] },
  // 도시 (6)
  { id: 12, w: '지하철', cat: 'city',   cho: 'ㅈㅎㅊ', tags: ['이동', '속도', '도시', '사람', '출근'] },
  { id: 13, w: '도서관', cat: 'city',   cho: 'ㄷㅅㄱ', tags: ['고요', '지식', '책', '기억', '도시'] },
  { id: 14, w: '병원',   cat: 'city',   cho: 'ㅂㅇ', tags: ['하양', '치유', '위험', '도시', '사람'] },
  { id: 15, w: '공항',   cat: 'city',   cho: 'ㄱㅎ', tags: ['이동', '여행', '하늘', '넓음', '도시'] },
  { id: 16, w: '등대',   cat: 'city',   cho: 'ㄷㄷ', tags: ['빛', '바다', '길잡이', '밤', '물'] },
  { id: 17, w: '다리',   cat: 'city',   cho: 'ㄷㄹ', tags: ['이동', '물', '연결', '도시', '바람'] },
  // 감정/개념 (6)
  { id: 18, w: '비밀',   cat: 'mind',   cho: 'ㅂㅁ', tags: ['숨김', '추리', '밤', '잠금', '마음'] },
  { id: 19, w: '약속',   cat: 'mind',   cho: 'ㅇㅅ', tags: ['시간', '신뢰', '연결', '미래', '마음'] },
  { id: 20, w: '기억',   cat: 'mind',   cho: 'ㄱㅇ', tags: ['과거', '시간', '반사', '고요', '마음'] },
  { id: 21, w: '용기',   cat: 'mind',   cho: 'ㅇㄱ', tags: ['불', '도전', '위험', '승부', '마음'] },
  { id: 22, w: '거짓',   cat: 'mind',   cho: 'ㄱㅈ', tags: ['숨김', '추리', '승부', '가면', '마음'] },
  { id: 23, w: '운명',   cat: 'mind',   cho: 'ㅇㅁ', tags: ['미래', '소원', '밤', '길잡이', '마음'] },
  // 사물 (6)
  { id: 24, w: '거울',   cat: 'item',   cho: 'ㄱㅇ', tags: ['반사', '빛', '가면', '숨김', '사물'] },
  { id: 25, w: '시계',   cat: 'item',   cho: 'ㅅㄱ', tags: ['시간', '속도', '미래', '과거', '사물'] },
  { id: 26, w: '열쇠',   cat: 'item',   cho: 'ㅇㅅ', tags: ['잠금', '숨김', '추리', '연결', '사물'] },
  { id: 27, w: '나침반', cat: 'item',   cho: 'ㄴㅊㅂ', tags: ['길잡이', '여행', '바다', '도전', '사물'] },
  { id: 28, w: '촛불',   cat: 'item',   cho: 'ㅊㅂ', tags: ['빛', '불', '열기', '밤', '소원'] },
  { id: 29, w: '편지',   cat: 'item',   cho: 'ㅍㅈ', tags: ['선물', '기억', '연결', '책', '사물'] },
  // 동물 (6)
  { id: 30, w: '고래',   cat: 'animal', cho: 'ㄱㄹ', tags: ['물', '넓음', '푸름', '바다', '생명'] },
  { id: 31, w: '여우',   cat: 'animal', cho: 'ㅇㅇ', tags: ['추리', '숨김', '숲속', '붉음', '생명'] },
  { id: 32, w: '부엉이', cat: 'animal', cho: 'ㅂㅇㅇ', tags: ['밤', '지식', '고요', '하늘', '생명'] },
  { id: 33, w: '호랑이', cat: 'animal', cho: 'ㅎㄹㅇ', tags: ['산', '위험', '도전', '승부', '생명'] },
  { id: 34, w: '나비',   cat: 'animal', cho: 'ㄴㅂ', tags: ['하늘', '초록', '바람', '아침', '생명'] },
  { id: 35, w: '늑대',   cat: 'animal', cho: 'ㄴㄷ', tags: ['밤', '겨울', '숲속', '위험', '생명'] },
];

export function wordSimilarity(aId, bId) {
  if (aId === bId) return 100;
  const a = WORD_BANK[aId];
  const b = WORD_BANK[bId];
  if (!a || !b) return 10;
  let shared = 0;
  for (const t of a.tags) {
    if (b.tags.includes(t)) shared += 1;
  }
  const sameCat = a.cat === b.cat;
  const sameLen = a.w.length === b.w.length;
  const hash = ((aId * 31 + bId * 17) ^ (aId + bId * 7)) & 7;
  let score = 12 + shared * 17 + (sameCat ? 38 : 0) + (sameLen ? 4 : 0) + hash;
  if (score > 96) score = 96;
  if (score < 8) score = 8;
  return score;
}

function tempMeta(sim) {
  if (sim >= 100) return { ico: '🎯', cls: 'is-hit', label: '정답!' };
  if (sim >= 78)  return { ico: '🔥', cls: 'is-hot', label: '매우 근접' };
  if (sim >= 55)  return { ico: '🌡️', cls: 'is-warm', label: '관련 있음' };
  if (sim >= 32)  return { ico: '🧊', cls: 'is-cool', label: '약간 거리' };
  return { ico: '❄️', cls: 'is-cold', label: '멀음' };
}

function chooseBotWord(triedIds, probes, persona) {
  const untried = WORD_BANK.filter((w) => !triedIds.includes(w.id));
  if (!untried.length) return 0;
  if (!probes.length) {
    return untried[Math.floor(Math.random() * untried.length)].id;
  }
  const best = probes.slice().sort((a, b) => b.sim - a.sim)[0];
  const bestWord = WORD_BANK[best.wordId];
  // 봇은 현재 최고 유사도 단어를 기준으로 점수가 비슷하게 맞을 후보를 선호
  const scored = untried.map((cand) => {
    let w = 10;
    if (best.sim >= 55 && cand.cat === bestWord.cat) w += 42;
    else if (best.sim < 40 && cand.cat === bestWord.cat) w -= 6;
    const tagMatch = cand.tags.filter((t) => bestWord.tags.includes(t)).length;
    w += (best.sim >= 45 ? tagMatch * 16 : -tagMatch * 3);
    if (persona === 'aggressive') w += Math.random() * 18;
    else if (persona === 'bluffer') w += Math.random() * 32;
    else w += Math.random() * 10;
    return { id: cand.id, w };
  });
  scored.sort((a, b) => b.w - a.w);
  const topK = scored.slice(0, Math.min(3, scored.length));
  return topK[Math.floor(Math.random() * topK.length)].id;
}

export function mountHiddenWord(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('hiddenword');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  let botTimer = null;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'reveal' | 'end'
    seatsCount: Math.max(2, Math.min(6, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 4)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 3,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 30,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, score }
    hasBots: false,
    round: 1,
    usedSecrets: [],
    secretId: null, // 호스트 전용 (play 중 스냅샷에 절대 싣지 않음!)
    turnIdx: 0,
    probes: [], // { seat, name, wordId, word, sim, bonus }
    bestSim: 0,
    hintLen: null,
    hintCho: null,
    catFilter: 'all', // 로컬 UI 전용
    lastReveal: null,
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, score: 0 };
  }
  function curPlayer() {
    return S.participants[S.turnIdx] || S.participants[0] || null;
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
      const cur = curPlayer();
      if (!cur || cur.isBot) return;
      const tried = S.probes.map((x) => x.wordId);
      const wid = chooseBotWord(tried, S.probes, 'cautious');
      toast(`${cur.name} 시간 초과 · 자동 탐색`, 1300);
      submitWord(cur.seat, wid);
    },
  });

  function paintTimerBar() {
    const host = root.querySelector('[data-tt]');
    if (!host) return;
    const snap = timer.snapshot();
    const total = snap.total || S.timerSec * 1000;
    const left = snap.running || snap.paused ? snap.left : total;
    const pct = Math.max(0, Math.min(100, (left / (total || 1)) * 100));
    const secEl = host.querySelector('[data-tt-sec]');
    if (secEl) secEl.textContent = String(secLeft(left));
    const fill = host.querySelector('[data-tt-fill]');
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    host.classList.toggle('danger', (snap.running || snap.paused) && left <= 5000);
  }

  function syncTimer() {
    if (dead || S.phase !== 'play' || !S.timerSec || modalPaused) { timer.stop(); return; }
    const cur = curPlayer();
    if (!cur || cur.isBot) { timer.stop(); return; }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'play') timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    if (isOnline && room && room.meta) {
      const seatsObj = room.meta.seats || {};
      const maxS = Math.max(2, Math.min(6, Number(netSet.seats || room.meta.maxSeats) || 4));
      const out = [];
      for (let i = 0; i < maxS; i += 1) {
        const seat = SEAT_ORDER[i];
        const info = seatsObj[seat];
        if (info && info.pid) out.push({ seat, pid: info.pid, name: info.name || seat, isBot: false, score: 0 });
        else if (S.fillAi) out.push({ seat, pid: null, name: BOT_NAMES[i] || `AI ${seat}`, isBot: true, score: 0 });
      }
      if (out.length < 2) {
        out.push({ seat: 'B', pid: null, name: BOT_NAMES[1], isBot: true, score: 0 });
      }
      return out;
    }
    const meName = (saved.players && saved.players.me) || '나';
    const out = [{ seat: 'A', pid: null, name: meName, isBot: false, score: 0 }];
    for (let i = 1; i < S.seatsCount; i += 1) {
      out.push({ seat: SEAT_ORDER[i], pid: null, name: BOT_NAMES[i] || `AI ${i}`, isBot: true, score: 0 });
    }
    return out;
  }

  function startMatch() {
    clearTimeout(botTimer);
    resetOnlineRecord(S);
    S.recorded = false;
    S.participants = buildParticipants();
    S.hasBots = S.participants.some((p) => p.isBot);
    S.round = 1;
    S.usedSecrets = [];
    S.winner = null;
    S.winners = [];
    S.lastReveal = null;
    beginRound();
  }

  function beginRound() {
    clearTimeout(botTimer);
    const pool = WORD_BANK.filter((w) => !S.usedSecrets.includes(w.id));
    const pick = (pool.length ? pool : WORD_BANK)[Math.floor(Math.random() * (pool.length || WORD_BANK.length))];
    S.secretId = pick.id;
    S.usedSecrets.push(pick.id);
    S.phase = 'play';
    S.turnIdx = (S.round - 1) % S.participants.length;
    S.probes = [];
    S.bestSim = 0;
    S.hintLen = null;
    S.hintCho = null;
    S.lastReveal = null;
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleBotIfNeeded();
  }

  function scheduleBotIfNeeded() {
    clearTimeout(botTimer);
    if (dead || S.phase !== 'play' || (isOnline && !isHost)) return;
    const cur = curPlayer();
    if (!cur || !cur.isBot) return;
    botTimer = setTimeout(() => {
      if (dead || S.phase !== 'play') return;
      const tried = S.probes.map((x) => x.wordId);
      const wid = chooseBotWord(tried, S.probes, S.persona);
      submitWord(cur.seat, wid);
    }, isOnline ? 350 : 480);
  }

  function submitWord(seat, wordId) {
    const wid = Number(wordId);
    if (dead || S.phase !== 'play' || !WORD_BANK[wid]) return false;
    const cur = curPlayer();
    if (!cur || cur.seat !== seat) return false;
    if (S.probes.some((x) => x.wordId === wid)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      sfx.place();
      sendAction({ t: 'probe', wordId: wid, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    const sim = wordSimilarity(wid, S.secretId);
    const wordObj = WORD_BANK[wid];
    let bonus = 0;
    if (sim === 100) {
      bonus = 5;
      cur.score += 5;
    } else if (sim > S.bestSim) {
      S.bestSim = sim;
      bonus = 1;
      cur.score += 1;
    }

    S.probes.push({
      seat: cur.seat,
      name: cur.name,
      wordId: wid,
      word: wordObj.w,
      sim,
      bonus,
    });

    const secObj = WORD_BANK[S.secretId];
    if (S.probes.length >= 3) S.hintLen = secObj.w.length;
    if (S.probes.length >= 6) S.hintCho = secObj.cho;

    if (sim === 100) {
      finishRound(`🎯 ${cur.name} 님이 정답 [${secObj.w}]을(를) 적중! (+5점)`, cur.seat);
      return true;
    }
    if (S.probes.length >= MAX_PROBES) {
      const topProbe = S.probes.slice().sort((a, b) => b.sim - a.sim)[0];
      const topPlayer = topProbe ? pOf(topProbe.seat) : null;
      if (topPlayer) topPlayer.score += 3;
      finishRound(`⏱️ ${MAX_PROBES}회 탐색 종료 · 정답은 [${secObj.w}]! 최고 근접 ${topProbe.name}(${topProbe.sim}%) +3점`, topProbe ? topProbe.seat : null);
      return true;
    }

    if (bonus > 0) sfx.point();
    else sfx.place();

    S.turnIdx = (S.turnIdx + 1) % S.participants.length;
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
    scheduleBotIfNeeded();
    return true;
  }

  function finishRound(headline, roundWinnerSeat) {
    clearTimeout(botTimer);
    timer.stop();
    const secObj = WORD_BANK[S.secretId] || WORD_BANK[0];
    S.lastReveal = {
      round: S.round,
      secretWord: secObj.w,
      secretCat: (CATS.find((c) => c.id === secObj.cat) || { label: '' }).label,
      headline,
      roundWinnerSeat,
    };

    if (S.round >= S.roundsTotal) {
      const top = Math.max(...S.participants.map((p) => p.score));
      S.winners = S.participants.filter((p) => p.score === top).map((p) => p.seat);
      S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
      S.phase = 'end';
      recordEnd();
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
      sfx.point();
    }
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    if (isOnline) {
      if (isHost) {
        finishMultiOnlineMatch({
          room,
          gameId: 'hiddenword',
          winner: S.winner,
          participants: S.participants,
          hasBots: S.hasBots,
          extra: { rounds: S.roundsTotal, winners: S.winners },
        });
      }
      return;
    }
    const me = pOf('A');
    const others = S.participants.filter((p) => p.seat !== 'A');
    const bestOther = Math.max(...others.map((p) => p.score));
    const myWin = S.winners.includes('A');
    addMatch({
      gameId: 'hiddenword',
      mode: 'ai',
      winner: myWin && S.winners.length > 1 ? 'draw' : (myWin ? 'A' : 'B'),
      scoreA: me.score,
      scoreB: bestOther,
      names: { A: me.name, B: others.map((p) => p.name).join('·') },
      meta: { rounds: S.roundsTotal, seatCount: S.participants.length, persona: S.persona },
    });
  }

  function makeSnapshot() {
    return {
      gameId: 'hiddenword',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      turnIdx: S.turnIdx,
      probes: S.probes,
      bestSim: S.bestSim,
      hintLen: S.hintLen,
      hintCho: S.hintCho,
      lastReveal: S.phase === 'play' ? null : S.lastReveal,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'hiddenword' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'play';
    S.roundsTotal = snap.roundsTotal || 3;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.turnIdx = Number(snap.turnIdx) || 0;
    S.probes = Array.isArray(snap.probes) ? snap.probes : [];
    S.bestSim = Number(snap.bestSim) || 0;
    S.hintLen = snap.hintLen || null;
    S.hintCho = snap.hintCho || null;
    S.lastReveal = snap.lastReveal || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'play') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'hiddenword',
        winner: S.winner,
        mySeat,
        participants: S.participants,
        hasBots: S.hasBots,
        code: room.code,
        extra: { rounds: S.roundsTotal, winners: S.winners },
      });
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '히든 워드 연결 중', '호스트가 숨겨진 정답 단어를 봉인하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">HIDDEN WORD · 2~6P</div><h1>히든 워드</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SEMANTIC WORD DEDUCTION</span>
            <h2>유사도 단서로 숨은 단어를 먼저 찾아라</h2>
            <p>36개 단어 중 숨겨진 1개의 정답을 탐색합니다. 후보 단어를 고르면 정답과의 유사도(%)가 공개되며, 최고 유사도 갱신 시 +1점, 정답 적중 시 +5점을 얻습니다!</p>
          </div>
          <div class="rs-block"><div class="rs-label">참여 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block"><div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">바로 시작</button>
        </div>
      </div>`;
      return;
    }

    const isPlay = S.phase === 'play';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const cur = curPlayer();
    const myTurn = isPlay && cur && cur.seat === mySeat && !actSync.isLocked();
    const triedSet = new Set(S.probes.map((x) => x.wordId));
    const sortedProbes = S.probes.slice().sort((a, b) => b.sim - a.sim);
    const sortedPlayers = S.participants.slice().sort((a, b) => b.score - a.score);
    const rev = S.lastReveal;
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');
    const visibleWords = S.catFilter === 'all' ? WORD_BANK : WORD_BANK.filter((w) => w.cat === S.catFilter);

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">HIDDEN WORD · R${S.round}/${S.roundsTotal}</div><h1>히든 워드</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(myTurn
        ? { state: 'mine', label: '내 탐색 차례', detail: '단어 하나를 골라 정답과의 유사도(%)를 확인하세요' }
        : { state: 'wait', label: isRev ? '라운드 종료' : `${cur ? esc(cur.name) : ''} 탐색 중`, detail: isRev ? (rev ? rev.headline : '') : `탐색 ${S.probes.length}/${MAX_PROBES}회 · 최고 유사도 ${S.bestSim}%` })}

      ${isPlay && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">${S.probes.length}/${MAX_PROBES}</span>
      </div>` : ''}

      <div class="hw-status">
        <div class="hw-stat-cell"><span>탐색 횟수</span><b>${S.probes.length} / ${MAX_PROBES}</b></div>
        <div class="hw-stat-cell"><span>최고 유사도</span><b>${S.bestSim}%</b></div>
        <div class="hw-stat-cell"><span>개방 힌트</span><b>${S.hintCho ? `${S.hintLen}자 · ${S.hintCho}` : (S.hintLen ? `${S.hintLen}글자` : '3회 후 공개')}</b></div>
      </div>

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <p class="rc-note" style="margin:6px 0 0;text-align:center">정답 단어: <b style="color:var(--gold-hi)">${esc(rev.secretWord)}</b> (${esc(rev.secretCat)})</p>
      </div>` : ''}

      <div class="hw-clues">
        <div class="msy-log-h">공유 유사도 보드 (높은 순)</div>
        ${sortedProbes.length
          ? `<div class="hw-clue-list">${sortedProbes.slice(0, 6).map((pr) => {
              const tm = tempMeta(pr.sim);
              return `<div class="hw-clue-row ${tm.cls}">
                <span class="hw-cw"><b>${esc(pr.word)}</b><small>${esc(pr.name)}</small></span>
                <span class="hw-cbar"><i style="width:${pr.sim}%"></i></span>
                <em class="hw-csim">${tm.ico} ${pr.sim}%</em>
              </div>`;
            }).join('')}</div>`
          : `<p class="rc-note" style="margin:2px 0 0">아직 탐색한 단어가 없습니다. 첫 단어를 골라 단서를 열어보세요!</p>`}
      </div>

      ${isPlay ? `<div class="hw-picker">
        <div class="hw-cats">
          ${CATS.map((c) => `<button type="button" class="hw-cat-btn ${S.catFilter === c.id ? 'is-on' : ''}" data-cat="${c.id}">${esc(c.label)}</button>`).join('')}
        </div>
        <div class="hw-grid">
          ${visibleWords.map((w) => {
            const used = triedSet.has(w.id);
            const pr = used ? S.probes.find((x) => x.wordId === w.id) : null;
            return `<button type="button" class="hw-word-btn ${used ? 'is-used' : ''}" data-word="${w.id}" ${used || !myTurn ? 'disabled' : ''}>
              <span>${esc(w.w)}</span>
              ${pr ? `<small>${pr.sim}%</small>` : ''}
            </button>`;
          }).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sortedPlayers.map((p) => `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isPlay && cur && cur.seat === p.seat ? 'is-turn' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
          <div class="mn-p-top">
            <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
            <span class="soc-coin">⭐ ${p.score}점</span>
          </div>
          <div class="soc-p-sub">${isPlay && cur && cur.seat === p.seat ? '탐색 차례' : `누적 ${p.score}점`}</div>
        </div>`).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 최종 우승!` : `${esc(winNames)} 공동 1위`}</h2>
        <p class="rc-sub">${S.roundsTotal}라운드 종료 · 최다 ${pOf(S.winners[0]).score}점</p>
        <div class="rc-btns">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button>
                 <button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button>
               <button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>
               <button class="btn btn-ghost" data-act="back" type="button">로비</button>`}
        </div>
      </div>` : ''}
    </div>`;
    paintTimerBar();
  }

  function onClick(e) {
    if (dead) return;
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') { if (isOnline) backToRoom(ctx, room); else ctx.go('#/lobby'); return; }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('hiddenword'); return; }
      if (a === 'setup') { clearTimeout(botTimer); timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('hiddenword', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }
    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 4; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 3; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }
    const catBtn = e.target.closest('[data-cat]');
    if (catBtn) {
      sfx.tap();
      S.catFilter = catBtn.dataset.cat || 'all';
      paint();
      return;
    }
    const wBtn = e.target.closest('[data-word]');
    if (wBtn && S.phase === 'play') {
      submitWord(mySeat, Number(wBtn.dataset.word));
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'probe' && act.seat) ok = submitWord(act.seat, act.wordId);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      sendAction({ t: 'sync' });
      paint();
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      clearTimeout(botTimer);
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
