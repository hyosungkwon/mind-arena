/* ==========================================================================
   core/seasonpass.js — 12단계 시즌 패스 (무료 트랙 + 추후 프리미엄 코스메틱 슬롯) (v3.4.0)
   · 매 판 플레이(+30 XP) / 승리(+50 XP) / 온라인 보너스(+20 XP) / 미션·출석(+40 XP)
   · 무료 트랙(Lv 1~12): 아레나 코인(🪙 C) + 스타 젬(💎) + 완주 칭호 보상 즉시 수령
   · 프리미엄 트랙: 추후 순수 코스메틱 과금(서버 검증 연동) 오픈 시 즉시 활성화 가능한 구조
   ========================================================================== */

import { loadState, update } from './store.js';
import { openModal, esc, toast } from './ui.js';
import { sfx } from './sfx.js';
import { cachedSeason, loadCurrentSeason, daysLeftLabel, seasonBannerText } from './season.js';
import { cachedWallet, loadWallet, grantCoins, grantGems, formatCoins, formatGems } from './wallet.js';

export const XP_PER_TIER = 100;

export const PASS_TIERS = [
  { tier: 1, xp: 100, free: { type: 'coins', val: 40, label: '🪙 +40C' }, prem: '💎 +10💎' },
  { tier: 2, xp: 200, free: { type: 'coins', val: 50, label: '🪙 +50C' }, prem: '✨ 로열 골드 프레임' },
  { tier: 3, xp: 300, free: { type: 'gems', val: 5, label: '💎 +5💎' }, prem: '🪙 +150C' },
  { tier: 4, xp: 400, free: { type: 'coins', val: 60, label: '🪙 +60C' }, prem: '🎆 프리미엄 승리 연출' },
  { tier: 5, xp: 500, free: { type: 'coins', val: 80, label: '🪙 +80C' }, prem: '💎 +20💎' },
  { tier: 6, xp: 600, free: { type: 'gems', val: 10, label: '💎 +10💎' }, prem: '🎭 시즌 한정 2.5D 의상 I' },
  { tier: 7, xp: 700, free: { type: 'coins', val: 90, label: '🪙 +90C' }, prem: '🪙 +200C' },
  { tier: 8, xp: 800, free: { type: 'coins', val: 100, label: '🪙 +100C' }, prem: '💎 +25💎' },
  { tier: 9, xp: 900, free: { type: 'gems', val: 15, label: '💎 +15💎' }, prem: '💬 스페셜 이모티콘 팩' },
  { tier: 10, xp: 1000, free: { type: 'coins', val: 120, label: '🪙 +120C' }, prem: '🪙 +300C' },
  { tier: 11, xp: 1100, free: { type: 'coins', val: 150, label: '🪙 +150C' }, prem: '💎 +35💎' },
  { tier: 12, xp: 1200, free: { type: 'gems', val: 25, label: '💎 +25💎 · 칭호' }, prem: '👑 시즌 전설 2.5D 예복' },
];

function currentSid() {
  return (cachedSeason() && cachedSeason().id) || 'S1';
}

function readPass(sid = currentSid()) {
  const s = loadState();
  const all = (s.players && s.players.seasonPass) || {};
  const rec = all[sid] || {};
  return {
    seasonId: sid,
    xp: Math.max(0, Math.round(Number(rec.xp) || 0)),
    claimedFree: Array.isArray(rec.claimedFree) ? rec.claimedFree : [],
    premium: !!rec.premium,
  };
}

function writePass(sid, patch) {
  update((s) => {
    const all = { ...((s.players && s.players.seasonPass) || {}) };
    const cur = all[sid] || { xp: 0, claimedFree: [], premium: false };
    all[sid] = { ...cur, ...patch };
    s.players = { ...s.players, seasonPass: all };
    return s;
  });
}

export function passProgress(sid = currentSid()) {
  const p = readPass(sid);
  const maxTier = PASS_TIERS.length;
  const maxXp = maxTier * XP_PER_TIER;
  const level = Math.min(maxTier, Math.floor(p.xp / XP_PER_TIER));
  const curStepXp = level >= maxTier ? XP_PER_TIER : (p.xp % XP_PER_TIER);
  const pct = Math.min(100, Math.round((curStepXp / XP_PER_TIER) * 100));
  const claimedSet = new Set(p.claimedFree);
  const tiers = PASS_TIERS.map((t) => {
    const unlocked = p.xp >= t.xp;
    const claimed = claimedSet.has(t.tier);
    return { ...t, unlocked, claimed, claimable: unlocked && !claimed };
  });
  return {
    seasonId: sid,
    xp: p.xp,
    maxXp,
    level,
    maxTier,
    curStepXp,
    pct,
    premium: p.premium,
    tiers,
    claimable: tiers.filter((t) => t.claimable).length,
  };
}

export function passRewardSummary() {
  const totalCoins = PASS_TIERS.reduce((acc, t) => acc + (t.free.type === 'coins' ? t.free.val : 0), 0);
  const totalGems = PASS_TIERS.reduce((acc, t) => acc + (t.free.type === 'gems' ? t.free.val : 0), 0);
  return `12단계 · 🪙 ${totalCoins.toLocaleString('ko-KR')}C · 💎 ${totalGems}💎 · 완주 칭호`;
}

export function passClaimableCount(sid = currentSid()) {
  return passProgress(sid).claimable;
}

