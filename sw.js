// MoA Service Worker
//
// 版本管理規則：
// 1. 每次正式更新都要修改 VERSION（並同步 src/core/constants.js 的 APP_VERSION，有自動化測試檢查）。
// 2. 新版本安裝時，所有檔案一律重新從網路下載到「新版本專屬快取」；任何一個檔案失敗，安裝就失敗，
//    舊版本與舊快取完全不受影響，App 仍可正常使用與離線開啟。
// 3. 新版本安裝完成後先「等待」，不會自動接手；由使用者在 App 內按「重新整理」後才啟用，
//    避免同一個頁面混用新舊 HTML、CSS、JS。
// 4. 新版本啟用後才刪除舊版本快取。
// 5. 讀取時只從「目前版本的快取」取檔，不在背景把新檔案寫進舊快取。
const VERSION = '1.3.4';
const CACHE_PREFIX = 'moa-';
const CACHE = `${CACHE_PREFIX}${VERSION}`;
const ASSETS = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './icons/icon.svg', './icons/apple-touch-icon.png', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './src/main.js', './src/core/constants.js', './src/core/util.js', './src/core/validate.js', './src/core/engine.js', './src/core/budget.js', './src/core/rewards.js',
  './src/db/db.js', './src/db/repo.js', './src/io/csv.js', './src/io/backup.js', './src/io/restore.js', './src/io/offers-import.js',
  './src/ui/app.js', './src/ui/dom.js', './src/ui/sheet.js', './src/ui/common.js', './src/ui/forms.js',
  './src/ui/setup.js', './src/ui/data-tools.js', './src/ui/brand.js', './src/ui/notices.js', './src/ui/update.js', './src/ui/card-forms.js',
  './src/ui/pages/overview.js', './src/ui/pages/flow.js', './src/ui/pages/budget.js', './src/ui/pages/planning.js', './src/ui/pages/cards.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      // cache: 'reload' 略過瀏覽器 HTTP 快取，確保拿到的是同一次部署的新檔案
      await cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })));
    } catch (err) {
      await caches.delete(CACHE); // 安裝失敗：清掉不完整的新快取，保留舊版本
      throw err;
    }
  })());
  // 第一次安裝（沒有舊版本）時直接啟用；之後的更新等待使用者確認
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'GET_VERSION') event.ports[0]?.postMessage({ version: VERSION });
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // 頁面導覽一律使用此版本快取中的 index.html
    if (req.mode === 'navigate') {
      const page = await cache.match('./index.html');
      if (page) return page;
    }
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    // 不在清單內的檔案：走網路，不寫入版本快取
    return fetch(req);
  })());
});
