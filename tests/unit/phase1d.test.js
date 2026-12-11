// Phase 1D：完整整合回歸與穩定性驗收（單元層級，全部使用實際 Repo 與 IndexedDB）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { Repo, ValidationError } from '../../src/db/repo.js';
import { openDB } from '../../src/db/db.js';
import { computeTotals, monthlySummary, budgetUsage } from '../../src/core/engine.js';
import { resolveBudgets } from '../../src/core/budget.js';
import { DEFAULT_CATEGORIES, DB_NAME, DB_VERSION, BACKUP_VERSION, STORES } from '../../src/core/constants.js';
import { uuid } from '../../src/core/util.js';
import { createBackup, parseBackup } from '../../src/io/backup.js';
import { csvToTransactions } from '../../src/io/csv.js';
import { hasUserData, restoreWithSafetyBackup, SafetyBackupError } from '../../src/io/restore.js';
import { backupReminder } from '../../src/ui/notices.js';

let n = 0;
const newDb = () => ({ idb: new IDBFactory(), name: `p1d-${++n}` });
async function open({ idb, name } = newDb()) { return Repo.open(name, idb); }
async function setupRepo(db = newDb()) {
  const repo = await Repo.open(db.name, db.idb);
  const e = repo.defaultSetupEntries();
  e[0].initialBalance = 50000; e[2].initialBalance = 8000;
  await repo.completeSetup(e);
  return repo;
}
const A = (repo, name) => repo.accounts.find((a) => a.name === name).id;
const C = (repo, key) => repo.categoryByKey(key).id;
const usage = (repo, month) => Object.fromEntries(budgetUsage({
  budgets: repo.budgets, transactions: repo.transactions, categoriesById: repo.categoriesById,
  accountsById: repo.accountsById, goals: repo.goals,
}, month).map((r) => [r.group, r]));
/** 直接從 IndexedDB 讀出所有資料（不經 Repo 快取） */
async function dbDump(repo) {
  const out = {};
  for (const s of STORES) out[s] = (await repo.store.getAll(s)).sort((a, b) => String(a.id ?? a.key).localeCompare(String(b.id ?? b.key)));
  return JSON.stringify(out);
}
const sortedSnapshot = (repo) => {
  const s = repo.snapshot();
  for (const k of STORES) s[k].sort((a, b) => String(a.id ?? a.key).localeCompare(String(b.id ?? b.key)));
  return s;
};
async function otherDeviceBackup() {
  const r = await setupRepo();
  await r.addTransaction({ date: '2026-10-10', type: 'income', amount: 777, accountId: r.accounts[0].id, categoryId: C(r, 'salary'), note: '另一台' });
  return parseBackup(JSON.stringify(createBackup(r.snapshot(), new Date('2026-11-01T00:00:00Z'))));
}

// =====================================================================
// 一、環境與版本
// =====================================================================
test('1D 環境：資料庫名稱 moa、DB_VERSION 3、BACKUP_VERSION 3，實際建立的資料庫版本為 3', async () => {
  assert.equal(DB_NAME, 'moa'); assert.equal(DB_VERSION, 3); assert.equal(BACKUP_VERSION, 3);
  const idb = new IDBFactory();
  const repo = await Repo.open(undefined, idb);
  assert.deepEqual((await idb.databases()).map((d) => [d.name, d.version]), [['moa', 3]]);
  repo.store.close();
});

// =====================================================================
// 二、原有功能驗收
// =====================================================================
test('1D 帳戶：新增、編輯、封存、刪除；有交易不可刪除；餘額正確', async () => {
  const repo = await setupRepo();
  const card = await repo.saveAccount({ name: '測試信用卡', type: 'credit', initialBalance: 1000 });
  const inv = await repo.saveAccount({ name: '證券', type: 'investment', initialBalance: 0 });
  await repo.saveAccount({ id: card.id, name: '測試信用卡（改名）', purpose: '日常' });
  assert.equal(repo.accountsById.get(card.id).name, '測試信用卡（改名）');
  await repo.addTransaction({ date: '2026-12-01', type: 'credit_spend', amount: 500, accountId: card.id, categoryId: C(repo, 'food') });
  await repo.addTransaction({ date: '2026-12-02', type: 'transfer', amount: 3000, accountId: A(repo, '台新 Richart'), toAccountId: inv.id });
  await assert.rejects(repo.deleteAccount(card.id), ValidationError);
  await repo.saveAccount({ id: card.id, archived: true });
  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  assert.deepEqual([t.totalFunds, t.investment, t.creditDebt], [55000, 3000, 1500], '封存帳戶仍計入');
  await repo.deleteAccount(A(repo, '元大銀行'));
  assert.equal(repo.accounts.some((a) => a.name === '元大銀行'), false);
});

