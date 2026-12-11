// Phase 1D 端對端：跨功能整合情境 A–D、刪除／封存後的選擇狀態、四種裝置的頁面與面板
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
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moa1d-'));

let passes = 0, failures = 0;
const consoleErrors = [];
const check = (cond, msg) => { if (cond) { passes++; console.log('  ✓', msg); } else { failures++; console.log('  ✗', msg); } };
const DEVICES = {
  'iPhone 13': devices['iPhone 13'], 'iPhone SE': devices['iPhone SE'],
  'iPad Mini': devices['iPad Mini'], 'Mac 桌面': { viewport: { width: 1440, height: 900 } },
};

async function newPage(device = DEVICES['iPhone 13']) {
  const context = await browser.newContext({ ...device, acceptDownloads: true, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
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
    const vw = document.documentElement.clientWidth; const bad = [];
    for (const el of document.querySelectorAll('body *')) {
      const b = el.getBoundingClientRect();
      if (b.width && getComputedStyle(el).display !== 'none' && (b.right > vw + 0.5 || b.left < -0.5)) bad.push(`${el.tagName}.${el.className}`);
    }
    return { ok: document.documentElement.scrollWidth <= vw && !bad.length, bad: bad.slice(0, 4) };
  });
  check(r.ok, `${label}：無橫向溢出 ${r.bad.length ? JSON.stringify(r.bad) : ''}`);
}
const R = (page, fn, arg) => page.evaluate(fn, arg);
const sheet = (page) => page.locator('.overlay').last();
const fieldSel = (label) => `.field:has(> .field-label:text-is("${label}"))`;
const tab = async (page, name) => { await page.locator('.tab', { hasText: name }).click(); await page.waitForTimeout(80); };
const flowTab = async (page, name) => { await tab(page, '金流管理'); await page.locator('.seg button', { hasText: name }).first().click(); await page.waitForTimeout(80); };
const save = async (page) => { await sheet(page).locator('.sheet-foot .btn-primary').click(); await page.waitForTimeout(250); };
async function addTx(page, type, { amount, account, to, category, owner, date, note }) {
  await page.click('.fab');
  await sheet(page).locator('.chip', { hasText: new RegExp(`^${type}$`) }).click();
  await sheet(page).locator('.input-amount').fill(String(amount));
  const accLabel = { 帳戶轉帳: '轉出帳戶', 信用卡繳款: '扣款帳戶', 信用卡消費: '信用卡', 信用卡退款: '信用卡' }[type] ?? '帳戶';
  if (account) await sheet(page).locator(`${fieldSel(accLabel)} select`).selectOption({ label: account });
  if (to) await sheet(page).locator(`${fieldSel('轉入帳戶')} select`).selectOption({ label: to });
  if (category) await sheet(page).locator(`${fieldSel('分類')} select`).selectOption({ label: category });
  if (owner) await sheet(page).locator('.seg button', { hasText: owner }).click();
  if (date) await sheet(page).locator(`${fieldSel('日期')} input`).fill(date);
  if (note) await sheet(page).locator(`${fieldSel('備註')} input`).fill(note);
  await save(page);
}
/** 排序後的完整資料快照，用於前後比對 */
const fullSnapshot = (page) => R(page, () => {
  const s = window.__moa.repo.snapshot();
  for (const k of Object.keys(s)) s[k].sort((a, b) => String(a.id ?? a.key).localeCompare(String(b.id ?? b.key)));
  return JSON.stringify(s);
});
const rawDb = (page) => R(page, () => new Promise((resolve) => {
  const req = indexedDB.open('moa');
  req.onsuccess = () => {
    const db = req.result; const names = [...db.objectStoreNames]; const out = {};
    const tx = db.transaction(names, 'readonly');
    names.forEach((n) => { const g = tx.objectStore(n).getAll(); g.onsuccess = () => { out[n] = g.result.sort((a, b) => String(a.id ?? a.key).localeCompare(String(b.id ?? b.key))); }; });
    tx.oncomplete = () => { db.close(); resolve(JSON.stringify(out)); };
  };
}));
/** 與資料表順序無關的比對（逐個資料表比較） */
const sameData = (a, b) => { const x = JSON.parse(a), y = JSON.parse(b); const k = Object.keys(x).sort(); return JSON.stringify(k) === JSON.stringify(Object.keys(y).sort()) && k.every((n) => JSON.stringify(x[n]) === JSON.stringify(y[n])); };
const ym = (offset = 0) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

