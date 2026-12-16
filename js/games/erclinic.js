/* ==========================================================================
   games/erclinic.js — 응급실 5분 대기조 (ER 5-MIN TRIAGE · 1~2인)
   · 60분 교대(5분 × 12틱) · 진료실(베드) 3개 · 턴제 우선순위 스케줄링 전략 게임
   · 환자 3유형:
     ① 일반(중증도 1~3, 처치 5~15분, 완료 +중증도×10)
     ② 검사 대기(초진 5분 → 베드 반환 & 검사실 2틱 → 결과 들고 대기열 복귀 → 최종 10분, 완료 +중증도×10+10)
     ③ 돌발 응급(골든타임 내 배정 +30 + 처치 완료 +20 / 놓치면 -40 & ER 생명력 -1, 생명력 3 소진 시 조기 종료)
   · 모드: 1인 기록 도전(난이도별 신기록) · AI 대전(동일 seed · bot.js 계층) · 온라인 1:1(동일 seed 점수 대결)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons } from '../core/ui.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { BOT_LEVELS, botLevelById, botPick, seededRng } from '../core/bot.js';
import { openRules } from '../views/lobby.js';
import { submitGameRecord, formatRecordValue, localBest } from '../core/records.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const TOTAL_TICKS = 12;
const TICK_MIN = 5;
const BED_COUNT = 3;
const MAX_HP = 3;

const DIFFS = [
  {
    id: 'intern',
    label: '인턴',
    icon: '🌱',
    desc: '유입 적음 · 골든타임 15분 · 대기 8',
    maxQueue: 8,
    goldenTicks: 3,
    initCount: 2,
    arrivalsMin: 1,
    arrivalsMax: 2,
    extraChance: 0.28,
    labChance: 0.24,
    emergTicks: [4, 9],
    emergExtraChance: 0.12,
    soloGoal: 140,
  },
  {
    id: 'specialist',
    label: '전문의',
    icon: '⚔️',
    desc: '기본 밸런스 · 골든타임 10분 · 대기 6',
    maxQueue: 6,
    goldenTicks: 2,
    initCount: 3,
    arrivalsMin: 1,
    arrivalsMax: 2,
    extraChance: 0.52,
    labChance: 0.30,
    emergTicks: [3, 7, 10],
    emergExtraChance: 0.18,
    soloGoal: 180,
  },
  {
    id: 'chief',
    label: '응급실장',
    icon: '🔥',
    desc: '유입 많음 · 검사 잦음 · 대기 5',
    maxQueue: 5,
    goldenTicks: 2,
    initCount: 3,
    arrivalsMin: 2,
    arrivalsMax: 3,
    extraChance: 0.45,
    labChance: 0.40,
    emergTicks: [2, 5, 8, 10],
    emergExtraChance: 0.22,
    soloGoal: 220,
  },
];

const SYMPTOMS_NORMAL = {
  1: ['경미한 찰과상', '발목 염좌', '감기 고열', '손가락 열상'],
  2: ['급성 복통', '심한 어지럼증', '알레르기 발진', '탈수 증상'],
  3: ['흉통 의심', '고열·오한', '호흡 곤란', '심한 두통'],
};
const SYMPTOMS_LAB = ['혈액검사 필요', 'CT 판독 대기', '심전도 정밀', 'X-ray 확인'];
const SYMPTOMS_EMERG = ['급성 쇼크', '중증 외상', '심정지 전조', '과다 출혈'];

const SEV_META = {
  1: { label: '경증', stars: '★1', cls: 'sev-1' },
  2: { label: '중등', stars: '★2', cls: 'sev-2' },
  3: { label: '중증', stars: '★3', cls: 'sev-3' },
};

function diffById(id) {
  return DIFFS.find((d) => d.id === id) || DIFFS[1];
}

function formatClock(tick) {
  const mins = tick * TICK_MIN;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function pickFrom(arr, rng) {
  return arr[Math.floor(rng() * arr.length)];
}

/**
 * seed + diff 기반 결정론적 환자 도착 스케줄 생성 (1인·AI·온라인 동일 흐름 보장)
 * 반환: schedule[tick] = 해당 틱 시작 시 유입되는 환자 템플릿 배열 (tick 0..11)
 */
function buildSchedule(seed, diffId) {
  const cfg = diffById(diffId);
  const rng = seededRng(`${seed}:${cfg.id}:erclinic`);
  const schedule = Array.from({ length: TOTAL_TICKS }, () => []);
  let seq = 1;

  const makeNormal = (tick) => {
    const r = rng();
    const sev = r < 0.34 ? 1 : (r < 0.72 ? 2 : 3);
    const durTicks = sev === 1 ? 1 : (sev === 2 ? (rng() < 0.55 ? 2 : 1) : (rng() < 0.55 ? 3 : 2));
    return {
      id: `p${seq++}`,
      type: 'normal',
      sev,
      durTicks,
      symptom: pickFrom(SYMPTOMS_NORMAL[sev], rng),
      points: sev * 10,
      arrivedTick: tick,
    };
  };

  const makeLab = (tick) => {
    const sev = rng() < 0.5 ? 2 : 3;
    return {
      id: `p${seq++}`,
      type: 'lab',
      stage: 'init', // 'init' (초진 1틱) → lab 2틱 → 'final' (최종 2틱)
      sev,
      durTicks: 1,
      finalTicks: 2,
      symptom: pickFrom(SYMPTOMS_LAB, rng),
      points: sev * 10 + 10,
      arrivedTick: tick,
    };
  };

  const makeEmergency = (tick) => ({
    id: `p${seq++}`,
    type: 'emergency',
    sev: 3,
    durTicks: 2,
    goldenTicks: cfg.goldenTicks,
    goldenLeft: cfg.goldenTicks,
    symptom: pickFrom(SYMPTOMS_EMERG, rng),
    points: 20, // 배정 즉시 골든타임 +30, 처치 완료 +20
    arrivedTick: tick,
  });

  // 초기 대기자 (tick 0)
  for (let i = 0; i < cfg.initCount; i += 1) {
    const useLab = i === 1 && rng() < cfg.labChance + 0.2;
    schedule[0].push(useLab ? makeLab(0) : makeNormal(0));
  }

  // 틱 1..11 유입
  const emergSet = new Set(cfg.emergTicks);
  for (let t = 1; t < TOTAL_TICKS; t += 1) {
    const baseCount = cfg.arrivalsMin + (rng() < cfg.extraChance ? 1 : 0);
    const count = Math.min(cfg.arrivalsMax, baseCount);
    for (let i = 0; i < count; i += 1) {
      // 후반(tick >= 9)에는 검사 복귀 시간이 부족하므로 일반 환자 비중 증가
      const canLab = t <= TOTAL_TICKS - 4;
      if (canLab && rng() < cfg.labChance) {
        schedule[t].push(makeLab(t));
      } else {
        schedule[t].push(makeNormal(t));
      }
    }
    if (emergSet.has(t) || (t >= 3 && t <= TOTAL_TICKS - 2 && !emergSet.has(t - 1) && rng() < cfg.emergExtraChance)) {
      schedule[t].push(makeEmergency(t));
    }
  }

  return schedule;
}

