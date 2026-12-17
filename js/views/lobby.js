/* ==========================================================================
   views/lobby.js — 아케이드 로비
   ========================================================================== */

import { loadState, setPref, isAutoRuleHidden, setAutoRuleHidden, isFavorite, toggleFavorite, favoriteIds, recentGameIds } from '../core/store.js';
import { summarize } from '../core/stats.js';
import { GAMES, FILTERS, countByFilter, playerBucket, APP_VERSION, getGame, gameTitle, gameSub, ORIGINAL_NAMES } from '../data.js';
import { openModal, esc, toast, icons } from '../core/ui.js';
import { sfx } from '../core/sfx.js';
import { cachedWallet, loadWallet, formatPoints, formatCoins, formatGems } from '../core/wallet.js';
import {
  cachedSeason, cachedMySeason, loadCurrentSeason, loadMySeason,
  daysLeftLabel, seasonBannerText, isSeasonEndingSoon, seasonNumber, tierOf,
} from '../core/season.js';
import { myAvatar, renderAvatarSVG, openAvatarModal, avatarComboLabel } from '../core/avatar.js';
import { bwCrest, renderMemoryCrest, rpsEmblem } from '../core/art.js';
import { myTitle, claimableCount, openMissionsModal } from '../core/missions.js';
import { passProgress, passClaimableCount, passRewardSummary, openSeasonPassModal } from '../core/seasonpass.js';

const GENRE_FILTERS = ['전체', '심리', '전략', '수싸움', '기억', '퍼즐', '경매'];
const CURATIONS = [
  { id: 'new',    label: '✨ 신작',        fn: (g) => Number(g.phase) >= 17 },
  { id: 'duel',   label: '🔥 1:1 데스매치', fn: (g) => g.players === 2 },
  { id: 'mafia',  label: '🕵️ 마피아·정치',  fn: (g) => (g.genres || []).some((x) => /정치|생존/.test(x)) || ['spymafia', 'virusgame', 'corruptcops', 'zombietag', 'identityswap', 'loyalists', 'garnetthief'].includes(g.id) },
  { id: 'econ',   label: '💰 경매·경제',    fn: (g) => (g.genres || []).some((x) => /경매|협상/.test(x)) || ['stormmarket', 'mysteryexchange', 'investdonate', 'minershare', 'feastfamine'].includes(g.id) },
  { id: 'puzzle', label: '⚡ 빠른 퍼즐',    fn: (g) => (g.genres || []).some((x) => /퍼즐|기억/.test(x)) },
];

export function openRules(gameId, opts = {}) {
  const g = getGame(gameId);
  if (!g) return null;
  const auto = !!opts.auto;
  const offerPlay = !!opts.offerPlay && g.playable;
  const foot = auto
    ? `<label class="rule-noshow">
         <input type="checkbox" id="ma-rule-noshow">
         <span>이 게임 규칙 다시 보지 않기</span>
       </label>
       <button class="btn btn-gold" data-act="close" type="button">확인 · 게임하기</button>`
    : (offerPlay
      ? `<button class="btn btn-ghost" data-act="close" type="button">닫기</button>
         <button class="btn btn-gold" data-act="play" type="button">플레이</button>`
      : `<button class="btn btn-ghost btn-block" data-act="close" type="button">닫기</button>`);
  const api = openModal({
    kicker: gameSub(g) || 'RULEBOOK',
    title: `${gameTitle(g)} 규칙`,
    className: auto ? 'rules-auto-modal' : '',
    body: `<div class="rulebook">
      <div class="rb-meta">
        <span>👥 ${esc(g.playersLabel || '2인')}</span>
        <span>🎯 ${esc(g.roundLabel || '라운드 대전')}</span>
        <span>🏷 ${esc((g.genres || []).slice(0, 2).join(' · ') || '두뇌')}</span>
      </div>
      ${g.rules}
    </div>`,
    foot,
  });
  if (auto) {
    const persistChoice = () => {
      const cb = api.foot && api.foot.querySelector('#ma-rule-noshow');
      if (cb && cb.checked) setAutoRuleHidden(g.id, true);
    };
    api.setOnClose(persistChoice);
  }
  api.foot.querySelector('[data-act="close"]').addEventListener('click', () => { sfx.tap(); api.close(); });
  const playBtn = api.foot.querySelector('[data-act="play"]');
  if (playBtn) {
    playBtn.addEventListener('click', () => {
      api.close();
      location.hash = `#/game/${g.id}?mode=ai`;
    });
  }
  return api;
}

/** 게임 진입 시 기본 규칙 자동 팝업 ('다시 보지 않기' 선택 시 미표시 · 기존 매뉴얼 버튼은 그대로 유지) */
export function maybeOpenAutoRules(gameId) {
  if (!gameId) return null;
  if (isAutoRuleHidden(gameId)) return null;
  return openRules(gameId, { auto: true });
}

