// 信用卡回饋（Phase 2）的表單面板：信用卡、優惠方案、回饋紀錄、退款
import { h, select, segmented, field, money } from './dom.js';
import { openSheet, confirmDialog, attempt, toast } from './sheet.js';
import { parseAmount, todayStr, uuid } from '../core/util.js';
import {
  REWARD_TYPES, SOURCE_TYPES, OFFER_KINDS, STACKING, COMBINABLE, ROUNDING, CAP_PERIODS, WEEKDAYS,
  parseRate, formatRate, offerIssues, offerStatus, STATUS_LABELS, unitLabel, computeCard, recordsFromResult,
} from '../core/rewards.js';

const text = (value, attrs = {}) => h('input', { type: 'text', value: value ?? '', ...attrs });
const num = (value, attrs = {}) => h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', value: value == null ? '' : String(value), ...attrs });
const check = (label, checked, hint) => {
  const input = h('input', { type: 'checkbox', checked: !!checked });
  const el = h('label', { class: 'check' }, input, h('span', {}, label, hint ? h('small', { class: 'muted block' }, hint) : null));
  el.input = input;
  return el;
};
const opts = (obj) => Object.entries(obj).map(([value, label]) => ({ value, label: typeof label === 'string' ? label : label.label }));
const list = (s) => String(s ?? '').split(/[、,，;；\n]/).map((x) => x.trim()).filter(Boolean);
const optionalInt = (el, label, errors, min = 0) => {
  const raw = el.value.trim();
  if (raw === '') return null;
  const v = parseAmount(raw);
  if (v == null || v < min) { errors.push(`${label}請輸入${min > 0 ? '大於 0' : '0 以上'}的整數`); return null; }
  return v;
};
export const cardLabel = (c) => (c ? (c.alias || `${c.bank} ${c.name}`) : '（已刪除的卡片）');

/** 多選籤（消費類別、星期） */
function multiChips(options, selected, name) {
  const set = new Set(selected);
  const wrap = h('div', { class: 'chips', role: 'group', 'aria-label': name });
  const render = () => wrap.replaceChildren(...options.map((o) => h('button', {
    type: 'button', class: `chip ${set.has(o.value) ? 'on' : ''}`, 'aria-pressed': String(set.has(o.value)),
    onclick: () => { if (set.has(o.value)) set.delete(o.value); else set.add(o.value); render(); },
  }, o.label)));
  render();
  wrap.values = () => options.map((o) => o.value).filter((v) => set.has(v));
  return wrap;
}

