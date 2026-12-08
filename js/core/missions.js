/* ==========================================================================
   core/missions.js — 일일 미션 3종 · 7일 출석 체크 · 프로필 칭호 (v3.0.0)
   · KST 자정 기준 일일 미션 및 7일 누적 출석 보상 (비현금 게임 포인트 P 지급)
   · 업적·시즌 달성 시 칭호(Title) 자동 해금 및 장착 (로비·공유 카드 표시)
   ========================================================================== */

import { loadState, update } from './store.js';
import { summarize } from './stats.js';
import { GAMES, getGame, gameTitle } from '../data.js';
import { openModal, esc, toast } from './ui.js';
import { sfx } from './sfx.js';
import { todayKST, grantCoins, cachedWallet, loadWallet, formatCoins } from './wallet.js';
import { cachedMySeason, highestArchivedSeasonPeak, hasSeasonTop3Badge } from './season.js';
import { ownedWardrobe } from './avatar.js';
import { addPassXp, passProgress } from './seasonpass.js';

export const CHECKIN_REWARDS = [20, 25, 30, 35, 40, 50, 100];

export const TITLES = [
  { id: 'novice', name: '아레나 도전자', ico: '✦', kind: 'free', label: '기본 칭호' },
  { id: 'strategist', name: '흑과 백 전략가', ico: '♟', kind: 'game', games: ['blackwhite'], target: 3, label: '흑과 백 3승' },
  { id: 'highroller', name: '포커 승부사', ico: '🃏', kind: 'game', games: ['indianpoker', 'twosidepoker', 'indianholdem', 'seedpoker', 'hitstay', 'lovewins', 'formulahighlow'], target: 3, label: '포커·카드류 합산 3승' },
  { id: 'memory_ace', name: '기억의 달인', ico: '🧠', kind: 'game', games: ['samepicture', 'memento', 'memorymaze', 'mineforget'], target: 2, label: '기억 계열 합산 2승' },
  { id: 'wall_architect', name: '보드 전략가', ico: '♟️', kind: 'game', games: ['wallgo', 'numberjangki', 'mancala', 'cardjangki', 'twelve', 'pointgomoku'], target: 3, label: '보드·장기류 합산 3승' },
  { id: 'auction_master', name: '경매 승부사', ico: '🏷', kind: 'game', games: ['minusauction', 'gemauction', 'auctionbingo', 'mysteryexchange', 'stormmarket'], target: 2, label: '경매·경제류 합산 2승' },
  { id: 'deduction_ace', name: '추리 마스터', ico: '🔍', kind: 'game', games: ['mysterysign', 'hiddenword', 'secretnumber', 'formula', 'secretprop'], target: 3, label: '추리·연산류 합산 3승' },
  { id: 'heist_legend', name: '심리전 달인', ico: '🎭', kind: 'game', games: ['garnetthief', 'spymafia', 'identityswap', 'loyalists', 'corruptcops'], target: 3, label: '정치·역할전 합산 3승' },
  { id: 'streak_king', name: '파죽지세', ico: '🔥', kind: 'streak', target: 3, label: '최고 3연승 달성' },
  { id: 'social_star', name: '온라인 승부사', ico: '🌐', kind: 'online_wins', target: 1, label: '온라인 대전 1승' },
  { id: 'collector', name: '2.5D 컬렉터', ico: '🎨', kind: 'wardrobe', target: 1, label: '상점 아바타/의상 1개 이상 구매' },
  { id: 'pass_master', name: '시즌 패스 완주자', ico: '🎫', kind: 'pass_lv', target: 12, label: '시즌 패스 Lv 12 완주' },
  { id: 's1_gold', name: '시즌 골드', ico: '🥇', kind: 'season', target: 180, label: '시즌 피크 180P 달성' },
  { id: 's1_dia', name: '시즌 다이아', ico: '💎', kind: 'season', target: 600, label: '시즌 피크 600P 달성' },
  { id: 's1_gm', name: '그랜드마스터', ico: '👑', kind: 'season', target: 1000, label: '시즌 피크 1,000P 달성' },
  { id: 'season_top3', name: '시즌 TOP 3', ico: '🏅', kind: 'season_top3', target: 1, label: '시즌 마감 순위 TOP 3 달성' },
];

export function todayRecommendedGame() {
  const kstMs = Date.now() + 9 * 3600 * 1000;
  const dayIdx = Math.floor(kstMs / 86400000);
  const playable = GAMES.filter((g) => g.playable);
  return playable[dayIdx % playable.length] || GAMES[0];
}

