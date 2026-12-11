import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBalances, monthlySummary, computeTotals, budgetUsage, goalProgress, applyGoalEntry,
  accountLedger,
} from '../../src/core/engine.js';
import { parseAmount, normalizeDate, addMonths, formatMoney } from '../../src/core/util.js';

const A = (id, type, initialBalance = 0) => ({ id, name: id, type, initialBalance });
const C = (id, kind, budgetGroup) => ({ id, name: id, kind, budgetGroup });
const cats = new Map([
  ['salary', C('salary', 'income')], ['sales', C('sales', 'income')],
  ['food', C('food', 'expense', 'living')], ['ins', C('ins', 'expense', 'annual')],
  ['material', C('material', 'expense', 'living')],
  ['friend', C('friend', 'flow')], ['family_flow', C('family_flow', 'flow')],
  ['sys', C('sys', 'system')],
]);
let n = 0;
const T = (o) => ({ id: `tx${++n}xxxxxx`, ownership: 'personal', date: '2026-12-05', ...o });

// 現金類合計 15000，信用卡負債 2000
const accounts = [A('bank1', 'bank', 10000), A('bank2', 'bank', 5000), A('lp', 'ewallet', 0), A('card', 'credit', 2000), A('inv', 'investment', 0)];

test('初始餘額 + 交易 = 帳戶餘額', () => {
  const b = computeBalances(accounts, [
    T({ type: 'income', amount: 30000, accountId: 'bank1', categoryId: 'salary' }),
    T({ type: 'expense', amount: 500, accountId: 'bank1', categoryId: 'food' }),
  ]);
  assert.equal(b.get('bank1'), 39500);
  assert.equal(b.get('bank2'), 5000);
  assert.equal(b.get('card'), 2000);
});

test('帳戶轉帳不算收入或支出，總資金不變', () => {
  const txs = [T({ type: 'transfer', amount: 3000, accountId: 'bank1', toAccountId: 'lp', categoryId: 'sys' })];
  const b = computeBalances(accounts, txs);
  assert.equal(b.get('bank1'), 7000);
  assert.equal(b.get('lp'), 3000);
  const s = monthlySummary(txs, cats, '2026-12');
  assert.equal(s.income, 0); assert.equal(s.expense, 0);
  assert.equal(computeTotals(accounts, txs, []).totalFunds, 15000);
});

test('信用卡消費：計入支出與負債；繳款不重複計支出', () => {
  const txs = [
    T({ type: 'credit_spend', amount: 1200, accountId: 'card', categoryId: 'food' }),
    T({ type: 'credit_payment', amount: 3200, accountId: 'bank1', toAccountId: 'card', categoryId: 'sys' }),
  ];
  const b = computeBalances(accounts, txs);
  assert.equal(b.get('card'), 0, '2000 + 1200 − 3200');
  assert.equal(b.get('bank1'), 6800);
  const s = monthlySummary(txs, cats, '2026-12');
  assert.equal(s.expense, 1200, '只有消費算支出');
  const t = computeTotals(accounts, txs, []);
  assert.equal(t.creditDebt, 0);
  assert.equal(t.totalFunds, 11800);
});

test('信用卡退款：減少負債並沖減支出，不算收入', () => {
  const txs = [
    T({ type: 'credit_spend', amount: 1000, accountId: 'card', categoryId: 'food' }),
    T({ type: 'credit_refund', amount: 400, accountId: 'card', categoryId: 'food' }),
  ];
  assert.equal(computeBalances(accounts, txs).get('card'), 2600);
  const s = monthlySummary(txs, cats, '2026-12');
  assert.equal(s.expense, 600); assert.equal(s.income, 0);
});

