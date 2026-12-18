// Passarinhadas - Service Worker v11 (zoom do mapa de escolha do ponto até o detalhe, versão 1.2.0)
const CACHE = 'passarinhadas-beta-canto-v1';
const KEEP = [CACHE, 'passarinhadas-canto-modelos-v1'];
const CORE = ['./', './index.html', './manifest.json', './canto/canto-core.js','./canto/canto.js','./canto/canto-worker.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Tiles do mapa e APIs externas: rede primeiro, sem encher o cache
  if (url.hostname.includes('arcgisonline.com') || url.hostname.includes('ibge.gov.br')) {
    return;
  }
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((cached) => cached || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
