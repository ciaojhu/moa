// Phase 1B 端對端測試：品牌、四種裝置、備份提醒、加入主畫面提醒、還原前自動備份、
// onversionchange、Service Worker 更新與失敗保護、離線
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const shotDir = path.join(root, 'tests/e2e/screenshots');
fs.mkdirSync(shotDir, { recursive: true });
const overrides = new Map();
const server = await serve(root, 0, overrides);
const origin = `http://127.0.0.1:${server.address().port}`;
const NOSW = `${origin}/index.html?nosw`;
const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moa-'));
// 版本號與資料庫版本從原始碼讀取，之後每次發版不需修改本測試
const CUR = fs.readFileSync(path.join(root, 'sw.js'), 'utf8').match(/const VERSION = '([^']+)'/)[1];
const bump = (v, n) => { const p = v.split('.').map(Number); p[2] += n; return p.join('.'); };
const NEXT1 = bump(CUR, 1), NEXT2 = bump(CUR, 2);
const DB_VER = Number(fs.readFileSync(path.join(root, 'src/core/constants.js'), 'utf8').match(/export const DB_VERSION = (\d+)/)[1]);

let passes = 0, failures = 0;
const consoleErrors = [];
const check = (cond, msg) => { if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg); } };

const DEVICES = {
  'iPhone 13': devices['iPhone 13'],
  'iPhone SE': devices['iPhone SE'],
  'iPad Mini': devices['iPad Mini'],
  'Mac 桌面': { viewport: { width: 1440, height: 900 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
};

async function newPage(device, url = NOSW, init) {
  const context = await browser.newContext({ ...device, acceptDownloads: true, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(url);
  return { context, page };
}
async function overflow(page, label) {
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('body *')) {
      const b = el.getBoundingClientRect();
      if (b.width && getComputedStyle(el).display !== 'none' && (b.right > vw + 0.5 || b.left < -0.5)) bad.push(`${el.tagName}.${el.className}`);
    }
    return { ok: document.documentElement.scrollWidth <= vw && !bad.length, bad: bad.slice(0, 4) };
  });
  check(r.ok, `${label}：無橫向溢出 ${r.bad.length ? JSON.stringify(r.bad) : ''}`);
}
async function doSetup(page, balance = '30000') {
  await page.waitForSelector('.setup');
  await page.getByLabel('台新 Richart 初始餘額').fill(balance);
  await page.click('text=完成設定');
  await page.waitForSelector('.hero');
}
const tab = async (page, name) => { await page.locator('.tab', { hasText: name }).click(); await page.waitForTimeout(80); };
const snapshotOf = (page) => page.evaluate(() => JSON.stringify(window.__moa.repo.snapshot().transactions.map((t) => t.id).sort()));

// ---------------------------------------------------------------
console.log('\n1. 品牌與四種裝置尺寸：四個主要頁面');
for (const [name, device] of Object.entries(DEVICES)) {
  const { context, page } = await newPage(device);
  await page.waitForSelector('.setup');
  if (name === 'iPhone 13') {
    check(await page.title() === 'MoA 모아｜金流管理與理財規劃', `網頁標題：${await page.title()}`);
    const brandText = await page.locator('.brand').innerText();
    check(brandText.includes('MoA') && brandText.includes('모아') && brandText.includes('金流管理與理財規劃'), '設定頁顯示 MoA 標誌、모아 與副標');
    check(await page.locator('.setup-title').innerText() === '歡迎使用 MoA', '歡迎文字為「歡迎使用 MoA」');
    await page.screenshot({ path: path.join(shotDir, 'b-setup-iphone13.png'), fullPage: true });
  }
  await overflow(page, `${name} 設定頁`);
  await doSetup(page);
  const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check(JSON.stringify(dbs) === '["moa"]', `${name}：IndexedDB 名稱為 moa（${dbs}）`);
  check(await page.locator('.brand-badge').innerText() === 'MoA', `${name}：總覽頁首顯示 MoA 標誌`);
  for (const p of ['財務總覽', '金流管理', '預算分配', '財務規劃']) {
    await tab(page, p);
    check(await page.locator('.page-head h1').innerText() === p, `${name}：${p} 頁面正常`);
    await overflow(page, `${name} ${p}`);
  }
  await page.click('.fab');
  await page.locator('.overlay .input-amount').fill('250');
  await page.locator('.overlay .sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  const n = await page.evaluate(() => window.__moa.repo.transactions.length);
  check(n === 1, `${name}：新增交易正常`);
  await tab(page, '財務總覽');
  await page.screenshot({ path: path.join(shotDir, `b-overview-${name.replace(/\s/g, '')}.png`), fullPage: true });
  await context.close();
}

console.log('\n2. iPhone 加入主畫面提醒（R5）');
{
  const { context, page } = await newPage(DEVICES['iPhone 13']);
  await doSetup(page);
  const a2hs = page.locator('[data-notice="a2hs"]');
  check(await a2hs.count() === 1 && (await a2hs.innerText()).includes('加入主畫面'), 'iPhone Safari 分頁顯示提醒與做法');
  check(await page.locator('.overlay').count() === 0, '提醒不是彈出視窗，不擋操作');
  await a2hs.locator('button').click();
  await page.waitForTimeout(150);
  check(await a2hs.count() === 0, '按「不再提醒」後消失');
  await page.reload(); await page.waitForSelector('.hero');
  check(await page.locator('[data-notice="a2hs"]').count() === 0, '重新開啟後不再出現');
  await context.close();
  const s = await newPage(DEVICES['iPhone 13'], NOSW, () => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  await doSetup(s.page);
  check(await s.page.locator('[data-notice="a2hs"]').count() === 0, '已從主畫面開啟（standalone）時不顯示');
  await s.context.close();
  const ipad = await newPage(DEVICES['iPad Mini']);
  await doSetup(ipad.page);
  check(await ipad.page.locator('[data-notice="a2hs"]').count() === 1, 'iPad Safari 分頁也顯示');
  await ipad.context.close();
  const mac = await newPage(DEVICES['Mac 桌面']);
  await doSetup(mac.page);
  check(await mac.page.locator('[data-notice="a2hs"]').count() === 0, 'Mac 不顯示');
  await mac.context.close();
}

console.log('\n3. 總覽頁備份提醒（R7）');
let backupPath;
const main = await newPage(DEVICES['iPhone 13']);
{
  const { page } = main;
  await doSetup(page);
  const bn = page.locator('[data-notice="backup"]');
  check(await bn.count() === 1 && (await bn.innerText()).includes('還沒有備份過'), '從未備份時顯示精簡提醒');
  const h = await bn.evaluate((el) => el.getBoundingClientRect().height);
  check(h <= 64, `提醒高度精簡（${Math.round(h)}px）`);
  const [dl] = await Promise.all([page.waitForEvent('download'), bn.locator('button').click()]);
  check(/^moa-backup-\d{8}-\d{4}\.json$/.test(dl.suggestedFilename()), `立即備份觸發下載（${dl.suggestedFilename()}）`);
  backupPath = path.join(tmp, 'b1.json'); await dl.saveAs(backupPath);
  check(JSON.parse(fs.readFileSync(backupPath, 'utf8')).format === 'moa-backup', '備份檔格式識別字為 moa-backup');
  await page.waitForTimeout(200);
  check(await page.locator('[data-notice="backup"]').count() === 0, '備份完成後提醒消失');
  const last = await page.evaluate(() => window.__moa.repo.setting('lastBackupAt'));
  check(!!last && Date.now() - new Date(last).getTime() < 60000, '已更新備份日期');
  await page.evaluate(() => window.__moa.repo.setSetting('lastBackupAt', new Date(Date.now() - 31 * 86400000).toISOString()));
  await page.waitForTimeout(150);
  check((await page.locator('[data-notice="backup"]').innerText()).includes('已 31 天沒有備份'), '超過 30 天顯示「已 31 天沒有備份」');
  await page.evaluate(() => window.__moa.repo.setSetting('lastBackupAt', new Date(Date.now() - 10 * 86400000).toISOString()));
  await page.waitForTimeout(150);
  check(await page.locator('[data-notice="backup"]').count() === 0, '30 天內不顯示');
  await overflow(page, '總覽（含提醒）');
}

console.log('\n4. 還原前自動備份（R3）');
{
  // 準備一份「另一台裝置」的備份檔
  const other = await newPage(DEVICES['Mac 桌面']);
  await doSetup(other.page, '77777');
  await other.page.evaluate(async () => {
    const { repo } = window.__moa;
    await repo.addTransaction({ date: '2026-12-02', type: 'income', amount: 1234, accountId: repo.accounts[0].id, categoryId: repo.categoryByKey('salary').id, note: '另一台' });
  });
  await other.page.locator('.tab', { hasText: '金流管理' }).click();
  await other.page.locator('.seg button', { hasText: '資料' }).click();
  const [odl] = await Promise.all([other.page.waitForEvent('download'), other.page.click('text=下載 JSON 備份')]);
  const otherPath = path.join(tmp, 'other.json'); await odl.saveAs(otherPath);
  await other.context.close();

  const { page } = main;
  await page.evaluate(async () => {
    const { repo } = window.__moa;
    await repo.addTransaction({ date: '2026-12-03', type: 'expense', amount: 99, accountId: repo.accounts[0].id, categoryId: repo.categoryByKey('food').id, note: '原本的資料' });
  });
  const beforeIds = await snapshotOf(page);
  await tab(page, '金流管理');
  await page.locator('.seg button', { hasText: '資料' }).click();

  // 4a. 備份失敗：不得還原
  await page.evaluate(() => { window.__origCreate = URL.createObjectURL; URL.createObjectURL = () => { throw new Error('模擬失敗'); }; });
  const [ch1] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=從備份還原')]);
  await ch1.setFiles(otherPath);
  await page.locator('.overlay .btn-danger', { hasText: '先備份再還原' }).click();
  await page.waitForSelector('text=沒有還原');
  check((await page.locator('.overlay').last().innerText()).includes('原有資料沒有任何變更'), '備份失敗：顯示「沒有還原」與原因');
  check(await snapshotOf(page) === beforeIds, '備份失敗：原有資料完全不變');
  await page.locator('.overlay [aria-label="關閉"]').last().click();
  await page.waitForTimeout(250);
  await page.evaluate(() => { URL.createObjectURL = window.__origCreate; });

  // 4b. 正常：先下載目前資料，再還原
  const events = [];
  page.on('download', () => events.push({ t: 'download', ids: null }));
  const [ch2] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=從備份還原')]);
  await ch2.setFiles(otherPath);
  const [sdl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.overlay .btn-danger', { hasText: '先備份再還原' }).click(),
  ]);
  const safetyPath = path.join(tmp, 'safety.json'); await sdl.saveAs(safetyPath);
  const safety = JSON.parse(fs.readFileSync(safetyPath, 'utf8'));
  check(safety.format === 'moa-backup' && safety.data.transactions.some((t) => t.note === '原本的資料'), '還原前自動下載的備份包含原本的資料');
  await page.waitForTimeout(400);
  const notes = await page.evaluate(() => window.__moa.repo.transactions.map((t) => t.note));
  check(notes.includes('另一台') && !notes.includes('原本的資料'), '備份完成後才換成備份檔內容');
  check(events.length === 1, '整個流程只下載一次自動備份');
  await overflow(page, '資料分頁');
}

console.log('\n5. IndexedDB onversionchange');
{
  const { page } = main;
  const page2 = await main.context.newPage();
  page2.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page2.goto(NOSW);
  await page2.waitForSelector('.page');
  const result = await page2.evaluate((ver) => new Promise((resolve) => {
    const req = indexedDB.open('moa', ver);
    const timer = setTimeout(() => resolve('timeout'), 4000);
    req.onblocked = () => resolve('blocked');
    req.onsuccess = () => { clearTimeout(timer); req.result.close(); resolve('ok'); };
    req.onerror = () => resolve('error');
  }), DB_VER + 1);
  check(result === 'ok', `另一個分頁升級資料庫沒有被擋住（${result}）`);
  await page.waitForSelector('.blocking', { timeout: 3000 }).catch(() => {});
  const txt = await page.locator('.blocking').innerText().catch(() => '');
  check(txt.includes('已在其他分頁更新') && txt.includes('重新整理'), '原分頁顯示清楚的重新整理提示');
  await page.screenshot({ path: path.join(shotDir, 'b-versionchange.png') });
  await page2.close();
  await main.context.close();
}

console.log('\n6. Service Worker：安裝、離線、更新、更新失敗保護（R4）');
{
  const swSrc = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const { context, page } = await newPage(DEVICES['Mac 桌面'], `${origin}/index.html`);
  await page.waitForSelector('.setup');
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) { await page.reload(); await page.waitForSelector('.setup'); }
  const keys1 = await page.evaluate(() => caches.keys());
  check(JSON.stringify(keys1) === `["moa-${CUR}"]`, `首次安裝快取：${keys1}`);
  await doSetup(page, '4321');

  await context.setOffline(true);
  await page.reload(); await page.waitForSelector('.hero', { timeout: 5000 }).catch(() => {});
  check(await page.locator('.hero').count() === 1, '離線狀態可開啟並讀取資料');
  await context.setOffline(false);

  // 6a. 發布新版本（目前版本 +0.0.1）
  overrides.set('/sw.js', { body: swSrc.replace(`const VERSION = '${CUR}'`, `const VERSION = '${NEXT1}'`) });
  await page.evaluate(() => window.__moaSW?.update());
  await page.waitForSelector('.update-bar', { timeout: 8000 }).catch(() => {});
  check(await page.locator('.update-bar').count() === 1, '新版本下載完成後出現「有新版本・重新整理」');
  const keys2 = await page.evaluate(() => caches.keys());
  check(keys2.includes(`moa-${CUR}`) && keys2.includes(`moa-${NEXT1}`), `使用者確認前，舊版快取仍保留（${keys2}）`);
  const ctrlBefore = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL);
  check(!!ctrlBefore, '確認前頁面仍由舊版本控制，不會中途換版');
  await Promise.all([page.waitForEvent('load'), page.locator('.update-bar .btn-primary').click()]);
  await page.waitForSelector('.hero');
  await page.waitForTimeout(300);
  const keys3 = await page.evaluate(() => caches.keys());
  check(JSON.stringify(keys3) === `["moa-${NEXT1}"]`, `換版後只剩新版快取（${keys3}）`);
  const v = await page.evaluate(() => new Promise((r) => { const ch = new MessageChannel(); ch.port1.onmessage = (e) => r(e.data.version); navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }, [ch.port2]); }));
  check(v === NEXT1, `目前運作版本 ${v}`);
  check(await page.evaluate(() => window.__moa.repo.accounts.length) === 7, '換版後資料完整保留');

  // 6b. 再發布新版本（+0.0.2）但有檔案下載失敗：不得破壞目前版本
  overrides.set('/sw.js', { body: swSrc.replace(`const VERSION = '${CUR}'`, `const VERSION = '${NEXT2}'`) });
  overrides.set('/src/ui/brand.js', { status: 404 });
  await page.evaluate(() => window.__moaSW?.update().catch(() => {}));
  await page.waitForTimeout(2500);
  check(await page.locator('.update-bar').count() === 0, '新版本安裝失敗時不提示更新');
  const keys4 = await page.evaluate(() => caches.keys());
  check(JSON.stringify(keys4) === `["moa-${NEXT1}"]`, `安裝失敗不留下不完整快取、舊快取保留（${keys4}）`);
  await context.setOffline(true);
  await page.reload(); await page.waitForSelector('.hero', { timeout: 5000 }).catch(() => {});
  check(await page.locator('.hero').count() === 1 && await page.locator('.brand-badge').count() === 1, '安裝失敗後仍可用舊版本離線開啟，畫面完整');
  await context.setOffline(false);
  overrides.clear();
  await context.close();
}

await browser.close();
server.close();
console.log('\n7. Console Error');
check(consoleErrors.length === 0, `Console／JavaScript 錯誤 ${consoleErrors.length} 筆 ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 5)) : ''}`);
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
