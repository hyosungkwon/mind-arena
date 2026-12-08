/* ==========================================================================
   games/memento.js — 메멘토 (MEMENTO · 기억 조각 복원 퍼즐)
   · 4×4(보통) / 5×5(어려움) 보드에 잠깐 표시되는 패턴 조각을 기억한 뒤 정확히 복원!
   · 1인 기록 도전(5라운드 누적 점수) / AI 대결 / 돌려쓰기(커튼) / 온라인 1:1 동시 복원
   ========================================================================== */

import { loadState, addMatch, setPref, matchPrefs, setMatchPrefs } from '../core/store.js';
import { esc, toast, showCurtain, icons, turnBannerHTML } from '../core/ui.js';
import { sfx } from '../core/sfx.js';
import { PERSONAS, personaById } from '../data.js';
import { openRules } from '../views/lobby.js';
import { submitGameRecord, formatRecordValue } from '../core/records.js';
import { settingsOf, publishState, flushPublish, sendAction } from '../core/net.js';
import {
  finishOnlineMatch, recordOnlineMatchOnce, resetOnlineRecord,
  renderConnecting, onlineBanner, backToRoom, watchRoomReturn, createActSync,
} from '../core/netplay.js';

const GRID_OPTS = [[4, '4×4 보통'], [5, '5×5 어려움']];
const ROUND_OPTS = [[4, '4라운드'], [5, '5라운드'], [6, '6라운드']];
const MEM_MS_OPTS = [[2500, '2.5초'], [3500, '3.5초'], [4500, '4.5초']];

function generatePattern(gridSize, count) {
  const total = gridSize * gridSize;
  const ids = Array.from({ length: total }, (_, i) => i);
  for (let i = ids.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, Math.min(count, total - 2)).sort((a, b) => a - b);
}

function scoreAttempt(target, picked) {
  const tSet = new Set(target);
  let hits = 0;
  let misses = 0;
  picked.forEach((idx) => {
    if (tSet.has(idx)) hits += 1;
    else misses += 1;
  });
  const perfect = hits === target.length && misses === 0;
  const pts = Math.max(0, hits * 20 - misses * 10 + (perfect ? 40 : 0));
  return { hits, misses, total: target.length, perfect, pts };
}

function simulateAiAttempt(target, gridSize, persona) {
  const acc = persona === 'cautious' ? 0.88 : persona === 'aggressive' ? 0.78 : 0.72;
  const tSet = new Set(target);
  const picked = [];
  target.forEach((cell) => {
    if (Math.random() < acc) picked.push(cell);
    else {
      // 틀린 칸 하나 선택
      const wrong = Array.from({ length: gridSize * gridSize }, (_, i) => i).filter((i) => !tSet.has(i) && !picked.includes(i));
      if (wrong.length) picked.push(wrong[Math.floor(Math.random() * wrong.length)]);
    }
  });
  return scoreAttempt(target, picked);
}

/* ==========================================================================
   메인 마운트
   ========================================================================== */
