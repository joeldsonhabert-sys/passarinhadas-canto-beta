// Passarinhadas - Service Worker v14 (zoom do mapa de escolha do ponto até o detalhe, versão 1.2.0)
const CACHE = 'passarinhadas-beta-canto-v21';
const FOTOS = 'passarinhadas-canto-fotos-v2';
const KEEP = [CACHE, 'passarinhadas-canto-modelos-v1', FOTOS];
const CORE = ['./', './index.html', './manifest.json', './canto/canto-core.js','./canto/fotos.js','./canto/fotos-novas.js','./canto/canto.js','./canto/canto-worker.js','./cadastro.js','./sugestoes.js'];
const ORT_RUNTIME = [
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.wasm.min.mjs',
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.mjs',
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.wasm'
];
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE);
    // Runtime do canto: best-effort, para o offline valer também após fechar/reabrir.
    // Falha aqui não bloqueia a instalação do app.
    await Promise.allSettled(ORT_RUNTIME.map(u => c.add(u)));
    await self.skipWaiting();
  })());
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
  const ehFoto = /(^|\.)wikimedia\.org$/.test(url.hostname) ||
    url.hostname === 's3.amazonaws.com';
  const destino = ehFoto ? FOTOS : CACHE;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true, ignoreVary: true }).then((cached) => cached || fetch(e.request).then((res) => {
      /* Foto com resposta visivel quebrada nao entra no cache (opaca
         nao da para conferir aqui; quem valida e o download do pacote). */
      const tipo = res.headers.get('content-type') || '';
      const guardar = !ehFoto || res.type === 'opaque' || (res.ok && tipo.startsWith('image/'));
      if (guardar) {
        const copy = res.clone();
        caches.open(destino).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error()))
  );
});
