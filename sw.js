/**
 * sw.js — 200BB 德州扑克 GTO & 剥削训练沙盒 离线缓存 Service Worker
 * 策略：
 * - 安装时预缓存全部静态资源；
 * - 联网时优先获取最新资源并自动刷新本地缓存（Network-First），避免旧样式粘滞；
 * - 断网时无缝回退本地缓存，实现 100% 离线运行。
 */
const CACHE_NAME = 'poker-200bb-pwa-v2';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/evaluator.js',
  './js/ranges_200bb.js',
  './js/gto_exploit_engine.js',
  './js/academy_data.js',
  './js/table_game.js',
  './js/simulator.js',
  './js/app.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then(resp => {
        if (resp && resp.status === 200 && resp.type === 'basic') {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return resp;
      })
      .catch(() =>
        caches.match(event.request).then(cached => cached || caches.match('./index.html'))
      )
  );
});
