// Phase 2 端對端：信用卡智慧回饋（全部透過畫面操作；卡片與優惠皆為測試用虛構資料）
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'moa2-'));
const TODAY = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });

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
const save = async (page) => { await sheet(page).locator('.sheet-foot .btn-primary').click(); await page.waitForTimeout(300); };
const tab = async (page, name) => { await page.locator('.tab', { hasText: name }).click(); await page.waitForTimeout(80); };
async function goCards(page, sub) {
  await tab(page, '金流管理');
  await page.click('text=信用卡回饋 ›');
  await page.waitForSelector('text=我的卡片');
  if (sub) await page.locator('.seg button', { hasText: sub }).click();
  await page.waitForTimeout(80);
}
async function addCard(page, { bank, name, alias, last4, account }) {
  await page.click('text=＋ 新增信用卡');
  const s = sheet(page);
  await s.locator(`${fieldSel('發卡銀行')} input`).fill(bank);
  await s.locator(`${fieldSel('信用卡名稱')} input`).fill(name);
  if (alias) await s.locator(`${fieldSel('卡片別名')} input`).fill(alias);
  if (last4) await s.locator(`${fieldSel('卡片末四碼')} input`).fill(last4);
  if (account) await s.locator(`${fieldSel('連結的信用卡帳戶')} select`).selectOption({ label: account });
  await save(page);
}
/** 開啟某張卡 → 新增優惠並填寫 */
async function addOffer(page, cardText, o) {
  await page.locator('.acc-row', { hasText: cardText }).click();
  await sheet(page).locator('button', { hasText: '＋ 新增優惠' }).click();
  await page.waitForTimeout(250);
  const s = sheet(page);
  const open = async (title) => { const d = s.locator('details.form-sec', { hasText: title }); if (!(await d.getAttribute('open') !== null)) await d.locator('summary').click(); };
  await s.locator(`${fieldSel('優惠名稱')} input`).fill(o.name);
  await s.locator('.seg button', { hasText: o.kind === 'base' ? '基本回饋' : '加碼回饋' }).click();
  await s.locator(`${fieldSel('回饋率（%）')} input`).fill(o.rate);
  if (o.rewardType) await s.locator(`${fieldSel('回饋形式')} select`).selectOption({ label: o.rewardType });
  if (o.endDate) await s.locator(`${fieldSel('結束日期（選填）')} input`).fill(o.endDate);
  if (o.merchants || o.minSpend) {
    await open('適用條件');
    if (o.merchants) await s.locator(`${fieldSel('指定商店或平台（不填代表全部）')} input`).fill(o.merchants);
    if (o.minSpend) await s.locator(`${fieldSel('最低消費門檻（單筆，元）')} input`).fill(o.minSpend);
  }
  if (o.monthly) { await open('回饋上限'); await s.locator(`${fieldSel('每月上限')} input`).fill(o.monthly); }
  await open('併用與計算規則');
  if (o.kind !== 'base') {
    await s.locator(`${fieldSel('與基本回饋的關係')} select`).selectOption(o.stacking ?? 'stack');
    await s.locator(`${fieldSel('與其他加碼的關係')} select`).selectOption(o.combinable ?? 'yes');
  }
  await s.locator(`${fieldSel('回饋取整方式')} select`).selectOption(o.rounding ?? 'round');
  if (o.requiresRegistration) await s.locator('label.check', { hasText: '需要事先登錄' }).locator('input').check();
  await open('資料來源');
  if (o.sourceType) await s.locator(`${fieldSel('來源類型')} select`).selectOption(o.sourceType);
  if (o.sourceUrl) await s.locator(`${fieldSel('官方資料來源網址')} input`).fill(o.sourceUrl);
  if (o.verifiedAt !== null) await s.locator(`${fieldSel('資料最後確認日期')} input`).fill(o.verifiedAt ?? TODAY);
  if (o.confirmed !== false) await s.locator('label.check', { hasText: '優惠條件已完整確認' }).locator('input').check();
  await save(page);
}
async function recommend(page, { amount, merchant = '', category, pay }) {
  await page.locator('.seg button', { hasText: '最佳推薦' }).click();
  await page.getByLabel('消費金額').fill(String(amount));
  await page.getByLabel('消費通路或商店').fill(merchant);
  if (category) await page.getByLabel('消費類別').selectOption({ label: category });
  if (pay) await page.getByLabel('支付方式').fill(pay);
  await page.click('text=計算推薦');
  await page.waitForTimeout(150);
}
const snapshot = (page) => R(page, () => {
  const s = window.__moa.repo.snapshot();
  for (const k of Object.keys(s)) s[k].sort((a, b) => String(a.id ?? a.key).localeCompare(String(b.id ?? b.key)));
  return JSON.stringify(s);
});