// =====================================================================
console.log('\n情境 A：日常使用（介面操作 → 重新開啟 → 資料一致）');
let backupFile;
{
  const { context, page } = await newPage();
  await setup(page);
  await flowTab(page, '帳戶');
  await page.click('text=＋ 新增帳戶（含信用卡、投資帳戶）');
  await sheet(page).locator(`${fieldSel('名稱')} input`).fill('零用錢包');
  await sheet(page).locator(`${fieldSel('類型')} select`).selectOption('cash');
  await sheet(page).locator('.input-amount').fill('2000');
  await save(page);
  check(await page.locator('.acc-row', { hasText: '零用錢包' }).count() === 1, '1. 新增帳戶');
  await addTx(page, '收入', { amount: 45000, account: '台新 Richart', category: '薪資', note: '薪水' });
  await addTx(page, '支出', { amount: 320, account: '零用錢包', category: '餐飲', note: '午餐' });
  await addTx(page, '帳戶轉帳', { amount: 5000, account: '台新 Richart', to: '零用錢包' });
  check(await R(page, () => window.__moa.repo.transactions.length) === 3, '2–4. 新增收入、支出、轉帳');
  await flowTab(page, '分類');
  await page.locator('.cat-chip', { hasText: /^餐飲/ }).click();
  await sheet(page).locator(`${fieldSel('名稱')} input`).fill('餐飲外食');
  await save(page);
  check(await page.locator('.cat-chip', { hasText: '餐飲外食' }).count() === 1, '5. 修改分類');
  await tab(page, '預算分配');
  await page.locator('.budget-row', { hasText: '個人生活費' }).click();
  await sheet(page).locator('.input-amount').fill('15000');
  await save(page);
  await tab(page, '財務規劃');
  await page.click('text=＋ 新增目標');
  await sheet(page).locator(`${fieldSel('目標金額')} input`).fill('120000');
  await sheet(page).locator(`${fieldSel('每月提撥金額')} input`).fill('10000');
  await save(page);
  await page.locator('.goal .btn', { hasText: '提撥' }).click();
  await save(page);
  await tab(page, '財務總覽');
  const hero = await page.locator('.hero').innerText();
  check(hero.includes('$94,680') && hero.includes('$104,680') && hero.includes('$10,000'), '8. 總覽：總資金 104,680、預留 10,000、可自由運用 94,680');
  const stats = await page.locator('.stats3').innerText();
  check(stats.includes('$45,000') && stats.includes('$320') && stats.includes('$44,680'), '8. 本月收入 45,000、支出 320、結餘 44,680');
  await tab(page, '預算分配');
  const living = await page.locator('.budget-row', { hasText: '個人生活費' }).innerText();
  check(living.includes('$15,000') && living.includes('$320') && living.includes('$14,680'), '8. 預算：個人生活費已使用 320、剩餘 14,680');
  const before = await fullSnapshot(page);
  await page.goto(APP + '#overview');
  await page.reload();
  await page.waitForSelector('.hero');
  check(await fullSnapshot(page) === before, '9–10. 關閉並重新開啟後，所有資料逐筆一致');
  check((await page.locator('.hero').innerText()).includes('$94,680'), '10. 重新開啟後總覽數字一致');
  check(await R(page, () => { const r = window.__moa.repo; return r.categoriesById.get(r.transactions.find((t) => t.note === '午餐').categoryId).name; }) === '餐飲外食', '10. 交易與改名後分類的關聯正確');
  await flowTab(page, '資料');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=下載 JSON 備份')]);
  backupFile = path.join(tmp, 'scenario-a.json'); await dl.saveAs(backupFile);
  await context.close();
}