function clonePatient(p) {
  return { ...p, waitedTicks: p.waitedTicks || 0 };
}

/** 개별 응급실 상태 생성 (플레이어 / AI 각각 독립 운영) */
function createClinic(diffId, schedule) {
  const cfg = diffById(diffId);
  const clinic = {
    diff: cfg.id,
    maxQueue: cfg.maxQueue,
    tick: 0,
    score: 0,
    hp: MAX_HP,
    done: false,
    endedEarly: false,
    treated: 0,
    emergSaved: 0,
    emergMissed: 0,
    labCompleted: 0,
    overflowed: 0,
    beds: Array.from({ length: BED_COUNT }, (_, i) => ({
      idx: i,
      patient: null,
      remTicks: 0,
      lastFreedAt: -BED_COUNT + i, // 0번 베드부터 가장 오래 빈 상태
    })),
    queue: [],
    lab: [], // { patient, returnTick }
    lastEvents: [],
    emergencyAlert: null,
  };

  // tick 0 초기 환자 배치
  const initList = (schedule[0] || []).map(clonePatient);
  initList.forEach((p) => {
    if (clinic.queue.length < clinic.maxQueue) clinic.queue.push(p);
  });

  return clinic;
}

/** 가장 오래 빈 베드 찾기 */
function findOldestEmptyBed(clinic) {
  let best = null;
  for (let i = 0; i < clinic.beds.length; i += 1) {
    const b = clinic.beds[i];
    if (b.patient) continue;
    if (!best || b.lastFreedAt < best.lastFreedAt || (b.lastFreedAt === best.lastFreedAt && b.idx < best.idx)) {
      best = b;
    }
  }
  return best;
}

/** 대기열 idx 환자를 가장 오래 빈 베드에 배정 */
function assignPatient(clinic, queueIdx) {
  if (clinic.done) return { ok: false, reason: 'ended' };
  const bed = findOldestEmptyBed(clinic);
  if (!bed) return { ok: false, reason: 'full' };
  if (queueIdx < 0 || queueIdx >= clinic.queue.length) return { ok: false, reason: 'invalid' };

  const [p] = clinic.queue.splice(queueIdx, 1);
  bed.patient = p;
  bed.remTicks = p.type === 'lab' && p.stage === 'final' ? (p.finalTicks || 2) : (p.durTicks || 1);

  let bonus = 0;
  if (p.type === 'emergency') {
    bonus = 30;
    clinic.score += bonus;
    clinic.emergSaved += 1;
    clinic.emergencyAlert = null;
  }

  return { ok: true, bedIdx: bed.idx, patient: p, bonus };
}