test('1D 交易：新增、編輯（含改日期跨月、改金額）、刪除後，餘額、收支、預算同步更新', async () => {
  const repo = await setupRepo();
  const post = A(repo, '郵局');
  await repo.setBudget('living', 10000, '2026-11');
  const tx = await repo.addTransaction({ date: '2026-11-20', type: 'expense', amount: 1200, accountId: post, categoryId: C(repo, 'food'), ownership: 'personal', note: '聚餐' });
  assert.equal(monthlySummary(repo.transactions, repo.categoriesById, '2026-11').expense, 1200);
  assert.equal(usage(repo, '2026-11').living.used, 1200);
  await repo.updateTransaction(tx.id, { date: '2026-12-01', amount: 900 });
  assert.equal(monthlySummary(repo.transactions, repo.categoriesById, '2026-11').expense, 0, '移出 11 月');
  assert.equal(monthlySummary(repo.transactions, repo.categoriesById, '2026-12').expense, 900, '移入 12 月');
  assert.equal(usage(repo, '2026-11').living.used, 0);
  assert.equal(usage(repo, '2026-12').living.used, 900, '12 月沿用 11 月預算並計算使用量');
  assert.equal(repo.balances().get(post), 7100);
  await repo.updateTransaction(tx.id, { ownership: 'family' });
  assert.equal(usage(repo, '2026-12').living.used, 0);
  assert.equal(usage(repo, '2026-12').family.used, 900, '改歸屬後移到家庭支出');
  await repo.deleteTransaction(tx.id);
  assert.equal(repo.balances().get(post), 8000);
  for (const bad of [-1, 0, 1.5, NaN, '100']) {
    await assert.rejects(repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: bad, accountId: post, categoryId: C(repo, 'food') }), ValidationError, String(bad));
  }
  await assert.rejects(repo.addTransaction({ date: '2026-02-30', type: 'expense', amount: 1, accountId: post, categoryId: C(repo, 'food') }), ValidationError);
  assert.equal(repo.transactions.length, 0);
});

test('1D 分類：新增、改名、刪除；使用中不可刪除；關聯以 ID 維持；修改或刪除預設分類觸發安全備份', async () => {
  const repo = await open();
  const pet = await repo.saveCategory({ name: '寵物', kind: 'expense', budgetGroup: 'living' });
  assert.equal(hasUserData(repo), true, '自訂分類');
  const r2 = await setupRepo();
  const pet2 = await r2.saveCategory({ name: '寵物', kind: 'expense', budgetGroup: 'living' });
  const tx = await r2.addTransaction({ date: '2026-12-01', type: 'expense', amount: 300, accountId: A(r2, '郵局'), categoryId: pet2.id });
  await r2.saveCategory({ id: pet2.id, name: '毛孩', kind: 'expense', budgetGroup: 'living' });
  assert.equal(r2.categoriesById.get(r2.transactions.find((t) => t.id === tx.id).categoryId).name, '毛孩', '改名後交易關聯不變');
  await assert.rejects(r2.deleteCategory(pet2.id), ValidationError);
  await assert.rejects(r2.saveCategory({ id: pet2.id, name: '毛孩', kind: 'income' }), ValidationError, '使用中不可改種類');
  await assert.rejects(r2.deleteCategory(C(r2, 'sys_transfer')), ValidationError, '系統分類不可刪除');
  const r3 = await open();
  await r3.saveCategory({ id: C(r3, 'food'), name: '吃飯', kind: 'expense', budgetGroup: 'living' });
  assert.equal(hasUserData(r3), true);
  const r4 = await open();
  await r4.deleteCategory(C(r4, 'fun'));
  assert.equal(hasUserData(r4), true);
  assert.ok(pet.id);
});

