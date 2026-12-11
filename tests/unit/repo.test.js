import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { Repo, ValidationError } from '../../src/db/repo.js';
import { computeTotals, monthlySummary } from '../../src/core/engine.js';

let dbn = 0;
async function freshRepo() {
  const idb = new IDBFactory();
  const repo = await Repo.open(`t${++dbn}`, idb);
  return { repo, idb, name: `t${dbn}` };
}
async function setupRepo() {
  const ctx = await freshRepo();
  const entries = ctx.repo.defaultSetupEntries();
  entries[0].initialBalance = 50000; // 台新
  entries[2].initialBalance = 8000;  // 郵局
  await ctx.repo.completeSetup(entries);
  return ctx;
}
const acc = (repo, name) => repo.accounts.find((a) => a.name === name);
const cat = (repo, key) => repo.categoryByKey(key).id;

test('首次開啟：建立分類但不建立帳戶、不假設金額', async () => {
  const { repo } = await freshRepo();
  assert.equal(repo.accounts.length, 0);
  assert.ok(repo.categories.length > 20);
  assert.equal(repo.isSetupDone, false);
});

test('完成設定：七個預設帳戶，未填餘額標記為未設定', async () => {
  const { repo } = await setupRepo();
  assert.deepEqual(repo.accounts.map((a) => a.name), ['台新 Richart', '永豐大戶投', '郵局', '合作金庫', '元大銀行', '國泰世華 CUBE', 'LINE Pay Money']);
  assert.equal(acc(repo, '台新 Richart').balanceSet, true);
  assert.equal(acc(repo, '合作金庫').balanceSet, false);
  assert.equal(repo.isSetupDone, true);
  for (const a of repo.accounts) assert.match(a.id, /^[0-9a-f-]{36}$/);
});

test('資料持久化：重新開啟資料庫後仍在', async () => {
  const { repo, idb, name } = await setupRepo();
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 120, accountId: acc(repo, '郵局').id, categoryId: cat(repo, 'food') });
  repo.store.close();
  const again = await Repo.open(name, idb);
  assert.equal(again.transactions.length, 1);
  assert.equal(again.balances().get(acc(again, '郵局').id), 7880);
});

test('轉帳自動套用系統分類；轉入投資帳戶標記為投資買進', async () => {
  const { repo } = await setupRepo();
  const inv = await repo.saveAccount({ name: '永豐證券', type: 'investment', initialBalance: 0 });
  const t1 = await repo.addTransaction({ date: '2026-12-02', type: 'transfer', amount: 1000, accountId: acc(repo, '台新 Richart').id, toAccountId: acc(repo, '郵局').id });
  const t2 = await repo.addTransaction({ date: '2026-12-02', type: 'transfer', amount: 5000, accountId: acc(repo, '台新 Richart').id, toAccountId: inv.id });
  assert.equal(t1.categoryId, cat(repo, 'sys_transfer'));
  assert.equal(t2.categoryId, cat(repo, 'sys_invest'));
  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  assert.equal(t.totalFunds, 53000);
  assert.equal(t.investment, 5000);
});

test('信用卡完整流程：消費 → 退款 → 繳款', async () => {
  const { repo } = await setupRepo();
  const card = await repo.saveAccount({ name: '台新 @GoGo 卡', type: 'credit', initialBalance: 0 });
  const bank = acc(repo, '台新 Richart').id;
  await repo.addTransaction({ date: '2026-12-03', type: 'credit_spend', amount: 3000, accountId: card.id, categoryId: cat(repo, 'clothing') });
  await repo.addTransaction({ date: '2026-12-04', type: 'credit_refund', amount: 1000, accountId: card.id, categoryId: cat(repo, 'clothing') });
  await repo.addTransaction({ date: '2026-12-05', type: 'credit_payment', amount: 2000, accountId: bank, toAccountId: card.id });
  const b = repo.balances();
  assert.equal(b.get(card.id), 0);
  assert.equal(b.get(bank), 48000);
  const s = monthlySummary(repo.transactions, repo.categoriesById, '2026-12');
  assert.equal(s.expense, 2000);
  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  assert.equal(t.free, 56000);
});

test('驗證：拒絕錯誤交易', async () => {
  const { repo } = await setupRepo();
  const card = await repo.saveAccount({ name: '卡', type: 'credit', initialBalance: 0 });
  const bank = acc(repo, '台新 Richart').id;
  const bad = [
    { date: '2026-12-01', type: 'expense', amount: 0, accountId: bank, categoryId: cat(repo, 'food') },
    { date: '2026-12-01', type: 'expense', amount: 10.5, accountId: bank, categoryId: cat(repo, 'food') },
    { date: '2026-13-01', type: 'expense', amount: 10, accountId: bank, categoryId: cat(repo, 'food') },
    { date: '2026-12-01', type: 'expense', amount: 10, accountId: card.id, categoryId: cat(repo, 'food') },
    { date: '2026-12-01', type: 'income', amount: 10, accountId: bank, categoryId: cat(repo, 'food') },
    { date: '2026-12-01', type: 'credit_spend', amount: 10, accountId: bank, categoryId: cat(repo, 'food') },
    { date: '2026-12-01', type: 'transfer', amount: 10, accountId: bank, toAccountId: bank },
    { date: '2026-12-01', type: 'transfer', amount: 10, accountId: bank, toAccountId: card.id },
    { date: '2026-12-01', type: 'credit_payment', amount: 10, accountId: bank, toAccountId: bank },
    { date: '2026-12-01', type: 'expense', amount: 10, accountId: 'nope-nope-nope', categoryId: cat(repo, 'food') },
    { date: '2026-12-01', type: 'expense', amount: 10, accountId: bank, categoryId: cat(repo, 'food'), ownership: 'boss' },
  ];
  for (const b of bad) await assert.rejects(repo.addTransaction(b), ValidationError, JSON.stringify(b));
  assert.equal(repo.transactions.length, 0);
});