function artFor(g) {
  if (g.id === 'blackwhite') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-white has-art">${bwCrest(false)}<span>7</span></div>
        <div class="art-tile t-black has-art">${bwCrest(true)}<span>8</span></div>
      </div>
      <div class="art-vs">OBSIDIAN · IVORY</div>
    </div>`;
  }
  if (g.id === 'twosidepoker') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-two">
        <div class="art-two-card"><span class="a-front">?</span><span class="a-back">5</span></div>
        <div class="art-two-card"><span class="a-front">7</span><span class="a-back">?</span></div>
      </div>
      <div class="art-vs">FRONT · BACK</div>
    </div>`;
  }
  if (g.id === 'gyeolhap') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-gh">
        <span class="art-gh-t" style="background:#0b0d13;color:#4d8dff"><svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="14.5"/></svg></span>
        <span class="art-gh-t" style="background:#3b4357;color:#ff9a3d"><svg viewBox="0 0 48 48"><path d="M24 7.5 L41 39.5 L7 39.5 Z"/></svg></span>
        <span class="art-gh-t" style="background:#ccd5e6;color:#3fe0a1"><svg viewBox="0 0 48 48"><rect x="9.5" y="9.5" width="29" height="29" rx="4.5"/></svg></span>
      </div>
      <div class="art-vs">GYEOL! HAP!</div>
    </div>`;
  }
  if (g.id === 'samepicture') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-mm">
        <span class="art-mm-t">M</span>
        <span class="art-mm-t up">${renderMemoryCrest(1)}</span>
        <span class="art-mm-t up">${renderMemoryCrest(1)}</span>
        <span class="art-mm-t">M</span>
      </div>
      <div class="art-vs">CREST MEMORY</div>
    </div>`;
  }
  if (g.id === 'mathpuzzle') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-mp">
        <span>7</span><i>+</i><span>9</span><i>=</i><b>16</b>
      </div>
      <div class="art-vs">MAKE THE TARGET</div>
    </div>`;
  }
  if (g.id === 'twelve') {
    return `<div class="gc-art gc-art-twelve">
      <div class="art-glow"></div>
      <div class="art-tj">
        <span class="art-tj-p opp"><b>王</b><i>왕</i></span>
        <span class="art-tj-p opp"><b>將</b><i>장</i></span>
        <span class="art-tj-p mine"><b>相</b><i>상</i></span>
        <span class="art-tj-p mine king"><b>王</b><i>왕</i></span>
      </div>
      <div class="art-vs">3×4 STRATEGY</div>
    </div>`;
  }
  if (g.id === 'betrps') {
    return `<div class="gc-art gc-art-poker">
      <div class="art-glow"></div>
      <div class="art-rps">
        <span class="art-rps-c">${rpsEmblem('scissors')}</span>
        <span class="art-rps-c hot">${rpsEmblem('rock')}</span>
        <span class="art-rps-c">${rpsEmblem('paper')}</span>
      </div>
      <div class="art-chips"><i class="art-chip a"></i><i class="art-chip b"></i><i class="art-chip c"></i></div>
      <div class="art-vs">PREDICTION RPS</div>
    </div>`;
  }
  if (g.id === 'monorail') {
    return `<div class="gc-art gc-art-rail">
      <div class="art-glow"></div>
      <div class="art-rail">
        <svg viewBox="0 0 120 72" aria-hidden="true">
          <rect x="14" y="12" width="92" height="48" rx="22" fill="none" stroke="rgba(99,230,255,0.85)" stroke-width="5"/>
          <rect x="44" y="8" width="32" height="10" rx="4" fill="#d9b65f"/>
        </svg>
      </div>
      <div class="art-vs">LOOP RAIL</div>
    </div>`;
  }
  if (g.id === 'quattro') {
    return `<div class="gc-art gc-art-qt">
      <div class="art-glow"></div>
      <div class="art-qt">
        <span class="aq-c a">●</span><span class="aq-c b">▲</span><span class="aq-c c">■</span><span class="aq-c d">◆</span>
        <span class="aq-c b">▲</span><span class="aq-c a hot">●</span><span class="aq-c a hot">●</span><span class="aq-c a hot">●</span>
      </div>
      <div class="art-vs">FOUR IN A ROW · 2~4P</div>
    </div>`;
  }
  if (g.id === 'minority') {
    return `<div class="gc-art gc-art-mn">
      <div class="art-glow"></div>
      <div class="art-mn">
        <span class="am-pill yes"><b>YES</b><i>2</i></span>
        <span class="am-vs">VS</span>
        <span class="am-pill no"><b>NO</b><i>4</i></span>
      </div>
      <div class="art-vs">MINORITY SURVIVES · 5~7P</div>
    </div>`;
  }
  if (g.id === 'yut') {
    return `<div class="gc-art gc-art-yut">
      <div class="art-glow"></div>
      <div class="art-yut">
        <span class="ay-s flat">✕</span><span class="ay-s flat">✕</span><span class="ay-s flat">✕</span><span class="ay-s flat">✕</span>
      </div>
      <div class="art-vs">SURVIVAL YUT · 2~4P</div>
    </div>`;
  }
  if (g.id === 'society') {
    return `<div class="gc-art gc-art-soc">
      <div class="art-glow"></div>
      <div class="art-soc">
        <span class="as-vault">🏛 <b>×1.5</b></span>
        <span class="as-coins">🪙 +3 · 0 · +2</span>
      </div>
      <div class="art-vs">COOP OR BETRAY · 4~6P</div>
    </div>`;
  }
  if (g.id === 'memento') {
    return `<div class="gc-art gc-art-mem">
      <div class="art-glow"></div>
      <div class="art-mem">
        <i class="lit"></i><i></i><i class="lit"></i>
        <i></i><i class="lit"></i><i></i>
        <i class="lit"></i><i></i><i class="lit"></i>
      </div>
      <div class="art-vs">MEMORY SHARDS</div>
    </div>`;
  }
  if (g.id === 'wallgo') {
    return `<div class="gc-art gc-art-wg">
      <div class="art-glow"></div>
      <div class="art-wg">
        <span class="aw-c own-a">●</span><span class="aw-c own-a w-r"></span><span class="aw-c own-b">▲</span>
        <span class="aw-c own-a w-b"></span><span class="aw-c own-a w-r w-b"></span><span class="aw-c own-b"></span>
        <span class="aw-c own-b"></span><span class="aw-c own-b"></span><span class="aw-c own-b"></span>
      </div>
      <div class="art-vs">WALL GO · 2~4P</div>
    </div>`;
  }
  if (g.id === 'minusauction') {
    return `<div class="gc-art gc-art-ma">
      <div class="art-glow"></div>
      <div class="art-ma">
        <span class="ama-card"><b>-27</b><i>🪙 6</i></span>
        <span class="ama-chain">-18 · -19 · -20</span>
      </div>
      <div class="art-vs">MINUS AUCTION · 3~5P</div>
    </div>`;
  }
  if (g.id === 'gemauction') {
    return `<div class="gc-art gc-art-ga">
      <div class="art-glow"></div>
      <div class="art-ga">
        <span class="aga-gem g-dia">💎<i>5</i></span>
        <span class="aga-gem g-rub">🔺<i>4</i></span>
        <span class="aga-gem g-eme">💚<i>3</i></span>
        <span class="aga-gem g-sap">💙<i>3</i></span>
      </div>
      <div class="art-vs">SECRET BID · 3~5P</div>
    </div>`;
  }
  if (g.id === 'auctionbingo') {
    return `<div class="gc-art gc-art-ab">
      <div class="art-glow"></div>
      <div class="art-ab">
        <span class="aab-c hi">7</span><span class="aab-c hi">3</span><span class="aab-c hi">9</span>
        <span class="aab-c">2</span><span class="aab-c cur">5</span><span class="aab-c">8</span>
        <span class="aab-c">4</span><span class="aab-c">1</span><span class="aab-c">6</span>
      </div>
      <div class="art-vs">3×3 AUCTION BINGO · 3~5P</div>
    </div>`;
  }
  if (g.id === 'constellation') {
    return `<div class="gc-art gc-art-cs">
      <div class="art-glow"></div>
      <div class="art-cs">
        <span class="acs-c clash">5</span>
        <span class="acs-c clash">5</span>
        <span class="acs-c win">4<i>🌟+5</i></span>
        <span class="acs-c">2</span>
      </div>
      <div class="art-vs">CONSTELLATION · 4~6P</div>
    </div>`;
  }
  if (g.id === 'fakederby') {
    return `<div class="gc-art gc-art-fd">
      <div class="art-glow"></div>
      <div class="art-fd">
        <span class="afd-h win">⚡ 1st</span>
        <span class="afd-h">🌪 2nd</span>
        <span class="afd-tag">🎭 1 FAKE</span>
      </div>
      <div class="art-vs">FAKE DERBY · 4~6P</div>
    </div>`;
  }
  if (g.id === 'spymafia') {
    return `<div class="gc-art gc-art-sm">
      <div class="art-glow"></div>
      <div class="art-sm">
        <span class="asm-r spy">🕵️</span>
        <span class="asm-r det">🔍</span>
        <span class="asm-r doc">🛡</span>
        <span class="asm-r cit">👤</span>
      </div>
      <div class="art-vs">HIDDEN ROLES · 5~8P</div>
    </div>`;
  }
  if (g.id === 'virusgame') {
    return `<div class="gc-art gc-art-vg">
      <div class="art-glow"></div>
      <div class="art-vg">
        <span class="avg-p bio">☣️ VIRUS</span>
        <span class="avg-vs">VS</span>
        <span class="avg-p vac">🧪 100%</span>
      </div>
      <div class="art-vs">VIRUS SURVIVAL · 5~8P</div>
    </div>`;
  }
  if (g.id === 'rulerace') {
    return `<div class="gc-art gc-art-rr">
      <div class="art-glow"></div>
      <div class="art-rr">
        <span class="arr-d">🎲</span>
        <span class="arr-tag">⚡+2 · 🔥+2</span>
        <span class="arr-flag">🏁</span>
      </div>
      <div class="art-vs">RULE RACE · 4~8P</div>
    </div>`;
  }
  if (g.id === 'corruptcops') {
    return `<div class="gc-art gc-art-cc">
      <div class="art-glow"></div>
      <div class="art-cc">
        <span class="acc-b clean">🚓 PASS</span>
        <span class="acc-b corr">🕶 FAIL</span>
      </div>
      <div class="art-vs">CORRUPT COPS · 5~8P</div>
    </div>`;
  }
  if (g.id === 'pointgomoku') {
    return `<div class="gc-art gc-art-pg">
      <div class="art-glow"></div>
      <div class="art-pg">
        <span class="apg-s b"></span><span class="apg-s b"></span><span class="apg-s b"></span><span class="apg-s w"></span>
        <span class="apg-p">100P</span>
      </div>
      <div class="art-vs">POINT GOMOKU · 9×9</div>
    </div>`;
  }
  if (g.id === 'cardjangki') {
    return `<div class="gc-art gc-art-cj">
      <div class="art-glow"></div>
      <div class="art-cj">
        <span class="acj-p is-k">👑</span>
        <span class="acj-c">⏫</span>
        <span class="acj-c">⚡</span>
        <span class="acj-p">⚔️</span>
      </div>
      <div class="art-vs">CARD JANGKI · 5×5</div>
    </div>`;
  }
  if (g.id === 'yuttactics') {
    return `<div class="gc-art gc-art-ytt">
      <div class="art-glow"></div>
      <div class="art-ytt">
        <span class="aytt-c">도</span><span class="aytt-c">개</span><span class="aytt-c is-hi">윷</span><span class="aytt-c">모</span>
      </div>
      <div class="art-vs">YUT TACTICS · ZERO LUCK</div>
    </div>`;
  }
  if (g.id === 'betblackwhite') {
    return `<div class="gc-art gc-art-bbw">
      <div class="art-glow"></div>
      <div class="art-bbw">
        <span class="abbw-t is-b">8</span><span class="abbw-t is-w">5</span><span class="abbw-t is-b">0</span><span class="abbw-chip">🪙30</span>
      </div>
      <div class="art-vs">BET BLACK &amp; WHITE · 9R</div>
    </div>`;
  }
  if (g.id === 'secretprop') {
    return `<div class="gc-art gc-art-sp">
      <div class="art-glow"></div>
      <div class="art-sp">
        <span class="asp-b">🔮</span>
        <span class="asp-t">⭕ / ❌</span>
        <span class="asp-p">+5P</span>
      </div>
      <div class="art-vs">SECRET PROPOSITION · 1:1</div>
    </div>`;
  }
  if (g.id === 'formulahighlow') {
    return `<div class="gc-art gc-art-fhl">
      <div class="art-glow"></div>
      <div class="art-fhl">
        <span class="afhl-tag hi">▲20</span>
        <span class="afhl-eq">9×2+2</span>
        <span class="afhl-tag lo">▼1</span>
      </div>
      <div class="art-vs">FORMULA HIGH-LOW · 2~5P</div>
    </div>`;
  }
  if (g.id === 'russianroulette') {
    return `<div class="gc-art gc-art-rr">
      <div class="art-glow"></div>
      <div class="art-rr">
        <span class="arr-d is-live"></span><span class="arr-d"></span><span class="arr-d"></span>
        <span class="arr-d is-live"></span><span class="arr-d"></span><span class="arr-d"></span>
      </div>
      <div class="art-vs">RUSSIAN ROULETTE · 2~5P</div>
    </div>`;
  }
  if (g.id === 'heavy13') {
    return `<div class="gc-art gc-art-h13">
      <div class="art-glow"></div>
      <div class="art-h13">
        <span class="ah13-s">🪨</span><span class="ah13-s">🪨</span>
        <span class="ah13-lim">≤ 13kg</span>
      </div>
      <div class="art-vs">HEAVY 13 · 3~6P</div>
    </div>`;
  }
  if (g.id === 'stormmarket') {
    return `<div class="gc-art gc-art-sm">
      <div class="art-glow"></div>
      <div class="art-sm">
        <span class="asm-up">▲+9</span>
        <span class="asm-dn">▼-6</span>
        <span class="asm-g">100G</span>
      </div>
      <div class="art-vs">STORM MARKET · 4~8P</div>
    </div>`;
  }
  if (g.id === 'minershare') {
    return `<div class="gc-art gc-art-ms">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">⛏️</span><span class="ams-i">💎</span><span class="ams-i">💣</span>
      </div>
      <div class="art-vs">MINER'S SHARE · 3~8P</div>
    </div>`;
  }
  if (g.id === 'feastfamine') {
    return `<div class="gc-art gc-art-ff">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">🌾</span><span class="ams-i">🍞</span><span class="ams-i">🏜️</span>
      </div>
      <div class="art-vs">FEAST &amp; FAMINE · 4~8P</div>
    </div>`;
  }
  if (g.id === 'investdonate') {
    return `<div class="gc-art gc-art-id">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">🏢</span><span class="ams-i">💝</span><span class="ams-i">💸</span>
      </div>
      <div class="art-vs">INVEST &amp; DONATE · 4~8P</div>
    </div>`;
  }
  if (g.id === 'zombietag') {
    return `<div class="gc-art gc-art-zt">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">🧟</span><span class="ams-i">🤝</span><span class="ams-i">💉</span>
      </div>
      <div class="art-vs">ZOMBIE TAG · 5~8P</div>
    </div>`;
  }
  if (g.id === 'identityswap') {
    return `<div class="gc-art gc-art-is">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">👑</span><span class="ams-i">🔄</span><span class="ams-i">⛓️</span>
      </div>
      <div class="art-vs">IDENTITY SWAP · 5~8P</div>
    </div>`;
  }
  if (g.id === 'loyalists') {
    return `<div class="gc-art gc-art-loy">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">🛡️</span><span class="ams-i">⚖️</span><span class="ams-i">🗡️</span>
      </div>
      <div class="art-vs">LOYALISTS &amp; REBELS · 5~8P</div>
    </div>`;
  }
  if (g.id === 'monsterrace') {
    return `<div class="gc-art gc-art-mr">
      <div class="art-glow"></div>
      <div class="art-ms">
        <span class="ams-i">🧛</span><span class="ams-i">🐺</span><span class="ams-i">🎃</span>
      </div>
      <div class="art-vs">MONSTER RACE · 4~8P</div>
    </div>`;
  }
  if (g.id === 'blackwhite2') {
    return `<div class="gc-art gc-art-bw2">
      <div class="art-glow"></div>
      <div class="art-bw2">
        <div class="abw2-pts"><b>99P</b><span class="abw2-leds"><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i><i></i></span></div>
        <div class="abw2-chips"><span class="t-black">0~9</span><span class="t-white">10+</span></div>
      </div>
      <div class="art-vs">BLACK &amp; WHITE II · 99P</div>
    </div>`;
  }
  if (g.id === 'secretnumber') {
    return `<div class="gc-art gc-art-sn">
      <div class="art-glow"></div>
      <div class="art-sn">
        <span class="asn-num">?<b>7</b></span>
        <div class="asn-tix"><span>+</span><span>×</span><span>÷</span><span>0</span></div>
      </div>
      <div class="art-vs">SECRET NUMBER · 1~100</div>
    </div>`;
  }
  if (g.id === 'indianholdem') {
    return `<div class="gc-art gc-art-poker">
      <div class="art-cards">
        <div class="art-card c1">7</div>
        <div class="art-card c2">8</div>
        <div class="art-card c3">?</div>
      </div>
      <div class="art-vs">SHOWDOWN HOLD'EM</div>
    </div>`;
  }
  if (g.id === 'gradation') {
    return `<div class="gc-art gc-art-gd">
      <div class="art-glow"></div>
      <div class="art-gd">
        <i class="c-black"></i><i class="c-dark"></i><i class="c-light"></i><i class="c-white"></i><i class="c-light"></i><i class="c-dark"></i><i class="c-black"></i>
      </div>
      <div class="art-vs">GRADATION · SUM ≤ 30</div>
    </div>`;
  }
  if (g.id === 'formula') {
    return `<div class="gc-art gc-art-ft">
      <div class="art-glow"></div>
      <div class="art-ft">
        <span class="aft-c g">2</span><span class="aft-c g">^</span><span class="aft-c g">3</span>
        <span class="aft-c y">+</span><span class="aft-c g">1</span><span class="aft-c r">6</span>
        <span class="aft-c g">=</span><span class="aft-c y">2</span><span class="aft-c g">4</span>
      </div>
      <div class="art-vs">FORMULA TRAFFIC · 9 SLOTS</div>
    </div>`;
  }
  if (g.id === 'memorymaze') {
    return `<div class="gc-art gc-art-mmz">
      <div class="art-glow"></div>
      <div class="art-mmz">
        <span class="ammz-c b">B</span><span class="ammz-c"></span><span class="ammz-c hit-r"></span><span class="ammz-c ga">★</span>
        <span class="ammz-c"></span><span class="ammz-c hit-b"></span><span class="ammz-c"></span><span class="ammz-c"></span>
        <span class="ammz-c a">A</span><span class="ammz-c"></span><span class="ammz-c"></span><span class="ammz-c gb">★</span>
      </div>
      <div class="art-vs">MEMORY MAZE · 32 HIDDEN WALLS</div>
    </div>`;
  }
  if (g.id === 'doubleplan') {
    return `<div class="gc-art gc-art-dp">
      <div class="art-glow"></div>
      <div class="art-dp">
        <span class="adp-b red">6</span>
        <span class="adp-x">×2</span>
        <span class="adp-b blk">12</span>
      </div>
      <div class="art-vs">DOUBLE PLAN · RED &amp; BLACK</div>
    </div>`;
  }
  if (g.id === 'mineforget') {
    return `<div class="gc-art gc-art-mf">
      <div class="art-glow"></div>
      <div class="art-mf">
        <span class="amf-c t">💎</span><span class="amf-c n">2</span><span class="amf-c m">💣</span>
        <span class="amf-c n">3</span><span class="amf-c t">💎</span><span class="amf-c n">1</span>
        <span class="amf-c a">A</span><span class="amf-c n">2</span><span class="amf-c t">💎</span>
      </div>
      <div class="art-vs">MINE OF FORGETTING · 11×11</div>
    </div>`;
  }
  if (g.id === 'lovewins') {
    return `<div class="gc-art gc-art-lw">
      <div class="art-glow"></div>
      <div class="art-lw">
        <span class="alw-c s">✌</span>
        <span class="alw-c l">♥</span>
        <span class="alw-c x">🎭</span>
        <span class="alw-c r">✊</span>
      </div>
      <div class="art-vs">LOVE WINS ALL · 49 CARDS</div>
    </div>`;
  }
  if (g.id === 'colorlink') {
    return `<div class="gc-art gc-art-cl">
      <div class="art-glow"></div>
      <div class="art-cl">
        <svg viewBox="0 0 120 68" aria-hidden="true">
          <path d="M18 16 H58 V52 H102" fill="none" stroke="#ff5f6d" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M18 52 H40 V32 H80 V16 H102" fill="none" stroke="#4cc9f0" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="18" cy="16" r="7" fill="#ff5f6d"/><circle cx="102" cy="52" r="7" fill="#ff5f6d"/>
          <circle cx="18" cy="52" r="7" fill="#4cc9f0"/><circle cx="102" cy="16" r="7" fill="#4cc9f0"/>
        </svg>
      </div>
      <div class="art-vs">COLOR LINK · DISJOINT PATHS</div>
    </div>`;
  }
  if (g.id === 'numberjangki') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>👑</span></div>
        <div class="art-tile t-white"><span>1&gt;7</span></div>
      </div>
      <div class="art-vs">NUMBER JANGKI · 5×4</div>
    </div>`;
  }
  if (g.id === 'mancala') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🔴🔵</span></div>
        <div class="art-tile t-white"><span>🟡⚖</span></div>
      </div>
      <div class="art-vs">MANCALA BALANCE</div>
    </div>`;
  }
  if (g.id === 'seedpoker') {
    return `<div class="gc-art gc-art-poker">
      <div class="art-cards">
        <div class="art-card c1">15</div>
        <div class="art-card c2">🌱</div>
        <div class="art-card c3">1</div>
      </div>
      <div class="art-vs">SEED POKER · 3~6P</div>
    </div>`;
  }
  if (g.id === 'mysteryexchange') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>💎⚡</span></div>
        <div class="art-tile t-white"><span>📊?</span></div>
      </div>
      <div class="art-vs">MYSTERY EXCHANGE</div>
    </div>`;
  }
  if (g.id === 'mysterysign') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>★</span></div>
        <div class="art-tile t-white"><span>=?</span></div>
      </div>
      <div class="art-vs">MYSTERY SIGN · 1:1</div>
    </div>`;
  }
  if (g.id === 'garnetthief') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🕶️🚔</span></div>
        <div class="art-tile t-white"><span>💎</span></div>
      </div>
      <div class="art-vs">GARNET THIEF · 4~8P</div>
    </div>`;
  }
  if (g.id === 'hiddenword') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🔥88%</span></div>
        <div class="art-tile t-white"><span>🔤?</span></div>
      </div>
      <div class="art-vs">HIDDEN WORD · 2~6P</div>
    </div>`;
  }
  if (g.id === 'hitstay') {
    return `<div class="gc-art gc-art-poker">
      <div class="art-cards">
        <div class="art-card c1">?</div>
        <div class="art-card c2">10</div>
        <div class="art-card c3">-2</div>
      </div>
      <div class="art-vs">HIT, STAY · 3~6P</div>
    </div>`;
  }
  if (g.id === 'piggybank') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🐷🪙</span></div>
        <div class="art-tile t-white"><span>🔨?</span></div>
      </div>
      <div class="art-vs">PIGGY BANK · 2~4P</div>
    </div>`;
  }
  if (g.id === 'sniperholdem') {
    return `<div class="gc-art gc-art-poker">
      <div class="art-cards">
        <div class="art-card c1">7</div>
        <div class="art-card c2">🎯</div>
        <div class="art-card c3">7</div>
      </div>
      <div class="art-vs">SNIPER HOLD'EM · 2~6P</div>
    </div>`;
  }
  if (g.id === 'minusone') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>✌️</span></div>
        <div class="art-tile t-white"><span>-1</span></div>
      </div>
      <div class="art-vs">MINUS ONE · 2~6P</div>
    </div>`;
  }
  if (g.id === 'foodchain') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🦁🐍</span></div>
        <div class="art-tile t-white"><span>🦌🌾</span></div>
      </div>
      <div class="art-vs">FOOD CHAIN · 5~8P</div>
    </div>`;
  }
  if (g.id === 'wallgo2') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>■🧱</span></div>
        <div class="art-tile t-white"><span>●3P</span></div>
      </div>
      <div class="art-vs">WALL GO 2 · 3P</div>
    </div>`;
  }
  if (g.id === 'chainauction') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>⛓️×2</span></div>
        <div class="art-tile t-white"><span>=10</span></div>
      </div>
      <div class="art-vs">CHAIN AUCTION · 4~6P</div>
    </div>`;
  }
  if (g.id === 'suspicionbet') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🎭♥</span></div>
        <div class="art-tile t-white"><span>BET</span></div>
      </div>
      <div class="art-vs">SUSPICION BET · 2~6P</div>
    </div>`;
  }
  if (g.id === 'elevator') {
    return `<div class="gc-art">
      <div class="art-glow"></div>
      <div class="art-tiles">
        <div class="art-tile t-black"><span>🛗6F</span></div>
        <div class="art-tile t-white"><span>🚫3P</span></div>
      </div>
      <div class="art-vs">ELEVATOR · 3~8P</div>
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

