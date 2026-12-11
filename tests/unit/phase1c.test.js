// Phase 1B.1 補強與 Phase 1C（B4–B12）單元測試
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { Repo, ValidationError, canChangeAccountType, ACCOUNT_TYPE_LOCK_MSG } from '../../src/db/repo.js';
import { computeTotals, budgetUsage } from '../../src/core/engine.js';
import { resolveBudgets, migrateLegacyBudgets, isValidMonth } from '../../src/core/budget.js';
import { validateBudget, validateGoal, validateGoalLog } from '../../src/core/validate.js';
import { createBackup, parseBackup } from '../../src/io/backup.js';
import { restoreWithSafetyBackup, hasUserData, SafetyBackupError } from '../../src/io/restore.js';
import { csvToTransactions, parseCSVWithLines, CSV_TEMPLATE } from '../../src/io/csv.js';
import { backupReminder } from '../../src/ui/notices.js';
import { DB_VERSION, STORES, LEGACY_DUP_KEY } from '../../src/core/constants.js';

let n = 0;
const fresh = async () => Repo.open(`p1c-${++n}`, new IDBFactory());
async function setup({ balances = { 0: 10000 } } = {}) {
  const repo = await fresh();
  const e = repo.defaultSetupEntries();
  for (const [i, v] of Object.entries(balances)) e[i].initialBalance = v;
  await repo.completeSetup(e);
  return repo;
}
const acc = (repo, i) => repo.accounts[i];
const cat = (repo, key) => repo.categoryByKey(key).id;
const expense = (repo, accountId, amount = 100, date = '2026-12-01') =>
  repo.addTransaction({ date, type: 'expense', amount, accountId, categoryId: cat(repo, 'food') });

// =====================================================================
// Phase 1B.1：使用者資料判斷（備份提醒與還原共用）
// =====================================================================
test('1B.1：全新安裝（只有系統預設分類）不算有資料', async () => {
  const repo = await fresh();
  assert.equal(hasUserData(repo), false);
  assert.equal(backupReminder(repo), null);
});

test('1B.1：預設分類被改名、改預算項目或刪除，都算有資料', async () => {
  const a = await fresh();
  await a.saveCategory({ id: cat(a, 'food'), name: '吃飯', kind: 'expense', budgetGroup: 'living' });
  assert.equal(hasUserData(a), true, '改名');
  const b = await fresh();
  await b.saveCategory({ id: cat(b, 'food'), name: '餐飲', kind: 'expense', budgetGroup: 'annual' });
  assert.equal(hasUserData(b), true, '改預算項目');
  const c = await fresh();
  await c.deleteCategory(cat(c, 'fun'));
  assert.equal(hasUserData(c), true, '刪除預設分類');
});

test('1B.1：無法確認資料狀態時保守視為有資料', () => {
  const base = { accounts: [], transactions: [], goals: [], budgets: [], categories: [], data: { settings: [] } };
  assert.equal(hasUserData({ ...base, accounts: null }), true, '欄位格式異常');
  assert.equal(hasUserData({ ...base, categories: [null] }), true, '分類資料損壞');
  assert.equal(hasUserData({ ...base, get transactions() { throw new Error('讀取失敗'); } }), true, '讀取錯誤');
});

test('1B.1：備份提醒與還原判斷在各種資料狀態下結論一致', async () => {
  const states = [];
  states.push(await fresh());
  const s2 = await fresh(); await s2.completeSetup(s2.defaultSetupEntries()); states.push(s2); // 帳戶餘額全為 0
  const s3 = await fresh(); await s3.setBudget('living', 0, '2026-12'); states.push(s3);
  const s4 = await fresh(); await s4.saveGoal({ name: '旅行', type: 'saving', targetAmount: 1000, currentAmount: 0, monthlyContribution: 0 }); states.push(s4);
  const s5 = await fresh(); await s5.saveCategory({ name: '寵物', kind: 'expense', budgetGroup: 'living' }); states.push(s5);
  const expected = [false, true, true, true, true];
  states.forEach((r, i) => {
    assert.equal(hasUserData(r), expected[i], `狀態 ${i + 1}`);
    assert.equal(backupReminder(r) !== null, expected[i], `狀態 ${i + 1} 提醒`);
  });
});

