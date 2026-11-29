/* ==========================================================================
   core/turn-timer.js — 매 턴 제한시간 카운트다운
   · start(초) / stop / pause / resume
   · 탭이 가려지면 자동 일시정지 (돌아오면 이어서)
   · 만료 시 onTimeout 1회 호출
   ========================================================================== */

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
      emit();
      if (onTimeout && !document.body.classList.contains('is-spectator')) onTimeout();
      return;
    }
    emit();
  }

  function start(seconds) {
    clearLoop();
    const total = Math.max(0, Math.round(Number(seconds) || 0)) * 1000;
    st.total = total;
    st.left = total;
    st.paused = false;
    st.running = total > 0;
    if (!st.running) {
      emit();
      return;
    }
    st.deadline = performance.now() + total;
    iv = setInterval(tick, 100);
    emit();
  }

  function stop() {
    clearLoop();
    st.running = false;
    st.paused = false;
    st.left = 0;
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
