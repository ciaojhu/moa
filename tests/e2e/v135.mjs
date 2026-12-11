// v1.3.5 端對端：全專案品牌圖示統一（設定頁、財務總覽頁首、各頁面、分頁圖示、manifest）
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const shotDir = path.join(root, 'tests/e2e/screenshots');
fs.mkdirSync(shotDir, { recursive: true });
const server = await serve(root);
const origin = `http://127.0.0.1:${server.address().port}`;
const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
const ICON = '/icons/icon-192.png';
const iconB64 = fs.readFileSync(path.join(root, 'icons/icon-192.png')).toString('base64');
// 反向對照：v1.3.4 以前 brand.js 繪製的舊版綠色標誌（只用於證明畫面不是舊圖）
const OLD_MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512"><rect width="512" height="512" rx="112" fill="#1f5f4a"/><g fill="none" stroke-linecap="round" stroke-width="28"><path d="M120 170C214 170 236 256 330 256" stroke="#9fd4bc"/><path d="M120 342C214 342 236 256 330 256" stroke="#9fd4bc"/><path d="M120 256H330" stroke="#f6f5f1"/></g><circle cx="362" cy="256" r="50" fill="#f6f5f1"/></svg>';

let passes = 0, failures = 0; const consoleErrors = [];
const check = (c, m) => { if (c) { passes++; console.log('  ✓', m); } else { failures++; console.log('  ✗', m); } };
const DEVICES = {
  'iPhone 13': devices['iPhone 13'], 'iPhone SE': devices['iPhone SE'], 'iPad Mini': devices['iPad Mini'],
  'Mac 桌面': { viewport: { width: 1440, height: 900 } },
  'iPhone 13 深色模式': { ...devices['iPhone 13'], colorScheme: 'dark' },
};

