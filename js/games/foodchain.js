/* ==========================================================================
   games/foodchain.js — 먹이사슬 (FOOD CHAIN · 더 지니어스 S2 · 5~8인)
   · 시작 시 각 참가자에게 비밀 동물 정체(`priv/{seat}`)가 배정된다.
     🦁 사자(서열4) · 🐊 악어(서열3·강) · 🦅 독수리(서열3·하늘) · 🐍 뱀(서열2·독침 반격)
     🦌 사슴(초식·들판) · 🦆 청둥오리(초식·강) · 🐦 까마귀(청소부) · 🐭 생쥐(사자 동맹)
   · 매 라운드 4개 서식지(들판·강·하늘·숲) 중 1곳으로 동시 비밀 이동!
   · 같은 서식지에서 포식자는 하위 동물을 사냥(+3점), 뱀을 공격하면 독침 반격(-1❤️)!
   · 초식·특수 동물은 안전 생존(+2점) 및 고유 시너지(+3점)로 승점을 쌓는다.
   · AI 대전 / 온라인 5~8인 실시간 (`priv/{seat}` 역할 격리 + createActSync + flushPublish)
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [5, 6, 7, 8];
const ROUND_OPTS = [4, 5];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

export const HABITATS = [
  { id: 'field',  ico: '🌾', name: '들판', desc: '사슴·사자의 주 무대' },
  { id: 'river',  ico: '🌊', name: '강',   desc: '악어·청둥오리의 영역' },
  { id: 'sky',    ico: '☁️', name: '하늘', desc: '독수리·까마귀의 시야' },
  { id: 'forest', ico: '🌲', name: '숲',   desc: '뱀·생쥐의 은신처' },
];
const HAB_MAP = Object.fromEntries(HABITATS.map((h) => [h.id, h]));

export const ANIMALS = [
  { id: 'lion',   ico: '🦁', name: '사자',     tier: 4, kind: 'predator', home: 'field',  desc: '최상위 포식자 · 하위 동물 사냥(+3점), 생쥐와 공존' },
  { id: 'croc',   ico: '🐊', name: '악어',     tier: 3, kind: 'predator', home: 'river',  desc: '강 포식자 · 하위 사냥(+3점), 강에서 +1점 보너스' },
  { id: 'eagle',  ico: '🦅', name: '독수리',   tier: 3, kind: 'predator', home: 'sky',    desc: '하늘 포식자 · 하위 사냥(+3점), 하늘에서 +1점 보너스' },
  { id: 'snake',  ico: '🐍', name: '뱀',       tier: 2, kind: 'ambush',   home: 'forest', desc: '독침 매복 · 포식자에게 습격당하면 반격(+2점 · 상대 -1❤️)' },
  { id: 'deer',   ico: '🦌', name: '사슴',     tier: 1, kind: 'prey',     home: 'field',  desc: '초원 초식 · 포식자 없으면 +2점 (들판/초식 동행 +3점)' },
  { id: 'duck',   ico: '🦆', name: '청둥오리', tier: 1, kind: 'prey',     home: 'river',  desc: '강 초식 · 포식자 없으면 +2점 (강 안전 생존 +3점)' },
  { id: 'crow',   ico: '🐦', name: '까마귀',   tier: 1, kind: 'special',  home: 'sky',    desc: '청소부 · 같은 서식지에서 사냥 발생 시 안전 +3점!' },
  { id: 'mouse',  ico: '🐭', name: '생쥐',     tier: 1, kind: 'special',  home: 'forest', desc: '사자 동맹 · 사자와 같은 서식지(+3점), 타 포식자 회피' },
];
const ANIMAL_MAP = Object.fromEntries(ANIMALS.map((a) => [a.id, a]));

function assignRoles(count) {
  const pool = ANIMALS.slice(0, Math.min(count, ANIMALS.length));
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.map((a) => a.id);
}

function pickBotHabitat(roleId, persona) {
  const a = ANIMAL_MAP[roleId] || ANIMALS[4];
  const ids = HABITATS.map((h) => h.id);
  if (persona === 'cautious' && Math.random() < 0.62) return a.home;
  if (persona === 'aggressive' && a.kind === 'predator' && Math.random() < 0.55) {
    return ['field', 'river', 'forest'][Math.floor(Math.random() * 3)];
  }
  return ids[Math.floor(Math.random() * ids.length)];
}

export function mountFoodChain(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });
  const saved = loadState();
  const prefs = matchPrefs('foodchain');
  const netSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'setup' | 'wait' | 'move' | 'reveal' | 'end'
    seatsCount: Math.max(5, Math.min(8, Number(isOnline ? (netSet.seats || (room.meta && room.meta.maxSeats)) : prefs.seats) || 6)),
    roundsTotal: Number(isOnline ? netSet.rounds : prefs.rounds) || 4,
    fillAi: isOnline ? netSet.fillAi !== false : true,
    timerSec: Number(isOnline ? netSet.timer : prefs.timer) || 25,
    persona: saved.prefs.lastPersona || 'cautious',
    participants: [], // { seat, pid, name, isBot, score, lives }
    hasBots: false,
    round: 1,
    roles: {}, // 호스트 전용 비밀 동물 역할 (`priv/{seat}` 격리 · end 때만 공개!)
    moves: {}, // 호스트 전용 비밀 이동
    movedSeats: [],
    myPriv: null, // 게스트 전용 { gameId, roleId }
    lastReveal: null,
    revealedRoles: null, // end 때만 채움
    winner: null,
    winners: [],
    recorded: false,
  };

  function pOf(seat) {
    return S.participants.find((p) => p.seat === seat) || { seat, name: seat, isBot: false, score: 0, lives: 2 };
  }

  function pushPrivateRoles() {
    if (!isOnline || !isHost) return;
    for (const p of S.participants) {
      if (!p.isBot && p.seat !== 'A' && S.roles[p.seat]) {
        publishPrivate(p.seat, { gameId: 'foodchain', roleId: S.roles[p.seat] });
      }
    }
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'move' || (isOnline && !isHost)) return;
      S.participants.filter((p) => !p.isBot && !S.moves[p.seat]).forEach((p) => {
        const a = ANIMAL_MAP[S.roles[p.seat]] || ANIMALS[4];
        S.moves[p.seat] = a.home;
        if (!S.movedSeats.includes(p.seat)) S.movedSeats.push(p.seat);
      });
      toast('시간 초과 · 미선택 참가자 기본 서식지 이동', 1300);
      resolveRound();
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
    if (dead || S.phase !== 'move' || !S.timerSec || modalPaused || (isOnline && !isHost)) { timer.stop(); return; }
    timer.start(S.timerSec);
    paintTimerBar();
  }

  function onModalEvt(e) {
    modalPaused = !!(e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else if (S.phase === 'move') timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function buildParticipants() {
    const cnt = Math.max(5, Math.min(8, S.seatsCount));
    const seats = SEAT_ORDER.slice(0, cnt);
    if (isOnline) {
      const m = room.meta || {};
      const sm = m.seats || {};
      const list = [];
      let bots = false;
      for (let i = 0; i < seats.length; i += 1) {
        const st = seats[i];
        const info = sm[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const on = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (on) list.push({ seat: st, pid: info.pid, name: info.name || `플레이어 ${st}`, isBot: false, score: 0, lives: 2 });
        else if (S.fillAi) { bots = true; list.push({ seat: st, pid: '', name: BOT_NAMES[i] || `AI ${st}`, isBot: true, score: 0, lives: 2 }); }
      }
      while (list.length < 5) {
        bots = true;
        const st = SEAT_ORDER[list.length];
        list.push({ seat: st, pid: '', name: BOT_NAMES[list.length] || `AI ${st}`, isBot: true, score: 0, lives: 2 });
      }
      S.participants = list;
      S.hasBots = bots;
      return;
    }
    S.participants = seats.map((st, i) => ({
      seat: st,
      pid: '',
      name: i === 0 ? (saved.players.me || '나') : (BOT_NAMES[i] || `AI ${st}`),
      isBot: i > 0,
      score: 0,
      lives: 2,
    }));
    S.hasBots = true;
  }

  function startMatch() {
    timer.stop();
    if (isOnline && isHost) actSync.clearRejectHost();
    resetOnlineRecord(S);
    S.recorded = false;
    buildParticipants();
    const roleIds = assignRoles(S.participants.length);
    S.roles = {};
    S.participants.forEach((p, idx) => { S.roles[p.seat] = roleIds[idx]; });
    S.round = 1;
    S.revealedRoles = null;
    S.winner = null;
    S.winners = [];
    S.lastReveal = null;
    pushPrivateRoles();
    beginRound();
  }

  function beginRound() {
    S.phase = 'move';
    S.moves = {};
    S.movedSeats = [];
    S.lastReveal = null;
    for (const p of S.participants) {
      if (p.isBot) {
        S.moves[p.seat] = pickBotHabitat(S.roles[p.seat], S.persona);
        S.movedSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish(makeSnapshot());
    syncTimer();
  }

  function submitMove(seat, habId) {
    if (dead || S.phase !== 'move' || !HAB_MAP[habId]) return false;
    const p = S.participants.find((x) => x.seat === seat);
    if (!p || p.isBot || S.moves[seat]) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.movedSeats = [...new Set([...S.movedSeats, mySeat])];
      sfx.place();
      sendAction({ t: 'move', hab: habId, seq: actSync.nextSeq() });
      paint();
      return true;
    }

    S.moves[seat] = habId;
    if (!S.movedSeats.includes(seat)) S.movedSeats.push(seat);
    sfx.place();

    if (S.participants.every((x) => !!S.moves[x.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish(makeSnapshot());
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    const byHab = { field: [], river: [], sky: [], forest: [] };
    for (const p of S.participants) {
      const h = S.moves[p.seat] || 'field';
      byHab[h].push({ p, role: ANIMAL_MAP[S.roles[p.seat]] || ANIMALS[4] });
    }

    const events = [];
    const deltas = {};
    S.participants.forEach((p) => { deltas[p.seat] = { pts: 0, note: '' }; });

    for (const h of HABITATS) {
      const grp = byHab[h.id];
      if (!grp.length) continue;
      const preds = grp.filter((x) => x.role.kind === 'predator').sort((a, b) => b.role.tier - a.role.tier);
      const snake = grp.find((x) => x.role.id === 'snake');
      const lionHere = grp.some((x) => x.role.id === 'lion');
      let huntHappened = false;

      if (preds.length) {
        const topPred = preds[0];
        // 사냥 대상: 포식자보다 서열 낮고 까마귀가 아닌 동물 (사자는 생쥐와 공존!)
        const preyTargets = grp.filter((x) => {
          if (x.p.seat === topPred.p.seat) return false;
          if (x.role.id === 'crow') return false;
          if (x.role.id === 'mouse' && topPred.role.id === 'lion') return false;
          return x.role.tier < topPred.role.tier;
        });

        if (snake && preyTargets.some((t) => t.p.seat === snake.p.seat) && preyTargets.length === 1) {
          // 뱀 독침 반격!
          topPred.p.lives = Math.max(0, topPred.p.lives - 1);
          deltas[topPred.p.seat].note = '🐍 독침 피격 (−1❤️)';
          deltas[snake.p.seat].pts += 2;
          deltas[snake.p.seat].note = '🐍 독침 반격 성공 (+2)';
          events.push(`${h.ico} ${h.name}: ${topPred.p.name}이(가) 매복에 당해 부상!`);
          huntHappened = true;
        } else if (preyTargets.length) {
          const victims = preyTargets.filter((t) => t.role.id !== 'snake');
          if (victims.length) {
            const v = victims[0];
            v.p.lives = Math.max(0, v.p.lives - 1);
            const homeBonus = topPred.role.home === h.id ? 1 : 0;
            deltas[topPred.p.seat].pts += 3 + homeBonus;
            deltas[topPred.p.seat].note = `사냥 성공 (+${3 + homeBonus})`;
            deltas[v.p.seat].note = '피습 부상 (−1❤️)';
            events.push(`${h.ico} ${h.name}: 포식자 습격 발생! (${v.p.name} 부상)`);
            huntHappened = true;
          }
        } else {
          const homeBonus = topPred.role.home === h.id ? 1 : 0;
          deltas[topPred.p.seat].pts += 1 + homeBonus;
          deltas[topPred.p.seat].note = `영역 순찰 (+${1 + homeBonus})`;
        }
      }

      // 초식·특수·나머지 생존 정산
      for (const x of grp) {
        if (deltas[x.p.seat].note) continue;
        if (x.role.id === 'crow') {
          const gain = huntHappened ? 3 : 1;
          deltas[x.p.seat].pts += gain;
          deltas[x.p.seat].note = huntHappened ? '청소부 보너스 (+3)' : '관찰 (+1)';
        } else if (x.role.id === 'mouse') {
          const gain = lionHere ? 3 : 2;
          deltas[x.p.seat].pts += gain;
          deltas[x.p.seat].note = lionHere ? '동맹 공존 (+3)' : '은신 생존 (+2)';
        } else if (x.role.kind === 'prey') {
          const gain = x.role.home === h.id ? 3 : 2;
          deltas[x.p.seat].pts += gain;
          deltas[x.p.seat].note = x.role.home === h.id ? '안식처 생존 (+3)' : '안전 생존 (+2)';
        } else {
          deltas[x.p.seat].pts += 1;
          deltas[x.p.seat].note = '생존 (+1)';
        }
      }
    }

    const habSummary = HABITATS.map((h) => ({
      id: h.id,
      ico: h.ico,
      name: h.name,
      visitors: byHab[h.id].map((x) => x.p.name),
    }));

    const details = S.participants.map((p) => {
      const d = deltas[p.seat];
      p.score += d.pts;
      return { seat: p.seat, name: p.name, hab: S.moves[p.seat], pts: d.pts, note: d.note, score: p.score, lives: p.lives };
    });

    const headline = events.length ? events[0] : '🌿 평화로운 라운드! 모든 동물이 무사히 생존했습니다.';
    if (events.length) sfx.point();
    else sfx.draw();

    S.lastReveal = { round: S.round, headline, events, habSummary, details };

    if (S.round >= S.roundsTotal) {
      // 생존 보너스(❤️당 +1점) 반영 후 최종 우승
      for (const p of S.participants) p.score += p.lives;
      const top = Math.max(...S.participants.map((p) => p.score));
      S.winners = S.participants.filter((p) => p.score === top).map((p) => p.seat);
      S.winner = S.winners.length === 1 ? S.winners[0] : 'draw';
      S.revealedRoles = { ...S.roles };
      S.phase = 'end';
      recordEnd();
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
    } else {
      S.phase = 'reveal';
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
          gameId: 'foodchain',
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
      gameId: 'foodchain',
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
      gameId: 'foodchain',
      phase: S.phase,
      roundsTotal: S.roundsTotal,
      round: S.round,
      participants: S.participants,
      hasBots: S.hasBots,
      movedSeats: S.movedSeats,
      lastReveal: S.phase === 'move' ? null : S.lastReveal,
      revealedRoles: S.phase === 'end' ? S.revealedRoles : null,
      winner: S.winner,
      winners: S.winners,
      timerSec: S.timerSec,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'foodchain' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    if (rejected) { sfx.error(); toast(rejected.reason || '판이 갱신되었습니다', 1800); }
    const wasEnd = S.phase === 'end';
    S.phase = snap.phase || 'move';
    S.roundsTotal = snap.roundsTotal || 4;
    S.round = snap.round || 1;
    S.participants = Array.isArray(snap.participants) ? snap.participants : [];
    S.hasBots = !!snap.hasBots;
    S.movedSeats = Array.isArray(snap.movedSeats) ? snap.movedSeats : [];
    S.lastReveal = snap.lastReveal || null;
    S.revealedRoles = snap.revealedRoles || null;
    S.winner = snap.winner || null;
    S.winners = Array.isArray(snap.winners) ? snap.winners : [];
    S.timerSec = snap.timerSec || 0;
    if (wasEnd && S.phase === 'move') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd && S.winners.length) {
      if (S.winners.includes(mySeat)) sfx.win();
      else sfx.lose();
      recordMultiOnlineMatchOnce(S, {
        gameId: 'foodchain',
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

  function myAnimal() {
    const rid = (!isOnline || isHost) ? S.roles[mySeat] : (S.myPriv && S.myPriv.roleId);
    return ANIMAL_MAP[rid] || null;
  }

  function paint() {
    if (dead) return;
    if (S.phase === 'wait') {
      renderConnecting(root, '먹이사슬 연결 중', '호스트가 비밀 동물 정체를 배정하고 있습니다');
      return;
    }
    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">FOOD CHAIN · 5~8P</div><h1>먹이사슬</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">SECRET ECOSYSTEM SURVIVAL</span>
            <h2>포식할 것인가, 독침을 숨기고 살아남을 것인가</h2>
            <p>사자·악어·독수리·뱀·사슴·청둥오리·까마귀·생쥐 중 비밀 정체를 받아 4개 서식지를 이동합니다. 서로의 정체를 추리해 사냥하거나 생존 보너스를 쟁취하세요!</p>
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

    const isMove = S.phase === 'move';
    const isRev = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const anim = myAnimal();
    const already = isMove && S.movedSeats.includes(mySeat);
    const canMove = isMove && !already && !actSync.isLocked();
    const rev = S.lastReveal;
    const sorted = S.participants.slice().sort((a, b) => b.score - a.score);
    const winNames = S.winners.map((st) => pOf(st).name).join(' · ');

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="${isOnline ? 'room' : 'back'}" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">FOOD CHAIN · R${S.round}/${S.roundsTotal}</div><h1>먹이사슬</h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner(isOnline, room && room.opponent)}
      ${isEnd ? '' : turnBannerHTML(canMove
        ? { state: 'mine', label: '서식지 이동', detail: '이번 라운드에 이동할 서식지 1곳을 비밀 선택하세요' }
        : { state: 'wait', label: isRev ? '서식지 정산' : '이동 확정', detail: isRev ? (rev ? rev.headline : '') : '다른 동물들의 이동을 기다리는 중…' })}

      ${isMove && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">R${S.round}</span>
      </div>` : ''}

      <div class="pb-jar">
        <div class="pb-jar-ico">${anim ? anim.ico : '🐾'}</div>
        <div class="pb-jar-info">
          <span>내 비밀 동물 정체 (서열 ${anim ? anim.tier : '?'})</span>
          <b>${anim ? esc(anim.name) : '배정 중…'}</b>
          <small>${anim ? esc(anim.desc) : ''}</small>
        </div>
      </div>

      ${canMove ? `<div class="gt-roles">
        ${HABITATS.map((h) => `<button type="button" class="gt-role-btn" data-hab="${h.id}">
          <span class="gt-r-top"><i>${h.ico}</i><b>${esc(h.name)}</b></span>
          <small>${esc(h.desc)}${anim && anim.home === h.id ? ' · ★안식처' : ''}</small>
        </button>`).join('')}
      </div>` : ''}

      ${(isRev || isEnd) && rev ? `<div class="sp-rev" style="margin-top:10px">
        <div class="sp-rev-h">${esc(rev.headline)}</div>
        <div class="fc-habs">
          ${rev.habSummary.map((hs) => `<div class="fc-hab-cell">
            <b>${hs.ico} ${esc(hs.name)}</b>
            <span>${hs.visitors.length ? hs.visitors.map(esc).join(', ') : '비어 있음'}</span>
          </div>`).join('')}
        </div>
      </div>` : ''}

      <div class="mn-grid" style="margin-top:10px">
        ${sorted.map((p) => {
          const done = isMove && S.movedSeats.includes(p.seat);
          const revAnim = isEnd && S.revealedRoles ? ANIMAL_MAP[S.revealedRoles[p.seat]] : null;
          return `<div class="mn-p ${p.seat === mySeat ? 'is-me' : ''} ${isEnd && S.winners.includes(p.seat) ? 'is-won' : ''}">
            <div class="mn-p-top">
              <span class="mn-p-name">${esc(p.name)}${p.isBot ? '<i class="qt-bot">AI</i>' : ''}</span>
              <span class="soc-coin">⭐ ${p.score}</span>
            </div>
            <div class="soc-p-sub">${revAnim ? `${revAnim.ico} ${esc(revAnim.name)} · ❤️${p.lives}` : (isMove ? (done ? '이동 확정 ✓' : '탐색 중…') : `생명 ❤️${p.lives}`)}</div>
          </div>`;
        }).join('')}
      </div>

      ${isRev && (!isOnline || isHost) ? `<button class="btn btn-gold btn-block btn-lg" style="margin-top:10px" data-act="next" type="button">다음 라운드 (${S.round + 1}/${S.roundsTotal})</button>` : ''}
      ${isRev && isOnline && !isHost ? `<p class="rc-note" style="text-align:center;margin-top:10px">호스트가 다음 라운드를 시작하길 기다리는 중…</p>` : ''}

      ${isEnd ? `<div class="result-card qt-res" style="margin-top:10px">
        <div class="rc-kicker">${S.winners.includes(mySeat) ? 'VICTORY' : 'FINISH'}</div>
        <h2 class="rc-title">${S.winners.length === 1 ? `${esc(winNames)} 생태계 정점!` : `${esc(winNames)} 공동 1위`}</h2>
        <p class="rc-sub">${S.roundsTotal}라운드 종료 (남은 ❤️ 생명 보너스 포함) · 최다 ${pOf(S.winners[0]).score}점</p>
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
      if (a === 'rules') { openRules('foodchain'); return; }
      if (a === 'setup') { timer.stop(); S.phase = 'setup'; paint(); return; }
      if (a === 'next' && S.phase === 'reveal' && (!isOnline || isHost)) { S.round += 1; beginRound(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('foodchain', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }
    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 6; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 4; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      return;
    }
    const hb = e.target.closest('[data-hab]');
    if (hb && S.phase === 'move') {
      submitMove(mySeat, hb.dataset.hab);
    }
  }
  root.addEventListener('click', onClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushPrivateRoles(); flushPublish(makeSnapshot()); return; }
        let ok = false;
        if (act.t === 'move' && act.seat) ok = submitMove(act.seat, act.hab);
        else if (act.t === 'rematch' && S.phase === 'end') { startMatch(); ok = true; }
        if (!ok && act.seq) flushPublish(makeSnapshot());
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'foodchain' || dead) return;
        S.myPriv = priv;
        paint();
      }));
      sendAction({ t: 'sync' });
      paint();
    }
  } else {
    paint();
  }

  return {
    destroy() {
      dead = true;
      timer.destroy();
      window.removeEventListener('ma:modal', onModalEvt);
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { if (typeof fn === 'function') fn(); } catch { /* noop */ } });
    },
  };
}
