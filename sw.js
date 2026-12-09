// Caches the app shell so the home-screen app starts offline. Game data is NOT cached here:
// it lives in IndexedDB, written by launcher.js. web/tools/make_pages.py writes one copy per game
// with a new build ID each build, so a new version replaces the old cache;
// each game has its own cache prefix so games under one site don't delete each other's caches.
var PREFIX = 's2a-';
var CACHE = PREFIX + '20261209115403';
var FILES = ["./", "index.html", "install.html", "site.css", "manifest.json", "icon-180.png", "icon-192.png", "icon-512.png", "launcher.js", "s1fs2a.js", "s1fs2a.wasm"];

self.addEventListener('install', function (e) {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages sends max-age=600), so a new version
  // never stores a stale copy of a file left over from the previous one
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(FILES.map(function (f) { return new Request(f, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== CACHE; })
                           .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  // Look only in this game's own cache: caches.match() would search every cache on the site and could
  // return another game's (possibly older) copy of a shared file such as launcher.js
  e.respondWith(caches.open(CACHE).then(function (c) { return c.match(e.request); })
    .then(function (hit) { return hit || fetch(e.request); }));
});
