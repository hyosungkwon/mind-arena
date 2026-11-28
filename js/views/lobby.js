/* ==========================================================================
   views/lobby.js — 아케이드 로비
   ========================================================================== */

import { loadState } from '../core/store.js';
import { summarize } from '../core/stats.js';
import { GAMES, FILTERS, countByFilter, playerBucket, APP_VERSION, getGame } from '../data.js';
import { openModal, esc, toast, icons } from '../core/ui.js';
import { sfx } from '../core/sfx.js';

export function openRules(gameId, opts = {}) {
  const g = getGame(gameId);
  if (!g) return;
  const offerPlay = !!opts.offerPlay && g.playable;
  const api = openModal({
    kicker: g.sub || 'RULEBOOK',
    title: `${g.name} 규칙`,
    body: `<div class="rulebook">${g.rules}</div>`,
    foot: offerPlay
      ? `<button class="btn btn-ghost" data-act="close" type="button">닫기</button>
         <button class="btn btn-gold" data-act="play" type="button">플레이</button>`
      : `<button class="btn btn-ghost btn-block" data-act="close" type="button">닫기</button>`,
  });
  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => api.close());
  const playBtn = api.foot.querySelector('[data-act="play"]');
  if (playBtn) {
    playBtn.addEventListener('click', () => {
      api.close();
      location.hash = `#/game/${g.id}?mode=ai`;
    });
  }
}

function artFor(g) {
  if (g.id === 'blackwhite') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-white"><span>?</span></div>
        <div class="art-tile t-black"><span>?</span></div>
      </div>
      <div class="art-vs">HIDDEN NUMBERS</div>
    </div>`;
  }
  return `<div class="gc-art gc-art-poker">
    <div class="art-cards">
      <div class="art-card c1">9</div>
      <div class="art-card c2">?</div>
      <div class="art-card c3">3</div>
    </div>
    <div class="art-chips"><i class="art-chip a"></i><i class="art-chip b"></i><i class="art-chip c"></i></div>
  </div>`;
}

function playableCard(g, index) {
  return `<article class="game-card" data-game="${g.id}">
    ${artFor(g)}
    <div class="gc-body">
      <div class="gc-top">
        <span class="badge badge-live">플레이 가능</span>
        <span class="gc-num">${String(index + 1).padStart(2, '0')}</span>
      </div>
      <h3>${esc(g.name)}<small>${esc(g.sub || '')}</small></h3>
      <p class="gc-desc">${esc(g.desc)}</p>
      <div class="gc-meta">
        <span class="hl">${esc(g.playersLabel)}</span><span class="sep">·</span>
        <span>${g.genres.map(esc).join(' · ')}</span><span class="sep">·</span>
        <span>${esc(g.roundLabel)}</span>
      </div>
      <div class="gc-actions">
        <button class="btn btn-gold" data-go="#/game/${g.id}?mode=ai" type="button">AI 대전</button>
        <button class="btn" data-go="#/game/${g.id}?mode=local" type="button">돌려쓰기</button>
        <button class="btn btn-ghost gc-rule" data-rule="${g.id}" type="button" aria-label="규칙 보기">
          ${icons.book}
        </button>
      </div>
    </div>
  </article>`;
}

function soonCard(g) {
  return `<button class="soon-card" data-soon="${g.id}" type="button">
    <span class="soon-ico">${g.icon || '✦'}</span>
    <span class="soon-main">
      <h4>${esc(g.name)}</h4>
      <p>${esc(g.playersLabel)} · ${g.genres.map(esc).join(' · ')}</p>
    </span>
    <span class="badge badge-soon">PHASE ${g.phase}</span>
  </button>`;
}

export function renderLobby(root, params, ctx) {
  const state = loadState();
  const sum = summarize();
  let filter = 'all';

  const total = sum.overall.total;
  const rate = sum.overall.winRate;
  const streak = sum.overall.streak;

  root.innerHTML = `
    <section class="hero">
      <span class="hero-kicker"><i class="dot"></i>SEASON 1 · PHASE 1</span>
      <h1 class="hero-title">MIND<span>ARENA</span><span class="thin">숫자와 심리로 겨루는 1:1</span></h1>
      <p class="hero-sub">더 지니어스 · 데블스플랜류 <b>두뇌·심리전 아케이드</b><br>AI와, 혹은 한 기기로 친구와 겨뤄보세요.</p>

      <div class="record-strip">
        <a href="#/stats">
          <span class="k">총 경기</span>
          <span class="v">${total}</span>
        </a>
        <a href="#/stats">
          <span class="k">승률</span>
          <span class="v gold">${total ? rate + '%' : '—'}</span>
        </a>
        <a href="#/stats">
          <span class="k">현재 연승</span>
          <span class="v ${streak > 0 ? 'green' : ''}">${streak > 0 ? streak + '연승' : '—'}</span>
        </a>
      </div>
    </section>

    <div class="filter-wrap">
      <div class="filter-tabs" role="tablist">
        ${FILTERS.map((f) => `
          <button type="button" data-filter="${f.id}" class="${f.id === 'all' ? 'is-active' : ''}" role="tab">
            ${esc(f.label)}<span class="n">${countByFilter(f.id)}</span>
          </button>`).join('')}
      </div>
    </div>

    <div id="lobby-list"></div>

    <div class="lobby-note">
      <b>Phase 1</b> — 흑과 백, 인디언 포커가 지금 플레이할 수 있습니다. 준비 중인 게임은 차례로 열립니다.
      <span class="ver">MIND ARENA v${APP_VERSION} · 전적은 이 기기에 저장됩니다</span>
    </div>
  `;

  const listEl = root.querySelector('#lobby-list');

  function paint() {
    const playable = GAMES.filter((g) => g.playable && (filter === 'all' || playerBucket(g) === filter));
    const soon = GAMES.filter((g) => !g.playable && (filter === 'all' || playerBucket(g) === filter));

    listEl.innerHTML = `
      ${playable.length ? `
        <div class="section-head">
          <h2>지금 플레이</h2>
          <span class="sub">${playable.length}종</span>
        </div>
        <div class="game-list">${playable.map((g, i) => playableCard(g, i)).join('')}</div>
      ` : ''}
      ${soon.length ? `
        <div class="section-head">
          <h2>다음 라운드</h2>
          <span class="sub">준비 중 ${soon.length}종</span>
        </div>
        <div class="soon-list">${soon.map(soonCard).join('')}</div>
      ` : ''}
      ${!playable.length && !soon.length ? `
        <div class="empty-state"><div class="big">🗂</div>이 인원으로 준비된 게임이 아직 없습니다.</div>
      ` : ''}
    `;
  }

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-go], [data-rule], [data-soon], [data-filter]');
    if (!t) return;
    if (t.dataset.filter) {
      filter = t.dataset.filter;
      sfx.tap();
      root.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('is-active', b === t));
      paint();
      return;
    }
    if (t.dataset.go) {
      sfx.tap();
      location.hash = t.dataset.go;
      return;
    }
    if (t.dataset.rule) {
      sfx.tap();
      openRules(t.dataset.rule, { offerPlay: true });
      return;
    }
    if (t.dataset.soon) {
      const g = getGame(t.dataset.soon);
      sfx.tap();
      toast(`${g ? g.name : ''} — Phase ${g ? g.phase : ''}에서 열립니다`, 1800);
    }
  });

  paint();
  return { destroy() {} };
}