async function backupOf(repo, when = '2026-11-01T00:00:00Z') {
  return parseBackup(JSON.stringify(createBackup(repo.snapshot(), new Date(when))));
}
async function otherDevice() {
  const r = await setup({ balances: { 1: 5555 } });
  await r.setBudget('family', 3000, '2026-10');
  return backupOf(r);
}
const states1B1 = {
  '已有帳戶，餘額為 0': async (r) => { await r.completeSetup(r.defaultSetupEntries().map((e) => ({ ...e, initialBalance: 0 }))); },
  '已有預算（金額 0）': async (r) => { await r.setBudget('living', 0, '2026-12'); },
  '已有目標（尚未提撥）': async (r) => { await r.saveGoal({ name: '緊急預備金', type: 'emergency', targetAmount: 100000, currentAmount: 0, monthlyContribution: 0 }); },
  '已有交易': async (r) => { await r.completeSetup(r.defaultSetupEntries()); await expense(r, r.accounts[0].id); },
  '已有自訂分類': async (r) => { await r.saveCategory({ name: '寵物', kind: 'expense', budgetGroup: 'living' }); },
};
for (const [label, prepare] of Object.entries(states1B1)) {
  test(`1B.1 還原：${label} → 必須先備份才還原`, async () => {
    const repo = await fresh();
    await prepare(repo);
    const order = [];
    const parsed = await otherDevice();
    await restoreWithSafetyBackup({ repo, parsed, saveBackup: async (name, text) => { order.push('backup'); assert.ok(parseBackup(text)); return true; } });
    order.push('done');
    assert.deepEqual(order, ['backup', 'done']);
    assert.equal(repo.balances().get(repo.accounts[1].id), 5555, '還原成功並完整寫入');
  });
}

test('1B.1 還原：全新安裝直接還原，不產生備份', async () => {
  const repo = await fresh();
  let called = false;
  await restoreWithSafetyBackup({ repo, parsed: await otherDevice(), saveBackup: async () => { called = true; return true; } });
  assert.equal(called, false);
  assert.equal(repo.accounts.length, 7);
});

test('1B.1 還原：自動備份失敗時不開始還原（只有預算的狀態）', async () => {
  const repo = await fresh();
  await repo.setBudget('living', 0, '2026-12');
  const before = JSON.stringify(repo.snapshot());
  await assert.rejects(restoreWithSafetyBackup({ repo, parsed: await otherDevice(), saveBackup: async () => false }), SafetyBackupError);
  assert.equal(JSON.stringify(repo.snapshot()), before);
});

test('1B.1 還原：備份檔驗證失敗時原資料保持不變', async () => {
  const repo = await setup();
  await expense(repo, acc(repo, 0).id);
  const before = JSON.stringify(repo.snapshot());
  const broken = createBackup({ ...repo.snapshot(), transactions: [{ id: 'bad-tx-0001', date: '2026-99-01', type: 'expense', amount: 1, accountId: 'x', categoryId: 'y', ownership: 'personal' }] });
  assert.throws(() => parseBackup(JSON.stringify(broken)));
  assert.equal(JSON.stringify(repo.snapshot()), before);
});

// =====================================================================
// B4：已有交易的帳戶禁止切換一般／投資類型
// =====================================================================
test('B4：沒有交易的帳戶可以切換類型（銀行 ↔ 投資）', async () => {
  const repo = await setup();
  const a = acc(repo, 2);
  await repo.saveAccount({ id: a.id, type: 'investment' });
  assert.equal(repo.accountsById.get(a.id).type, 'investment');
  await repo.saveAccount({ id: a.id, type: 'bank' });
  assert.equal(repo.accountsById.get(a.id).type, 'bank');
});