/** 1틱(5분) 시간 진행 */
function advanceTick(clinic, schedule) {
  if (clinic.done) return { events: [], finished: true };

  const events = [];
  const nextTick = clinic.tick + 1;
  clinic.tick = nextTick;
  clinic.emergencyAlert = null;

  // 1) 베드 처치 진행
  for (let i = 0; i < clinic.beds.length; i += 1) {
    const b = clinic.beds[i];
    if (!b.patient) continue;
    b.remTicks -= 1;
    if (b.remTicks <= 0) {
      const p = b.patient;
      b.patient = null;
      b.remTicks = 0;
      b.lastFreedAt = nextTick;

      if (p.type === 'lab' && p.stage === 'init') {
        p.stage = 'final';
        p.durTicks = p.finalTicks || 2;
        clinic.lab.push({ patient: p, returnTick: nextTick + 2 });
        events.push({ kind: 'lab-out', text: `🧪 ${p.symptom} 초진 완료 → 검사실 이동 (베드 ${i + 1} 반환)` });
      } else {
        const pts = p.points || 10;
        clinic.score += pts;
        clinic.treated += 1;
        if (p.type === 'lab') clinic.labCompleted += 1;
        events.push({ kind: 'done', text: `✅ ${p.symptom} 처치 완료 (+${pts}점)` });
      }
    }
  }

  // 2) 대기열 환자 대기 시간 증가 & 돌발 응급 골든타임 감소
  const remainQueue = [];
  for (let i = 0; i < clinic.queue.length; i += 1) {
    const p = clinic.queue[i];
    p.waitedTicks = (p.waitedTicks || 0) + 1;
    if (p.type === 'emergency') {
      p.goldenLeft = (p.goldenLeft || 1) - 1;
      if (p.goldenLeft <= 0) {
        clinic.score -= 40;
        clinic.hp = Math.max(0, clinic.hp - 1);
        clinic.emergMissed += 1;
        events.push({ kind: 'emerg-miss', text: `🚨 ${p.symptom} 골든타임 초과! (-40점 · 생명력 -1)` });
        continue;
      }
    }
    remainQueue.push(p);
  }
  clinic.queue = remainQueue;

  // ER 생명력 0이면 조기 종료
  if (clinic.hp <= 0) {
    clinic.done = true;
    clinic.endedEarly = true;
    clinic.lastEvents = events;
    return { events, finished: true };
  }

  // 3) 60분(12틱) 종료 체크
  if (nextTick >= TOTAL_TICKS) {
    clinic.done = true;
    clinic.lastEvents = events;
    return { events, finished: true };
  }

  // 4) 검사실 결과 복귀
  const stillLab = [];
  for (let i = 0; i < clinic.lab.length; i += 1) {
    const item = clinic.lab[i];
    if (item.returnTick <= nextTick) {
      if (clinic.queue.length < clinic.maxQueue) {
        item.patient.waitedTicks = 0;
        clinic.queue.unshift(item.patient);
        events.push({ kind: 'lab-back', text: `🧪 ${item.patient.symptom} 결과 도착! 최종 10분 배정 필요` });
      } else {
        clinic.score -= 10;
        clinic.overflowed += 1;
        events.push({ kind: 'overflow', text: `⚠️ 대기실 포화로 검사 복귀 환자 이탈 (-10점)` });
      }
    } else {
      stillLab.push(item);
    }
  }
  clinic.lab = stillLab;

  // 5) 신규 환자 유입
  const arrivals = (schedule[nextTick] || []).map(clonePatient);
  for (let i = 0; i < arrivals.length; i += 1) {
    const p = arrivals[i];
    if (p.type === 'emergency') {
      // 돌발 응급은 대기실 정원이 찼더라도 최우선 난입 (기존 일반 말미 환자가 밀려나면 이탈 처리)
      if (clinic.queue.length >= clinic.maxQueue) {
        const dropIdx = clinic.queue.findIndex((q) => q.type !== 'emergency');
        if (dropIdx >= 0) {
          clinic.queue.splice(dropIdx, 1);
          clinic.score -= 10;
          clinic.overflowed += 1;
          events.push({ kind: 'overflow', text: `⚠️ 응급 난입으로 대기 환자 1명 이탈 (-10점)` });
        }
      }
      clinic.queue.unshift(p);
      clinic.emergencyAlert = `${p.symptom} (골든타임 ${p.goldenLeft * TICK_MIN}분!)`;
      events.push({ kind: 'emerg-in', text: `🚨 돌발 응급: ${p.symptom} 난입! (${p.goldenLeft * TICK_MIN}분 내 배정 시 +30)` });
    } else if (clinic.queue.length < clinic.maxQueue) {
      clinic.queue.push(p);
    } else {
      clinic.score -= 10;
      clinic.overflowed += 1;
      events.push({ kind: 'overflow', text: `⚠️ 대기실 만원(${clinic.maxQueue}명) — 신규 환자 이탈 (-10점)` });
    }
  }

  clinic.lastEvents = events;
  return { events, finished: false };
}

/**
 * AI 봇의 1틱 행동: 빈 베드가 있는 동안 후보 점수(긴급도·대기·골든타임)를 계산하고
 * 최종 선택은 js/core/bot.js의 botPick 난이도 계층에 맡긴다.
 */