// =====================================================================
// 信用卡
// =====================================================================
export function openCardForm(repo, existing = null, onOpenOffer) {
  const isEdit = !!existing;
  const bank = text(existing?.bank, { maxlength: 40, placeholder: '例如：國泰世華' });
  const name = text(existing?.name, { maxlength: 60, placeholder: '例如：CUBE 卡' });
  const alias = text(existing?.alias, { maxlength: 30, placeholder: '方便辨識，例如：日常刷卡' });
  const last4 = num(existing?.last4, { maxlength: 4, placeholder: '選填' });
  const fee = text(existing?.annualFee, { maxlength: 60, placeholder: '選填，例如：首年免年費' });
  const note = text(existing?.note, { maxlength: 500, placeholder: '選填' });
  const creditAccounts = repo.accounts.filter((a) => a.type === 'credit');
  const acc = select([{ value: '', label: '不連結' }, ...creditAccounts.map((a) => ({ value: a.id, label: a.name + (a.archived ? '（已封存）' : '') }))], existing?.accountId ?? '');
  const active = check('啟用', existing ? existing.active : true, '停用的卡片不列入推薦，歷史回饋紀錄會保留');
  const primary = check('主要推薦卡', existing?.primary, '只會有一張主要推薦卡；回饋相同時仍會並列顯示，不會強制選它');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const parts = [
    h('p', { class: 'hint-box' }, '這裡管理的是「信用卡產品」與它的優惠，和「帳戶」中記錄欠款的信用卡帳戶不同。連結帳戶後，可以從該帳戶的信用卡消費建立回饋紀錄。'),
    field('發卡銀行', bank), field('信用卡名稱', name), field('卡片別名', alias),
    field('卡片末四碼', last4, '只保存末四碼，請勿輸入完整卡號'),
    field('年費資訊', fee), field('備註', note),
    field('連結的信用卡帳戶', acc, creditAccounts.length ? null : '尚未建立信用卡帳戶；可以先不連結'),
    active, primary, err,
  ];
  if (isEdit) {
    const offers = repo.offers.filter((o) => o.cardId === existing.id);
    const today = todayStr();
    parts.push(h('div', { class: 'subsection' }, h('h3', {}, `優惠方案（${offers.length}）`),
      offers.length ? h('ul', { class: 'mini-list' }, offers.map((o) => h('li', { class: 'clickable', onclick: () => { sheet.close(); onOpenOffer?.(existing.id, o); } },
        h('span', {}, o.name, h('small', { class: 'tag' }, STATUS_LABELS[offerStatus(o, today)]), offerIssues(o).length ? h('small', { class: 'tag warn' }, '條件待確認') : null),
        h('span', { class: 'num' }, formatRate(o.rateBp))))) : h('p', { class: 'muted small' }, '還沒有優惠方案'),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { sheet.close(); onOpenOffer?.(existing.id, null); } }, '＋ 新增優惠')));
  }
  const save = async () => {
    err.textContent = '';
    const input = { id: existing?.id, bank: bank.value, name: name.value, alias: alias.value, last4: last4.value.trim(), annualFee: fee.value, note: note.value, accountId: acc.value || null, active: active.input.checked, primary: primary.input.checked };
    if (await attempt(() => repo.saveCard(input), isEdit ? '已更新信用卡' : '已新增信用卡')) sheet.close();
  };
  const footer = [
    isEdit ? h('button', {
      type: 'button', class: 'btn btn-danger-text', onclick: async () => {
        if (await confirmDialog(`確定刪除「${cardLabel(existing)}」？`, { okText: '刪除', danger: true, detail: '有優惠或回饋紀錄的卡片無法刪除，可以改為停用。' })) {
          if (await attempt(() => repo.deleteCard(existing.id), '已刪除信用卡')) sheet.close();
        }
      },
    }, '刪除') : null,
    h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
  ];
  const sheet = openSheet({ title: isEdit ? '信用卡設定' : '新增信用卡', body: h('div', { class: 'form' }, parts), footer });
  return sheet;
}

