'use strict';

const CACHE_NAME = 'offline-tracker-shell-v2';
const APP_SHELL = ['/index.html', '/styles.css', '/app.js', '/db.js', '/sync.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('offline-tracker-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const requestUrl = new URL(event.request.url);
  if (event.request.method !== 'GET' || requestUrl.origin !== self.location.origin || requestUrl.pathname.startsWith('/api/')) return;
  const isAppShell = APP_SHELL.includes(requestUrl.pathname) || requestUrl.pathname === '/';
  if (!isAppShell) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname);
    if (cached) return cached;
    try {
      const response = await fetch(event.request);
      if (response.ok) await cache.put(requestUrl.pathname, response.clone());
      return response;
    } catch (error) {
      return new Response('Ресурс недоступен в офлайне.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