test('1D 目標：新增、編輯、刪除；提撥與支用；0、超額、錯誤日期被拒絕；紀錄 ID 唯一', async () => {
  const repo = await setupRepo();
  const g = await repo.saveGoal({ name: '旅行', type: 'saving', targetAmount: 60000, currentAmount: 0, monthlyContribution: 5000 });
  for (let i = 1; i <= 12; i++) await repo.addGoalEntry(g.id, 5000, `2026-${String(i).padStart(2, '0')}-05`);
  await repo.addGoalEntry(g.id, -2000, '2026-12-20', '機票');
  const cur = repo.goals[0];
  assert.equal(cur.currentAmount, 58000);
  assert.equal(new Set(cur.log.map((e) => e.id)).size, 13, '13 筆紀錄 ID 皆唯一');
  await assert.rejects(repo.addGoalEntry(g.id, 0), ValidationError);
  await assert.rejects(repo.addGoalEntry(g.id, -999999), ValidationError, '支用超過累積金額');
  await assert.rejects(repo.addGoalEntry(g.id, 100, '2026-13-01'), ValidationError, '錯誤日期');
  await assert.rejects(repo.addGoalEntry(g.id, 1.5), ValidationError);
  assert.equal(repo.goals[0].log.length, 13, '被拒絕的提撥沒有寫入');
  await repo.saveGoal({ id: g.id, name: '日本旅行', monthlyContribution: 6000 });
  assert.equal(repo.goals[0].log.length, 13, '編輯目標不影響紀錄');
  assert.equal(computeTotals(repo.accounts, repo.transactions, repo.goals).reserved, 58000);
  await repo.deleteGoal(g.id);
  assert.equal(computeTotals(repo.accounts, repo.transactions, repo.goals).reserved, 0);
});

test('1D CSV：匯入失敗時不留下任何部分資料；帳戶、歸屬、分類、備註正確寫入', async () => {
  const repo = await setupRepo();
  const csv = '日期,類型,金額,帳戶,分類,資金歸屬,備註\n2026-12-01,支出,150,郵局,交通,家庭,捷運\n2026-12-02,收入,3000,永豐大戶投,市集收入,Ciao 品牌,市集\n';
  const rows = csvToTransactions(csv, { accounts: repo.accounts, categories: repo.categories, existing: repo.transactions }).rows;
  assert.ok(rows.every((r) => !r.errors.length));
  await assert.rejects(repo.importTransactions([...rows.map((r) => r.input), { ...rows[0].input, amount: -1 }]), ValidationError);
  assert.equal(repo.transactions.length, 0, '整批失敗，沒有部分寫入');
  assert.equal((await repo.store.getAll('transactions')).length, 0, 'IndexedDB 也沒有');
  await repo.importTransactions(rows.map((r) => r.input));
  const [a, b] = repo.transactions.slice().sort((x, y) => x.date.localeCompare(y.date));
  assert.deepEqual([a.accountId, a.ownership, repo.categoriesById.get(a.categoryId).key, a.note], [A(repo, '郵局'), 'family', 'transport', '捷運']);
  assert.deepEqual([b.ownership, repo.categoriesById.get(b.categoryId).key, b.note], ['ciao', 'market', '市集']);
});

// =====================================================================
// 三、資料安全（Phase 1B／1B.1）
// =====================================================================
test('1D 安全：舊版分頁擋住升級時呼叫 onBlocked；舊分頁關閉後升級與預算遷移完成', async () => {
  const idb = new IDBFactory();
  // 模擬 1.1.x 的舊分頁：v1 資料庫，含舊格式預算，且沒有處理 versionchange
  const old = await new Promise((resolve) => {
    const req = idb.open('blocked', 1);
    req.onupgradeneeded = () => {
      for (const s of STORES) {
        const st = req.result.createObjectStore(s, { keyPath: s === 'settings' ? 'key' : 'id' });
        if (s === 'transactions') { st.createIndex('date', 'date'); st.createIndex('accountId', 'accountId'); st.createIndex('toAccountId', 'toAccountId'); }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['budgets'], 'readwrite');
      tx.objectStore('budgets').put({ id: 'bud-old-0001', group: 'living', amount: 8888, updatedAt: '2026-10-01T00:00:00.000Z' });
      tx.oncomplete = () => resolve(db);
    };
  });
  let blocked = 0;
  const opening = Repo.open('blocked', idb, { onBlocked: () => { blocked++; setTimeout(() => old.close(), 20); } });
  const repo = await opening;
  assert.equal(blocked, 1, '升級被舊分頁擋住時通知介面');
  assert.deepEqual(repo.budgets.map((b) => [b.id, b.month, b.amount]), [['bud-old-0001', '2026-10', 8888]], '舊分頁關閉後完成升級與遷移');
});