// =====================================================================
// 優惠方案
// =====================================================================
export function openOfferForm(repo, cardId, existing = null) {
  const isEdit = !!existing;
  const o = existing ?? repo.buildOffer({ cardId, name: '' });
  const card = repo.cardsById.get(cardId);
  const s = { kind: o.kind, status: o.status };
  const expenseCats = repo.categories.filter((c) => c.kind === 'expense').map((c) => ({ value: c.id, label: c.name }));

  const name = text(o.name, { maxlength: 60, placeholder: '例如：行動支付加碼' });
  const desc = h('textarea', { rows: 2, maxlength: 1000, placeholder: '選填' }, o.description ?? '');
  const rate = text(o.rateBp ? String(o.rateBp / 100) : '', { inputmode: 'decimal', placeholder: '例如 3.5', class: 'input-amount' });
  const rewardType = select(opts(REWARD_TYPES), o.rewardType);
  const pointValue = text(o.pointValue ?? '', { inputmode: 'decimal', placeholder: '例如 1（每點折合新台幣 1 元）' });
  const valueConfirmed = check('每單位價值已確認', o.rewardType !== 'cash' && o.valueConfirmed, '未確認時不換算成現金，推薦時標示「價值待確認」');
  const valueBox = h('div', { class: 'form' }, field('每單位價值（新台幣）', pointValue), valueConfirmed);
  const toggleValue = () => { valueBox.hidden = rewardType.value === 'cash'; };
  rewardType.addEventListener('change', toggleValue);
  const start = h('input', { type: 'date', value: o.startDate ?? '' });
  const end = h('input', { type: 'date', value: o.endDate ?? '' });

  const cats = multiChips(expenseCats, o.categoryIds, '指定消費類別');
  const merchants = text((o.merchants ?? []).join('、'), { placeholder: '例如：全聯、家樂福（以頓號分隔）' });
  const pays = text((o.paymentMethods ?? []).join('、'), { placeholder: '例如：Apple Pay、LINE Pay' });
  const minSpend = num(o.minSpend);
  const weekdays = multiChips(WEEKDAYS.map((w, i) => ({ value: i, label: `週${w}` })), o.weekdays, '指定星期');
  const monthDays = text((o.monthDays ?? []).join('、'), { placeholder: '例如：1、15' });
  const exCats = multiChips(expenseCats, o.excludedCategoryIds, '排除消費類別');
  const exMerchants = text((o.excludedMerchants ?? []).join('、'), { placeholder: '例如：保費、繳稅' });
  const exNote = h('textarea', { rows: 2, maxlength: 1000, placeholder: '其他不適用的項目或排除條件' }, o.exclusionsNote ?? '');

  const capEls = Object.fromEntries(Object.keys(CAP_PERIODS).map((k) => [k, num(o.caps?.[k])]));
  const cycleDay = num(o.cycleStartDay, { placeholder: '1～28' });

  const stacking = select(opts(STACKING), o.stacking);
  const combinable = select(opts(COMBINABLE), o.combinable);
  const group = text(o.exclusiveGroup, { maxlength: 30, placeholder: '同群組的優惠互斥，只取最高' });
  const rounding = select(opts(ROUNDING), o.rounding);
  const reqReg = check('需要事先登錄', o.requiresRegistration);
  const registered = check('已完成登錄', o.registered, '未完成登錄的優惠不計入推薦的預估回饋');

  const sourceType = select(opts(SOURCE_TYPES), o.sourceType);
  const sourceUrl = text(o.sourceUrl, { inputmode: 'url', placeholder: 'https://' });
  const verifiedAt = h('input', { type: 'date', value: o.verifiedAt ?? '' });
  const confirmed = check('優惠條件已完整確認', o.conditionsConfirmed, '尚未確認時，推薦結果會標示為估算');
  const err = h('p', { class: 'form-error', role: 'alert' });

  const bonusOnly = h('div', { class: 'form' }, field('與基本回饋的關係', stacking), field('與其他加碼的關係', combinable), field('互斥群組（選填）', group));
  const toggleKind = () => { bonusOnly.hidden = s.kind !== 'bonus'; };
  const sec = (title, open, ...children) => h('details', { class: 'form-sec', open: open || null }, h('summary', {}, title), h('div', { class: 'form' }, ...children));
  const issues = isEdit ? offerIssues(existing) : [];
  const body = h('div', { class: 'form' },
    h('p', { class: 'muted small' }, `信用卡：${cardLabel(card)}`),
    issues.length ? h('div', { class: 'hint-box warn' }, h('strong', {}, '條件待確認：'), h('ul', { class: 'plain-list' }, issues.map((x) => h('li', {}, x)))) : null,
    sec('基本資料', true,
      field('優惠名稱', name), field('優惠說明', desc),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '類型'),
        segmented(opts(OFFER_KINDS), s.kind, (v) => { s.kind = v; toggleKind(); }, { name: '優惠類型', small: true }),
        h('span', { class: 'field-hint' }, '基本回饋：一般消費都適用；加碼回饋：符合指定條件時額外回饋')),
      field('回饋率（%）', rate, '最多兩位小數'),
      field('回饋形式', rewardType), valueBox,
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '優惠狀態'),
        segmented([{ value: 'active', label: '啟用' }, { value: 'paused', label: '暫停' }], s.status, (v) => { s.status = v; }, { name: '優惠狀態', small: true })),
      field('開始日期（選填）', start), field('結束日期（選填）', end)),
    sec('適用條件', false,
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '指定消費類別（不選代表全部）'), cats),
      field('指定商店或平台（不填代表全部）', merchants),
      field('指定支付方式（選填）', pays),
      field('最低消費門檻（單筆，元）', minSpend),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '指定星期（不選代表每天）'), weekdays),
      field('指定每月日期（選填）', monthDays),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '排除消費類別'), exCats),
      field('排除商店或通路', exMerchants),
      field('不適用項目說明', exNote)),
    sec('回饋上限', false,
      h('p', { class: 'muted small' }, '上限以回饋數量計（現金回饋與折抵金為元、點數為點）；留空代表沒有上限。'),
      ...Object.entries(CAP_PERIODS).map(([k, label]) => field(`${label}上限`, capEls[k])),
      field('帳單週期起始日（有每期上限時必填）', cycleDay)),
    sec('併用與計算規則', false, bonusOnly, field('回饋取整方式', rounding), reqReg, registered),
    sec('資料來源', false,
      field('來源類型', sourceType, '第三方整理的資訊請勿標示為銀行官方'),
      field('官方資料來源網址', sourceUrl, '標示為銀行官方來源時必填'),
      field('資料最後確認日期', verifiedAt), confirmed),
    err);
  toggleValue(); toggleKind();

  const save = async () => {
    err.textContent = '';
    const errors = [];
    const rateBp = parseRate(rate.value);
    if (rateBp == null) errors.push('回饋率請輸入 0～100 的數字，最多兩位小數');
    let pv = null;
    if (rewardType.value !== 'cash' && pointValue.value.trim()) {
      pv = Number(pointValue.value.trim());
      if (!(pv > 0)) { errors.push('每單位價值請輸入大於 0 的數字'); pv = null; }
    }
    const caps = Object.fromEntries(Object.entries(capEls).map(([k, el]) => [k, optionalInt(el, `${CAP_PERIODS[k]}上限`, errors)]));
    const cd = optionalInt(cycleDay, '帳單週期起始日', errors, 1);
    const md = list(monthDays.value).map(Number);
    if (md.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) errors.push('指定每月日期請輸入 1～31');
    if (errors.length) { err.textContent = errors.join('；'); return; }
    const input = {
      id: existing?.id, cardId, name: name.value, description: desc.value.trim(), kind: s.kind, rateBp,
      rewardType: rewardType.value, pointValue: pv, valueConfirmed: valueConfirmed.input.checked,
      categoryIds: cats.values(), excludedCategoryIds: exCats.values(),
      merchants: list(merchants.value), excludedMerchants: list(exMerchants.value), exclusionsNote: exNote.value.trim(),
      minSpend: optionalInt(minSpend, '最低消費門檻', [], 1), caps, cycleStartDay: cd,
      paymentMethods: list(pays.value), weekdays: weekdays.values(), monthDays: md,
      startDate: start.value || null, endDate: end.value || null, status: s.status,
      requiresRegistration: reqReg.input.checked, registered: reqReg.input.checked && registered.input.checked,
      stacking: s.kind === 'bonus' ? stacking.value : 'stack', combinable: combinable.value, exclusiveGroup: group.value.trim(), rounding: rounding.value,
      sourceType: sourceType.value, sourceUrl: sourceUrl.value.trim(), verifiedAt: verifiedAt.value || null,
      conditionsConfirmed: confirmed.input.checked,
    };
    if (await attempt(() => repo.saveOffer(input), isEdit ? '已更新優惠' : '已新增優惠')) sheet.close();
  };
  const footer = [
    isEdit ? h('button', {
      type: 'button', class: 'btn btn-danger-text', onclick: async () => {
        if (await confirmDialog(`確定刪除優惠「${existing.name}」？`, { okText: '刪除', danger: true, detail: '有回饋紀錄的優惠無法刪除，可以改為暫停。' })) {
          if (await attempt(() => repo.deleteOffer(existing.id), '已刪除優惠')) sheet.close();
        }
      },
    }, '刪除') : null,
    h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
  ];
  const sheet = openSheet({ title: isEdit ? '編輯優惠' : '新增優惠', body, footer });
  return sheet;
}

