// MoA v1.2.1：hasUserData() 邊界問題測試
// 問題一：缺少（undefined）、不是陣列或無法讀取的資料欄位，一律視為已有資料
// 問題二：預設分類缺少 key、使用未知 key、部分或全部消失，一律視為已有資料
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { Repo } from '../../src/db/repo.js';
import { DEFAULT_CATEGORIES } from '../../src/core/constants.js';
import { createBackup, parseBackup } from '../../src/io/backup.js';
import { hasUserData, restoreWithSafetyBackup, SafetyBackupError } from '../../src/io/restore.js';
import { backupReminder } from '../../src/ui/notices.js';

let n = 0;
const freshRepo = () => Repo.open(`v121-${++n}`, new IDBFactory());

/** 從實際全新安裝的 Repo 取出與 hasUserData() 讀取方式相同的資料 */
async function freshShape() {
  const r = await freshRepo();
  return {
    accounts: r.accounts, transactions: r.transactions, goals: r.goals, budgets: r.budgets,
    categories: r.categories, data: { settings: r.data.settings }, setting: (k) => r.setting(k),
  };
}

/** 讓實際 Repo 的某個欄位變成指定狀態（模擬資料結構異常） */
function shadow(repo, field, value) {
  Object.defineProperty(repo, field, { configurable: true, get: () => (typeof value === 'function' ? value() : value) });
}

/** 直接寫入 IndexedDB 造成分類資料異常（繞過 Repo 的正常操作限制，模擬損壞或外部修改的資料） */
async function corruptCategory(repo, key, patch) {
  const c = repo.data.categories.find((x) => x.key === key);
  const next = { ...c, ...patch };
  if ('key' in patch && patch.key === undefined) delete next.key;
  await repo.commit([{ store: 'categories', op: 'put', value: next }]);
}

async function otherDeviceBackup() {
  const r = await freshRepo();
  const e = r.defaultSetupEntries(); e[2].initialBalance = 4321;
  await r.completeSetup(e);
  return parseBackup(JSON.stringify(createBackup(r.snapshot(), new Date('2026-12-01T00:00:00Z'))));
}

// ---------------------------------------------------------------------
// 7. 正常全新安裝（先確認基準，避免誤判）
// ---------------------------------------------------------------------
test('7. 正常全新安裝：不算有資料、不觸發備份提醒、還原時不產生多餘備份', async () => {
  const repo = await freshRepo();
  assert.equal(repo.categories.length, DEFAULT_CATEGORIES.length, '全新安裝有完整的 39 個預設分類');
  assert.ok(repo.categories.every((c) => c.builtin === true && typeof c.key === 'string'));
  assert.equal(hasUserData(repo), false);
  assert.equal(backupReminder(repo), null);
  assert.equal(hasUserData(await freshShape()), false, '與實際 Repo 相同的資料形狀');
  let called = false;
  await restoreWithSafetyBackup({ repo, parsed: await otherDeviceBackup(), saveBackup: async () => { called = true; return true; } });
  assert.equal(called, false);
});

test('7. 全新安裝重新開啟後仍判斷為沒有資料；只有 App 內部設定也一樣', async () => {
  const idb = new IDBFactory();
  const a = await Repo.open('reopen', idb);
  await a.setSetting('a2hsDismissed', true);
  await a.setSetting('lastBackupAt', '2026-12-01T00:00:00.000Z');
  a.store.close();
  const b = await Repo.open('reopen', idb);
  assert.equal(hasUserData(b), false);
});

// ---------------------------------------------------------------------
// 1、2. 欄位為 undefined（以及其他無法確認的狀態）
// ---------------------------------------------------------------------
test('1. transactions 欄位為 undefined → 視為已有資料', async () => {
  const s = await freshShape();
  assert.equal(hasUserData({ ...s, transactions: undefined }), true);
  const { transactions, ...missing } = s;
  assert.equal(hasUserData(missing), true, '欄位完全不存在');
  const repo = await freshRepo();
  shadow(repo, 'transactions', undefined);
  assert.equal(hasUserData(repo), true, '實際 Repo 的欄位變成 undefined');
  assert.notEqual(backupReminder(repo), null, '備份提醒同樣觸發');
});

