// 端對端測試：以 iPhone 尺寸實際操作介面，檢查計算結果、橫向溢出與 Console Error
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const shotDir = path.join(root, 'tests/e2e/screenshots');
fs.mkdirSync(shotDir, { recursive: true });
const server = await serve(root);
const base = `http://127.0.0.1:${server.address().port}/index.html?nosw`;
const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

let failures = 0, passes = 0;
const consoleErrors = [];
function check(cond, msg) {
  if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg); }
}
const fmt = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US');

async function newPage(device = devices['iPhone 13']) {
  const context = await browser.newContext({ ...device, acceptDownloads: true, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(base);
  return { context, page };
}

async function overflow(page, label) {
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('body *')) {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.position === 'fixed' && el.classList.contains('overlay')) continue;
      const b = el.getBoundingClientRect();
      if (b.width && (b.right > vw + 0.5 || b.left < -0.5)) bad.push(`${el.tagName}.${el.className} ${Math.round(b.left)}-${Math.round(b.right)}`);
    }
    return { sw: document.documentElement.scrollWidth, vw, bad: bad.slice(0, 5) };
  });
  check(r.sw <= r.vw && r.bad.length === 0, `${label}：無橫向溢出 ${r.bad.length ? JSON.stringify(r.bad) : ''}`);
}

const totals = (page) => page.evaluate(async () => {
  const { computeTotals, monthlySummary } = await import('./src/core/engine.js');
  const { repo, ctx } = window.__moa;
  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  const s = monthlySummary(repo.transactions, repo.categoriesById, ctx.state.month);
  return { ...t, balances: undefined, income: s.income, expense: s.expense, ciao: s.byOwnership.ciao };
});

const fieldSel = (label) => `.overlay .field:has(> .field-label:text-is("${label}"))`;
async function fill(page, label, value) { await page.locator(`${fieldSel(label)} input`).fill(String(value)); }
async function choose(page, label, optionLabel) { await page.locator(`${fieldSel(label)} select`).selectOption({ label: optionLabel }); }
async function save(page) {
  await page.locator('.overlay .sheet-foot .btn-primary').last().click();
  await page.waitForTimeout(250);
}
async function openAdd(page, type) {
  await page.click('.fab');
  await page.locator('.overlay .chip', { hasText: new RegExp(`^${type}$`) }).click();
}
async function tab(page, name) { await page.locator('.tab', { hasText: name }).click(); await page.waitForTimeout(100); }

// ---------------------------------------------------------------
console.log('\n1. 首次使用與設定');
const { context, page } = await newPage();
await page.waitForSelector('.setup');
check(await page.locator('.tabbar').isHidden(), '設定前不顯示底部導覽');
check(!(await page.locator('.hero-num').count()), '首次使用不顯示任何假資料');
await overflow(page, '設定頁');
await page.screenshot({ path: path.join(shotDir, '01-setup.png'), fullPage: true });
await page.getByLabel('台新 Richart 初始餘額').fill('50,000');
await page.getByLabel('郵局 初始餘額').fill('8000');
await page.click('text=完成設定');
await page.waitForSelector('.hero');
let t = await totals(page);
check(t.totalFunds === 58000 && t.free === 58000, `總資金與可自由運用 = 58,000（實際 ${t.totalFunds}/${t.free}）`);
check(await page.locator('.hero-num').innerText() === '$58,000', '總覽顯示可自由運用 $58,000');
check(await page.locator('.notice', { hasText: '5 個帳戶尚未設定初始餘額' }).count() === 1, '提示未設定餘額的帳戶');

