// 資料存取層：記憶體快取 + IndexedDB 持久化。所有寫入都會先驗證。
import { openDB } from './db.js';
import { DEFAULT_ACCOUNTS, DEFAULT_CATEGORIES, BUDGET_GROUPS, STORES, isInvestmentAccount, ACCOUNT_TYPES } from '../core/constants.js';
import {
  validateAccount, validateCategory, validateTransaction, validateBudget, validateGoal,
  validateCard, validateOffer, validateRewardRecord, checkRewardUniqueness,
} from '../core/validate.js';
import { refundRecords } from '../core/rewards.js';
import { computeBalances, applyGoalEntry } from '../core/engine.js';
import { uuid, todayStr } from '../core/util.js';

export class ValidationError extends Error {
  constructor(errors) { super(errors.join('；')); this.errors = errors; this.name = 'ValidationError'; }
}
const ensure = (errors) => { if (errors.length) throw new ValidationError(errors); };
const now = () => new Date().toISOString();

export const ACCOUNT_TYPE_LOCK_MSG = '此帳戶已有交易紀錄，不能在一般帳戶（銀行、電子支付、現金）與投資帳戶之間切換類型。如需變更，請新增一個正確類型的帳戶，再用「帳戶轉帳」移轉餘額。';
/** 已有交易的帳戶，只能在同一大類內切換（例如銀行 ↔ 電子支付） */
export function canChangeAccountType(from, to) {
  return from === to || ACCOUNT_TYPES[from]?.group === ACCOUNT_TYPES[to]?.group;
}

export class Repo {
  constructor(store) {
    this.store = store;
    this.data = Object.fromEntries(STORES.map((s) => [s, []]));
    this.listeners = new Set();
  }

  static async open(name, idb, hooks) {
    const repo = new Repo(await openDB(name, idb, hooks));
    await repo.load();
    await repo.ensureSeedCategories();
    return repo;
  }

  async load() {
    for (const s of STORES) this.data[s] = await this.store.getAll(s);
    this.sortTransactions();
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(); }

  sortTransactions() {
    this.data.transactions.sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  }