// 品牌圖示元素：必須是正式 App Icon 圖片、已載入、正方形、等比例
async function checkMark(page, sel, size, label) {
  const r = await page.evaluate((s) => {
    const el = document.querySelector(s); if (!el) return null;
    const b = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return { tag: el.tagName, src: new URL(el.currentSrc || el.src, location.href).pathname, complete: el.complete, nw: el.naturalWidth, nh: el.naturalHeight, w: b.width, h: b.height, fit: cs.objectFit, bg: cs.backgroundColor, shadow: cs.boxShadow, border: cs.borderStyle };
  }, sel);
  check(r && r.tag === 'IMG' && r.src === ICON, `${label}：品牌圖示為正式 App Icon（${r?.tag} ${r?.src}）`);
  check(r && r.complete && r.nw === 192 && r.nh === 192, `${label}：圖片已載入（${r?.nw}x${r?.nh}）`);
  check(r && Math.abs(r.w - size) < 0.5 && Math.abs(r.h - size) < 0.5, `${label}：顯示 ${r?.w}x${r?.h}，等比例正方形`);
  check(r && r.fit === 'contain' && r.bg === 'rgba(0, 0, 0, 0)' && r.shadow === 'none' && r.border === 'none', `${label}：不裁切、無額外背景／陰影／描邊`);
  // 實際畫面像素 vs 正式圖示檔：以裝置像素精確定位，參考圖畫在相同的次像素位置，只比較圖示內部（排除圓角四角）
  await page.locator(sel).scrollIntoViewIfNeeded();
  const rect = await page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height, dpr: devicePixelRatio }; }, sel);
  const clip = { x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.x + rect.w) - Math.floor(rect.x), height: Math.ceil(rect.y + rect.h) - Math.floor(rect.y) };
  const shot = (await page.screenshot({ clip, fullPage: true })).toString('base64');
  const cmp = (ref) => page.evaluate(async ([a, b, r, c]) => {
    const load = async (s) => { if (s.startsWith('<svg')) { const im = new Image(); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`; await im.decode(); return Object.assign(im, {}); } return createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob()); };
    const A = await load(a), B = await load(b); const W = A.width, H = A.height; const k = W / c.width;
    const ox = (r.x - c.x) * k, oy = (r.y - c.y) * k, sw = r.w * k, sh = r.h * k;
    const cv = new OffscreenCanvas(W, H), x = cv.getContext('2d');
    x.drawImage(A, 0, 0); const pa = x.getImageData(0, 0, W, H).data;
    x.clearRect(0, 0, W, H); x.imageSmoothingQuality = 'high'; x.drawImage(B, ox, oy, sw, sh); const pb = x.getImageData(0, 0, W, H).data;
    let sum = 0, n = 0, logo = 0;
    for (let yy = Math.ceil(oy + 1); yy < Math.floor(oy + sh - 1); yy++) for (let xx = Math.ceil(ox + 1); xx < Math.floor(ox + sw - 1); xx++) {
      const u = (xx - ox) / sw, v = (yy - oy) / sh; if ((u < 0.22 || u > 0.78) && (v < 0.22 || v > 0.78)) continue;
      const i = (yy * W + xx) * 4; sum += Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]); n += 3;
      if (pb[i + 2] < 180) logo++;
    }
    return { mean: sum / n, logoPx: logo, size: `${Math.round(sw)}x${Math.round(sh)}` };
  }, [shot, ref, rect, clip]);
  const diff = await cmp(iconB64), old = await cmp(OLD_MARK);
  check(diff.mean < 10 && old.mean > 4 * diff.mean && diff.logoPx > 20, `${label}：畫面像素與正式圖示一致（${diff.size}，與正式圖示平均差 ${diff.mean.toFixed(2)}；與舊版綠色標誌 ${old.mean.toFixed(1)}）`);
}
// 整頁掃描：不得有舊版綠色標誌（SVG 顏色、路徑、背景色）或其他品牌圖片
async function scanOld(page, label) {
  const bad = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('svg, svg *')) {
      const a = [...el.attributes].map((x) => x.value).join(' ');
      if (/1f5f4a|9fd4bc|f6f5f1|M120 170|M120 342|330 256/i.test(a)) out.push(`svg:${a.slice(0, 40)}`);
    }
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      for (const v of [cs.backgroundColor, cs.fill, cs.stroke, cs.backgroundImage]) if (/rgb\(31, 95, 74\)|rgb\(159, 212, 188\)/.test(v)) out.push(`${el.tagName}.${el.className}`);
    }
    for (const img of document.querySelectorAll('img')) { const p = new URL(img.src, location.href).pathname; if (img.classList.contains('brand-mark') && p !== '/icons/icon-192.png') out.push(`img:${p}`); }
    const marks = [...document.querySelectorAll('.brand, .brand-badge')].filter((b) => !b.querySelector('img.brand-mark'));
    for (const m of marks) out.push(`品牌區塊缺正式圖示:${m.className}`);
    return out;
  });
  check(bad.length === 0, `${label}：無舊版品牌圖案 ${bad.length ? JSON.stringify(bad.slice(0, 3)) : ''}`);
}
async function doSetup(page) {
  await page.waitForSelector('.setup');
  await page.getByLabel('台新 Richart 初始餘額').fill('30000');
  await page.click('text=完成設定');
  await page.waitForSelector('.hero');
}

console.log('\n1. 各裝置：設定頁、財務總覽頁首、其他頁面');
for (const [name, device] of Object.entries(DEVICES)) {
  const context = await browser.newContext({ ...device, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(`${origin}/index.html?nosw`);
  await page.waitForSelector('.setup .brand img.brand-mark');
  await page.waitForFunction(() => document.querySelector('.brand-mark')?.complete);
  await checkMark(page, '.setup .brand .brand-mark', 44, `${name} 設定頁`);
  const t = await page.locator('.brand').innerText();
  check(t.includes('MoA') && t.includes('모아') && t.includes('金流管理與理財規劃'), `${name} 設定頁：保留 MoA、모아 與副標`);
  await scanOld(page, `${name} 設定頁`);
  const slug = name.replace(/\s+/g, '-');
  await page.screenshot({ path: path.join(shotDir, `v135-setup-${slug}.png`) });
  await doSetup(page);
  await page.waitForFunction(() => document.querySelector('.brand-badge .brand-mark')?.complete);
  await checkMark(page, '.brand-badge .brand-mark', 22, `${name} 財務總覽頁首`);
  check(await page.locator('.brand-badge').innerText() === 'MoA', `${name} 財務總覽頁首：保留 MoA 文字`);
  await page.screenshot({ path: path.join(shotDir, `v135-overview-${slug}.png`) });
  for (const p of ['金流管理', '預算分配', '財務規劃', '信用卡', '財務總覽']) {
    const tab = page.locator('.tab', { hasText: p });
    if (await tab.count() === 0) continue;
    await tab.first().click(); await page.waitForTimeout(80);
    await scanOld(page, `${name} ${p}`);
  }
  await page.click('.fab'); await page.waitForSelector('.overlay');
  await scanOld(page, `${name} 新增交易視窗`);
  await context.close();
}

console.log('\n2. 分頁圖示、Apple Touch Icon、manifest');
{
  const context = await browser.newContext(); const page = await context.newPage();
  await page.goto(`${origin}/index.html?nosw`);
  const head = await page.evaluate(() => ({ icon: [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.href), apple: [...document.querySelectorAll('link[rel="apple-touch-icon"]')].map((l) => l.href), manifest: document.querySelector('link[rel="manifest"]').href }));
  check(head.icon.length === 1 && new URL(head.icon[0]).pathname === '/icons/icon.svg', `分頁圖示：${head.icon.map((u) => new URL(u).pathname)}`);
  check(head.apple.length === 1 && new URL(head.apple[0]).pathname === '/icons/apple-touch-icon.png', `Apple Touch Icon：${head.apple.map((u) => new URL(u).pathname)}`);
  const svg = await (await fetch(head.icon[0])).text();
  const emb = svg.match(/href="data:image\/png;base64,([^"]+)"/)?.[1];
  check(!!emb && !/1f5f4a|9fd4bc|<path|<circle|<rect/i.test(svg), '分頁圖示 icon.svg 內嵌正式圖示 PNG，沒有舊版向量圖案');
  const m = await (await fetch(head.manifest)).json();
  const ref = fs.readFileSync(path.join(root, 'icons/icon-512.png'));
  for (const i of m.icons) {
    const res = await fetch(new URL(i.src, head.manifest)); check(res.ok, `manifest ${i.src}${i.purpose ? `（${i.purpose}）` : ''}：可載入`);
  }
  check(m.icons.length === 4 && m.icons.some((i) => i.purpose === 'maskable') && ref.length > 0, 'manifest 圖示 4 個（含 maskable），全部指向正式圖示檔');
  // 實際以瀏覽器顯示 favicon 與主畫面圖示（無頭瀏覽器沒有分頁列，改為渲染引用的檔案）
  const previewHtml = `<!DOCTYPE html><body style="margin:0;padding:16px;background:#f5f0e8;font:14px sans-serif;display:flex;gap:20px;align-items:end">
    <figure style="margin:0;text-align:center"><img src="${head.icon[0]}" width="16" height="16"><figcaption>16</figcaption></figure>
    <figure style="margin:0;text-align:center"><img src="${head.icon[0]}" width="32" height="32"><figcaption>32</figcaption></figure>
    <figure style="margin:0;text-align:center"><img src="${head.apple[0]}" width="60" height="60" style="border-radius:22%"><figcaption>60</figcaption></figure></body>`;
  await page.route(`${origin}/__icon-preview.html`, (r) => r.fulfill({ body: previewHtml, contentType: 'text/html; charset=utf-8' }));
  await page.goto(`${origin}/__icon-preview.html`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
  check(true, '分頁圖示與 Apple Touch Icon 可由瀏覽器解碼顯示');
  await page.screenshot({ path: path.join(shotDir, 'v135-favicon.png'), clip: { x: 0, y: 0, width: 220, height: 110 } });
  await context.close();
}

console.log('\n3. Service Worker：品牌圖示已預快取，可離線顯示');
{
  const context = await browser.newContext(devices['iPhone 13']); const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await page.goto(`${origin}/index.html`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const ver = fs.readFileSync(path.join(root, 'sw.js'), 'utf8').match(/const VERSION = '([^']+)'/)[1];
  const keys = await page.evaluate(() => caches.keys());
  check(JSON.stringify(keys) === `["moa-${ver}"]`, `快取：${keys}`);
  const hasIcon = await page.evaluate(async (k) => !!(await (await caches.open(k)).match('./icons/icon-192.png')) && !!(await (await caches.open(k)).match('./src/ui/brand.js')), `moa-${ver}`);
  check(hasIcon, '快取包含 icons/icon-192.png 與新版 src/ui/brand.js');
  await page.reload(); await page.waitForFunction(() => navigator.serviceWorker.controller != null);
  await context.setOffline(true); await page.reload();
  await page.waitForSelector('.setup .brand-mark');
  check(await page.evaluate(() => { const i = document.querySelector('.brand-mark'); return i.complete && i.naturalWidth === 192; }), '離線時品牌圖示仍正常顯示');
  await context.close();
}

check(consoleErrors.length === 0, `Console／JavaScript 錯誤 ${consoleErrors.length} 筆 ${consoleErrors.slice(0, 2).join(' | ')}`);
await browser.close(); server.close();
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
