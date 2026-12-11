// 各種輸入表單（以底部面板呈現）
import { h, select, segmented, field, money } from './dom.js';
import { openSheet, confirmDialog, attempt } from './sheet.js';
import {
  ACCOUNT_TYPES, TX_TYPES, OWNERSHIPS, BUDGET_GROUPS, GOAL_TYPES, CATEGORY_KINDS, isCreditAccount,
} from '../core/constants.js';
import { parseAmount, todayStr, formatMoney, formatMonth } from '../core/util.js';
import { accountLedger, goalProgress } from '../core/engine.js';
import { canChangeAccountType } from '../db/repo.js';

// 只記住上次使用的交易類型與帳戶；資金歸屬每次預設「個人」，避免誤標成品牌或家庭
const memory = { account: {}, type: 'expense' };

const amountInput = (value, { allowNegative = false, placeholder = '0' } = {}) => h('input', {
  type: 'text', inputmode: allowNegative ? 'text' : 'numeric', autocomplete: 'off', class: 'input-amount',
  placeholder, value: value == null ? '' : String(value),
});
const ownershipOptions = Object.entries(OWNERSHIPS).map(([value, o]) => ({ value, label: o.short ?? o.label }));

export function accountOptions(repo, filter, current) {
  return repo.accounts
    .filter((a) => filter(a) && (!a.archived || a.id === current))
    .map((a) => ({ value: a.id, label: a.name + (a.archived ? '（已封存）' : '') }));
}

const RULE = {
  income: { acc: 'nonCredit', cats: ['income', 'flow'] },
  expense: { acc: 'nonCredit', cats: ['expense', 'flow'] },
  transfer: { acc: 'nonCredit', to: 'nonCredit' },
  credit_spend: { acc: 'credit', cats: ['expense', 'flow'] },
  credit_payment: { acc: 'nonCredit', to: 'credit' },
  credit_refund: { acc: 'credit', cats: ['expense', 'flow'] },
  adjustment: { acc: 'any' },
};
const accFilter = (rule) => (a) => rule === 'any' ? true : rule === 'credit' ? isCreditAccount(a) : !isCreditAccount(a);

function categoryOptions(repo, kinds) {
  return kinds.map((k) => ({
    group: CATEGORY_KINDS[k] + (k === 'flow' ? '（不計收支）' : ''),
    options: repo.categories.filter((c) => c.kind === k).map((c) => ({ value: c.id, label: c.name })),
  }));
}

