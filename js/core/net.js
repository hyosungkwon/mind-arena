/* ==========================================================================
   core/net.js — 실시간 온라인 대전 (Firebase Realtime Database)
   · 익명 로그인 → 방 코드(6자리) · 초대 링크 · 실시간 상태 동기화
   · 호스트(A)가 게임을 진행하고, 게스트(B)는 자기 화면용 스냅샷만 받는다.
   · Firebase SDK는 온라인 모드를 처음 쓸 때만 불러온다(나머지 모드는 오프라인 동작).
   ========================================================================== */

import { myAvatar } from './avatar.js';
import { getGame } from '../data.js';
import { MATCH_DEFAULTS } from './store.js';
import { clearSavedTurnTimer } from './turn-timer.js';

function defaultMaxSeatsFor(gameId) {
  const def = gameId && MATCH_DEFAULTS[gameId] && Number(MATCH_DEFAULTS[gameId].seats);
  if (def && def >= 2) return Math.min(8, def);
  const g = gameId ? getGame(gameId) : null;
  if (g && Number(g.players) >= 2) return Math.min(8, Number(g.players));
  return 2;
}

const FB_CONFIG = {
  apiKey: 'AIzaSyBuNpR-J_BrDQ0-kzG239QAY6IbqG6huz4',
  authDomain: 'korea-land-4e0c2.firebaseapp.com',
  projectId: 'korea-land-4e0c2',
  databaseURL: 'https://korea-land-4e0c2-default-rtdb.firebaseio.com',
  storageBucket: 'korea-land-4e0c2.firebasestorage.app',
  messagingSenderId: '517153683752',
  appId: '1:517153683752:web:936cbe6020d643329cb81d',
};

const SDK = 'https://www.gstatic.com/firebasejs/10.8.0';
const NET_KEY = 'mind_arena_net_v1';
const MA_ROOM_KEY = 'ma_room';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 0·O·1·I 제외 32자
const SEAT_ORDER_INTERNAL = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export const SEAT_ORDER = SEAT_ORDER_INTERNAL;
const HEARTBEAT_MS = 5000;
const OFFLINE_MS = 45000;
const PUBLIC_ROOMS_PATH = 'mind_arena/leaderboard/__public_rooms';
const PUBLIC_ROOM_TTL_MS = 10 * 60 * 1000;

/* ---------- 로컬 신원 (닉네임 · playerId) ---------- */
function tabMode() {
  // ?tab=1 로 열면 이 탭만 별도 플레이어 (한 기기에서 두 탭 테스트/대전)
  try {
    return new URLSearchParams(location.search).has('tab');
  } catch {
    return false;
  }
}

