/* ==========================================================================
   views/stats.js — 전적 관리
   ========================================================================== */

import { loadState, setPlayers, clearHistory } from '../core/store.js';
import { summarize, timeAgo, matchLabel } from '../core/stats.js';
import { getGame } from '../data.js';
import { esc, toast, confirmSheet } from '../core/ui.js';
import { sfx } from '../core/sfx.js';
import { renderRankList } from './online.js';
import { nickname } from '../core/net.js';
import { cachedSeason, loadCurrentSeason, daysLeftLabel } from '../core/season.js';
import { openShareCardModal } from '../core/share.js';

const CIRC = 2 * Math.PI * 46;

function ring(rate, total) {
  const pct = total ? rate : 0;
  const dash = `${(CIRC * pct) / 100} ${CIRC}`;
  return `<div class="donut">
    <svg viewBox="0 0 110 110">
      <defs>
        <linearGradient id="ma-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#f7e3a8" />
          <stop offset="55%" stop-color="#d9b65f" />
          <stop offset="100%" stop-color="#a8842f" />
        </linearGradient>
      </defs>
      <circle class="ring-bg" cx="55" cy="55" r="46" />
      <circle class="ring-fg" cx="55" cy="55" r="46" stroke-dasharray="${dash}" />
    </svg>
    <div class="donut-c">
      <b>${total ? rate : '—'}<small>${total ? '%' : ''}</small></b>
      <span>승률</span>
    </div>
  </div>`;
}

function splitRow(icon, name, bucket, extra = '') {
  const total = bucket.total;
  const w = total ? (bucket.wins / total) * 100 : 0;
  const d = total ? (bucket.draws / total) * 100 : 0;
  const l = total ? (bucket.losses / total) * 100 : 0;
  return `<div class="split-row">
    <div class="split-top">
      <span class="nm"><i>${icon}</i>${esc(name)}</span>
      <span class="rc"><b>${total}</b>전 ${bucket.wins}승 ${bucket.losses}패${bucket.draws ? ` ${bucket.draws}무` : ''}</span>
    </div>
    <div class="bar">
      <span class="b-win" style="width:${w}%"></span>
      <span class="b-draw" style="width:${d}%"></span>
      <span class="b-loss" style="width:${l}%"></span>
    </div>
    ${extra ? `<div class="split-sub">${extra}</div>` : ''}
  </div>`;
}