/** 新增／編輯交易 */
export function openTransactionForm(repo, existing = null, preset = {}) {
  const isEdit = !!existing;
  const s = {
    type: existing?.type ?? preset.type ?? memory.type,
    amount: existing?.amount ?? null,
    date: existing?.date ?? preset.date ?? todayStr(),
    accountId: existing?.accountId ?? preset.accountId ?? null,
    toAccountId: existing?.toAccountId ?? null,
    categoryId: existing?.categoryId ?? null,
    ownership: existing?.ownership ?? preset.ownership ?? 'personal',
    note: existing?.note ?? '',
  };
  const body = h('div', { class: 'form' });
  const errorBox = h('p', { class: 'form-error', role: 'alert' });

  let amountEl, actualEl, accEl, toEl, catEl, dateEl, noteEl;

  function render() {
    const rule = RULE[s.type];
    const accOpts = accountOptions(repo, accFilter(rule.acc), s.accountId);
    if (!accOpts.some((o) => o.value === s.accountId)) s.accountId = memory.account[rule.acc] && accOpts.some((o) => o.value === memory.account[rule.acc]) ? memory.account[rule.acc] : accOpts[0]?.value ?? null;
    const parts = [];
    if (!isEdit) {
      parts.push(h('div', { class: 'chips' }, Object.entries(TX_TYPES).map(([value, t]) => h('button', {
        type: 'button', class: `chip ${s.type === value ? 'on' : ''}`, 'aria-pressed': String(s.type === value),
        onclick: () => { readInputs(); s.type = value; s.categoryId = null; render(); },
      }, t.label))));
    } else {
      parts.push(h('p', { class: 'muted' }, `類型：${TX_TYPES[s.type].label}`));
    }

    if (s.type === 'adjustment' && !isEdit) {
      const cur = s.accountId ? repo.balances().get(s.accountId) : 0;
      const acc = repo.accountsById.get(s.accountId);
      actualEl = amountInput(null, { allowNegative: true, placeholder: String(cur ?? 0) });
      parts.push(h('p', { class: 'hint-box' }, '輸入帳戶目前的實際餘額，系統會自動建立差額調整，不計入收入或支出。'));
      accEl = select(accOpts, s.accountId, { onchange: (e) => { readInputs(); s.accountId = e.target.value; render(); } });
      parts.push(field('帳戶', accEl));
      parts.push(h('p', { class: 'muted' }, `系統計算${isCreditAccount(acc) ? '負債' : '餘額'}：`, money(cur ?? 0)));
      parts.push(field(isCreditAccount(acc) ? '實際負債' : '實際餘額', actualEl));
    } else {
      amountEl = amountInput(s.amount, { allowNegative: s.type === 'adjustment' });
      parts.push(field(s.type === 'adjustment' ? '調整金額（減少請輸入負數）' : '金額', amountEl));
      if (!accOpts.length) {
        parts.push(h('p', { class: 'hint-box warn' }, rule.acc === 'credit' ? '尚未建立信用卡帳戶，請先到「金流管理 › 帳戶」新增信用卡。' : '尚未建立帳戶。'));
      }
      accEl = select(accOpts, s.accountId, {
        onchange: (e) => {
          s.accountId = e.target.value;
          // B5：轉帳時立即更新轉入帳戶選單；原本選的轉入帳戶若因此失效就清除
          if (s.type === 'transfer') {
            readInputs();
            if (s.toAccountId === s.accountId) s.toAccountId = '';
            render();
          }
        },
      });
      const accLabel = { transfer: '轉出帳戶', credit_payment: '扣款帳戶', credit_spend: '信用卡', credit_refund: '信用卡' }[s.type] ?? '帳戶';
      parts.push(field(accLabel, accEl));
      if (rule.to) {
        let toOpts = accountOptions(repo, accFilter(rule.to), s.toAccountId).filter((o) => o.value !== s.accountId || rule.to === 'credit');
        if (s.toAccountId === '') {
          // 使用者改了轉出帳戶，原本的轉入帳戶失效：保持未選取，請使用者重新選擇
          toOpts = [{ value: '', label: '請選擇轉入帳戶', disabled: true }, ...toOpts];
        } else if (!toOpts.some((o) => o.value === s.toAccountId)) {
          s.toAccountId = toOpts.find((o) => o.value !== s.accountId)?.value ?? null; // 開啟表單時的預設值
        }
        toEl = select(toOpts, s.toAccountId, { onchange: (e) => { s.toAccountId = e.target.value; } });
        parts.push(field(s.type === 'credit_payment' ? '繳款的信用卡' : '轉入帳戶', toEl,
          s.type === 'transfer' ? '轉入投資帳戶視為資產轉換，不計入支出。' : '繳款只減少銀行餘額與卡債，不重複計入支出。'));
      }
    }
    if (rule.cats) {
      const opts = categoryOptions(repo, rule.cats);
      const all = opts.flatMap((g) => g.options);
      if (!all.some((o) => o.value === s.categoryId)) s.categoryId = all[0]?.value ?? null;
      catEl = select(opts, s.categoryId, { onchange: (e) => { s.categoryId = e.target.value; } });
      parts.push(field('分類', catEl, s.type === 'credit_refund' ? '退款會沖減這個分類的支出。' : null));
    } else catEl = null;
    if (s.type !== 'adjustment') {
      parts.push(h('div', { class: 'field' }, h('span', { class: 'field-label' }, '資金歸屬'),
        segmented(ownershipOptions, s.ownership, (v) => { s.ownership = v; }, { name: '資金歸屬', small: true })));
    }
    dateEl = h('input', { type: 'date', value: s.date, required: true });
    parts.push(field('日期', dateEl));
    noteEl = h('input', { type: 'text', value: s.note, maxlength: 500, placeholder: '選填' });
    parts.push(field('備註', noteEl));
    parts.push(errorBox);
    body.replaceChildren(...parts);
  }

  function readInputs() {
    if (amountEl?.isConnected) {
      const v = parseAmount(amountEl.value, { allowNegative: s.type === 'adjustment' });
      s.amount = v ?? (amountEl.value.trim() ? NaN : null);
    }
    if (dateEl?.isConnected) s.date = dateEl.value;
    if (noteEl?.isConnected) s.note = noteEl.value;
  }

  async function save() {
    readInputs();
    errorBox.textContent = '';
    const rule = RULE[s.type];
    if (s.type === 'adjustment' && !isEdit) {
      const actual = parseAmount(actualEl.value, { allowNegative: true });
      if (actual == null) { errorBox.textContent = '請輸入整數金額'; return; }
      const ok = await attempt(async () => {
        const r = await repo.reconcileBalance(s.accountId, actual, s.date, s.note);
        if (r === null) throw new Error('實際餘額與系統計算相同，不需要調整');
      }, '已建立餘額調整');
      if (ok) sheet.close();
      return;
    }
    if (s.amount == null || Number.isNaN(s.amount)) { errorBox.textContent = '請輸入整數金額（不含小數）'; return; }
    const input = { ...s };
    if (!rule.to) delete input.toAccountId;
    const ok = await attempt(() => (isEdit ? repo.updateTransaction(existing.id, input) : repo.addTransaction(input)), isEdit ? '已更新' : '已新增');
    if (ok) {
      memory.type = s.type; memory.account[rule.acc] = s.accountId;
      sheet.close();
    }
  }

  render();
  const footer = [
    isEdit ? h('button', {
      type: 'button', class: 'btn btn-danger-text', onclick: async () => {
        if (await confirmDialog('確定刪除這筆交易？帳戶餘額會重新計算。', { okText: '刪除', danger: true })) {
          if (await attempt(() => repo.deleteTransaction(existing.id), '已刪除')) sheet.close();
        }
      },
    }, '刪除') : null,
    h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
  ];
  const sheet = openSheet({ title: isEdit ? '編輯交易' : '新增交易', body, footer });
  setTimeout(() => (amountEl?.isConnected ? amountEl : actualEl)?.focus({ preventScroll: true }), 50);
  return sheet;
}