// =====================================================================
console.log('\n入口與導覽（不增加底部導覽項目）');
const main = await newPage();
const page = main.page;
await setup(page);
await R(page, async () => { await window.__moa.repo.saveAccount({ name: '甲卡帳戶', type: 'credit', initialBalance: 0 }); });
await goCards(page);
check(await page.locator('.tab').count() === 4, '底部導覽仍為 4 項');
check(await page.locator('.tab.on').innerText() === '金流管理', '信用卡回饋頁面時，導覽標示在「金流管理」');
check(await page.locator('.page-head h1').innerText() === '信用卡回饋', '進入信用卡回饋頁面');
check(await page.locator('.empty', { hasText: '還沒有信用卡' }).count() === 1, '首次使用顯示空白狀態與說明');

// =====================================================================
console.log('\nA. 我的信用卡');
await addCard(page, { bank: '測試銀行', name: '甲卡', alias: '超市卡', last4: '1234', account: '甲卡帳戶' });
await addCard(page, { bank: '測試銀行', name: '乙卡' });
check(await page.locator('.acc-row').count() === 2, '同一家銀行新增兩張卡');
const ids = await R(page, () => window.__moa.repo.cards.map((c) => c.id));
check(ids.length === 2 && ids[0] !== ids[1], '每張卡有唯一 ID');
check((await page.locator('.acc-row', { hasText: '超市卡' }).innerText()).includes('末四碼 1234') && (await page.locator('.acc-row', { hasText: '超市卡' }).innerText()).includes('連結帳戶：甲卡帳戶'), '顯示末四碼與連結的信用卡帳戶');
await page.click('text=＋ 新增信用卡');
await sheet(page).locator(`${fieldSel('發卡銀行')} input`).fill('測試銀行');
await sheet(page).locator(`${fieldSel('信用卡名稱')} input`).fill('卡號 4111 1111 1111 1111');
await save(page);
check(await page.locator('.toast-error', { hasText: '完整卡號' }).count() >= 1 && await R(page, () => window.__moa.repo.cards.length) === 2, '輸入完整卡號被拒絕');
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
await page.locator('.acc-row', { hasText: '乙卡' }).click();
await sheet(page).locator(`${fieldSel('卡片別名')} input`).fill('網購卡');
await save(page);
check(await page.locator('.acc-row', { hasText: '網購卡' }).count() === 1, '編輯卡片別名');
await overflow(page, '我的卡片');

// =====================================================================
console.log('\nB. 優惠資料');
await addOffer(page, '超市卡', { name: '甲卡基本回饋', kind: 'base', rate: '0.5' });
await addOffer(page, '超市卡', { name: '甲卡超市加碼', kind: 'bonus', rate: '5', merchants: '全聯', monthly: '100', endDate: '2099-12-31' });
await addOffer(page, '網購卡', { name: '乙卡基本回饋', kind: 'base', rate: '2' });
check(await R(page, () => window.__moa.repo.offers.length) === 3, '新增 3 個優惠');
const bonus = await R(page, () => window.__moa.repo.offers.find((o) => o.name === '甲卡超市加碼'));
check(bonus.rateBp === 500 && bonus.merchants[0] === '全聯' && bonus.caps.monthly === 100 && bonus.stacking === 'stack' && bonus.rounding === 'round', '加碼優惠的回饋率、通路、月上限、併用與取整規則正確保存');
// 官方來源必須有網址
await page.locator('.acc-row', { hasText: '網購卡' }).click();
await sheet(page).locator('button', { hasText: '＋ 新增優惠' }).click(); await page.waitForTimeout(250);
await sheet(page).locator(`${fieldSel('優惠名稱')} input`).fill('假官方');
await sheet(page).locator(`${fieldSel('回饋率（%）')} input`).fill('1');
await sheet(page).locator('details.form-sec', { hasText: '資料來源' }).locator('summary').click();
await sheet(page).locator(`${fieldSel('來源類型')} select`).selectOption('official');
await save(page);
check(await page.locator('.toast-error', { hasText: '官方資料來源網址' }).count() >= 1, '標示為銀行官方卻沒有網址：被拒絕');
await overflow(page, '優惠表單（展開區塊）');
await page.screenshot({ path: path.join(shotDir, 'p2-offer-form.png') });
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
// 編輯優惠
await page.locator('.acc-row', { hasText: '網購卡' }).click();
await sheet(page).locator('.mini-list li', { hasText: '乙卡基本回饋' }).click(); await page.waitForTimeout(250);
await sheet(page).locator(`${fieldSel('優惠說明')} textarea`).fill('測試用說明');
await save(page);
check(await R(page, () => window.__moa.repo.offers.find((o) => o.name === '乙卡基本回饋').description) === '測試用說明', '編輯優惠');

