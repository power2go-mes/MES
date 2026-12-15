const CACHE_PREFIX = 'p2g-mes-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-v1`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-v1`;
const APP_SHELL_URL = '/';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const response = await fetch(APP_SHELL_URL, { cache: 'reload' });
    if (!response.ok) throw new Error(`App shell request failed with ${response.status}`);

    const html = await response.clone().text();
    const shellCache = await caches.open(SHELL_CACHE);
    await shellCache.put(APP_SHELL_URL, response);

    const assetUrls = Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g), match => match[1])
      .map(path => new URL(path, self.location.origin))
      .filter(url => url.origin === self.location.origin && url.pathname.startsWith('/assets/'))
      .map(url => url.href);
    const assetCache = await caches.open(ASSET_CACHE);
    await Promise.all(assetUrls.map(async url => {
      const assetResponse = await fetch(url, { cache: 'reload' });
      if (!assetResponse.ok) throw new Error(`App asset request failed with ${assetResponse.status}`);
      await assetCache.put(url, assetResponse);
    }));

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const currentCaches = new Set([SHELL_CACHE, ASSET_CACHE]);
    const oldCaches = (await caches.keys()).filter(name =>
      name.startsWith(CACHE_PREFIX) && !currentCaches.has(name)
    );
    await Promise.all(oldCaches.map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        const shellCache = await caches.open(SHELL_CACHE);
        const shell = await shellCache.match(APP_SHELL_URL);
        if (shell) return shell;
        return new Response('MES is unavailable offline. Reconnect and try again.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })());
    return;
  }

  if (!url.pathname.startsWith('/assets/')) return;
  event.respondWith((async () => {
    const cache = await caches.open(ASSET_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;

    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
