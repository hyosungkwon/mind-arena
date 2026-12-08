/* ==========================================================================
   core/auth.js — Google 계정 연동 & 멀티 기기 클라우드 동기화 (v7.9.0)
   · 설계: docs/design-public-launch.md §1
   · 익명 로그인 유지 + 선택적 Google 계정 무손실 승격(linkWithPopup 우선)
   · Firebase 경로는 mind_arena/leaderboard/__accounts & __profiles 만 사용
   · 실패·취소 시 로컬 전적/pid 일절 무변경(롤백 보장)
   ========================================================================== */

import { loadState, saveState } from './store.js';
import { ensureFirebase, playerId, setPlayerId, nickname, setNickname, serverNow } from './net.js';
import { loadWallet } from './wallet.js';
import { loadMySeason } from './season.js';
import { syncWardrobeCloud } from './avatar.js';
import { esc, toast, openModal } from './ui.js';
import { sfx } from './sfx.js';

const AUTH_CACHE_KEY = 'mind_arena_auth_v1';
const BACKUP_KEY = 'mind_arena_upgrade_backup_v1';
const ACCOUNTS_PATH = 'mind_arena/leaderboard/__accounts';
const PROFILES_PATH = 'mind_arena/leaderboard/__profiles';

function readAuthCache() {
  try {
    const raw = localStorage.getItem(AUTH_CACHE_KEY);
    return raw ? JSON.parse(raw) : { linked: false };
  } catch {
    return { linked: false };
  }
}

function writeAuthCache(patch) {
  const next = { ...readAuthCache(), ...patch };
  try { localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(next)); } catch { /* noop */ }
  try { window.dispatchEvent(new CustomEvent('ma:auth-change', { detail: next })); } catch { /* noop */ }
  return next;
}

export function getAccountState() {
  return readAuthCache();
}

/** 승격/계정 전환 전 로컬 전적·설정을 별도 키에 안전 백업 */
export function backupLocalBeforeUpgrade() {
  try {
    const snap = {
      at: Date.now(),
      pid: playerId(),
      nick: nickname(),
      state: loadState(),
    };
    localStorage.setItem(BACKUP_KEY, JSON.stringify(snap));
    return true;
  } catch {
    return false;
  }
}

/** 현재 기기 로컬 전적·즐겨찾기·설정을 클라우드 프로필에 저장 */
export async function syncProfileToCloud(pid = playerId()) {
  if (!pid) return { ok: false };
  try {
    const { db, dbApi } = await ensureFirebase();
    const st = loadState();
    const payload = {
      pid,
      nick: nickname() || (st.players && st.players.me) || '나',
      players: {
        me: (st.players && st.players.me) || '나',
        look: (st.players && st.players.look) || null,
      },
      prefs: {
        favorites: Array.isArray(st.prefs && st.prefs.favorites) ? st.prefs.favorites.slice(0, 80) : [],
        lobbyView: (st.prefs && st.prefs.lobbyView) || 'compact',
        sound: st.prefs ? st.prefs.sound !== false : true,
        bgm: !!(st.prefs && st.prefs.bgm),
        originalNames: !!(st.prefs && st.prefs.originalNames),
      },
      history: Array.isArray(st.history) ? st.history.slice(-200) : [],
      updatedAt: serverNow(),
    };
    await dbApi.set(dbApi.ref(db, `${PROFILES_PATH}/${pid}`), payload);
    writeAuthCache({ lastSyncAt: Date.now() });
    return { ok: true, count: payload.history.length };
  } catch (e) {
    console.warn('[auth] syncProfileToCloud', e);
    return { ok: false, error: e };
  }
}