function runAiTurn(clinic, schedule, { botLevel, persona, rng }) {
  if (clinic.done) return;
  const ticksLeft = TOTAL_TICKS - clinic.tick;

  while (findOldestEmptyBed(clinic) && clinic.queue.length > 0) {
    const candidates = clinic.queue.map((p, idx) => ({ p, idx }));

    // 신중형(cautious)이면서 검사 복귀가 다음 틱에 있고 현재 대기실이 여유 있으면 1베드 여유 고려
    const labReturningSoon = clinic.lab.some((l) => l.returnTick === clinic.tick + 1);
    const emptyCount = clinic.beds.filter((b) => !b.patient).length;
    if (persona === 'cautious' && emptyCount === 1 && labReturningSoon
      && clinic.queue.length <= clinic.maxQueue - 2
      && !clinic.queue.some((q) => q.type === 'emergency')) {
      candidates.push({ p: null, idx: -1, hold: true });
    }

    const picked = botPick(
      candidates,
      (cand) => {
        if (cand.hold) return 26;
        const { p } = cand;
        const dur = p.type === 'lab' && p.stage === 'final' ? (p.finalTicks || 2) : (p.durTicks || 1);
        const canFinish = dur <= ticksLeft;

        if (p.type === 'emergency') {
          const urgent = p.goldenLeft <= 1 ? 140 : 95;
          const bonus = canFinish ? 20 : 0;
          return urgent + bonus + (persona === 'cautious' ? 12 : 0);
        }
        if (p.type === 'lab' && p.stage === 'final') {
          if (!canFinish) return -15;
          return 52 + p.sev * 10 + (p.waitedTicks || 0) * 3 + (persona === 'aggressive' ? 8 : 0);
        }
        if (p.type === 'lab' && p.stage === 'init') {
          // 초진(1틱) + 검사(2틱) + 최종(2틱) = 5틱 이상 남아야 풀 완주 가능
          const fullWindow = ticksLeft >= 5;
          return (fullWindow ? 46 + p.sev * 6 : 8) + (persona === 'bluffer' ? 8 : 0);
        }
        // 일반 환자
        if (!canFinish) return -20 + p.sev;
        const rate = (p.points || 10) / Math.max(1, dur);
        const queuePressure = clinic.queue.length >= clinic.maxQueue - 1 ? 10 : 0;
        const personaBonus = persona === 'aggressive' ? p.sev * 4 : (persona === 'cautious' ? (3 - dur) * 4 : 0);
        return rate * 2.2 + p.sev * 6 + (p.waitedTicks || 0) * 3 + queuePressure + personaBonus;
      },
      { level: botLevel, persona, rng },
    );

    if (!picked || picked.hold) break;
    assignPatient(clinic, picked.idx);
  }

  advanceTick(clinic, schedule);
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountErClinic(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const oppSeat = mySeat === 'A' ? 'B' : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('erclinic');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  const unsubs = [];

  const S = {
    subMode: isOnline ? 'online' : (modeParam === 'solo' ? 'solo' : (prefs.subMode === 'solo' ? 'solo' : 'ai')),
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'play' | 'end'
    diff: diffById(isOnline ? (netSet.diff || 'specialist') : (prefs.diff || 'specialist')).id,
    persona: saved.prefs.lastPersona || 'cautious',
    botLevel: botLevelById(prefs.botLevel || saved.prefs.lastBotLevel).id,
    seed: 0,
    schedule: null,
    myClinic: null,
    aiClinic: null,
    aiRng: null,
    names: {
      A: isOnline ? ((room.meta && room.meta.hostName) || '호스트') : (saved.players.me || '나'),
      B: isOnline ? ((room.meta && room.meta.guestName) || '게스트') : 'AI',
    },
    // 온라인 양쪽 진행 현황
    netProg: {
      A: { tick: 0, score: 0, hp: MAX_HP, done: false, treated: 0, emergMissed: 0, endedEarly: false },
      B: { tick: 0, score: 0, hp: MAX_HP, done: false, treated: 0, emergMissed: 0, endedEarly: false },
    },
    recorded: false,
    remoteSnap: null,
  };

  function summaryOf(clinic) {
    return {
      tick: clinic.tick,
      score: clinic.score,
      hp: clinic.hp,
      done: clinic.done,
      treated: clinic.treated,
      emergMissed: clinic.emergMissed,
      endedEarly: clinic.endedEarly,
    };
  }

  function makeSnapshot() {
    return {
      gameId: 'erclinic',
      phase: S.phase,
      diff: S.diff,
      seed: S.seed,
      netProg: S.netProg,
      names: S.names,
      ...actSync.snapFields(),
    };
  }

  function pushSnap(immediate = false) {
    if (isOnline && isHost) {
      publishState(makeSnapshot());
      if (immediate) flushPublish();
    }
  }

  function startShift(seedVal) {
    const seed = seedVal || (Date.now() & 0x7fffffff);
    S.seed = seed;
    S.schedule = buildSchedule(seed, S.diff);
    S.myClinic = createClinic(S.diff, S.schedule);
    if (S.subMode === 'ai') {
      S.aiClinic = createClinic(S.diff, S.schedule);
      S.aiRng = seededRng(`${seed}:bot:${S.botLevel}:${S.persona}`);
    } else {
      S.aiClinic = null;
      S.aiRng = null;
    }
    S.recorded = false;
    S.phase = 'play';

    if (isOnline) {
      S.netProg = {
        A: summaryOf(S.myClinic),
        B: { tick: 0, score: 0, hp: MAX_HP, done: false, treated: 0, emergMissed: 0, endedEarly: false },
      };
      if (isHost) pushSnap(true);
    }
    sfx.deal();
    paint();
  }

  function decideWinner(progA, progB) {
    if (progA.score > progB.score) return 'A';
    if (progB.score > progA.score) return 'B';
    if (progA.hp !== progB.hp) return progA.hp > progB.hp ? 'A' : 'B';
    if (progA.treated !== progB.treated) return progA.treated > progB.treated ? 'A' : 'B';
    return 'draw';
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    const cfg = diffById(S.diff);

    if (isOnline) {
      if (isHost) {
        const winner = decideWinner(S.netProg.A, S.netProg.B);
        finishOnlineMatch({
          room,
          gameId: 'erclinic',
          winner,
          scoreA: S.netProg.A.score,
          scoreB: S.netProg.B.score,
          names: S.names,
          extra: { diff: S.diff, treatedA: S.netProg.A.treated, treatedB: S.netProg.B.treated },
        });
      }
      return;
    }

    const my = S.myClinic;
    if (S.subMode === 'solo') {
      const winner = !my.endedEarly && my.score >= cfg.soloGoal ? 'A' : 'B';
      addMatch({
        gameId: 'erclinic',
        mode: 'ai',
        winner,
        scoreA: my.score,
        scoreB: cfg.soloGoal,
        names: { A: S.names.A, B: `${cfg.label} 목표` },
        meta: { solo: true, diff: S.diff, treated: my.treated, emergSaved: my.emergSaved, hp: my.hp },
      });
    } else {
      const ai = S.aiClinic;
      const winner = decideWinner(summaryOf(my), summaryOf(ai));
      addMatch({
        gameId: 'erclinic',
        mode: 'ai',
        winner,
        scoreA: my.score,
        scoreB: ai.score,
        names: { A: S.names.A, B: `AI ${personaById(S.persona).name}` },
        meta: { diff: S.diff, botLevel: S.botLevel, persona: S.persona, treated: my.treated, hp: my.hp },
      });
    }

    if (my.score > 0) {
      const bucket = `diff_${S.diff}`;
      submitGameRecord({
        gameId: 'erclinic',
        bucket,
        value: my.score,
        tieVal: my.treated,
        sub: `${cfg.label} · 처치 ${my.treated}명`,
      }).then((r) => {
        if (r && r.isNewBest) {
          toast(`🏆 응급실 신기록! (${formatRecordValue('erclinic', my.score)})`, 2600);
        }
      }).catch(() => {});
    }
  }

  function syncOnlineProgress() {
    if (!isOnline || !S.myClinic) return;
    const sum = summaryOf(S.myClinic);
    S.netProg[mySeat] = sum;

    if (isHost) {
      if (S.netProg.A.done && S.netProg.B.done) {
        S.phase = 'end';
        const winner = decideWinner(S.netProg.A, S.netProg.B);
        if (winner === 'A') sfx.win();
        else if (winner === 'B') sfx.lose();
        else sfx.draw();
        recordEnd();
      }
      pushSnap(true);
    } else {
      sendAction({ t: 'progress', d: { prog: sum } }).catch(() => {});
    }
  }

  function handleAssign(idx) {
    if (S.phase !== 'play' || !S.myClinic || S.myClinic.done) return;
    const res = assignPatient(S.myClinic, idx);
    if (!res.ok) {
      if (res.reason === 'full') {
        sfx.error();
        toast('빈 진료실이 없습니다. [다음 5분]으로 처치를 진행하세요.', 1800);
      }
      return;
    }
    if (res.bonus > 0) {
      sfx.promote();
      toast(`🚑 골든타임 내 배정! +${res.bonus}점 (진료실 ${res.bedIdx + 1})`, 1800);
    } else {
      sfx.place();
    }
    paint();
  }

  function handleNextTick() {
    if (S.phase !== 'play' || !S.myClinic || S.myClinic.done) return;

    const { events, finished } = advanceTick(S.myClinic, S.schedule);

    // 피드백 효과음
    const hasMiss = events.some((e) => e.kind === 'emerg-miss');
    const hasEmergIn = events.some((e) => e.kind === 'emerg-in');
    const hasOverflow = events.some((e) => e.kind === 'overflow');
    const hasDone = events.some((e) => e.kind === 'done');
    const hasLabBack = events.some((e) => e.kind === 'lab-back');

    if (hasMiss) {
      sfx.error();
      toast('🚨 골든타임 초과! -40점 · ER 생명력 -1', 2200);
    } else if (hasEmergIn) {
      sfx.capture();
      toast(`🚨 돌발 응급 발생! ${S.myClinic.emergencyAlert || ''}`, 2200);
    } else if (hasOverflow) {
      sfx.error();
    } else if (hasDone) {
      sfx.point();
    } else if (hasLabBack) {
      sfx.flip();
      toast('🧪 검사 결과가 도착했습니다! 최종 처치를 배정하세요.', 1800);
    } else {
      sfx.tick();
    }

    // AI 대전: AI도 같은 틱 진행
    if (S.subMode === 'ai' && S.aiClinic && !S.aiClinic.done) {
      runAiTurn(S.aiClinic, S.schedule, {
        botLevel: S.botLevel,
        persona: S.persona,
        rng: S.aiRng,
      });
    }

    if (finished) {
      if (S.subMode === 'ai' && S.aiClinic) {
        // 플레이어가 조기 종료했더라도 AI는 끝까지 진행해 공정 비교
        while (!S.aiClinic.done) {
          runAiTurn(S.aiClinic, S.schedule, {
            botLevel: S.botLevel,
            persona: S.persona,
            rng: S.aiRng,
          });
        }
      }

      if (isOnline) {
        syncOnlineProgress();
      } else {
        S.phase = 'end';
        const cfg = diffById(S.diff);
        if (S.subMode === 'solo') {
          if (!S.myClinic.endedEarly && S.myClinic.score >= cfg.soloGoal) sfx.win();
          else sfx.lose();
        } else {
          const w = decideWinner(summaryOf(S.myClinic), summaryOf(S.aiClinic));
          if (w === 'A') sfx.win();
          else if (w === 'B') sfx.lose();
          else sfx.draw();
        }
        recordEnd();
      }
    } else if (isOnline) {
      syncOnlineProgress();
    }

    paint();
  }

  /* ---------- 렌더링 ---------- */
  function renderSetup() {
    const cfg = diffById(S.diff);
    const best = localBest('erclinic', `diff_${S.diff}`);
    const bestLabel = best ? formatRecordValue('erclinic', best.value) : '기록 없음';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>응급실 5분 대기조</b><span>ER 5-MIN TRIAGE · 60분 교대</span></div>
        <button class="ghead-back" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      <div class="setup">
        <div class="setup-head">
          <div class="setup-kicker">PRIORITY SCHEDULING · 1~2인</div>
          <h1>🏥 응급실 5분 대기조</h1>
          <p class="setup-sub">진료실 3개와 60분(12틱) 교대 안에 환자를 배정하세요. 검사 복귀와 돌발 응급 골든타임 관리가 승부처입니다.</p>
        </div>

        <div class="setup-box">
          <div class="setup-k">플레이 방식</div>
          <div class="seg seg-2">
            <button type="button" data-sub="solo" class="${S.subMode === 'solo' ? 'is-active gold' : ''}">🏥 1인 기록 도전</button>
            <button type="button" data-sub="ai" class="${S.subMode === 'ai' ? 'is-active gold' : ''}">🤖 AI 대전</button>
          </div>

          <div class="setup-k">교대 난이도 <span class="erc-best-chip">최고 ${esc(bestLabel)}</span></div>
          <div class="seg seg-3">
            ${DIFFS.map((d) => `<button type="button" data-diff="${d.id}" class="${S.diff === d.id ? 'is-active gold' : ''}">${d.icon} ${esc(d.label)}</button>`).join('')}
          </div>
          <div class="setup-note">${esc(cfg.icon)} <b>${esc(cfg.label)}</b> — ${esc(cfg.desc)} · 목표 ${cfg.soloGoal}점</div>

          ${S.subMode === 'ai' ? `
            <div class="setup-k">AI 성향</div>
            <div class="seg seg-3">
              ${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}
            </div>

            <div class="setup-k">AI 난이도</div>
            <div class="seg seg-3">
              ${BOT_LEVELS.map((l) => `<button type="button" data-botlevel="${l.id}" class="${S.botLevel === l.id ? 'is-active gold' : ''}">${l.icon} ${esc(l.label)}</button>`).join('')}
            </div>
          ` : ''}

          <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">교대 근무 시작</button>
        </div>
      </div>
    </div>`;
  }

  function renderPatientCard(p, idx, hasEmptyBed, disabled) {
    const sev = SEV_META[p.sev] || SEV_META[1];
    const isEmerg = p.type === 'emergency';
    const isLab = p.type === 'lab';
    const isFinal = isLab && p.stage === 'final';
    const durMin = (isFinal ? (p.finalTicks || 2) : (p.durTicks || 1)) * TICK_MIN;

    let typeBadge = `<span class="erc-tag ${sev.cls}">${sev.stars} ${sev.label}</span>`;
    let extraBadge = `<span class="erc-pts">+${p.points}점</span>`;
    let cardCls = 'erc-qcard';

    if (isEmerg) {
      cardCls += ' is-emerg';
      typeBadge = `<span class="erc-tag is-emerg">🚨 돌발 응급</span>`;
      extraBadge = `<span class="erc-golden">⏱ 골든 ${p.goldenLeft * TICK_MIN}분 · +30/+20</span>`;
    } else if (isFinal) {
      cardCls += ' is-lab-final';
      typeBadge = `<span class="erc-tag is-lab">🧪 결과 복귀 · ${sev.stars}</span>`;
      extraBadge = `<span class="erc-pts">최종 +${p.points}점</span>`;
    } else if (isLab) {
      cardCls += ' is-lab';
      typeBadge = `<span class="erc-tag is-lab">🧪 검사 대기 · ${sev.stars}</span>`;
      extraBadge = `<span class="erc-pts">초진→완료 +${p.points}점</span>`;
    }

    const canClick = hasEmptyBed && !disabled;
    const aria = `${p.symptom}, ${isEmerg ? `돌발 응급, 골든타임 ${p.goldenLeft * TICK_MIN}분` : `${sev.label}, 처치 ${durMin}분`}, 진료실 배정`;

    return `<button type="button" class="${cardCls}" data-idx="${idx}" data-patient="${esc(p.id)}" ${canClick ? '' : 'disabled'} aria-label="${esc(aria)}">
      <div class="erc-qtop">
        ${typeBadge}
        <span class="erc-dur">⏳ ${durMin}분</span>
      </div>
      <div class="erc-qmid">
        <b class="erc-sym">${esc(p.symptom)}</b>
        ${extraBadge}
      </div>
      <div class="erc-qfoot">
        <span>${hasEmptyBed ? '탭하여 빈 베드 배정' : '진료실 만실'}</span>
        ${p.waitedTicks > 0 ? `<span class="erc-wait">대기 ${p.waitedTicks * TICK_MIN}분</span>` : ''}
      </div>
    </button>`;
  }

  function renderBed(bed) {
    if (!bed.patient) {
      return `<div class="erc-bed is-empty">
        <div class="erc-bed-hd"><span>베드 ${bed.idx + 1}</span><span class="erc-bed-st">비어 있음</span></div>
        <div class="erc-bed-empty-body">대기 환자 탭으로 배정</div>
      </div>`;
    }
    const p = bed.patient;
    const isEmerg = p.type === 'emergency';
    const isLabInit = p.type === 'lab' && p.stage === 'init';
    const isLabFinal = p.type === 'lab' && p.stage === 'final';
    const badge = isEmerg ? '🚨 응급' : (isLabInit ? '🧪 초진' : (isLabFinal ? '🧪 최종' : `${(SEV_META[p.sev] || SEV_META[1]).stars}`));
    const remMin = bed.remTicks * TICK_MIN;
    return `<div class="erc-bed is-busy ${isEmerg ? 'is-emerg' : (p.type === 'lab' ? 'is-lab' : '')}">
      <div class="erc-bed-hd"><span>베드 ${bed.idx + 1}</span><span class="erc-bed-st">${badge}</span></div>
      <b class="erc-bed-name">${esc(p.symptom)}</b>
      <div class="erc-bed-rem">남은 ${remMin}분</div>
    </div>`;
  }

  function renderPlay() {
    const c = S.myClinic;
    if (!c) {
      renderConnecting(root, '응급실 연결 중', '호스트의 교대 시드를 받아오고 있습니다');
      return;
    }
    const cfg = diffById(S.diff);
    const hasEmptyBed = !!findOldestEmptyBed(c);
    const hpIcons = Array.from({ length: MAX_HP }, (_, i) => (i < c.hp ? '❤️' : '🖤')).join('');
    const myDoneWaitingOpp = isOnline && c.done && !(S.netProg.A.done && S.netProg.B.done);

    const oppProg = isOnline ? S.netProg[oppSeat] : (S.aiClinic ? summaryOf(S.aiClinic) : null);
    const oppName = isOnline ? S.names[oppSeat] : `AI ${personaById(S.persona).name}`;

    const rosterHtml = S.subMode === 'solo'
      ? `<div class="qt-roster">
          <div class="qt-p qt-a is-turn"><span class="qt-p-sym">🏥</span><span class="qt-p-name">${esc(S.names.A)}</span><span class="qt-p-sub">${c.score}점</span></div>
          <div class="qt-p qt-b"><span class="qt-p-sym">🎯</span><span class="qt-p-name">${esc(cfg.label)} 목표</span><span class="qt-p-sub">${cfg.soloGoal}점</span></div>
        </div>`
      : `<div class="qt-roster">
          <div class="qt-p qt-a is-turn"><span class="qt-p-sym">🏥</span><span class="qt-p-name">${esc(S.names[mySeat])}</span><span class="qt-p-sub">${c.score}점</span></div>
          <div class="qt-p qt-b"><span class="qt-p-sym">${isOnline ? '🩺' : '🤖'}</span><span class="qt-p-name">${esc(oppName)}</span><span class="qt-p-sub">${oppProg ? `${oppProg.score}점${oppProg.done ? ' · 완료' : ''}` : '0점'}</span></div>
        </div>`;

    const labHtml = c.lab.length
      ? `<div class="erc-lab-strip">
          <span class="erc-lab-k">🧪 검사실 (${c.lab.length})</span>
          <div class="erc-lab-list">
            ${c.lab.map((item) => {
              const rem = Math.max(1, item.returnTick - c.tick) * TICK_MIN;
              return `<span class="erc-lab-pill">${esc(item.patient.symptom)} · ${rem}분 후 복귀</span>`;
            }).join('')}
          </div>
        </div>`
      : '';

    const alertHtml = c.emergencyAlert
      ? `<div class="erc-alert" role="alert">🚨 <b>돌발 응급!</b> ${esc(c.emergencyAlert)}</div>`
      : '';

    const logHtml = c.lastEvents.length
      ? `<div class="erc-log">${c.lastEvents.slice(0, 3).map((e) => `<div class="erc-log-line is-${e.kind}">${esc(e.text)}</div>`).join('')}</div>`
      : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>응급실 5분 대기조</b><span>${esc(cfg.icon)} ${esc(cfg.label)} · ${formatClock(c.tick)} / 01:00</span></div>
        <button class="ghead-back" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${isOnline ? onlineBanner(room) : ''}
      ${rosterHtml}

      <div class="erc-hud">
        <div class="erc-hud-item"><span>교대 시간</span><b>${formatClock(c.tick)}</b><small>${c.tick}/${TOTAL_TICKS}틱</small></div>
        <div class="erc-hud-item"><span>ER 생명력</span><b aria-label="생명력 ${c.hp}/${MAX_HP}">${hpIcons}</b><small>${c.hp}/${MAX_HP}</small></div>
        <div class="erc-hud-item"><span>대기실</span><b>${c.queue.length}/${c.maxQueue}</b><small>처치 ${c.treated}명</small></div>
      </div>

      ${alertHtml}

      <div class="erc-sec-hd"><span>진료실 (베드 ${BED_COUNT})</span><span>빈 베드 ${c.beds.filter((b) => !b.patient).length}개</span></div>
      <div class="erc-beds">
        ${c.beds.map(renderBed).join('')}
      </div>

      ${labHtml}

      <div class="erc-sec-hd"><span>대기실 (${c.queue.length}/${c.maxQueue}명)</span><span>${hasEmptyBed ? '환자 탭 → 자동 배정' : '빈 베드 없음'}</span></div>
      <div class="erc-queue">
        ${c.queue.length
          ? c.queue.map((p, idx) => renderPatientCard(p, idx, hasEmptyBed, myDoneWaitingOpp)).join('')
          : '<div class="erc-empty-q">대기 중인 환자가 없습니다. [다음 5분]으로 교대를 진행하세요.</div>'}
      </div>

      ${logHtml}

      <div class="erc-actions">
        ${myDoneWaitingOpp
          ? `<button type="button" class="btn btn-block btn-lg" disabled>상대 교대 종료 대기 중… (${oppProg ? `${oppProg.tick}/${TOTAL_TICKS}틱` : ''})</button>`
          : `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="tick">⏱ 다음 5분 진행 (${formatClock(Math.min(TOTAL_TICKS, c.tick + 1))})</button>`}
      </div>
    </div>`;
  }

  function renderEnd() {
    const cfg = diffById(S.diff);
    const my = S.myClinic;
    let headline = '';
    let badge = '';
    let sub = '';

    if (S.subMode === 'solo') {
      const cleared = !my.endedEarly && my.score >= cfg.soloGoal;
      headline = my.endedEarly ? 'ER 조기 종료' : (cleared ? '교대 근무 성공!' : '교대 종료');
      badge = cleared ? 'VICTORY' : 'SHIFT END';
      sub = `최종 ${my.score}점 (목표 ${cfg.soloGoal}점 · 처치 ${my.treated}명)`;
    } else if (S.subMode === 'ai') {
      const w = decideWinner(summaryOf(my), summaryOf(S.aiClinic));
      headline = w === 'A' ? '승리!' : (w === 'B' ? 'AI 승리' : '무승부');
      badge = w === 'A' ? 'VICTORY' : (w === 'B' ? 'DEFEAT' : 'DRAW');
      sub = `${S.names.A} ${my.score}점 vs AI ${S.aiClinic.score}점`;
    } else {
      const w = decideWinner(S.netProg.A, S.netProg.B);
      const iWon = (w === 'A' && mySeat === 'A') || (w === 'B' && mySeat === 'B');
      headline = w === 'draw' ? '무승부!' : (iWon ? '승리!' : '패배');
      badge = w === 'draw' ? 'DRAW' : (iWon ? 'VICTORY' : 'DEFEAT');
      sub = `${S.names.A} ${S.netProg.A.score}점 vs ${S.names.B} ${S.netProg.B.score}점`;
    }

    const best = localBest('erclinic', `diff_${S.diff}`);

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>응급실 5분 대기조</b><span>${esc(cfg.icon)} ${esc(cfg.label)} · 결과</span></div>
        <button class="ghead-back" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${isOnline ? onlineBanner(room) : ''}

      <div class="result">
        <div class="result-badge">${badge}</div>
        <h2>${esc(headline)}</h2>
        <p class="result-sub">${esc(sub)}</p>

        <div class="erc-res-grid">
          <div class="erc-res-item"><span>내 점수</span><b>${my ? my.score : 0}점</b></div>
          <div class="erc-res-item"><span>처치 완료</span><b>${my ? my.treated : 0}명</b></div>
          <div class="erc-res-item"><span>응급 구조</span><b>${my ? my.emergSaved : 0}명</b></div>
          <div class="erc-res-item"><span>잔여 생명력</span><b>${my ? my.hp : 0}/${MAX_HP}</b></div>
          <div class="erc-res-item"><span>대기 이탈</span><b>${my ? my.overflowed : 0}명</b></div>
          <div class="erc-res-item"><span>최고 기록</span><b>${best ? formatRecordValue('erclinic', best.value) : '-'}</b></div>
        </div>

        <div class="result-actions">
          ${isOnline
            ? `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="toroom">대기실로 돌아가기</button>`
            : `<button type="button" class="btn btn-gold btn-block btn-lg" data-act="again">다시 근무하기</button>
               <button type="button" class="btn btn-block" data-act="setup">난이도·모드 변경</button>`}
        </div>
      </div>
    </div>`;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'setup') renderSetup();
    else if (S.phase === 'wait') renderConnecting(root, '응급실 연결 중', '호스트의 교대 시드를 받아오고 있습니다');
    else if (S.phase === 'play') renderPlay();
    else renderEnd();
  }

  /* ---------- 이벤트 위임 ---------- */
  function onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;

    const act = btn.dataset.act;
    if (act === 'back') {
      sfx.tap();
      if (isOnline) backToRoom(ctx, room);
      else ctx.go('#/lobby');
      return;
    }
    if (act === 'rules') {
      sfx.tap();
      openRules('erclinic');
      return;
    }
    if (act === 'toroom') {
      sfx.tap();
      backToRoom(ctx, room);
      return;
    }
    if (act === 'setup') {
      sfx.tap();
      S.phase = 'setup';
      paint();
      return;
    }
    if (act === 'again' || act === 'start') {
      sfx.tap();
      setMatchPrefs('erclinic', { diff: S.diff, subMode: S.subMode, botLevel: S.botLevel });
      startShift();
      return;
    }
    if (act === 'tick') {
      handleNextTick();
      return;
    }

    if (btn.dataset.sub) {
      sfx.tap();
      S.subMode = btn.dataset.sub === 'solo' ? 'solo' : 'ai';
      setMatchPrefs('erclinic', { subMode: S.subMode });
      paint();
      return;
    }
    if (btn.dataset.diff) {
      sfx.tap();
      S.diff = diffById(btn.dataset.diff).id;
      setMatchPrefs('erclinic', { diff: S.diff });
      paint();
      return;
    }
    if (btn.dataset.persona) {
      sfx.tap();
      S.persona = btn.dataset.persona;
      setPref('lastPersona', S.persona);
      paint();
      return;
    }
    if (btn.dataset.botlevel) {
      sfx.tap();
      S.botLevel = botLevelById(btn.dataset.botlevel).id;
      setPref('lastBotLevel', S.botLevel);
      setMatchPrefs('erclinic', { botLevel: S.botLevel });
      paint();
      return;
    }
    if (btn.dataset.idx != null) {
      handleAssign(Number(btn.dataset.idx));
    }
  }

  root.addEventListener('click', onClick);

  /* ---------- 온라인 동기화 ---------- */
  if (isOnline) {
    resetOnlineRecord(S);
    unsubs.push(watchRoomReturn(room, ctx, () => dead));

    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushSnap(true); return; }
        if (act.t === 'progress' && act.d && act.d.prog) {
          const p = act.d.prog;
          S.netProg.B = {
            tick: Number(p.tick) || 0,
            score: Number(p.score) || 0,
            hp: Number(p.hp) || 0,
            done: !!p.done,
            treated: Number(p.treated) || 0,
            emergMissed: Number(p.emergMissed) || 0,
            endedEarly: !!p.endedEarly,
          };
          if (S.netProg.A.done && S.netProg.B.done && S.phase !== 'end') {
            S.phase = 'end';
            const w = decideWinner(S.netProg.A, S.netProg.B);
            if (w === 'A') sfx.win();
            else if (w === 'B') sfx.lose();
            else sfx.draw();
            recordEnd();
          }
          pushSnap(true);
          paint();
        }
      }));
      startShift(Number(netSet.seed) || (Date.now() & 0x7fffffff));
    } else {
      renderConnecting(root, '응급실 연결 중', '호스트의 교대 시드를 받아오고 있습니다');
      unsubs.push(room.onSnapshot((snap) => {
        if (dead || !snap || snap.gameId !== 'erclinic') return;
        const { apply } = actSync.onSnapshot(snap);
        if (!apply && S.myClinic) return;
        S.remoteSnap = snap;
        S.diff = diffById(snap.diff).id;
        S.names = snap.names || S.names;
        if (snap.netProg) S.netProg = snap.netProg;

        if (!S.myClinic && snap.seed) {
          S.seed = snap.seed;
          S.schedule = buildSchedule(S.seed, S.diff);
          S.myClinic = createClinic(S.diff, S.schedule);
          S.phase = 'play';
        }

        if (snap.phase === 'end' && S.phase !== 'end') {
          S.phase = 'end';
          const w = decideWinner(S.netProg.A, S.netProg.B);
          if (w === 'B') sfx.win();
          else if (w === 'A') sfx.lose();
          else sfx.draw();
          recordOnlineMatchOnce(S, {
            gameId: 'erclinic',
            winner: w,
            scoreA: S.netProg.A.score,
            scoreB: S.netProg.B.score,
            names: S.names,
            code: room.code,
          });
        }
        paint();
      }));
      sendAction({ t: 'sync' });
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      root.removeEventListener('click', onClick);
      unsubs.forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
