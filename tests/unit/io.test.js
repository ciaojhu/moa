import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCSV, csvToTransactions, CSV_TEMPLATE } from '../../src/io/csv.js';
import { createBackup, parseBackup } from '../../src/io/backup.js';
import { DEFAULT_CATEGORIES } from '../../src/core/constants.js';

const categories = DEFAULT_CATEGORIES.map((c, i) => ({ id: `cat-${c.key}-xx`, ...c, order: i }));
const accounts = [
  { id: 'acc-bank-0001', name: '台新 Richart', type: 'bank', initialBalance: 0 },
  { id: 'acc-post-0001', name: '郵局', type: 'bank', initialBalance: 0 },
  { id: 'acc-lp-00001', name: 'LINE Pay Money', type: 'ewallet', initialBalance: 0 },
  { id: 'acc-card-0001', name: 'CUBE 卡', type: 'credit', initialBalance: 0 },
];
const ctx = { accounts, categories, existing: [] };

test('CSV 解析：引號、逗號、換行、BOM、Tab', () => {
  assert.deepEqual(parseCSV('﻿a,b\n"1,2","x ""y"""\r\n'), [['a', 'b'], ['1,2', 'x "y"']]);
  assert.deepEqual(parseCSV('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCSV('a,b\n"多\n行",2'), [['a', 'b'], ['多\n行', '2']]);
});

test('範本可完整匯入', () => {
  const { rows, missing } = csvToTransactions(CSV_TEMPLATE, ctx);
  assert.deepEqual(missing, []);
  // 範本中的「永豐大戶投」不在此測試帳戶清單中
  assert.equal(rows.filter((r) => !r.errors.length).length, 3);
  assert.equal(rows[2].input.type, 'transfer');
  assert.equal(rows[2].input.toAccountId, 'acc-post-0001');
});

test('沒有類型時依正負號判斷；信用卡負數為消費', () => {
  const { rows } = csvToTransactions('日期,金額,帳戶\n2026-12-01,-300,郵局\n2026-12-02,500,郵局\n2026-12-03,-99,CUBE 卡', ctx);
  assert.deepEqual(rows.map((r) => [r.input.type, r.input.amount]), [['expense', 300], ['income', 500], ['credit_spend', 99]]);
  assert.ok(rows.every((r) => !r.errors.length));
});

test('銀行對帳單支出／存入兩欄格式與預設帳戶', () => {
  const { rows } = csvToTransactions('交易日期,摘要,支出金額,存入金額\n115/12/01,全聯,350,\n115/12/02,薪資,,42000', { ...ctx, defaultAccountId: 'acc-bank-0001' });
  assert.equal(rows[0].input.date, '2026-12-01');
  assert.deepEqual(rows.map((r) => [r.input.type, r.input.amount, r.input.note]), [['expense', 350, '全聯'], ['income', 42000, '薪資']]);
});

test('錯誤列與疑似重複', () => {
  const existing = [{ date: '2026-12-01', type: 'expense', amount: 100, accountId: 'acc-post-0001', note: '早餐' }];
  const { rows } = csvToTransactions('日期,類型,金額,帳戶,分類,備註\n2026-12-01,支出,100,郵局,餐飲,早餐\n2026-02-30,支出,1,郵局,,\n2026-12-01,支出,1.5,郵局,,\n2026-12-01,支出,1,無此帳戶,,\n2026-12-01,支出,1,郵局,無此分類,\n2026-12-01,信用卡消費,1,郵局,餐飲,', { ...ctx, existing });
  assert.equal(rows[0].duplicate, true);
  assert.equal(rows.slice(1).every((r) => r.errors.length > 0), true);
});

test('缺少必要欄位', () => {
  assert.ok(csvToTransactions('備註\nx', ctx).missing.length >= 2);
});

test('備份往返與驗證', () => {
  const snap = {
    accounts, categories, budgets: [{ id: 'bud-00000001', group: 'living', amount: 1000 }],
    goals: [], settings: [{ key: 'setupDone', value: true }],
    transactions: [{ id: 'tx-000000001', date: '2026-12-01', type: 'expense', amount: 10, accountId: 'acc-post-0001', categoryId: 'cat-food-xx', ownership: 'personal', note: '' }],
  };
  const parsed = parseBackup(JSON.stringify(createBackup(snap)));
  assert.equal(parsed.data.transactions.length, 1);
  assert.throws(() => parseBackup('not json'));
  assert.throws(() => parseBackup('{"format":"other"}'));
  const broken = createBackup({ ...snap, transactions: [{ ...snap.transactions[0], accountId: 'missing-acc' }] });
  assert.throws(() => parseBackup(JSON.stringify(broken)), /帳戶不存在/);
  const dup = createBackup({ ...snap, budgets: [snap.budgets[0], snap.budgets[0]] });
  assert.throws(() => parseBackup(JSON.stringify(dup)), /重複/);
});
