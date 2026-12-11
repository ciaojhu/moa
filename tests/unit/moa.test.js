// Phase 1B 新增測試：品牌更名、資料安全修正
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDBFactory } from 'fake-indexeddb';
import { Repo } from '../../src/db/repo.js';
import { DB_NAME, DB_VERSION, BACKUP_FORMAT, APP_VERSION, BRAND, DEFAULT_CATEGORIES } from '../../src/core/constants.js';

// v1.2.1：與實際全新安裝相同的預設分類（Repo.ensureSeedCategories 建立：全部 39 項、帶 key、builtin: true）
const FRESH_CATEGORIES = DEFAULT_CATEGORIES.map((c, i) => ({ id: `cat-${c.key}`, ...c, order: i, builtin: true }));
import { createBackup, parseBackup, backupFileName } from '../../src/io/backup.js';
import { restoreWithSafetyBackup, SafetyBackupError, hasUserData } from '../../src/io/restore.js';
import { backupReminder, isIOSBrowserTab } from '../../src/ui/notices.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'screenshots'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

// ---------- 品牌更名 ----------
test('專案內不再出現舊品牌識別（不分大小寫）', () => {
  // 以拼接方式組出舊字串，避免本測試檔自己被搜尋到
  const pattern = new RegExp(['qian', 'liu'].join('') + '|' + ['錢', '流'].join(''), 'i');
  const hits = [];
  for (const f of walk(root)) {
    if (/\.(png|zip)$/.test(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    text.split('\n').forEach((line, i) => { if (pattern.test(line)) hits.push(`${path.relative(root, f)}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});

test('IndexedDB 名稱為 moa，備份格式為 moa-backup', () => {
  assert.equal(DB_NAME, 'moa');
  assert.equal(BACKUP_FORMAT, 'moa-backup');
  assert.match(backupFileName(new Date(2026, 11, 6, 23, 5)), /^moa-backup-20261206-2305\.json$/);
  assert.equal(createBackup({ accounts: [], transactions: [], categories: [], budgets: [], goals: [], settings: [] }).format, 'moa-backup');
});

test('不是 moa-backup 格式的檔案會被拒絕', () => {
  const empty = { accounts: [], transactions: [], categories: [], budgets: [], goals: [], settings: [] };
  assert.throws(() => parseBackup(JSON.stringify({ format: 'other-backup', version: 1, data: empty })), /不是 MoA 的備份檔/);
});

test('實際以 moa 名稱建立資料庫', async () => {
  const idb = new IDBFactory();
  const repo = await Repo.open(undefined, idb);
  const dbs = await idb.databases();
  assert.deepEqual(dbs.map((d) => d.name), ['moa']);
  repo.store.close();
});

test('網頁標題、Manifest 與品牌常數', () => {
  const html = read('index.html');
  assert.match(html, /<title>MoA 모아｜金流管理與理財規劃<\/title>/);
  assert.match(html, /apple-mobile-web-app-title" content="MoA"/);
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.short_name, 'MoA');
  assert.match(m.name, /^MoA 모아/);
  assert.equal(m.display, 'standalone');
  for (const icon of m.icons) assert.ok(fs.existsSync(path.join(root, icon.src)), icon.src);
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  assert.deepEqual(BRAND, { name: 'MoA', nameKo: '모아', full: 'MoA 모아', tagline: '金流管理與理財規劃' });
});

// ---------- Service Worker ----------
test('Service Worker 版本與 App 版本一致，快取名稱使用 moa- 前綴', () => {
  const sw = read('sw.js');
  assert.equal(sw.match(/const VERSION = '([^']+)'/)[1], APP_VERSION);
  assert.match(sw, /const CACHE_PREFIX = 'moa-'/);
  assert.equal(JSON.parse(read('package.json')).version, APP_VERSION);
});

test('Service Worker 快取清單涵蓋所有程式與圖示，且每個檔案都存在', () => {
  const sw = read('sw.js');
  const assets = [...sw.match(/const ASSETS = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const needed = walk(path.join(root, 'src')).concat(walk(path.join(root, 'icons')))
    .map((f) => './' + path.relative(root, f).split(path.sep).join('/'));
  for (const f of needed) assert.ok(assets.includes(f), `缺少快取：${f}`);
  for (const a of assets.filter((x) => x !== './')) assert.ok(fs.existsSync(path.join(root, a)), `清單中的檔案不存在：${a}`);
});

test('Service Worker 不會在背景把新檔案寫回目前版本快取（避免新舊混用）', () => {
  const sw = read('sw.js');
  assert.ok(!/cache\.put\(/.test(sw), '不可使用 cache.put 做背景更新');
  assert.match(sw, /cache: 'reload'/);
  assert.match(sw, /SKIP_WAITING/);
});

// ---------- R3：還原前自動備份 ----------
async function setupRepo() {
  const repo = await Repo.open(`r${Math.random()}`, new IDBFactory());
  const e = repo.defaultSetupEntries(); e[0].initialBalance = 1000;
  await repo.completeSetup(e);
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 100, accountId: repo.accounts[0].id, categoryId: repo.categoryByKey('food').id });
  return repo;
}
async function otherBackup() {
  const r = await Repo.open(`o${Math.random()}`, new IDBFactory());
  const e = r.defaultSetupEntries(); e[1].initialBalance = 5555;
  await r.completeSetup(e);
  return parseBackup(JSON.stringify(createBackup(r.snapshot(), new Date('2026-11-01T00:00:00Z'))));
}

test('還原前先下載目前資料的備份，成功後才還原', async () => {
  const repo = await setupRepo();
  const parsed = await otherBackup();
  const order = [];
  let savedText = null;
  const origReplace = repo.replaceAll.bind(repo);
  repo.replaceAll = async (d) => { order.push('replace'); return origReplace(d); };
  const r = await restoreWithSafetyBackup({ repo, parsed, saveBackup: async (name, text) => { order.push('backup'); savedText = text; assert.match(name, /^moa-backup-/); return true; } });
  assert.deepEqual(order, ['backup', 'replace']);
  const safety = parseBackup(savedText);
  assert.equal(safety.data.transactions.length, 1, '自動備份包含原本的交易');
  assert.equal(repo.transactions.length, 0, '已換成備份檔內容');
  assert.equal(repo.balances().get(repo.accounts[1].id), 5555);
  assert.equal(repo.setting('lastBackupAt'), '2026-11-01T00:00:00.000Z');
  assert.ok(r.safetyBackup.fileName.startsWith('moa-backup-'));
});

for (const [label, saveBackup] of [
  ['使用者取消（回傳 false）', async () => false],
  ['下載發生錯誤（丟出例外）', async () => { throw new Error('disk full'); }],
  ['沒有明確回報成功（回傳 undefined）', async () => undefined],
]) {
  test(`備份失敗時不還原、原資料不變：${label}`, async () => {
    const repo = await setupRepo();
    const before = JSON.stringify(repo.snapshot());
    let replaced = false;
    repo.replaceAll = async () => { replaced = true; };
    await assert.rejects(restoreWithSafetyBackup({ repo, parsed: await otherBackup(), saveBackup }), SafetyBackupError);
    assert.equal(replaced, false);
    assert.equal(JSON.stringify(repo.snapshot()), before);
  });
}

test('有零餘額或未設定餘額的帳戶，仍視為使用者資料', () => {
  const base = { transactions: [], goals: [], budgets: [], categories: [], data: { settings: [] } };
  assert.equal(hasUserData({ ...base, accounts: [{ initialBalance: 0, balanceSet: true }] }), true);
  assert.equal(hasUserData({ ...base, accounts: [{ initialBalance: 0, balanceSet: false }] }), true);
});

test('有預算但沒有交易，仍視為使用者資料', () => {
  assert.equal(hasUserData({ accounts: [], transactions: [], goals: [], budgets: [{ group: 'living', amount: 0 }], categories: [], data: { settings: [] } }), true);
});

test('有自訂分類但沒有帳戶，仍視為使用者資料', () => {
  assert.equal(hasUserData({ accounts: [], transactions: [], goals: [], budgets: [], categories: [{ id: 'custom', builtin: false }], data: { settings: [] } }), true);
});

test('只有系統預設分類與 App 內部設定時，不視為使用者資料', () => {
  assert.equal(hasUserData({ accounts: [], transactions: [], goals: [], budgets: [], categories: FRESH_CATEGORIES, data: { settings: [{ key: 'setupDone', value: false }, { key: 'lastBackupAt', value: null }, { key: 'a2hsDismissed', value: false }] } }), false);
});

test('未知的使用者設定也會觸發安全備份', () => {
  assert.equal(hasUserData({ accounts: [], transactions: [], goals: [], budgets: [], categories: [], data: { settings: [{ key: 'preferredCurrency', value: 'TWD' }] } }), true);
});

test('裝置上沒有任何資料時直接還原，不產生多餘備份', async () => {
  const repo = await Repo.open(`e${Math.random()}`, new IDBFactory());
  assert.equal(hasUserData(repo), false);
  let called = false;
  await restoreWithSafetyBackup({ repo, parsed: await otherBackup(), saveBackup: async () => { called = true; return true; } });
  assert.equal(called, false);
  assert.equal(repo.accounts.length, 7);
});

// ---------- onversionchange ----------
test('其他分頁升級資料庫時，本頁自動關閉連線、不會擋住升級', async () => {
  const idb = new IDBFactory();
  let notified = 0;
  const repo = await Repo.open('vc', idb, { onVersionChange: () => { notified++; } });
  const e = repo.defaultSetupEntries(); e[0].initialBalance = 1;
  await repo.completeSetup(e);
  const upgraded = await new Promise((resolve, reject) => {
    const req = idb.open('vc', DB_VERSION + 1);
    req.onblocked = () => reject(new Error('升級被擋住'));
    req.onsuccess = () => { req.result.close(); resolve(true); };
    req.onerror = () => reject(req.error);
  });
  assert.equal(upgraded, true);
  assert.equal(notified, 1);
  await assert.rejects(repo.setBudget('living', 100), /請重新整理/);
});

// ---------- R7：備份提醒 ----------
test('R7：零餘額帳戶、預算、自訂分類都會觸發備份提醒', () => {
  const now = new Date('2026-12-06T12:00:00Z').getTime();
  const mk = (overrides = {}) => ({
    transactions: [], accounts: [], goals: [], budgets: [], categories: [], data: { settings: [] },
    setting: () => null, ...overrides,
  });
  assert.deepEqual(backupReminder(mk({ accounts: [{ initialBalance: 0, balanceSet: true }] }), now), { never: true, days: null });
  assert.deepEqual(backupReminder(mk({ budgets: [{ group: 'living', amount: 0 }] }), now), { never: true, days: null });
  assert.deepEqual(backupReminder(mk({ categories: [{ builtin: false }] }), now), { never: true, days: null });
  assert.equal(backupReminder(mk({ categories: FRESH_CATEGORIES }), now), null, '只有預設分類不提醒');
});

test('超過 30 天或從未備份時提醒；30 天內或沒有資料時不提醒', () => {
  const now = new Date('2026-12-06T12:00:00Z').getTime();
  const mk = (last, tx = 1) => ({ transactions: Array(tx).fill({}), accounts: [], goals: [], budgets: [], categories: FRESH_CATEGORIES, data: { settings: [] }, setting: () => last });
  assert.deepEqual(backupReminder(mk(null), now), { never: true, days: null });
  assert.deepEqual(backupReminder(mk('2026-11-01T12:00:00Z'), now), { never: false, days: 35 });
  assert.equal(backupReminder(mk('2026-11-06T12:00:00Z'), now), null, '剛好 30 天不提醒');
  assert.equal(backupReminder(mk('2026-11-20T12:00:00Z'), now), null);
  assert.equal(backupReminder(mk(null, 0), now), null, '沒有資料不提醒');
});

// ---------- R5：加入主畫面提醒 ----------
test('只在 iPhone／iPad 的 Safari 分頁顯示加入主畫面提醒', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
  const ipadOS = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
  const mm = (match) => () => ({ matches: match });
  assert.equal(isIOSBrowserTab({ userAgent: iphone }, mm(false)), true);
  assert.equal(isIOSBrowserTab({ userAgent: iphone, standalone: true }, mm(false)), false, '已加入主畫面');
  assert.equal(isIOSBrowserTab({ userAgent: iphone }, mm(true)), false, 'standalone 模式');
  assert.equal(isIOSBrowserTab({ userAgent: ipadOS, maxTouchPoints: 5 }, mm(false)), true, 'iPadOS');
  assert.equal(isIOSBrowserTab({ userAgent: ipadOS, maxTouchPoints: 0 }, mm(false)), false, 'Mac');
});