/** 新增／編輯帳戶，包含對帳與明細 */
export function openAccountForm(repo, existing = null) {
  const isEdit = !!existing;
  const nameEl = h('input', { type: 'text', value: existing?.name ?? '', maxlength: 40, placeholder: '例如：台新 Richart' });
  // B4：已有交易的帳戶，只能在同一大類內切換類型
  const typeLocked = isEdit && repo.accountHasTransactions(existing.id);
  const typeEl = select(Object.entries(ACCOUNT_TYPES).map(([value, t]) => ({
    value, label: t.label + (typeLocked && !canChangeAccountType(existing.type, value) ? '（已有交易，不可切換）' : ''),
    disabled: typeLocked && !canChangeAccountType(existing.type, value),
  })), existing?.type ?? 'bank');
  const purposeEl = h('input', { type: 'text', value: existing?.purpose ?? '', maxlength: 60, placeholder: '例如：薪轉、品牌收款、生活費' });
  const initEl = amountInput(existing?.balanceSet === false ? null : existing?.initialBalance, { allowNegative: true });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const initHint = () => (typeEl.value === 'credit' ? '信用卡請輸入目前「未繳金額」（欠款為正數）。' : '開始記帳當天的帳戶餘額。');
  const hintEl = h('span', { class: 'field-hint' }, initHint());
  typeEl.addEventListener('change', () => { hintEl.textContent = initHint(); });

  const parts = [
    field('名稱', nameEl, '請勿輸入完整帳號或卡號。'),
    field('類型', typeEl, typeLocked ? '此帳戶已有交易紀錄，不能在一般帳戶、投資帳戶、信用卡之間切換類型，以免歷史紀錄被重新分類。' : null),
    field('用途', purposeEl),
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, '初始餘額'), initEl, hintEl),
    err,
  ];

  if (isEdit) {
    const bal = repo.balances().get(existing.id);
    const credit = isCreditAccount(existing);
    parts.push(h('div', { class: 'subsection' },
      h('div', { class: 'row-between' }, h('span', {}, credit ? '目前負債' : '目前餘額'), money(bal, { class: 'strong' })),
      h('button', { type: 'button', class: 'btn btn-block', onclick: () => openTransactionForm(repo, null, { type: 'adjustment', accountId: existing.id }) }, '對帳：輸入實際餘額')));
    const rows = accountLedger(existing.id, repo.transactions).slice(0, 20);
    const cats = repo.categoriesById;
    parts.push(h('div', { class: 'subsection' }, h('h3', {}, '最近交易'),
      rows.length ? h('ul', { class: 'mini-list' }, rows.map(({ tx, delta }) => h('li', { onclick: () => openTransactionForm(repo, tx) },
        h('span', {}, h('span', { class: 'muted small' }, tx.date.slice(5).replace('-', '/') + ' '), cats.get(tx.categoryId)?.name ?? TX_TYPES[tx.type].label),
        money(credit ? -delta : delta, { colored: true, sign: true })))) : h('p', { class: 'muted' }, '尚無交易')));
  }

  async function save() {
    err.textContent = '';
    const raw = initEl.value.trim();
    const init = raw === '' ? null : parseAmount(raw, { allowNegative: true });
    if (raw !== '' && init == null) { err.textContent = '初始餘額請輸入整數'; return; }
    const input = { id: existing?.id, name: nameEl.value, type: typeEl.value, purpose: purposeEl.value.trim() };
    if (init != null) input.initialBalance = init;
    else if (!isEdit) { input.initialBalance = 0; }
    const ok = await attempt(async () => {
      const acc = await repo.saveAccount(input);
      if (init == null && !isEdit) await repo.saveAccount({ id: acc.id, balanceSet: false });
    }, isEdit ? '已更新帳戶' : '已新增帳戶');
    if (ok) sheet.close();
  }

  const footer = [
    isEdit ? h('button', {
      type: 'button', class: 'btn btn-danger-text', onclick: async () => {
        if (repo.accountHasTransactions(existing.id)) {
          const archive = !existing.archived;
          if (await confirmDialog(archive ? '此帳戶已有交易，無法刪除。要改為封存嗎？封存後不會出現在新增交易選單，但餘額仍會計入。' : '要取消封存這個帳戶嗎？', { okText: archive ? '封存' : '取消封存' })) {
            if (await attempt(() => repo.saveAccount({ id: existing.id, archived: archive }), archive ? '已封存' : '已取消封存')) sheet.close();
          }
        } else if (await confirmDialog(`確定刪除「${existing.name}」？`, { okText: '刪除', danger: true })) {
          if (await attempt(() => repo.deleteAccount(existing.id), '已刪除')) sheet.close();
        }
      },
    }, existing.archived ? '取消封存' : (repo.accountHasTransactions(existing.id) ? '封存' : '刪除')) : null,
    h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
  ];
  const sheet = openSheet({ title: isEdit ? '帳戶設定' : '新增帳戶', body: h('div', { class: 'form' }, parts), footer });
  return sheet;
}