test('2. settings 欄位為 undefined → 視為已有資料', async () => {
  const s = await freshShape();
  assert.equal(hasUserData({ ...s, data: { settings: undefined } }), true, 'data.settings 為 undefined');
  const { data, ...noData } = s;
  assert.equal(hasUserData(noData), true, '沒有 data，也沒有 settings');
  assert.equal(hasUserData({ ...noData, settings: [] }), false, '提供頂層 settings 陣列時可正常判斷');
  assert.equal(hasUserData({ ...noData, data: undefined, settings: undefined }), true);
  const repo = await freshRepo();
  repo.data.settings = undefined;
  assert.equal(hasUserData(repo), true, '實際 Repo 的 settings 變成 undefined');
});

test('1、2. 六種欄位任一為 undefined、null、非陣列或讀取錯誤 → 一律視為已有資料', async () => {
  const s = await freshShape();
  for (const field of ['accounts', 'transactions', 'goals', 'budgets', 'categories']) {
    for (const bad of [undefined, null, {}, 'x', 0]) {
      assert.equal(hasUserData({ ...s, [field]: bad }), true, `${field} = ${JSON.stringify(bad)}`);
    }
    assert.equal(hasUserData({ ...s, get [field]() { throw new Error('讀取失敗'); } }), true, `${field} 讀取錯誤`);
  }
  for (const bad of [undefined, null, {}, 'x']) {
    assert.equal(hasUserData({ ...s, data: { settings: bad } }), true, `settings = ${JSON.stringify(bad)}`);
  }
  assert.equal(hasUserData(undefined), true, '整個資料來源不存在');
  assert.equal(hasUserData(null), true);
});

// ---------------------------------------------------------------------
// 3、4. builtin 分類缺少 key 或使用未知 key
// ---------------------------------------------------------------------
test('3. builtin 分類缺少 key → 視為資料異常（已有資料）', async () => {
  const repo = await freshRepo();
  await corruptCategory(repo, 'food', { key: undefined });
  assert.equal(repo.data.categories.find((c) => c.name === '餐飲').key, undefined);
  assert.equal(hasUserData(repo), true);
  assert.notEqual(backupReminder(repo), null);
  const s = await freshShape();
  assert.equal(hasUserData({ ...s, categories: [...s.categories, { id: 'x', builtin: true, name: '餐飲', kind: 'expense' }] }), true, '多一個沒有 key 的預設分類');
  assert.equal(hasUserData({ ...s, categories: s.categories.map((c, i) => (i === 0 ? { ...c, key: '' } : c)) }), true, 'key 為空字串');
});

test('4. builtin 分類使用未知 key → 視為資料異常（已有資料）', async () => {
  const repo = await freshRepo();
  await corruptCategory(repo, 'food', { key: 'mystery_key' });
  assert.equal(hasUserData(repo), true);
  const s = await freshShape();
  assert.equal(hasUserData({ ...s, categories: [...s.categories, { id: 'y', builtin: true, key: 'unknown', name: '未知', kind: 'expense' }] }), true);
});

// ---------------------------------------------------------------------
// 5、6. 預設分類全部或部分消失
// ---------------------------------------------------------------------
test('5. 所有預設分類消失 → 視為已有資料', async () => {
  const repo = await freshRepo();
  await repo.commit([{ store: 'categories', op: 'clear' }]);
  assert.equal(repo.categories.length, 0);
  assert.equal(hasUserData(repo), true);
  assert.notEqual(backupReminder(repo), null);
  const s = await freshShape();
  assert.equal(hasUserData({ ...s, categories: [] }), true);
  assert.equal(hasUserData({ ...s, categories: [{ id: 'c1', name: '自訂', kind: 'expense' }] }), true, '只剩自訂分類');
});

test('6. 部分預設分類消失 → 視為已有資料', async () => {
  const a = await freshRepo();
  await a.deleteCategory(a.categoryByKey('fun').id); // 一般操作刪除一項
  assert.equal(hasUserData(a), true);
  const b = await freshRepo();
  await b.commit([{ store: 'categories', op: 'delete', key: b.categoryByKey('sys_transfer').id }]); // 系統分類被移除
  assert.equal(hasUserData(b), true);
  const s = await freshShape();
  for (const d of DEFAULT_CATEGORIES) {
    assert.equal(hasUserData({ ...s, categories: s.categories.filter((c) => c.key !== d.key) }), true, `缺少「${d.name}」`);
  }
});