test('拒絕看起來像完整卡號的帳戶名稱', async () => {
  const { repo } = await setupRepo();
  await assert.rejects(repo.saveAccount({ name: '卡 4111111111111111', type: 'credit', initialBalance: 0 }), ValidationError);
});

test('有交易的帳戶不可刪除；分類使用中不可刪除', async () => {
  const { repo } = await setupRepo();
  const bank = acc(repo, '郵局').id;
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 10, accountId: bank, categoryId: cat(repo, 'food') });
  await assert.rejects(repo.deleteAccount(bank), ValidationError);
  await assert.rejects(repo.deleteCategory(cat(repo, 'food')), ValidationError);
  await assert.rejects(repo.deleteCategory(cat(repo, 'sys_transfer')), ValidationError);
  await repo.deleteAccount(acc(repo, '元大銀行').id);
  assert.equal(repo.accounts.length, 6);
});

test('編輯與刪除交易後餘額重新計算', async () => {
  const { repo } = await setupRepo();
  const bank = acc(repo, '郵局').id;
  const tx = await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 1000, accountId: bank, categoryId: cat(repo, 'food') });
  await repo.updateTransaction(tx.id, { amount: 300 });
  assert.equal(repo.balances().get(bank), 7700);
  await repo.deleteTransaction(tx.id);
  assert.equal(repo.balances().get(bank), 8000);
});

test('依實際餘額調整：建立差額調整交易', async () => {
  const { repo } = await setupRepo();
  const bank = acc(repo, '郵局').id;
  const t = await repo.reconcileBalance(bank, 7650, '2026-12-06');
  assert.equal(t.amount, -350);
  assert.equal(repo.balances().get(bank), 7650);
  assert.equal(await repo.reconcileBalance(bank, 7650), null);
});

test('目標提撥增加預留資金，支用減少；可自由運用資金同步變動', async () => {
  const { repo } = await setupRepo();
  const g = await repo.saveGoal({ name: '緊急預備金', type: 'emergency', targetAmount: 180000, currentAmount: 0, monthlyContribution: 10000 });
  await repo.addGoalEntry(g.id, 10000, '2026-12-01');
  let t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  assert.equal(t.reserved, 10000); assert.equal(t.totalFunds, 58000); assert.equal(t.free, 48000);
  await repo.addGoalEntry(g.id, -4000, '2026-12-03', '看醫生');
  t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  assert.equal(t.reserved, 6000); assert.equal(t.free, 52000);
  await assert.rejects(repo.addGoalEntry(g.id, -999999), ValidationError);
});

test('預算設定為每個項目一筆', async () => {
  const { repo } = await setupRepo();
  await repo.setBudget('living', 20000);
  await repo.setBudget('living', 18000);
  assert.equal(repo.budgets.length, 1);
  assert.equal(repo.budgets[0].amount, 18000);
  await assert.rejects(repo.setBudget('living', -1), ValidationError);
});

test('批次匯入：任一筆錯誤則全部不寫入', async () => {
  const { repo } = await setupRepo();
  const bank = acc(repo, '郵局').id;
  const ok = { date: '2026-12-01', type: 'expense', amount: 10, accountId: bank, categoryId: cat(repo, 'food') };
  await assert.rejects(repo.importTransactions([ok, { ...ok, amount: -5 }]), ValidationError);
  assert.equal(repo.transactions.length, 0);
  const r = await repo.importTransactions([ok, { ...ok, amount: 20 }]);
  assert.equal(r.count, 2);
  assert.equal(repo.balances().get(bank), 7970);
});

test('snapshot / replaceAll 完整還原', async () => {
  const { repo } = await setupRepo();
  await repo.addTransaction({ date: '2026-12-01', type: 'expense', amount: 10, accountId: acc(repo, '郵局').id, categoryId: cat(repo, 'food') });
  const snap = repo.snapshot();
  const { repo: other } = await freshRepo();
  await other.replaceAll(snap);
  assert.equal(other.accounts.length, 7);
  assert.equal(other.transactions.length, 1);
  assert.equal(other.isSetupDone, true);
  const sortE = (m) => [...m].sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(sortE(other.balances()), sortE(repo.balances()));
});
