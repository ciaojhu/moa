// 預算分配
import { h, money, progressBar } from '../dom.js';
import { pageHeader, monthNav, section } from '../common.js';
import { budgetUsage, monthlySummary } from '../../core/engine.js';
import { BUDGET_GROUPS } from '../../core/constants.js';
import { formatMonth } from '../../core/util.js';
import { openBudgetForm } from '../forms.js';

const RULE_TEXT = {
  living: '歸屬「個人」或「其他」的一般支出',
  family: '歸屬「家庭」的支出',
  ciao: '歸屬「Ciao 品牌」的支出（營運成本）',
  annual: '保險、稅金、年費等標記為年度費用的分類',
  saving: '轉入投資帳戶的金額＋財務目標的提撥',
};

export function renderBudget(ctx) {
  const { repo, state } = ctx;
  const rows = budgetUsage({
    budgets: repo.budgets, transactions: repo.transactions, categoriesById: repo.categoriesById,
    accountsById: repo.accountsById, goals: repo.goals,
  }, state.month);
  const total = rows.reduce((s, r) => s + r.budget, 0);
  const used = rows.reduce((s, r) => s + r.used, 0);
  const income = monthlySummary(repo.transactions, repo.categoriesById, state.month).income;
  const noBudget = !rows.some((r) => r.hasBudget);

  const list = h('ul', { class: 'budget-list' }, rows.map((r) => {
    const over = r.hasBudget && r.used > r.budget;
    const ratio = r.budget > 0 ? r.used / r.budget : (r.used > 0 ? 1 : 0);
    return h('li', {},
      h('button', { type: 'button', class: 'budget-row', onclick: () => openBudgetForm(repo, r.group, r.hasBudget ? r.budget : null, state.month, r) },
        h('div', { class: 'row-between' },
          h('span', { class: 'budget-name' }, BUDGET_GROUPS[r.group].label,
            r.source === 'inherited' ? h('small', { class: 'tag' }, `沿用 ${formatMonth(r.fromMonth)}`) : null),
          r.hasBudget ? money(r.budget, { class: 'muted' }) : h('span', { class: 'link-text' }, '設定預算')),
        progressBar(ratio, { over }),
        h('div', { class: 'budget-nums' },
          h('span', {}, h('small', {}, '已使用 '), money(r.used)),
          r.hasBudget ? h('span', {}, h('small', {}, over ? '超出 ' : '剩餘 '), money(Math.abs(r.remaining), { tone: over ? 'neg' : '' })) : null),
        h('p', { class: 'muted small' }, RULE_TEXT[r.group])));
  }));

  return h('div', { class: 'page' },
    pageHeader('預算分配'),
    h('div', { class: 'row-between section-title-row' }, h('h2', { class: 'section-title' }, '每月預算'), monthNav(ctx)),
    noBudget ? h('p', { class: 'notice plain' }, '點下方任一項目設定這個月的預算。之後尚未設定的月份會自動沿用，修改某個月份不會影響其他月份。') : null,
    h('div', { class: 'summary-strip' },
      h('div', {}, h('small', {}, '本月收入'), money(income)),
      h('div', {}, h('small', {}, '預算合計'), money(total)),
      h('div', {}, h('small', {}, '已使用'), money(used))),
    total > 0 && income > 0 ? h('p', { class: 'muted small' }, income >= total
      ? ['本月收入扣除預算後，尚未分配 ', money(income - total)]
      : ['預算合計超過本月收入 ', money(total - income, { tone: 'neg' })]) : null,
    section(null, list));
}