test('B4：有交易的帳戶不能在一般與投資帳戶之間切換', async () => {
  const repo = await setup();
  const bank = acc(repo, 0), other = acc(repo, 1);
  await repo.addTransaction({ date: '2026-12-01', type: 'transfer', amount: 3000, accountId: bank.id, toAccountId: other.id });
  const before = computeTotals(repo.accounts, repo.transactions, repo.goals);
  await assert.rejects(repo.saveAccount({ id: other.id, type: 'investment' }), (e) => e instanceof ValidationError && e.message === ACCOUNT_TYPE_LOCK_MSG);
  await assert.rejects(repo.saveAccount({ id: bank.id, type: 'investment' }), ValidationError, '轉出方也受限');
  const inv = await repo.saveAccount({ name: '證券', type: 'investment', initialBalance: 0 });
  await repo.addTransaction({ date: '2026-12-02', type: 'transfer', amount: 1000, accountId: bank.id, toAccountId: inv.id });
  await assert.rejects(repo.saveAccount({ id: inv.id, type: 'bank' }), ValidationError, '投資 → 一般也受限');
  const after = computeTotals(repo.accounts, repo.transactions, repo.goals);
  assert.equal(after.totalFunds, before.totalFunds - 1000, '只有新的投資轉帳影響總資金');
  assert.equal(repo.accountsById.get(other.id).type, 'bank');
  assert.equal(repo.categoriesById.get(repo.transactions.find((t) => t.toAccountId === other.id).categoryId).key, 'sys_transfer', '歷史轉帳分類不變');
});

test('B4：同一大類內仍可切換（銀行 ↔ 電子支付），信用卡規則保留', async () => {
  const repo = await setup();
  const a = acc(repo, 0);
  await expense(repo, a.id);
  await repo.saveAccount({ id: a.id, type: 'ewallet' });
  assert.equal(repo.accountsById.get(a.id).type, 'ewallet');
  await assert.rejects(repo.saveAccount({ id: a.id, type: 'credit' }), ValidationError);
  assert.equal(canChangeAccountType('bank', 'cash'), true);
  assert.equal(canChangeAccountType('bank', 'investment'), false);
  assert.equal(canChangeAccountType('investment', 'credit'), false);
});

test('B4：有交易的帳戶，名稱、用途、初始餘額、封存仍可修改', async () => {
  const repo = await setup();
  const a = acc(repo, 0);
  await expense(repo, a.id, 500);
  await repo.saveAccount({ id: a.id, name: '台新（薪轉）', purpose: '薪資', initialBalance: 20000 });
  const x = repo.accountsById.get(a.id);
  assert.deepEqual([x.name, x.purpose, x.initialBalance, x.type], ['台新（薪轉）', '薪資', 20000, 'bank']);
  assert.equal(repo.balances().get(a.id), 19500);
  await repo.saveAccount({ id: a.id, archived: true });
  assert.equal(repo.accountsById.get(a.id).archived, true);
});

test('B4：封存帳戶同樣受限；新增帳戶可選任何類型', async () => {
  const repo = await setup();
  const a = acc(repo, 0);
  await expense(repo, a.id);
  await repo.saveAccount({ id: a.id, archived: true });
  await assert.rejects(repo.saveAccount({ id: a.id, type: 'investment' }), ValidationError, '封存且有交易');
  const b = acc(repo, 3);
  await repo.saveAccount({ id: b.id, archived: true });
  await repo.saveAccount({ id: b.id, type: 'investment' });
  assert.equal(repo.accountsById.get(b.id).type, 'investment', '封存但沒有交易：可切換');
  for (const type of ['bank', 'ewallet', 'cash', 'investment', 'credit']) {
    const n2 = await repo.saveAccount({ name: `新 ${type}`, type, initialBalance: 0 });
    assert.equal(n2.type, type);
  }
});

// =====================================================================
// B5：轉帳資料驗證（介面同步由端對端測試驗證）
// =====================================================================
test('B5：轉出與轉入相同、或沒有選轉入帳戶，都不能寫入', async () => {
  const repo = await setup();
  const a = acc(repo, 0).id;
  await assert.rejects(repo.addTransaction({ date: '2026-12-01', type: 'transfer', amount: 10, accountId: a, toAccountId: a }), /不可相同/);
  await assert.rejects(repo.addTransaction({ date: '2026-12-01', type: 'transfer', amount: 10, accountId: a, toAccountId: '' }), /請選擇轉入帳戶/);
  await assert.rejects(repo.addTransaction({ date: '2026-12-01', type: 'credit_payment', amount: 10, accountId: a }), /請選擇繳款的信用卡/);
  assert.equal(repo.transactions.length, 0);
  await repo.addTransaction({ date: '2026-12-01', type: 'transfer', amount: 10, accountId: a, toAccountId: acc(repo, 1).id });
  assert.equal(repo.transactions.length, 1);
});