// =====================================================================
console.log('\nC. 消費最佳推薦');
await recommend(page, { amount: 1500, merchant: '全聯福利中心' });
const best = page.locator('.rec-card.best');
check(await best.count() === 1 && (await best.innerText()).includes('超市卡'), '最推薦：甲卡（超市卡）');
const bestText = await best.innerText();
check(bestText.includes('$83'), '預估回饋 NT$83（基本 8＋加碼 75）');
check(bestText.includes('甲卡超市加碼') && bestText.includes('甲卡基本回饋'), '顯示實際適用的優惠名稱');
check(bestText.includes('× 5%') && bestText.includes('四捨五入'), '顯示回饋計算方式');
check(bestText.includes('每月上限 100 元，本次前剩餘 100 元'), '顯示剩餘回饋上限');
check(bestText.includes('不需要登錄') && bestText.includes('優惠到期日：2099-12-31') && bestText.includes('未設定到期日'), '顯示登錄、到期日');
check((await page.locator('.cmp-list').innerText()).includes('網購卡') && (await page.locator('.cmp-list').innerText()).includes('NT$30'), '其他卡片比較：乙卡 NT$30');
await overflow(page, '推薦結果');
await page.screenshot({ path: path.join(shotDir, 'p2-recommend.png'), fullPage: true });

// =====================================================================
console.log('\nD. 記錄回饋 → 再次推薦剩餘額度正確 → 退款');
await best.locator('button', { hasText: '記錄這筆回饋' }).click();
await page.waitForTimeout(250);
check((await sheet(page).innerText()).includes('75 元') && (await sheet(page).innerText()).includes('8 元'), '記錄前預覽將建立的回饋');
await save(page);
check(await R(page, () => window.__moa.repo.rewardRecords.length) === 2, '建立 2 筆回饋紀錄');
const best2 = await page.locator('.rec-card.best').innerText();
check(best2.includes('每月上限 100 元，本次前剩餘 25 元') && best2.includes('$33'), '再次推薦：剩餘 25 元，預估 33 元');
await page.locator('.rec-card.best button', { hasText: '記錄這筆回饋' }).click();
await page.waitForTimeout(250);
await save(page);
await page.waitForSelector('text=看起來已經記錄過');
check(await page.locator('.overlay').count() === 2, '相同消費再次記錄時跳出確認，避免重複');
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
check(await R(page, () => window.__moa.repo.rewardRecords.length) === 2, '取消後沒有重複記錄');
await page.locator('.seg button', { hasText: '回饋紀錄' }).click();
const usage = await page.locator('.usage-list').innerText();
check(usage.includes('已用 75 元／剩餘 25 元'), '回饋紀錄：每月已用 75、剩餘 25');
await page.locator('.rec-group button', { hasText: '退款' }).click(); await page.waitForTimeout(250);
await sheet(page).locator(`${fieldSel('退款金額')} input`).fill('500');
await save(page);
check((await page.locator('.usage-list').innerText()).includes('已用 50 元／剩餘 50 元'), '退款 1/3：沖回 25，剩餘 50');
await page.locator('.rec-group button', { hasText: '退款' }).click(); await page.waitForTimeout(250);
await save(page); // 預設為剩餘可退款金額（全額）
check((await page.locator('.usage-list').innerText()).includes('已用 0 元／剩餘 100 元'), '全額退款後額度完全恢復');
await recommend(page, { amount: 1500, merchant: '全聯' });
check((await page.locator('.rec-card.best').innerText()).includes('本次前剩餘 100 元'), '退款後再次推薦，剩餘額度正確');
await page.locator('.seg button', { hasText: '回饋紀錄' }).click();
await page.locator('.rec-group .mini-list li').first().click(); await page.waitForTimeout(250);
check((await sheet(page).innerText()).includes('編輯回饋紀錄'), '可開啟紀錄編輯');
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
await overflow(page, '回饋紀錄');
await page.screenshot({ path: path.join(shotDir, 'p2-records.png'), fullPage: true });

