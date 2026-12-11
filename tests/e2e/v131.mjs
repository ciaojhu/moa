// MoA v1.3.1 端對端：推薦畫面中「回饋價值無法比較」的顯示（四種裝置尺寸）
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const server = await serve(root);
const APP = `http://127.0.0.1:${server.address().port}/index.html?nosw`;
const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
let passes = 0, failures = 0;
const consoleErrors = [];
const check = (cond, msg) => { if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg); } };
const DEVICES = { 'iPhone 13': devices['iPhone 13'], 'iPhone SE': devices['iPhone SE'], 'iPad Mini': devices['iPad Mini'], 'Mac 桌面': { viewport: { width: 1440, height: 900 } } };

for (const [name, device] of Object.entries(DEVICES)) {
  console.log(`\n${name}`);
  const context = await browser.newContext({ ...device, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(APP);
  await page.waitForSelector('.setup');
  await page.click('text=完成設定');
  await page.waitForSelector('.hero');
  // 測試用虛構資料：甲卡基本回饋為紅利點數、加碼為銀行點數（都未確認價值，併用關係未確認）；乙卡為現金回饋
  await page.evaluate(async () => {
    const { repo } = window.__moa;
    const a = await repo.saveCard({ bank: '測試銀行', name: '甲卡' });
    const b = await repo.saveCard({ bank: '測試銀行', name: '乙卡' });
    const common = { rounding: 'round', conditionsConfirmed: true };
    await repo.saveOffer({ ...common, cardId: a.id, name: '甲卡紅利', kind: 'base', rateBp: 200, rewardType: 'bonus_points' });
    await repo.saveOffer({ ...common, cardId: a.id, name: '甲卡銀行點數加碼', kind: 'bonus', rateBp: 900, rewardType: 'bank_points', stacking: 'unknown', combinable: 'yes' });
    await repo.saveOffer({ ...common, cardId: b.id, name: '乙卡現金', kind: 'base', rateBp: 50, rewardType: 'cash' });
  });
  await page.locator('.tab', { hasText: '金流管理' }).click();
  await page.click('text=信用卡回饋 ›');
  await page.locator('.seg button', { hasText: '最佳推薦' }).click();
  await page.getByLabel('消費金額').fill('1000');
  await page.click('text=計算推薦');
  await page.waitForTimeout(150);
  const best = page.locator('.rec-card.best');
  check(await best.count() === 1 && (await best.innerText()).includes('乙卡'), '最推薦是有可確認價值的乙卡（NT$5），不是點數數量較多的甲卡');
  check((await page.locator('.cmp-list').innerText()).includes('價值待確認'), '甲卡在比較中標示「價值待確認」，不顯示為較划算');
  await page.locator('.cmp-list details').first().locator('summary').click();
  const alt = page.locator('[data-alternatives]');
  const altText = await alt.innerText();
  check(altText.includes('回饋價值無法比較的選項') && altText.includes('20 點') && altText.includes('90 點'), '列出兩個無法比較的選項（紅利 20 點、銀行點數 90 點），都未計入');
  check((await page.locator('.cmp-list').innerText()).includes('回饋價值無法比較，併用條件待確認'), '標示「回饋價值無法比較，併用條件待確認」');
  check(await page.locator('.cmp-list .rec-card button', { hasText: '記錄這筆回饋' }).count() === 0, '無法比較時不提供直接記錄，需使用者確認條件');
  const ov = await page.evaluate(() => { const vw = document.documentElement.clientWidth; return document.documentElement.scrollWidth <= vw && ![...document.querySelectorAll('body *')].some((el) => { const r = el.getBoundingClientRect(); return r.width && (r.right > vw + 0.5 || r.left < -0.5); }); });
  check(ov, '無橫向溢出');
  await context.close();
}
await browser.close();
server.close();
console.log('\nConsole Error');
check(consoleErrors.length === 0, `Console／JavaScript 錯誤 ${consoleErrors.length} 筆 ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 3)) : ''}`);
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