function missionBox() {
  const s = loadState();
  const m = (s.players && s.players.missions) || {};
  return {
    checkInDay: m.checkInDay || '',
    checkInStreak: Math.max(0, Number(m.checkInStreak) || 0),
    claimedDay: m.claimedDay || '',
    claimedIds: Array.isArray(m.claimedIds) ? m.claimedIds : [],
    title: m.title || 'novice',
  };
}

function saveMissionBox(patch) {
  update((s) => {
    const cur = (s.players && s.players.missions) || {};
    s.players = { ...s.players, missions: { ...cur, ...patch } };
    return s;
  });
}

function todayHistory() {
  const today = todayKST();
  const h = loadState().history || [];
  return h.filter((m) => {
    const stamp = m && (m.ts || m.at);
    return !!stamp && todayKST(stamp) === today;
  });
}

/* ---------- 7일 출석 체크 ---------- */
export function checkInStatus() {
  const box = missionBox();
  const today = todayKST();
  const claimedToday = box.checkInDay === today;
  const cycleCount = box.checkInStreak % 7;
  const nextIdx = claimedToday ? (cycleCount === 0 ? 6 : cycleCount - 1) : cycleCount;
  const todayReward = CHECKIN_REWARDS[nextIdx] || CHECKIN_REWARDS[0];
  return {
    claimedToday,
    streak: box.checkInStreak,
    cycleDone: claimedToday ? (cycleCount === 0 ? 7 : cycleCount) : cycleCount,
    nextIdx,
    todayReward,
  };
}

export async function claimDailyCheckIn() {
  const st = checkInStatus();
  if (st.claimedToday) return { ok: false, reason: 'already', reward: 0 };
  const reward = st.todayReward;
  const res = await grantCoins(reward, `checkin_day_${st.nextIdx + 1}`);
  if (!res.ok) return { ok: false, reason: 'error', reward: 0 };
  saveMissionBox({
    checkInDay: todayKST(),
    checkInStreak: st.streak + 1,
  });
  addPassXp(40);
  return { ok: true, reward, wallet: res.wallet, dayNum: st.nextIdx + 1 };
}

/* ---------- 일일 미션 3종 ---------- */
export function dailyMissionsStatus() {
  const box = missionBox();
  const today = todayKST();
  const claimedSet = new Set(box.claimedDay === today ? box.claimedIds : []);
  const rows = todayHistory();
  const pick = todayRecommendedGame();
  const pickName = (pick && gameTitle(pick)) || '오늘의 게임';

  const playedPick = rows.filter((m) => pick && m.gameId === pick.id).length;
  const winsToday = rows.filter((m) => m.winner === 'A').length;
  const playsToday = rows.length;
  const hasOnlineOrSolo = rows.some((m) => m.mode === 'online' || (m.meta && m.meta.solo));

  const defs = [
    {
      id: 'm_today_pick',
      ico: '✦',
      name: `오늘의 추천 매치 플레이`,
      desc: `${pickName} 1판 진행하기`,
      cur: Math.min(1, playedPick),
      target: 1,
      reward: 30,
      go: pick ? `#/game/${pick.id}?mode=ai` : '#/lobby',
    },
    {
      id: 'm_win_any',
      ico: '🏆',
      name: '오늘의 첫 승리',
      desc: '아무 게임이나 1승 달성하기',
      cur: Math.min(1, winsToday),
      target: 1,
      reward: 30,
      go: '#/lobby',
    },
    {
      id: 'm_play_3',
      ico: '⚡',
      name: '아레나 출격 미션',
      desc: '오늘 3판 플레이 (또는 온라인/1인 기록 1판)',
      cur: hasOnlineOrSolo ? 3 : Math.min(3, playsToday),
      target: 3,
      reward: 40,
      go: '#/online',
    },
  ];

  return defs.map((d) => {
    const claimed = claimedSet.has(d.id);
    const done = d.cur >= d.target;
    return { ...d, done, claimed, claimable: done && !claimed };
  });
}

export async function claimDailyMission(id) {
  const list = dailyMissionsStatus();
  const m = list.find((x) => x.id === id);
  if (!m) return { ok: false, reason: 'not_found' };
  if (m.claimed) return { ok: false, reason: 'already' };
  if (!m.done) return { ok: false, reason: 'incomplete' };
  const res = await grantCoins(m.reward, `mission_${id}`);
  if (!res.ok) return { ok: false, reason: 'error' };
  const box = missionBox();
  const today = todayKST();
  const prev = box.claimedDay === today ? box.claimedIds.slice() : [];
  if (!prev.includes(id)) prev.push(id);
  saveMissionBox({ claimedDay: today, claimedIds: prev });
  addPassXp(40);
  return { ok: true, reward: m.reward, wallet: res.wallet, mission: m };
}

