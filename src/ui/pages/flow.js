// 金流管理：交易、帳戶、分類、資料（匯入與備份）
import { h, money, segmented, select, emptyState } from '../dom.js';
import { pageHeader, monthNav, section } from '../common.js';
import { TX_TYPES, OWNERSHIPS, ACCOUNT_TYPES, CATEGORY_KINDS, BUDGET_GROUPS } from '../../core/constants.js';
import { monthOf } from '../../core/util.js';
import { computeTotals, monthlySummary } from '../../core/engine.js';
import { openTransactionForm, openAccountForm, openCategoryForm } from '../forms.js';
import { renderDataTab } from '../data-tools.js';

const TABS = [
  { value: 'tx', label: '交易' }, { value: 'accounts', label: '帳戶' },
  { value: 'categories', label: '分類' }, { value: 'data', label: '資料' },
];

export function renderFlow(ctx) {
  const tab = ctx.state.flowTab;
  const content = { tx: renderTx, accounts: renderAccounts, categories: renderCategories, data: renderDataTab }[tab](ctx);
  return h('div', { class: 'page' },
    pageHeader('金流管理', h('button', { type: 'button', class: 'btn btn-sm head-link', onclick: () => ctx.go('cards') }, '信用卡回饋 ›')),
    segmented(TABS, tab, (v) => ctx.setState({ flowTab: v }), { name: '金流管理分頁' }),
    content);
}

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
function dateHeading(d) {
  const [y, m, day] = d.split('-').map(Number);
  return `${m}月${day}日 週${WEEK[new Date(y, m - 1, day).getDay()]}`;
}

/** 交易對「整體資金」的顯示金額與語氣 */
function displayAmount(tx, cat) {
  switch (tx.type) {
    case 'income': return { v: tx.amount, tone: cat?.kind === 'flow' ? 'flowc' : 'pos', sign: true };
    case 'expense':
    case 'credit_spend': return { v: -tx.amount, tone: cat?.kind === 'flow' ? 'flowc' : '', sign: true };
    case 'credit_refund': return { v: tx.amount, tone: 'pos', sign: true };
    case 'adjustment': return { v: tx.amount, tone: 'muted', sign: true };
    default: return { v: tx.amount, tone: 'muted', sign: false };
  }
}

export function txCard(repo, tx, accById, catById) {
  const cat = catById.get(tx.categoryId);
  const acc = accById.get(tx.accountId);
  const to = accById.get(tx.toAccountId);
  const title = tx.type === 'transfer' || tx.type === 'credit_payment'
    ? `${acc?.name ?? '?'} → ${to?.name ?? '?'}` : (cat?.name ?? TX_TYPES[tx.type].label);
  const meta = [];
  if (tx.type === 'transfer' || tx.type === 'credit_payment') meta.push(cat?.name ?? TX_TYPES[tx.type].label);
  else meta.push(acc?.name ?? '?');
  if (['credit_spend', 'credit_refund', 'adjustment'].includes(tx.type)) meta.push(TX_TYPES[tx.type].label);
  if (cat?.kind === 'flow') meta.push('不計收支');
  const d = displayAmount(tx, cat);
  return h('li', {},
    h('button', { type: 'button', class: 'tx-card', onclick: () => openTransactionForm(repo, tx) },
      h('div', { class: 'tx-main' },
        h('div', { class: 'tx-title' }, title),
        h('div', { class: 'tx-meta' }, meta.join('・'),
          tx.type !== 'adjustment' ? h('span', { class: `own own-${tx.ownership}` }, OWNERSHIPS[tx.ownership]?.short ?? OWNERSHIPS[tx.ownership]?.label) : null),
        tx.note ? h('div', { class: 'tx-note' }, tx.note) : null),
      money(d.v, { tone: d.tone, sign: d.sign, class: 'tx-amt' })));
}