export function mountMemento(root, params, ctx) {
  const modeParam = params.get('mode');
  const room = ctx && ctx.room;
  const isOnline = modeParam === 'online' && !!room;
  const isHost = !isOnline || room.seat === 'A';
  const mySeat = isOnline ? room.seat : 'A';
  const actSync = createActSync({ seat: mySeat, isHost });

  const saved = loadState();
  const savedPrefs = matchPrefs('memento');
  const netSet = isOnline ? settingsOf(room.meta) : {};

  let dead = false;
  let memTimerId = 0;
  const unsubs = [];

  const S = {
    mode: isOnline ? 'online' : (modeParam === 'solo' ? 'solo' : 'ai'),
    subMode: isOnline ? 'online' : (modeParam === 'solo' ? 'solo' : (savedPrefs.subMode === 'solo' ? 'solo' : 'ai')),
    phase: isOnline ? 'memorize' : 'setup', // 'setup' | 'memorize' | 'recall' | 'reveal' | 'end'
    gridSize: Number(isOnline ? (netSet.gridSize || 4) : (savedPrefs.gridSize || 4)),
    rounds: Number(isOnline ? (netSet.rounds || 5) : (savedPrefs.rounds || 5)),
    memMs: Number(isOnline ? (netSet.memMs || 3500) : (savedPrefs.memMs || 3500)),
    persona: saved.prefs.lastPersona || 'cautious',
    round: 1,
    pattern: [],
    shardCount: 4,
    picked: [],
    scoreA: 0,
    scoreB: 0,
    perfectsA: 0,
    lastA: null,
    lastB: null,
    localTurn: 'A', // local 모드: A 먼저, 그다음 B
    onlineSubmits: { A: null, B: null },
    names: {
      A: isOnline ? ((room.meta && room.meta.hostName) || '호스트') : (modeParam === 'local' ? (saved.players.p1 || '플레이어 1') : (saved.players.me || '나')),
      B: isOnline ? ((room.meta && room.meta.guestName) || '게스트') : (modeParam === 'local' ? (saved.players.p2 || '플레이어 2') : 'AI'),
    },
    recorded: false,
    remoteSnap: null,
  };

  function clearMemTimer() {
    if (memTimerId) {
      window.clearTimeout(memTimerId);
      memTimerId = 0;
    }
  }

  function shardCountForRound(r) {
    const base = S.gridSize === 5 ? 5 : 4;
    return Math.min(S.gridSize * S.gridSize - 3, base + (r - 1));
  }

  function makeSnapshot() {
    // 복원(recall) 단계에서는 정답 pattern을 null로 마스킹 — 호스트가 채점 결과(lastB)만 반환
    const maskPattern = S.phase === 'recall';
    return {
      gameId: 'memento',
      phase: S.phase,
      gridSize: S.gridSize,
      rounds: S.rounds,
      memMs: S.memMs,
      round: S.round,
      pattern: maskPattern ? null : S.pattern,
      shardCount: S.pattern.length || shardCountForRound(S.round),
      scoreA: S.scoreA,
      scoreB: S.scoreB,
      lastA: S.phase === 'reveal' || S.phase === 'end' ? S.lastA : null,
      lastB: S.lastB ? { pts: S.lastB.pts, hits: S.lastB.hits, total: S.lastB.total, perfect: S.lastB.perfect } : null,
      subA: !!S.onlineSubmits.A,
      subB: !!S.onlineSubmits.B,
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

  function startRound(withCurtain = false) {
    clearMemTimer();
    S.pattern = generatePattern(S.gridSize, shardCountForRound(S.round));
    S.shardCount = S.pattern.length;
    S.picked = [];
    S.lastA = null;
    S.lastB = null;
    S.localTurn = 'A';
    S.onlineSubmits = { A: null, B: null };
    S.phase = 'memorize';

    const beginCountdown = () => {
      if (dead) return;
      sfx.flip();
      paint();
      pushSnap();
      memTimerId = window.setTimeout(() => {
        memTimerId = 0;
        if (dead || S.phase !== 'memorize') return;
        S.phase = 'recall';
        sfx.tap();
        paint();
        pushSnap();
      }, S.memMs);
    };

    if (withCurtain && S.subMode === 'local') {
      paint();
      showCurtain({
        name: S.names.A,
        tag: `ROUND ${S.round} · 기억 복원`,
        text: `${S.names.A}님 차례입니다. 터치하면 ${S.memMs / 1000}초간 조각이 공개됩니다.`,
      }).then(beginCountdown);
      return;
    }

    beginCountdown();
  }

  function startMatch() {
    clearMemTimer();
    S.round = 1;
    S.scoreA = 0;
    S.scoreB = 0;
    S.perfectsA = 0;
    S.recorded = false;
    if (!isOnline) {
      if (S.subMode === 'local') {
        S.names = { A: saved.players.p1 || '플레이어 1', B: saved.players.p2 || '플레이어 2' };
      } else if (S.subMode === 'ai') {
        S.names = { A: saved.players.me || '나', B: `AI · ${personaById(S.persona).name}` };
      } else {
        S.names = { A: saved.players.me || '나', B: '목표 점수' };
      }
    }
    if (S.remoteSnap) resetOnlineRecord(S);
    sfx.deal();
    startRound(false);
  }

  function finishRound() {
    S.phase = 'reveal';
    if (S.subMode === 'solo') {
      if (S.lastA && S.lastA.perfect) sfx.point();
      else sfx.tap();
    } else if (S.lastA && S.lastB) {
      if (S.lastA.pts > S.lastB.pts) sfx.point();
      else if (S.lastA.pts < S.lastB.pts) sfx.error();
      else sfx.draw();
    }

    if (S.round >= S.rounds) {
      S.phase = 'end';
      recordEnd();
      const won = S.subMode === 'solo'
        ? S.scoreA >= Math.round(S.rounds * 60)
        : (S.subMode === 'local' ? true : (isOnline ? (mySeat === 'A' ? S.scoreA > S.scoreB : S.scoreB > S.scoreA) : S.scoreA >= S.scoreB));
      if (won) sfx.win();
      else sfx.lose();
    }
    paint();
    pushSnap();
  }

  function submitCurrentRecall() {
    if (dead || S.phase !== 'recall') return;
    if (isOnline && !isHost) {
      if (S.onlineSubmits.B || actSync.isLocked()) return;
      sfx.place();
      // 게스트는 정답 pattern을 갖지 않고 내가 찍은 칸만 전송 → 호스트가 채점 결과 반환
      S.onlineSubmits.B = { pending: true };
      const seq = actSync.nextSeq();
      paint();
      sendAction({ t: 'submit', d: { picked: S.picked.slice() }, seq });
      return;
    }

    const res = scoreAttempt(S.pattern, S.picked);
    if (S.subMode === 'solo') {
      S.lastA = res;
      S.scoreA += res.pts;
      if (res.perfect) S.perfectsA += 1;
      finishRound();
      return;
    }
    if (S.subMode === 'ai') {
      S.lastA = res;
      S.scoreA += res.pts;
      if (res.perfect) S.perfectsA += 1;
      S.lastB = simulateAiAttempt(S.pattern, S.gridSize, S.persona);
      S.scoreB += S.lastB.pts;
      finishRound();
      return;
    }
    if (S.subMode === 'local') {
      if (S.localTurn === 'A') {
        S.lastA = res;
        S.scoreA += res.pts;
        S.localTurn = 'B';
        S.picked = [];
        // P2는 새 패턴을 암기해 공정하게 대결!
        S.pattern = generatePattern(S.gridSize, shardCountForRound(S.round));
        S.phase = 'memorize';
        paint();
        showCurtain({
          name: S.names.B,
          tag: `ROUND ${S.round} · 기억 복원`,
          text: `${S.names.B}님 차례입니다. 터치하면 ${S.memMs / 1000}초간 조각이 공개됩니다.`,
        }).then(() => {
          if (dead) return;
          sfx.flip();
          paint();
          clearMemTimer();
          memTimerId = window.setTimeout(() => {
            memTimerId = 0;
            if (dead || S.phase !== 'memorize') return;
            S.phase = 'recall';
            paint();
          }, S.memMs);
        });
        return;
      }
      S.lastB = res;
      S.scoreB += res.pts;
      finishRound();
      return;
    }
    if (isOnline && isHost) {
      if (S.onlineSubmits.A) return;
      S.onlineSubmits.A = res;
      S.lastA = res;
      if (S.onlineSubmits.B) {
        S.scoreA += S.onlineSubmits.A.pts;
        S.scoreB += S.onlineSubmits.B.pts;
        finishRound();
      } else {
        paint();
        pushSnap();
      }
    }
  }

  function recordEnd() {
    if (S.recorded) return;
    S.recorded = true;
    const winner = S.subMode === 'solo'
      ? (S.scoreA >= Math.round(S.rounds * 60) ? 'A' : 'B')
      : (S.scoreA > S.scoreB ? 'A' : (S.scoreB > S.scoreA ? 'B' : 'draw'));

    if (isOnline) {
      if (isHost) {
        finishOnlineMatch({
          room,
          gameId: 'memento',
          winner,
          scoreA: S.scoreA,
          scoreB: S.scoreB,
          names: S.names,
          extra: { rounds: S.rounds, gridSize: S.gridSize },
        });
      }
      return;
    }

    addMatch({
      gameId: 'memento',
      mode: S.subMode === 'local' ? 'local' : 'ai',
      winner,
      scoreA: S.scoreA,
      scoreB: S.subMode === 'solo' ? Math.round(S.rounds * 60) : S.scoreB,
      names: S.subMode === 'solo' ? { A: S.names.A, B: '목표 점수' } : S.names,
      meta: { solo: S.subMode === 'solo', rounds: S.rounds, gridSize: S.gridSize, perfects: S.perfectsA },
    });
    if ((S.subMode === 'solo' || S.subMode === 'ai') && S.scoreA > 0) {
      const bucket = S.gridSize >= 5 ? 'grid_5' : 'grid_4';
      submitGameRecord({
        gameId: 'memento',
        bucket,
        value: S.scoreA,
        tieVal: S.perfectsA,
        sub: `완벽 ${S.perfectsA}/${S.rounds}회`,
      }).then((r) => {
        if (r && r.isNewBest) toast(`🏆 메멘토 신기록! (${formatRecordValue('memento', S.scoreA)})`, 2600);
      }).catch(() => {});
    }
  }

  /* ---------- 렌더링 ---------- */
  function renderSetup() {
    root.innerHTML = `<div class="game-shell">
      <div class="ghead">
        <button class="ghead-back" data-act="back" type="button" aria-label="로비로">${icons.back}</button>
        <div class="ghead-title"><b>메멘토</b><span>MEMENTO · 기억 조각 복원</span></div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      <div class="setup-box">
        <div class="setup-k">플레이 방식</div>
        <div class="seg seg-2">
          <button type="button" data-sub="solo" class="${S.subMode === 'solo' ? 'is-active gold' : ''}">1인 기록</button>
          <button type="button" data-sub="ai" class="${S.subMode === 'ai' ? 'is-active gold' : ''}">AI 대결</button>
        </div>

        <div class="setup-k">보드 크기</div>
        <div class="seg">
          ${GRID_OPTS.map(([v, l]) => `<button type="button" data-grid="${v}" class="${S.gridSize === v ? 'is-active gold' : ''}">${l}</button>`).join('')}
        </div>

        <div class="setup-k">라운드 · 암기 시간</div>
        <div class="seg seg-3">
          ${ROUND_OPTS.map(([v, l]) => `<button type="button" data-rounds="${v}" class="${S.rounds === v ? 'is-active gold' : ''}">${l}</button>`).join('')}
        </div>
        <div class="seg seg-3">
          ${MEM_MS_OPTS.map(([v, l]) => `<button type="button" data-mem="${v}" class="${S.memMs === v ? 'is-active gold' : ''}">${l}</button>`).join('')}
        </div>

        ${S.subMode === 'ai' ? `
          <div class="setup-k">AI 기억력 성향</div>
          <div class="seg seg-3">
            ${PERSONAS.map((p) => `<button type="button" data-persona="${p.id}" class="${S.persona === p.id ? 'is-active gold' : ''}">${p.icon} ${esc(p.name)}</button>`).join('')}
          </div>` : ''}

        <div class="setup-note">
          잠깐 빛나는 <b>기억 조각의 위치</b>를 외운 뒤, 사라진 보드에서 똑같이 복원하세요.
          조각 하나당 <b>+20점</b>, 완벽 복원 시 <b>+40 보너스</b>!
        </div>

        <button class="btn btn-gold btn-block btn-lg" data-act="start" type="button">게임 시작</button>
      </div>
    </div>`;
  }

  function renderPlay() {
    const isMem = S.phase === 'memorize';
    const isRecall = S.phase === 'recall';
    const isReveal = S.phase === 'reveal';
    const isEnd = S.phase === 'end';
    const targetCount = (S.pattern && S.pattern.length) || S.shardCount || shardCountForRound(S.round);
    const patSet = new Set(S.pattern || []);
    const pickSet = new Set(S.picked);
    const mySubmitted = isOnline && (mySeat === 'A' ? !!S.onlineSubmits.A : !!S.onlineSubmits.B);
    const canTap = isRecall && !mySubmitted && !(isOnline && !isHost && actSync.isLocked());

    let statusTxt = '';
    if (isMem) statusTxt = `기억하세요! 조각 ${targetCount}개 (${(S.memMs / 1000).toFixed(1)}초 후 숨김)`;
    else if (isRecall) {
      if (mySubmitted) statusTxt = '제출 완료! 상대방의 복원을 기다리는 중…';
      else statusTxt = `${S.subMode === 'local' ? `${S.names[S.localTurn]} 차례 — ` : ''}기억한 위치 ${S.picked.length}/${targetCount}개를 탭하세요`;
    } else if (isReveal) {
      if (S.subMode === 'local' && S.lastA && S.lastB) {
        statusTxt = `${S.names.A} +${S.lastA.pts}점 · ${S.names.B} +${S.lastB.pts}점`;
      } else {
        const myRes = isOnline && mySeat === 'B' ? S.lastB : S.lastA;
        statusTxt = myRes ? `${myRes.perfect ? '완벽 복원!' : `${myRes.hits}/${myRes.total} 적중`} (+${myRes.pts}점)` : '라운드 결과';
      }
    } else {
      statusTxt = S.subMode === 'solo'
        ? `최종 ${S.scoreA}점 (완벽 복원 ${S.perfectsA}/${S.rounds}회)`
        : (S.scoreA === S.scoreB ? '최종 무승부!' : `${S.scoreA > S.scoreB ? S.names.A : S.names.B} 승리!`);
    }

    const totalCells = S.gridSize * S.gridSize;
    const cellsHtml = Array.from({ length: totalCells }, (_, idx) => {
      const inPat = patSet.has(idx);
      const inPick = pickSet.has(idx);
      let cls = 'mm-cell';
      if (isMem && inPat) cls += ' is-lit';
      else if (isRecall && inPick) cls += ' is-pick';
      else if (isReveal || isEnd) {
        if (inPat && inPick) cls += ' is-hit';
        else if (inPat && !inPick) cls += ' is-miss';
        else if (!inPat && inPick) cls += ' is-wrong';
      }
      return `<button type="button" class="${cls}" data-cell="${idx}" ${canTap ? '' : 'disabled'} aria-label="칸 ${idx + 1}"></button>`;
    }).join('');

    const sbHtml = S.subMode === 'solo'
      ? `<div class="qt-roster">
          <div class="qt-p qt-a is-turn"><span class="qt-p-sym">🧩</span><span class="qt-p-name">${esc(S.names.A)}</span><span class="qt-p-sub">${S.scoreA}점</span></div>
          <div class="qt-p qt-b"><span class="qt-p-sym">🎯</span><span class="qt-p-name">목표 점수</span><span class="qt-p-sub">${Math.round(S.rounds * 60)}점</span></div>
        </div>`
      : `<div class="qt-roster">
          <div class="qt-p qt-a ${S.subMode === 'local' && S.localTurn === 'A' ? 'is-turn' : ''}"><span class="qt-p-sym">●</span><span class="qt-p-name">${esc(S.names.A)}</span><span class="qt-p-sub">${S.scoreA}점</span></div>
          <div class="qt-p qt-b ${S.subMode === 'local' && S.localTurn === 'B' ? 'is-turn' : ''}"><span class="qt-p-sym">▲</span><span class="qt-p-name">${esc(S.names.B)}</span><span class="qt-p-sub">${S.scoreB}점</span></div>
        </div>`;

    const endPanel = isEnd
      ? `<div class="result-card qt-res">
          <div class="rc-kicker">${S.subMode === 'solo' ? (S.scoreA >= Math.round(S.rounds * 60) ? 'CLEAR' : 'FINISH') : (S.scoreA === S.scoreB ? 'DRAW' : ((S.scoreA > S.scoreB ? 'A' : 'B') === (isOnline ? mySeat : 'A') ? 'VICTORY' : 'DEFEAT'))}</div>
          <h2 class="rc-title">${S.subMode === 'solo' ? `${S.scoreA}점 달성` : (S.scoreA === S.scoreB ? '무승부' : `${esc(S.scoreA > S.scoreB ? S.names.A : S.names.B)} 승리`)}</h2>
          <p class="rc-sub">${S.gridSize}×${S.gridSize} · ${S.rounds}라운드${S.subMode !== 'solo' ? ` · ${S.scoreA} vs ${S.scoreB}` : ` · 완벽 복원 ${S.perfectsA}회`}</p>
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
        <div class="ghead-title"><b>메멘토</b><span>ROUND ${S.round}/${S.rounds} · ${S.gridSize}×${S.gridSize}</span></div>
        <button class="ghead-rule" data-act="rules" type="button" aria-label="규칙">${icons.book}</button>
      </div>

      ${onlineBanner()}
      ${isEnd ? '' : turnBannerHTML(canTap
        ? { state: 'mine', label: '복원 차례', detail: `기억한 위치 ${S.picked.length}/${targetCount}개 선택 후 제출` }
        : { state: 'wait', label: isMem ? '암기 중' : isReveal ? '라운드 결과' : '제출 완료', detail: statusTxt })}
      ${sbHtml}

      <div class="qt-status ${canTap ? 'is-my-turn' : ''} ${isEnd ? 'is-end' : ''}">
        <span class="qt-st-txt">${esc(statusTxt)}</span>
        <span class="qt-mv">R${S.round}/${S.rounds}</span>
      </div>

      <div class="mm-board-wrap ${isMem ? 'is-mem' : ''}">
        <div class="mm-board" style="grid-template-columns:repeat(${S.gridSize},1fr)">
          ${cellsHtml}
        </div>
      </div>

      ${canTap ? `<button class="btn btn-gold btn-block btn-lg" data-act="submit" type="button" ${S.picked.length ? '' : 'disabled'}>복원 제출 (${S.picked.length}/${targetCount})</button>` : ''}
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
    const cell = e.target.closest('[data-cell]');
    if (cell && S.phase === 'recall') {
      if (isOnline && !isHost && (S.onlineSubmits.B || actSync.isLocked())) return;
      const idx = Number(cell.dataset.cell);
      const pos = S.picked.indexOf(idx);
      const maxShards = (S.pattern && S.pattern.length) || S.shardCount || shardCountForRound(S.round);
      if (pos >= 0) S.picked.splice(pos, 1);
      else if (S.picked.length < maxShards) S.picked.push(idx);
      sfx.tap();
      paint();
      return;
    }

    const subBtn = e.target.closest('[data-sub]');
    if (subBtn) { sfx.tap(); S.subMode = subBtn.dataset.sub; setMatchPrefs('memento', { subMode: S.subMode }); paint(); return; }
    const gBtn = e.target.closest('[data-grid]');
    if (gBtn) { sfx.tap(); S.gridSize = Number(gBtn.dataset.grid) || 4; setMatchPrefs('memento', { gridSize: S.gridSize }); paint(); return; }
    const rBtn = e.target.closest('[data-rounds]');
    if (rBtn) { sfx.tap(); S.rounds = Number(rBtn.dataset.rounds) || 5; setMatchPrefs('memento', { rounds: S.rounds }); paint(); return; }
    const mBtn = e.target.closest('[data-mem]');
    if (mBtn) { sfx.tap(); S.memMs = Number(mBtn.dataset.mem) || 3500; setMatchPrefs('memento', { memMs: S.memMs }); paint(); return; }
    const pBtn = e.target.closest('[data-persona]');
    if (pBtn) { sfx.tap(); S.persona = pBtn.dataset.persona; setPref('lastPersona', S.persona); paint(); return; }

    const actBtn = e.target.closest('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;
    if (act === 'rules') { sfx.tap(); openRules('memento'); return; }
    if (act === 'back') { sfx.tap(); ctx.go('#/lobby'); return; }
    if (act === 'room') { sfx.tap(); backToRoom(ctx, room); return; }
    if (act === 'setup') { sfx.tap(); clearMemTimer(); S.phase = 'setup'; paint(); return; }
    if (act === 'submit') { submitCurrentRecall(); return; }
    if (act === 'next') { sfx.tap(); S.round += 1; startRound(S.subMode === 'local'); return; }
    if (act === 'start' || act === 'rematch') startMatch();
  }

  root.addEventListener('click', onClick);

  /* ---------- 온라인 동기화 ---------- */
  if (isOnline) {
    unsubs.push(watchRoomReturn(room, ctx, () => dead));
    if (isHost) {
      unsubs.push(room.onAction((act) => {
        if (dead || !act) return;
        actSync.ackHost(act);
        if (act.t === 'sync') { pushSnap(true); return; }
        if (act.t === 'submit' && act.d && act.seat === 'B' && S.phase === 'recall' && !S.onlineSubmits.B) {
          const res = scoreAttempt(S.pattern, Array.isArray(act.d.picked) ? act.d.picked : []);
          S.onlineSubmits.B = res;
          S.lastB = res;
          if (S.onlineSubmits.A) {
            S.scoreA += S.onlineSubmits.A.pts;
            S.scoreB += S.onlineSubmits.B.pts;
            finishRound();
            flushPublish();
          } else {
            paint();
            pushSnap(true);
          }
        } else if (act.t === 'submit') {
          actSync.rejectHost(act, '이미 제출되었거나 복원 단계가 아닙니다');
          pushSnap(true);
        }
      }));
      startMatch();
    } else {
      renderConnecting(root, '메멘토 연결 중', '호스트의 조각 패턴을 받아오고 있습니다');
      unsubs.push(room.onSnapshot((snap) => {
        if (dead || !snap || snap.gameId !== 'memento') return;
        const { apply, rejected } = actSync.onSnapshot(snap);
        if (!apply) return;
        const wasEnd = S.phase === 'end';
        const roundChanged = snap.round !== S.round || (snap.phase === 'memorize' && S.phase !== 'memorize');
        S.remoteSnap = snap;
        S.phase = snap.phase || 'memorize';
        S.gridSize = snap.gridSize || 4;
        S.rounds = snap.rounds || 5;
        S.memMs = snap.memMs || 3500;
        S.round = snap.round || 1;
        S.shardCount = Number(snap.shardCount) || shardCountForRound(S.round);
        S.pattern = S.phase === 'recall' ? [] : (Array.isArray(snap.pattern) ? snap.pattern : []);
        if (roundChanged) {
          S.picked = [];
          S.onlineSubmits = { A: null, B: null };
        }
        if (snap.subB) S.onlineSubmits.B = snap.lastB || { ok: true };
        S.scoreA = snap.scoreA || 0;
        S.scoreB = snap.scoreB || 0;
        S.lastA = snap.lastA || null;
        S.lastB = snap.lastB || null;
        if (snap.names) S.names = snap.names;
        if (wasEnd && S.phase === 'memorize') resetOnlineRecord(S);
        if (rejected) {
          sfx.error();
          toast(rejected.reason || '지금은 제출할 수 없습니다', 2200);
        }
        paint();
        if (S.phase === 'end' && !wasEnd) {
          const winner = S.scoreA > S.scoreB ? 'A' : (S.scoreB > S.scoreA ? 'B' : 'draw');
          if (winner === 'B') sfx.win();
          else if (winner === 'draw') sfx.draw();
          else sfx.lose();
          recordOnlineMatchOnce(S, {
            gameId: 'memento',
            winner,
            scoreA: S.scoreA,
            scoreB: S.scoreB,
            names: S.names,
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
      clearMemTimer();
      root.removeEventListener('click', onClick);
      unsubs.splice(0).forEach((fn) => { try { fn(); } catch { /* noop */ } });
    },
  };
}