/** 지금 수령 가능한 보상 개수 (출석 + 완료 미션) */
export function claimableCount() {
  const ci = checkInStatus();
  const ms = dailyMissionsStatus();
  return (ci.claimedToday ? 0 : 1) + ms.filter((x) => x.claimable).length;
}

/* ---------- 프로필 칭호 (Title) ---------- */
export function evaluateTitle(t) {
  if (!t || t.kind === 'free') return { unlocked: true, cur: 1, target: 1, pct: 100 };
  const sum = summarize();
  let cur = 0;
  const target = Math.max(1, Number(t.target) || 1);
  if (t.kind === 'game') {
    const byG = sum.byGame || {};
    cur = (t.games || []).reduce((acc, gid) => acc + ((byG[gid] && byG[gid].wins) || 0), 0);
  } else if (t.kind === 'streak') {
    cur = (sum.overall && sum.overall.best) || 0;
  } else if (t.kind === 'online_wins') {
    cur = (sum.byMode && sum.byMode.online && sum.byMode.online.wins) || 0;
  } else if (t.kind === 'wardrobe') {
    const w = ownedWardrobe();
    cur = (w.parts ? w.parts.length : 0)
      + (w.portraits ? w.portraits.length : 0)
      + (w.outfits ? w.outfits.length : 0)
      + (w.skins ? w.skins.length : 0)
      + (w.hats ? w.hats.length : 0);
  } else if (t.kind === 'season') {
    const ms = cachedMySeason();
    cur = Math.max(Number(ms.peak) || 0, Number(ms.points) || 0, highestArchivedSeasonPeak());
  } else if (t.kind === 'season_top3') {
    cur = hasSeasonTop3Badge() ? 1 : 0;
  } else if (t.kind === 'pass_lv') {
    cur = passProgress().level || 0;
  }
  return {
    unlocked: cur >= target,
    cur: Math.min(cur, target),
    target,
    pct: Math.min(100, Math.round((cur / target) * 100)),
  };
}

export function myTitle() {
  const id = missionBox().title || 'novice';
  const found = TITLES.find((t) => t.id === id) || TITLES[0];
  return evaluateTitle(found).unlocked ? found : TITLES[0];
}

export function saveMyTitle(id) {
  const found = TITLES.find((t) => t.id === id);
  if (!found || !evaluateTitle(found).unlocked) return myTitle();
  saveMissionBox({ title: found.id });
  try { window.dispatchEvent(new CustomEvent('ma:title-change', { detail: found })); } catch { /* noop */ }
  return found;
}