// =====================================================================
// B6：每月獨立預算
// =====================================================================
test('B6：不同月份可設定不同預算，修改 12 月不影響 11 月', async () => {
  const repo = await setup();
  await repo.setBudget('living', 20000, '2026-11');
  await repo.setBudget('living', 25000, '2026-12');
  await repo.setBudget('living', 26000, '2026-12');
  const r11 = resolveBudgets(repo.budgets, '2026-11'), r12 = resolveBudgets(repo.budgets, '2026-12');
  assert.equal(r11.living.amount, 20000);
  assert.equal(r12.living.amount, 26000);
  assert.equal(repo.budgets.filter((b) => b.group === 'living').length, 2, '每月一筆，不共用同一筆資料');
});

test('B6：沒有設定的月份沿用更早月份；不會沿用之後月份', () => {
  const budgets = [
    { id: 'b1', month: '2026-09', group: 'living', amount: 100 },
    { id: 'b2', month: '2026-11', group: 'living', amount: 300 },
  ];
  assert.deepEqual(resolveBudgets(budgets, '2026-10').living, { amount: 100, hasBudget: true, source: 'inherited', fromMonth: '2026-09' });
  assert.equal(resolveBudgets(budgets, '2027-02').living.amount, 300);
  assert.equal(resolveBudgets(budgets, '2026-08').living.hasBudget, false, '更早的月份不會沿用之後的設定');
  assert.equal(resolveBudgets(budgets, '2026-11').living.source, 'month');
});

test('B6：五個預算項目各自獨立保存', async () => {
  const repo = await setup();
  const amounts = { living: 1, family: 2, ciao: 3, annual: 4, saving: 5 };
  for (const [g, v] of Object.entries(amounts)) await repo.setBudget(g, v * 1000, '2026-12');
  await repo.setBudget('ciao', 9999, '2026-12');
  const r = resolveBudgets(repo.budgets, '2026-12');
  assert.deepEqual(Object.fromEntries(Object.entries(r).map(([g, x]) => [g, x.amount])), { living: 1000, family: 2000, ciao: 9999, annual: 4000, saving: 5000 });
});

test('B6：預算使用量、剩餘與合計依月份計算正確', async () => {
  const repo = await setup();
  await repo.setBudget('living', 5000, '2026-11');
  await repo.setBudget('living', 8000, '2026-12');
  await expense(repo, acc(repo, 0).id, 1200, '2026-11-15');
  await expense(repo, acc(repo, 0).id, 300, '2026-12-03');
  const use = (m) => Object.fromEntries(budgetUsage({ budgets: repo.budgets, transactions: repo.transactions, categoriesById: repo.categoriesById, accountsById: repo.accountsById, goals: repo.goals }, m).map((x) => [x.group, x]));
  assert.deepEqual([use('2026-11').living.budget, use('2026-11').living.used, use('2026-11').living.remaining], [5000, 1200, 3800]);
  assert.deepEqual([use('2026-12').living.budget, use('2026-12').living.used, use('2026-12').living.remaining], [8000, 300, 7700]);
  assert.equal(Object.values(use('2026-12')).reduce((s, x) => s + x.budget, 0), 8000, '預算合計');
});

test('B6：重新開啟資料庫後各月份預算仍在', async () => {
  const idb = new IDBFactory();
  const repo = await Repo.open('persist', idb);
  await repo.setBudget('living', 111, '2026-10');
  await repo.setBudget('living', 222, '2026-12');
  repo.store.close();
  const again = await Repo.open('persist', idb);
  assert.equal(resolveBudgets(again.budgets, '2026-10').living.amount, 111);
  assert.equal(resolveBudgets(again.budgets, '2026-12').living.amount, 222);
});

test('B6：備份與還原後，各月份預算完整保留', async () => {
  const repo = await setup();
  await repo.setBudget('living', 100, '2026-10');
  await repo.setBudget('family', 200, '2026-11');
  await repo.setBudget('living', 300, '2026-12');
  const parsed = await backupOf(repo);
  const other = await fresh();
  await other.replaceAll(parsed.data);
  const key = (r) => r.budgets.map((b) => `${b.month}|${b.group}|${b.amount}`).sort();
  assert.deepEqual(key(other), key(repo));
});