// =====================================================================
console.log('\n情境 B：月份切換（不同月份交易與預算、修改歷史月份）');
{
  const { context, page } = await newPage();
  await setup(page);
  const cur = ym(0), prev = ym(-1), prev2 = ym(-2);
  await addTx(page, '支出', { amount: 100, account: '郵局', category: '餐飲', date: `${prev2}-10`, note: 'M-2' });
  await addTx(page, '支出', { amount: 200, account: '郵局', category: '餐飲', date: `${prev}-10`, note: 'M-1' });
  await addTx(page, '支出', { amount: 300, account: '郵局', category: '餐飲', date: `${cur}-01`, note: 'M0' });
  await tab(page, '預算分配');
  const setLiving = async (v) => { await page.locator('.budget-row', { hasText: '個人生活費' }).click(); await sheet(page).locator('.input-amount').fill(String(v)); await save(page); };
  const living = () => page.locator('.budget-row', { hasText: '個人生活費' }).innerText();
  await setLiving(3000);
  await page.locator('main [aria-label="上個月"]').click();
  await setLiving(2000);
  await page.locator('main [aria-label="上個月"]').click();
  await setLiving(1000);
  const read = async () => {
    const out = [];
    for (const [i, label] of [[0, 'M-2'], [1, 'M-1'], [2, 'M0']]) {
      if (i > 0) await page.locator('main [aria-label="下個月"]').click();
      out.push(await living());
    }
    await page.locator('main [aria-label="上個月"]').click(); await page.locator('main [aria-label="上個月"]').click();
    return out;
  };
  const b = await read();
  check(b[0].includes('$1,000') && b[0].includes('已使用 $100') && b[1].includes('$2,000') && b[1].includes('已使用 $200') && b[2].includes('$3,000') && b[2].includes('已使用 $300'), '三個月份各自的預算與使用量正確');
  // 在歷史月份（M-1）修改預算與交易
  await page.locator('main [aria-label="下個月"]').click();
  await setLiving(2500);
  await flowTab(page, '交易');
  check((await page.locator('main .month-label').innerText()).length > 0 && await page.locator('.tx-card').count() === 1, '交易頁顯示目前查看的歷史月份（M-1）的交易');
  await page.locator('.tx-card', { hasText: 'M-1' }).click();
  await sheet(page).locator('.input-amount').fill('250');
  await save(page);
  await tab(page, '預算分配');
  await page.locator('main [aria-label="上個月"]').click();
  const a = await read();
  check(a[0].includes('$1,000') && a[0].includes('已使用 $100'), '修改歷史月份後，更早月份（M-2）不變');
  check(a[1].includes('$2,500') && a[1].includes('已使用 $250'), '歷史月份（M-1）的預算與交易已更新');
  check(a[2].includes('$3,000') && a[2].includes('已使用 $300'), '當月（M0）不被覆蓋');
  await page.locator('main [aria-label="下個月"]').click(); await page.locator('main [aria-label="下個月"]').click(); await page.locator('main [aria-label="下個月"]').click();
  const next = await living();
  check(next.includes('$3,000') && next.includes('沿用'), '下個月沿用當月設定並標示「沿用」');
  await context.close();
}

// =====================================================================
console.log('\n情境 C：備份 → 全新環境還原 → 逐筆比對');
{
  const { context, page } = await newPage();
  await setup(page);
  await flowTab(page, '帳戶');
  await page.click('text=＋ 新增帳戶（含信用卡、投資帳戶）');
  await sheet(page).locator(`${fieldSel('名稱')} input`).fill('聯名卡');
  await sheet(page).locator(`${fieldSel('類型')} select`).selectOption('credit');
  await sheet(page).locator('.input-amount').fill('0');
  await save(page);
  await flowTab(page, '分類');
  await page.locator('button', { hasText: '＋ 新增支出分類' }).click();
  await sheet(page).locator(`${fieldSel('名稱')} input`).fill('寵物');
  await save(page);
  await addTx(page, '信用卡消費', { amount: 1999, category: '寵物', owner: '家庭', note: '飼料' });
  await addTx(page, '信用卡繳款', { amount: 1999, account: '台新 Richart' });
  await addTx(page, '收入', { amount: 3200, account: '永豐大戶投', category: '市集收入', owner: 'Ciao 品牌', note: '市集' });
  await tab(page, '預算分配');
  await page.locator('.budget-row', { hasText: '家庭支出' }).click(); await sheet(page).locator('.input-amount').fill('5000'); await save(page);
  await page.locator('main [aria-label="上個月"]').click();
  await page.locator('.budget-row', { hasText: 'Ciao 品牌營運' }).click(); await sheet(page).locator('.input-amount').fill('2000'); await save(page);
  await tab(page, '財務規劃');
  await page.click('text=＋ 新增目標');
  await sheet(page).locator(`${fieldSel('目標金額')} input`).fill('50000');
  await save(page);
  await page.locator('.goal .btn', { hasText: '提撥' }).click();
  await sheet(page).locator('.input-amount').fill('3000'); await save(page);
  await page.locator('.goal .btn', { hasText: '支用' }).click();
  await sheet(page).locator('.input-amount').fill('500'); await save(page);
  const original = await fullSnapshot(page);
  await flowTab(page, '資料');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=下載 JSON 備份')]);
  const file = path.join(tmp, '情境C備份.json'); await dl.saveAs(file);
  await page.waitForFunction(() => !!window.__moa.repo.setting('lastBackupAt')); // 等備份流程寫入「上次備份」時間
  const afterBackup = await fullSnapshot(page);
  await context.close();
  const fresh = await newPage(DEVICES['iPad Mini']); // 清空的測試環境（新的瀏覽器資料）
  await fresh.page.waitForSelector('.setup');
  const [ch] = await Promise.all([fresh.page.waitForEvent('filechooser'), fresh.page.click('text=從 JSON 備份還原')]);
  await ch.setFiles(file);
  await fresh.page.locator('.overlay .btn-danger').click();
  await fresh.page.waitForSelector('.hero');
  const restored = await fullSnapshot(fresh.page);
  check(restored === afterBackup, '還原後所有資料逐筆完全相同（帳戶、交易、分類、每月預算、目標與提撥紀錄、設定）');
  const o = JSON.parse(original), r = JSON.parse(restored);
  check(JSON.stringify(o.transactions) === JSON.stringify(r.transactions), '交易的 ID、金額、日期、帳戶與分類關聯完全一致');
  check(JSON.stringify(o.goals) === JSON.stringify(r.goals) && r.goals[0].log.length === 2, '目標與提撥紀錄完全一致');
  check(JSON.stringify(o.budgets) === JSON.stringify(r.budgets) && r.budgets.length === 2, '兩個月份的預算完全一致');
  check(sameData(await rawDb(fresh.page), restored), 'IndexedDB 實際內容與畫面使用的資料一致');
  await fresh.context.close();
}