  // ---------- 查詢 ----------
  get accounts() { return this.data.accounts.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  get transactions() { return this.data.transactions; }
  get categories() { return this.data.categories.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  get budgets() { return this.data.budgets; }
  get goals() { return this.data.goals.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  get accountsById() { return new Map(this.data.accounts.map((a) => [a.id, a])); }
  // Phase 2：信用卡智慧回饋
  get cards() { return this.data.cards.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  get offers() { return this.data.offers.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  get rewardRecords() { return this.data.rewardRecords.slice().sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '')); }
  get cardsById() { return new Map(this.data.cards.map((c) => [c.id, c])); }
  get offersById() { return new Map(this.data.offers.map((o) => [o.id, o])); }
  get categoriesById() { return new Map(this.data.categories.map((c) => [c.id, c])); }
  categoryByKey(key) { return this.data.categories.find((c) => c.key === key); }
  setting(key, fallback = null) { return this.data.settings.find((s) => s.key === key)?.value ?? fallback; }
  get isSetupDone() { return this.setting('setupDone', false) === true; }
  balances() { return computeBalances(this.data.accounts, this.data.transactions); }

  // ---------- 內部寫入 ----------
  async commit(ops) {
    await this.store.write(ops);
    for (const o of ops) {
      const list = this.data[o.store];
      const keyName = o.store === 'settings' ? 'key' : 'id';
      if (o.op === 'clear') { this.data[o.store] = []; continue; }
      const k = o.op === 'put' ? o.value[keyName] : o.key;
      const i = this.data[o.store].findIndex((x) => x[keyName] === k);
      if (o.op === 'put') { if (i >= 0) list[i] = o.value; else list.push(o.value); }
      else if (o.op === 'delete' && i >= 0) list.splice(i, 1);
    }
    this.sortTransactions();
    this.emit();
  }

  async ensureSeedCategories() {
    if (this.data.categories.length) return;
    const ops = DEFAULT_CATEGORIES.map((c, i) => ({
      store: 'categories', op: 'put', value: { id: uuid(), ...c, order: i, builtin: true },
    }));
    await this.commit(ops);
  }

  async setSetting(key, value) { await this.commit([{ store: 'settings', op: 'put', value: { key, value } }]); }

  // ---------- 首次設定 ----------
  /** balances: 與 DEFAULT_ACCOUNTS 同順序的初始餘額陣列，null 代表稍後設定 */
  async completeSetup(entries) {
    const ops = entries.map((e, i) => {
      const acc = {
        id: uuid(), name: e.name.trim(), type: e.type, purpose: e.purpose ?? '',
        initialBalance: e.initialBalance ?? 0, balanceSet: e.initialBalance != null,
        order: i, archived: false, createdAt: now(),
      };
      ensure(validateAccount(acc));
      return { store: 'accounts', op: 'put', value: acc };
    });
    ops.push({ store: 'settings', op: 'put', value: { key: 'setupDone', value: true } });
    await this.commit(ops);
  }
  defaultSetupEntries() { return DEFAULT_ACCOUNTS.map((a) => ({ ...a, purpose: '', initialBalance: null })); }

  // ---------- 帳戶 ----------
  async saveAccount(input) {
    const existing = input.id ? this.accountsById.get(input.id) : null;
    const acc = {
      archived: false, purpose: '', ...existing, ...input,
      id: existing?.id ?? uuid(),
      name: (input.name ?? existing?.name ?? '').trim(),
      order: existing?.order ?? this.data.accounts.length,
      createdAt: existing?.createdAt ?? now(), updatedAt: now(),
    };
    if (input.initialBalance !== undefined) acc.balanceSet = true;
    if (existing && existing.type !== acc.type && this.accountHasTransactions(acc.id)) {
      const wasCredit = existing.type === 'credit', isCredit = acc.type === 'credit';
      if (wasCredit !== isCredit) ensure(['已有交易的帳戶不可在信用卡與非信用卡之間切換']);
      // B4：一般帳戶（銀行、電子支付、現金）與投資帳戶之間也不可切換，否則歷史轉帳與總資金會被重新分類
      if (!canChangeAccountType(existing.type, acc.type)) ensure([ACCOUNT_TYPE_LOCK_MSG]);
    }
    ensure(validateAccount(acc));
    await this.commit([{ store: 'accounts', op: 'put', value: acc }]);
    return acc;
  }
  accountHasTransactions(id) { return this.data.transactions.some((t) => t.accountId === id || t.toAccountId === id); }
  async deleteAccount(id) {
    const linked = this.data.cards.find((c) => c.accountId === id);
    if (linked) ensure([`此帳戶已連結信用卡「${linked.alias || linked.name}」，請先在信用卡設定中取消連結`]);
    if (this.accountHasTransactions(id)) ensure(['此帳戶已有交易紀錄，無法刪除，可改為封存']);
    await this.commit([{ store: 'accounts', op: 'delete', key: id }]);
  }

  // ---------- 分類 ----------
  async saveCategory(input) {
    const existing = input.id ? this.categoriesById.get(input.id) : null;
    if (existing?.kind === 'system') ensure(['系統分類不可修改']);
    const cat = { ...existing, ...input, id: existing?.id ?? uuid(), name: (input.name ?? '').trim(),
      order: existing?.order ?? this.data.categories.length };
    if (cat.kind === 'system') ensure(['不可新增系統分類']);
    if (existing && existing.kind !== cat.kind && this.data.transactions.some((t) => t.categoryId === cat.id)) {
      ensure(['已有交易使用此分類，不可變更種類']);
    }
    ensure(validateCategory(cat));
    await this.commit([{ store: 'categories', op: 'put', value: cat }]);
    return cat;
  }
  async deleteCategory(id) {
    const cat = this.categoriesById.get(id);
    if (cat?.kind === 'system') ensure(['系統分類不可刪除']);
    if (this.data.transactions.some((t) => t.categoryId === id)) ensure(['已有交易使用此分類，無法刪除']);
    await this.commit([{ store: 'categories', op: 'delete', key: id }]);
  }

  // ---------- 交易 ----------
  /** 補上系統分類並建立完整交易物件 */
  buildTransaction(input, existing = null) {
    const accountsById = this.accountsById;
    const tx = {
      ...existing,
      id: existing?.id ?? input.id ?? uuid(),
      date: input.date, type: input.type, amount: input.amount,
      accountId: input.accountId, toAccountId: input.toAccountId || null,
      categoryId: input.categoryId ?? null,
      ownership: input.ownership ?? 'personal',
      note: (input.note ?? '').trim(),
      createdAt: existing?.createdAt ?? input.createdAt ?? now(), updatedAt: now(),
    };
    if (input.importBatch) tx.importBatch = input.importBatch;
    if (!['transfer', 'credit_payment', 'adjustment'].includes(tx.type)) delete tx.toAccountId;
    if (tx.type === 'adjustment') delete tx.toAccountId;
    if (tx.type === 'transfer') {
      const toInv = isInvestmentAccount(accountsById.get(tx.toAccountId));
      const fromInv = isInvestmentAccount(accountsById.get(tx.accountId));
      tx.categoryId = this.categoryByKey(toInv && !fromInv ? 'sys_invest' : fromInv && !toInv ? 'sys_divest' : 'sys_transfer')?.id;
    } else if (tx.type === 'credit_payment') tx.categoryId = this.categoryByKey('sys_card_payment')?.id;
    else if (tx.type === 'adjustment') tx.categoryId = this.categoryByKey('sys_adjust')?.id;
    if (tx.toAccountId == null) delete tx.toAccountId;
    return tx;
  }
  checkTx(tx) { ensure(validateTransaction(tx, { accountsById: this.accountsById, categoriesById: this.categoriesById })); }

  async addTransaction(input) {
    const tx = this.buildTransaction(input);
    this.checkTx(tx);
    await this.commit([{ store: 'transactions', op: 'put', value: tx }]);
    return tx;
  }
  async updateTransaction(id, input) {
    const existing = this.data.transactions.find((t) => t.id === id);
    if (!existing) ensure(['找不到這筆交易']);
    const tx = this.buildTransaction({ ...existing, ...input }, existing);
    this.checkTx(tx);
    await this.commit([{ store: 'transactions', op: 'put', value: tx }]);
    return tx;
  }
  async deleteTransaction(id) { await this.commit([{ store: 'transactions', op: 'delete', key: id }]); }

  /** 以「實際餘額」建立餘額調整交易；差額為 0 時不建立 */
  async reconcileBalance(accountId, actualBalance, date = todayStr(), note = '') {
    const current = this.balances().get(accountId);
    if (current === undefined) ensure(['帳戶不存在']);
    const delta = actualBalance - current;
    if (delta === 0) return null;
    return this.addTransaction({ date, type: 'adjustment', amount: delta, accountId, ownership: 'personal', note });
  }

  /** 批次匯入（全部成功才寫入） */
  async importTransactions(inputs) {
    const batch = uuid();
    const txs = inputs.map((inp) => this.buildTransaction({ ...inp, importBatch: batch }));
    const errors = [];
    txs.forEach((t, i) => {
      const e = validateTransaction(t, { accountsById: this.accountsById, categoriesById: this.categoriesById });
      if (e.length) errors.push(`第 ${i + 1} 筆：${e.join('、')}`);
    });
    ensure(errors);
    await this.commit(txs.map((value) => ({ store: 'transactions', op: 'put', value })));
    return { batch, count: txs.length };
  }

  // ---------- 預算 ----------
  /** 設定某月份某項目的預算；只寫入該月份自己的一筆，不影響其他月份（B6） */
  async setBudget(group, amount, month = todayStr().slice(0, 7)) {
    if (!BUDGET_GROUPS[group]) ensure(['預算項目無效']);
    const existing = this.data.budgets.find((b) => b.group === group && b.month === month);
    const b = { id: existing?.id ?? uuid(), month, group, amount, updatedAt: now() };
    ensure(validateBudget(b));
    await this.commit([{ store: 'budgets', op: 'put', value: b }]);
    return b;
  }

  // ---------- 目標 ----------
  async saveGoal(input) {
    const existing = input.id ? this.data.goals.find((g) => g.id === input.id) : null;
    const g = {
      log: [], archived: false, ...existing, ...input,
      id: existing?.id ?? uuid(), name: (input.name ?? existing?.name ?? '').trim(),
      order: existing?.order ?? this.data.goals.length,
      createdAt: existing?.createdAt ?? now(), updatedAt: now(),
    };
    ensure(validateGoal(g));
    await this.commit([{ store: 'goals', op: 'put', value: g }]);
    return g;
  }
  async deleteGoal(id) { await this.commit([{ store: 'goals', op: 'delete', key: id }]); }
  /** amount 正數為提撥、負數為支用 */
  async addGoalEntry(goalId, amount, date = todayStr(), note = '') {
    const goal = this.data.goals.find((g) => g.id === goalId);
    if (!goal) ensure(['找不到目標']);
    if (!Number.isSafeInteger(amount) || amount === 0) ensure(['金額必須是不為 0 的整數']);
    let next;
    try { next = applyGoalEntry(goal, { id: uuid(), date, amount, note }); }
    catch (err) { ensure([err.message]); }
    next.updatedAt = now();
    ensure(validateGoal(next));
    await this.commit([{ store: 'goals', op: 'put', value: next }]);
    return next;
  }

  // ---------- 信用卡產品（Phase 2）----------
  async saveCard(input) {
    const existing = input.id ? this.cardsById.get(input.id) : null;
    const card = {
      alias: '', last4: '', annualFee: '', note: '', active: true, primary: false, accountId: null,
      ...existing, ...input,
      id: existing?.id ?? uuid(),
      bank: (input.bank ?? existing?.bank ?? '').trim(),
      name: (input.name ?? existing?.name ?? '').trim(),
      order: existing?.order ?? this.data.cards.length,
      createdAt: existing?.createdAt ?? now(), updatedAt: now(),
    };
    for (const k of ['alias', 'last4', 'annualFee', 'note']) card[k] = (card[k] ?? '').trim();
    if (!card.accountId) card.accountId = null;
    ensure(validateCard(card, { accountsById: this.accountsById }));
    const ops = [{ store: 'cards', op: 'put', value: card }];
    // 主要推薦卡只會有一張：設定新的主要卡時，取消其他卡的主要標記
    if (card.primary) {
      for (const c of this.data.cards) if (c.id !== card.id && c.primary) ops.push({ store: 'cards', op: 'put', value: { ...c, primary: false, updatedAt: now() } });
    }
    await this.commit(ops);
    return card;
  }
  async deleteCard(id) {
    const offers = this.data.offers.filter((o) => o.cardId === id).length;
    const records = this.data.rewardRecords.filter((r) => r.cardId === id).length;
    if (offers || records) ensure([`這張卡還有 ${offers} 個優惠、${records} 筆回饋紀錄，無法刪除。可以改為「停用」，歷史紀錄會保留；或先刪除優惠與紀錄`]);
    await this.commit([{ store: 'cards', op: 'delete', key: id }]);
  }

  // ---------- 優惠方案 ----------
  buildOffer(input, existing = null) {
    const o = {
      description: '', kind: 'bonus', rateBp: 0, rewardType: 'cash', pointValue: null, valueConfirmed: false,
      categoryIds: [], excludedCategoryIds: [], merchants: [], excludedMerchants: [], exclusionsNote: '',
      minSpend: null, caps: {}, cycleStartDay: null, paymentMethods: [], weekdays: [], monthDays: [],
      startDate: null, endDate: null, status: 'active', requiresRegistration: false, registered: false,
      stacking: 'unknown', combinable: 'unknown', exclusiveGroup: '', rounding: 'unknown',
      sourceType: 'user', sourceUrl: '', verifiedAt: null, conditionsConfirmed: false,
      ...existing, ...input,
      id: existing?.id ?? input.id ?? uuid(),
      name: (input.name ?? existing?.name ?? '').trim(),
      order: existing?.order ?? this.data.offers.length,
      createdAt: existing?.createdAt ?? input.createdAt ?? now(), updatedAt: now(),
    };
    o.caps = { perTx: null, monthly: null, cycle: null, quarterly: null, yearly: null, ...o.caps };
    if (o.rewardType === 'cash') { o.pointValue = null; o.valueConfirmed = true; }
    if (o.kind === 'base') { o.stacking = 'stack'; }
    if (!o.requiresRegistration) o.registered = false;
    return o;
  }
  checkOffer(o) { ensure(validateOffer(o, { cardsById: this.cardsById, categoriesById: this.categoriesById })); }
  async saveOffer(input) {
    const existing = input.id ? this.offersById.get(input.id) : null;
    if (existing && input.cardId && input.cardId !== existing.cardId && this.data.rewardRecords.some((r) => r.offerId === existing.id)) {
      ensure(['這個優惠已有回饋紀錄，不能改到其他信用卡']);
    }
    const o = this.buildOffer(input, existing);
    if (existing && existing.rewardType !== o.rewardType && this.data.rewardRecords.some((r) => r.offerId === o.id)) {
      ensure(['這個優惠已有回饋紀錄，不能變更回饋形式']);
    }
    this.checkOffer(o);
    await this.commit([{ store: 'offers', op: 'put', value: o }]);
    return o;
  }
  async deleteOffer(id) {
    const n = this.data.rewardRecords.filter((r) => r.offerId === id).length;
    if (n) ensure([`這個優惠有 ${n} 筆回饋紀錄，無法刪除。可以改為「暫停」，或先刪除相關紀錄`]);
    await this.commit([{ store: 'offers', op: 'delete', key: id }]);
  }
  /** 批次匯入優惠（全部通過驗證才寫入） */
  async importOffers(inputs) {
    const list = inputs.map((x) => this.buildOffer({ ...x, id: undefined }));
    const errors = [];
    list.forEach((o, i) => {
      const e = validateOffer(o, { cardsById: this.cardsById, categoriesById: this.categoriesById });
      if (e.length) errors.push(`第 ${i + 1} 筆：${e.join('、')}`);
    });
    ensure(errors);
    await this.commit(list.map((value) => ({ store: 'offers', op: 'put', value })));
    return list;
  }

  // ---------- 回饋紀錄 ----------
  checkRecords(all) {
    const ctx = { cardsById: this.cardsById, offersById: this.offersById };
    const errors = [];
    for (const r of all) { const e = validateRewardRecord(r, ctx); if (e.length) errors.push(e.join('、')); }
    errors.push(...checkRewardUniqueness(all));
    ensure([...new Set(errors)]);
  }
  /** 新增紀錄（同一批全部通過驗證與重複檢查才寫入） */
  async addRewardRecords(inputs) {
    const list = inputs.map((r) => ({ note: '', merchant: '', transactionId: null, createdAt: now(), updatedAt: now(), ...r, id: uuid() }));
    this.checkRecords([...this.data.rewardRecords, ...list]);
    await this.commit(list.map((value) => ({ store: 'rewardRecords', op: 'put', value })));
    return list;
  }
  async updateRewardRecord(id, patch) {
    const existing = this.data.rewardRecords.find((r) => r.id === id);
    if (!existing) ensure(['找不到這筆紀錄']);
    const allowed = ['date', 'rewardAmount', 'spendAmount', 'note', 'merchant'];
    const next = { ...existing, updatedAt: now() };
    for (const k of allowed) if (k in patch) next[k] = patch[k];
    this.checkRecords(this.data.rewardRecords.map((r) => (r.id === id ? next : r)));
    await this.commit([{ store: 'rewardRecords', op: 'put', value: next }]);
    return next;
  }
  async deleteRewardRecord(id) {
    const refunds = this.data.rewardRecords.filter((r) => r.refundOf === id).length;
    if (refunds) ensure(['這筆回饋已有退款紀錄，請先刪除退款紀錄，或刪除整筆消費']);
    await this.commit([{ store: 'rewardRecords', op: 'delete', key: id }]);
  }
  /** 取消整筆消費：刪除同一筆消費的所有回饋與退款紀錄 */
  async deleteSpend(spendId) {
    const ids = this.data.rewardRecords.filter((r) => r.spendId === spendId).map((r) => r.id);
    if (!ids.length) ensure(['找不到這筆消費的紀錄']);
    await this.commit(ids.map((key) => ({ store: 'rewardRecords', op: 'delete', key })));
  }
  /** 退款：依比例沖回回饋，產生負數紀錄（額度自動重新計算） */
  async refundSpend(spendId, refundAmount, date = todayStr(), note = '') {
    const group = this.data.rewardRecords.filter((r) => r.spendId === spendId);
    let result;
    try { result = refundRecords(group, refundAmount, date, { now: now(), note }); } catch (err) { ensure([err.message]); }
    return this.addRewardRecords(result.records);
  }

  // ---------- 備份 ----------
  snapshot() { return Object.fromEntries(STORES.map((s) => [s, structuredClone(this.data[s])])); }
  async replaceAll(data) {
    const ops = [];
    for (const s of STORES) {
      ops.push({ store: s, op: 'clear' });
      for (const value of data[s] ?? []) ops.push({ store: s, op: 'put', value });
    }
    await this.store.write(ops);
    await this.load();
    this.emit();
  }
}