export function addPassXp(amount, sid = currentSid()) {
  const gain = Math.max(0, Math.round(Number(amount) || 0));
  if (gain <= 0) return passProgress(sid);
  const cur = readPass(sid);
  const nextXp = Math.min(PASS_TIERS.length * XP_PER_TIER, cur.xp + gain);
  writePass(sid, { xp: nextXp });
  const prog = passProgress(sid);
  try { window.dispatchEvent(new CustomEvent('ma:pass-change', { detail: prog })); } catch { /* noop */ }
  return prog;
}

export function rewardMatchPassXp({ winner = 'draw', mode = 'ai' } = {}) {
  let gain = winner === 'A' ? 50 : 30;
  if (mode === 'online') gain += 20;
  return addPassXp(gain);
}

export async function claimPassTier(tierNum, sid = currentSid()) {
  const prog = passProgress(sid);
  const t = prog.tiers.find((x) => x.tier === Number(tierNum));
  if (!t) return { ok: false, reason: 'not_found' };
  if (!t.unlocked) return { ok: false, reason: 'locked' };
  if (t.claimed) return { ok: false, reason: 'already' };

  const rew = t.free;
  let res;
  if (rew.type === 'gems') res = await grantGems(rew.val, `pass_${sid}_t${t.tier}`);
  else res = await grantCoins(rew.val, `pass_${sid}_t${t.tier}`);
  if (!res || !res.ok) return { ok: false, reason: 'error' };

  const cur = readPass(sid);
  const nextClaimed = cur.claimedFree.slice();
  if (!nextClaimed.includes(t.tier)) nextClaimed.push(t.tier);
  writePass(sid, { claimedFree: nextClaimed });
  return { ok: true, tier: t, wallet: res.wallet };
}

export function openSeasonPassModal({ onUpdate } = {}) {
  let season = cachedSeason();
  let wallet = cachedWallet();
  let busy = false;

  const api = openModal({
    kicker: `${seasonBannerText(season)} · PASS`,
    title: '🎫 시즌 패스 (1~12단계)',
    body: `<div class="sp-hub" id="sp-hub-root"></div>`,
    foot: `<button class="btn btn-gold btn-block" data-act="close" type="button">닫기</button>`,
  });

  const host = api.body.querySelector('#sp-hub-root');
  loadWallet().then((w) => {
    wallet = w;
    if (host.isConnected) paint();
  }).catch(() => {});
  loadCurrentSeason().then((s) => {
    if (!s || !host.isConnected) return;
    season = s;
    const kEl = api.el && api.el.querySelector('.modal-kicker');
    if (kEl) kEl.textContent = `${seasonBannerText(season)} · PASS`;
    paint();
  }).catch(() => {});

  function paint() {
    const prog = passProgress(season.id);
    host.innerHTML = `
      <div class="av-cur-pills" style="justify-content:center">
        <div class="av-wallet-bar"><span>🪙 코인</span><b>${formatCoins(wallet.coins)}</b></div>
        <div class="av-wallet-bar is-gem"><span>💎 젬</span><b>${formatGems(wallet.gems)}</b></div>
      </div>

      <div class="sp-hero">
        <div class="sp-lv-row">
          <span class="sp-lv-badge">LV ${prog.level} <small>/ ${prog.maxTier}</small></span>
          <span class="sp-xp-txt">${prog.xp.toLocaleString('ko-KR')} / ${prog.maxXp.toLocaleString('ko-KR')} XP</span>
        </div>
        <div class="sp-bar"><i style="width:${prog.pct}%"></i></div>
        <p class="sp-sub">게임 완주 +30 XP · 승리 +50 XP · 온라인 +20 XP · 미션/출석 +40 XP</p>
      </div>

      <div class="sp-prem-notice">
        <b>🔒 프리미엄 패스 (추후 오픈 예정)</b>
        <span>순수 코스메틱(2.5D 의상·이펙트·이모티콘) 전용 트랙이며, 게임 승패·랭킹에 영향을 주지 않습니다.</span>
      </div>

      <div class="sp-head-cols">
        <span>단계</span><span>무료 보상</span><span>프리미엄 (예정)</span>
      </div>

      <div class="sp-list">
        ${prog.tiers.map((t) => `
          <div class="sp-row ${t.unlocked ? 'is-open' : ''} ${t.claimed ? 'is-done' : ''}">
            <div class="sp-t-num">
              <b>Lv.${t.tier}</b>
              <small>${t.xp}XP</small>
            </div>
            <div class="sp-cell-free">
              <span>${esc(t.free.label)}</span>
              ${t.claimed
                ? `<em class="sp-ok">수령 ✓</em>`
                : t.claimable
                  ? `<button type="button" class="btn btn-gold btn-sm sp-claim-btn" data-sp-claim="${t.tier}" ${busy ? 'disabled' : ''}>받기</button>`
                  : `<em class="sp-lock">🔒</em>`}
            </div>
            <div class="sp-cell-prem">
              <span>${esc(t.prem)}</span>
              <i>예정</i>
            </div>
          </div>`).join('')}
      </div>
    `;
  }

  host.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-sp-claim]');
    if (!btn || busy) return;
    busy = true;
    paint();
    const res = await claimPassTier(Number(btn.dataset.spClaim), season.id);
    busy = false;
    if (res.ok) {
      wallet = res.wallet || wallet;
      sfx.win();
      toast(`🎫 시즌 패스 Lv.${res.tier.tier} 보상 (${res.tier.free.label}) 수령!`, 2200);
      if (onUpdate) onUpdate(wallet);
    }
    paint();
  });

  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
  paint();
}
