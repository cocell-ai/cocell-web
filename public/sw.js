// Only the public shell and immutable build assets are eligible. No API, login or preview responses.
const prefix = 'cocell-public-';
const cacheName = prefix + new URL(self.location.href).searchParams.get('build');
const asset = (path) => /^\/assets\/[\w.-]+\.(js|css)$/.test(path);
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const shell = await fetch('/', { cache: 'no-store', credentials: 'omit' });
      if (!shell.ok || !shell.headers.get('content-type')?.includes('text/html'))
        throw Error('Shell unavailable');
      const html = await shell.clone().text();
      const files = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g), (m) => m[1]);
      if (!files.length) throw Error('No assets');
      await cache.addAll(files);
      await cache.put('/', shell);
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return;
  if (url.pathname === '/' && request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match('/')) || Response.error()));
  } else if (asset(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(cacheName);
        return (await cache.match(request)) || fetch(request);
      })(),
    );
  }
});