test('股票買進是資產轉換：不算支出、總資金減少、投資資產增加', () => {
  const txs = [T({ type: 'transfer', amount: 6000, accountId: 'bank1', toAccountId: 'inv', categoryId: 'sys' })];
  const t = computeTotals(accounts, txs, []);
  assert.equal(t.totalFunds, 9000);
  assert.equal(t.investment, 6000);
  assert.equal(monthlySummary(txs, cats, '2026-12').expense, 0);
});

test('Ciao 品牌收支獨立統計；家庭資金不算個人收入', () => {
  const txs = [
    T({ type: 'income', amount: 30000, accountId: 'bank1', categoryId: 'salary' }),
    T({ type: 'income', amount: 8000, accountId: 'bank2', categoryId: 'sales', ownership: 'ciao' }),
    T({ type: 'expense', amount: 2500, accountId: 'bank2', categoryId: 'material', ownership: 'ciao' }),
    T({ type: 'income', amount: 10000, accountId: 'bank1', categoryId: 'salary', ownership: 'family' }),
    T({ type: 'expense', amount: 4000, accountId: 'bank1', categoryId: 'food', ownership: 'family' }),
  ];
  const s = monthlySummary(txs, cats, '2026-12');
  assert.deepEqual(
    { i: s.byOwnership.personal.income, e: s.byOwnership.personal.expense },
    { i: 30000, e: 0 },
  );
  assert.equal(s.byOwnership.ciao.income, 8000);
  assert.equal(s.byOwnership.ciao.expense, 2500);
  assert.equal(s.byOwnership.ciao.net, 5500);
  assert.equal(s.byOwnership.family.income, 10000);
  const personalOnly = monthlySummary(txs, cats, '2026-12', 'personal');
  assert.equal(personalOnly.income, 30000);
});

test('朋友還款屬資金往來：餘額增加但不算收入', () => {
  const txs = [
    T({ type: 'expense', amount: 1500, accountId: 'bank1', categoryId: 'friend', note: '幫朋友代墊' }),
    T({ type: 'income', amount: 1500, accountId: 'bank1', categoryId: 'friend', note: '朋友還款' }),
  ];
  const s = monthlySummary(txs, cats, '2026-12');
  assert.equal(s.income, 0); assert.equal(s.expense, 0); assert.equal(s.flow, 0);
  assert.equal(computeBalances(accounts, txs).get('bank1'), 10000);
});

test('餘額調整影響餘額，不影響收支', () => {
  const txs = [T({ type: 'adjustment', amount: -320, accountId: 'lp', categoryId: 'sys' })];
  assert.equal(computeBalances(accounts, txs).get('lp'), -320);
  const s = monthlySummary(txs, cats, '2026-12');
  assert.equal(s.income + s.expense, 0);
});

test('預留資金不重複扣除：可自由運用 = 總資金 − 信用卡負債 − 預留', () => {
  const goals = [
    { id: 'g1', currentAmount: 3000, archived: false },
    { id: 'g2', currentAmount: 1000, archived: false },
    { id: 'g3', currentAmount: 9999, archived: true },
  ];
  const t = computeTotals(accounts, [], goals);
  assert.equal(t.totalFunds, 15000, '預留不會讓總資金變少');
  assert.equal(t.reserved, 4000);
  assert.equal(t.creditDebt, 2000);
  assert.equal(t.free, 15000 - 2000 - 4000);
});

test('只統計指定月份', () => {
  const txs = [
    T({ type: 'expense', amount: 100, accountId: 'bank1', categoryId: 'food', date: '2026-11-30' }),
    T({ type: 'expense', amount: 200, accountId: 'bank1', categoryId: 'food', date: '2026-12-01' }),
  ];
  assert.equal(monthlySummary(txs, cats, '2026-12').expense, 200);
  assert.equal(monthlySummary(txs, cats, '2026-11').expense, 100);
});