function playableCard(g, index, fav = false) {
  const isNew = Number(g.phase) >= 17;
  const title = gameTitle(g);
  const sub = gameSub(g);
  return `<article class="game-card" data-game="${g.id}">
    ${artFor(g)}
    <button type="button" class="gc-fav ${fav ? 'is-on' : ''}" data-fav="${g.id}" aria-label="${esc(title)} 즐겨찾기" aria-pressed="${fav ? 'true' : 'false'}">${fav ? '★' : '☆'}</button>
    <div class="gc-body">
      <div class="gc-top">
        <span class="badge ${isNew ? 'badge-new' : 'badge-live'}">${isNew ? '✨ NEW' : '플레이 가능'}</span>
        <span class="gc-num">${String(index + 1).padStart(2, '0')}</span>
      </div>
      <h3>${esc(title)}<small>${esc(sub)}</small></h3>
      <p class="gc-desc">${esc(g.desc)}</p>
      <div class="gc-meta">
        <span class="hl">${esc(g.playersLabel)}</span><span class="sep">·</span>
        <span>${g.genres.map(esc).join(' · ')}</span><span class="sep">·</span>
        <span>${esc(g.roundLabel)}</span>
      </div>
      <div class="gc-actions">
        <button class="btn btn-gold" data-go="#/game/${g.id}?mode=ai" type="button">AI 대전</button>
        <button class="btn btn-online" data-go="#/online?game=${g.id}" type="button">온라인</button>
        <button class="btn btn-ghost gc-rule" data-rule="${g.id}" type="button" aria-label="규칙 보기">
          ${icons.book}
        </button>
      </div>
    </div>
  </article>`;
}

