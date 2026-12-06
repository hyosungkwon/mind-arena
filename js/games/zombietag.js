/* ==========================================================================
   games/zombietag.js — 좀비 게임 (ZOMBIE TAG · 더 지니어스 S1 · 5~8인)
   · 시작 시 1~2명의 🧟 숙주 좀비 + 나머지 🧑 인간(💉 치료제 1개 보유) 비밀 배정 (`priv/{seat}`)
   · 매 라운드 각자 접촉할 상대 1명 선택 (+ 인간은 💉 치료제 방어막 켜기 가능!)
   · 인간↔인간 접촉 = 각 +1점 / 좀비 접촉 = 인간 감염(치료제 방어 시 면역!) · 좀비 +2점
   · 최종 라운드 후 생존 인간이 있으면 인간 최다 점수 우승, 전원 감염 시 좀비 최다 점수 우승!
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, icons, turnBannerHTML } from '../core/ui.js';
import { createTurnTimer, secLeft } from '../core/turn-timer.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { SEAT_ORDER, settingsOf, publishState, flushPublish, publishPrivate, sendAction } from '../core/net.js';
import {
  finishMultiOnlineMatch, recordMultiOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const SEAT_COUNTS = [5, 6, 7, 8];
const ROUND_OPTIONS = [3, 4];
const TIMER_OPTIONS = [0, 20, 30, 45];
const BOT_NAMES = ['AI 알파', 'AI 베타', 'AI 감마', 'AI 델타', 'AI 엡실론', 'AI 제타', 'AI 에타', 'AI 세타'];

export function mountZombieTag(root, params, ctx) {
  const modeParam = params.get('mode') || 'ai';
  const room = modeParam === 'online' ? (ctx && ctx.room) : null;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const isSpec = !!(isOnline && room && room.isSpectator);
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const prefs = matchPrefs('zombietag');
  const roomSet = isOnline ? settingsOf(room.meta || {}) : {};

  let dead = false;
  let modalPaused = false;
  const unsubs = [];

  const S = {
    phase: isOnline ? 'wait' : 'setup', // 'wait' | 'setup' | 'touch' | 'reveal' | 'end'
    seatsCount: Math.max(5, Math.min(8, Number(isOnline ? roomSet.seats : prefs.seats) || 6)),
    roundsTotal: Number(isOnline ? roomSet.rounds : prefs.rounds) || 3,
    fillAi: isOnline ? roomSet.fillAi !== false : true,
    timerSec: Number(isOnline ? (roomSet.timer ?? 30) : (prefs.timer ?? 30)),
    persona: saved.prefs.lastPersona || 'cautious',

    participants: [], // public: { seat, pid, name, isBot, pts }
    hasBots: false,
    round: 1,
    roles: {}, // host secret: { seat: { isZombie, cured, cureLeft } }
    myPriv: null, // { isZombie, cureLeft, lastNote }
    finalRoles: null, // revealed only on 'end'
    actions: {}, // host secret: { seat: { target, useCure } }
    actionSeats: [],
    draftUseCure: false,
    zombieCountPublic: 1,
    lastResult: null,
    feed: [],
    winner: null,
    winFaction: '',
  };

  function canActNow() {
    if (dead || isSpec || S.phase !== 'touch') return false;
    if (isOnline && !isHost && actSync.isLocked()) return false;
    return !!S.participants.find((p) => p.seat === mySeat) && !S.actionSeats.includes(mySeat);
  }

  const timer = createTurnTimer({
    onTick: () => paintTimerBar(),
    onTimeout: () => {
      if (dead || S.phase !== 'touch') return;
      if (isOnline && !isHost) return;
      for (const p of S.participants) {
        if (!S.actions[p.seat]) {
          const others = S.participants.filter((x) => x.seat !== p.seat);
          S.actions[p.seat] = { target: others[0].seat, useCure: false };
          if (!S.actionSeats.includes(p.seat)) S.actionSeats.push(p.seat);
        }
      }
      toast('시간 초과 — 미선택 좌석 자동 접촉', 1600);
      resolveRound();
    },
  });

  function onModalEvt(e) {
    modalPaused = !!(e && e.detail && e.detail.open);
    if (modalPaused) timer.pause();
    else timer.resume();
  }
  window.addEventListener('ma:modal', onModalEvt);

  function paintTimerBar() {
    if (dead) return;
    const el = root.querySelector('[data-tt-sec]');
    const fill = root.querySelector('[data-tt-fill]');
    if (!el || !fill) return;
    const snap = timer.snapshot();
    const totalMs = snap.total || S.timerSec * 1000;
    const left = (snap.running || snap.paused) ? snap.left : totalMs;
    const pct = totalMs ? Math.max(0, Math.min(100, (left / totalMs) * 100)) : 0;
    el.textContent = String(secLeft(left));
    fill.style.width = `${pct}%`;
  }

  function syncTurnTimer() {
    if (dead || S.phase !== 'touch' || !S.timerSec || (isOnline && !isHost)) {
      timer.stop();
      return;
    }
    timer.stop();
    timer.start(S.timerSec);
    if (modalPaused) timer.pause();
  }

  function buildParticipants() {
    const cnt = Math.max(5, Math.min(8, Number(S.seatsCount) || 6));
    const seats = SEAT_ORDER.slice(0, cnt);
    if (isOnline) {
      const m = room.meta || {};
      const seatsMap = m.seats || {};
      const list = [];
      let bots = false;
      for (let i = 0; i < seats.length; i += 1) {
        const st = seats[i];
        const info = seatsMap[st]
          || (st === 'A' ? { pid: m.hostPid, name: m.hostName } : null)
          || (st === 'B' && m.guestPid ? { pid: m.guestPid, name: m.guestName } : null);
        const onlineHere = info && info.pid && (st === 'A' || (room.peers && room.peers[st] && room.peers[st].online));
        if (onlineHere) {
          list.push({ seat: st, pid: info.pid, name: info.name || st, isBot: false, pts: 0 });
        } else if (S.fillAi) {
          bots = true;
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i] || `AI ${st}`, isBot: true, pts: 0 });
        }
      }
      if (list.length < 5) {
        for (let i = list.length; i < 5; i += 1) {
          bots = true;
          const st = seats[i];
          list.push({ seat: st, pid: `bot_${st}`, name: BOT_NAMES[i], isBot: true, pts: 0 });
        }
      }
      S.hasBots = bots;
      return list;
    }
    S.hasBots = true;
    return seats.map((st, idx) => ({
      seat: st,
      pid: idx === 0 ? 'local_A' : `bot_${st}`,
      name: idx === 0 ? (saved.players.me || '나') : (idx === 1 ? `AI ${personaById(S.persona).name}` : BOT_NAMES[idx]),
      isBot: idx !== 0,
      pts: 0,
    }));
  }

  function pushPrivateRoles() {
    if (!isHost) return;
    S.myPriv = S.roles[mySeat] ? { ...S.roles[mySeat] } : null;
    if (!isOnline) return;
    for (const p of S.participants) {
      if (!p.isBot && S.roles[p.seat]) {
        publishPrivate(p.seat, { gameId: 'zombietag', ...S.roles[p.seat] });
      }
    }
  }

  function startMatch() {
    S.participants = buildParticipants();
    S.round = 1;
    S.roles = {};
    const zCount = S.participants.length >= 7 ? 2 : 1;
    const pool = S.participants.map((p) => p.seat);
    const zSet = new Set();
    while (zSet.size < zCount) {
      zSet.add(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    for (const p of S.participants) {
      const isZ = zSet.has(p.seat);
      S.roles[p.seat] = { isZombie: isZ, cureLeft: isZ ? 0 : 1, lastNote: isZ ? '당신은 최초 숙주 좀비입니다! 인간과 접촉해 감염시키세요.' : '당신은 인간입니다. 치료제 1개를 잘 활용해 생존하세요!' };
    }
    S.zombieCountPublic = zCount;
    S.finalRoles = null;
    S.lastResult = null;
    S.winner = null;
    S.winFaction = '';
    S.feed = [`좀비 게임 시작! 초기 숙주 좀비 ${zCount}명 잠복 · ${S.roundsTotal}라운드 생존전`];
    actSync.clearRejectHost();
    resetOnlineRecord(S);
    pushPrivateRoles();
    startTouchRound();
  }

  function startTouchRound() {
    S.phase = 'touch';
    S.actions = {};
    S.actionSeats = [];
    S.draftUseCure = false;
    for (const p of S.participants) {
      if (p.isBot) {
        const others = S.participants.filter((x) => x.seat !== p.seat);
        const role = S.roles[p.seat];
        const target = others[Math.floor(Math.random() * others.length)].seat;
        const useCure = !role.isZombie && role.cureLeft > 0 && Math.random() < (S.round >= 2 ? 0.5 : 0.25);
        S.actions[p.seat] = { target, useCure };
        S.actionSeats.push(p.seat);
      }
    }
    sfx.deal();
    paint();
    if (isOnline && isHost) flushPublish();
    syncTurnTimer();
  }

  function submitAction(seat, targetSeat, useCure) {
    if (dead || S.phase !== 'touch') return false;
    if (!S.participants.find((p) => p.seat === seat) || S.actions[seat]) return false;
    if (targetSeat === seat || !S.participants.find((p) => p.seat === targetSeat)) return false;

    if (isOnline && !isHost) {
      if (seat !== mySeat || actSync.isLocked()) return false;
      S.actionSeats = [...S.actionSeats, mySeat];
      const seq = actSync.nextSeq();
      sfx.chip();
      sendAction({ t: 'touch', target: targetSeat, useCure: !!useCure, seq });
      paint();
      return true;
    }

    const r = S.roles[seat];
    const cleanCure = !!useCure && !r.isZombie && r.cureLeft > 0;
    S.actions[seat] = { target: targetSeat, useCure: cleanCure };
    if (!S.actionSeats.includes(seat)) S.actionSeats.push(seat);
    sfx.chip();

    if (S.participants.every((p) => !!S.actions[p.seat])) {
      resolveRound();
    } else {
      paint();
      if (isOnline && isHost) flushPublish();
    }
    return true;
  }

  function resolveRound() {
    timer.stop();
    // 이번 라운드 시작 시점의 좀비 상태 기준으로 동시 접촉 판정
    const wasZombie = Object.fromEntries(S.participants.map((p) => [p.seat, S.roles[p.seat].isZombie]));
    const shielded = {};
    for (const p of S.participants) {
      const act = S.actions[p.seat];
      if (act.useCure && !wasZombie[p.seat] && S.roles[p.seat].cureLeft > 0) {
        S.roles[p.seat].cureLeft -= 1;
        shielded[p.seat] = true;
      }
    }

    // 접촉 페어(지목한 쪽 ↔ 지목된 쪽 모두 접촉)
    const pairs = [];
    const seen = new Set();
    for (const p of S.participants) {
      const a = p.seat;
      const b = S.actions[a].target;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (!seen.has(key)) {
        seen.add(key);
        pairs.push([a, b]);
      }
    }

    let newInfections = 0;
    const notes = Object.fromEntries(S.participants.map((p) => [p.seat, '안전하게 접촉을 마쳤습니다.']));

    for (const [a, b] of pairs) {
      const zA = wasZombie[a];
      const zB = wasZombie[b];
      const pA = S.participants.find((x) => x.seat === a);
      const pB = S.participants.find((x) => x.seat === b);
      if (!zA && !zB) {
        pA.pts += 1;
        pB.pts += 1;
        notes[a] = `${pB.name}과 인간 접촉 성공 (+1점)`;
        notes[b] = `${pA.name}과 인간 접촉 성공 (+1점)`;
      } else if (zA && !zB) {
        if (shielded[b]) {
          notes[b] = `💉 치료제 방어막으로 ${pA.name}의 감염을 막아냈습니다!`;
          notes[a] = `${pB.name}이 치료제로 감염을 막아냈습니다.`;
        } else {
          if (!S.roles[b].isZombie) {
            S.roles[b].isZombie = true;
            newInfections += 1;
          }
          pA.pts += 2;
          notes[b] = `🧟 ${pA.name}에게 감염되어 좀비가 되었습니다!`;
          notes[a] = `🧟 ${pB.name} 감염 성공 (+2점)`;
        }
      } else if (!zA && zB) {
        if (shielded[a]) {
          notes[a] = `💉 치료제 방어막으로 ${pB.name}의 감염을 막아냈습니다!`;
          notes[b] = `${pA.name}이 치료제로 감염을 막아냈습니다.`;
        } else {
          if (!S.roles[a].isZombie) {
            S.roles[a].isZombie = true;
            newInfections += 1;
          }
          pB.pts += 2;
          notes[a] = `🧟 ${pB.name}에게 감염되어 좀비가 되었습니다!`;
          notes[b] = `🧟 ${pA.name} 감염 성공 (+2점)`;
        }
      }
    }

    for (const p of S.participants) {
      S.roles[p.seat].lastNote = notes[p.seat];
    }
    S.zombieCountPublic = S.participants.filter((p) => S.roles[p.seat].isZombie).length;
    pushPrivateRoles();

    const pairTxt = pairs.map(([a, b]) => {
      const na = S.participants.find((x) => x.seat === a)?.name;
      const nb = S.participants.find((x) => x.seat === b)?.name;
      return `${na}↔${nb}`;
    }).join(' · ');

    S.lastResult = {
      round: S.round,
      newInfections,
      zombieTotal: S.zombieCountPublic,
      summary: `접촉 완료 (${pairTxt}) · 현재 잠복 좀비 총 ${S.zombieCountPublic}명 (신규 감염 ${newInfections}명)`,
    };
    S.feed.push(`R${S.round}: 신규 감염 ${newInfections}명 · 현재 좀비 총 ${S.zombieCountPublic}명`);
    if (S.feed.length > 8) S.feed = S.feed.slice(-8);
    sfx.point();

    const allZombies = S.zombieCountPublic >= S.participants.length;
    if (allZombies || S.round >= S.roundsTotal) {
      concludeMatch();
    } else {
      S.phase = 'reveal';
      paint();
      if (isOnline && isHost) flushPublish();
    }
  }

  function nextRound() {
    if (dead || S.phase !== 'reveal') return;
    if (isOnline && !isHost) return;
    S.round += 1;
    startTouchRound();
  }

  function concludeMatch() {
    timer.stop();
    S.phase = 'end';
    S.finalRoles = Object.fromEntries(S.participants.map((p) => [p.seat, { isZombie: S.roles[p.seat].isZombie }]));
    const humans = S.participants.filter((p) => !S.roles[p.seat].isZombie).sort((a, b) => b.pts - a.pts);
    const zombies = S.participants.filter((p) => S.roles[p.seat].isZombie).sort((a, b) => b.pts - a.pts);
    const pool = humans.length ? humans : zombies;
    S.winFaction = humans.length ? '🧑 인간 생존 승리!' : '🧟 좀비 전원 감염 승리!';
    const topPts = pool[0].pts;
    const tops = pool.filter((p) => p.pts === topPts);
    S.winner = tops.length === 1 ? tops[0].seat : 'draw';

    if (S.winner === 'draw') sfx.draw();
    else if (S.winner === mySeat || (!isOnline && S.winner === 'A')) sfx.win();
    else sfx.lose();

    if (isOnline && isHost) {
      finishMultiOnlineMatch({
        room,
        gameId: 'zombietag',
        winner: S.winner,
        participants: S.participants.map((p) => ({ ...p, score: p.pts + (!S.roles[p.seat].isZombie && humans.length ? 10 : 0) })),
        hasBots: S.hasBots,
      });
    } else if (!isOnline) {
      const me = S.participants[0];
      const opp = pool.find((p) => p.seat !== 'A') || pool[0];
      addMatch({
        gameId: 'zombietag',
        mode: 'ai',
        winner: S.winner === 'A' ? 'A' : S.winner === 'draw' ? 'draw' : 'B',
        scoreA: me.pts,
        scoreB: opp.pts,
        names: { A: me.name, B: opp.name },
        meta: { rounds: S.round, seats: S.participants.length, faction: S.winFaction },
      });
    }
    paint();
    if (isOnline && isHost) flushPublish();
  }

  function makeSnapshot() {
    return {
      gameId: 'zombietag',
      phase: S.phase,
      seatsCount: S.seatsCount,
      roundsTotal: S.roundsTotal,
      fillAi: S.fillAi,
      timerSec: S.timerSec,
      participants: S.participants.map((p) => ({ ...p })),
      hasBots: S.hasBots,
      round: S.round,
      zombieCountPublic: S.zombieCountPublic,
      actionSeats: S.actionSeats.slice(),
      lastResult: S.lastResult,
      finalRoles: S.phase === 'end' ? S.finalRoles : null,
      feed: S.feed.slice(),
      winner: S.winner,
      winFaction: S.winFaction,
      ...actSync.snapFields(),
    };
  }

  function applySnapshot(snap) {
    if (!snap || snap.gameId !== 'zombietag' || dead) return;
    const { apply, rejected } = actSync.onSnapshot(snap);
    if (!apply) return;
    const wasEnd = S.phase === 'end';

    S.phase = snap.phase;
    S.seatsCount = snap.seatsCount;
    S.roundsTotal = snap.roundsTotal;
    S.fillAi = snap.fillAi;
    S.timerSec = snap.timerSec;
    S.participants = Array.isArray(snap.participants) ? snap.participants.map((p) => ({ ...p })) : [];
    S.hasBots = !!snap.hasBots;
    S.round = snap.round || 1;
    S.zombieCountPublic = snap.zombieCountPublic || 1;
    S.actionSeats = Array.isArray(snap.actionSeats) ? snap.actionSeats.slice() : [];
    S.lastResult = snap.lastResult || null;
    S.finalRoles = snap.finalRoles || null;
    S.feed = Array.isArray(snap.feed) ? snap.feed.slice() : [];
    S.winner = snap.winner || null;
    S.winFaction = snap.winFaction || '';

    if (wasEnd && S.phase === 'touch') resetOnlineRecord(S);
    if (S.phase === 'end' && !wasEnd) {
      recordMultiOnlineMatchOnce(S, {
        gameId: 'zombietag',
        winner: S.winner,
        mySeat,
        participants: S.participants.map((p) => ({ ...p, score: p.pts })),
        hasBots: S.hasBots,
        code: room.code,
      });
      if (S.winner === 'draw') sfx.draw();
      else if (S.winner === mySeat) sfx.win();
      else sfx.lose();
    }
    if (rejected) {
      sfx.error();
      toast(rejected.reason || '선택할 수 없습니다', 2200);
    }
    paint();
  }

  function paint() {
    if (dead) return;
    if (isOnline && isHost && S.phase !== 'wait' && S.phase !== 'setup') {
      publishState(makeSnapshot());
    }

    if (S.phase === 'wait') {
      renderConnecting(root, '좀비 게임 연결 중', '호스트가 비밀 숙주 좀비를 배정하고 있습니다');
      return;
    }

    if (S.phase === 'setup') {
      root.innerHTML = `<div class="game-shell">
        <div class="ghead">
          <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
          <div class="ghead-title"><div class="k">ZOMBIE TAG · 5~8P</div><h1>좀비 게임</h1></div>
          <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
        </div>
        <div class="setup">
          <div class="setup-hero">
            <span class="eyebrow">HIDDEN INFECTION · TOUCH &amp; ANTIDOTE</span>
            <h2>누가 좀비인지 모른 채 접촉하고 살아남아라</h2>
            <p>1~2명의 <b>🧟숙주 좀비</b>가 숨어 있습니다. 매 라운드 상대 1명과 접촉합니다.<br>인간↔인간은 <b>+1점</b>, 좀비와 닿으면 감염! 인간은 <b>💉치료제 1개</b>로 1회 감염을 막을 수 있습니다.</p>
          </div>
          <div class="rs-block">
            <div class="rs-label">참가 인원</div>
            <div class="seg">${SEAT_COUNTS.map((n) => `<button type="button" data-seats="${n}" class="${S.seatsCount === n ? 'is-active gold' : ''}">${n}인</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">라운드 수</div>
            <div class="seg">${ROUND_OPTIONS.map((r) => `<button type="button" data-rounds="${r}" class="${S.roundsTotal === r ? 'is-active gold' : ''}">${r}R</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">AI 성향</div>
            <div class="seg">${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}</div>
          </div>
          <div class="rs-block">
            <div class="rs-label">제한시간</div>
            <div class="seg">${TIMER_OPTIONS.map((t) => `<button type="button" data-timer="${t}" class="${S.timerSec === t ? 'is-active gold' : ''}">${t ? `${t}초` : '무제한'}</button>`).join('')}</div>
          </div>
          <button class="btn btn-gold btn-lg btn-block" data-act="start" type="button">좀비 게임 시작</button>
        </div>
      </div>`;
      return;
    }

    const myCan = canActNow();
    const tb = S.phase === 'end'
      ? ''
      : S.phase === 'reveal'
        ? turnBannerHTML({ state: 'mine', label: `R${S.round} 접촉 완료 · 잠복 좀비 ${S.zombieCountPublic}명`, detail: isHost ? '내 상태를 확인하고 [다음 라운드]를 누르세요' : '호스트가 다음 라운드를 시작할 때까지 대기 중…' })
        : myCan
          ? turnBannerHTML({ state: 'mine', label: `R${S.round}/${S.roundsTotal} 접촉 대상 선택`, detail: `현재 총 ${S.participants.length}명 중 잠복 좀비 ${S.zombieCountPublic}명` })
          : turnBannerHTML({ state: 'wait', label: '접촉 선택 완료', detail: isSpec ? '참가자들이 접촉 대상을 고르는 중…' : '다른 참가자들의 선택을 기다리는 중…' });

    const privHtml = !isSpec && S.myPriv ? `
      <div class="sp-secret">
        <span>🔐 내 비공개 정체 (${S.myPriv.isZombie ? '🧟 좀비' : `🧑 인간 · 💉치료제 ${S.myPriv.cureLeft}개`})</span>
        <b>${esc(S.myPriv.lastNote || '')}</b>
      </div>` : '';

    const seatsHtml = `<div class="fhl-seats">
      ${S.participants.map((p) => {
        const finZ = S.finalRoles?.[p.seat]?.isZombie;
        const badge = S.phase === 'end' ? (finZ ? '🧟좀비' : '🧑인간') : (S.phase === 'touch' && S.actionSeats.includes(p.seat) ? '선택✓' : '대기');
        return `<div class="fhl-seat ${p.seat === mySeat ? 'is-me' : ''} ${S.phase === 'touch' && S.actionSeats.includes(p.seat) ? 'is-done' : ''}">
          <span class="fhl-sname">${esc(p.name)}</span>
          <b>${p.pts}점</b>
          <small>${badge}</small>
        </div>`;
      }).join('')}
    </div>`;

    const touchUi = S.phase === 'touch' ? (
      myCan ? (() => {
        const others = S.participants.filter((p) => p.seat !== mySeat);
        const canCure = S.myPriv && !S.myPriv.isZombie && S.myPriv.cureLeft > 0;
        return `<div class="h13-acts">
          ${canCure ? `<button type="button" class="btn btn-sm ${S.draftUseCure ? 'btn-gold' : 'btn-ghost'}" data-act="toggle-cure">${S.draftUseCure ? '💉 치료제 방어막 ON (이번 라운드 면역)' : '💉 치료제 방어막 켜기 (1회 남음)'}</button>` : ''}
          <div class="h13-ahead">접촉할 상대를 선택하세요</div>
          <div class="rr-targets">
            ${others.map((o) => `<button type="button" class="btn btn-gold" data-touch="${o.seat}">🤝 ${esc(o.name)} 접촉</button>`).join('')}
          </div>
        </div>`;
      })()
      : `<div class="ga-wait-box">${isSpec ? '참가자들이 접촉 대상을 고르는 중입니다…' : '접촉 대상을 골랐습니다. 결과를 기다리는 중…'}</div>`
    ) : '';

    const revealUi = (S.phase === 'reveal' || S.phase === 'end') && S.lastResult ? `
      <div class="fhl-res">
        <div class="fhl-rhead">R${S.lastResult.round} 접촉 보고</div>
        <div class="h13-rev-msg">${esc(S.lastResult.summary)}</div>
        ${S.phase === 'reveal' && isHost ? `<button type="button" class="btn btn-gold btn-block" data-act="next-round">다음 라운드 (R${S.round + 1}/${S.roundsTotal})</button>` : ''}
      </div>` : '';

    const resultHtml = S.phase === 'end' ? (() => {
      const winP = S.participants.find((p) => p.seat === S.winner);
      const isMeWin = S.winner === mySeat || (!isOnline && S.winner === 'A');
      return `<div class="result-screen">
        <div class="rs-badge ${S.winner === 'draw' ? 'draw' : isMeWin ? 'win' : 'lose'}">${S.winner === 'draw' ? 'DRAW' : isMeWin ? 'VICTORY' : 'DEFEAT'}</div>
        <h2>${esc(S.winFaction)} ${winP ? `— ${esc(winP.name)} 우승!` : '(공동 1위)'}</h2>
        <p>최종 잠복 좀비 ${S.zombieCountPublic}/${S.participants.length}명 (전체 정체 공개됨)</p>
        <div class="rs-actions">
          ${isOnline
            ? (isHost
              ? `<button class="btn btn-gold" data-act="rematch" type="button">다시 겨루기</button><button class="btn btn-ghost" data-act="room" type="button">대기실로</button>`
              : `<button class="btn btn-ghost btn-block" data-act="room" type="button">대기실로</button>`)
            : `<button class="btn btn-gold" data-act="rematch" type="button">다시 한 판</button><button class="btn btn-ghost" data-act="setup" type="button">설정 변경</button>`}
        </div>
      </div>`;
    })() : '';

    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="뒤로">${icons.back}</button>
        <div class="ghead-title"><div class="k">ZOMBIE TAG · ${S.participants.length}P</div><h1>좀비 게임 <small>R${S.round}/${S.roundsTotal}</small></h1></div>
        <button class="icon-btn" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>
      ${onlineBanner(isOnline, room && room.opponent)}
      ${tb}
      ${S.phase === 'touch' && S.timerSec > 0 ? `<div class="turn-timer" data-tt>
        <span class="tt-ico" aria-hidden="true">⏱</span>
        <span class="tt-val"><b data-tt-sec>${S.timerSec}</b><i>초</i></span>
        <span class="tt-track"><span class="tt-fill" data-tt-fill></span></span>
        <span class="tt-cap">접촉 선택</span>
      </div>` : ''}
      ${privHtml}
      ${seatsHtml}
      ${resultHtml}
      ${touchUi}
      ${revealUi}
      <div class="feed">
        ${S.feed.slice().reverse().map((txt) => `<div class="feed-row"><span class="fr-t">${esc(txt)}</span></div>`).join('')}
      </div>
    </div>`;
    paintTimerBar();
  }

  function onRootClick(e) {
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const a = actBtn.dataset.act;
      sfx.tap();
      if (a === 'back') {
        if (isOnline) backToRoom(ctx, room);
        else ctx.go('#/lobby');
        return;
      }
      if (a === 'room') { backToRoom(ctx, room); return; }
      if (a === 'rules') { openRules('zombietag'); return; }
      if (a === 'setup') { S.phase = 'setup'; paint(); return; }
      if (a === 'next-round') { nextRound(); return; }
      if (a === 'toggle-cure' && canActNow()) { S.draftUseCure = !S.draftUseCure; paint(); return; }
      if (a === 'start' || a === 'rematch') {
        if (!isOnline) {
          setPref('lastPersona', S.persona);
          setMatchPrefs('zombietag', { seats: S.seatsCount, rounds: S.roundsTotal, timer: S.timerSec });
        }
        startMatch();
        return;
      }
    }

    if (S.phase === 'setup') {
      const sb = e.target.closest('[data-seats]');
      if (sb) { sfx.tap(); S.seatsCount = Number(sb.dataset.seats) || 6; paint(); return; }
      const rb = e.target.closest('[data-rounds]');
      if (rb) { sfx.tap(); S.roundsTotal = Number(rb.dataset.rounds) || 3; paint(); return; }
      const pb = e.target.closest('[data-persona]');
      if (pb) { sfx.tap(); S.persona = pb.dataset.persona; paint(); return; }
      const tm = e.target.closest('[data-timer]');
      if (tm) { sfx.tap(); S.timerSec = Number(tm.dataset.timer) || 0; paint(); return; }
      return;
    }

    const tb = e.target.closest('[data-touch]');
    if (tb && canActNow()) {
      submitAction(mySeat, tb.dataset.touch, S.draftUseCure);
    }
  }

  root.addEventListener('click', onRootClick);

  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') {
          pushPrivateRoles();
          publishState(makeSnapshot());
          flushPublish();
          return;
        }
        if (act.t === 'touch' && act.seat) {
          const ok = submitAction(act.seat, act.target, !!act.useCure);
          if (!ok) { actSync.rejectHost(act, '접촉할 수 없습니다'); publishState(makeSnapshot()); }
          flushPublish();
        }
      }));
      startMatch();
    } else {
      unsubs.push(room.onSnapshot(applySnapshot));
      unsubs.push(room.onPrivate((priv) => {
        if (!priv || priv.gameId !== 'zombietag' || dead) return;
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
      root.removeEventListener('click', onRootClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