/** 클라우드 프로필을 불러와 로컬 전적·즐겨찾기와 무손실 합집합 병합 */
export async function pullAndMergeProfile(pid = playerId()) {
  if (!pid) return { ok: false, merged: 0 };
  try {
    const { db, dbApi } = await ensureFirebase();
    const snap = await dbApi.get(dbApi.ref(db, `${PROFILES_PATH}/${pid}`));
    if (!snap.exists()) return { ok: true, merged: 0 };
    const remote = snap.val() || {};
    const local = loadState();

    // 1) 전적 합집합 (id 기준 중복 제거, 시간순 정렬, 최대 300건)
    const byId = new Map();
    for (const m of (local.history || [])) {
      if (m && m.id) byId.set(m.id, m);
    }
    let added = 0;
    for (const m of (remote.history || [])) {
      if (m && m.id && !byId.has(m.id)) {
        byId.set(m.id, m);
        added += 1;
      }
    }
    const mergedHistory = Array.from(byId.values())
      .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
      .slice(-300);

    // 2) 즐겨찾기 합집합
    const localFav = Array.isArray(local.prefs && local.prefs.favorites) ? local.prefs.favorites : [];
    const remoteFav = Array.isArray(remote.prefs && remote.prefs.favorites) ? remote.prefs.favorites : [];
    const mergedFav = [...new Set([...localFav, ...remoteFav])];

    // 3) 닉네임·아바타 look 보존 (로컬이 기본값 '나'이면 원격 채택)
    const nextPlayers = {
      ...local.players,
      me: (local.players && local.players.me && local.players.me !== '나')
        ? local.players.me
        : ((remote.players && remote.players.me) || '나'),
      look: (remote.players && remote.players.look) || (local.players && local.players.look),
    };

    const nextState = {
      ...local,
      players: nextPlayers,
      prefs: {
        ...local.prefs,
        favorites: mergedFav,
      },
      history: mergedHistory,
    };
    saveState(nextState);
    if (remote.nick && !nickname()) setNickname(remote.nick);

    // 지갑·시즌·의상실 클라우드도 함께 갱신
    await Promise.all([
      loadWallet(true).catch(() => {}),
      loadMySeason().catch(() => {}),
      syncWardrobeCloud().catch(() => {}),
    ]);
    writeAuthCache({ lastSyncAt: Date.now() });
    return { ok: true, merged: added, total: mergedHistory.length };
  } catch (e) {
    console.warn('[auth] pullAndMergeProfile', e);
    return { ok: false, merged: 0, error: e };
  }
}

async function completeGoogleSwitch(user) {
  const { db, dbApi } = await ensureFirebase();
  const accRef = dbApi.ref(db, `${ACCOUNTS_PATH}/${user.uid}`);
  const snap = await dbApi.get(accRef);
  let targetPid = playerId();
  if (snap.exists() && snap.val() && snap.val().pid) {
    targetPid = String(snap.val().pid);
    if (targetPid !== playerId()) {
      backupLocalBeforeUpgrade();
      setPlayerId(targetPid);
    }
  } else {
    await dbApi.set(accRef, {
      pid: targetPid,
      provider: 'google',
      email: user.email || '',
      displayName: user.displayName || '',
      linkedAt: serverNow(),
    });
  }
  const pulled = await pullAndMergeProfile(targetPid);
  await syncProfileToCloud(targetPid);
  writeAuthCache({
    linked: true,
    uid: user.uid,
    pid: targetPid,
    email: user.email || '',
    displayName: user.displayName || '',
    lastSyncAt: Date.now(),
  });
  return { ok: true, pid: targetPid, merged: pulled.merged || 0 };
}

function promptAlreadyLinkedSwitch(credential) {
  return new Promise((resolve) => {
    const api = openModal({
      kicker: 'GOOGLE ACCOUNT · 기존 계정 발견',
      title: '이미 연동된 Google 계정입니다',
      body: `<p style="margin:0;color:var(--ink-dim);font-size:14px;line-height:1.68">
        이 Google 계정은 이미 다른 기기에서 <b>MIND ARENA</b>와 연동되어 있습니다.<br><br>
        <b>기존 계정 불러오기</b>를 선택하면 현재 기기 기록을 안전 백업한 뒤 기존 계정의 <b>포인트·아바타·전적</b>을 합집합으로 병합해 복원합니다.
      </p>`,
      foot: `<button class="btn btn-ghost" data-ga="cancel" type="button">취소 (익명 유지)</button>
             <button class="btn btn-gold" data-ga="load" type="button">기존 계정 불러오기</button>`,
    });
    let decided = false;
    api.setOnClose(() => { if (!decided) resolve(false); });
    api.foot.querySelector('[data-ga="cancel"]').addEventListener('click', () => {
      sfx.tap(); decided = true; api.close(); resolve(false);
    });
    api.foot.querySelector('[data-ga="load"]').addEventListener('click', async () => {
      sfx.tap(); decided = true; api.close();
      try {
        const { auth, authApi } = await ensureFirebase();
        const res = credential && authApi.signInWithCredential
          ? await authApi.signInWithCredential(auth, credential)
          : await authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider());
        if (res && res.user) {
          const out = await completeGoogleSwitch(res.user);
          toast(`✅ Google 계정 복원 완료! (전적 ${out.merged > 0 ? `+${out.merged}건 병합` : '동기화됨'})`, 2800);
          resolve(true);
          return;
        }
      } catch (e) {
        console.warn('[auth] switch existing', e);
        toast('기존 계정 전환에 실패했습니다. 현재 익명 데이터는 안전하게 유지됩니다.', 2600);
      }
      resolve(false);
    });
  });
}

