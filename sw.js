/* ==========================================================================
   MIND ARENA · Service Worker
   전략: network-first (항상 최신) → 오프라인일 때만 캐시 폴백
   ========================================================================== */

const VERSION = 'mind-arena-v7.30.0';

const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/base.css',
  './css/avatar.css',
  './css/lobby.css',
  './css/game.css',
  './css/stats.css',
  './css/online.css',
  './js/main.js',
  './js/data.js',
  './js/core/store.js',
  './js/core/bot.js',
  './js/core/stats.js',
  './js/core/ui.js',
  './js/core/sfx.js',
  './js/core/fx.js',
  './js/core/share.js',
  './js/core/avatar2-parts.js',
  './js/core/avatar.js',
  './js/core/avatar-skins.js',
  './js/core/art.js',
  './js/core/social.js',
  './js/core/records.js',
  './js/core/missions.js',
  './js/core/seasonpass.js',
  './js/core/belief.js',
  './js/core/turn-timer.js',
  './js/core/net.js',
  './js/core/auth.js',
  './js/core/wallet.js',
  './js/core/season.js',
  './js/core/netplay.js',
  './js/core/online-guard.js',
  './js/views/lobby.js',
  './js/views/stats.js',
  './js/views/online.js',
  './js/games/blackwhite.js',
  './js/games/blackwhite2.js',
  './js/games/secretnumber.js',
  './js/games/indianholdem.js',
  './js/games/gradation.js',
  './js/games/formula.js',
  './js/games/memorymaze.js',
  './js/games/doubleplan.js',
  './js/games/mineforget.js',
  './js/games/lovewins.js',
  './js/games/colorlink.js',
  './js/games/indianpoker.js',
  './js/games/twosidepoker.js',
  './js/games/gyeolhap.js',
  './js/games/samepicture.js',
  './js/games/mathpuzzle.js',
  './js/games/twelve.js',
  './js/games/betrps.js',
  './js/games/monorail.js',
  './js/games/quattro.js',
  './js/games/minority.js',
  './js/games/yut.js',
  './js/games/society.js',
  './js/games/memento.js',
  './js/games/wallgo-core.js',
  './js/games/wallgo.js',
  './js/games/minusauction.js',
  './js/games/gemauction.js',
  './js/games/auctionbingo.js',
  './js/games/constellation.js',
  './js/games/fakederby.js',
  './js/games/spymafia.js',
  './js/games/virusgame.js',
  './js/games/rulerace.js',
  './js/games/corruptcops.js',
  './js/games/pointgomoku.js',
  './js/games/cardjangki.js',
  './js/games/yuttactics.js',
  './js/games/betblackwhite.js',
  './js/games/secretprop.js',
  './js/games/formulahighlow.js',
  './js/games/russianroulette.js',
  './js/games/heavy13.js',
  './js/games/stormmarket.js',
  './js/games/minershare.js',
  './js/games/feastfamine.js',
  './js/games/investdonate.js',
  './js/games/zombietag.js',
  './js/games/identityswap.js',
  './js/games/loyalists.js',
  './js/games/monsterrace.js',
  './js/games/numberjangki.js',
  './js/games/mancala.js',
  './js/games/seedpoker.js',
  './js/games/mysteryexchange.js',
  './js/games/mysterysign.js',
  './js/games/garnetthief.js',
  './js/games/hiddenword.js',
  './js/games/hitstay.js',
  './js/games/piggybank.js',
  './js/games/sniperholdem.js',
  './js/games/minusone.js',
  './js/games/foodchain.js',
  './js/games/wallgo2.js',
  './js/games/chainauction.js',
  './js/games/suspicionbet.js',
  './js/games/elevator.js',
  './js/games/erclinic.js',
  './assets/icon.svg',
  './assets/memory/m01.webp',
  './assets/memory/m02.webp',
  './assets/memory/m03.webp',
  './assets/memory/m04.webp',
  './assets/memory/m05.webp',
  './assets/memory/m06.webp',
  './assets/memory/m07.webp',
  './assets/memory/m08.webp',
  './assets/memory/m09.webp',
  './assets/memory/m10.webp',
  './assets/memory/m11.webp',
  './assets/memory/m12.webp',
  './assets/avatar/skins/skin_dobok.png',
  './assets/avatar/skins/skin_dopo.png',
  './assets/avatar/skins/skin_tuxedo.png',
  './assets/avatar/skins/skin_dragon.png',
  './assets/avatar/skins/skin_detective.png',
  './assets/avatar/skins/skin_strategist.png',
  './assets/avatar/skins/skin_fdobok.png',
  './assets/avatar/skins/skin_fstrategist.png',
  './assets/avatar/skins/skin_fdetective.png',
  './assets/avatar/skins/skin_fdopo.png',
  './assets/avatar/hats/hat_crown.png',
  './assets/avatar/hats/hat_beret.png',
  './assets/avatar/hats/hat_wizard.png',
  './assets/avatar/hats/hat_headphones.png',
  './assets/avatar2/accessory/acc_talisman.webp',
  './assets/avatar2/accessory/acc_visor.webp',
  './assets/avatar2/body/sd_body_a.webp',
  './assets/avatar2/body/sd_body_b.webp',
  './assets/avatar2/bottom/bottom_gi_basic.webp',
  './assets/avatar2/bottom/bottom_royal_gold.webp',
  './assets/avatar2/bottom/bottom_silk_jade.webp',
  './assets/avatar2/bottom/bottom_slacks_navy.webp',
  './assets/avatar2/cape/cape_jeonseung.webp',
  './assets/avatar2/cape/cape_velvet.webp',
  './assets/avatar2/face/face_mystic.webp',
  './assets/avatar2/face/face_sharp.webp',
  './assets/avatar2/face/face_smile.webp',
  './assets/avatar2/face/face_smirk.webp',
  './assets/avatar2/hair/hair_long_silver.webp',
  './assets/avatar2/hair/hair_long_silver_back.webp',
  './assets/avatar2/hair/hair_short_black.webp',
  './assets/avatar2/hair/hair_topknot_ink.webp',
  './assets/avatar2/hair/hair_wave_gold.webp',
  './assets/avatar2/hair/hair_wave_gold_back.webp',
  './assets/avatar2/hat/hat_crown.webp',
  './assets/avatar2/hat/hat_foxmask.webp',
  './assets/avatar2/hat/hat_gat.webp',
  './assets/avatar2/hat/hat_horns.webp',
  './assets/avatar2/shoes/shoes_boots_gold.webp',
  './assets/avatar2/shoes/shoes_straw.webp',
  './assets/avatar2/skin/skin_1.webp',
  './assets/avatar2/skin/skin_2.webp',
  './assets/avatar2/skin/skin_3.webp',
  './assets/avatar2/top/top_armor_dragon.webp',
  './assets/avatar2/top/top_dopo_royal.webp',
  './assets/avatar2/top/top_gi_basic.webp',
  './assets/avatar2/top/top_tux_gold.webp',
  './assets/avatar2/weapon/weapon_fan.webp',
  './assets/avatar2/weapon/weapon_sword.webp',
  './dev/preview.html',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(CORE).catch(() => null))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    try {
      const fresh = await fetch(req, { cache: 'no-store' });
      if (fresh && fresh.ok) {
        const cache = await caches.open(VERSION);
        cache.put(req, fresh.clone()).catch(() => {});
      }
      return fresh;
    } catch (err) {
      const cached = await caches.match(req);
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const shell = await caches.match('./index.html');
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