function readNet() {
  try {
    const raw = (tabMode() ? sessionStorage : localStorage).getItem(NET_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeNet(patch) {
  const next = { ...readNet(), ...patch };
  try {
    (tabMode() ? sessionStorage : localStorage).setItem(NET_KEY, JSON.stringify(next));
  } catch { /* noop */ }
  return next;
}

function uuid() {
  if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  let s = '';
  while (s.length < 20) s += Math.random().toString(36).slice(2);
  return s.slice(0, 20);
}

export function playerId() {
  const cur = readNet();
  if (cur.pid) return cur.pid;
  const pid = 'p' + uuid();
  writeNet({ pid });
  return pid;
}

export function setPlayerId(newPid) {
  const clean = String(newPid || '').trim();
  if (!clean) return playerId();
  writeNet({ pid: clean });
  return clean;
}

export function nickname() {
  return readNet().name || '';
}

export function setNickname(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 10);
  writeNet({ name: clean });
  return clean;
}

/* ---------- Firebase 부트 ---------- */
let fbPromise = null;
let fb = null;
let serverOffset = 0;

export function serverNow() {
  return Date.now() + serverOffset;
}

export async function ensureFirebase() {
  return firebase();
}

async function firebase() {
  if (fb) return fb;
  if (fbPromise) return fbPromise;
  fbPromise = (async () => {
    const [appMod, dbMod, authMod] = await Promise.all([
      import(`${SDK}/firebase-app.js`),
      import(`${SDK}/firebase-database.js`),
      import(`${SDK}/firebase-auth.js`),
    ]);
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FB_CONFIG);
    const db = dbMod.getDatabase(app);
    const auth = authMod.getAuth(app);

    try {
      dbMod.onValue(dbMod.ref(db, '.info/serverTimeOffset'), (snap) => {
        const v = Number(snap.val());
        if (Number.isFinite(v)) serverOffset = v;
      });
    } catch { /* noop */ }

    if (!auth.currentUser) {
      await new Promise((resolve) => {
        let done = false;
        const unsub = authMod.onAuthStateChanged(auth, (user) => {
          if (user && !done) {
            done = true;
            try { unsub(); } catch { /* noop */ }
            resolve();
          }
        });
        authMod.signInAnonymously(auth).catch(() => {
          if (!done) { done = true; try { unsub(); } catch { /* noop */ } resolve(); }
        });
        window.setTimeout(() => {
          if (!done) { done = true; try { unsub(); } catch { /* noop */ } resolve(); }
        }, 9000);
      });
    }
    fb = { app, db, auth, dbApi: dbMod, authApi: authMod };
    return fb;
  })();
  return fbPromise;
}

export function isOnlineReady() {
  return !!fb;
}

/* ---------- 방 코드 ---------- */
export function randomCode(len = 6) {
  let out = '';
  const buf = new Uint8Array(len);
  (window.crypto || {}).getRandomValues?.(buf);
  for (let i = 0; i < len; i += 1) {
    const n = buf[i] != null ? buf[i] : Math.floor(Math.random() * 256);
    out += CODE_ALPHABET[n % CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

/* ---------- 재접속용 방 세션 저장 (sessionStorage 'ma_room') ---------- */
export function saveRoomSession({ room, seat, role } = {}) {
  const code = normalizeCode(room);
  if (!code || !seat) return;
  const normRole = role || (seat === 'A' ? 'host' : (seat === 'SPEC' ? 'spectator' : 'guest'));
  try {
    sessionStorage.setItem(MA_ROOM_KEY, JSON.stringify({
      room: code,
      seat,
      role: normRole,
      updatedAt: Date.now(),
    }));
  } catch { /* noop */ }
}

export function readSavedRoomSession() {
  try {
    const raw = sessionStorage.getItem(MA_ROOM_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    const room = normalizeCode(obj.room || '');
    const seat = String(obj.seat || '').trim();
    const role = String(obj.role || '').trim();
    if (!room || !seat) return null;
    return { room, seat, role: role || (seat === 'A' ? 'host' : (seat === 'SPEC' ? 'spectator' : 'guest')), updatedAt: Number(obj.updatedAt) || 0 };
  } catch {
    return null;
  }
}

export function clearSavedRoomSession() {
  try { sessionStorage.removeItem(MA_ROOM_KEY); } catch { /* noop */ }
}

/* ---------- 세션 ---------- */
let session = null;
let stateSubTotal = 0;
let stateUnsubTotal = 0;

export function getNetStats() {
  return {
    activeSession: !!session,
    roomCode: session ? session.code : '',
    seat: session ? session.seat : '',
    isSpectator: !!(session && session.isSpectator),
    stateListeners: session ? session._l.state.length : 0,
    privListeners: session ? session._l.priv.length : 0,
    fbUnsubs: session ? session._unsubs.length : 0,
    stateSubTotal,
    stateUnsubTotal,
    stateBLeaks: session ? Math.max(0, session._l.state.length) : Math.max(0, stateSubTotal - stateUnsubTotal),
  };
}

export function currentSession() {
  return session;
}

export function hasSession() {
  return !!session;
}

function listeners() {
  return { meta: [], state: [], priv: [], specs: [], action: [], presence: [], leave: [], closed: [] };
}

function emit(list, ...args) {
  list.slice().forEach((fn) => {
    try { fn(...args); } catch (e) { console.warn('[net] listener', e); }
  });
}

/* 저장된 스냅샷 값 → 객체 ({d,t} 또는 문자열) */
function parseState(raw) {
  try {
    const body = (raw && typeof raw === 'object' && raw.d != null) ? raw.d : raw;
    const data = typeof body === 'string' ? JSON.parse(body) : body;
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * 방에 세션을 연다.
 * @param {{code:string, seat:'A'|'B', startHeartbeat?:boolean}} opts
 */
export async function openSession({ code, seat, initialMeta = null, restoredSnapshot = null, isReconnect = false }) {
  const { db, dbApi } = await firebase();
  const pid = playerId();
  const name = nickname() || '플레이어';

  if (session) closeSession({ silent: true, keepSaved: true });

  const base = `mind_arena/rooms/${code}`;
  const isSpec = seat === 'SPEC';
  const role = seat === 'A' ? 'host' : (isSpec ? 'spectator' : 'guest');
  const s = {
    code,
    seat,
    role,
    pid,
    name,
    isHost: seat === 'A',
    isSpectator: isSpec,
    isReconnect: !!isReconnect,
    restoredSnapshot: restoredSnapshot || null,
    meta: initialMeta ? { ...initialMeta } : {},
    status: (initialMeta && initialMeta.status) || 'lobby',
    opponent: { name: '', online: false, left: false },
    peers: {},
    spectatorCount: 0,
    _l: listeners(),
    _unsubs: [],
    _hb: 0,
    _closed: false,
  };
  s.onlineSeats = () => SEAT_ORDER.filter((st) => st === seat || (s.peers[st] && s.peers[st].online));

  const sub = (arr, fn) => {
    arr.push(fn);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  };

  s.onMetaChange = (fn) => sub(s._l.meta, fn);
  s.onSnapshot = (fn) => {
    stateSubTotal += 1;
    const rawOff = sub(s._l.state, fn);
    let released = false;
    const off = () => {
      if (released) return;
      released = true;
      stateUnsubTotal += 1;
      rawOff();
    };
    if (s.isHost) return off;
    // 게스트·관전자: 재접속 시 확보한 스냅샷이 있으면 즉시 전달하고, 누락 대비 1회 조회 + 재동기화 요청
    const deliver = (raw) => {
      if (s._closed || !s._l.state.includes(fn)) return;
      const data = parseState(raw);
      if (data) { try { fn(data, s); } catch (e) { console.warn('[net] snapshot', e); } }
    };
    if (s.restoredSnapshot) {
      Promise.resolve().then(() => deliver(s.restoredSnapshot));
    }
    firebase()
      .then(({ db: dbi, dbApi }) => dbApi.get(dbApi.ref(dbi, `${base}/stateB`)))
      .then((snap) => { if (snap && snap.exists()) deliver(snap.val()); })
      .catch(() => {});
    sendAction({ t: 'sync' }).catch(() => {});
    return off;
  };
  s.onAction = (fn) => sub(s._l.action, fn);
  s.onPrivate = (fn) => {
    const off = sub(s._l.priv, fn);
    if (s.isHost || s.isSpectator) return off;
    firebase()
      .then(({ db: dbi, dbApi }) => dbApi.get(dbApi.ref(dbi, `${base}/priv/${seat}`)))
      .then((snap) => {
        if (s._closed || !s._l.priv.includes(fn) || !snap || !snap.exists()) return;
        const data = parseState(snap.val());
        if (data) { try { fn(data, s); } catch (e) { console.warn('[net] priv', e); } }
      })
      .catch(() => {});
    return off;
  };
  s.onPresence = (fn) => sub(s._l.presence, fn);
  s.onSpectators = (fn) => sub(s._l.specs, fn);
  s.onLeave = (fn) => sub(s._l.leave, fn);
  s.onClosed = (fn) => sub(s._l.closed, fn);

  s.setNickname = (nm) => {
    s.name = setNickname(nm) || s.name;
  };

  /* --- 메타 --- */
  const metaRef = dbApi.ref(db, `${base}/meta`);
  s._unsubs.push(dbApi.onValue(metaRef, (snap) => {
    const v = snap.val() || {};
    s.meta = v;
    s.status = v.status || 'lobby';
    if (v.gameId) s.gameId = v.gameId;
    emit(s._l.meta, v, s);
    if (v.status === 'closed') {
      emit(s._l.closed, v);
      window.dispatchEvent(new CustomEvent('ma:room-closed'));
    }
  }));

  /* --- 접속 상태 --- */
  if (!s.isSpectator) {
    const beatRef = dbApi.ref(db, `${base}/beats/${seat}`);
    const writeBeat = () => {
      if (s._closed) return;
      dbApi.set(beatRef, { pid, name: s.name, ts: serverNow() }).catch(() => {});
    };
    writeBeat();
    try { dbApi.onDisconnect(beatRef).set({ pid, name: s.name, ts: 0 }); } catch { /* noop */ }
    s._hb = window.setInterval(writeBeat, HEARTBEAT_MS);
    const onVisibleBeat = () => { if (!document.hidden) writeBeat(); };
    const onNetOnline = () => { writeBeat(); clearNetStatus(); };
    document.addEventListener('visibilitychange', onVisibleBeat);
    window.addEventListener('pagehide', onVisibleBeat);
    window.addEventListener('online', onNetOnline);
    s._unsubs.push(() => {
      document.removeEventListener('visibilitychange', onVisibleBeat);
      window.removeEventListener('pagehide', onVisibleBeat);
      window.removeEventListener('online', onNetOnline);
    });
  } else {
    const specRef = dbApi.ref(db, `${base}/specs/${pid}`);
    const writeSpec = () => {
      if (s._closed) return;
      dbApi.set(specRef, { name: s.name, ts: serverNow() }).catch(() => {});
    };
    writeSpec();
    try { dbApi.onDisconnect(specRef).remove(); } catch { /* noop */ }
    s._hb = window.setInterval(writeSpec, HEARTBEAT_MS * 2);
    const onSpecOnline = () => { writeSpec(); clearNetStatus(); };
    window.addEventListener('online', onSpecOnline);
    s._unsubs.push(() => {
      window.removeEventListener('online', onSpecOnline);
    });
  }
  s._unsubs.push(dbApi.onValue(dbApi.ref(db, `${base}/specs`), (snap) => {
    const v = snap.val() || {};
    const now = serverNow();
    let cnt = 0;
    for (const row of Object.values(v)) {
      if (row && row.ts && (now - row.ts) < OFFLINE_MS) cnt += 1;
    }
    if (cnt !== s.spectatorCount) {
      s.spectatorCount = cnt;
      emit(s._l.specs, cnt, s);
    }
  }));
  let lastPubCount = -1;
  s._unsubs.push(dbApi.onValue(dbApi.ref(db, `${base}/beats`), (snap) => {
    const v = snap.val() || {};
    const mine = s.isSpectator ? {} : (v[seat] || {});
    const now = serverNow();
    const peers = {};
    for (const st of SEAT_ORDER) {
      const p = v[st] || {};
      peers[st] = {
        seat: st,
        name: p.name || '',
        online: !!p.ts && (now - p.ts) < OFFLINE_MS && (st === seat || p.pid !== mine.pid),
        left: !!p.ts && (now - p.ts) >= OFFLINE_MS,
        pid: p.pid || '',
      };
    }
    s.peers = peers;
    if (s.isSpectator) {
      const hostP = peers.A || { name: '', online: false, left: false, pid: '' };
      s.opponent = { name: hostP.name, online: hostP.online, left: hostP.left, pid: hostP.pid };
    } else {
      const oppSeat = seat === 'A' ? 'B' : 'A';
      const o = peers[oppSeat] || { name: '', online: false, left: false, pid: '' };
      const maxSeats = Number(s.meta && s.meta.maxSeats) || 2;
      const otherOnline = SEAT_ORDER.some((st) => st !== seat && peers[st] && peers[st].online);
      s.opponent = maxSeats > 2
        ? { ...o, online: otherOnline }
        : { name: o.name, online: o.online, left: o.left, pid: o.pid };
    }
    if (s.isHost && s.meta && s.meta.isPublic !== false && s.status !== 'closed') {
      const cnt = s.onlineSeats().length;
      if (cnt !== lastPubCount) {
        lastPubCount = cnt;
        syncPublicRoom(s.meta, cnt).catch(() => {});
      }
    }
    emit(s._l.presence, s.opponent, s);
    paintNetStatus(s.opponent);
  }));

  /* --- 게스트용 스냅샷 --- */
  s._unsubs.push(dbApi.onValue(dbApi.ref(db, `${base}/stateB`), (snap) => {
    const raw = snap.val();
    if (!raw) return;
    const data = parseState(raw);
    if (data) emit(s._l.state, data, s);
  }));

  /* --- 좌석별 비공개 채널 (비밀 역할 · 개인 단서 등, 관전자·타좌석 미구독) --- */
  if (!s.isHost && !s.isSpectator) {
    s._unsubs.push(dbApi.onValue(dbApi.ref(db, `${base}/priv/${seat}`), (snap) => {
      const raw = snap.val();
      if (!raw) return;
      const data = parseState(raw);
      if (data) emit(s._l.priv, data, s);
    }));
  }

  /* --- 호스트가 받는 게스트(B/C/D) 액션 (호스트만 구독·삭제해 다인 레이스 방지) --- */
  if (s.isHost) {
    const actsRef = dbApi.ref(db, `${base}/acts`);
    s._unsubs.push(dbApi.onChildAdded(actsRef, (snap) => {
      const v = snap.val() || {};
      const key = snap.key;
      if (key) dbApi.remove(dbApi.ref(db, `${base}/acts/${key}`)).catch(() => {});
      if (!v || v.seat === seat) return;
      if (v.ts && serverNow() - v.ts > 60000) return; // 오래된 액션 무시
      // 재동기화 요청 — 게임별 처리 없이 마지막 스냅샷(및 해당 게스트 좌석 비공개 데이터)을 다시 보낸다
      if (v.t === 'sync') {
        if (s.isHost && lastSnapshot && session === s) {
          dbApi.set(dbApi.ref(db, `${base}/stateB`), { d: JSON.stringify(lastSnapshot), t: serverNow() }).catch(() => {});
        }
        if (s.isHost && v.seat && v.seat !== 'A' && v.seat !== 'SPEC' && lastPrivBySeat[v.seat] && session === s) {
          dbApi.set(dbApi.ref(db, `${base}/priv/${v.seat}`), { d: JSON.stringify(lastPrivBySeat[v.seat]), t: serverNow() }).catch(() => {});
        }
        return;
      }
      if (v.seat === 'SPEC') return; // 관전자는 게임 액션을 보낼 수 없다
      emit(s._l.action, v, s);
    }));
  }

  session = s;
  if (s.isHost && restoredSnapshot) {
    lastSnapshot = restoredSnapshot;
  }
  saveRoomSession({ room: code, seat, role });
  clearNetStatus();
  if (!s.isHost) {
    // 게스트·관전자: 늦게 붙었을 때 최신 상태를 다시 받도록 요청
    window.setTimeout(() => { if (session === s && !s._closed) sendAction({ t: 'sync' }); }, 700);
  }
  return s;
}

export async function closeSession({ silent = false, keepSaved = false } = {}) {
  const s = session;
  if (!s) return;
  session = null;
  s._closed = true;
  if (!keepSaved) {
    clearSavedRoomSession();
    clearSavedTurnTimer(s.code);
  }
  resetPublishBuffer();
  clearNetStatus();
  window.clearInterval(s._hb);
  s._unsubs.forEach((fn) => { try { fn(); } catch { /* noop */ } });
  s._unsubs = [];
  if (s._l.state.length) {
    stateUnsubTotal += s._l.state.length;
    s._l.state.length = 0;
  }
  s._l.meta.length = 0;
  s._l.priv.length = 0;
  s._l.specs.length = 0;
  s._l.action.length = 0;
  s._l.presence.length = 0;
  s._l.closed.length = 0;
  try {
    if (!s.isSpectator) {
      const { db, dbApi } = await firebase();
      const beatRef = dbApi.ref(db, `mind_arena/rooms/${s.code}/beats/${s.seat}`);
      /* 내 접속 해제 예약은 반드시 먼저 취소한다.
         안 그러면 다음 사람이 같은 좌석에 앉은 뒤 이 연결이 끊길 때 남의 하트비트를 0으로 덮어쓴다. */
      try { await dbApi.onDisconnect(beatRef).cancel(); } catch { /* noop */ }
      await dbApi.remove(beatRef);
    } else {
      const { db, dbApi } = await firebase();
      const specRef = dbApi.ref(db, `mind_arena/rooms/${s.code}/specs/${s.pid}`);
      try { await dbApi.onDisconnect(specRef).cancel(); } catch { /* noop */ }
      await dbApi.remove(specRef);
    }
  } catch { /* noop */ }
  if (!silent) emit(s._l.leave, s);
  s._l.leave.length = 0;
}

/* ---------- 공개 방 목록 인덱싱 (mind_arena/leaderboard/__public_rooms) ---------- */
export async function syncPublicRoom(meta, onlineCount = 1) {
  if (!meta || !meta.code) return;
  if (meta.isPublic === false || meta.status === 'closed') {
    return removePublicRoom(meta.code);
  }
  try {
    const { db, dbApi } = await firebase();
    const ref = dbApi.ref(db, `${PUBLIC_ROOMS_PATH}/${meta.code}`);
    await dbApi.set(ref, {
      code: meta.code,
      gameId: meta.gameId || 'blackwhite',
      hostName: String(meta.hostName || '호스트').slice(0, 10),
      hostPid: meta.hostPid || '',
      hostAvatar: meta.hostAvatar || null,
      maxSeats: Math.max(2, Number(meta.maxSeats) || 2),
      onlineCount: Math.max(1, Number(onlineCount) || 1),
      stake: Math.max(0, Math.round(Number(meta.stake) || 0)),
      status: meta.status || 'lobby',
      updatedAt: serverNow(),
    });
    try { dbApi.onDisconnect(ref).remove(); } catch { /* noop */ }
  } catch (e) {
    console.warn('[net] syncPublicRoom', e);
  }
}

export async function removePublicRoom(code) {
  if (!code) return;
  try {
    const { db, dbApi } = await firebase();
    const ref = dbApi.ref(db, `${PUBLIC_ROOMS_PATH}/${code}`);
    try { dbApi.onDisconnect(ref).cancel(); } catch { /* noop */ }
    await dbApi.remove(ref);
  } catch { /* noop */ }
}

export async function fetchPublicRooms(limit = 16) {
  try {
    const { db: dbref, dbApi } = await firebase();
    const snap = await dbApi.get(dbApi.ref(dbref, PUBLIC_ROOMS_PATH));
    if (!snap.exists()) return [];
    const now = serverNow();
    const list = [];
    const stale = [];
    snap.forEach((child) => {
      const v = child.val();
      if (!v || !v.code || v.status === 'closed') { if (v && v.code) stale.push(v.code); return; }
      if (!v.updatedAt || (now - v.updatedAt) > PUBLIC_ROOM_TTL_MS) { stale.push(v.code); return; }
      list.push(v);
    });
    /* 유통기한이 지난 공개 방 항목은 목록에서 지우고 DB에서도 정리한다(유령 방 누적 방지) */
    if (stale.length) {
      stale.slice(0, 8).forEach((c) => { removePublicRoom(c).catch(() => {}); });
    }
    const rankOf = (r) => {
      if (r.status === 'lobby' && (r.onlineCount || 1) < (r.maxSeats || 2)) return 0;
      if (r.status === 'lobby') return 1;
      if (r.status === 'playing') return 2;
      return 3;
    };
    return list
      .sort((a, b) => (rankOf(a) - rankOf(b)) || ((b.updatedAt || 0) - (a.updatedAt || 0)))
      .slice(0, limit);
  } catch (e) {
    console.warn('[net] fetchPublicRooms', e);
    return [];
  }
}

/* ---------- 방 만들기 / 참여 / 관전 ---------- */
export async function createRoom({ gameId, seat = 'A', isPublic = true } = {}) {
  const { db, dbApi } = await firebase();
  const pid = playerId();
  const name = nickname() || '플레이어';

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomCode();
    const ref = dbApi.ref(db, `mind_arena/rooms/${code}`);
    const snap = await dbApi.get(ref);
    if (snap.exists()) continue;
    const maxSeats = defaultMaxSeatsFor(gameId);
    const av = myAvatar();
    const meta = {
      code,
      gameId: gameId || '',
      maxSeats,
      isPublic: isPublic !== false,
      status: 'lobby',
      hostName: name,
      hostPid: pid,
      hostAvatar: av,
      guestName: '',
      guestPid: '',
      seats: { A: { pid, name, ready: true, avatar: av } },
      createdAt: serverNow(),
      updatedAt: serverNow(),
    };
    await dbApi.set(ref, {
      meta,
      beats: { A: { pid, name, ts: serverNow() } },
    });
    if (meta.isPublic) await syncPublicRoom(meta, 1);
    return openSession({ code, seat: 'A', initialMeta: meta });
  }
  throw new Error('room_create_failed');
}

export async function roomExists(code) {
  const { db, dbApi } = await firebase();
  const snap = await dbApi.get(dbApi.ref(db, `mind_arena/rooms/${code}/meta`));
  return snap.exists() ? snap.val() : null;
}

export async function joinRoom(code) {
  const meta = await roomExists(code);
  if (!meta) return { ok: false, reason: 'not_found' };
  if (meta.status === 'closed') return { ok: false, reason: 'closed' };
  /* 이미 끝난 판은 새로 들어갈 수 없다(결과만 관전). 예전에는 'ended'가 입장을 막지 못해 끝난 방에 앉았다. */
  if (meta.status === 'ended') return { ok: false, reason: 'ended' };

  const { db, dbApi } = await firebase();
  const pid = playerId();
  const name = nickname() || '플레이어';

  const seatsMap = { ...(meta.seats || {}) };
  if (!seatsMap.A && meta.hostPid) seatsMap.A = { pid: meta.hostPid, name: meta.hostName || '호스트', ready: true };
  if (!seatsMap.B && meta.guestPid) seatsMap.B = { pid: meta.guestPid, name: meta.guestName || '게스트', ready: !!meta.guestReady };

  if (meta.hostPid === pid || (seatsMap.A && seatsMap.A.pid === pid)) {
    return { ok: false, reason: 'same_browser' };
  }

  const maxSeats = Math.max(2, Math.min(SEAT_ORDER.length, Number(meta.maxSeats) || defaultMaxSeatsFor(meta.gameId)));
  const candidates = SEAT_ORDER.slice(1, maxSeats);
  const beatsSnap = await dbApi.get(dbApi.ref(db, `mind_arena/rooms/${code}/beats`));
  const beats = beatsSnap.exists() ? (beatsSnap.val() || {}) : {};
  const now = serverNow();

  // 1) 이미 내 pid가 차지한 좌석이 있으면 그대로 재입장
  let assigned = candidates.find((st) => seatsMap[st] && seatsMap[st].pid === pid);
  if (!assigned && meta.status === 'playing') {
    return { ok: false, reason: 'playing', canSpectate: true };
  }
  // 2) 빈 좌석 또는 오프라인(45초 초과) 좌석 탐색
  if (!assigned) {
    assigned = candidates.find((st) => {
      const info = seatsMap[st];
      if (!info || !info.pid) return true;
      const ts = (beats[st] && beats[st].ts) || 0;
      return (now - ts) >= OFFLINE_MS;
    });
  }
  if (!assigned) return { ok: false, reason: 'full', canSpectate: true };

  const av = myAvatar();
  const seatObj = { pid, name, ready: false, avatar: av };
  const patch = {
    [`seats/${assigned}`]: seatObj,
    updatedAt: serverNow(),
  };
  if (assigned === 'B') {
    patch.guestName = name;
    patch.guestPid = pid;
    patch.guestAvatar = av;
  }
  await dbApi.update(dbApi.ref(db, `mind_arena/rooms/${code}/meta`), patch);
  const nextMeta = {
    ...meta,
    ...(assigned === 'B' ? { guestName: name, guestPid: pid } : {}),
    seats: { ...seatsMap, [assigned]: seatObj },
  };
  const s = await openSession({ code, seat: assigned, initialMeta: nextMeta });
  return { ok: true, session: s, meta: nextMeta };
}

export async function joinAsSpectator(code) {
  const meta = await roomExists(code);
  if (!meta) return { ok: false, reason: 'not_found' };
  if (meta.status === 'closed') return { ok: false, reason: 'closed' };
  const s = await openSession({ code, seat: 'SPEC', initialMeta: meta });
  return { ok: true, session: s, meta };
}

export async function resumeRoomDetailed(code) {
  const cleanCode = normalizeCode(code);
  if (!cleanCode) return { ok: false, reason: 'not_found', session: null };
  const meta = await roomExists(cleanCode);
  if (!meta) {
    clearSavedRoomSession();
    return { ok: false, reason: 'not_found', session: null };
  }
  if (meta.status === 'closed' || meta.status === 'ended') {
    clearSavedRoomSession();
    clearSavedTurnTimer(cleanCode);
    return { ok: false, reason: meta.status, session: null, meta };
  }
  const pid = playerId();
  const saved = readSavedRoomSession();
  let seat = '';
  if (meta.hostPid === pid) seat = 'A';
  else if (meta.guestPid === pid) seat = 'B';
  else {
    const seatsMap = meta.seats || {};
    for (const st of SEAT_ORDER) {
      if (seatsMap[st] && seatsMap[st].pid === pid) {
        seat = st;
        break;
      }
    }
  }
  if (!seat && saved && saved.room === cleanCode && (saved.role === 'spectator' || saved.seat === 'SPEC')) {
    seat = 'SPEC';
  }
  if (!seat) return { ok: false, reason: 'unauthorized', session: null, meta };

  let restoredSnapshot = null;
  if (meta.status === 'playing') {
    try {
      const { db, dbApi } = await firebase();
      const snap = await dbApi.get(dbApi.ref(db, `mind_arena/rooms/${cleanCode}/stateB`));
      if (snap && snap.exists()) restoredSnapshot = parseState(snap.val());
    } catch { /* noop */ }
  }
  const s = await openSession({
    code: cleanCode,
    seat,
    initialMeta: meta,
    restoredSnapshot,
    isReconnect: true,
  });
  return { ok: true, reason: 'ok', session: s, meta };
}

export async function resumeRoom(code) {
  const res = await resumeRoomDetailed(code);
  return res.ok ? res.session : null;
}

/* ---------- 방 갱신 ---------- */
export async function patchMeta(patch) {
  if (!session) return;
  const { db, dbApi } = await firebase();
  await dbApi.update(dbApi.ref(db, `mind_arena/rooms/${session.code}/meta`), {
    ...patch,
    updatedAt: Date.now(),
  });
  if (session.isHost) {
    const merged = { ...(session.meta || {}), ...patch, code: session.code };
    syncPublicRoom(merged, session.onlineSeats ? session.onlineSeats().length : 1).catch(() => {});
  }
}

export async function startGame({ gameId, settings, stake = 0, maxSeats = null }) {
  if (!session) return;
  resetPublishBuffer();
  clearSavedTurnTimer(session.code);
  const { db, dbApi } = await firebase();
  const base = `mind_arena/rooms/${session.code}`;
  await Promise.all([
    dbApi.remove(dbApi.ref(db, `${base}/stateB`)).catch(() => {}),
    dbApi.remove(dbApi.ref(db, `${base}/priv`)).catch(() => {}),
    dbApi.remove(dbApi.ref(db, `${base}/acts`)).catch(() => {}),
  ]);
  const patch = {
    gameId: gameId || session.meta.gameId || '',
    settings: settings == null ? '' : JSON.stringify(settings),
    stake: Math.max(0, Math.round(Number(stake) || 0)),
    status: 'playing',
    guestReady: false,
    result: '',
    abandon: '',
    startedAt: serverNow(),
    updatedAt: serverNow(),
  };
  if (maxSeats != null) patch.maxSeats = Math.max(2, Math.min(SEAT_ORDER.length, Number(maxSeats) || 2));
  const seatsMap = (session.meta && session.meta.seats) || {};
  for (const st of SEAT_ORDER.slice(1)) {
    if (seatsMap[st] && seatsMap[st].pid) patch[`seats/${st}/ready`] = false;
  }
  await dbApi.update(dbApi.ref(db, `${base}/meta`), patch);
  if (session.isHost) {
    const merged = { ...(session.meta || {}), ...patch, code: session.code };
    syncPublicRoom(merged, session.onlineSeats ? session.onlineSeats().length : 1).catch(() => {});
  }
}

export async function endGame(result, expectedCode = null) {
  if (!session) return;
  if (expectedCode && session.code !== expectedCode) return;
  const code = session.code;
  const { db, dbApi } = await firebase();
  if (!session || session.code !== code) return;
  await dbApi.update(dbApi.ref(db, `mind_arena/rooms/${code}/meta`), {
    status: 'ended',
    result: JSON.stringify(result || {}),
    endedAt: serverNow(),
    updatedAt: serverNow(),
  });
  if (session && session.code === code && session.isHost) {
    const merged = { ...(session.meta || {}), status: 'ended', code };
    syncPublicRoom(merged, session.onlineSeats ? session.onlineSeats().length : 1).catch(() => {});
  }
}

export async function backToLobby() {
  if (!session || session.isSpectator) return;
  resetPublishBuffer();
  clearSavedTurnTimer(session.code);
  const { db, dbApi } = await firebase();
  const base = `mind_arena/rooms/${session.code}`;
  await Promise.all([
    dbApi.remove(dbApi.ref(db, `${base}/stateB`)).catch(() => {}),
    dbApi.remove(dbApi.ref(db, `${base}/priv`)).catch(() => {}),
    dbApi.remove(dbApi.ref(db, `${base}/acts`)).catch(() => {}),
  ]);
  const patch = { status: 'lobby', result: '', abandon: '', guestReady: false };
  const seatsMap = (session.meta && session.meta.seats) || {};
  for (const st of SEAT_ORDER.slice(1)) {
    if (seatsMap[st] && seatsMap[st].pid) patch[`seats/${st}/ready`] = false;
  }
  await patchMeta(patch);
}

export async function closeRoom() {
  const s = session;
  if (!s) return;
  const code = s.code;
  await closeSession({ silent: true });
  await removePublicRoom(code);
  try {
    const { db, dbApi } = await firebase();
    await dbApi.update(dbApi.ref(db, `mind_arena/rooms/${code}/meta`), {
      status: 'closed',
      updatedAt: serverNow(),
    });
  } catch { /* noop */ }
}

/* ---------- 상태 · 액션 ---------- */
export function settingsOf(meta) {
  if (!meta) return {};
  if (!meta.settings) return {};
  try {
    return typeof meta.settings === 'string' ? JSON.parse(meta.settings) : meta.settings;
  } catch {
    return {};
  }
}

export function resultOf(meta) {
  if (!meta || !meta.result) return null;
  try {
    return typeof meta.result === 'string' ? JSON.parse(meta.result) : meta.result;
  } catch {
    return null;
  }
}

let lastPublish = 0;
let publishTimer = 0;
let pendingPublish = null;
let lastSnapshot = null;
let lastPrivBySeat = {};

function resetPublishBuffer() {
  if (publishTimer) {
    window.clearTimeout(publishTimer);
    publishTimer = 0;
  }
  pendingPublish = null;
  lastSnapshot = null;
  lastPrivBySeat = {};
}

/** 상대 접속 상태 고정 배너 (게임 화면 공통) */
function paintNetStatus(opp) {
  const old = document.getElementById('net-status');
  /* 게임 화면에서만 고정 배너를 띄운다(허브·대기실에 지난 방의 끊김 배너가 남지 않도록) */
  const onGame = /^#\/game\//.test(location.hash || '');
  if (!onGame) {
    if (old) old.remove();
    return;
  }
  let shouldShow = false;
  let text = '상대 연결이 끊겼습니다 — 재접속을 기다리는 중…';
  if (session && opp) {
    if (session.isSpectator) {
      shouldShow = !(session.peers && session.peers.A && session.peers.A.online);
      text = '호스트 연결이 잠시 끊겼습니다 — 중계 재연결 중…';
    } else {
      const maxSeats = Number(session.meta && session.meta.maxSeats) || 2;
      if (maxSeats > 2) {
        if (!session.isHost) {
          shouldShow = !(session.peers && session.peers.A && session.peers.A.online);
        } else {
          const seatsMap = (session.meta && session.meta.seats) || {};
          const hasOtherHuman = SEAT_ORDER.some((st) => st !== 'A' && seatsMap[st] && seatsMap[st].pid);
          shouldShow = hasOtherHuman && !opp.online;
        }
      } else {
        shouldShow = !opp.online && (!!opp.pid || session.status === 'playing');
      }
    }
  }
  if (!shouldShow) {
    if (old) old.remove();
    return;
  }
  const el = old || document.createElement('div');
  el.id = 'net-status';
  el.className = 'online-alert net-fixed';
  el.textContent = text;
  if (!old) document.body.appendChild(el);
}

export function clearNetStatus() {
  const el = document.getElementById('net-status');
  if (el) el.remove();
}

/** 호스트: 게스트 화면용 스냅샷 게시 (짧게 디바운스) */
export function publishState(snapshot) {
  if (!session || !session.isHost) return;
  lastSnapshot = snapshot;
  pendingPublish = snapshot;
  const now = Date.now();
  const wait = Math.max(0, 90 - (now - lastPublish));
  if (publishTimer) return;
  publishTimer = window.setTimeout(async () => {
    publishTimer = 0;
    const data = pendingPublish;
    pendingPublish = null;
    if (!session || !data) return;
    lastPublish = Date.now();
    try {
      const { db, dbApi } = await firebase();
      await dbApi.set(dbApi.ref(db, `mind_arena/rooms/${session.code}/stateB`), {
        d: JSON.stringify(data),
        t: Date.now(),
      });
    } catch (e) { console.warn('[net] publish failed', e); }
  }, wait);
}

export function flushPublish(snapshot) {
  if (!session || !session.isHost) return;
  if (snapshot) {
    lastSnapshot = snapshot;
    pendingPublish = snapshot;
  }
  if (!pendingPublish) return;
  if (publishTimer) {
    window.clearTimeout(publishTimer);
    publishTimer = 0;
  }
  const data = pendingPublish;
  pendingPublish = null;
  lastPublish = Date.now();
  firebase().then(({ db, dbApi }) => {
    dbApi.set(dbApi.ref(db, `mind_arena/rooms/${session.code}/stateB`), { d: JSON.stringify(data), t: Date.now() }).catch(() => {});
  });
}

/** 호스트: 특정 좌석 전용 비공개 상태 게시 (비밀 역할·조사 결과 등) */
export function publishPrivate(seat, data) {
  if (!session || !session.isHost || !seat || seat === 'A' || seat === 'SPEC') return;
  lastPrivBySeat[seat] = data;
  firebase().then(({ db, dbApi }) => {
    dbApi.set(dbApi.ref(db, `mind_arena/rooms/${session.code}/priv/${seat}`), {
      d: JSON.stringify(data),
      t: Date.now(),
    }).catch(() => {});
  });
}

/** 게스트: 호스트에게 액션 전달 (관전자는 sync만 허용) */
export async function sendAction(action) {
  if (!session) return;
  if (session.isSpectator && (!action || action.t !== 'sync')) return;
  try {
    const { db, dbApi } = await firebase();
    await dbApi.push(dbApi.ref(db, `mind_arena/rooms/${session.code}/acts`), {
      ...action,
      seat: session.seat,
      ts: serverNow(),
    });
  } catch (e) {
    console.warn('[net] action failed', e);
  }
}

/* ---------- 방 실시간 채팅 · 이모티콘 ---------- */
export async function sendRoomChat({ kind = 'text', text = '', avatar = null } = {}) {
  if (!session) return;
  const clean = String(text || '').trim().slice(0, 60);
  if (!clean) return;
  try {
    const { db, dbApi } = await firebase();
    await dbApi.push(dbApi.ref(db, `mind_arena/rooms/${session.code}/chat`), {
      seat: session.seat,
      pid: session.pid || '',
      isSpectator: !!session.isSpectator,
      name: session.name || '플레이어',
      avatar: avatar || myAvatar(),
      kind: kind === 'emote' ? 'emote' : 'text',
      text: clean,
      ts: serverNow(),
    });
  } catch (e) {
    console.warn('[net] chat send failed', e);
  }
}

export function watchRoomChat(fn) {
  const s = session;
  if (!s || typeof fn !== 'function') return () => {};
  let dead = false;
  let off = null;
  firebase().then(({ db, dbApi }) => {
    if (dead || session !== s) return;
    const chatRef = dbApi.ref(db, `mind_arena/rooms/${s.code}/chat`);
    off = dbApi.onChildAdded(chatRef, (snap) => {
      if (dead) return;
      const v = snap.val();
      if (v) {
        try { fn(v, snap.key); } catch (e) { console.warn('[net] chat cb', e); }
      }
    });
  }).catch(() => {});
  return () => {
    dead = true;
    if (typeof off === 'function') { try { off(); } catch { /* noop */ } }
  };
}

/* ---------- 개발/QA 모드 (?dev=1 시 Firebase 랭킹·기록 전송 스킵) ---------- */
export function isDevMode() {
  try {
    const q = new URLSearchParams(window.location.search);
    return q.get('dev') === '1' || q.get('dev') === 'true';
  } catch {
    return false;
  }
}

/* ---------- 온라인 랭킹 ---------- */
export async function recordLeaderboard({ pid, name, win, loss, draw, points = null, delta = 0 }) {
  if (!pid || isDevMode()) return;
  try {
    const { db, dbApi } = await firebase();
    await dbApi.runTransaction(dbApi.ref(db, `mind_arena/leaderboard/${pid}`), (cur) => {
      const e = cur && typeof cur === 'object' ? cur : {};
      const streak = win ? ((e.streak || 0) + 1) : (draw ? (e.streak || 0) : 0);
      const nextPoints = points != null && Number.isFinite(Number(points))
        ? Math.max(0, Math.round(Number(points)))
        : Math.max(0, (e.points != null ? e.points : 1000) + (Number(delta) || 0));
      return {
        name: String(name || e.name || '플레이어').slice(0, 10),
        wins: (e.wins || 0) + (win ? 1 : 0),
        losses: (e.losses || 0) + (loss ? 1 : 0),
        draws: (e.draws || 0) + (draw ? 1 : 0),
        games: (e.games || 0) + 1,
        streak,
        best: Math.max(e.best || 0, streak),
        points: nextPoints,
        netPoints: (e.netPoints || 0) + (Number(delta) || 0),
        updatedAt: serverNow(),
      };
    });
  } catch (e) {
    console.warn('[net] leaderboard failed', e);
  }
}

export async function fetchLeaderboard(limit = 20) {
  const { db, dbApi } = await firebase();
  const snap = await dbApi.get(dbApi.ref(db, 'mind_arena/leaderboard'));
  const rows = [];
  snap.forEach((child) => {
    if (String(child.key || '').startsWith('__')) return;
    const v = child.val() || {};
    const games = v.games || 0;
    const wins = v.wins || 0;
    rows.push({
      pid: child.key,
      ...v,
      points: v.points != null ? v.points : 1000,
      winRate: games ? wins / games : 0,
    });
  });
  return rows
    .sort((a, b) => (b.points - a.points)
      || (b.winRate - a.winRate)
      || ((b.games || 0) - (a.games || 0))
      || ((a.updatedAt || 0) - (b.updatedAt || 0)))
    .slice(0, limit);
}

/* ---------- 초대 링크 ---------- */
export function inviteLink(code) {
  const url = new URL(location.href);
  url.hash = '';
  url.search = `?room=${code}`;
  return url.toString();
}

/* ---------- 진단·소크 테스트용 내부 훅 (읽기 + Firebase offline/online 주입) ---------- */
if (typeof window !== 'undefined') {
  window.__maNet = {
    getStats: getNetStats,
    session: () => session,
    readSavedRoom: readSavedRoomSession,
    clearNetStatus,
    async setOffline(offline) {
      const { db, dbApi } = await firebase();
      if (offline) {
        if (typeof dbApi.goOffline === 'function') dbApi.goOffline(db);
        const onGame = /^#\/game\//.test(location.hash || '');
        if (onGame && !document.getElementById('net-status')) {
          const el = document.createElement('div');
          el.id = 'net-status';
          el.className = 'online-alert net-fixed';
          el.textContent = '연결이 끊겼습니다 — 재연결 중…';
          document.body.appendChild(el);
        }
      } else {
        if (typeof dbApi.goOnline === 'function') dbApi.goOnline(db);
        clearNetStatus();
      }
    },
  };
}