// =====================================================================
console.log('\nC. 並列、沒有符合條件、點數價值待確認');
await page.locator('.seg button', { hasText: '我的卡片' }).click();
await addCard(page, { bank: '測試二銀行', name: '丙卡' });
await addOffer(page, '丙卡', { name: '丙卡基本回饋', kind: 'base', rate: '2' });
await recommend(page, { amount: 1000, merchant: '路邊攤' });
check((await page.locator('.section-title', { hasText: '並列推薦' }).count()) === 1 && await page.locator('.rec-card.best').count() === 2, '乙卡與丙卡回饋相同：並列推薦，不強行選一張');
await page.locator('.seg button', { hasText: '我的卡片' }).click();
for (const name of ['網購卡', '丙卡', '超市卡']) {
  await page.locator('.acc-row', { hasText: name }).click();
  await sheet(page).locator('label.check', { hasText: '啟用' }).first().locator('input').uncheck();
  await save(page);
}
await addCard(page, { bank: '點數銀行', name: '丁卡' });
await addOffer(page, '丁卡', { name: '丁卡紅利', kind: 'base', rate: '3', rewardType: '紅利點數', confirmed: false });
await recommend(page, { amount: 1000 });
check(await page.locator('[data-result="no-match"]').count() === 1 && await page.locator('.rec-card.best').count() === 0, '只有價值待確認的點數：明確告知沒有可確認價值的回饋，不推薦特定卡片');
check((await page.locator('.rec-results').innerText()).includes('價值尚未確認，無法與現金回饋直接比較'), '點數與現金不直接混算');
check((await page.locator('.rec-results').innerText()).includes('另有 3 張停用的卡片未列入推薦'), '停用的卡片不列入推薦');
check(await R(page, () => window.__moa.repo.rewardRecords.length) === 6, '停用卡片後歷史回饋紀錄保留');
await page.locator('.seg button', { hasText: '我的卡片' }).click();
await page.locator('.acc-row', { hasText: '超市卡' }).click();
await sheet(page).locator('.sheet-foot .btn-danger-text').click();
await sheet(page).locator('.btn-danger', { hasText: '刪除' }).click(); await page.waitForTimeout(300);
check(await page.locator('.toast-error', { hasText: '無法刪除' }).count() >= 1 && await R(page, () => window.__moa.repo.cards.length) === 4, '有優惠與紀錄的卡片無法刪除，提示改為停用');
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
for (const name of ['網購卡', '丙卡', '超市卡']) {
  await page.locator('.acc-row', { hasText: name }).click();
  await sheet(page).locator('label.check', { hasText: '啟用' }).first().locator('input').check();
  await save(page);
}