test('B6：預算月份格式與重複檢查', () => {
  assert.equal(isValidMonth('2026-12'), true);
  assert.equal(isValidMonth('2026-13'), false);
  assert.ok(validateBudget({ id: 'b-000000001', group: 'living', amount: 1 }).some((e) => e.includes('YYYY-MM')));
  const dup = createBackup({ accounts: [], transactions: [], categories: [], goals: [], settings: [],
    budgets: [{ id: 'b-000000001', month: '2026-12', group: 'living', amount: 1 }, { id: 'b-000000002', month: '2026-12', group: 'living', amount: 2 }] });
  assert.throws(() => parseBackup(JSON.stringify(dup)), /重複/);
});

/** 建立一個 v1（MoA 1.1.x）格式的資料庫：預算沒有 month 欄位 */
function makeV1Database(idb, name, { budgets, transactions = [] }) {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        const store = db.createObjectStore(s, { keyPath: s === 'settings' ? 'key' : 'id' });
        if (s === 'transactions') { store.createIndex('date', 'date'); store.createIndex('accountId', 'accountId'); store.createIndex('toAccountId', 'toAccountId'); }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['budgets', 'transactions', 'settings', 'accounts'], 'readwrite');
      budgets.forEach((b) => tx.objectStore('budgets').put(b));
      transactions.forEach((t) => tx.objectStore('transactions').put(t));
      tx.objectStore('accounts').put({ id: 'acc-v1-000001', name: '郵局', type: 'bank', initialBalance: 100, balanceSet: true, order: 0, archived: false });
      tx.objectStore('settings').put({ key: 'setupDone', value: true });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

test('B6 遷移：舊版資料庫升級後，預算保留金額與 ID，並指派到最早有資料的月份', async () => {
  const idb = new IDBFactory();
  await makeV1Database(idb, 'mig', {
    budgets: [
      { id: 'bud-legacy-01', group: 'living', amount: 20000, updatedAt: '2026-12-01T10:00:00.000Z' },
      { id: 'bud-legacy-02', group: 'saving', amount: 0, updatedAt: '2026-12-02T10:00:00.000Z' },
    ],
    transactions: [{ id: 'tx-v1-0000001', date: '2026-09-15', type: 'expense', amount: 50, accountId: 'acc-v1-000001', categoryId: 'c', ownership: 'personal' }],
  });
  const repo = await Repo.open('mig', idb);
  assert.equal(DB_VERSION, 3);
  const byId = Object.fromEntries(repo.budgets.map((b) => [b.id, b]));
  assert.deepEqual([byId['bud-legacy-01'].month, byId['bud-legacy-01'].amount], ['2026-09', 20000]);
  assert.deepEqual([byId['bud-legacy-02'].month, byId['bud-legacy-02'].amount], ['2026-09', 0]);
  for (const m of ['2026-09', '2026-11', '2026-12', '2027-03']) assert.equal(resolveBudgets(repo.budgets, m).living.amount, 20000, `${m} 顯示與遷移前相同`);
  assert.equal(repo.transactions.length, 1, '交易不受影響');
  assert.equal(repo.accounts.length, 1, '帳戶不受影響');
  assert.equal(repo.isSetupDone, true, '設定不受影響');
  await repo.setBudget('living', 30000, '2026-12');
  assert.equal(resolveBudgets(repo.budgets, '2026-11').living.amount, 20000, '遷移後修改 12 月不影響 11 月');
});

test('B6 遷移：沒有預算的舊資料庫升級不會產生任何變動', async () => {
  const idb = new IDBFactory();
  await makeV1Database(idb, 'mig2', { budgets: [] });
  const repo = await Repo.open('mig2', idb);
  assert.equal(repo.budgets.length, 0);
  assert.equal(repo.accounts.length, 1);
});

test('B6 遷移：重複的舊預算不會遺失，完整保存在設定中', async () => {
  const idb = new IDBFactory();
  await makeV1Database(idb, 'mig3', { budgets: [
    { id: 'bud-dup-00001', group: 'living', amount: 1, updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'bud-dup-00002', group: 'living', amount: 2, updatedAt: '2026-02-01T00:00:00.000Z' },
  ] });
  const repo = await Repo.open('mig3', idb);
  assert.equal(repo.budgets.length, 1);
  assert.equal(repo.budgets[0].amount, 2, '保留較新的一筆');
  assert.deepEqual(repo.setting(LEGACY_DUP_KEY).map((b) => b.amount), [1], '較舊的一筆保存在設定中');
});

