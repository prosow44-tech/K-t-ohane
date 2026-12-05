const ONBELLEK = 'panel-v10.4';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((anahtarlar) => Promise.all(
        anahtarlar.filter((a) => a !== ONBELLEK).map((a) => caches.delete(a))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const istek = event.request;
  if (istek.method !== 'GET') return;
  if (new URL(istek.url).origin !== self.location.origin) return;

  const isHtml = istek.mode === 'navigate' || (istek.headers.get('accept') || '').includes('text/html');
  const agIstegi = isHtml ? new Request(istek.url, { cache: 'no-cache' }) : istek;

  event.respondWith(
    fetch(agIstegi)
      .then((cevap) => {
        if (cevap && cevap.ok) {
          const kopya = cevap.clone();
          caches.open(ONBELLEK).then((c) => c.put(istek, kopya)).catch(() => {});
        }
        return cevap;
      })
      .catch(() =>
        caches.match(istek, { ignoreSearch: true })
          .then((x) => x || caches.match('/index.html') || caches.match('/'))
      )
  );
});
