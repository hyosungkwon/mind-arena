/* ==========================================================================
   store.js — localStorage 상태 저장소
   ========================================================================== */

import { normalizeAvatarV2, migrateWardrobeV1ToV2 } from './avatar2-parts.js';
import { normalizeLook } from './avatar-skins.js';

const KEY = 'mind_arena_v1';

export const DEFAULT_STATE = {
  version: 1,
  players: {
    me: '나',
    p1: '플레이어 1',
    p2: '플레이어 2',
  },
  history: [],
  prefs: {
    sound: true,
    bgm: false,
    lastGame: 'blackwhite',
    lastPersona: 'cautious',
    lastBotLevel: 'normal',
    match: {},
    hiddenRules: {},
    favorites: [],
    originalNames: false,
  },
};

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function storage() {
  try {
    const s = window.localStorage;
    const probe = '__ma_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

let memo = null;

export function loadState() {
  if (memo) return memo;
  const s = storage();
  let parsed = null;
  if (s) {
    try {
      const raw = s.getItem(KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const base = clone(DEFAULT_STATE);
  const needsAvatarMigration = !!(parsed && parsed.players && (
    (parsed.players.avatar && parsed.players.avatar.version !== 2)
    || (parsed.players.wardrobe && !Array.isArray(parsed.players.wardrobe.parts))
    || !parsed.players.look
  ));
  memo = normalize(parsed, base);
  if (needsAvatarMigration) saveState(memo);
  return memo;
}

function normalize(saved, base) {
  if (!saved || typeof saved !== 'object') return base;
  const out = { ...base, ...saved };
  out.players = { ...base.players, ...(saved.players || {}) };
  if (out.players.avatar && out.players.avatar.version !== 2) {
    out.players.avatar = normalizeAvatarV2(out.players.avatar);
  }
  if (out.players.wardrobe) {
    out.players.wardrobe = migrateWardrobeV1ToV2(out.players.wardrobe);
  }
  // v4.7.0 — players.look(스킨·모자)을 1회 만든다. 기존 avatar·wardrobe 는 그대로 보존.
  out.players.look = normalizeLook(out.players.look || out.players.avatar);
  out.prefs = { ...base.prefs, ...(saved.prefs || {}) };
  out.prefs.hiddenRules = (out.prefs.hiddenRules && typeof out.prefs.hiddenRules === 'object') ? { ...out.prefs.hiddenRules } : {};
  out.prefs.favorites = Array.isArray(out.prefs.favorites)
    ? [...new Set(out.prefs.favorites.filter((x) => typeof x === 'string'))]
    : [];
  out.history = Array.isArray(saved.history) ? saved.history.filter(isMatch).slice(-300) : [];
  out.version = 1;
  return out;
}

function isMatch(m) {
  return m && typeof m === 'object' && typeof m.gameId === 'string'
    && (m.winner === 'A' || m.winner === 'B' || m.winner === 'draw');
}

export function saveState(state) {
  memo = state;
  const s = storage();
  if (!s) return;
  try {
    s.setItem(KEY, JSON.stringify(state));
  } catch {
    /* 저장 공간 부족/차단 → 무시 */
  }
}

export function update(fn) {
  const state = loadState();
  const next = fn(state) || state;
  saveState(next);
  return next;
}

export function addMatch(match) {
  const entry = {
    id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6),
    ts: Date.now(),
    ...match,
  };
  const next = update((state) => {
    state.history.push(entry);
    if (state.history.length > 300) state.history = state.history.slice(-300);
    return state;
  });
  try {
    window.dispatchEvent(new CustomEvent('ma:match-recorded', { detail: entry }));
  } catch { /* noop */ }
  return next;
}

export function clearHistory() {
  return update((state) => {
    state.history = [];
    return state;
  });
}

export function setPlayers(players) {
  return update((state) => {
    state.players = { ...state.players, ...players };
    return state;
  });
}

export function setPref(key, value) {
  return update((state) => {
    state.prefs = { ...state.prefs, [key]: value };
    return state;
  });
}

/* ---------- 게임 진입 자동 규칙 팝업 '다시 보지 않기' ---------- */
export function isAutoRuleHidden(gameId) {
  if (!gameId) return false;
  const st = loadState();
  return !!(st.prefs && st.prefs.hiddenRules && st.prefs.hiddenRules[gameId]);
}

export function setAutoRuleHidden(gameId, hidden = true) {
  if (!gameId) return;
  return update((state) => {
    const map = { ...((state.prefs && state.prefs.hiddenRules) || {}) };
    if (hidden) map[gameId] = true;
    else delete map[gameId];
    state.prefs = { ...state.prefs, hiddenRules: map };
    return state;
  });
}

export function hiddenAutoRuleCount() {
  const st = loadState();
  const map = (st.prefs && st.prefs.hiddenRules) || {};
  return Object.keys(map).filter((k) => map[k]).length;
}

export function resetAutoRules() {
  return update((state) => {
    state.prefs = { ...state.prefs, hiddenRules: {} };
    return state;
  });
}

export function favoriteIds() {
  const st = loadState();
  return Array.isArray(st.prefs && st.prefs.favorites) ? st.prefs.favorites.slice() : [];
}

export function isFavorite(gameId) {
  return !!gameId && favoriteIds().includes(gameId);
}

export function toggleFavorite(gameId) {
  if (!gameId) return false;
  let added = false;
  update((state) => {
    const cur = Array.isArray(state.prefs && state.prefs.favorites) ? state.prefs.favorites.slice() : [];
    const idx = cur.indexOf(gameId);
    if (idx >= 0) { cur.splice(idx, 1); added = false; }
    else { cur.unshift(gameId); added = true; }
    state.prefs = { ...state.prefs, favorites: cur };
    return state;
  });
  return added;
}

export function recentGameIds(limit = 6) {
  const st = loadState();
  const seen = new Set();
  const out = [];
  for (let i = (st.history || []).length - 1; i >= 0 && out.length < limit; i -= 1) {
    const gid = st.history[i] && st.history[i].gameId;
    if (gid && !seen.has(gid)) {
      seen.add(gid);
      out.push(gid);
    }
  }
  return out;
}

/* ---------- 경기 설정(게임별로 기억) ---------- */
export const MATCH_DEFAULTS = {
  blackwhite: { timer: 30, reveal: false },
  blackwhite2: { timer: 30 },
  secretnumber: { timer: 60 },
  indianholdem: { timer: 30, chips: 20 },
  gradation: { timer: 30 },
  formula: { timer: 60 },
  memorymaze: { timer: 30 },
  doubleplan: { timer: 30, sets: 3 },
  mineforget: { timer: 30, turns: 40 },
  lovewins: { timer: 30, chips: 35 },
  colorlink: { timer: 60, size: 6, wins: 2 },
  indianpoker: { timer: 30, chips: 20, end: 'rounds' },
  twosidepoker: { timer: 30, chips: 20 },
  gyeolhap: { soloSec: 90, turnSec: 30, boards: 3 },
  samepicture: { soloSec: 90, turnSec: 30, size: 16 },
  mathpuzzle: { timer: 90, tiles: 5, rounds: 8 },
  twelve: { timer: 30 },
  betrps: { timer: 30, chips: 15 },
  monorail: { timer: 45 },
  quattro: { seats: 4, boardMode: 'free', fillAi: true, timer: 30 },
  minority: { seats: 6, fillAi: true, timer: 30 },
  yut: { seats: 2, tokens: 2, fillAi: true, timer: 30 },
  society: { seats: 5, rounds: 5, fillAi: true, timer: 30 },
  memento: { subMode: 'solo', gridSize: 4, rounds: 5, memMs: 3500 },
  wallgo: { seats: 2, size: 7, fillAi: true, timer: 30 },
  minusauction: { seats: 4, deckSize: 24, fillAi: true, timer: 25 },
  gemauction: { seats: 4, rounds: 8, gold: 100, fillAi: true, timer: 30 },
  auctionbingo: { seats: 4, targetLines: 2, coins: 70, fillAi: true, timer: 30 },
  constellation: { seats: 5, sets: 2, fillAi: true, timer: 25 },
  fakederby: { seats: 5, races: 4, chips: 60, fillAi: true, timer: 35 },
  spymafia: { seats: 6, fillAi: true, timer: 35 },
  virusgame: { seats: 6, fillAi: true, timer: 35 },
  rulerace: { seats: 5, goal: 24, fillAi: true, timer: 25 },
  corruptcops: { seats: 6, fillAi: true, timer: 35 },
  pointgomoku: { pts: 100, timer: 30 },
  cardjangki: { rounds: 8, timer: 40 },
  yuttactics: { tokens: 2, timer: 30 },
  betblackwhite: { chips: 30, timer: 30 },
  secretprop: { rounds: 7, timer: 40 },
  formulahighlow: { seats: 4, rounds: 5, chips: 40, fillAi: true, timer: 40 },
  russianroulette: { seats: 4, lives: 2, fillAi: true, timer: 25 },
  heavy13: { seats: 4, lives: 2, fillAi: true, timer: 25 },
  stormmarket: { seats: 5, rounds: 6, fillAi: true, timer: 40 },
  minershare: { seats: 5, rounds: 6, fillAi: true, timer: 30 },
  feastfamine: { seats: 6, rounds: 6, fillAi: true, timer: 30 },
  investdonate: { seats: 6, rounds: 6, fillAi: true, timer: 30 },
  zombietag: { seats: 6, rounds: 3, fillAi: true, timer: 30 },
  identityswap: { seats: 6, rounds: 4, fillAi: true, timer: 30 },
  loyalists: { seats: 6, fillAi: true, timer: 35 },
  monsterrace: { seats: 5, fillAi: true, timer: 30 },
  numberjangki: { turns: 60, timer: 30 },
  mancala: { perPit: 4, timer: 30 },
  seedpoker: { seats: 4, rounds: 5, chips: 25, fillAi: true, timer: 30 },
  mysteryexchange: { seats: 5, rounds: 6, fillAi: true, timer: 40 },
  mysterysign: { wins: 3, timer: 30 },
  garnetthief: { seats: 5, rounds: 6, fillAi: true, timer: 30 },
  hiddenword: { seats: 4, rounds: 3, fillAi: true, timer: 30 },
  hitstay: { seats: 4, rounds: 5, chips: 30, fillAi: true, timer: 25 },
  piggybank: { seats: 3, lives: 2, fillAi: true, timer: 25 },
  sniperholdem: { seats: 4, rounds: 5, chips: 30, fillAi: true, timer: 30 },
  minusone: { seats: 4, rounds: 6, fillAi: true, timer: 25 },
  foodchain: { seats: 6, rounds: 4, fillAi: true, timer: 25 },
  wallgo2: { seats: 3, size: 7, fillAi: true, timer: 30 },
  chainauction: { seats: 4, rounds: 5, chips: 30, fillAi: true, timer: 30 },
  suspicionbet: { seats: 4, rounds: 5, chips: 30, fillAi: true, timer: 30 },
  elevator: { seats: 5, fillAi: true, timer: 25 },
  erclinic: { diff: 'specialist', shiftMin: 60, beds: 3, seed: 0 },
};

export function matchPrefs(gameId) {
  const state = loadState();
  const all = (state.prefs && state.prefs.match) || {};
  return { ...(MATCH_DEFAULTS[gameId] || {}), ...(all[gameId] || {}) };
}

export function setMatchPrefs(gameId, patch) {
  return update((state) => {
    const all = { ...((state.prefs && state.prefs.match) || {}) };
    all[gameId] = { ...(MATCH_DEFAULTS[gameId] || {}), ...(all[gameId] || {}), ...patch };
    state.prefs = { ...state.prefs, match: all };
    return state;
  });
}

export function resetAll() {
  const base = clone(DEFAULT_STATE);
  saveState(base);
  return base;
}
