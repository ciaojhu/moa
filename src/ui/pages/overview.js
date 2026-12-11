// 財務總覽
import { h, money, segmented, progressBar, emptyState } from '../dom.js';
import { pageHeader, monthNav, section } from '../common.js';
import { computeTotals, monthlySummary, goalProgress } from '../../core/engine.js';
import { OWNERSHIPS, GOAL_TYPES } from '../../core/constants.js';
import { formatMonth, formatMoney } from '../../core/util.js';
import { openTransactionForm } from '../forms.js';
import { renderSetup } from '../setup.js';
import { brandBadge } from '../brand.js';
import { renderOverviewNotices } from '../notices.js';

export function renderOverview(ctx) {
  const { repo, state } = ctx;
  if (!repo.isSetupDone) return renderSetup(ctx);

  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  const unset = repo.accounts.filter((a) => a.balanceSet === false && !a.archived);
  const hasInvestment = repo.accounts.some((a) => a.type === 'investment');

  const hero = h('section', { class: 'hero' },
    h('p', { class: 'hero-label' }, '可自由運用資金'),
    money(t.free, { class: `hero-num ${t.free < 0 ? 'neg' : ''}` }),
    h('dl', { class: 'formula' },
      row('總資金', money(t.totalFunds), '銀行、電子支付、現金帳戶合計'),
      t.creditDebt >= 0 ? row('− 信用卡未繳', money(t.creditDebt)) : row('＋ 信用卡溢繳', money(-t.creditDebt), '退款或多繳，可抵下期帳單'),
      row('− 預留資金', money(t.reserved), '財務目標的累積金額'),
      hasInvestment ? row('投資資產（另計）', money(t.investment), '不計入總資金') : null));

  const notices = renderOverviewNotices(ctx);
  if (unset.length) {
    notices.push(h('button', { type: 'button', class: 'notice', onclick: () => ctx.go('flow', { flowTab: 'accounts' }) },
      `有 ${unset.length} 個帳戶尚未設定初始餘額：${unset.map((a) => a.name).join('、')}。點此設定，總資金才會正確。`));
  }
  if (t.free < 0) {
    notices.push(h('p', { class: 'notice warn' }, '可自由運用資金為負數：目前的預留資金與信用卡未繳金額已超過總資金。'));
  }
  if (!repo.transactions.length) {
    notices.push(h('div', { class: 'notice plain' },
      h('p', {}, '還沒有任何交易。建議從最近一筆收入或支出開始記錄。'),
      h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => openTransactionForm(repo) }, '新增第一筆交易')));
  }

  // 本月收支
  const owner = state.overviewOwner;
  const s = monthlySummary(repo.transactions, repo.categoriesById, state.month, owner === 'all' ? null : owner);
  const ownerOpts = [{ value: 'all', label: '全部' }, { value: 'personal', label: '個人' }, { value: 'ciao', label: 'Ciao' }, { value: 'family', label: '家庭' }, { value: 'other', label: '其他' }];
  const monthSec = section(null,
    h('div', { class: 'row-between section-title-row' }, h('h2', { class: 'section-title' }, '收支'), monthNav(ctx)),
    segmented(ownerOpts, owner, (v) => ctx.setState({ overviewOwner: v }), { name: '資金歸屬篩選', small: true }),
    h('div', { class: 'stats3' },
      stat('收入', money(s.income)),
      stat('支出', money(s.expense)),
      stat('結餘', money(s.net, { colored: true }))),
    s.flow ? h('p', { class: 'muted small' }, `另有資金往來（不計收支）淨額 ${formatMoney(s.flow, { sign: true })}`) : null);

  // 歸屬金流
  const all = monthlySummary(repo.transactions, repo.categoriesById, state.month);
  const ownRows = Object.entries(OWNERSHIPS)
    .filter(([k]) => k !== 'other' || all.byOwnership.other.income || all.byOwnership.other.expense)
    .map(([k, o]) => {
      const v = all.byOwnership[k];
      return h('li', { class: 'own-row' },
        h('div', { class: 'own-name' }, o.short ?? o.label),
        h('div', { class: 'own-nums' },
          h('span', {}, h('small', {}, '收入 '), money(v.income)),
          h('span', {}, h('small', {}, '支出 '), money(v.expense)),
          h('span', {}, h('small', {}, '結餘 '), money(v.net, { colored: true }))));
    });
  const ownSec = section('個人・品牌・家庭金流', h('ul', { class: 'own-list' }, ownRows),
    h('p', { class: 'muted small' }, '各歸屬分開計算；家庭資金不會算進個人收入，轉帳、繳卡費與資金往來不計入收支。'));

  // 目標
  const goals = repo.goals.filter((g) => !g.archived);
  const goalSec = section('儲蓄目標進度',
    goals.length ? h('ul', { class: 'goal-mini' }, goals.map((g) => {
      const p = goalProgress(g, state.month);
      return h('li', { onclick: () => ctx.go('planning') },
        h('div', { class: 'row-between' }, h('span', {}, g.name, h('small', { class: 'tag' }, GOAL_TYPES[g.type].label)), h('span', { class: 'num' }, `${Math.floor(p.ratio * 100)}%`)),
        progressBar(p.ratio),
        h('div', { class: 'row-between muted small' }, h('span', {}, `${formatMoney(g.currentAmount)} / ${formatMoney(g.targetAmount)}`),
          h('span', {}, p.done ? '已達成' : p.etaMonth ? `預計 ${formatMonth(p.etaMonth)}` : '未設定每月提撥')));
    })) : emptyState('尚未設定目標', '先設定緊急預備金，通常是 3–6 個月的生活支出。',
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => ctx.go('planning') }, '前往財務規劃')));

  return h('div', { class: 'page' }, pageHeader('財務總覽', brandBadge()), hero, notices, monthSec, ownSec, goalSec);
}

function row(label, value, hint) {
  return h('div', { class: 'formula-row' }, h('dt', {}, label, hint ? h('small', {}, hint) : null), h('dd', {}, value));
}
function stat(label, value) {
  return h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, label), value);
}
