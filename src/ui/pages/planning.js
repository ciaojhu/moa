// 財務規劃：緊急預備金與儲蓄目標
import { h, money, progressBar, emptyState } from '../dom.js';
import { pageHeader, section } from '../common.js';
import { computeTotals, goalProgress } from '../../core/engine.js';
import { GOAL_TYPES } from '../../core/constants.js';
import { formatMonth, formatMoney } from '../../core/util.js';
import { openGoalForm, openGoalEntryForm } from '../forms.js';

export function renderPlanning(ctx) {
  const { repo, state } = ctx;
  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  const goals = repo.goals.filter((g) => !g.archived);
  const monthlyTotal = goals.reduce((s, g) => s + (goalProgress(g, state.month).done ? 0 : g.monthlyContribution), 0);

  const cards = goals.map((g) => {
    const p = goalProgress(g, state.month);
    return h('li', { class: 'goal' },
      h('div', { class: 'row-between' },
        h('div', {}, h('span', { class: 'goal-name' }, g.name), h('small', { class: 'tag' }, GOAL_TYPES[g.type].label)),
        h('button', { type: 'button', class: 'link-btn', onclick: () => openGoalForm(repo, g, state.month) }, '編輯')),
      h('div', { class: 'goal-amounts' }, money(g.currentAmount, { class: 'strong' }), h('span', { class: 'muted' }, ` / ${formatMoney(g.targetAmount)}`),
        h('span', { class: 'goal-pct num' }, `${Math.floor(p.ratio * 100)}%`)),
      progressBar(p.ratio),
      h('dl', { class: 'goal-facts' },
        h('div', {}, h('dt', {}, '每月提撥'), h('dd', {}, g.monthlyContribution ? money(g.monthlyContribution) : '未設定')),
        h('div', {}, h('dt', {}, '尚差'), h('dd', {}, money(p.remaining))),
        h('div', {}, h('dt', {}, '預計完成'), h('dd', {}, p.done ? '已達成' : p.etaMonth ? `${formatMonth(p.etaMonth)}（約 ${p.monthsLeft} 個月）` : '設定每月提撥後估算'))),
      h('div', { class: 'goal-actions' },
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: () => openGoalEntryForm(repo, g, 'deposit', state.month) }, '提撥'),
        h('button', { type: 'button', class: 'btn btn-sm', disabled: g.currentAmount === 0, onclick: () => openGoalEntryForm(repo, g, 'withdraw', state.month) }, '支用')));
  });

  return h('div', { class: 'page' },
    pageHeader('財務規劃'),
    h('section', { class: 'hero hero-sm' },
      h('p', { class: 'hero-label' }, '預留資金'),
      money(t.reserved, { class: 'hero-num' }),
      h('p', { class: 'muted small' }, '預留資金是所有目標的累積金額，只是用途標記，錢仍在原本的帳戶裡。它會從「可自由運用資金」中扣除一次。'),
      h('dl', { class: 'formula' },
        h('div', { class: 'formula-row' }, h('dt', {}, '總資金'), h('dd', {}, money(t.totalFunds))),
        h('div', { class: 'formula-row' }, h('dt', {}, '可自由運用'), h('dd', {}, money(t.free, { tone: t.free < 0 ? 'neg' : '' }))),
        monthlyTotal ? h('div', { class: 'formula-row' }, h('dt', {}, '每月提撥合計'), h('dd', {}, money(monthlyTotal))) : null)),
    t.reserved > t.totalFunds ? h('p', { class: 'notice warn' }, '預留資金已超過總資金，請確認目標的累積金額是否正確。') : null,
    section('目標',
      goals.length ? h('ul', { class: 'goal-list' }, cards)
        : emptyState('還沒有目標', '建議先建立「緊急預備金」，目標金額可設為 3–6 個月的生活支出。'),
      h('button', { type: 'button', class: 'btn btn-block', onclick: () => openGoalForm(repo, null, state.month) }, '＋ 新增目標')));
}
