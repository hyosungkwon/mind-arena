/* ==========================================================================
   core/turn-timer.js — 매 턴 제한시간 카운트다운
   · start(초, { remainMs }) / stop / pause / resume
   · 탭이 가려지면 자동 일시정지 (돌아오면 이어서)
   · 온라인 재접속 시 sessionStorage에 남은 마감 시각을 유지해 처음부터 재시작하지 않는다
   · 만료 시 onTimeout 1회 호출
   ========================================================================== */

const PAGE_BOOT_WALL = Date.now();

function onlineRoomCodeFromHash() {
  try {
    const raw = (location.hash || '').replace(/^#\/?/, '');
    const [, qs] = raw.split('?');
    if (!qs) return '';
    const p = new URLSearchParams(qs);
    if (p.get('mode') !== 'online') return '';
    return String(p.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  } catch {
    return '';
  }
}

function timerStorageKey() {
  const code = onlineRoomCodeFromHash();
  return code ? `ma_tt_${code}` : '';
}

export function clearSavedTurnTimer(code = '') {
  try {
    const clean = String(code || onlineRoomCodeFromHash() || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (clean) sessionStorage.removeItem(`ma_tt_${clean}`);
  } catch { /* noop */ }
}

function readSavedTimer(key) {
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function writeSavedTimer(key, data) {
  if (!key) return;
  try {
    sessionStorage.setItem(key, JSON.stringify(data));
  } catch { /* noop */ }
}

export function createTurnTimer({ onTick = null, onTimeout = null } = {}) {
  const st = { total: 0, left: 0, running: false, paused: false, deadline: 0 };
  let iv = 0;

  function emit() {
    if (onTick) onTick(st.left, st.total, st);
  }
  function clearLoop() {
    if (iv) {
      clearInterval(iv);
      iv = 0;
    }
  }
  function tick() {
    if (!st.running) return;
    const left = Math.max(0, st.deadline - performance.now());
    st.left = left;
    if (left <= 0) {
      clearLoop();
      st.running = false;
      st.paused = false;
      const key = timerStorageKey();
      if (key) { try { sessionStorage.removeItem(key); } catch { /* noop */ } }
      emit();
      if (onTimeout && !document.body.classList.contains('is-spectator')) onTimeout();
      return;
    }
    emit();
  }

  function start(seconds, opts = null) {
    clearLoop();
    const total = Math.max(0, Math.round(Number(seconds) || 0)) * 1000;
    st.total = total;
    st.paused = false;
    st.running = total > 0;
    if (!st.running) {
      st.left = 0;
      emit();
      return;
    }
    let initialLeft = total;
    const key = timerStorageKey();
    if (opts && Number.isFinite(Number(opts.remainMs)) && Number(opts.remainMs) > 0) {
      initialLeft = Math.min(total, Math.max(500, Math.round(Number(opts.remainMs))));
    } else if (key) {
      const saved = readSavedTimer(key);
      // 새로고침 이전 세션에서 진행 중이던 타이머가 남아 있으면 남은 시간으로 복원(처음부터 재시작 금지)
      if (saved && saved.total === total && Number(saved.savedAt) < PAGE_BOOT_WALL && Number(saved.deadlineWall) > Date.now()) {
        initialLeft = Math.min(total, Math.max(500, Number(saved.deadlineWall) - Date.now()));
      }
    }
    st.left = initialLeft;
    st.deadline = performance.now() + initialLeft;
    if (key) {
      writeSavedTimer(key, {
        total,
        deadlineWall: Date.now() + initialLeft,
        savedAt: Date.now(),
      });
    }
    iv = setInterval(tick, 100);
    emit();
  }

  function stop() {
    clearLoop();
    st.running = false;
    st.paused = false;
    st.left = 0;
    const key = timerStorageKey();
    if (key) { try { sessionStorage.removeItem(key); } catch { /* noop */ } }
    emit();
  }

  function pause() {
    if (!st.running) return;
    clearLoop();
    st.left = Math.max(0, st.deadline - performance.now());
    st.running = false;
    st.paused = true;
    emit();
  }

  function resume() {
    if (!st.paused || st.left <= 0) return;
    st.paused = false;
    st.running = true;
    st.deadline = performance.now() + st.left;
    const key = timerStorageKey();
    if (key && st.total > 0) {
      writeSavedTimer(key, {
        total: st.total,
        deadlineWall: Date.now() + st.left,
        savedAt: Date.now(),
      });
    }
    iv = setInterval(tick, 100);
    emit();
  }

  function onVisible() {
    if (document.hidden) pause();
    else resume();
  }
  document.addEventListener('visibilitychange', onVisible);

  return {
    start,
    stop,
    pause,
    resume,
    get running() { return st.running; },
    get paused() { return st.paused; },
    snapshot() { return { ...st }; },
    destroy() {
      clearLoop();
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}

/* 남은 시간 → 표시용 초 (올림) */
export function secLeft(ms) {
  return Math.max(0, Math.ceil(ms / 1000));
}