/** 新增／編輯分類 */
export function openCategoryForm(repo, existing = null, kind = 'expense') {
  const isEdit = !!existing;
  const s = { kind: existing?.kind ?? kind };
  const nameEl = h('input', { type: 'text', value: existing?.name ?? '', maxlength: 20 });
  const groupEl = select(Object.entries(BUDGET_GROUPS).filter(([k]) => !['family', 'ciao', 'saving'].includes(k)).map(([value, g]) => ({ value, label: g.label })), existing?.budgetGroup ?? 'living');
  const groupField = field('預算項目（個人／其他歸屬時）', groupEl, '歸屬為家庭或 Ciao 品牌的支出，會自動算進「家庭支出」或「Ciao 品牌營運」。');
  const updateGroup = () => { groupField.hidden = s.kind !== 'expense'; };
  const kindOpts = ['income', 'expense', 'flow'].map((k) => ({ value: k, label: CATEGORY_KINDS[k] }));
  const body = h('div', { class: 'form' },
    field('名稱', nameEl),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, '種類'),
      segmented(kindOpts, s.kind, (v) => { s.kind = v; updateGroup(); }, { name: '分類種類', small: true }),
      h('span', { class: 'field-hint' }, '「資金往來」會影響帳戶餘額，但不計入收入或支出，例如朋友還款、代墊。')),
    groupField);
  updateGroup();
  const save = async () => {
    const input = { id: existing?.id, name: nameEl.value, kind: s.kind };
    if (s.kind === 'expense') input.budgetGroup = groupEl.value; else input.budgetGroup = undefined;
    if (await attempt(() => repo.saveCategory(input), '已儲存分類')) sheet.close();
  };
  const footer = [
    isEdit ? h('button', {
      type: 'button', class: 'btn btn-danger-text', onclick: async () => {
        if (await confirmDialog(`確定刪除分類「${existing.name}」？`, { okText: '刪除', danger: true })) {
          if (await attempt(() => repo.deleteCategory(existing.id), '已刪除')) sheet.close();
        }
      },
    }, '刪除') : null,
    h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
  ];
  const sheet = openSheet({ title: isEdit ? '編輯分類' : '新增分類', body, footer });
}