/** 익명 계정 → Google 영구 계정 무손실 승격 (또는 이미 연동 시 즉시 동기화) */
export async function linkOrSignInGoogle() {
  backupLocalBeforeUpgrade();
  try {
    const { auth, authApi } = await ensureFirebase();
    if (!authApi || !authApi.GoogleAuthProvider) {
      toast('현재 환경에서는 Google 인증 모듈을 사용할 수 없습니다', 2400);
      return { ok: false, reason: 'no_sdk' };
    }

    // 이미 Google 연동 상태면 즉시 양방향 동기화
    if (auth.currentUser && !auth.currentUser.isAnonymous) {
      const pulled = await pullAndMergeProfile(playerId());
      await syncProfileToCloud(playerId());
      toast(`☁️ 클라우드 동기화 완료! (총 ${pulled.total || loadState().history.length}전)`, 2200);
      return { ok: true, synced: true };
    }

    const provider = new authApi.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    try {
      const res = auth.currentUser && authApi.linkWithPopup
        ? await authApi.linkWithPopup(auth.currentUser, provider)
        : await authApi.signInWithPopup(auth, provider);
      if (res && res.user) {
        const out = await completeGoogleSwitch(res.user);
        toast(`✅ Google 계정 연동 완료! (${res.user.email || '동기화 활성'})`, 2800);
        return out;
      }
    } catch (err) {
      const code = (err && err.code) || '';
      if (code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use') {
        const cred = authApi.GoogleAuthProvider.credentialFromError
          ? authApi.GoogleAuthProvider.credentialFromError(err)
          : null;
        const ok = await promptAlreadyLinkedSwitch(cred);
        return { ok };
      }
      if (code === 'auth/operation-not-allowed') {
        toast('Firebase 콘솔(Authentication → Google) 활성화 후 바로 연동할 수 있습니다', 3600);
        return { ok: false, reason: 'provider_disabled' };
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        toast('연동을 취소했습니다 (기존 기록은 그대로 유지됩니다)', 2000);
        return { ok: false, reason: 'cancelled' };
      }
      if (code === 'auth/popup-blocked') {
        toast('브라우저 팝업이 차단되었습니다. 팝업 허용 후 다시 시도해 주세요', 2800);
        return { ok: false, reason: 'popup_blocked' };
      }
      console.warn('[auth] google link error', err);
      toast('Google 연동 중 오류가 발생했습니다 (기존 기록 유지됨)', 2600);
      return { ok: false, reason: code || 'unknown' };
    }
  } catch (e) {
    console.warn('[auth] init error', e);
    toast('네트워크 연결을 확인해 주세요', 2200);
    return { ok: false };
  }
  return { ok: false };
}

/** 이 기기에서 Google 세션만 해제(로컬 전적은 삭제하지 않음) */
export async function signOutGoogleToAnon() {
  try {
    const { auth, authApi } = await ensureFirebase();
    if (authApi.signOut) await authApi.signOut(auth);
    if (authApi.signInAnonymously) await authApi.signInAnonymously(auth).catch(() => {});
  } catch { /* noop */ }
  writeAuthCache({ linked: false, email: '', displayName: '', uid: '' });
  toast('이 기기에서 Google 연동을 해제했습니다 (로컬 기록 유지)', 2200);
}

let autoSyncTimer = 0;
export function initAuthSync() {
  window.addEventListener('ma:match-recorded', () => {
    const acc = readAuthCache();
    if (!acc.linked) return;
    window.clearTimeout(autoSyncTimer);
    autoSyncTimer = window.setTimeout(() => {
      syncProfileToCloud(playerId()).catch(() => {});
    }, 1500);
  });
}
