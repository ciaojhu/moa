// 離線測試：Service Worker 快取後，斷網仍可開啟 App
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const server = await serve(root);
const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const context = await browser.newContext();
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
await page.waitForSelector('.setup');
await page.evaluate(() => navigator.serviceWorker.ready);
await page.waitForTimeout(500);
await context.setOffline(true);
await page.reload();
const ok = await page.waitForSelector('.setup', { timeout: 5000 }).then(() => true).catch(() => false);
console.log(ok ? '  ✓ 離線狀態可開啟 App' : '  ✗ 離線無法開啟');
console.log(errors.length ? `  ✗ Console Error：${errors.join(' | ')}` : '  ✓ 沒有 Console Error');
await browser.close(); server.close();
process.exit(ok && !errors.length ? 0 : 1);