console.log('\n2. 收入、支出');
await openAdd(page, '支出');
await fill(page, '金額', '180'); await choose(page, '帳戶', 'LINE Pay Money'); await choose(page, '分類', '餐飲'); await fill(page, '備註', '午餐');
await overflow(page, '新增交易面板');
await page.screenshot({ path: path.join(shotDir, '02-add-tx.png') });
await save(page);
await openAdd(page, '收入');
await fill(page, '金額', '45000'); await choose(page, '帳戶', '台新 Richart'); await choose(page, '分類', '薪資');
await save(page);
await openAdd(page, '收入');
await fill(page, '金額', '3200'); await choose(page, '帳戶', '永豐大戶投'); await choose(page, '分類', '市集收入');
await page.locator('.overlay .seg button', { hasText: 'Ciao 品牌' }).click();
await save(page);
await openAdd(page, '支出');
await fill(page, '金額', '800'); await choose(page, '帳戶', '永豐大戶投'); await choose(page, '分類', '材料成本');
await page.locator('.overlay .seg button', { hasText: 'Ciao 品牌' }).click();
await save(page);
t = await totals(page);
check(t.income === 48200 && t.expense === 980, `本月收入 48,200、支出 980（實際 ${t.income}/${t.expense}）`);
check(t.ciao.income === 3200 && t.ciao.expense === 800, 'Ciao 品牌收支獨立統計');

console.log('\n3. 錯誤輸入');
await openAdd(page, '支出');
await fill(page, '金額', '12.5');
await page.locator('.overlay .sheet-foot .btn-primary').click();
check(await page.locator('.overlay .form-error').innerText() !== '', '小數金額顯示錯誤，不會儲存');
await page.locator('.overlay [aria-label="關閉"]').click();
await page.waitForTimeout(250);

console.log('\n4. 信用卡');
await tab(page, '金流管理');
await page.locator('.seg button', { hasText: '帳戶' }).click();
await page.click('text=＋ 新增帳戶（含信用卡、投資帳戶）');
await fill(page, '名稱', '國泰 CUBE 卡');
await choose(page, '類型', '信用卡');
await fill(page, '初始餘額', '0');
await save(page);
await openAdd(page, '信用卡消費');
await fill(page, '金額', '1200'); await choose(page, '分類', '服飾');
await save(page);
t = await totals(page);
check(t.creditDebt === 1200 && t.expense === 2180, '信用卡消費計入支出與負債');
const freeBeforePay = t.free;
await openAdd(page, '信用卡繳款');
await fill(page, '金額', '1200'); await choose(page, '扣款帳戶', '台新 Richart');
await save(page);
t = await totals(page);
check(t.creditDebt === 0 && t.expense === 2180, '繳款不重複計入支出，負債歸零');
check(t.free === freeBeforePay, '繳款前後可自由運用資金不變');
await openAdd(page, '信用卡退款');
await fill(page, '金額', '200'); await choose(page, '分類', '服飾');
await save(page);
t = await totals(page);
check(t.expense === 1980 && t.creditDebt === -200, '退款沖減支出（卡片溢繳 200）');

console.log('\n5. 轉帳與投資');
const fundsBefore = t.totalFunds;
await openAdd(page, '帳戶轉帳');
await fill(page, '金額', '5000'); await choose(page, '轉出帳戶', '台新 Richart'); await choose(page, '轉入帳戶', '郵局');
await save(page);
t = await totals(page);
check(t.totalFunds === fundsBefore && t.income === 48200, '帳戶轉帳不影響總資金與收支');
await page.locator('.seg button', { hasText: '帳戶' }).click();
await page.click('text=＋ 新增帳戶（含信用卡、投資帳戶）');
await fill(page, '名稱', '永豐證券'); await choose(page, '類型', '投資帳戶'); await fill(page, '初始餘額', '0');
await save(page);
await openAdd(page, '帳戶轉帳');
await fill(page, '金額', '10000'); await choose(page, '轉出帳戶', '永豐大戶投'); await choose(page, '轉入帳戶', '永豐證券');
await save(page);
t = await totals(page);
check(t.totalFunds === fundsBefore - 10000 && t.investment === 10000 && t.expense === 1980, '股票買進：總資金減少、投資增加、不算支出');
await overflow(page, '帳戶頁');
await page.screenshot({ path: path.join(shotDir, '05-accounts.png'), fullPage: true });