// =====================================================================
// 回饋紀錄
// =====================================================================
function recordPreview(result, input) {
  return h('ul', { class: 'mini-list' }, result.applied.filter((e) => e.reward > 0).map((e) => h('li', {},
    h('span', {}, e.offer.name), h('span', { class: 'num' }, unitLabel(e.offer, e.reward)))));
}

/** 已連結交易但尚未記錄回饋的信用卡消費（只列信用卡消費，不含繳款、轉帳、退款） */
export function linkableTransactions(repo, card) {
  if (!card?.accountId) return [];
  const linked = new Set(repo.rewardRecords.filter((r) => r.transactionId).map((r) => r.transactionId));
  return repo.transactions.filter((t) => t.type === 'credit_spend' && t.accountId === card.accountId && !linked.has(t.id));
}

/** 從「最佳推薦」結果記錄這筆消費的回饋 */
export function openRecordFromRecommendation(repo, result, input) {
  const card = result.card;
  const txs = linkableTransactions(repo, card).filter((t) => t.amount === input.amount);
  const txSel = select([{ value: '', label: '不連結交易' }, ...txs.map((t) => ({ value: t.id, label: `${t.date}・NT$${t.amount.toLocaleString('en-US')}${t.note ? `・${t.note}` : ''}` }))], '');
  const note = text('', { maxlength: 500, placeholder: '選填' });
  const save = async () => {
    const dup = repo.rewardRecords.find((r) => r.kind === 'earn' && r.cardId === card.id && r.date === input.date && r.spendAmount === input.amount && (r.merchant ?? '') === (input.merchant ?? ''));
    if (dup && !(await confirmDialog('看起來已經記錄過相同日期、金額、通路的消費。確定要再記錄一次嗎？', { okText: '仍要記錄' }))) return;
    const records = recordsFromResult(result, input, { spendId: uuid(), source: 'recommendation', transactionId: txSel.value || null, note: note.value.trim(), now: new Date().toISOString() });
    if (await attempt(() => repo.addRewardRecords(records), '已記錄回饋，剩餘額度已更新')) sheet.close();
  };
  const sheet = openSheet({
    title: '記錄這筆回饋',
    body: h('div', { class: 'form' },
      h('p', {}, `${cardLabel(card)}・${input.date}・NT$${input.amount.toLocaleString('en-US')}${input.merchant ? `・${input.merchant}` : ''}`),
      recordPreview(result, input),
      field('連結 MoA 的信用卡消費（選填）', txSel, card.accountId ? '連結後，同一筆交易不會重複計入回饋' : '這張卡尚未連結信用卡帳戶'),
      field('備註', note)),
    footer: [h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '確認記錄')],
  });
}

