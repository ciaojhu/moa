// 交易引擎：所有財務數字都由「初始餘額 + 交易紀錄」推算，不另外儲存計算結果。
//
// 計算規則（Phase 1A 確認版）：
// 1. 帳戶轉帳：轉出帳戶減少、轉入帳戶增加，不計收入也不計支出。
// 2. 信用卡消費：信用卡負債增加，計入支出。
// 3. 信用卡繳款：銀行餘額與信用卡負債同時減少，不計支出（避免重複）。
// 4. 信用卡退款：信用卡負債減少，沖減退款當月該分類的支出，不計收入。
// 5. 股票買進：轉帳到「投資帳戶」，屬資產轉換，不計支出；總資金只算現金類帳戶，投資另外顯示。
// 6. 資金往來分類（朋友還款、借出、家庭資金往來）影響餘額，但不計入收入或支出。
// 7. 收支依資金歸屬（個人／Ciao 品牌／家庭／其他）分開統計，家庭資金不會算成個人收入。
// 8. 預留資金 = 進行中財務目標的「目前累積金額」加總，只是用途標記，不從帳戶扣錢。
// 9. 可自由運用資金 = 總資金 − 未繳信用卡負債 − 預留資金（預留資金只扣一次）。
import { isCashAccount, isCreditAccount, isInvestmentAccount, OWNERSHIPS, BUDGET_GROUPS } from './constants.js';
import { monthOf, addMonths } from './util.js';
import { resolveBudgets } from './budget.js';

/** 單筆交易對帳戶的影響。信用卡帳戶的數值代表「負債」（正數＝欠款）。 */
export function txEffects(tx) {
  const a = tx.amount;
  switch (tx.type) {
    case 'income': return [{ accountId: tx.accountId, delta: a }];
    case 'expense': return [{ accountId: tx.accountId, delta: -a }];
    case 'transfer': return [{ accountId: tx.accountId, delta: -a }, { accountId: tx.toAccountId, delta: a }];
    case 'credit_spend': return [{ accountId: tx.accountId, delta: a }];
    case 'credit_payment': return [{ accountId: tx.accountId, delta: -a }, { accountId: tx.toAccountId, delta: -a }];
    case 'credit_refund': return [{ accountId: tx.accountId, delta: -a }];
    case 'adjustment': return [{ accountId: tx.accountId, delta: a }];
    default: return [];
  }
}

/** 回傳 Map<accountId, balance>。信用卡為負債金額。 */
export function computeBalances(accounts, transactions) {
  const bal = new Map(accounts.map((a) => [a.id, a.initialBalance]));
  for (const tx of transactions) {
    for (const { accountId, delta } of txEffects(tx)) {
      if (bal.has(accountId)) bal.set(accountId, bal.get(accountId) + delta);
    }
  }
  return bal;
}

/** 交易對「收入／支出」統計的貢獻（不含轉帳、繳款、調整、資金往來） */
export function classify(tx, category) {
  const kind = category?.kind;
  const a = tx.amount;
  if (tx.type === 'income' && kind === 'income') return { income: a, expense: 0 };
  if ((tx.type === 'expense' || tx.type === 'credit_spend') && kind === 'expense') return { income: 0, expense: a };
  if (tx.type === 'credit_refund' && kind === 'expense') return { income: 0, expense: -a };
  return { income: 0, expense: 0 };
}

/** 資金往來（不計收支）的淨額：流入為正 */
export function flowAmount(tx, category) {
  if (category?.kind !== 'flow') return 0;
  if (tx.type === 'income') return tx.amount;
  if (tx.type === 'expense' || tx.type === 'credit_spend') return -tx.amount;
  if (tx.type === 'credit_refund') return tx.amount;
  return 0;
}

const emptyIO = () => ({ income: 0, expense: 0, net: 0, flow: 0 });

/**
 * 某月收支摘要
 * @param month 'YYYY-MM'
 * @param ownership 選填，只統計某個資金歸屬
 */
export function monthlySummary(transactions, categoriesById, month, ownership = null) {
  const total = emptyIO();
  const byOwnership = Object.fromEntries(Object.keys(OWNERSHIPS).map((k) => [k, emptyIO()]));
  const byCategory = new Map();
  for (const tx of transactions) {
    if (monthOf(tx.date) !== month) continue;
    const cat = categoriesById.get(tx.categoryId);
    const { income, expense } = classify(tx, cat);
    const flow = flowAmount(tx, cat);
    const o = byOwnership[tx.ownership];
    if (o) { o.income += income; o.expense += expense; o.flow += flow; }
    if (ownership && tx.ownership !== ownership) continue;
    total.income += income; total.expense += expense; total.flow += flow;
    if (income || expense) {
      const row = byCategory.get(tx.categoryId) ?? { categoryId: tx.categoryId, income: 0, expense: 0 };
      row.income += income; row.expense += expense;
      byCategory.set(tx.categoryId, row);
    }
  }
  total.net = total.income - total.expense;
  for (const o of Object.values(byOwnership)) o.net = o.income - o.expense;
  return { ...total, byOwnership, byCategory: [...byCategory.values()] };
}