console.log('\n6. 對帳（餘額調整）');
await page.locator('.acc-row', { hasText: 'LINE Pay Money' }).click();
await page.click('text=對帳：輸入實際餘額');
await page.locator('.overlay').last().locator('.input-amount').fill('-500');
await page.locator('.overlay').last().locator('.sheet-foot .btn-primary').click();
await page.waitForTimeout(250);
const lp = await page.evaluate(() => { const { repo } = window.__moa; return repo.balances().get(repo.accounts.find((a) => a.name === 'LINE Pay Money').id); });
check(lp === -500, `對帳後 LINE Pay 餘額 = −500（實際 ${lp}）`);
await page.keyboard.press('Escape');
await page.locator('.overlay [aria-label="關閉"]').first().click().catch(() => {});
await page.waitForTimeout(250);

console.log('\n7. 交易列表');
await page.locator('.seg button', { hasText: '交易' }).click();
const cards = await page.locator('.tx-card').count();
check(cards === 10, `交易列表顯示 10 筆（實際 ${cards}）`);
await overflow(page, '交易列表');
await page.screenshot({ path: path.join(shotDir, '07-transactions.png'), fullPage: true });
await page.locator('.tx-card', { hasText: '午餐' }).click();
await fill(page, '金額', '200');
await save(page);
t = await totals(page);
check(t.expense === 2000, '編輯交易後重新計算支出');

console.log('\n8. 預算');
await tab(page, '預算分配');
await page.locator('.budget-row', { hasText: '個人生活費' }).click();
await fill(page, '每月預算', '20000');
await save(page);
const livingText = await page.locator('.budget-row', { hasText: '個人生活費' }).innerText();
check(livingText.includes('$1,200') && livingText.includes('$18,800'), `個人生活費：已使用 1,200、剩餘 18,800 ${JSON.stringify(livingText)}`);
const ciaoText = await page.locator('.budget-row', { hasText: 'Ciao 品牌營運' }).innerText();
check(ciaoText.includes('$800'), `Ciao 品牌營運已使用 800 ${JSON.stringify(ciaoText)}`);
await overflow(page, '預算頁');
await page.screenshot({ path: path.join(shotDir, '08-budget.png'), fullPage: true });

console.log('\n9. 財務規劃');
await tab(page, '財務規劃');
await page.click('text=＋ 新增目標');
await fill(page, '目標金額', '120000'); await fill(page, '每月提撥金額', '10000');
await save(page);
await page.locator('.goal .btn', { hasText: '提撥' }).click();
await save(page);
t = await totals(page);
check(t.reserved === 10000 && t.free === t.totalFunds - t.creditDebt - 10000, '提撥後預留資金 10,000，可自由運用只扣一次');
const goalText = await page.locator('.goal').innerText();
check(goalText.includes('8%') && goalText.includes('11 個月'), '目標進度 8%、約 11 個月完成');
await overflow(page, '規劃頁');
await page.screenshot({ path: path.join(shotDir, '09-planning.png'), fullPage: true });

console.log('\n10. 總覽數字與資料一致');
await tab(page, '財務總覽');
const heroText = await page.locator('.hero').innerText();
check(heroText.includes(fmt(t.free)) && heroText.includes(fmt(t.totalFunds)) && heroText.includes(fmt(t.reserved)), '總覽數字與引擎計算一致');
await overflow(page, '總覽');
await page.screenshot({ path: path.join(shotDir, '10-overview.png'), fullPage: true });

console.log('\n11. CSV 匯入');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-'));
const csvPath = path.join(tmp, 'import.csv');
fs.writeFileSync(csvPath, '﻿日期,類型,金額,帳戶,轉入帳戶,分類,資金歸屬,備註\n'
  + '2026/12/2,支出,"1,050",郵局,,日用品,個人,全聯\n'
  + '2026-12-03,,-300,LINE Pay Money,,,,咖啡\n'
  + '2026-12-04,收入,1500,郵局,,朋友還款,個人,小明還錢\n'
  + '2026-12-05,支出,abc,郵局,,餐飲,個人,壞資料\n'
  + '2026-12-06,支出,200,不存在的帳戶,,餐飲,個人,\n');