/** 設定某個預算項目的每月金額 */
/** 設定某個預算項目在指定月份的金額（只影響該月份，B6） */
export function openBudgetForm(repo, group, current, month, info = {}) {
  const el = amountInput(current ?? null);
  const err = h('p', { class: 'form-error', role: 'alert' });
  const save = async () => {
    const v = parseAmount(el.value);
    if (v == null) { err.textContent = '請輸入 0 以上的整數'; return; }
    if (await attempt(() => repo.setBudget(group, v, month), '已更新預算')) sheet.close();
  };
  const hint = info.source === 'inherited'
    ? `目前沿用 ${formatMonth(info.fromMonth)} 的設定。儲存後只會改變 ${formatMonth(month)}，其他月份不受影響。`
    : `只會修改 ${formatMonth(month)} 的預算，其他月份不受影響；之後尚未設定的月份會沿用這個金額。`;
  const sheet = openSheet({
    title: `${BUDGET_GROUPS[group].label}・${formatMonth(month)}`,
    body: h('div', { class: 'form' }, field('每月預算', el, hint), err),
    footer: [h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存')],
  });
  setTimeout(() => el.focus({ preventScroll: true }), 50);
}

/** 新增／編輯財務目標 */
export function openGoalForm(repo, existing = null, currentMonth) {
  const isEdit = !!existing;
  const s = { type: existing?.type ?? (repo.goals.some((g) => g.type === 'emergency') ? 'saving' : 'emergency') };
  const nameEl = h('input', { type: 'text', maxlength: 30, value: existing?.name ?? (s.type === 'emergency' ? '緊急預備金' : '') });
  const targetEl = amountInput(existing?.targetAmount);
  const currentEl = amountInput(existing?.currentAmount ?? null);
  const monthlyEl = amountInput(existing?.monthlyContribution ?? null);
  const err = h('p', { class: 'form-error', role: 'alert' });
  const parts = [
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, '目標類型'),
      segmented(Object.entries(GOAL_TYPES).map(([value, g]) => ({ value, label: g.label })), s.type, (v) => { s.type = v; }, { name: '目標類型', small: true })),
    field('名稱', nameEl),
    field('目標金額', targetEl),
    field('目前累積金額', currentEl, '已經為這個目標存下的金額。累積金額會計入「預留資金」，不會從帳戶扣錢。'),
    field('每月提撥金額', monthlyEl, '用來估算預計完成時間。'),
    err,
  ];
  if (isEdit && existing.log?.length) {
    parts.push(h('div', { class: 'subsection' }, h('h3', {}, '提撥紀錄'),
      h('ul', { class: 'mini-list' }, existing.log.slice().reverse().slice(0, 30).map((e) => h('li', {},
        h('span', {}, h('span', { class: 'muted small' }, e.date + ' '), e.note || (e.amount > 0 ? '提撥' : '支用')),
        money(e.amount, { colored: true, sign: true }))))));
  }
  const save = async () => {
    const target = parseAmount(targetEl.value);
    const cur = currentEl.value.trim() === '' ? 0 : parseAmount(currentEl.value);
    const monthly = monthlyEl.value.trim() === '' ? 0 : parseAmount(monthlyEl.value);
    if (target == null || cur == null || monthly == null) { err.textContent = '金額請輸入 0 以上的整數'; return; }
    const input = { id: existing?.id, type: s.type, name: nameEl.value, targetAmount: target, currentAmount: cur, monthlyContribution: monthly };
    if (await attempt(() => repo.saveGoal(input), '已儲存目標')) sheet.close();
  };
  const footer = [
    isEdit ? h('button', {
      type: 'button', class: 'btn btn-danger-text', onclick: async () => {
        if (await confirmDialog(`確定刪除目標「${existing.name}」？它的累積金額將不再計入預留資金。`, { okText: '刪除', danger: true })) {
          if (await attempt(() => repo.deleteGoal(existing.id), '已刪除')) sheet.close();
        }
      },
    }, '刪除') : null,
    h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
  ];
  const sheet = openSheet({ title: isEdit ? '編輯目標' : '新增目標', body: h('div', { class: 'form' }, parts), footer });
}