/* ---------- 미션 · 출석 · 칭호 모달 ---------- */
export function openMissionsModal({ onUpdate } = {}) {
  let tab = 'daily'; // 'daily' | 'titles'
  let wallet = cachedWallet();
  let busy = false;

  const api = openModal({
    kicker: 'MISSIONS & TITLES',
    title: '일일 미션 · 출석 · 칭호',
    body: `<div class="ms-hub" id="ms-hub-root"></div>`,
    foot: `<button class="btn btn-gold btn-block" data-act="close" type="button">확인</button>`,
  });

  const host = api.body.querySelector('#ms-hub-root');
  loadWallet().then((w) => {
    wallet = w;
    if (host.isConnected) paint();
  }).catch(() => {});

  function paint() {
    const ci = checkInStatus();
    const list = dailyMissionsStatus();
    const activeTitle = myTitle();

    let content = '';
    if (tab === 'daily') {
      content = `
        <div class="ci-card">
          <div class="ci-head">
            <div>
              <b>📅 7일 출석 체크</b>
              <span>누적 ${ci.streak}일 출석 · 매일 00시(KST) 갱신</span>
            </div>
            <button type="button" class="btn ${ci.claimedToday ? 'btn-ghost' : 'btn-gold'} btn-sm"
              data-act="checkin" ${ci.claimedToday || busy ? 'disabled' : ''}>
              ${ci.claimedToday ? '오늘 완료 ✓' : `+${ci.todayReward}C 받기`}
            </button>
          </div>
          <div class="ci-days">
            ${CHECKIN_REWARDS.map((r, idx) => {
              const done = idx < ci.cycleDone;
              const isNext = !ci.claimedToday && idx === ci.nextIdx;
              return `<div class="ci-day ${done ? 'is-done' : ''} ${isNext ? 'is-next' : ''} ${idx === 6 ? 'is-big' : ''}">
                <span>D${idx + 1}</span>
                <b>+${r}C</b>
                <i>${done ? '✓' : (idx === 6 ? '🎁' : '·')}</i>
              </div>`;
            }).join('')}
          </div>
        </div>

        <div class="av-sec-k">오늘의 일일 미션 (최대 +100C)</div>
        <div class="ms-list">
          ${list.map((m) => `
            <div class="ms-item ${m.claimed ? 'is-done' : ''}">
              <span class="ms-ico">${m.ico}</span>
              <div class="ms-info">
                <b>${esc(m.name)}</b>
                <span>${esc(m.desc)} (${m.cur}/${m.target})</span>
              </div>
              ${m.claimed
                ? `<span class="ms-claimed">완료 ✓</span>`
                : m.claimable
                  ? `<button type="button" class="btn btn-gold btn-sm" data-claim="${m.id}" ${busy ? 'disabled' : ''}>+${m.reward}C</button>`
                  : `<button type="button" class="btn btn-ghost btn-sm" data-go-m="${esc(m.go)}">+${m.reward}C</button>`}
            </div>`).join('')}
        </div>
        <p class="ms-footnote">획득한 <b>아레나 코인(🪙 C)</b>은 <b>2.5D 아바타·의상 상점</b> 전용이며, 온라인 랭킹·참가 포인트(<b>P</b>)과는 완전히 분리되어 있습니다.</p>
      `;
    } else {
      content = `
        <div class="ti-cur">
          <span>현재 장착 칭호</span>
          <b>${activeTitle.ico} ${esc(activeTitle.name)}</b>
        </div>
        <div class="ti-list">
          ${TITLES.map((t) => {
            const ev = evaluateTitle(t);
            const eq = activeTitle.id === t.id;
            return `<button type="button" class="ti-row ${eq ? 'is-active' : ''} ${ev.unlocked ? '' : 'is-locked'}"
              data-title-id="${t.id}">
              <span class="ti-ico">${t.ico}</span>
              <span class="ti-main">
                <b>${esc(t.name)}</b>
                <i>${esc(t.label)}${!ev.unlocked ? ` (${ev.cur}/${ev.target})` : ''}</i>
              </span>
              <span class="ti-tag">${eq ? '장착 중' : (ev.unlocked ? '선택' : '🔒')}</span>
            </button>`;
          }).join('')}
        </div>
      `;
    }

    host.innerHTML = `
      <div class="av-wallet-bar" style="align-self:center">
        <span>🪙 내 아레나 코인</span>
        <b>${formatCoins(wallet.coins)}</b>
      </div>
      <div class="av-tabs" role="tablist">
        <button type="button" data-mtab="daily" class="${tab === 'daily' ? 'is-active' : ''}">🎁 출석 · 미션</button>
        <button type="button" data-mtab="titles" class="${tab === 'titles' ? 'is-active' : ''}">🏷 프로필 칭호</button>
      </div>
      ${content}
    `;
  }

  host.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-mtab]');
    if (tabBtn) {
      sfx.tap();
      tab = tabBtn.dataset.mtab;
      paint();
      return;
    }
    const ciBtn = e.target.closest('[data-act="checkin"]');
    if (ciBtn && !busy) {
      busy = true;
      paint();
      const res = await claimDailyCheckIn();
      busy = false;
      if (res.ok) {
        wallet = res.wallet || wallet;
        sfx.win();
        toast(`📅 ${res.dayNum}일차 출석 완료! 🪙 +${formatCoins(res.reward)} 지급`, 2200);
        if (onUpdate) onUpdate(wallet);
      } else {
        toast('오늘은 이미 출석 체크를 완료했습니다', 1800);
      }
      paint();
      return;
    }
    const clBtn = e.target.closest('[data-claim]');
    if (clBtn && !busy) {
      busy = true;
      paint();
      const res = await claimDailyMission(clBtn.dataset.claim);
      busy = false;
      if (res.ok) {
        wallet = res.wallet || wallet;
        sfx.win();
        toast(`🎁 미션 보상 🪙 +${formatCoins(res.reward)} 획득!`, 2200);
        if (onUpdate) onUpdate(wallet);
      }
      paint();
      return;
    }
    const goBtn = e.target.closest('[data-go-m]');
    if (goBtn) {
      sfx.tap();
      api.close();
      location.hash = goBtn.dataset.goM;
      return;
    }
    const tBtn = e.target.closest('[data-title-id]');
    if (tBtn) {
      const t = TITLES.find((x) => x.id === tBtn.dataset.titleId);
      if (!t) return;
      const ev = evaluateTitle(t);
      if (!ev.unlocked) {
        sfx.tap();
        toast(`🔒 ${t.label} (${ev.cur}/${ev.target}) 달성 시 해금됩니다`, 2200);
        return;
      }
      saveMyTitle(t.id);
      sfx.point();
      toast(`칭호 "${t.ico} ${t.name}" 장착!`, 1600);
      if (onUpdate) onUpdate(wallet);
      paint();
    }
  });

  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
  paint();
}