/** 從 MoA 既有的信用卡消費建立回饋紀錄（明確手動確認，不自動關聯） */
export function openRecordFromTransaction(repo) {
  const cards = repo.cards.filter((c) => c.accountId);
  const err = h('p', { class: 'form-error', role: 'alert' });
  const preview = h('div', {});
  if (!cards.length) {
    openSheet({ title: '從信用卡消費建立', body: h('p', {}, '還沒有連結信用卡帳戶的卡片。請先在「我的卡片」編輯信用卡，選擇要連結的信用卡帳戶。') });
    return;
  }
  const cardSel = select(cards.map((c) => ({ value: c.id, label: cardLabel(c) })), cards[0].id);
  const txSel = select([], '');
  const cat = select([{ value: '', label: '不指定' }, ...repo.categories.filter((c) => c.kind === 'expense').map((c) => ({ value: c.id, label: c.name }))], '');
  const merchant = text('', { maxlength: 60, placeholder: '例如：全聯' });
  const pay = text('', { maxlength: 60, placeholder: '選填，例如：Apple Pay' });
  let current = null;
  const fillTx = () => {
    const txs = linkableTransactions(repo, repo.cardsById.get(cardSel.value));
    txSel.replaceChildren(...(txs.length ? txs : []).map((t) => h('option', { value: t.id }, `${t.date}・NT$${t.amount.toLocaleString('en-US')}${t.note ? `・${t.note}` : ''}`)));
    if (!txs.length) txSel.append(h('option', { value: '' }, '沒有尚未記錄的信用卡消費'));
    const t = txs[0];
    if (t) { cat.value = repo.categoriesById.get(t.categoryId)?.kind === 'expense' ? t.categoryId : ''; merchant.value = t.note ?? ''; }
    calc();
  };
  const calc = () => {
    const t = repo.transactions.find((x) => x.id === txSel.value);
    if (!t) { preview.replaceChildren(h('p', { class: 'muted small' }, '請選擇一筆信用卡消費')); current = null; return; }
    const input = { amount: t.amount, categoryId: cat.value || null, merchant: merchant.value.trim(), date: t.date, paymentMethod: pay.value.trim() };
    const result = computeCard(repo.cardsById.get(cardSel.value), repo.offers, input, repo.rewardRecords, (id) => repo.categoriesById.get(id)?.name ?? id);
    current = { t, input, result };
    preview.replaceChildren(result.hasReward ? recordPreview(result, input) : h('p', { class: 'muted small' }, '這筆消費沒有符合條件的優惠回饋'),
      result.issues.length ? h('p', { class: 'hint-box warn small' }, `條件待確認：${result.issues.join('；')}`) : null);
  };
  cardSel.addEventListener('change', fillTx);
  for (const el of [txSel, cat]) el.addEventListener('change', calc);
  for (const el of [merchant, pay]) el.addEventListener('input', calc);
  const save = async () => {
    err.textContent = '';
    if (!current?.result.hasReward) { err.textContent = '沒有可記錄的回饋'; return; }
    const records = recordsFromResult(current.result, current.input, { spendId: uuid(), source: 'transaction', transactionId: current.t.id, now: new Date().toISOString() });
    if (await attempt(() => repo.addRewardRecords(records), '已建立回饋紀錄')) sheet.close();
  };
  const sheet = openSheet({
    title: '從信用卡消費建立',
    body: h('div', { class: 'form' },
      h('p', { class: 'hint-box' }, '只會列出已連結帳戶的「信用卡消費」，不包含信用卡繳款、轉帳或退款；已記錄過的交易不會再出現。'),
      field('信用卡', cardSel), field('信用卡消費', txSel), field('消費類別', cat), field('消費通路或商店', merchant), field('支付方式', pay),
      h('div', { class: 'subsection' }, h('h3', {}, '將建立的回饋'), preview), err),
    footer: [h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '確認建立')],
  });
  fillTx();
}

