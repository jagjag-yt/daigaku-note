// オフラインでも起動できるように、アプリ本体を端末にキャッシュする。
// 中身を変えたら VERSION を上げる(js/app.js の ?debug 表示の版も合わせる)。
const VERSION = 'daigaku-note-v67';
const ASSETS = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'terms.html', 'privacy.html', 'legal.css',
  'js/app.js', 'js/theme-boot.js', 'js/db.js', 'js/model.js', 'js/pdf.js', 'js/sync.js', 'js/validate.js',
  'js/ink.js', 'js/ui.js', 'js/templates.js', 'js/search.js', 'js/webdav.js', 'js/goodnotes.js', 'js/pdfink.js', 'js/items.js', 'js/native.js', 'js/account.js', 'js/account-ui.js', 'js/ads.js', 'js/transform.js', 'js/erase.js', 'js/shapes.js', 'js/scribble.js',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/pdf-lib.min.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// キャッシュを先に返し、裏で新しい版を取りに行く。
// GitHub Pages はブラウザに10分キャッシュさせるので、取りに行くときはブラウザのキャッシュを使わない
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      // 利用規約・プライバシーポリシーは、変えたらすぐ読めるように、つながるときは新しいものを返す
      const legal = /\/(terms|privacy)\.html$/.test(url.pathname);
      const net = fetch(e.request, { cache: 'no-cache' }).then((res) => {
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      }).catch(() => hit);
      return legal ? net.then((res) => (res?.ok ? res : hit || res)) : hit || net;
    }),
  );
});