// =====================================================================
console.log('\nE. 優惠更新中心與匯入');
await page.locator('.seg button', { hasText: '優惠中心' }).click();
const chipText = await page.locator('.chips').innerText();
check(/有效 \d/.test(chipText) && chipText.includes('即將到期') && chipText.includes('已過期') && chipText.includes('尚未登錄') && chipText.includes('條件待確認') && chipText.includes('久未確認'), '分類：有效、即將到期、已過期、尚未登錄、條件待確認、久未確認');
await page.locator('.chips .chip', { hasText: '條件待確認' }).click();
check((await page.locator('.offer-list').innerText()).includes('丁卡紅利'), '條件待確認：點數價值未確認的優惠');
const importFile = path.join(tmp, '中文優惠資料.json');
fs.writeFileSync(importFile, JSON.stringify({ format: 'moa-offers', version: 1, offers: [
  { bank: '測試銀行', cardName: '網購卡', name: '網購加碼（測試）', kind: 'bonus', rate: '3', rewardType: 'cash', merchants: ['momo'], requiresRegistration: true, stacking: 'stack', combinable: 'no', rounding: 'floor', endDate: '2099-01-31', verifiedAt: TODAY },
  { bank: '測試銀行', cardName: '不存在的卡', name: '錯誤', kind: 'base', rate: '1', rewardType: 'cash' },
] }));
const [ch] = await Promise.all([page.waitForEvent('filechooser'), page.click('text=選擇優惠資料檔')]);
await ch.setFiles(importFile);
await page.waitForSelector('text=優惠匯入預覽');
const pv = await sheet(page).innerText();
check(pv.includes('可匯入 1 筆') && pv.includes('第 2 筆') && pv.includes('找不到信用卡') && pv.includes('第三方資訊'), '匯入預覽：比對卡片、列出錯誤、未標示來源視為第三方資訊');
await overflow(page, '優惠匯入預覽');
await save(page);
const imp = await R(page, () => window.__moa.repo.offers.find((o) => o.name === '網購加碼（測試）'));
check(imp && imp.sourceType === 'third_party' && imp.registered === false, '匯入成功：第三方來源、尚未登錄');
await page.locator('.chips .chip', { hasText: '尚未登錄' }).click();
check((await page.locator('.offer-list').innerText()).includes('網購加碼（測試）'), '尚未登錄分類顯示匯入的優惠');
const row = page.locator('.offer-row', { hasText: '網購加碼（測試）' });
check((await row.innerText()).includes('第三方資訊') && (await row.innerText()).includes(`最後確認：${TODAY}`) && (await row.innerText()).includes('2099-01-31'), '每筆優惠顯示來源類別、最後確認日期、有效期間');
await recommend(page, { amount: 1000, merchant: 'momo購物' });
check((await page.locator('.rec-results').innerText()).includes('完成以下條件後才能取得') && (await page.locator('.rec-results').innerText()).includes('需先完成登錄'), '尚未登錄的優惠不計入，列為完成後可取得');
await page.locator('.seg button', { hasText: '優惠中心' }).click();
await overflow(page, '優惠中心');
await page.screenshot({ path: path.join(shotDir, 'p2-offer-center.png'), fullPage: true });

// =====================================================================
console.log('\nF5. 原有信用卡消費與繳款 → 從交易建立回饋，不重複計算');
const before = await R(page, () => { const { repo } = window.__moa; return { n: repo.transactions.length, rec: repo.rewardRecords.length }; });
await page.click('.fab');
await sheet(page).locator('.chip', { hasText: /^信用卡消費$/ }).click();
await sheet(page).locator('.input-amount').fill('2000');
await sheet(page).locator(`${fieldSel('信用卡')} select`).selectOption({ label: '甲卡帳戶' });
await sheet(page).locator(`${fieldSel('備註')} input`).fill('全聯');
await save(page);
await page.click('.fab');
await sheet(page).locator('.chip', { hasText: /^信用卡繳款$/ }).click();
await sheet(page).locator('.input-amount').fill('2000');
await save(page);
const totals1 = await R(page, async () => { const { computeTotals, monthlySummary } = await import('./src/core/engine.js'); const { repo, ctx } = window.__moa; const t = computeTotals(repo.accounts, repo.transactions, repo.goals); return { debt: t.creditDebt, funds: t.totalFunds, exp: monthlySummary(repo.transactions, repo.categoriesById, ctx.state.month).expense }; });
await goCards(page, '回饋紀錄');
await page.click('text=從信用卡消費建立');
await page.waitForTimeout(300);
const opts = await sheet(page).locator(`${fieldSel('信用卡消費')} select option`).allInnerTexts();
check(opts.length === 1 && opts[0].includes('2,000') && opts[0].includes('全聯'), '只列出信用卡消費，不含信用卡繳款');
check((await sheet(page).innerText()).includes('100 元') && (await sheet(page).innerText()).includes('10 元'), '依交易內容計算回饋（NT$2,000：全聯加碼 5% = 100、基本 0.5% = 10）');
await save(page);
check(await R(page, () => window.__moa.repo.rewardRecords.length) === before.rec + 2, '從交易建立 2 筆回饋紀錄');
check((await page.locator('.rec-group').first().innerText()).includes('已連結交易'), '紀錄標示已連結交易');
await page.click('text=從信用卡消費建立'); await page.waitForTimeout(300);
check((await sheet(page).innerText()).includes('沒有尚未記錄的信用卡消費'), '同一筆交易不會再被列出（不重複計入）');
await page.keyboard.press('Escape'); await page.waitForTimeout(250);
const totals2 = await R(page, async () => { const { computeTotals, monthlySummary } = await import('./src/core/engine.js'); const { repo, ctx } = window.__moa; const t = computeTotals(repo.accounts, repo.transactions, repo.goals); return { debt: t.creditDebt, funds: t.totalFunds, exp: monthlySummary(repo.transactions, repo.categoriesById, ctx.state.month).expense }; });
check(JSON.stringify(totals1) === JSON.stringify(totals2) && totals2.debt === 0 && totals2.exp === 2000, '回饋紀錄不影響卡債、總資金與支出（消費只計一次、繳款不計支出）');