test('預算使用：依歸屬與分類分組，儲蓄含投資轉入與目標提撥', () => {
  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  const txs = [
    T({ type: 'expense', amount: 800, accountId: 'bank1', categoryId: 'food' }),
    T({ type: 'credit_spend', amount: 500, accountId: 'card', categoryId: 'food' }),
    T({ type: 'credit_refund', amount: 100, accountId: 'card', categoryId: 'food' }),
    T({ type: 'expense', amount: 2000, accountId: 'bank1', categoryId: 'food', ownership: 'family' }),
    T({ type: 'expense', amount: 700, accountId: 'bank2', categoryId: 'material', ownership: 'ciao' }),
    T({ type: 'expense', amount: 12000, accountId: 'bank1', categoryId: 'ins' }),
    T({ type: 'transfer', amount: 5000, accountId: 'bank1', toAccountId: 'inv', categoryId: 'sys' }),
    T({ type: 'credit_payment', amount: 400, accountId: 'bank1', toAccountId: 'card', categoryId: 'sys' }),
  ];
  const goals = [{ id: 'g', currentAmount: 3000, log: [{ date: '2026-12-02', amount: 3000 }, { date: '2026-11-02', amount: 999 }] }];
  const budgets = [{ group: 'living', amount: 10000 }, { group: 'saving', amount: 10000 }];
  const u = Object.fromEntries(budgetUsage({ budgets, transactions: txs, categoriesById: cats, accountsById, goals }, '2026-12').map((r) => [r.group, r]));
  assert.equal(u.living.used, 1200);
  assert.equal(u.living.remaining, 8800);
  assert.equal(u.family.used, 2000);
  assert.equal(u.ciao.used, 700);
  assert.equal(u.annual.used, 12000);
  assert.equal(u.saving.used, 8000);
  assert.equal(u.family.hasBudget, false);
});

test('目標進度與預計完成時間', () => {
  const g = { targetAmount: 100000, currentAmount: 25000, monthlyContribution: 10000 };
  const p = goalProgress(g, '2026-12');
  assert.equal(p.ratio, 0.25); assert.equal(p.monthsLeft, 8); assert.equal(p.etaMonth, '2027-08');
  assert.equal(goalProgress({ ...g, monthlyContribution: 0 }, '2026-12').etaMonth, null);
  assert.equal(goalProgress({ ...g, currentAmount: 120000 }, '2026-12').done, true);
  assert.equal(goalProgress({ ...g, currentAmount: 120000 }, '2026-12').ratio, 1);
});

test('目標支用不可超過累積金額', () => {
  const g = { currentAmount: 500, log: [] };
  assert.equal(applyGoalEntry(g, { amount: 300 }).currentAmount, 800);
  assert.throws(() => applyGoalEntry(g, { amount: -600 }));
});

test('帳戶明細列出轉入與轉出', () => {
  const txs = [T({ type: 'credit_payment', amount: 100, accountId: 'bank1', toAccountId: 'card', categoryId: 'sys' })];
  assert.equal(accountLedger('card', txs)[0].delta, -100);
  assert.equal(accountLedger('bank1', txs)[0].delta, -100);
  assert.equal(accountLedger('bank2', txs).length, 0);
});

test('金額解析：只接受整數元', () => {
  assert.equal(parseAmount('1,200'), 1200);
  assert.equal(parseAmount('$3,000元'), 3000);
  assert.equal(parseAmount('12.5'), null);
  assert.equal(parseAmount('12.00'), 12);
  assert.equal(parseAmount('-50'), null);
  assert.equal(parseAmount('-50', { allowNegative: true }), -50);
  assert.equal(parseAmount('(50)', { allowNegative: true }), -50);
  assert.equal(parseAmount('abc'), null);
  assert.equal(formatMoney(-1234), '−$1,234');
});

test('日期正規化', () => {
  assert.equal(normalizeDate('2026/1/5'), '2026-01-05');
  assert.equal(normalizeDate('115/01/05'), '2026-01-05');
  assert.equal(normalizeDate('20260105'), '2026-01-05');
  assert.equal(normalizeDate('2026-02-30'), null);
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
});
