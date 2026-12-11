// Phase 1C 端對端測試：B4–B11 介面行為、舊版資料庫升級遷移、四種裝置尺寸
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
const origin = `http://127.0.0.1:${server.address().port}`;
const APP = `${origin}/index.html?nosw`;
const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
// 以 UTF-8 語系啟動 Chrome：測試環境預設沒有語系時，中文檔名的上傳與下載會失效（真實裝置不受影響）
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moa1c-'));

let passes = 0, failures = 0;
const consoleErrors = [];
const check = (cond, msg) => { if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg); } };

const DEVICES = {
  'iPhone 13': devices['iPhone 13'],
  'iPhone SE': devices['iPhone SE'],
  'iPad Mini': devices['iPad Mini'],
  'Mac 桌面': { viewport: { width: 1440, height: 900 } },
};

async function newPage(device = DEVICES['iPhone 13'], { clock } = {}) {
  const context = await browser.newContext({ ...device, acceptDownloads: true, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  if (clock) await context.clock.install({ time: clock });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(APP);
  return { context, page };
}
async function setup(page) {
  await page.waitForSelector('.setup');
  await page.getByLabel('台新 Richart 初始餘額').fill('50000');
  await page.getByLabel('郵局 初始餘額').fill('8000');
  await page.click('text=完成設定');
  await page.waitForSelector('.hero');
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
const R = (page, js, arg) => page.evaluate(js, arg);
const repoCount = (page) => R(page, () => window.__moa.repo.transactions.length);
const accId = (page, name) => R(page, (n) => window.__moa.repo.accounts.find((a) => a.name === n)?.id, name);
const tab = async (page, name) => { await page.locator('.tab', { hasText: name }).click(); await page.waitForTimeout(80); };
const flowTab = async (page, name) => { await tab(page, '金流管理'); await page.locator('.seg button', { hasText: name }).first().click(); await page.waitForTimeout(80); };
const sheet = (page) => page.locator('.overlay').last();
const fieldSel = (label) => `.field:has(> .field-label:text-is("${label}"))`;
const optionLabels = (loc) => loc.evaluate((s) => [...s.options].map((o) => o.textContent));
async function openAdd(page, type) {
  await page.click('.fab');
  await sheet(page).locator('.chip', { hasText: new RegExp(`^${type}$`) }).click();
}
async function addExpense(page, account, amount, note = '') {
  await openAdd(page, '支出');
  await sheet(page).locator('.input-amount').fill(String(amount));
  await sheet(page).locator(`${fieldSel('帳戶')} select`).selectOption({ label: account });
  if (note) await sheet(page).locator(`${fieldSel('備註')} input`).fill(note);
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
}
const monthLabel = (page) => page.locator('main .month-label').first().innerText();

// =====================================================================
console.log('\nB5：轉帳帳戶選單同步');
{
  const { context, page } = await newPage();
  await setup(page);
  await openAdd(page, '帳戶轉帳');
  const from = sheet(page).locator(`${fieldSel('轉出帳戶')} select`);
  const to = () => sheet(page).locator(`${fieldSel('轉入帳戶')} select`);
  await sheet(page).locator('.input-amount').fill('1000');
  check((await from.inputValue()) === (await accId(page, '台新 Richart')), '預設轉出帳戶為台新');
  await to().selectOption({ label: '郵局' });
  await from.selectOption({ label: '合作金庫' });
  check((await to().inputValue()) === (await accId(page, '郵局')), '轉出帳戶改成其他帳戶時，仍有效的轉入選擇會保留');
  check(!(await optionLabels(to())).includes('合作金庫'), '轉入選單立即排除新的轉出帳戶');
  check((await sheet(page).locator('.input-amount').inputValue()) === '1000', '更新選單時已輸入的金額不會遺失');
  await from.selectOption({ label: '郵局' });
  const opts = await optionLabels(to());
  check(!opts.includes('郵局') && (await to().inputValue()) === '', `轉出改成原本的轉入帳戶：轉入選擇自動清除（${opts[0]}）`);
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  check(await page.locator('.toast-error', { hasText: '請選擇轉入帳戶' }).count() >= 1 && await repoCount(page) === 0, '未選轉入帳戶時無法送出，資料庫沒有寫入');
  // 繞過選單：直接把轉入改成與轉出相同的值，仍由驗證層擋下
  await to().evaluate((s, v) => { const o = document.createElement('option'); o.value = v; o.textContent = 'x'; s.append(o); s.value = v; s.dispatchEvent(new Event('change')); }, await accId(page, '郵局'));
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  check(await page.locator('.toast-error', { hasText: '不可相同' }).count() >= 1 && await repoCount(page) === 0, '強行讓轉出與轉入相同：資料驗證層拒絕寫入');
  await to().selectOption({ label: '台新 Richart' });
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(300);
  const t = await R(page, () => window.__moa.repo.transactions[0]);
  check(await repoCount(page) === 1 && t.accountId === await accId(page, '郵局') && t.toAccountId === await accId(page, '台新 Richart'), '修正後可完成有效轉帳');
  await openAdd(page, '支出');
  check(await sheet(page).locator(`${fieldSel('分類')} select`).count() === 1 && await sheet(page).locator(`${fieldSel('轉入帳戶')}`).count() === 0, '不影響其他交易類型的表單');
  await page.keyboard.press('Escape');
  await context.close();
}

// =====================================================================
console.log('\nB4：帳戶類型限制（介面）');
{
  const { context, page } = await newPage();
  await setup(page);
  await addExpense(page, '台新 Richart', 100);
  await flowTab(page, '帳戶');
  await page.locator('.acc-row', { hasText: '台新 Richart' }).click();
  const typeSel = sheet(page).locator(`${fieldSel('類型')} select`);
  const disabled = await typeSel.evaluate((s) => [...s.options].filter((o) => o.disabled).map((o) => o.value));
  check(disabled.includes('investment') && disabled.includes('credit') && !disabled.includes('ewallet'), `已有交易：投資、信用卡選項停用，電子支付仍可選（${disabled}）`);
  check((await sheet(page).locator(fieldSel('類型')).innerText()).includes('已有交易紀錄，不能在一般帳戶、投資帳戶、信用卡之間切換'), '顯示繁體中文說明');
  await overflow(page, '帳戶設定（類型鎖定）');
  await typeSel.evaluate((s) => { [...s.options].forEach((o) => { o.disabled = false; }); s.value = 'investment'; });
  await sheet(page).locator(`${fieldSel('名稱')} input`).fill('台新（薪轉）');
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  const a = await R(page, () => window.__moa.repo.accounts[0]);
  check(a.type === 'bank' && a.name === '台新 Richart' && await page.locator('.toast-error', { hasText: '不能在一般帳戶' }).count() >= 1, '從介面強行改成投資帳戶：整筆被拒絕，類型與名稱都不變');
  await typeSel.selectOption('bank');
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  check((await R(page, () => window.__moa.repo.accounts[0].name)) === '台新（薪轉）', '其他欄位（名稱）可以正常修改');
  await page.locator('.acc-row', { hasText: '元大銀行' }).click();
  await sheet(page).locator(`${fieldSel('類型')} select`).selectOption('investment');
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  check((await R(page, () => window.__moa.repo.accounts.find((x) => x.name === '元大銀行').type)) === 'investment', '沒有交易的帳戶可以改成投資帳戶');
  await context.close();
}

// =====================================================================
console.log('\nB6：每月獨立預算（介面、重新整理、備份還原）');
let budgetBackup;
{
  const { context, page } = await newPage();
  await setup(page);
  const nowMonth = await R(page, () => window.__moa.ctx.state.month);
  await openAdd(page, '收入');
  await sheet(page).locator('.input-amount').fill('50000');
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  await tab(page, '預算分配');
  const row = (g) => page.locator('.budget-row', { hasText: g });
  const setBudget = async (g, v) => {
    await row(g).click();
    await sheet(page).locator('.input-amount').fill(String(v));
    await sheet(page).locator('.sheet-foot .btn-primary').click();
    await page.waitForTimeout(250);
  };
  await row('個人生活費').click();
  check((await sheet(page).locator('.sheet-head h2').innerText()).includes('月'), '預算面板標題顯示月份');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await setBudget('個人生活費', 20000);
  await setBudget('Ciao 品牌營運', 5000);
  check((await page.locator('.page').innerText()).includes('尚未分配 $25,000'), '本月收入 50,000 − 預算合計 25,000 = 尚未分配 25,000');
  await page.locator('main [aria-label="上個月"]').click();
  check((await row('個人生活費').innerText()).includes('設定預算'), '上個月沒有預算：不會出現本月的新金額');
  await setBudget('個人生活費', 15000);
  await page.locator('main [aria-label="下個月"]').click();
  check((await row('個人生活費').innerText()).includes('$20,000'), '設定上個月預算後，本月仍是 20,000');
  await page.locator('main [aria-label="下個月"]').click();
  const nextText = await row('個人生活費').innerText();
  check(nextText.includes('$20,000') && nextText.includes('沿用'), '下個月沒有設定時，沿用本月金額並標示「沿用」');
  await overflow(page, '預算頁（沿用標示）');
  await page.screenshot({ path: path.join(shotDir, 'c-budget-inherited.png'), fullPage: true });
  await setBudget('個人生活費', 30000);
  await page.locator('main [aria-label="上個月"]').click();
  check((await row('個人生活費').innerText()).includes('$20,000'), '修改下個月，本月不受影響');
  const recs = await R(page, () => window.__moa.repo.budgets.map((b) => `${b.month}|${b.group}|${b.amount}`).sort());
  check(recs.length === 4 && recs.every((x) => /^\d{4}-\d{2}\|/.test(x)), `每月每項一筆，月份為 YYYY-MM（${recs.join(', ')}）`);
  await page.reload(); await page.waitForSelector('.page-head');
  await tab(page, '預算分配');
  check((await row('個人生活費').innerText()).includes('$20,000') && (await row('Ciao 品牌營運').innerText()).includes('$5,000'), '重新整理後本月預算仍在');
  await flowTab(page, '資料');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=下載 JSON 備份')]);
  budgetBackup = path.join(tmp, 'budget.json'); await dl.saveAs(budgetBackup);
  check(JSON.parse(fs.readFileSync(budgetBackup, 'utf8')).version === 3, '備份檔版本為 3（含每月預算）');
  const other = await newPage(DEVICES['iPad Mini']);
  await other.page.waitForSelector('.setup');
  const [ch] = await Promise.all([other.page.waitForEvent('filechooser'), other.page.click('text=從 JSON 備份還原')]);
  await ch.setFiles(budgetBackup);
  await other.page.locator('.overlay .btn-danger').click();
  await other.page.waitForSelector('.hero');
  const recs2 = await R(other.page, () => window.__moa.repo.budgets.map((b) => `${b.month}|${b.group}|${b.amount}`).sort());
  check(JSON.stringify(recs2) === JSON.stringify(recs), '另一台裝置還原後，各月份預算完全相同');
  check(nowMonth === await R(other.page, () => window.__moa.ctx.state.month), '還原後當月預算正確');
  await other.context.close();
  await context.close();
}

// =====================================================================
console.log('\nB6：舊版（1.1.x）資料庫在瀏覽器中升級遷移');
{
  const context = await browser.newContext({ ...DEVICES['iPhone 13'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(`${origin}/README.md`); // 同網域、不會載入 App 的頁面
  const month = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  await page.evaluate(async (m) => {
    const stores = ['accounts', 'transactions', 'categories', 'budgets', 'goals', 'settings'];
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('moa', 1);
      req.onupgradeneeded = () => {
        for (const s of stores) {
          const st = req.result.createObjectStore(s, { keyPath: s === 'settings' ? 'key' : 'id' });
          if (s === 'transactions') { st.createIndex('date', 'date'); st.createIndex('accountId', 'accountId'); st.createIndex('toAccountId', 'toAccountId'); }
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore('accounts').put({ id: 'acc-legacy-0001', name: '郵局', type: 'bank', initialBalance: 1000, balanceSet: true, order: 0, archived: false, purpose: '' });
        tx.objectStore('budgets').put({ id: 'bud-legacy-0001', group: 'living', amount: 12345, updatedAt: `${m}-01T00:00:00.000Z` });
        tx.objectStore('settings').put({ key: 'setupDone', value: true });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, month);
  await page.goto(APP);
  await page.waitForSelector('.hero');
  await page.locator('.tab', { hasText: '預算分配' }).click();
  check((await page.locator('.budget-row', { hasText: '個人生活費' }).innerText()).includes('$12,345'), '升級後舊預算金額照常顯示');
  const b = await page.evaluate(() => window.__moa.repo.budgets);
  check(b.length === 1 && b[0].id === 'bud-legacy-0001' && b[0].month === month, `舊預算保留 ID 並補上月份（${b[0]?.month}）`);
  const ver = await page.evaluate(() => new Promise((r) => { const q = indexedDB.open('moa'); q.onsuccess = () => { r(q.result.version); q.result.close(); }; }));
  check(ver === 3, `資料庫版本升為 ${ver}，資料庫名稱仍為 moa`);
  check((await page.evaluate(() => window.__moa.repo.accounts.length)) === 1, '其他資料不受影響');
  await context.close();
}

// =====================================================================
console.log('\nB7／B8：CSV 預覽（同檔重複、負數金額、行號）');
{
  const { context, page } = await newPage();
  await setup(page);
  const csvPath = path.join(tmp, 'b78.csv');
  fs.writeFileSync(csvPath, '﻿日期,類型,金額,帳戶,分類,資金歸屬,備註\n'
    + '2026-12-01,支出,120,郵局,餐飲,個人,早餐\n'
    + '2026-12-01,支出,120,郵局,餐飲,個人,早餐\n'
    + '\n'
    + '2026-12-02,支出,120,郵局,餐飲,個人,早餐\n'
    + '2026-12-03,收入,-300,郵局,薪資,個人,錯誤收入\n'
    + '2026-12-04,支出,-80,郵局,餐飲,個人,錯誤支出\n');
  await flowTab(page, '資料');
  const [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=選擇 CSV 檔案')]);
  await ch.setFiles(csvPath);
  await page.waitForSelector('.overlay .sheet');
  const text = await sheet(page).innerText();
  check(text.includes('第 3 行：與第 2 行相同'), '同檔重複：顯示「第 3 行：與第 2 行相同」');
  check(!text.includes('第 5 行：與'), '日期不同的列（第 5 行）不算重複');
  check(/第 6 行：類型為「收入」時金額必須是正數.*修正方式/.test(text), '負數收入：顯示原始行號（第 6 行）、原因與修正方式');
  check(/第 7 行：類型為「支出」時金額請填正數/.test(text), '負數支出：顯示錯誤');
  const willImport = Number(await sheet(page).locator('.sheet-body strong').innerText());
  check(willImport === 2, `預覽將匯入 2 筆（實際 ${willImport}）`);
  await overflow(page, 'CSV 預覽（重複與錯誤）');
  await page.screenshot({ path: path.join(shotDir, 'c-csv-preview.png') });
  const before = await repoCount(page);
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(300);
  const notes = await R(page, () => window.__moa.repo.transactions.map((t) => `${t.date}|${t.amount}`).sort());
  check((await repoCount(page)) - before === willImport && !notes.some((x) => x.includes('300') || x.includes('80')), '正式匯入筆數與預覽一致，錯誤資料沒有寫入');
  await context.close();
}

// =====================================================================
console.log('\nB10：資料頁預設帳戶選擇保留');
{
  const { context, page } = await newPage();
  await setup(page);
  await flowTab(page, '資料');
  const sel = () => page.locator('select[aria-label="預設帳戶"]');
  await sel().selectOption({ label: '郵局' });
  await page.locator('.seg button', { hasText: '家庭' }).last().click();
  const postId = await accId(page, '郵局');
  await addExpense(page, '台新 Richart', 50, '新增');
  check(await sel().inputValue() === postId, '新增交易後保留原選擇帳戶');
  await flowTab(page, '交易');
  await page.locator('.tx-card', { hasText: '新增' }).click();
  await sheet(page).locator('.input-amount').fill('60');
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(250);
  await flowTab(page, '資料');
  check(await sel().inputValue() === postId, '編輯交易後保留原選擇帳戶');
  check((await page.locator('.seg button.on', { hasText: '家庭' }).count()) === 1, '預設資金歸屬也保留');
  const csvPath = path.join(tmp, '中文檔名匯入.csv');
  fs.writeFileSync(csvPath, '日期,類型,金額,分類,備註\n2026-12-05,支出,77,餐飲,匯入\n');
  const [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=選擇 CSV 檔案')]);
  await ch.setFiles(csvPath);
  await page.waitForSelector('.overlay .sheet');
  await sheet(page).locator('.sheet-foot .btn-primary').click();
  await page.waitForTimeout(300);
  const imported = await R(page, () => window.__moa.repo.transactions.find((t) => t.note === '匯入'));
  check(await sel().inputValue() === postId && imported?.accountId === postId && imported?.ownership === 'family', '匯入後保留選擇，且匯入資料使用選擇的帳戶與歸屬');
  const flowState = await R(page, () => ({ a: window.__moa.ctx.state.flowAccount, o: window.__moa.ctx.state.flowOwner }));
  check(flowState.a === 'all' && flowState.o === 'all', '不影響交易列表的篩選條件');
  // 封存後不再作為預設
  await flowTab(page, '帳戶');
  await page.locator('.acc-row', { hasText: '郵局' }).click();
  await sheet(page).locator('.sheet-foot .btn-danger-text').click();
  await sheet(page).locator('.btn-primary', { hasText: '封存' }).click();
  await page.waitForTimeout(400);
  await page.locator('.overlay [aria-label="關閉"]').last().click().catch(() => {});
  await page.waitForTimeout(250);
  await flowTab(page, '資料');
  const labels = await optionLabels(sel());
  check(await sel().inputValue() === '' && !labels.includes('郵局'), '選擇的帳戶封存後：回到「依 CSV 帳戶欄位」，且封存帳戶不在選項中');
  // 刪除後合理回復
  await sel().selectOption({ label: '元大銀行' });
  await flowTab(page, '帳戶');
  await page.locator('.acc-row', { hasText: '元大銀行' }).click();
  await sheet(page).locator('.sheet-foot .btn-danger-text').click();
  await sheet(page).locator('.btn-danger', { hasText: '刪除' }).click();
  await page.waitForTimeout(400);
  await flowTab(page, '資料');
  check(await sel().inputValue() === '', '選擇的帳戶被刪除後：回到「依 CSV 帳戶欄位」');
  await context.close();
}

// =====================================================================
console.log('\nB11：Escape 關閉底部面板');
{
  const { context, page } = await newPage(DEVICES['Mac 桌面']);
  await setup(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check(await page.locator('.hero').count() === 1 && consoleErrors.length === 0, '沒有開啟面板時按 Escape：不出錯、畫面不變');
  await page.click('.fab');
  await sheet(page).locator('.input-amount').fill('999');
  // 輸入法選字中按 Escape：只取消選字，不關閉面板（保護未送出的內容）
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
  await page.waitForTimeout(250);
  check(await page.locator('.overlay').count() === 1 && (await sheet(page).locator('.input-amount').inputValue()) === '999', '輸入法選字中按 Escape 不會關閉面板，內容保留');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check(await page.locator('.overlay').count() === 0 && await repoCount(page) === 0, 'Escape 關閉面板，未送出的內容不會被儲存');
  check(!(await page.evaluate(() => document.body.classList.contains('locked'))), '關閉後背景頁面恢復可捲動');
  await tab(page, '預算分配');
  check(await page.locator('.page-head h1').innerText() === '預算分配', '關閉面板後背景頁面操作正常');
  // 疊加面板：確認視窗按 Escape 只關確認視窗，等於「取消」
  await flowTab(page, '帳戶');
  await page.locator('.acc-row', { hasText: '元大銀行' }).click();
  await sheet(page).locator('.sheet-foot .btn-danger-text').click();
  check(await page.locator('.overlay').count() === 2, '開啟刪除確認視窗');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check(await page.locator('.overlay').count() === 1 && (await accId(page, '元大銀行')), '確認視窗按 Escape：只關閉確認視窗，帳戶沒有被刪除');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  check(await page.locator('.overlay').count() === 0, '再按一次關閉帳戶面板');
  await context.close();
}

// =====================================================================
console.log('\nB9：跨月自動更新');
{
  const { context, page } = await newPage(DEVICES['iPhone 13'], { clock: new Date('2026-01-31T23:59:30+08:00') });
  await setup(page);
  check(await monthLabel(page) === '2026 年 1 月', 'App 開啟時正確判斷月份（2026 年 1 月）');
  await page.click('.fab');
  await sheet(page).locator('.input-amount').fill('777');
  await sheet(page).locator(`${fieldSel('備註')} input`).fill('跨月前輸入');
  await page.clock.fastForward('01:00');
  await page.waitForTimeout(200);
  check(await monthLabel(page) === '2026 年 2 月', '跨過月底後，當月檢視自動換成 2026 年 2 月');
  check(await page.locator('.overlay').count() === 1 && (await sheet(page).locator('.input-amount').inputValue()) === '777'
    && (await sheet(page).locator(`${fieldSel('備註')} input`).inputValue()) === '跨月前輸入', '尚未送出的表單內容沒有遺失');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  // 查看歷史月份時不強制跳回
  await page.locator('main [aria-label="上個月"]').click();
  check(await monthLabel(page) === '2026 年 1 月', '手動切到歷史月份（1 月）');
  await page.clock.setSystemTime(new Date('2026-03-02T09:00:00+08:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(150);
  check(await monthLabel(page) === '2026 年 1 月', '回到前景時發現已是 3 月，但正在看歷史月份：不強制切回');
  check((await R(page, () => window.__moa.ctx.state.currentMonth)) === '2026-03', '內部已記錄目前是 3 月');
  // 回到當月後，下一次回到前景會跟隨新月份
  await page.locator('main [aria-label="下個月"]').click();
  await page.locator('main [aria-label="下個月"]').click();
  check(await monthLabel(page) === '2026 年 3 月', '切回當月（3 月）');
  await page.clock.setSystemTime(new Date('2026-04-01T08:00:00+08:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(150);
  check(await monthLabel(page) === '2026 年 4 月', '回到前景時重新檢查月份：自動換成 4 月');
  await tab(page, '預算分配');
  check(await monthLabel(page) === '2026 年 4 月', '預算頁月份同步更新');
  await flowTab(page, '交易');
  check(await monthLabel(page) === '2026 年 4 月', '金流管理月份同步更新');
  await context.close();
}

// =====================================================================
console.log('\n四種裝置：新增介面的版面');
for (const [name, device] of Object.entries(DEVICES)) {
  const { context, page } = await newPage(device);
  await setup(page);
  await addExpense(page, '台新 Richart', 10);
  await openAdd(page, '帳戶轉帳');
  await sheet(page).locator(`${fieldSel('轉出帳戶')} select`).selectOption({ label: '永豐大戶投' });
  await overflow(page, `${name} 轉帳面板（轉入待選）`);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await flowTab(page, '帳戶');
  await page.locator('.acc-row', { hasText: '台新 Richart' }).click();
  await overflow(page, `${name} 帳戶面板（類型鎖定）`);
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  await tab(page, '預算分配');
  await page.locator('.budget-row', { hasText: '個人生活費' }).click();
  await sheet(page).locator('.input-amount').fill('20000');
  await overflow(page, `${name} 預算面板`);
  await sheet(page).locator('.sheet-foot .btn-primary').click(); await page.waitForTimeout(250);
  await page.locator('main [aria-label="下個月"]').click();
  await overflow(page, `${name} 預算頁（沿用）`);
  await flowTab(page, '資料');
  const csvPath = path.join(tmp, `dev-${name}.csv`);
  fs.writeFileSync(csvPath, '日期,類型,金額,帳戶,分類,資金歸屬,備註\n2026-12-01,支出,1,郵局,餐飲,個人,a\n2026-12-01,支出,1,郵局,餐飲,個人,a\n2026-12-02,收入,-1,郵局,薪資,個人,b\n');
  const [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=選擇 CSV 檔案')]);
  await ch.setFiles(csvPath);
  await page.waitForSelector('.overlay .sheet');
  await overflow(page, `${name} CSV 預覽`);
  await context.close();
}

await browser.close();
server.close();
console.log('\nConsole Error');
check(consoleErrors.length === 0, `Console／JavaScript 錯誤 ${consoleErrors.length} 筆 ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 5)) : ''}`);
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