/** 手動新增回饋紀錄（必須填寫來源與備註） */
export function openManualRecord(repo) {
  const cards = repo.cards;
  if (!cards.length || !repo.offers.length) { openSheet({ title: '手動新增紀錄', body: h('p', {}, '請先新增信用卡與優惠方案。') }); return; }
  const withOffers = cards.filter((c) => repo.offers.some((o) => o.cardId === c.id));
  const cardSel = select(withOffers.map((c) => ({ value: c.id, label: cardLabel(c) })), withOffers[0]?.id);
  const offerSel = select([], '');
  const fillOffers = () => offerSel.replaceChildren(...repo.offers.filter((o) => o.cardId === cardSel.value).map((o) => h('option', { value: o.id }, `${o.name}（${REWARD_TYPES[o.rewardType].label}）`)));
  cardSel.addEventListener('change', fillOffers); fillOffers();
  const date = h('input', { type: 'date', value: todayStr() });
  const spend = num('', { placeholder: '0' });
  const reward = text('', { inputmode: 'text', placeholder: '可填負數做調整' });
  const note = text('', { maxlength: 500, placeholder: '必填，例如：銀行對帳單加碼回饋' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const save = async () => {
    err.textContent = '';
    const offer = repo.offersById.get(offerSel.value);
    const sp = spend.value.trim() === '' ? 0 : parseAmount(spend.value);
    const rw = parseAmount(reward.value, { allowNegative: true });
    if (sp == null || rw == null) { err.textContent = '金額請輸入整數'; return; }
    const rec = { spendId: uuid(), cardId: cardSel.value, offerId: offer?.id, date: date.value, spendAmount: sp, rewardAmount: rw, rewardType: offer?.rewardType, kind: 'manual', source: 'manual', note: note.value.trim() };
    if (await attempt(() => repo.addRewardRecords([rec]), '已新增紀錄')) sheet.close();
  };
  const sheet = openSheet({
    title: '手動新增紀錄',
    body: h('div', { class: 'form' }, field('信用卡', cardSel), field('優惠', offerSel), field('日期', date), field('消費金額（選填）', spend),
      field('回饋數量', reward, '現金回饋與折抵金為元，點數為點'), field('來源與備註', note), err),
    footer: [h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存')],
  });
}

/** 退款：依退款金額比例沖回這筆消費的回饋 */
export function openRefund(repo, spendId) {
  const group = repo.rewardRecords.filter((r) => r.spendId === spendId);
  const earns = group.filter((r) => r.kind === 'earn');
  const spendAmount = earns[0]?.spendAmount ?? 0;
  const refunded = -group.filter((r) => r.kind === 'refund' && r.offerId === earns[0]?.offerId).reduce((s, r) => s + r.spendAmount, 0);
  const amount = num(spendAmount - refunded);
  const date = h('input', { type: 'date', value: todayStr() });
  const note = text('', { maxlength: 500, placeholder: '選填' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const save = async () => {
    const v = parseAmount(amount.value);
    if (!v) { err.textContent = '請輸入大於 0 的整數'; return; }
    if (await attempt(() => repo.refundSpend(spendId, v, date.value, note.value.trim()), '已記錄退款，回饋額度已調整')) sheet.close();
  };
  const sheet = openSheet({
    title: '退款或部分取消',
    body: h('div', { class: 'form' },
      h('p', { class: 'muted' }, `原消費 NT$${spendAmount.toLocaleString('en-US')}，已退款 NT$${refunded.toLocaleString('en-US')}`),
      h('p', { class: 'hint-box' }, '依退款金額比例沖回回饋（四捨五入）；全額退款時沖回全部回饋。原本的信用卡退款交易請照常在金流管理記錄。'),
      field('退款金額', amount), field('退款日期', date), field('備註', note), err),
    footer: [h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '確認退款')],
  });
}

/** 編輯單筆紀錄 */
export function openRecordEdit(repo, record) {
  const offer = repo.offersById.get(record.offerId);
  const date = h('input', { type: 'date', value: record.date });
  const reward = text(String(record.rewardAmount), { inputmode: 'text' });
  const note = text(record.note ?? '', { maxlength: 500 });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const save = async () => {
    const rw = parseAmount(reward.value, { allowNegative: true });
    if (rw == null) { err.textContent = '回饋數量請輸入整數'; return; }
    if (await attempt(() => repo.updateRewardRecord(record.id, { date: date.value, rewardAmount: rw, note: note.value.trim() }), '已更新，額度已重新計算')) sheet.close();
  };
  const sheet = openSheet({
    title: '編輯回饋紀錄',
    body: h('div', { class: 'form' }, h('p', { class: 'muted' }, `${offer?.name ?? '（已刪除的優惠）'}・${REWARD_TYPES[record.rewardType]?.label ?? ''}`),
      field('日期', date), field('回饋數量', reward), field('備註', note), err),
    footer: [
      h('button', {
        type: 'button', class: 'btn btn-danger-text', onclick: async () => {
          if (await confirmDialog('確定刪除這筆紀錄？相關額度會重新計算。', { okText: '刪除', danger: true })) {
            if (await attempt(() => repo.deleteRewardRecord(record.id), '已刪除紀錄')) sheet.close();
          }
        },
      }, '刪除'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, '儲存'),
    ],
  });
}

export { money, toast };