test('B6 遷移：舊版備份（預算沒有 month）可以還原並自動遷移', () => {
  const legacy = {
    format: 'moa-backup', version: 1, exportedAt: '2026-12-05T00:00:00.000Z',
    data: { accounts: [], transactions: [], categories: [], goals: [], settings: [], budgets: [{ id: 'bud-old-00001', group: 'family', amount: 5000 }] },
  };
  const parsed = parseBackup(JSON.stringify(legacy));
  assert.deepEqual(parsed.data.budgets, [{ id: 'bud-old-00001', group: 'family', amount: 5000, month: '2026-12' }]);
  assert.deepEqual(migrateLegacyBudgets([], [], '2026-01'), { budgets: [], migrated: 0, dropped: [] });
});

// =====================================================================
// B7：CSV 同檔重複
// =====================================================================
const csvCtx = (repo) => ({ accounts: repo.accounts, categories: repo.categories, existing: repo.transactions });
const HEAD = '日期,類型,金額,帳戶,分類,資金歸屬,備註\n';

test('B7：同一檔案內完全相同的列被標示，並指出與哪一行相同', async () => {
  const repo = await setup();
  const { rows } = csvToTransactions(HEAD + '2026-12-01,支出,100,郵局,餐飲,個人,早餐\n2026-12-01,支出,100,郵局,餐飲,個人,早餐\n2026-12-01,支出,100,郵局,餐飲,個人,早餐\n', csvCtx(repo));
  assert.deepEqual(rows.map((r) => [r.line, r.duplicate, r.dupReason, r.dupOfLine]), [[2, false, null, null], [3, true, 'file', 2], [4, true, 'file', 2]]);
});

test('B7：日期、金額、帳戶、分類、類型、備註任一不同都不算重複', async () => {
  const repo = await setup();
  const lines = [
    '2026-12-01,支出,100,郵局,餐飲,個人,早餐',
    '2026-12-02,支出,100,郵局,餐飲,個人,早餐',
    '2026-12-01,支出,101,郵局,餐飲,個人,早餐',
    '2026-12-01,支出,100,合作金庫,餐飲,個人,早餐',
    '2026-12-01,支出,100,郵局,交通,個人,早餐',
    '2026-12-01,收入,100,郵局,薪資,個人,早餐',
    '2026-12-01,支出,100,郵局,餐飲,個人,午餐',
    '2026-12-01,支出,100,郵局,餐飲,家庭,早餐',
  ];
  const { rows } = csvToTransactions(HEAD + lines.join('\n'), csvCtx(repo));
  assert.ok(rows.every((r) => !r.errors.length), JSON.stringify(rows.map((r) => r.errors)));
  assert.ok(rows.every((r) => !r.duplicate));
});

test('B7：行號對應原始檔案（含空白列與欄位內換行）', () => {
  const { rows, lines } = parseCSVWithLines('a,b\n\n1,2\n"多\n行",3\n\n4,5\n');
  assert.deepEqual(rows, [['a', 'b'], ['1', '2'], ['多\n行', '3'], ['4', '5']]);
  assert.deepEqual(lines, [1, 3, 4, 7]);
});

test('B7：保留與現有交易的重複檢查；預覽結果與正式匯入一致', async () => {
  const repo = await setup();
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 100, accountId: repo.accounts.find((a) => a.name === '郵局').id, categoryId: cat(repo, 'food'), note: '早餐' });
  const csv = HEAD + '2026-12-01,支出,100,郵局,餐飲,個人,早餐\n2026-12-03,支出,50,郵局,餐飲,個人,咖啡\n\n2026-12-03,支出,50,郵局,餐飲,個人,咖啡\n2026-12-04,收入,-5,郵局,薪資,個人,錯誤\n';
  const { rows } = csvToTransactions(csv, csvCtx(repo));
  assert.deepEqual(rows.map((r) => [r.line, r.dupReason, r.errors.length > 0]), [[2, 'existing', false], [3, null, false], [5, 'file', false], [6, null, true]]);
  const toImport = rows.filter((r) => !r.errors.length && !r.duplicate).map((r) => r.input);
  const before = repo.transactions.length;
  await repo.importTransactions(toImport);
  assert.equal(repo.transactions.length - before, 1, '只匯入預覽中標示可匯入的 1 筆');
});