function renderTx(ctx) {
  const { repo, state } = ctx;
  // v1.2.3：篩選中的帳戶被刪除（或還原後不存在）時回到「所有帳戶」，避免選單顯示「所有帳戶」但列表空白。
  // 封存帳戶仍存在，可繼續查看其歷史交易。
  if (state.flowAccount !== 'all' && !repo.accounts.some((a) => a.id === state.flowAccount)) state.flowAccount = 'all';
  const accById = repo.accountsById, catById = repo.categoriesById;
  const q = state.flowQuery.trim().toLowerCase();
  const list = repo.transactions.filter((t) => monthOf(t.date) === state.month
    && (state.flowAccount === 'all' || t.accountId === state.flowAccount || t.toAccountId === state.flowAccount)
    && (state.flowOwner === 'all' || t.ownership === state.flowOwner)
    && (!q || (t.note ?? '').toLowerCase().includes(q) || (catById.get(t.categoryId)?.name ?? '').toLowerCase().includes(q)));

  const s = monthlySummary(list, catById, state.month);
  const groups = new Map();
  for (const t of list) { if (!groups.has(t.date)) groups.set(t.date, []); groups.get(t.date).push(t); }

  const accOpts = [{ value: 'all', label: '所有帳戶' }, ...repo.accounts.map((a) => ({ value: a.id, label: a.name }))];
  const ownOpts = [{ value: 'all', label: '所有歸屬' }, ...Object.entries(OWNERSHIPS).map(([value, o]) => ({ value, label: o.short ?? o.label }))];
  let timer;
  const searchEl = h('input', {
    type: 'search', placeholder: '搜尋備註或分類', value: state.flowQuery, 'aria-label': '搜尋',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => ctx.setState({ flowQuery: e.target.value }, { keepFocus: 'search' }), 250); },
  });
  searchEl.dataset.focusKey = 'search';

  return h('div', {},
    h('div', { class: 'row-center section-title-row' }, monthNav(ctx)),
    h('div', { class: 'filters' },
      select(accOpts, state.flowAccount, { 'aria-label': '帳戶篩選', onchange: (e) => ctx.setState({ flowAccount: e.target.value }) }),
      select(ownOpts, state.flowOwner, { 'aria-label': '歸屬篩選', onchange: (e) => ctx.setState({ flowOwner: e.target.value }) }),
      searchEl),
    list.length ? h('p', { class: 'muted small list-sum' }, `${list.length} 筆・收入 `, money(s.income), '・支出 ', money(s.expense)) : null,
    list.length
      ? [...groups].map(([date, txs]) => h('section', { class: 'day' },
        h('h3', { class: 'day-head' }, dateHeading(date)),
        h('ul', { class: 'tx-list' }, txs.map((t) => txCard(repo, t, accById, catById)))))
      : emptyState(repo.transactions.length ? '這個月沒有符合條件的交易' : '還沒有交易', '點右下角「＋」開始記錄，或到「資料」分頁匯入 CSV。'));
}

function renderAccounts(ctx) {
  const { repo } = ctx;
  const t = computeTotals(repo.accounts, repo.transactions, repo.goals);
  const bal = t.balances;
  const groups = Object.entries(ACCOUNT_TYPES).map(([type, info]) => {
    const accs = repo.accounts.filter((a) => a.type === type);
    if (!accs.length) return null;
    const sum = accs.reduce((s, a) => s + bal.get(a.id), 0);
    return section(null,
      h('div', { class: 'row-between group-head' }, h('h2', { class: 'section-title' }, type === 'credit' ? '信用卡（未繳金額）' : info.label), money(sum, { class: 'muted' })),
      h('ul', { class: 'acc-list' }, accs.map((a) => h('li', {},
        h('button', { type: 'button', class: `acc-row ${a.archived ? 'archived' : ''}`, onclick: () => openAccountForm(repo, a) },
          h('div', {}, h('div', { class: 'acc-name' }, a.name, a.archived ? h('small', { class: 'tag' }, '已封存') : null),
            a.purpose ? h('div', { class: 'muted small' }, a.purpose) : null,
            a.balanceSet === false ? h('div', { class: 'warn-text small' }, '尚未設定初始餘額') : null),
          money(bal.get(a.id), { class: 'acc-bal' }))))));
  });
  return h('div', {},
    h('div', { class: 'summary-strip' },
      h('div', {}, h('small', {}, '總資金'), money(t.totalFunds)),
      h('div', {}, h('small', {}, '信用卡未繳'), money(t.creditDebt)),
      t.investment ? h('div', {}, h('small', {}, '投資資產'), money(t.investment)) : null),
    groups,
    h('button', { type: 'button', class: 'btn btn-block', onclick: () => openAccountForm(repo) }, '＋ 新增帳戶（含信用卡、投資帳戶）'),
    h('p', { class: 'muted small' }, '帳戶餘額＝初始餘額＋所有交易。數字對不上時，點帳戶後選「對帳」輸入實際餘額。'));
}

function renderCategories(ctx) {
  const { repo } = ctx;
  const used = new Set(repo.transactions.map((t) => t.categoryId));
  const kinds = ['expense', 'income', 'flow'];
  return h('div', {},
    kinds.map((k) => section(CATEGORY_KINDS[k] + (k === 'flow' ? '（影響餘額，不計收支）' : ''),
      h('ul', { class: 'cat-list' }, repo.categories.filter((c) => c.kind === k).map((c) => h('li', {},
        h('button', { type: 'button', class: 'cat-chip', onclick: () => openCategoryForm(repo, c) }, c.name,
          k === 'expense' && c.budgetGroup && c.budgetGroup !== 'living' ? h('small', {}, BUDGET_GROUPS[c.budgetGroup].label) : null,
          used.has(c.id) ? null : null)))),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => openCategoryForm(repo, null, k) }, `＋ 新增${CATEGORY_KINDS[k]}分類`))),
    h('p', { class: 'muted small' }, '轉帳、信用卡繳款、投資買進／賣出與餘額調整使用系統分類，會自動套用。'));
}
