/* ==========================================================================
   core/share.js — Canvas 기반 전적·시즌 프로필 공유 카드 (v2.4.0)
   · 외부 라이브러리 없이 720×420 PNG 카드 생성 + 저장/공유/복사 모달
   ========================================================================== */

import { loadState } from './store.js';
import { summarize } from './stats.js';
import { nickname } from './net.js';
import { cachedWallet, formatPoints } from './wallet.js';
import { cachedSeason, cachedMySeason, daysLeftLabel, tierOf } from './season.js';
import { GAMES, APP_VERSION } from '../data.js';
import { openModal, toast, esc } from './ui.js';
import { sfx } from './sfx.js';
import { myAvatar, avatarComboLabel, avatarImageList, AVATAR_BGS } from './avatar.js';
import { myTitle } from './missions.js';

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function buildProfileCardCanvas(avatarImgs = []) {
  const state = loadState();
  const sum = summarize();
  const o = sum.overall;
  const wallet = cachedWallet();
  const season = cachedSeason();
  const myS = cachedMySeason(season.id);
  const tier = tierOf(myS.peak || myS.points);
  const name = nickname() || state.players.me || '플레이어';

  const W = 720;
  const H = 420;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 배경 그라디언트
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#171926');
  bg.addColorStop(0.55, '#0d0e15');
  bg.addColorStop(1, '#07070b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // 상단 골드 스포트라이트 글로우
  const glow = ctx.createRadialGradient(W * 0.78, 40, 10, W * 0.78, 40, 320);
  glow.addColorStop(0, 'rgba(217, 182, 95, 0.28)');
  glow.addColorStop(1, 'rgba(217, 182, 95, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 외곽 골드 프레임
  roundRect(ctx, 18, 18, W - 36, H - 36, 24);
  ctx.strokeStyle = 'rgba(217, 182, 95, 0.42)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 헤더
  ctx.fillStyle = '#d9b65f';
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.fillText(`MIND ARENA  ·  ${season.name} (${daysLeftLabel(season)})`, 46, 62);

  // 티어 배지
  roundRect(ctx, W - 216, 40, 170, 34, 17);
  ctx.fillStyle = 'rgba(217, 182, 95, 0.18)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(217, 182, 95, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#f6e1a4';
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${tier.ico} ${tier.name}`, W - 131, 62);
  ctx.textAlign = 'left';

  // 전신 SD 2.5D 아바타 프레임 + 플레이어 이름
  const av = myAvatar();
  const avBg = AVATAR_BGS.find((x) => x.id === av.bg) || AVATAR_BGS[0];
  const ax = 46;
  const ay = 78;
  const aw = 68;
  const ah = 102;
  const ag = ctx.createRadialGradient(ax + aw * 0.5, ay + ah * 0.34, 6, ax + aw * 0.5, ay + ah * 0.5, ah * 0.65);
  ag.addColorStop(0, avBg.a);
  ag.addColorStop(1, avBg.b);
  ctx.save();
  roundRect(ctx, ax, ay, aw, ah, 14);
  ctx.fillStyle = ag;
  ctx.fill();
  ctx.clip();
  const imgs = Array.isArray(avatarImgs) ? avatarImgs : (avatarImgs ? [avatarImgs] : []);
  let drew = false;
  const box = Math.min(aw, ah);
  const dx = ax + (aw - box) / 2;
  const dy = ay + (ah - box);
  for (const img of imgs) {
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, dx, dy, box, box);
      drew = true;
    }
  }
  if (!drew) {
    ctx.fillStyle = avBg.ring;
    ctx.font = '800 24px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(name.slice(0, 1).toUpperCase(), ax + aw / 2, ay + ah / 2 + 8);
    ctx.textAlign = 'left';
  }
  ctx.restore();
  roundRect(ctx, ax, ay, aw, ah, 14);
  ctx.strokeStyle = avBg.ring;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  ctx.fillStyle = '#f7f8fc';
  ctx.font = '800 36px system-ui, sans-serif';
  ctx.fillText(name, 130, 122);

  const myT = myTitle();
  ctx.fillStyle = '#a3acc2';
  ctx.font = '600 15.5px system-ui, sans-serif';
  ctx.fillText(`${myT.ico} ${myT.name}  |  ${avatarComboLabel(av)} · ${GAMES.length}종 아케이드`, 130, 152);

  // 4개 지표 카드
  const stats = [
    { k: '시즌 포인트', v: formatPoints(myS.points), col: '#f6e1a4' },
    { k: '지갑 잔액', v: formatPoints(wallet.balance), col: '#3fe0a1' },
    { k: '총 전적 · 승률', v: o.total ? `${o.total}전 ${o.winRate}%` : '0전', col: '#63e6ff' },
    { k: '최고 연승', v: o.best ? `${o.best}연승` : '—', col: '#b49bff' },
  ];
  const cardW = 148;
  const cardH = 114;
  const gap = 14;
  const startX = 46;
  const startY = 194;
  stats.forEach((st, i) => {
    const x = startX + i * (cardW + gap);
    roundRect(ctx, x, startY, cardW, cardH, 16);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#a3acc2';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.fillText(st.k, x + 16, startY + 34);

    ctx.fillStyle = st.col;
    ctx.font = '800 24px system-ui, sans-serif';
    ctx.fillText(st.v, x + 16, startY + 80);
  });

  // 푸터
  ctx.fillStyle = '#7f889c';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillText(`v${APP_VERSION} · 비현금 게임 전용 포인트`, 46, H - 44);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#d9b65f';
  ctx.fillText('hyosungkwon.github.io/mind-arena', W - 46, H - 44);
  ctx.textAlign = 'left';

  const summaryText = `[MIND ARENA · ${season.name}] ${name} (${tier.ico} ${tier.name})\n시즌 ${formatPoints(myS.points)} · 지갑 ${formatPoints(wallet.balance)} · ${o.total}전 승률 ${o.total ? `${o.winRate}%` : '—'}\nhttps://hyosungkwon.github.io/mind-arena/`;

  return { canvas, summaryText, name };
}

export async function openShareCardModal() {
  const layers = avatarImageList(myAvatar());
  const avatarImgs = await Promise.all(layers.map((l) => new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = l.src;
  })));
  const { canvas, summaryText } = buildProfileCardCanvas(avatarImgs.filter(Boolean));
  const dataUrl = canvas.toDataURL('image/png');

  const api = openModal({
    kicker: 'SHARE CARD',
    title: '내 아레나 전적 카드',
    body: `
      <div class="share-preview">
        <img src="${dataUrl}" alt="MIND ARENA 전적 공유 카드" class="share-img">
        <p class="share-note">이미지로 저장하거나 친구에게 바로 공유해 도전을 받아보세요.</p>
      </div>`,
    foot: `
      <button class="btn btn-ghost" data-act="copy" type="button">텍스트 복사</button>
      <button class="btn btn-gold" data-act="save" type="button">이미지 저장</button>`,
  });

  api.foot.querySelector('[data-act="copy"]').addEventListener('click', async () => {
    sfx.tap();
    try {
      await navigator.clipboard.writeText(summaryText);
      toast('전적 요약을 복사했습니다', 1800);
    } catch {
      toast('복사할 수 없는 환경입니다', 1800);
    }
  });

  api.foot.querySelector('[data-act="save"]').addEventListener('click', async () => {
    sfx.tap();
    // Web Share API (파일 공유 지원 기기) 우선 시도, 미지원 시 PNG 다운로드
    try {
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      if (blob && navigator.canShare) {
        const file = new File([blob], 'mind-arena-card.png', { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ title: 'MIND ARENA 전적 카드', text: summaryText, files: [file] });
          return;
        }
      }
    } catch { /* 사용자 취소 또는 미지원 → 다운로드 폴백 */ }

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = 'mind-arena-card.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('카드를 PNG 이미지로 저장했습니다', 1800);
  });
}