/** 目標提撥或支用 */
export function openGoalEntryForm(repo, goal, mode = 'deposit', currentMonth) {
  const el = amountInput(mode === 'deposit' && goal.monthlyContribution ? goal.monthlyContribution : null);
  const dateEl = h('input', { type: 'date', value: todayStr() });
  const noteEl = h('input', { type: 'text', maxlength: 100, placeholder: '選填' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const p = goalProgress(goal, currentMonth);
  const save = async () => {
    const v = parseAmount(el.value);
    if (!v) { err.textContent = '請輸入大於 0 的整數'; return; }
    const amt = mode === 'deposit' ? v : -v;
    if (await attempt(() => repo.addGoalEntry(goal.id, amt, dateEl.value, noteEl.value.trim()), mode === 'deposit' ? '已提撥' : '已記錄支用')) sheet.close();
  };
  const sheet = openSheet({
    title: `${goal.name}・${mode === 'deposit' ? '提撥' : '支用'}`,
    body: h('div', { class: 'form' },
      h('p', { class: 'hint-box' }, mode === 'deposit'
        ? '提撥只是把資金標記為這個目標的預留資金，不會移動帳戶裡的錢。若實際把錢轉到別的帳戶，請另外記一筆帳戶轉帳。'
        : '支用會減少這個目標的累積金額。實際花費請另外記一筆支出。'),
      h('p', { class: 'muted' }, `目前累積 ${formatMoney(goal.currentAmount)}，尚差 ${formatMoney(p.remaining)}`),
      field('金額', el), field('日期', dateEl), field('備註', noteEl), err),
    footer: [h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存')],
  });
  setTimeout(() => el.focus({ preventScroll: true }), 50);
}

export const monthLabel = formatMonth;