export function goalReserved(goals) {
  return goals.filter((g) => !g.archived).reduce((s, g) => s + g.currentAmount, 0);
}

/** 總資金、投資、信用卡負債、預留與可自由運用資金 */
export function computeTotals(accounts, transactions, goals) {
  const bal = computeBalances(accounts, transactions);
  let totalFunds = 0, investment = 0, creditDebt = 0;
  for (const a of accounts) {
    const b = bal.get(a.id);
    if (isCashAccount(a)) totalFunds += b;
    else if (isInvestmentAccount(a)) investment += b;
    else if (isCreditAccount(a)) creditDebt += b;
  }
  const reserved = goalReserved(goals);
  const free = totalFunds - creditDebt - reserved;
  return { totalFunds, investment, creditDebt, reserved, free, balances: bal };
}

/** 支出交易所屬預算分組；不屬任何分組回傳 null */
export function budgetGroupOf(tx, category) {
  if (category?.kind !== 'expense') return null;
  if (tx.ownership === 'family') return 'family';
  if (tx.ownership === 'ciao') return 'ciao';
  return BUDGET_GROUPS[category.budgetGroup] ? category.budgetGroup : 'living';
}

/**
 * 預算使用情況
 * - 個人生活費／家庭支出／Ciao 品牌營運／年度費用準備：該月計入支出的金額（退款沖減）。
 * - 儲蓄及投資：該月轉入投資帳戶淨額 + 財務目標淨提撥。
 */
export function budgetUsage({ budgets, transactions, categoriesById, accountsById, goals }, month) {
  const used = Object.fromEntries(Object.keys(BUDGET_GROUPS).map((k) => [k, 0]));
  for (const tx of transactions) {
    if (monthOf(tx.date) !== month) continue;
    const cat = categoriesById.get(tx.categoryId);
    const g = budgetGroupOf(tx, cat);
    if (g) used[g] += classify(tx, cat).expense;
    if (tx.type === 'transfer') {
      const toInv = isInvestmentAccount(accountsById.get(tx.toAccountId));
      const fromInv = isInvestmentAccount(accountsById.get(tx.accountId));
      if (toInv && !fromInv) used.saving += tx.amount;
      if (fromInv && !toInv) used.saving -= tx.amount;
    }
  }
  for (const goal of goals) {
    for (const entry of goal.log ?? []) {
      if (monthOf(entry.date) === month) used.saving += entry.amount;
    }
  }
  // 每月預算：讀取該月份自己的設定，沒有時沿用更早月份（B6）
  const resolved = resolveBudgets(budgets, month);
  return Object.keys(BUDGET_GROUPS).map((group) => {
    const r = resolved[group];
    return {
      group, budget: r.amount, used: used[group], remaining: r.amount - used[group], hasBudget: r.hasBudget,
      source: r.source, fromMonth: r.fromMonth,
    };
  });
}

/** 目標進度與預計完成月份 */
export function goalProgress(goal, currentMonth) {
  const remaining = Math.max(0, goal.targetAmount - goal.currentAmount);
  const ratio = goal.targetAmount > 0 ? Math.min(1, goal.currentAmount / goal.targetAmount) : 0;
  const done = remaining === 0;
  let monthsLeft = null, etaMonth = null;
  if (done) { monthsLeft = 0; etaMonth = currentMonth; }
  else if (goal.monthlyContribution > 0) {
    monthsLeft = Math.ceil(remaining / goal.monthlyContribution);
    etaMonth = addMonths(currentMonth, monthsLeft);
  }
  return { remaining, ratio, done, monthsLeft, etaMonth };
}

/** 套用目標提撥／支用：回傳新的目標物件（不修改原物件） */
export function applyGoalEntry(goal, entry) {
  const next = goal.currentAmount + entry.amount;
  if (next < 0) throw new Error('支用金額超過目前累積金額');
  return { ...goal, currentAmount: next, log: [...(goal.log ?? []), entry] };
}

/** 帳戶的交易列表，附帶對該帳戶的影響金額 */
export function accountLedger(accountId, transactions) {
  const rows = [];
  for (const tx of transactions) {
    const delta = txEffects(tx).filter((e) => e.accountId === accountId).reduce((s, e) => s + e.delta, 0);
    if (delta !== 0 || tx.accountId === accountId || tx.toAccountId === accountId) rows.push({ tx, delta });
  }
  return rows;
}