// =====================================================================
console.log('\n情境 D：異常資料保護（瀏覽器內實際 IndexedDB）');
{
  const { context, page } = await newPage();
  await setup(page);
  await addTx(page, '支出', { amount: 99, account: '郵局', category: '交通', note: '原資料' });
  // 製造異常：預設分類 key 重複、另一個預設分類缺少 key（直接寫入 IndexedDB）
  await R(page, async () => {
    const { repo } = window.__moa;
    const food = repo.data.categories.find((c) => c.key === 'food');
    const fun = { ...repo.data.categories.find((c) => c.key === 'fun') }; delete fun.key;
    await repo.store.write([{ store: 'categories', op: 'put', value: { ...food, id: crypto.randomUUID() } }, { store: 'categories', op: 'put', value: fun }]);
    await repo.load();
  });
  await page.reload(); await page.waitForSelector('.hero');
  const mem = await fullSnapshot(page), disk = await rawDb(page);
  await flowTab(page, '資料');
  // D-1：備份失敗
  await R(page, () => { window.__orig = URL.createObjectURL; URL.createObjectURL = () => { throw new Error('模擬失敗'); }; });
  let [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=從備份還原')]);
  await ch.setFiles(backupFile);
  await page.locator('.overlay .btn-danger', { hasText: '先備份再還原' }).click();
  await page.waitForSelector('text=沒有還原');
  check(await fullSnapshot(page) === mem && sameData(await rawDb(page), disk), '備份失敗：取消還原，記憶體與 IndexedDB 原資料完全不變');
  await page.locator('.overlay [aria-label="關閉"]').last().click(); await page.waitForTimeout(250);
  await R(page, () => { URL.createObjectURL = window.__orig; });
  // D-2：確認視窗按取消
  [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=從備份還原')]);
  await ch.setFiles(backupFile);
  await page.waitForSelector('.overlay .btn-danger');
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  check(await page.locator('.overlay').count() === 0 && await fullSnapshot(page) === mem && sameData(await rawDb(page), disk), '使用者在確認視窗取消：原資料完全不變');
  // D-3：有效備份後才覆蓋
  [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=從備份還原')]);
  await ch.setFiles(backupFile);
  const [sdl] = await Promise.all([page.waitForEvent('download'), page.locator('.overlay .btn-danger', { hasText: '先備份再還原' }).click()]);
  const safetyPath = path.join(tmp, 'safety-d.json'); await sdl.saveAs(safetyPath);
  const safety = JSON.parse(fs.readFileSync(safetyPath, 'utf8'));
  check(safety.data.transactions.some((t) => t.note === '原資料') && safety.data.categories.length === 38, '覆蓋前已下載有效備份，含原交易與異常分類');
  await page.waitForTimeout(400);
  check(await R(page, () => window.__moa.repo.transactions.some((t) => t.note === '薪水')), '備份完成後才還原為情境 A 的資料');
  await context.close();
}

// =====================================================================
console.log('\n刪除與封存後的選擇狀態');
{
  const { context, page } = await newPage();
  await setup(page);
  await addTx(page, '支出', { amount: 10, account: '台新 Richart', category: '餐飲', note: '台新支出' });
  await flowTab(page, '交易');
  const filter = () => page.locator('select[aria-label="帳戶篩選"]');
  await filter().selectOption({ label: '元大銀行' });
  check(await page.locator('.tx-card').count() === 0, '篩選元大銀行：沒有交易');
  await R(page, async () => { const { repo } = window.__moa; await repo.deleteAccount(repo.accounts.find((a) => a.name === '元大銀行').id); });
  await page.waitForTimeout(200);
  const shown = await filter().evaluate((s) => s.options[s.selectedIndex]?.textContent);
  check(shown === '所有帳戶' && await page.locator('.tx-card').count() === 1, `帳戶篩選中的帳戶被刪除：回到「所有帳戶」並顯示全部交易（顯示「${shown}」，${await page.locator('.tx-card').count()} 筆）`);
  check(await R(page, () => window.__moa.ctx.state.flowAccount) === 'all', '篩選狀態同步回到「所有帳戶」');
  await filter().selectOption({ label: '台新 Richart' });
  await R(page, async () => { const { repo } = window.__moa; await repo.saveAccount({ id: repo.accounts.find((a) => a.name === '台新 Richart').id, archived: true }); });
  await page.waitForTimeout(200);
  check(await page.locator('.tx-card').count() === 1 && (await filter().evaluate((s) => s.options[s.selectedIndex]?.textContent)).startsWith('台新'), '篩選中的帳戶被封存：仍可查看其歷史交易');
  await page.click('.fab');
  const accOpts = await sheet(page).locator(`${fieldSel('帳戶')} select`).evaluate((s) => [...s.options].map((o) => o.textContent));
  check(!accOpts.some((t) => t.startsWith('台新')), '新增交易時不能選擇已封存帳戶');
  await page.keyboard.press('Escape'); await page.waitForTimeout(250);
  // 還原另一台裝置的資料後，原本的篩選帳戶不存在
  await filter().selectOption({ label: '郵局' });
  await flowTab(page, '資料');
  let [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=從備份還原')]);
  await ch.setFiles(backupFile);
  await Promise.all([page.waitForEvent('download'), page.locator('.overlay .btn-danger').click()]);
  await page.waitForTimeout(400);
  await flowTab(page, '交易');
  const n = await page.locator('.tx-card').count();
  const shown2 = await filter().evaluate((s) => s.options[s.selectedIndex]?.textContent);
  check(shown2 === '所有帳戶' && n === 3, `還原後原篩選帳戶已不存在：回到「所有帳戶」並顯示還原的 3 筆交易（顯示「${shown2}」，${n} 筆）`);
  await context.close();
}

// =====================================================================
console.log('\n四種裝置：導覽、主要頁面、所有表單面板');
for (const [name, device] of Object.entries(DEVICES)) {
  const { context, page } = await newPage(device);
  await setup(page);
  const pages = ['財務總覽', '金流管理', '預算分配', '財務規劃'];
  for (const p of pages) { await tab(page, p); }
  const navOk = await page.locator('.tab').count() === 4 && await page.locator('.tab.on').innerText() === '財務規劃';
  check(navOk, `${name}：底部導覽 4 項，切換正常`);
  const panels = [
    ['新增交易', async () => page.click('.fab')],
    ['帳戶設定', async () => { await flowTab(page, '帳戶'); await page.locator('.acc-row').first().click(); }],
    ['分類', async () => { await flowTab(page, '分類'); await page.locator('.cat-chip').first().click(); }],
    ['預算', async () => { await tab(page, '預算分配'); await page.locator('.budget-row').first().click(); }],
    ['目標', async () => { await tab(page, '財務規劃'); await page.click('text=＋ 新增目標'); }],
  ];
  for (const [label, open] of panels) {
    await open();
    await page.waitForSelector('.overlay .sheet');
    await overflow(page, `${name} ${label}面板`);
    await page.keyboard.press('Escape'); await page.waitForTimeout(250);
    check(await page.locator('.overlay').count() === 0, `${name} ${label}面板可關閉`);
  }
  for (const p of pages) { await tab(page, p); await overflow(page, `${name} ${p}`); }
  await context.close();
}

await browser.close();
server.close();
console.log('\nConsole Error');
check(consoleErrors.length === 0, `Console／JavaScript 錯誤 ${consoleErrors.length} 筆 ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 5)) : ''}`);
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