test('1D 安全：本頁收到 versionchange 時關閉連線，之後的寫入被拒絕、不會寫一半', async () => {
  const db = newDb();
  let changed = 0;
  const repo = await Repo.open(db.name, db.idb, { onVersionChange: () => { changed++; } });
  await repo.completeSetup(repo.defaultSetupEntries());
  const before = repo.transactions.length;
  await new Promise((resolve) => { const r = db.idb.open(db.name, DB_VERSION + 1); r.onsuccess = () => { r.result.close(); resolve(); }; });
  assert.equal(changed, 1);
  await assert.rejects(repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 1, accountId: repo.accounts[0].id, categoryId: C(repo, 'food') }), /重新整理/);
  assert.equal(repo.transactions.length, before);
});

test('1D 安全：備份檔建立時通過完整驗證；無效備份、錯誤欄位、重複 ID 被拒絕', async () => {
  const repo = await setupRepo();
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 10, accountId: repo.accounts[0].id, categoryId: C(repo, 'food') });
  const ok = JSON.parse(JSON.stringify(createBackup(repo.snapshot())));
  assert.equal(ok.version, 3);
  assert.ok(parseBackup(JSON.stringify(ok)));
  const variants = {
    '不是 JSON': '{bad',
    '格式識別錯誤': JSON.stringify({ ...ok, format: 'x' }),
    '版本過新': JSON.stringify({ ...ok, version: 99 }),
    '缺少資料表': JSON.stringify({ ...ok, data: { ...ok.data, goals: undefined } }),
    '交易欄位錯誤': JSON.stringify({ ...ok, data: { ...ok.data, transactions: [{ ...ok.data.transactions[0], amount: 'x' }] } }),
    '重複 ID': JSON.stringify({ ...ok, data: { ...ok.data, accounts: [...ok.data.accounts, ok.data.accounts[0]] } }),
    '交易關聯不存在的帳戶': JSON.stringify({ ...ok, data: { ...ok.data, transactions: [{ ...ok.data.transactions[0], accountId: 'nope-nope-1' }] } }),
  };
  for (const [label, text] of Object.entries(variants)) assert.throws(() => parseBackup(text), Error, label);
});

// =====================================================================
// 四、1.2.1／1.2.2 邊界（實際 IndexedDB）
// =====================================================================
/** 對全新安裝的實際資料庫套用異常，並重新開啟資料庫讀回 */
async function freshWithAnomaly(apply, { reopen = true } = {}) {
  const db = newDb();
  const first = await Repo.open(db.name, db.idb);
  await apply(first);
  if (!reopen) { await first.load(); return first; } // 同一個工作階段：從資料庫重新載入快取，不重新開啟
  first.store.close();
  return Repo.open(db.name, db.idb);
}
const NO_REOPEN = new Set(['預設分類全部消失']); // 重新開啟時 ensureSeedCategories 會補回預設分類（見下方專門測試）
const putCat = (r, value) => r.store.write([{ store: 'categories', op: 'put', value }]);
const anomalies = {
  '預設分類缺少 key': (r) => { const c = { ...r.data.categories.find((x) => x.key === 'food') }; delete c.key; return putCat(r, c); },
  '預設分類空 key': (r) => putCat(r, { ...r.data.categories.find((x) => x.key === 'food'), key: '' }),
  '預設分類未知 key': (r) => putCat(r, { ...r.data.categories.find((x) => x.key === 'food'), key: 'mystery' }),
  '預設分類部分消失': (r) => r.store.write([{ store: 'categories', op: 'delete', key: r.data.categories.find((x) => x.key === 'tax').id }]),
  '預設分類全部消失': (r) => r.store.write([{ store: 'categories', op: 'clear' }]),
  '只剩自訂分類': (r) => r.store.write([{ store: 'categories', op: 'clear' }, { store: 'categories', op: 'put', value: { id: uuid(), name: '自訂', kind: 'expense', budgetGroup: 'living', order: 0 } }]),
  '預設分類被修改': (r) => putCat(r, { ...r.data.categories.find((x) => x.key === 'food'), name: '吃飯' }),
  '預設分類 key 重複': (r) => putCat(r, { ...r.data.categories.find((x) => x.key === 'food'), id: uuid() }),
};

