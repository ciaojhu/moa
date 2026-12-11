// 每月預算（B6）
//
// 資料結構：budgets store 每筆 = { id, month: 'YYYY-MM', group, amount, updatedAt }
// 同一個 month + group 只會有一筆。
//
// 讀取規則（resolveBudgets）：
// 1. 該月份有自己的設定 → 使用該月份的設定。
// 2. 該月份沒有設定 → 沿用「更早月份中最近一次」的設定（只讀，不共用同一筆資料）。
//    修改時一定寫入該月份自己的一筆，因此修改 12 月不會改變 11 月或更早月份。
// 3. 舊版資料（沒有 month 欄位）視為最早的設定，只在沒有任何月份設定可沿用時才使用。
import { BUDGET_GROUPS } from './constants.js';
import { monthOf } from './util.js';

export function isValidMonth(m) {
  if (typeof m !== 'string' || !/^\d{4}-\d{2}$/.test(m)) return false;
  const mm = Number(m.slice(5));
  return mm >= 1 && mm <= 12;
}

/** 回傳五個預算項目在指定月份的金額與來源 */
export function resolveBudgets(budgets, month) {
  const out = {};
  for (const group of Object.keys(BUDGET_GROUPS)) {
    let exact = null, inherited = null, legacy = null;
    for (const b of budgets) {
      if (b.group !== group) continue;
      if (b.month == null) { legacy = b; continue; }
      if (b.month === month) exact = b;
      else if (b.month < month && (!inherited || b.month > inherited.month)) inherited = b;
    }
    const src = exact ?? inherited ?? legacy;
    out[group] = src
      ? { amount: src.amount, hasBudget: true, source: exact ? 'month' : inherited ? 'inherited' : 'legacy', fromMonth: src.month ?? null }
      : { amount: 0, hasBudget: false, source: null, fromMonth: null };
  }
  return out;
}

/**
 * 舊版（無 month 欄位）預算的遷移：
 * 舊版的一筆預算原本套用到所有月份，因此指派給「最早有資料的月份」，
 * 之後所有月份會沿用它，畫面顯示與遷移前完全相同；金額、ID 都不變。
 * 最早月份 = 交易最早月份、該筆預算 updatedAt 月份中較早者；都沒有時用 fallbackMonth。
 * 若同一項目有多筆舊資料（正常操作不會發生），保留 updatedAt 最新的一筆並回報。
 * @returns { budgets, migrated, dropped }
 */
export function migrateLegacyBudgets(budgets, transactions, fallbackMonth) {
  const legacy = budgets.filter((b) => b && b.month == null);
  if (!legacy.length) return { budgets, migrated: 0, dropped: [] };
  const txMonths = transactions.map((t) => (typeof t?.date === 'string' ? monthOf(t.date) : null)).filter(isValidMonth);
  const earliestTx = txMonths.length ? txMonths.reduce((a, b) => (a < b ? a : b)) : null;

  const byGroup = new Map();
  const dropped = [];
  for (const b of legacy) {
    const prev = byGroup.get(b.group);
    if (!prev) { byGroup.set(b.group, b); continue; }
    const keep = (b.updatedAt ?? '') > (prev.updatedAt ?? '') ? b : prev;
    dropped.push(keep === b ? prev : b);
    byGroup.set(b.group, keep);
  }
  const keepSet = new Set(byGroup.values());
  const out = [];
  for (const b of budgets) {
    if (b?.month != null) { out.push(b); continue; }
    if (!keepSet.has(b)) continue;
    const upd = typeof b.updatedAt === 'string' && isValidMonth(b.updatedAt.slice(0, 7)) ? b.updatedAt.slice(0, 7) : null;
    const candidates = [earliestTx, upd].filter(Boolean);
    let month = candidates.length ? candidates.reduce((a, c) => (a < c ? a : c)) : fallbackMonth;
    // 若該月份該項目已有新格式的設定，改用更早一個月，確保不覆蓋
    while (out.concat(budgets).some((x) => x?.month === month && x.group === b.group)) {
      const [y, m] = month.split('-').map(Number);
      const idx = y * 12 + (m - 1) - 1;
      month = `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
    }
    out.push({ ...b, month });
  }
  return { budgets: out, migrated: keepSet.size, dropped };
}
