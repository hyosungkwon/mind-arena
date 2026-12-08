/* ==========================================================================
   views/stats.js — 전적 관리
   ========================================================================== */

import { loadState, setPlayers, clearHistory } from '../core/store.js';
import { summarize, rivalsSummary, timeAgo, matchLabel } from '../core/stats.js';
import { GAMES, getGame, gameTitle } from '../data.js';
import { esc, toast, confirmSheet } from '../core/ui.js';
import { sfx } from '../core/sfx.js';
import { renderRankList } from './online.js';
import { nickname, playerId } from '../core/net.js';
import { cachedSeason, loadCurrentSeason, daysLeftLabel, seasonBannerText } from '../core/season.js';
import { openShareCardModal } from '../core/share.js';
import { renderAvatarSVG } from '../core/avatar.js';
import {
  RECORD_CATALOG, recordMeta, formatRecordValue, localBest,
  fetchGameRecords, fetchGameWinRanks,
} from '../core/records.js';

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
  const initTab = params && params.get('tab');
  let tab = initTab === 'online' ? 'online' : (initTab === 'games' ? 'games' : 'mine');

  root.innerHTML = `<div class="stats-head">
      <h1>전적 관리</h1>
      <p>개인 전적 · 시즌 랭킹 · 게임별 난이도 최고 기록을 확인하세요.</p>
    </div>
    <div class="stat-tabs" role="tablist">
      <button type="button" data-tab="mine" class="${tab === 'mine' ? 'is-active' : ''}" role="tab">전체 전적</button>
      <button type="button" data-tab="online" class="${tab === 'online' ? 'is-active' : ''}" role="tab">시즌 랭킹</button>
      <button type="button" data-tab="games" class="${tab === 'games' ? 'is-active' : ''}" role="tab">게임별 랭킹</button>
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
    else if (tab === 'games') paintGameRanks();
    else paint();
  });

  let rankMode = 'season';
  let grMode = 'record'; // 'record' (최고점/최단시간) | 'wins' (14종 대전 승수)
  let grGame = RECORD_CATALOG[0].id;
  let grBucket = RECORD_CATALOG[0].buckets[0].id;
  let grWinGame = 'blackwhite';
  let grWinQuery = '';

  function paintGameRanks() {
    const meta = recordMeta(grGame) || RECORD_CATALOG[0];
    if (!meta.buckets.some((b) => b.id === grBucket)) grBucket = meta.buckets[0].id;
    const myBest = grMode === 'record' ? localBest(meta.id, grBucket) : null;

    body.innerHTML = `
      <div class="rank-intro">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <b>${grMode === 'record' ? '게임별 · 난이도별 기록' : '게임별 온라인 대전 승수'}</b>
          <div class="rank-toggle">
            <button type="button" data-grm="record" class="${grMode === 'record' ? 'is-active' : ''}">최고점·최단</button>
            <button type="button" data-grm="wins" class="${grMode === 'wins' ? 'is-active' : ''}">대전 승수</button>
          </div>
        </div>
        <span>${grMode === 'record'
          ? '같은 그림 찾기는 <b>최단 클리어 시간</b>, 결! 합! · 산수 퍼즐 · 메멘토는 <b>난이도별 최고 점수</b>로 순위를 겨룹니다.'
          : `${GAMES.length}종 모든 게임의 온라인 대전 승수 · 승률 순위를 개별적으로 확인합니다.`}</span>
      </div>

      ${grMode === 'record' ? `
        <div class="gr-chips">
          ${RECORD_CATALOG.map((g) => `<button type="button" class="gr-chip ${g.id === meta.id ? 'is-active' : ''}" data-grg="${g.id}">${esc(g.name)} <i>${esc(g.metricLabel)}</i></button>`).join('')}
        </div>
        <div class="gr-buckets">
          ${meta.buckets.map((b) => `<button type="button" class="gr-b-btn ${b.id === grBucket ? 'is-active' : ''}" data-grb="${b.id}">${esc(b.label)}</button>`).join('')}
        </div>
        <div class="gr-my-best">
          <span>내 최고 기록 (${esc(meta.buckets.find((b) => b.id === grBucket)?.label || '')})</span>
          <b>${myBest ? `${formatRecordValue(meta.id, myBest.value)}${myBest.sub ? ` <small>${esc(myBest.sub)}</small>` : ''}` : '아직 기록 없음'}</b>
        </div>
      ` : `
        <div style="margin-bottom:8px">
          <input type="search" class="input" id="gr-win-search" value="${esc(grWinQuery)}" placeholder="🔍 ${GAMES.length}종 게임 랭킹 검색…" aria-label="게임 랭킹 검색" style="min-height:38px;padding:7px 12px;font-size:13px">
        </div>
        <div class="gr-chips">
          ${GAMES.filter((g) => !grWinQuery || `${g.name} ${gameTitle(g)} ${g.sub || ''}`.toLowerCase().includes(grWinQuery.toLowerCase())).map((g) => `<button type="button" class="gr-chip ${g.id === grWinGame ? 'is-active' : ''}" data-grw="${g.id}">${esc(gameTitle(g))}</button>`).join('')}
        </div>
      `}

      <div id="gr-list" class="rank-box"><div class="rank-empty">불러오는 중…</div></div>
      <div style="height:12px"></div>
    `;

    body.querySelectorAll('[data-grm]').forEach((b) => {
      b.addEventListener('click', () => {
        sfx.tap();
        grMode = b.dataset.grm === 'wins' ? 'wins' : 'record';
        paintGameRanks();
      });
    });
    body.querySelectorAll('[data-grg]').forEach((b) => {
      b.addEventListener('click', () => {
        sfx.tap();
        grGame = b.dataset.grg;
        const m = recordMeta(grGame);
        if (m) grBucket = m.buckets[0].id;
        paintGameRanks();
      });
    });
    body.querySelectorAll('[data-grb]').forEach((b) => {
      b.addEventListener('click', () => {
        sfx.tap();
        grBucket = b.dataset.grb;
        paintGameRanks();
      });
    });
    const grSearch = body.querySelector('#gr-win-search');
    if (grSearch) {
      grSearch.addEventListener('input', (e) => {
        grWinQuery = e.target.value.trim();
        const chipsHost = body.querySelector('.gr-chips');
        if (chipsHost) {
          chipsHost.innerHTML = GAMES
            .filter((g) => !grWinQuery || `${g.name} ${gameTitle(g)} ${g.sub || ''}`.toLowerCase().includes(grWinQuery.toLowerCase()))
            .map((g) => `<button type="button" class="gr-chip ${g.id === grWinGame ? 'is-active' : ''}" data-grw="${g.id}">${esc(gameTitle(g))}</button>`)
            .join('');
          chipsHost.querySelectorAll('[data-grw]').forEach((b) => {
            b.addEventListener('click', () => {
              sfx.tap();
              grWinGame = b.dataset.grw;
              paintGameRanks();
            });
          });
        }
      });
    }
    body.querySelectorAll('[data-grw]').forEach((b) => {
      b.addEventListener('click', () => {
        sfx.tap();
        grWinGame = b.dataset.grw;
        paintGameRanks();
      });
    });

    const host = body.querySelector('#gr-list');
    const me = playerId();
    if (grMode === 'record') {
      fetchGameRecords(meta.id, grBucket, 20).then((rows) => {
        if (!host || !document.body.contains(host)) return;
        if (!rows.length) {
          host.innerHTML = `<div class="rank-empty">이 난이도에 아직 등록된 기록이 없습니다.<br>첫 기록의 주인공이 되어보세요!</div>`;
          return;
        }
        host.innerHTML = `<div class="rank-list">
          ${rows.map((r, i) => {
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;
            const topCls = i === 0 ? 'is-top1' : i === 1 ? 'is-top2' : i === 2 ? 'is-top3' : '';
            return `<div class="rank-row gr-row ${topCls} ${r.pid === me ? 'is-me' : ''}">
              <span class="rk-n">${medal}</span>
              <span class="rk-name gr-name">${renderAvatarSVG(r.avatar, { size: 22 })}${esc(r.name)}${r.pid === me ? '<i class="rk-me">나</i>' : ''}</span>
              <span class="rk-pts">${formatRecordValue(meta.id, r.value)}</span>
              <span class="rk-rec">${esc(r.sub || '—')}</span>
            </div>`;
          }).join('')}
        </div>`;
      }).catch(() => {
        if (host) host.innerHTML = `<div class="rank-empty">기록을 불러오지 못했습니다.</div>`;
      });
    } else {
      fetchGameWinRanks(grWinGame, 20).then((rows) => {
        if (!host || !document.body.contains(host)) return;
        if (!rows.length) {
          host.innerHTML = `<div class="rank-empty">이 게임의 온라인 대전 기록이 아직 없습니다.</div>`;
          return;
        }
        host.innerHTML = `<div class="rank-list">
          ${rows.map((r, i) => {
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`;
            const topCls = i === 0 ? 'is-top1' : i === 1 ? 'is-top2' : i === 2 ? 'is-top3' : '';
            const recTxt = r.games ? `${r.games}전 · ${Math.round(r.winRate * 100)}%` : '—';
            return `<div class="rank-row gr-row ${topCls} ${r.pid === me ? 'is-me' : ''}">
              <span class="rk-n">${medal}</span>
              <span class="rk-name gr-name">${renderAvatarSVG(r.avatar, { size: 22 })}${esc(r.name)}${r.pid === me ? '<i class="rk-me">나</i>' : ''}</span>
              <span class="rk-pts">${r.wins}승</span>
              <span class="rk-rec">${recTxt}</span>
            </div>`;
          }).join('')}
        </div>`;
      }).catch(() => {
        if (host) host.innerHTML = `<div class="rank-empty">랭킹을 불러오지 못했습니다.</div>`;
      });
    }
  }

  function paintRanking() {
    const season = cachedSeason();
    body.innerHTML = `
      <div class="rank-intro">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <b id="sr-season-title">${esc(seasonBannerText(season))}</b>
          <div class="rank-toggle">
            <button type="button" data-rmode="season" class="${rankMode === 'season' ? 'is-active' : ''}">시즌</button>
            <button type="button" data-rmode="all" class="${rankMode === 'all' ? 'is-active' : ''}">전체 포인트</button>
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
      const ttl = body.querySelector('#sr-season-title');
      if (ttl) ttl.textContent = seasonBannerText(s);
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

      <div class="section-head"><h2>모드별</h2><span class="sub">vs AI · 온라인</span></div>
      <div class="split-list">
        ${splitRow('🤖', 'AI 대전', sum.ai, `승률 ${sum.ai.total ? sum.ai.winRate + '%' : '—'} · 연승 ${sum.ai.streak}`)}
        ${sum.local.total ? splitRow('📱', '이전 로컬 기록', sum.local, localExtra) : ''}
        ${splitRow('🌐', '온라인 대전', sum.online, sum.online.total ? `승률 ${sum.online.winRate}% · 최고 연승 ${sum.online.best}` : '아직 기록이 없습니다')}
      </div>

      ${(() => {
        const rivals = rivalsSummary(6);
        if (!rivals.length) return '';
        return `<div class="section-head"><h2>온라인 상대별 전적</h2><span class="sub">상위 ${rivals.length}명</span></div>
        <div class="split-list">
          ${rivals.map((r) => splitRow('⚔️', r.name, r, `승률 ${r.winRate}% · 최근 ${timeAgo(r.lastPlayed)}`)).join('')}
        </div>`;
      })()}

      <div class="section-head"><h2>게임별</h2><span class="sub">${sum.games.length}종</span></div>
      <div id="stats-games">
        ${sum.games.length
          ? sum.games.map((g) => {
            const gmeta = getGame(g.id);
            const gLabel = gmeta ? gameTitle(gmeta) : g.name;
            const initial = gLabel.slice(0, 1) || '?';
            return `<div class="game-stat">
              <div class="gs-badge">${esc(initial)}</div>
              <div class="gs-main">
                <div class="t">
                  <b>${esc(gLabel)}</b>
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
                  <span class="a">${esc(g ? gameTitle(g) : m.gameId)}<span class="mode">${m.mode === 'ai' ? 'AI' : m.mode === 'online' ? '온라인' : '돌려쓰기'}</span></span>
                  <span class="b">${vs} · ${timeAgo(m.ts)}</span>
                </span>
                <span class="rr-score">${esc(score)}</span>
              </div>`;
            }).join('')}
          </div>`
        : `<div class="empty-state"><div class="big">📋</div>기록이 없습니다.</div>`}

      <div class="section-head"><h2>플레이어 이름</h2><span class="sub">AI 대전</span></div>
      <div class="name-form">
        <div class="field">
          <label for="nm-me">AI 대전에서 부를 이름</label>
          <input class="input" id="nm-me" maxlength="10" value="${esc(state.players.me)}" placeholder="나">
        </div>
        <button class="btn btn-gold btn-block" id="nm-save" type="button">이름 저장</button>
      </div>

      <div class="danger-zone">
        <h3>전적 초기화</h3>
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
      setPlayers({ me });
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
  else if (tab === 'games') paintGameRanks();
  else paint();
  return { destroy() {} };
}