// =====================================================================
// B8：CSV 金額正負
// =====================================================================
test('B8：有填類型時，收入與支出金額必須是正數', async () => {
  const repo = await setup();
  const { rows } = csvToTransactions(HEAD
    + '2026-12-01,收入,300,郵局,薪資,個人,\n'
    + '2026-12-01,收入,-300,郵局,薪資,個人,\n'
    + '2026-12-01,支出,300,郵局,餐飲,個人,\n'
    + '2026-12-01,支出,-300,郵局,餐飲,個人,\n'
    + '2026-12-01,收入,0,郵局,薪資,個人,\n', csvCtx(repo));
  assert.deepEqual(rows[0].errors, []); assert.equal(rows[0].input.amount, 300);
  assert.match(rows[1].errors.join(), /類型為「收入」時金額必須是正數.*修正方式/);
  assert.deepEqual(rows[2].errors, []); assert.equal(rows[2].input.type, 'expense');
  assert.match(rows[3].errors.join(), /類型為「支出」時金額請填正數.*去掉負號填 300/);
  assert.match(rows[4].errors.join(), /金額必須大於 0/, '零金額沿用原有驗證');
  assert.equal(rows[1].input.amount, null, '不會被轉成正數');
  assert.equal(rows[3].input.type, 'expense', '不會被轉成其他類型');
});

test('B8：沒有填類型時沿用正負號規則；餘額調整可為負數', async () => {
  const repo = await setup();
  const { rows } = csvToTransactions(HEAD + '2026-12-01,,-300,郵局,,,\n2026-12-01,,300,郵局,,,\n2026-12-01,餘額調整,-50,郵局,,,\n', csvCtx(repo));
  assert.deepEqual(rows.map((r) => [r.input.type, r.input.amount, r.errors.length]), [['expense', 300, 0], ['income', 300, 0], ['adjustment', -50, 0]]);
});

test('B8：支出／存入兩欄格式：同時填寫或方向與類型不符時報錯', async () => {
  const repo = await setup();
  const ctx = { ...csvCtx(repo), defaultAccountId: repo.accounts[0].id };
  const { rows } = csvToTransactions('日期,類型,支出金額,存入金額\n2026-12-01,,350,\n2026-12-01,,,900\n2026-12-01,,100,200\n2026-12-01,支出,,500\n2026-12-01,支出,500,\n2026-12-01,,-5,\n', ctx);
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.input.type, r.input.amount, r.errors.length]), [['expense', 350, 0], ['income', 900, 0]]);
  assert.match(rows[2].errors.join(), /不可同時填寫/);
  assert.match(rows[3].errors.join(), /存入金額.*支出金額/);
  assert.deepEqual([rows[4].input.type, rows[4].input.amount, rows[4].errors.length], ['expense', 500, 0]);
  assert.match(rows[5].errors.join(), /不含負號/);
});

test('B8：錯誤資料不得寫入資料庫；CSV 範本完全符合驗證規則', async () => {
  const repo = await setup();
  const bad = csvToTransactions(HEAD + '2026-12-01,收入,-300,郵局,薪資,個人,\n', csvCtx(repo)).rows[0];
  assert.ok(bad.errors.length);
  await assert.rejects(repo.importTransactions([bad.input]), ValidationError);
  assert.equal(repo.transactions.length, 0);
  await repo.saveAccount({ name: '永豐大戶投-測試', type: 'bank', initialBalance: 0 });
  const tpl = csvToTransactions(CSV_TEMPLATE, csvCtx(repo));
  assert.ok(tpl.rows.every((r) => !r.errors.length), JSON.stringify(tpl.rows.map((r) => r.errors)));
  assert.equal(tpl.rows.length, 4);
});

