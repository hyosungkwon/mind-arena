/* ==========================================================================
   MIND ARENA · Service Worker
   전략: network-first (항상 최신) → 오프라인일 때만 캐시 폴백
   ========================================================================== */

const VERSION = 'mind-arena-v4.3.3';

const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/base.css',
  './css/lobby.css',
  './css/game.css',
  './css/stats.css',
  './css/online.css',
  './js/main.js',
  './js/data.js',
  './js/core/store.js',
  './js/core/stats.js',
  './js/core/ui.js',
  './js/core/sfx.js',
  './js/core/fx.js',
  './js/core/share.js',
  './js/core/avatar.js',
  './js/core/art.js',
  './js/core/social.js',
  './js/core/records.js',
  './js/core/missions.js',
  './js/core/seasonpass.js',
  './js/core/belief.js',
  './js/core/turn-timer.js',
  './js/core/net.js',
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
  './js/games/wallgo.js',
  './js/games/minusauction.js',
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