test('1D 邊界：全新安裝的全部預設分類（37 項，實際資料庫，重新開啟後）不觸發備份', async () => {
  const repo = await freshWithAnomaly(async () => {});
  assert.equal(DEFAULT_CATEGORIES.length, 37, '預設分類實際為 37 項（收入 8、支出 20、資金往來 4、系統 5）');
  assert.equal(repo.categories.length, DEFAULT_CATEGORIES.length);
  assert.equal(new Set(repo.categories.map((c) => c.key)).size, DEFAULT_CATEGORIES.length);
  assert.equal(hasUserData(repo), false);
  assert.equal(backupReminder(repo), null);
});

for (const [label, apply] of Object.entries(anomalies)) {
  test(`1D 邊界（實際資料庫）：${label} → 判斷有資料、提醒觸發；備份取消或失敗時記憶體與資料庫都不變；備份成功才還原`, async () => {
    const parsed = await otherDeviceBackup();
    const repo = await freshWithAnomaly(apply, { reopen: !NO_REOPEN.has(label) });
    assert.equal(hasUserData(repo), true);
    assert.notEqual(backupReminder(repo), null, '備份提醒與還原判斷一致');
    for (const fail of [async () => false, async () => { throw new Error('寫入失敗'); }]) {
      const mem = JSON.stringify(repo.data), disk = await dbDump(repo);
      await assert.rejects(restoreWithSafetyBackup({ repo, parsed, saveBackup: fail }), SafetyBackupError);
      assert.equal(JSON.stringify(repo.data), mem, '記憶體不變');
      assert.equal(await dbDump(repo), disk, 'IndexedDB 不變');
    }
    const order = [];
    let safety = null;
    await restoreWithSafetyBackup({ repo, parsed, saveBackup: async (name, text) => { order.push('backup'); safety = parseBackup(text); return true; } });
    order.push('restored');
    assert.deepEqual(order, ['backup', 'restored']);
    assert.ok(safety, '自動備份是有效的備份檔');
    assert.ok(repo.transactions.some((t) => t.note === '另一台'));
  });
}

test('1D 邊界（實際資料庫）：預設分類全部消失後重新開啟，會自動補回完整預設分類（真正沒有使用者資料）', async () => {
  const repo = await freshWithAnomaly((r) => r.store.write([{ store: 'categories', op: 'clear' }]));
  assert.equal(repo.categories.length, DEFAULT_CATEGORIES.length, 'ensureSeedCategories 補回');
  assert.equal(hasUserData(repo), false, '沒有任何使用者資料可保護，判斷為全新安裝是正確的');
  const withData = await freshWithAnomaly(async (r) => {
    await r.completeSetup(r.defaultSetupEntries());
    await r.store.write([{ store: 'categories', op: 'clear' }]);
  });
  assert.equal(hasUserData(withData), true, '若還有其他資料（帳戶），仍判斷為有資料');
});

test('1D 邊界（實際資料庫）：全部預設分類（37 項）各自重複一次，全部判斷為有資料', async () => {
  for (const d of DEFAULT_CATEGORIES) {
    const repo = await freshWithAnomaly((r) => putCat(r, { ...r.data.categories.find((x) => x.key === d.key), id: uuid() }));
    assert.equal(repo.categories.length, DEFAULT_CATEGORIES.length + 1, d.key);
    assert.equal(hasUserData(repo), true, `${d.key} 重複`);
  }
});

test('1D 邊界（實際 Repo）：六種必要欄位為 undefined、null、非陣列或讀取失敗，都採保守判斷', async () => {
  for (const field of ['accounts', 'transactions', 'goals', 'budgets', 'categories']) {
    for (const bad of [undefined, null, 'x', () => { throw new Error('讀取失敗'); }]) {
      const repo = await open();
      Object.defineProperty(repo, field, { configurable: true, get: typeof bad === 'function' ? bad : () => bad });
      assert.equal(hasUserData(repo), true, `${field}`);
      assert.notEqual(backupReminder(repo), null);
    }
  }
  for (const bad of [undefined, null, {}]) {
    const repo = await open();
    repo.data.settings = bad;
    assert.equal(hasUserData(repo), true, `settings ${bad}`);
  }
});