// ---------------------------------------------------------------------
// 8. 上述異常狀態下，還原前都必須先備份
// ---------------------------------------------------------------------
const anomalies = {
  'transactions 為 undefined': (r) => shadow(r, 'transactions', undefined),
  'categories 讀取錯誤': (r) => shadow(r, 'categories', () => { throw new Error('讀取失敗'); }),
  'builtin 分類缺少 key': (r) => corruptCategory(r, 'food', { key: undefined }),
  'builtin 分類使用未知 key': (r) => corruptCategory(r, 'food', { key: 'mystery_key' }),
  '所有預設分類消失': (r) => r.commit([{ store: 'categories', op: 'clear' }]),
  '部分預設分類消失': (r) => r.deleteCategory(r.categoryByKey('fun').id),
};

for (const [label, apply] of Object.entries(anomalies)) {
  test(`8. ${label}：還原前先自動備份，備份成功才還原`, async () => {
    const repo = await freshRepo();
    await apply(repo);
    const order = [];
    let backupText = null;
    const origReplace = repo.replaceAll.bind(repo);
    repo.replaceAll = async (d) => { order.push('restore'); return origReplace(d); };
    await restoreWithSafetyBackup({
      repo, parsed: await otherDeviceBackup(),
      saveBackup: async (name, text) => { order.push('backup'); backupText = text; assert.match(name, /^moa-backup-/); return true; },
    });
    assert.deepEqual(order, ['backup', 'restore']);
    assert.equal(JSON.parse(backupText).format, 'moa-backup', '自動備份內容完整可讀');
    assert.equal(repo.data.accounts.find((a) => a.name === '郵局').initialBalance, 4321, '還原成功');
  });

  test(`8. ${label}：自動備份失敗時不還原，原資料不變`, async () => {
    const repo = await freshRepo();
    await apply(repo);
    const before = JSON.stringify(repo.data);
    let restored = false;
    repo.replaceAll = async () => { restored = true; };
    await assert.rejects(restoreWithSafetyBackup({ repo, parsed: await otherDeviceBackup(), saveBackup: async () => false }), SafetyBackupError);
    assert.equal(restored, false);
    assert.equal(JSON.stringify(repo.data), before);
  });
}

test('8. settings 為 undefined：無法產生完整的自動備份 → 取消還原，原資料不變', async () => {
  // 這個狀態連目前資料都無法完整備份。依「備份失敗必須中止」的規則，不進行還原，
  // 而不是產生缺少設定資料的備份後繼續覆蓋。
  const repo = await freshRepo();
  repo.data.settings = undefined;
  assert.equal(hasUserData(repo), true, '判斷為已有資料，必須先備份');
  const before = JSON.stringify(repo.data);
  let saveCalled = false, restored = false;
  repo.replaceAll = async () => { restored = true; };
  await assert.rejects(
    restoreWithSafetyBackup({ repo, parsed: await otherDeviceBackup(), saveBackup: async () => { saveCalled = true; return true; } }),
    (e) => e instanceof SafetyBackupError && /已取消還原/.test(e.message),
  );
  assert.equal(saveCalled, false, '不完整的備份不會被下載');
  assert.equal(restored, false, '沒有執行還原');
  assert.equal(JSON.stringify(repo.data), before, '原資料完全不變');
});

// ---------------------------------------------------------------------
// 共用與一致性
// ---------------------------------------------------------------------
test('備份提醒與還原判斷共用同一個函式，各種狀態結論一致', async () => {
  const s = await freshShape();
  const cases = [
    s,
    { ...s, transactions: undefined },
    { ...s, data: { settings: undefined } },
    { ...s, categories: [] },
    { ...s, categories: s.categories.slice(1) },
    { ...s, categories: s.categories.map((c, i) => (i === 3 ? { ...c, key: undefined } : c)) },
    { ...s, categories: s.categories.map((c, i) => (i === 3 ? { ...c, key: 'zzz' } : c)) },
    { ...s, accounts: [{ id: 'a', initialBalance: 0 }] },
  ];
  cases.forEach((c, i) => assert.equal(backupReminder(c) !== null, hasUserData(c), `狀態 ${i + 1}`));
  assert.deepEqual(cases.map((c) => hasUserData(c)), [false, true, true, true, true, true, true, true]);
});