// =====================================================================
console.log('\nF4. 備份 → 全新環境還原 → 逐筆一致');
await tab(page, '金流管理');
await page.locator('.seg button', { hasText: '資料' }).click();
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=下載 JSON 備份')]);
const bk = path.join(tmp, '信用卡備份.json'); await dl.saveAs(bk);
await page.waitForFunction(() => !!window.__moa.repo.setting('lastBackupAt'));
const original = await snapshot(page);
const backupJson = JSON.parse(fs.readFileSync(bk, 'utf8'));
check(backupJson.version === 3 && backupJson.counts.cards === 4 && backupJson.counts.offers === 6 && backupJson.counts.rewardRecords > 0, `備份檔版本 3，含信用卡 ${backupJson.counts.cards}、優惠 ${backupJson.counts.offers}、紀錄 ${backupJson.counts.rewardRecords}`);
const fresh = await newPage(DEVICES['iPad Mini']);
await fresh.page.waitForSelector('.setup');
const [ch2] = await Promise.all([fresh.page.waitForEvent('filechooser'), fresh.page.click('text=從 JSON 備份還原')]);
await ch2.setFiles(bk);
await fresh.page.locator('.overlay .btn-danger').click();
await fresh.page.waitForSelector('.hero');
check(await snapshot(fresh.page) === original, '全新環境還原後，信用卡、優惠、使用紀錄與其他資料逐筆完全一致');
await goCards(fresh.page, '回饋紀錄');
check((await fresh.page.locator('.usage-list').innerText()).includes('已用 100 元'), '還原後額度使用狀況一致（全聯加碼本月已用 100）');
await fresh.context.close();

// =====================================================================
console.log('\n四種裝置：信用卡回饋各畫面版面');
for (const [name, device] of Object.entries(DEVICES)) {
  const { context, page: p } = await newPage(device);
  await p.waitForSelector('.setup');
  const [c] = await Promise.all([p.waitForEvent('filechooser'), p.click('text=從 JSON 備份還原')]);
  await c.setFiles(bk);
  await p.locator('.overlay .btn-danger').click();
  await p.waitForSelector('.hero');
  await goCards(p);
  await overflow(p, `${name} 我的卡片`);
  await p.locator('.acc-row', { hasText: '超市卡' }).click();
  await overflow(p, `${name} 信用卡面板`);
  await sheet(p).locator('.mini-list li', { hasText: '甲卡超市加碼' }).click(); await p.waitForTimeout(250);
  for (const t of ['適用條件', '回饋上限', '併用與計算規則', '資料來源']) await sheet(p).locator('details.form-sec', { hasText: t }).locator('summary').click();
  await overflow(p, `${name} 優惠面板（全部展開）`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(250);
  await recommend(p, { amount: 3000, merchant: '全聯' });
  await p.locator('.cmp-list details').first().locator('summary').click();
  await overflow(p, `${name} 推薦結果（含展開比較）`);
  await p.locator('.seg button', { hasText: '優惠中心' }).click();
  await overflow(p, `${name} 優惠中心`);
  await p.locator('.seg button', { hasText: '回饋紀錄' }).click();
  await overflow(p, `${name} 回饋紀錄`);
  await p.locator('.back-btn').click();
  check(await p.locator('.page-head h1').innerText() === '金流管理', `${name}：返回金流管理`);
  await context.close();
}

await main.context.close();
await browser.close();
server.close();
console.log('\nConsole Error');
check(consoleErrors.length === 0, `Console／JavaScript 錯誤 ${consoleErrors.length} 筆 ${consoleErrors.length ? JSON.stringify(consoleErrors.slice(0, 5)) : ''}`);
console.log(`\n結果：${passes} 通過，${failures} 失敗`);
process.exit(failures ? 1 : 0);