// =====================================================================
// 五、跨功能整合情境
// =====================================================================
test('1D 情境 A：日常使用 → 關閉並重新開啟 → 所有資料與統計一致', async () => {
  const db = newDb();
  const repo = await setupRepo(db);
  const wallet = await repo.saveAccount({ name: '零用錢包', type: 'cash', initialBalance: 2000 });
  await repo.addTransaction({ date: '2026-12-01', type: 'income', amount: 45000, accountId: A(repo, '台新 Richart'), categoryId: C(repo, 'salary'), note: '薪水' });
  await repo.addTransaction({ date: '2026-12-02', type: 'expense', amount: 320, accountId: wallet.id, categoryId: C(repo, 'food'), note: '午餐' });
  await repo.addTransaction({ date: '2026-12-03', type: 'transfer', amount: 5000, accountId: A(repo, '台新 Richart'), toAccountId: wallet.id });
  await repo.saveCategory({ id: C(repo, 'food'), name: '餐飲外食', kind: 'expense', budgetGroup: 'living' });
  await repo.setBudget('living', 15000, '2026-12');
  const g = await repo.saveGoal({ name: '緊急預備金', type: 'emergency', targetAmount: 120000, currentAmount: 0, monthlyContribution: 10000 });
  await repo.addGoalEntry(g.id, 10000, '2026-12-05');
  const expect = {
    totals: computeTotals(repo.accounts, repo.transactions, repo.goals),
    sum: monthlySummary(repo.transactions, repo.categoriesById, '2026-12'),
    use: usage(repo, '2026-12'),
    snap: sortedSnapshot(repo),
  };
  assert.deepEqual([expect.totals.totalFunds, expect.totals.reserved, expect.totals.free], [104680, 10000, 94680]);
  assert.deepEqual([expect.sum.income, expect.sum.expense], [45000, 320]);
  assert.deepEqual([expect.use.living.used, expect.use.saving.used], [320, 10000]);
  repo.store.close();
  const again = await Repo.open(db.name, db.idb);
  assert.deepEqual(sortedSnapshot(again), expect.snap, '重新開啟後資料逐筆相同');
  assert.deepEqual(computeTotals(again.accounts, again.transactions, again.goals).free, expect.totals.free);
  assert.deepEqual(monthlySummary(again.transactions, again.categoriesById, '2026-12').byOwnership, expect.sum.byOwnership);
  assert.equal(again.categoriesById.get(again.transactions.find((t) => t.note === '午餐').categoryId).name, '餐飲外食');
});

test('1D 情境 B：不同月份交易與預算；修改歷史月份不覆蓋其他月份', async () => {
  const repo = await setupRepo();
  const post = A(repo, '郵局');
  const months = ['2026-09', '2026-10', '2026-11', '2026-12'];
  for (const [i, m] of months.entries()) {
    await repo.setBudget('living', (i + 1) * 1000, m);
    await repo.addTransaction({ date: `${m}-15`, type: 'expense', amount: (i + 1) * 100, accountId: post, categoryId: C(repo, 'food'), note: m });
  }
  const snapshotOf = () => months.map((m) => [m, usage(repo, m).living.budget, usage(repo, m).living.used]);
  const before = snapshotOf();
  assert.deepEqual(before, [['2026-09', 1000, 100], ['2026-10', 2000, 200], ['2026-11', 3000, 300], ['2026-12', 4000, 400]]);
  await repo.setBudget('living', 9999, '2026-10');
  const tx10 = repo.transactions.find((t) => t.note === '2026-10');
  await repo.updateTransaction(tx10.id, { amount: 250 });
  const after = snapshotOf();
  assert.deepEqual(after, [['2026-09', 1000, 100], ['2026-10', 9999, 250], ['2026-11', 3000, 300], ['2026-12', 4000, 400]]);
  assert.equal(resolveBudgets(repo.budgets, '2027-01').living.amount, 4000, '之後月份沿用 12 月');
  assert.equal(resolveBudgets(repo.budgets, '2026-08').living.hasBudget, false, '更早月份不沿用之後的設定');
});