await tab(page, '金流管理');
await page.locator('.seg button', { hasText: '資料' }).click();
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=選擇 CSV 檔案')]);
await chooser.setFiles(csvPath);
await page.waitForSelector('.overlay .sheet');
const prevText = await page.locator('.overlay .sheet').innerText();
check(prevText.includes('第 5 行') && prevText.includes('第 6 行'), '預覽列出錯誤資料的行號');
await overflow(page, 'CSV 預覽');
await page.screenshot({ path: path.join(shotDir, '11-csv.png') });
const before = await totals(page);
await page.locator('.overlay .sheet-foot .btn-primary').click();
await page.waitForTimeout(300);
t = await totals(page);
check(t.expense - before.expense === 1350 && t.income === before.income, 'CSV：匯入 3 筆，朋友還款不算收入');

console.log('\n12. 備份與還原');
const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=下載 JSON 備份')]);
const backupPath = path.join(tmp, download.suggestedFilename());
await download.saveAs(backupPath);
const original = await totals(page);
const { context: ctx2, page: page2 } = await newPage(devices['iPad Mini']);
await page2.waitForSelector('.setup');
const [ch2] = await Promise.all([page2.waitForEvent('filechooser'), page2.click('text=從 JSON 備份還原')]);
await ch2.setFiles(backupPath);
await page2.locator('.overlay .btn-danger').click();
await page2.waitForSelector('.hero');
const restored = await totals(page2);
check(JSON.stringify(restored) === JSON.stringify(original), '另一台裝置（iPad 尺寸）還原後數字完全相同');
await overflow(page2, 'iPad 總覽');
const badPath = path.join(tmp, 'bad.json');
fs.writeFileSync(badPath, '{"format":"moa-backup","version":1,"data":{"accounts":[{"id":"x"}]}}');
await tab(page2, '金流管理');
await page2.locator('.seg button', { hasText: '資料' }).click();
const [ch3] = await Promise.all([page2.waitForEvent('filechooser'), page2.click('text=從備份還原')]);
await ch3.setFiles(badPath);
await page2.waitForSelector('text=無法還原');
const after = await totals(page2);
check(JSON.stringify(after) === JSON.stringify(original), '損壞的備份檔被拒絕，資料不變');
await ctx2.close();

console.log('\n13. 重新整理後資料仍在、Mac 尺寸');
await page.goto(base + '#overview');
await page.reload();
await page.waitForSelector('.hero');
check(JSON.stringify(await totals(page)) === JSON.stringify(original), '重新整理後資料保留');
const { context: ctx3, page: mac } = await newPage({ viewport: { width: 1280, height: 800 } });
await mac.waitForSelector('.setup');
await overflow(mac, 'Mac 尺寸設定頁');
const [chM] = await Promise.all([mac.waitForEvent('filechooser'), mac.click('text=從 JSON 備份還原')]);
await chM.setFiles(backupPath);
await mac.locator('.overlay .btn-danger').click();
await mac.waitForSelector('.hero');
await overflow(mac, 'Mac 尺寸總覽');
await mac.screenshot({ path: path.join(shotDir, '13-mac.png') });
await mac.locator('.tab', { hasText: '金流管理' }).click();
await mac.locator('.seg button', { hasText: '資料' }).click();
const [dl] = await Promise.all([mac.waitForEvent('download'), mac.click('text=下載 JSON 備份')]);
check(/moa-backup-\d{8}-\d{4}\.json/.test(dl.suggestedFilename()), `備份檔名：${dl.suggestedFilename()}`);
await ctx3.close();
const { context: ctx4, page: small } = await newPage(devices['iPhone SE']);
await small.waitForSelector('.setup');
await overflow(small, 'iPhone SE 設定頁');
await ctx4.close();

await context.close();
await browser.close();
server.close();

console.log('\n14. Console Error');
check(consoleErrors.length === 0, `沒有 Console Error ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 5)) : ''}`);
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