// =====================================================================
// B12：提撥紀錄逐筆驗證
// =====================================================================
async function goalRepo() {
  const repo = await setup();
  const g = await repo.saveGoal({ name: '緊急預備金', type: 'emergency', targetAmount: 100000, currentAmount: 0, monthlyContribution: 5000 });
  await repo.addGoalEntry(g.id, 5000, '2026-11-01', '十一月');
  await repo.addGoalEntry(g.id, -1000, '2026-11-20', '看醫生');
  return repo;
}
const withLog = (snap, fn) => {
  const s = structuredClone(snap);
  fn(s.goals[0].log, s);
  return JSON.stringify(createBackup(s));
};

test('B12：合法的提撥紀錄可以還原，內容完整保留', async () => {
  const repo = await goalRepo();
  const parsed = parseBackup(JSON.stringify(createBackup(repo.snapshot())));
  const other = await fresh();
  await other.replaceAll(parsed.data);
  assert.deepEqual(other.goals[0].log, repo.goals[0].log);
  assert.equal(other.goals[0].currentAmount, 4000);
});

const invalidCases = {
  '缺少必要欄位（date）': (log) => { delete log[0].date; },
  '缺少必要欄位（amount）': (log) => { delete log[1].amount; },
  '金額是文字': (log) => { log[0].amount = '5000'; },
  '金額有小數': (log) => { log[0].amount = 50.5; },
  '日期格式錯誤': (log) => { log[0].date = '2026/11/01'; },
  '日期不存在': (log) => { log[0].date = '2026-02-30'; },
  '類型非法（金額為 0，非提撥也非支用）': (log) => { log[0].amount = 0; },
  '自行加入非既有欄位（type）': (log) => { log[0].type = 'bonus'; },
  '關聯目標不存在（紀錄帶有其他目標的 goalId）': (log) => { log[0].goalId = 'goal-not-exist-1'; },
  '紀錄不是物件': (log) => { log[0] = 'deposit 5000'; },
  'ID 重複': (log) => { log[1].id = log[0].id; },
  '關聯不明（同一筆紀錄出現在兩個目標）': (log, s) => { s.goals.push({ ...structuredClone(s.goals[0]), id: 'goal-second-001', name: '第二個目標' }); },
};
for (const [label, mutate] of Object.entries(invalidCases)) {
  test(`B12：${label} → 拒絕還原，並指出位置`, async () => {
    const repo = await goalRepo();
    const text = withLog(repo.snapshot(), mutate);
    assert.throws(() => parseBackup(text), (e) => Array.isArray(e.errors) && e.errors.some((m) => /提撥紀錄/.test(m)));
  });
}

test('B12：只檢查陣列型別已不足以通過驗證', () => {
  assert.deepEqual(validateGoalLog([]), []);
  assert.ok(validateGoalLog([{}]).length >= 3, '空物件缺少三個必要欄位');
  const g = { id: 'goal-0000001', name: 'x', type: 'saving', targetAmount: 1, currentAmount: 0, monthlyContribution: 0, log: [{ id: 'e1-0000000', date: 'x', amount: 1 }] };
  assert.ok(validateGoal(g).some((m) => m.includes('日期')));
});

test('B12：還原驗證失敗時，原資料完全不變；安全備份失敗時不還原', async () => {
  const repo = await goalRepo();
  const before = JSON.stringify(repo.snapshot());
  const text = withLog(repo.snapshot(), (log) => { log[0].amount = 'abc'; });
  assert.throws(() => parseBackup(text));
  assert.equal(JSON.stringify(repo.snapshot()), before);
  const good = parseBackup(JSON.stringify(createBackup((await goalRepo()).snapshot())));
  let replaced = false;
  const orig = repo.replaceAll.bind(repo);
  repo.replaceAll = async (d) => { replaced = true; return orig(d); };
  await assert.rejects(restoreWithSafetyBackup({ repo, parsed: good, saveBackup: async () => { throw new Error('寫入失敗'); } }), SafetyBackupError);
  assert.equal(replaced, false);
  assert.equal(JSON.stringify(repo.snapshot()), before);
});

test('B12：App 正常建立的提撥紀錄都能通過新驗證（不影響既有功能）', async () => {
  const repo = await goalRepo();
  await repo.addGoalEntry(repo.goals[0].id, 2000, '2026-12-01');
  await repo.saveGoal({ id: repo.goals[0].id, name: '緊急預備金（改名）' });
  assert.equal(repo.goals[0].log.length, 3);
});
