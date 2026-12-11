// MoA v1.2.2：預設分類重複 key 邊界測試
// 39 個預設分類都存在，但其中某個被複製一份（ID 不同、key 相同）時，必須視為已有資料。
// 異常資料直接寫入實際 IndexedDB（fake-indexeddb），並重新開啟資料庫確認是從資料庫讀出。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { Repo } from '../../src/db/repo.js';
import { DEFAULT_CATEGORIES } from '../../src/core/constants.js';
import { uuid } from '../../src/core/util.js';
import { createBackup, parseBackup } from '../../src/io/backup.js';
import { hasUserData, restoreWithSafetyBackup, SafetyBackupError } from '../../src/io/restore.js';
import { backupReminder } from '../../src/ui/notices.js';

let n = 0;

/** 全新安裝後，把某個預設分類複製一份（新 ID、相同 key 與內容）寫入 IndexedDB，再重新開啟資料庫 */
async function repoWithDuplicate(key = 'food') {
  const idb = new IDBFactory();
  const name = `v122-${++n}`;
  const first = await Repo.open(name, idb);
  const original = first.data.categories.find((c) => c.key === key);
  await first.store.write([{ store: 'categories', op: 'put', value: { ...original, id: uuid() } }]);
  first.store.close();
  return Repo.open(name, idb);
}

async function otherDeviceBackup() {
  const r = await Repo.open(`v122-other-${++n}`, new IDBFactory());
  const e = r.defaultSetupEntries(); e[2].initialBalance = 2468;
  await r.completeSetup(e);
  return parseBackup(JSON.stringify(createBackup(r.snapshot(), new Date('2026-12-01T00:00:00Z'))));
}

test('1. 正常全新安裝：39 個預設分類、key 全部唯一 → 沒有資料', async () => {
  const idb = new IDBFactory();
  const repo = await Repo.open(`v122-fresh-${++n}`, idb);
  const keys = repo.categories.map((c) => c.key);
  assert.equal(keys.length, DEFAULT_CATEGORIES.length);
  assert.equal(new Set(keys).size, keys.length, 'key 全部唯一');
  assert.equal(hasUserData(repo), false);
  assert.equal(backupReminder(repo), null);
  let called = false;
  await restoreWithSafetyBackup({ repo, parsed: await otherDeviceBackup(), saveBackup: async () => { called = true; return true; } });
  assert.equal(called, false, '真正全新安裝不會產生多餘備份');
});

test('2. 39 個預設分類全部存在，另外複製一項（ID 不同、key 相同）→ 已有資料', async () => {
  const repo = await repoWithDuplicate('food');
  const foods = repo.data.categories.filter((c) => c.key === 'food');
  assert.equal(foods.length, 2, '重新開啟後，資料庫中確實有兩筆 food');
  assert.notEqual(foods[0].id, foods[1].id, 'ID 不同');
  assert.deepEqual({ ...foods[0], id: 0 }, { ...foods[1], id: 0 }, '除了 ID 以外內容完全相同');
  assert.equal(repo.categories.length, DEFAULT_CATEGORIES.length + 1);
  assert.equal(new Set(repo.categories.map((c) => c.key)).size, DEFAULT_CATEGORIES.length, 'Set 仍只有 39 個 key（原本漏判的原因）');
  assert.equal(hasUserData(repo), true);
});

test('2. 任何一個預設分類重複都會被判斷出來（含系統分類與第一、最後一項）', async () => {
  for (const key of ['salary', 'sys_transfer', 'sys_adjust', 'friend_repay', 'insurance']) {
    const repo = await repoWithDuplicate(key);
    assert.equal(hasUserData(repo), true, `${key} 重複`);
  }
  const fresh = await Repo.open(`v122-loop-${++n}`, new IDBFactory());
  const base = { accounts: [], transactions: [], goals: [], budgets: [], data: { settings: [] } };
  for (const c of fresh.categories) {
    assert.equal(hasUserData({ ...base, categories: [...fresh.categories, { ...c, id: `dup-${c.key}` }] }), true, `${c.key} 重複（39 項逐一）`);
  }
});

test('3. 重複 key 的異常狀態下，備份提醒會觸發', async () => {
  const repo = await repoWithDuplicate('food');
  assert.deepEqual(backupReminder(repo), { never: true, days: null });
  await repo.setSetting('lastBackupAt', new Date(Date.now() - 40 * 86400000).toISOString());
  assert.equal(backupReminder(repo).days, 40, '超過 30 天也提醒');
});

test('4. 重複 key 的異常狀態下，還原前先自動備份，備份成功才還原', async () => {
  const repo = await repoWithDuplicate('food');
  const order = [];
  let text = null;
  const orig = repo.replaceAll.bind(repo);
  repo.replaceAll = async (d) => { order.push('restore'); return orig(d); };
  await restoreWithSafetyBackup({
    repo, parsed: await otherDeviceBackup(),
    saveBackup: async (name, t) => { order.push('backup'); text = t; assert.match(name, /^moa-backup-/); return true; },
  });
  assert.deepEqual(order, ['backup', 'restore']);
  const safety = JSON.parse(text);
  assert.equal(safety.data.categories.filter((c) => c.key === 'food').length, 2, '自動備份完整保存了重複的分類');
  assert.equal(repo.data.accounts.find((a) => a.name === '郵局').initialBalance, 2468, '還原成功');
});

for (const [label, saveBackup] of [
  ['使用者取消（回傳 false）', async () => false],
  ['下載發生錯誤（丟出例外）', async () => { throw new Error('寫入失敗'); }],
]) {
  test(`4. 重複 key 的異常狀態下，備份失敗則取消還原、原資料不變：${label}`, async () => {
    const repo = await repoWithDuplicate('food');
    const before = JSON.stringify(repo.data);
    let restored = false;
    repo.replaceAll = async () => { restored = true; };
    await assert.rejects(restoreWithSafetyBackup({ repo, parsed: await otherDeviceBackup(), saveBackup }), SafetyBackupError);
    assert.equal(restored, false);
    assert.equal(JSON.stringify(repo.data), before);
    const all = await repo.store.getAll('categories');
    assert.equal(all.filter((c) => c.key === 'food').length, 2, 'IndexedDB 中的資料也沒有變動');
  });
}