export function renderStats(root, params) {
  let tab = params && params.get('tab') === 'online' ? 'online' : 'mine';

  root.innerHTML = `<div class="stats-head">
      <span class="eyebrow">RECORD</span>
      <h1>전적 관리</h1>
      <p>AI 대전 · 돌려쓰기 · 온라인 대전 기록이 이 기기에 쌓입니다.</p>
    </div>
    <div class="stat-tabs" role="tablist">
      <button type="button" data-tab="mine" class="${tab === 'mine' ? 'is-active' : ''}" role="tab">내 전적</button>
      <button type="button" data-tab="online" class="${tab === 'online' ? 'is-active' : ''}" role="tab">온라인 랭킹</button>
    </div>
    <div id="stats-body"></div>`;

  const body = root.querySelector('#stats-body');

  root.querySelector('.stat-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    sfx.tap();
    tab = btn.dataset.tab;
    root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('is-active', b === btn));
    if (tab === 'online') paintRanking();
    else paint();
  });

  let rankMode = 'season';

  function paintRanking() {
    const season = cachedSeason();
    body.innerHTML = `
      <div class="rank-intro">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <b>${esc(season.name)} · ${esc(daysLeftLabel(season))}</b>
          <div class="rank-toggle">
            <button type="button" data-rmode="season" class="${rankMode === 'season' ? 'is-active' : ''}">시즌</button>
            <button type="button" data-rmode="all" class="${rankMode === 'all' ? 'is-active' : ''}">전체 지갑</button>
          </div>
        </div>
        <span>${rankMode === 'season'
          ? '이번 시즌 누적 획득 포인트 → 승률 → 경기 수 순으로 집계됩니다. 시즌이 바뀌면 시즌 포인트만 초기화되고 지갑은 이월됩니다.'
          : '보유 지갑 포인트 → 승률 → 경기 수 순으로 집계됩니다.'}</span>
        <span class="my-nick">내 닉네임 — <b>${esc(nickname() || '아직 없음')}</b></span>
      </div>
      <div id="stats-rank" class="rank-box"><div class="rank-empty">랭킹을 불러오는 중…</div></div>
      <div style="height:12px"></div>`;
    body.querySelectorAll('[data-rmode]').forEach((b) => {
      b.addEventListener('click', () => {
        sfx.tap();
        rankMode = b.dataset.rmode === 'all' ? 'all' : 'season';
        paintRanking();
      });
    });
    loadCurrentSeason().then((s) => {
      renderRankList(body.querySelector('#stats-rank'), 30, rankMode, s.id);
    }).catch(() => {
      renderRankList(body.querySelector('#stats-rank'), 30, rankMode, season.id);
    });
  }

  function paint() {
    const state = loadState();
    const sum = summarize();
    const o = sum.overall;

    const localExtra = sum.local.total
      ? `${esc(sum.localWins.p1 || 'P1')} ${sum.localWins.wA || 0}승 · ${esc(sum.localWins.p2 || 'P2')} ${sum.localWins.wB || 0}승`
      : '아직 기록이 없습니다';

    body.innerHTML = `
      <div class="ring-card">
        ${ring(o.winRate, o.total)}
        <div class="ring-side">
          <div class="mini-stat"><div class="k">총 경기</div><div class="v">${o.total}</div></div>
          <div class="mini-stat"><div class="k">승</div><div class="v green">${o.wins}</div></div>
          <div class="mini-stat"><div class="k">패</div><div class="v red">${o.losses}</div></div>
          <div class="mini-stat"><div class="k">무</div><div class="v">${o.draws}</div></div>
        </div>
      </div>

      <div class="streak-row">
        <div class="streak-card ${o.streak > 0 ? 'on' : ''}">
          <span class="ico">🔥</span>
          <div><div class="k">현재 연승</div><div class="v">${o.streak > 0 ? o.streak + '연승' : '—'}</div></div>
        </div>
        <div class="streak-card ${o.best > 0 ? 'on' : ''}">
          <span class="ico">🏆</span>
          <div><div class="k">최고 연승</div><div class="v">${o.best > 0 ? o.best + '연승' : '—'}</div></div>
        </div>
      </div>

      <button class="btn btn-gold btn-block share-cta" id="stats-share-card" type="button">🎴 내 아레나 전적 카드 공유</button>

      <div class="section-head"><h2>모드별</h2><span class="sub">vs AI · 돌려쓰기 · 온라인</span></div>
      <div class="split-list">
        ${splitRow('🤖', 'AI 대전', sum.ai, `승률 ${sum.ai.total ? sum.ai.winRate + '%' : '—'} · 연승 ${sum.ai.streak}`)}
        ${splitRow('📱', '한 기기 돌려쓰기', sum.local, localExtra)}
        ${splitRow('🌐', '온라인 대전', sum.online, sum.online.total ? `승률 ${sum.online.winRate}% · 최고 연승 ${sum.online.best}` : '아직 기록이 없습니다')}
      </div>

      <div class="section-head"><h2>게임별</h2><span class="sub">${sum.games.length}종</span></div>
      <div id="stats-games">
        ${sum.games.length
          ? sum.games.map((g) => {
            const gmeta = getGame(g.id);
            const initial = gmeta ? gmeta.name.slice(0, 1) : '?';
            return `<div class="game-stat">
              <div class="gs-badge">${esc(initial)}</div>
              <div class="gs-main">
                <div class="t">
                  <b>${esc(g.name)}</b>
                  <span>${g.total}전 · <em>${g.winRate}%</em></span>
                </div>
                <div class="bar gs-bar">
                  <span class="b-win" style="width:${g.total ? (g.wins / g.total) * 100 : 0}%"></span>
                  <span class="b-draw" style="width:${g.total ? (g.draws / g.total) * 100 : 0}%"></span>
                  <span class="b-loss" style="width:${g.total ? (g.losses / g.total) * 100 : 0}%"></span>
                </div>
              </div>
            </div>`;
          }).join('')
          : `<div class="empty-state"><div class="big">🎲</div>아직 경기를 치르지 않았습니다.<br>로비에서 첫 대전을 시작해 보세요.</div>`}
      </div>

      <div class="section-head"><h2>최근 전적</h2><span class="sub">최근 ${sum.recent.length}경기</span></div>
      ${sum.recent.length
        ? `<div class="recent-list">
            ${sum.recent.map((m) => {
              const g = getGame(m.gameId);
              const r = m.winner === 'draw' ? 'd' : m.winner === 'A' ? 'w' : 'l';
              const mark = r === 'w' ? 'W' : r === 'l' ? 'L' : 'D';
              const score = m.scoreA != null ? `${m.scoreA} : ${m.scoreB}` : '';
              const vs = m.mode === 'ai'
                ? `AI · ${esc((m.meta && m.meta.personaName) || '대전')}`
                : `${esc((m.names && m.names.A) || 'P1')} vs ${esc((m.names && m.names.B) || 'P2')}`;
              return `<div class="recent-row">
                <span class="rr-mark ${r}">${mark}</span>
                <span class="rr-main">
                  <span class="a">${esc(g ? g.name : m.gameId)}<span class="mode">${m.mode === 'ai' ? 'AI' : m.mode === 'online' ? '온라인' : '돌려쓰기'}</span></span>
                  <span class="b">${vs} · ${timeAgo(m.ts)}</span>
                </span>
                <span class="rr-score">${esc(score)}</span>
              </div>`;
            }).join('')}
          </div>`
        : `<div class="empty-state"><div class="big">📋</div>기록이 없습니다.</div>`}

      <div class="section-head"><h2>플레이어 이름</h2><span class="sub">AI 대전 · 돌려쓰기</span></div>
      <div class="name-form">
        <div class="field">
          <label for="nm-me">AI 대전에서 부를 이름</label>
          <input class="input" id="nm-me" maxlength="10" value="${esc(state.players.me)}" placeholder="나">
        </div>
        <div class="row2">
          <div class="field">
            <label for="nm-p1">플레이어 1</label>
            <input class="input" id="nm-p1" maxlength="10" value="${esc(state.players.p1)}">
          </div>
          <div class="field">
            <label for="nm-p2">플레이어 2</label>
            <input class="input" id="nm-p2" maxlength="10" value="${esc(state.players.p2)}">
          </div>
        </div>
        <button class="btn btn-gold btn-block" id="nm-save" type="button">이름 저장</button>
      </div>

      <div class="danger-zone">
        <h4>전적 초기화</h4>
        <p>이 기기에 저장된 모든 경기 기록·연승·승률이 사라집니다. 되돌릴 수 없습니다.</p>
        <button class="btn btn-danger btn-block btn-sm" id="reset-btn" type="button">전적 초기화</button>
      </div>
      <div style="height:12px"></div>
    `;

    body.querySelector('#stats-share-card').addEventListener('click', () => {
      sfx.tap();
      openShareCardModal();
    });

    body.querySelector('#nm-save').addEventListener('click', () => {
      const me = (body.querySelector('#nm-me').value || '').trim() || '나';
      const p1 = (body.querySelector('#nm-p1').value || '').trim() || '플레이어 1';
      const p2 = (body.querySelector('#nm-p2').value || '').trim() || '플레이어 2';
      setPlayers({ me, p1, p2 });
      sfx.tap();
      toast('이름을 저장했습니다');
      paint();
    });

    body.querySelector('#reset-btn').addEventListener('click', async () => {
      sfx.tap();
      const ok = await confirmSheet({
        title: '전적을 초기화할까요?',
        text: `총 <b>${o.total}경기</b>의 기록과 연승·승률이 모두 삭제됩니다. 이 작업은 되돌릴 수 없습니다.`,
        confirmLabel: '초기화',
        danger: true,
      });
      if (!ok) return;
      clearHistory();
      toast('전적을 초기화했습니다');
      paint();
    });
  }

  if (tab === 'online') paintRanking();
  else paint();
  return { destroy() {} };
}