function compactCard(g, fav = false) {
  const isNew = Number(g.phase) >= 17;
  const gTag = (g.genres && g.genres[0]) || '두뇌';
  const title = gameTitle(g);
  return `<article class="game-card is-compact" data-game="${g.id}">
    <div class="gcc-head">
      <span class="gcc-ico" aria-hidden="true">${g.icon || '🎮'}</span>
      <span class="gcc-pill">${esc(g.playersLabel || '2인')}</span>
      ${isNew ? '<span class="gcc-new">NEW</span>' : ''}
      <button type="button" class="gcc-fav ${fav ? 'is-on' : ''}" data-fav="${g.id}" aria-label="${esc(title)} 즐겨찾기" aria-pressed="${fav ? 'true' : 'false'}">${fav ? '★' : '☆'}</button>
    </div>
    <h3 class="gcc-title">${esc(title)}</h3>
    <div class="gcc-sub">${esc(gTag)} · ${esc(g.roundLabel || '')}</div>
    <p class="gcc-desc">${esc(g.desc)}</p>
    <div class="gcc-actions">
      <button class="btn btn-gold btn-sm" data-go="#/game/${g.id}?mode=ai" type="button">AI</button>
      <button class="btn btn-online btn-sm" data-go="#/online?game=${g.id}" type="button">온라인</button>
      <button class="btn btn-ghost btn-sm gcc-rule" data-rule="${g.id}" type="button" aria-label="${esc(title)} 규칙">${icons.book}</button>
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

function todayPick() {
  const kstMs = Date.now() + 9 * 3600 * 1000;
  const dayIdx = Math.floor(kstMs / 86400000);
  const d = new Date(kstMs);
  const dateLabel = `${d.getUTCMonth() + 1}.${String(d.getUTCDate()).padStart(2, '0')}`;
  const playable = GAMES.filter((g) => g.playable);
  return { game: playable[dayIdx % playable.length] || GAMES[0], dateLabel };
}

export function renderLobby(root, params, ctx) {
  const state = loadState();
  const sum = summarize();
  let filter = 'all';
  let genre = '전체';
  let curation = '';
  let sortBy = 'default'; // 'default' | 'newest' | 'fav'
  let query = '';
  let viewMode = (state.prefs && state.prefs.lobbyView) === 'detail' ? 'detail' : 'compact';
  let advOpen = false;
  const recentIds = recentGameIds(6);
  const recentGames = recentIds.map((id) => getGame(id)).filter(Boolean);

  const total = sum.overall.total;
  const rate = sum.overall.winRate;
  const wallet0 = cachedWallet();
  const season0 = cachedSeason();
  const mySeason0 = cachedMySeason(season0.id);
  const tier0 = tierOf(mySeason0.peak || mySeason0.points);
  const pick = todayPick();
  const title0 = myTitle();
  const claim0 = claimableCount();
  const pass0 = passProgress(season0.id);
  const seasonUrgent0 = isSeasonEndingSoon(season0);
  const seasonEnded0 = !!season0.isExpired || season0.status === 'ended';
  const passPreviewTxt = passRewardSummary();
  let destroyed = false;

  root.innerHTML = `
    <section class="hero">
      <div class="sys lobby-sys" role="status" aria-live="polite">
        <div class="sys-top">
          <span class="sys-tag">SYSTEM</span>
          <span class="sys-main" id="lb-sys-main">${GAMES.length}종 게임 플레이 가능 · ${esc(seasonBannerText(season0))}</span>
        </div>
        <div class="sys-subline">v${esc(APP_VERSION)} · AI · LOCAL · ONLINE MAX 8P · ${total > 0 ? `${total}전 승률 ${rate}%` : 'READY'}<i class="caret"></i></div>
      </div>
      <div class="hero-top-row">
        <span class="hero-kicker ${seasonUrgent0 ? 'is-urgent' : ''} ${seasonEnded0 ? 'is-ended' : ''}" id="lb-season"><i class="dot"></i>${esc(seasonBannerText(season0))}</span>
        <div class="hero-top-btns">
          <button class="hero-mission-btn" data-act="missions" type="button" aria-label="일일 미션 및 출석">
            <span>🎁 미션</span>
            <i class="hm-dot" id="lb-m-dot" ${claim0 > 0 ? '' : 'hidden'}>${claim0}</i>
          </button>
          <button class="hero-av-btn" data-act="avatar" type="button" aria-label="아바타 꾸미기">
            <span id="lb-av-slot">${renderAvatarSVG(myAvatar(), { size: 30 })}</span>
            <span>의상실</span>
          </button>
        </div>
      </div>
      <div class="hero-title-chip" id="lb-title-chip" data-act="missions" role="button" tabindex="0">
        <span>${title0.ico} ${esc(title0.name)}</span>
      </div>
      <h1 class="hero-title">MIND<span>ARENA</span><span class="thin">${GAMES.length}종 두뇌·심리전 아케이드</span></h1>
      <p class="hero-sub">더 지니어스 · 데블스플랜류 <b>두뇌·심리전 아케이드</b><br>AI 대전부터 온라인 방까지, 두뇌로 겨루는 한 판.</p>

      <button type="button" class="hero-char-strip" data-act="avatar" aria-label="내 전신 SD 아바타 꾸미기">
        <span class="hcs-av" id="lb-char-full">${renderAvatarSVG(myAvatar(), { height: 108, full: true })}</span>
        <span class="hcs-info">
          <span class="hcs-k">MY SD CHARACTER</span>
          <b id="lb-char-name">${esc(state.players.me || '나')}</b>
          <span class="hcs-combo" id="lb-char-combo">${esc(avatarComboLabel(myAvatar()))}</span>
        </span>
        <span class="hcs-go">의상실 ›</span>
      </button>

      <div class="record-strip">
        <a href="#/online">
          <span class="k">대전 포인트</span>
          <span class="v gold" id="lb-wallet">${formatPoints(wallet0.balance)}</span>
        </a>
        <a href="#/lobby" data-act="avatar">
          <span class="k">🪙 코인 · 💎</span>
          <span class="v green" id="lb-coins">${formatCoins(wallet0.coins)}</span>
        </a>
        <a href="#/stats?tab=online">
          <span class="k" id="lb-tier-k">${tier0.ico} ${esc(tier0.name)}</span>
          <span class="v" id="lb-sp">${formatPoints(mySeason0.points)}</span>
        </a>
      </div>
      <button type="button" class="pass-strip" data-act="pass" id="lb-pass-strip">
        <span class="ps-lv" id="lb-pass-lv">🎫 LV.${pass0.level}</span>
        <span class="ps-main">
          <b id="lb-pass-title">시즌 ${seasonNumber(season0)} 패스</b>
          <span class="ps-preview" id="lb-pass-preview">시즌 보상 미리보기 · ${esc(passPreviewTxt)}</span>
          <span class="ps-bar"><i id="lb-pass-fill" style="width:${pass0.pct}%"></i></span>
        </span>
        <span class="ps-go" id="lb-pass-go">${pass0.claimable > 0 ? `<em class="hm-dot">${pass0.claimable}</em> 보상 받기` : '열기 ›'}</span>
      </button>
    </section>

    <a class="online-strip" href="#/online">
      <span class="os-badge">LIVE</span>
      <span class="os-main">
        <b>온라인 방 · 공개 매치 · 관전</b>
        <span class="os-sub">열린 공개 방 바로 입장 · 친선 0P / 50P / 200P · 실시간 관전</span>
      </span>
      <span class="os-go">입장 ›</span>
    </a>

    ${pick.game ? `<section class="today-pick" aria-label="오늘의 추천 매치">
      <div class="tp-top">
        <span class="tp-k">✦ TODAY'S MATCH · ${esc(pick.dateLabel)}</span>
        <span class="tp-meta">${esc(pick.game.playersLabel)} · ${esc(pick.game.roundLabel)}</span>
      </div>
      <div class="tp-body">
        <div class="tp-info">
          <div class="tp-name">${esc(gameTitle(pick.game))} <small>${esc(gameSub(pick.game))}</small></div>
          <p class="tp-desc">${esc(pick.game.desc)}</p>
        </div>
        <div class="tp-acts">
          <button class="btn btn-gold btn-sm" data-go="#/game/${pick.game.id}?mode=ai" type="button">AI 대전</button>
          <button class="btn btn-online btn-sm" data-go="#/online?game=${pick.game.id}" type="button">공개 방</button>
        </div>
      </div>
    </section>` : ''}

    ${recentGames.length ? `<section class="recent-strip" aria-label="최근 플레이 게임">
      <div class="rc-s-head"><span>⏱ 최근 플레이</span><i>바로 시작</i></div>
      <div class="rc-s-row">
        ${recentGames.map((g) => `<button type="button" class="rc-pill" data-go="#/game/${g.id}?mode=ai"><span>${g.icon || '🎮'}</span><b>${esc(gameTitle(g))}</b></button>`).join('')}
      </div>
    </section>` : ''}

    <div class="lb-curate-row" role="tablist" aria-label="테마 컬렉션">
      ${CURATIONS.map((c) => `<button type="button" class="lb-curate-chip" data-curate="${c.id}">${c.label}</button>`).join('')}
    </div>

    <div class="filter-wrap">
      <div class="lb-search-row">
        <input type="search" class="input lb-search-in" id="lb-search" placeholder="🔍 ${GAMES.length}종 게임 이름·장르 검색…" autocomplete="off" aria-label="게임 검색">
        <button type="button" class="lb-tool-btn" data-act="random-pick" aria-label="랜덤 게임 추천" title="랜덤 추천">🎲</button>
        <button type="button" class="lb-tool-btn" data-act="toggle-view" id="lb-view-btn" aria-label="목록 보기 전환" title="${viewMode === 'compact' ? '상세 카드로 보기' : '컴팩트 2열 보기'}">${viewMode === 'compact' ? '▭' : '▦'}</button>
      </div>
      <div class="filter-tabs" role="tablist">
        ${FILTERS.map((f) => `
          <button type="button" data-filter="${f.id}" class="${f.id === 'all' ? 'is-active' : ''}" role="tab">
            ${esc(f.label)}<span class="n">${countByFilter(f.id)}</span>
          </button>`).join('')}
        <button type="button" data-filter="fav" role="tab">⭐ 즐겨찾기<span class="n" id="lb-fav-n">${favoriteIds().length}</span></button>
        <button type="button" class="lb-adv-btn" data-act="toggle-adv" id="lb-adv-btn" aria-expanded="false">필터·정렬 ▾<i class="lb-adv-dot" id="lb-adv-dot" hidden></i></button>
      </div>
      <div class="lb-adv-panel" id="lb-adv-panel" hidden>
        <div class="genre-tabs" role="tablist" aria-label="장르 필터">
          ${GENRE_FILTERS.map((g) => `
            <button type="button" data-genre="${g}" class="${g === '전체' ? 'is-active' : ''}">${esc(g)}</button>`).join('')}
        </div>
        <div class="sort-tabs" role="tablist" aria-label="정렬">
          <button type="button" data-sort="default" class="is-active">기본순</button>
          <button type="button" data-sort="newest">최신 출시순</button>
          <button type="button" data-sort="fav">⭐ 즐겨찾기 우선</button>
        </div>
      </div>
    </div>

    <div id="lobby-list"></div>

    <div class="lobby-note">
      <b>COMPLETE ARCADE</b> — 로비 카탈로그 <b>${GAMES.length}종 100% 플레이 가능</b> · 포인트 경제 · 시즌제 · 일일 미션/출석 · 2.5D 아바타 의상실 · 최대 8인 공개 방/다중 관전을 지원합니다.
      <span class="ver">MIND ARENA v${APP_VERSION} · 비현금 게임 전용 포인트</span>
      <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:8px">
        <button type="button" class="portal-link" data-act="open-terms">이용약관 · 개인정보처리방침</button>
        <a class="portal-link" href="https://hyosungkwon.github.io/" target="_blank" rel="noopener noreferrer">← 통합 포털로</a>
      </div>
    </div>
  `;

  const listEl = root.querySelector('#lobby-list');

  function matchesFilter(g, favSet) {
    if (curation) {
      const cur = CURATIONS.find((c) => c.id === curation);
      if (cur && !cur.fn(g)) return false;
    }
    if (filter === 'fav') {
      if (!favSet.has(g.id)) return false;
    } else if (filter !== 'all' && playerBucket(g) !== filter) return false;
    if (genre !== '전체' && !(g.genres || []).some((x) => x.includes(genre))) return false;
    if (query) {
      const q = query.toLowerCase();
      const orig = ORIGINAL_NAMES[g.id];
      const hay = `${g.name} ${g.sub || ''} ${orig ? `${orig.name} ${orig.sub}` : ''} ${g.desc || ''} ${(g.genres || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function paint() {
    const favList = favoriteIds();
    const favSet = new Set(favList);
    const favBadge = root.querySelector('#lb-fav-n');
    if (favBadge) favBadge.textContent = String(favList.length);

    let playable = GAMES.filter((g) => g.playable && matchesFilter(g, favSet));
    if (sortBy === 'newest') {
      playable = playable.slice().reverse();
    } else if (sortBy === 'fav') {
      playable = playable.slice().sort((a, b) => (favSet.has(b.id) ? 1 : 0) - (favSet.has(a.id) ? 1 : 0));
    }
    const soon = GAMES.filter((g) => !g.playable && matchesFilter(g, favSet));

    const advDot = root.querySelector('#lb-adv-dot');
    if (advDot) advDot.hidden = genre === '전체' && sortBy === 'default';

    listEl.innerHTML = `
      ${playable.length ? `
        <div class="section-head">
          <h2>${filter === 'fav' ? '⭐ 즐겨찾기 게임' : '지금 플레이'}</h2>
          <span class="sub">${playable.length}종 · ${viewMode === 'compact' ? '2열 컴팩트' : '상세 카드'}</span>
        </div>
        <div class="game-list ${viewMode === 'compact' ? 'is-compact-grid' : ''}">
          ${viewMode === 'compact'
            ? playable.map((g) => compactCard(g, favSet.has(g.id))).join('')
            : playable.map((g, i) => playableCard(g, i, favSet.has(g.id))).join('')}
        </div>
      ` : ''}
      ${soon.length ? `
        <div class="section-head">
          <h2>다음 라운드</h2>
          <span class="sub">준비 중 ${soon.length}종</span>
        </div>
        <div class="soon-list">${soon.map(soonCard).join('')}</div>
      ` : ''}
      ${!playable.length && !soon.length ? `
        <div class="empty-state"><div class="big">${filter === 'fav' ? '☆' : '🗂'}</div>${filter === 'fav' ? '아직 즐겨찾기한 게임이 없습니다.<br>게임 카드 우측 상단의 ☆를 눌러 추가해 보세요.' : '조건에 맞는 게임이 없습니다.'}</div>
      ` : ''}
    `;
  }

  function refreshLobbyHud(w) {
    if (destroyed) return;
    if (w) {
      const el = root.querySelector('#lb-wallet');
      if (el) el.textContent = formatPoints(w.balance);
      const cel = root.querySelector('#lb-coins');
      if (cel) cel.textContent = formatCoins(w.coins);
    }
    const cnt = claimableCount();
    const dot = root.querySelector('#lb-m-dot');
    if (dot) {
      dot.textContent = String(cnt);
      dot.hidden = cnt <= 0;
    }
    const t = myTitle();
    const tc = root.querySelector('#lb-title-chip span');
    if (tc) tc.textContent = `${t.ico} ${t.name}`;

    const pr = passProgress();
    const plv = root.querySelector('#lb-pass-lv');
    const pfill = root.querySelector('#lb-pass-fill');
    const pgo = root.querySelector('#lb-pass-go');
    if (plv) plv.textContent = `🎫 LV.${pr.level}`;
    if (pfill) pfill.style.width = `${pr.pct}%`;
    if (pgo) pgo.innerHTML = pr.claimable > 0 ? `<em class="hm-dot">${pr.claimable}</em> 보상 받기` : '열기 ›';
  }

  function onClick(e) {
    const t = e.target.closest('[data-fav], [data-sort], [data-go], [data-rule], [data-soon], [data-filter], [data-genre], [data-curate], [data-act]');
    if (!t) return;
    if (t.dataset.curate) {
      sfx.tap();
      curation = curation === t.dataset.curate ? '' : t.dataset.curate;
      root.querySelectorAll('[data-curate]').forEach((b) => b.classList.toggle('is-active', b.dataset.curate === curation));
      paint();
      return;
    }
    if (t.dataset.fav) {
      const added = toggleFavorite(t.dataset.fav);
      sfx.tap();
      const g = getGame(t.dataset.fav);
      toast(added ? `⭐ ${g ? g.name : ''} 즐겨찾기 추가` : `${g ? g.name : ''} 즐겨찾기 해제`, 1400);
      paint();
      return;
    }
    if (t.dataset.sort) {
      sortBy = t.dataset.sort;
      sfx.tap();
      root.querySelectorAll('[data-sort]').forEach((b) => b.classList.toggle('is-active', b === t));
      paint();
      return;
    }
    if (t.dataset.act === 'toggle-view') {
      sfx.tap();
      viewMode = viewMode === 'compact' ? 'detail' : 'compact';
      setPref('lobbyView', viewMode);
      const vb = root.querySelector('#lb-view-btn');
      if (vb) {
        vb.textContent = viewMode === 'compact' ? '▭' : '▦';
        vb.title = viewMode === 'compact' ? '상세 카드로 보기' : '컴팩트 2열 보기';
      }
      toast(viewMode === 'compact' ? '2열 컴팩트 보기로 전환했습니다' : '상세 카드 보기로 전환했습니다', 1400);
      paint();
      return;
    }
    if (t.dataset.act === 'toggle-adv') {
      sfx.tap();
      advOpen = !advOpen;
      const panel = root.querySelector('#lb-adv-panel');
      const btn = root.querySelector('#lb-adv-btn');
      if (panel) panel.hidden = !advOpen;
      if (btn) {
        btn.setAttribute('aria-expanded', advOpen ? 'true' : 'false');
        btn.classList.toggle('is-open', advOpen);
      }
      return;
    }
    if (t.dataset.act === 'random-pick') {
      sfx.flip();
      const favSet = new Set(favoriteIds());
      const pool = GAMES.filter((g) => g.playable && matchesFilter(g, favSet));
      const src = pool.length ? pool : GAMES.filter((g) => g.playable);
      const showPick = () => {
        const g = src[Math.floor(Math.random() * src.length)];
        const api = openModal({
          kicker: 'RANDOM MATCH PICK',
          title: `${g.icon || '🎲'} ${gameTitle(g)}`,
          body: `<p style="margin:0 0 10px;color:var(--ink-dim);font-size:14px;line-height:1.6">${esc(g.desc)}</p>
            <div class="rb-meta"><span>👥 ${esc(g.playersLabel)}</span><span>🎯 ${esc(g.roundLabel)}</span><span>🏷 ${esc((g.genres || []).join(' · '))}</span></div>`,
          foot: `<button class="btn btn-ghost" data-rp="again" type="button">🔄 다시 뽑기</button>
                 <button class="btn btn-online" data-rp="online" type="button">온라인 방</button>
                 <button class="btn btn-gold" data-rp="ai" type="button">AI 대전</button>`,
        });
        api.foot.addEventListener('click', (ev) => {
          const b = ev.target.closest('[data-rp]');
          if (!b) return;
          sfx.tap();
          api.close();
          if (b.dataset.rp === 'again') showPick();
          else if (b.dataset.rp === 'online') (ctx && ctx.go ? ctx.go(`#/online?game=${g.id}`) : (location.hash = `#/online?game=${g.id}`));
          else (ctx && ctx.go ? ctx.go(`#/game/${g.id}?mode=ai`) : (location.hash = `#/game/${g.id}?mode=ai`));
        });
      };
      showPick();
      return;
    }
    if (t.dataset.act === 'open-terms') {
      sfx.tap();
      window.dispatchEvent(new CustomEvent('ma:open-terms', { detail: { tab: 'terms' } }));
      return;
    }
    if (t.dataset.act === 'pass') {
      sfx.tap();
      openSeasonPassModal({ onUpdate: (w) => refreshLobbyHud(w) });
      return;
    }
    if (t.dataset.act === 'missions') {
      sfx.tap();
      openMissionsModal({ onUpdate: (w) => refreshLobbyHud(w) });
      return;
    }
    if (t.dataset.act === 'avatar') {
      e.preventDefault();
      sfx.tap();
      openAvatarModal({
        onSave: (av) => {
          syncLobbyAvatar(av);
          refreshLobbyHud(cachedWallet());
        },
      });
      return;
    }
    if (t.dataset.filter) {
      filter = t.dataset.filter;
      sfx.tap();
      root.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('is-active', b === t));
      paint();
      return;
    }
    if (t.dataset.genre) {
      genre = t.dataset.genre;
      sfx.tap();
      root.querySelectorAll('[data-genre]').forEach((b) => b.classList.toggle('is-active', b === t));
      paint();
      return;
    }
    if (t.dataset.go) {
      sfx.tap();
      if (ctx && ctx.go) ctx.go(t.dataset.go);
      else location.hash = t.dataset.go;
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
  }
  function syncLobbyAvatar(av) {
    const cur = av || myAvatar();
    const slot = root.querySelector('#lb-av-slot');
    if (slot) slot.innerHTML = renderAvatarSVG(cur, { size: 30 });
    const fullEl = root.querySelector('#lb-char-full');
    if (fullEl) fullEl.innerHTML = renderAvatarSVG(cur, { height: 108, full: true });
    const comboEl = root.querySelector('#lb-char-combo');
    if (comboEl) comboEl.textContent = avatarComboLabel(cur);
  }
  function onAvatarChange(ev) {
    if (destroyed) return;
    syncLobbyAvatar(ev && ev.detail);
  }
  const searchEl = root.querySelector('#lb-search');
  function onSearch() {
    query = (searchEl && searchEl.value || '').trim();
    paint();
  }
  root.addEventListener('click', onClick);
  if (searchEl) searchEl.addEventListener('input', onSearch);
  window.addEventListener('ma:avatar-change', onAvatarChange);

  paint();
  loadWallet().then((w) => {
    if (destroyed) return;
    refreshLobbyHud(w);
  }).catch(() => {});
  loadCurrentSeason().then(async (season) => {
    if (destroyed) return;
    const kEl = root.querySelector('#lb-season');
    if (kEl) {
      kEl.innerHTML = `<i class="dot"></i>${esc(seasonBannerText(season))}`;
      kEl.classList.toggle('is-urgent', isSeasonEndingSoon(season));
      kEl.classList.toggle('is-ended', !!season.isExpired || season.status === 'ended');
    }
    const ptEl = root.querySelector('#lb-pass-title');
    if (ptEl) ptEl.textContent = `시즌 ${seasonNumber(season)} 패스`;
    refreshLobbyHud();
    const my = await loadMySeason(undefined, season);
    if (destroyed) return;
    const tier = tierOf(my.peak || my.points);
    const tkEl = root.querySelector('#lb-tier-k');
    const spEl = root.querySelector('#lb-sp');
    if (tkEl) tkEl.textContent = `${tier.ico} ${tier.name}`;
    if (spEl) spEl.textContent = formatPoints(my.points);
  }).catch(() => {});
  return {
    destroy() {
      destroyed = true;
      root.removeEventListener('click', onClick);
      if (searchEl) searchEl.removeEventListener('input', onSearch);
      window.removeEventListener('ma:avatar-change', onAvatarChange);
    },
  };
}