test('1D 情境 C：多種資料備份 → 全新環境還原 → 金額、ID、日期、關聯逐筆完全一致', async () => {
  const repo = await setupRepo();
  const card = await repo.saveAccount({ name: '信用卡', type: 'credit', initialBalance: 0 });
  const inv = await repo.saveAccount({ name: '證券', type: 'investment', initialBalance: 0 });
  const pet = await repo.saveCategory({ name: '寵物', kind: 'expense', budgetGroup: 'living' });
  await repo.addTransaction({ date: '2026-11-03', type: 'credit_spend', amount: 1999, accountId: card.id, categoryId: pet.id, ownership: 'family', note: '飼料' });
  await repo.addTransaction({ date: '2026-11-04', type: 'credit_refund', amount: 199, accountId: card.id, categoryId: pet.id, ownership: 'family' });
  await repo.addTransaction({ date: '2026-11-25', type: 'credit_payment', amount: 1800, accountId: A(repo, '台新 Richart'), toAccountId: card.id });
  await repo.addTransaction({ date: '2026-12-01', type: 'transfer', amount: 10000, accountId: A(repo, '台新 Richart'), toAccountId: inv.id });
  await repo.reconcileBalance(A(repo, '郵局'), 7777, '2026-12-02');
  await repo.setBudget('family', 5000, '2026-11');
  await repo.setBudget('ciao', 3000, '2026-12');
  const g = await repo.saveGoal({ name: '旅行', type: 'saving', targetAmount: 50000, currentAmount: 1000, monthlyContribution: 2000 });
  await repo.addGoalEntry(g.id, 2000, '2026-11-30', '十一月');
  await repo.addGoalEntry(g.id, -500, '2026-12-03', '訂房');
  await repo.setSetting('lastBackupAt', '2026-11-01T00:00:00.000Z');
  const original = sortedSnapshot(repo);
  const text = JSON.stringify(createBackup(repo.snapshot()));
  const target = await open();
  assert.equal(hasUserData(target), false, '全新環境');
  let backedUp = false;
  await restoreWithSafetyBackup({ repo: target, parsed: parseBackup(text), saveBackup: async () => { backedUp = true; return true; } });
  assert.equal(backedUp, false, '全新環境不產生多餘備份');
  const restored = sortedSnapshot(target);
  const { settings: s1, ...o } = original;
  const { settings: s2, ...r } = restored;
  assert.deepEqual(r, o, '帳戶、交易、分類、預算、目標逐筆完全相同（含 ID、金額、日期、關聯）');
  assert.deepEqual(s2.filter((x) => x.key !== 'lastBackupAt'), s1.filter((x) => x.key !== 'lastBackupAt'), '設定相同');
  assert.ok(s2.find((x) => x.key === 'lastBackupAt').value >= s1.find((x) => x.key === 'lastBackupAt').value, '上次備份時間更新為該備份檔時間');
  assert.deepEqual([...target.balances()].sort(), [...repo.balances()].sort(), '所有帳戶餘額相同');
  assert.deepEqual(computeTotals(target.accounts, target.transactions, target.goals).free, computeTotals(repo.accounts, repo.transactions, repo.goals).free);
  for (const m of ['2026-11', '2026-12']) assert.deepEqual(usage(target, m), usage(repo, m), `${m} 預算使用量相同`);
});

test('1D 情境 D：異常資料保護 → 還原嘗試 → 取消與失敗時資料不遺失；有效備份後才覆蓋', async () => {
  const parsed = await otherDeviceBackup();
  const repo = await freshWithAnomaly(async (r) => {
    await anomalies['預設分類 key 重複'](r);
    await anomalies['預設分類缺少 key'](r);
  });
  const e = repo.defaultSetupEntries(); e[0].initialBalance = 123;
  await repo.completeSetup(e);
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 99, accountId: repo.accounts[0].id, categoryId: C(repo, 'transport'), note: '原資料' });
  const mem = JSON.stringify(repo.data), disk = await dbDump(repo);
  await assert.rejects(restoreWithSafetyBackup({ repo, parsed, saveBackup: async () => false }), SafetyBackupError);
  await assert.rejects(restoreWithSafetyBackup({ repo, parsed, saveBackup: async () => { throw new Error('失敗'); } }), SafetyBackupError);
  assert.equal(JSON.stringify(repo.data), mem);
  assert.equal(await dbDump(repo), disk);
  Object.defineProperty(repo, 'goals', { configurable: true, get: () => undefined });
  assert.equal(hasUserData(repo), true, '欄位異常時也必須先備份');
  delete repo.goals;
  let saved = null;
  await restoreWithSafetyBackup({ repo, parsed, saveBackup: async (_, t) => { saved = parseBackup(t); return true; } });
  assert.ok(saved.data.transactions.some((t) => t.note === '原資料'), '被覆蓋前，原資料已完整備份');
  assert.equal(saved.data.categories.length, DEFAULT_CATEGORIES.length + 1, '異常的分類（含重複與缺少 key）也原樣備份');
  assert.equal(saved.data.categories.filter((c) => !c.key).length, 1);
});
