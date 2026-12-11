// 資料驗證：所有寫入資料庫的資料都先經過這裡
import {
  ACCOUNT_TYPES, TX_TYPES, OWNERSHIPS, BUDGET_GROUPS, GOAL_TYPES, CATEGORY_KINDS,
  isCreditAccount,
} from './constants.js';
import { isValidDate } from './util.js';
import { isValidMonth } from './budget.js';

const isId = (v) => typeof v === 'string' && v.length >= 8;
const isInt = (v) => Number.isSafeInteger(v);

export function validateAccount(a) {
  const e = [];
  if (!isId(a?.id)) e.push('帳戶 ID 無效');
  if (typeof a?.name !== 'string' || !a.name.trim()) e.push('請輸入帳戶名稱');
  else if (a.name.length > 40) e.push('帳戶名稱最多 40 字');
  if (!ACCOUNT_TYPES[a?.type]) e.push('帳戶類型無效');
  if (!isInt(a?.initialBalance)) e.push('初始餘額必須是整數');
  if (a?.purpose != null && typeof a.purpose !== 'string') e.push('用途格式錯誤');
  if (/\d{12,}/.test(`${a?.name ?? ''}${a?.purpose ?? ''}`)) e.push('請勿輸入完整卡號或帳號');
  return e;
}

export function validateCategory(c) {
  const e = [];
  if (!isId(c?.id)) e.push('分類 ID 無效');
  if (typeof c?.name !== 'string' || !c.name.trim()) e.push('請輸入分類名稱');
  if (!CATEGORY_KINDS[c?.kind]) e.push('分類種類無效');
  if (c?.kind === 'expense' && c.budgetGroup && !BUDGET_GROUPS[c.budgetGroup]) e.push('預算分組無效');
  return e;
}

/** 每種交易允許的帳戶與分類 */
const RULES = {
  income: { acc: 'nonCredit', cat: ['income', 'flow'] },
  expense: { acc: 'nonCredit', cat: ['expense', 'flow'] },
  transfer: { acc: 'nonCredit', to: 'nonCredit', cat: ['system'] },
  credit_spend: { acc: 'credit', cat: ['expense', 'flow'] },
  credit_payment: { acc: 'nonCredit', to: 'credit', cat: ['system'] },
  credit_refund: { acc: 'credit', cat: ['expense', 'flow'] },
  adjustment: { acc: 'any', cat: ['system'] },
};

function checkAcc(acc, rule, label, e) {
  if (!acc) { e.push(`${label}不存在`); return; }
  if (rule === 'credit' && !isCreditAccount(acc)) e.push(`${label}必須是信用卡`);
  if (rule === 'nonCredit' && isCreditAccount(acc)) e.push(`${label}不可是信用卡`);
}

/**
 * @param tx 交易
 * @param ctx { accountsById: Map, categoriesById: Map }
 */
export function validateTransaction(tx, ctx) {
  const e = [];
  if (!isId(tx?.id)) e.push('交易 ID 無效');
  if (!isValidDate(tx?.date)) e.push('日期格式錯誤');
  const rule = RULES[tx?.type];
  if (!rule) { e.push('交易類型無效'); return e; }
  if (!OWNERSHIPS[tx.ownership]) e.push('請選擇資金歸屬');
  if (!isInt(tx.amount)) e.push('金額必須是整數');
  else if (tx.type === 'adjustment' ? tx.amount === 0 : tx.amount <= 0) {
    e.push(tx.type === 'adjustment' ? '調整金額不可為 0' : '金額必須大於 0');
  }
  if (tx.note != null && (typeof tx.note !== 'string' || tx.note.length > 500)) e.push('備註最多 500 字');

  const acc = ctx.accountsById.get(tx.accountId);
  checkAcc(acc, rule.acc, tx.type === 'credit_payment' ? '扣款帳戶' : tx.type === 'transfer' ? '轉出帳戶' : '帳戶', e);
  if (rule.to) {
    const to = ctx.accountsById.get(tx.toAccountId);
    if (!tx.toAccountId) e.push(tx.type === 'credit_payment' ? '請選擇繳款的信用卡' : '請選擇轉入帳戶');
    else checkAcc(to, rule.to, tx.type === 'credit_payment' ? '繳款的信用卡' : '轉入帳戶', e);
    if (tx.toAccountId && tx.toAccountId === tx.accountId) e.push('轉出與轉入帳戶不可相同');
  } else if (tx.toAccountId) {
    e.push('此交易類型不需要轉入帳戶');
  }

  const cat = ctx.categoriesById.get(tx.categoryId);
  if (!cat) e.push('請選擇分類');
  else if (!rule.cat.includes(cat.kind)) e.push(`此交易類型不能使用「${cat.name}」分類`);
  return e;
}

export function validateBudget(b) {
  const e = [];
  if (!isId(b?.id)) e.push('預算 ID 無效');
  if (!isValidMonth(b?.month)) e.push('預算月份必須是 YYYY-MM 格式');
  if (!BUDGET_GROUPS[b?.group]) e.push('預算項目無效');
  if (!isInt(b?.amount) || b.amount < 0) e.push('預算金額必須是 0 以上的整數');
  return e;
}

export function validateGoal(g) {
  const e = [];
  if (!isId(g?.id)) e.push('目標 ID 無效');
  if (typeof g?.name !== 'string' || !g.name.trim()) e.push('請輸入目標名稱');
  if (!GOAL_TYPES[g?.type]) e.push('目標類型無效');
  if (!isInt(g?.targetAmount) || g.targetAmount <= 0) e.push('目標金額必須大於 0');
  if (!isInt(g?.currentAmount) || g.currentAmount < 0) e.push('目前累積金額不可小於 0');
  if (!isInt(g?.monthlyContribution) || g.monthlyContribution < 0) e.push('每月提撥金額不可小於 0');
  if (!Array.isArray(g?.log)) e.push('提撥紀錄格式錯誤');
  else e.push(...validateGoalLog(g.log));
  return e;
}

/**
 * 提撥紀錄逐筆驗證（B12）。實際資料結構（repo.addGoalEntry 建立）：
 *   { id: string, date: 'YYYY-MM-DD', amount: 非 0 整數, note: string }
 * 紀錄存放在所屬目標的 log 陣列內，沒有獨立的目標 ID 或類型欄位（不另外新增欄位）：
 * - 關聯目標＝所在的目標。所在目標本身必須合法；同一筆紀錄 ID 不可同時出現在兩個目標
 *   （由 backup.js 跨目標檢查）。出現上述以外的欄位（例如自行加入的 goalId、type）一律拒絕。
 * - 類型由金額正負決定：正數＝提撥、負數＝支用；0 不屬於任何類型，拒絕。
 */
const GOAL_LOG_FIELDS = new Set(['id', 'date', 'amount', 'note']);
export function validateGoalLog(log) {
  const e = [];
  const ids = new Set();
  log.forEach((x, i) => {
    const at = `提撥紀錄第 ${i + 1} 筆`;
    if (x === null || typeof x !== 'object' || Array.isArray(x)) { e.push(`${at}格式錯誤（必須是物件）`); return; }
    for (const k of ['id', 'date', 'amount']) if (!(k in x)) e.push(`${at}缺少必要欄位「${k}」`);
    const unknown = Object.keys(x).filter((k) => !GOAL_LOG_FIELDS.has(k));
    if (unknown.length) e.push(`${at}有無法辨識的欄位：${unknown.join('、')}`);
    if ('id' in x) {
      if (!isId(x.id)) e.push(`${at}的 ID 無效`);
      else if (ids.has(x.id)) e.push(`${at}的 ID 重複`);
      else ids.add(x.id);
    }
    if ('date' in x && !isValidDate(x.date)) e.push(`${at}的日期格式錯誤（應為 YYYY-MM-DD）`);
    if ('amount' in x) {
      if (typeof x.amount !== 'number' || !isInt(x.amount)) e.push(`${at}的金額必須是整數`);
      else if (x.amount === 0) e.push(`${at}的金額為 0，無法判斷是提撥或支用`);
    }
    if (x.note != null && (typeof x.note !== 'string' || x.note.length > 500)) e.push(`${at}的備註格式錯誤`);
  });
  return e;
}

// =====================================================================
// Phase 2：信用卡產品、優惠方案、回饋紀錄
// =====================================================================
const CARD_NUMBER_LIKE = /\d[\d\s-]{10,}\d/; // 12 碼以上的連續數字（可能是完整卡號）
const isBool = (v) => typeof v === 'boolean';
const optStr = (v, max) => v == null || (typeof v === 'string' && v.length <= max);
const optInt = (v, min = 0) => v == null || (Number.isSafeInteger(v) && v >= min);
const strArr = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() && x.length <= 60);

/**
 * 信用卡產品（不是帳戶）：使用者持有的卡片與其優惠的依附對象。
 * 可選擇連結到 MoA 的「信用卡」帳戶（accountId），以便從該帳戶的信用卡消費建立回饋紀錄。
 */
export function validateCard(c, ctx = {}) {
  const e = [];
  if (!isId(c?.id)) e.push('信用卡 ID 無效');
  if (typeof c?.bank !== 'string' || !c.bank.trim()) e.push('請輸入發卡銀行');
  else if (c.bank.length > 40) e.push('發卡銀行最多 40 字');
  if (typeof c?.name !== 'string' || !c.name.trim()) e.push('請輸入信用卡名稱');
  else if (c.name.length > 60) e.push('信用卡名稱最多 60 字');
  if (!optStr(c?.alias, 30)) e.push('卡片別名最多 30 字');
  if (c?.last4 != null && c.last4 !== '' && !/^\d{4}$/.test(c.last4)) e.push('末四碼必須是 4 位數字');
  if (!optStr(c?.annualFee, 60)) e.push('年費資訊最多 60 字');
  if (!optStr(c?.note, 500)) e.push('備註最多 500 字');
  if (!isBool(c?.active)) e.push('啟用狀態格式錯誤');
  if (!isBool(c?.primary)) e.push('主要推薦卡格式錯誤');
  if ([c?.bank, c?.name, c?.alias, c?.annualFee, c?.note].some((x) => typeof x === 'string' && CARD_NUMBER_LIKE.test(x))) e.push('請勿輸入完整卡號，只能保存末四碼');
  if (c?.accountId != null) {
    const acc = ctx.accountsById?.get(c.accountId);
    if (!acc) e.push('連結的信用卡帳戶不存在');
    else if (acc.type !== 'credit') e.push('只能連結「信用卡」類型的帳戶');
  }
  return e;
}

const KINDS = ['base', 'bonus'];
const REWARD = ['cash', 'bonus_points', 'bank_points', 'voucher', 'other'];
const SOURCES = ['official', 'third_party', 'user'];

export function validateOffer(o, ctx = {}) {
  const e = [];
  if (!isId(o?.id)) e.push('優惠 ID 無效');
  if (!ctx.cardsById?.get(o?.cardId)) e.push('優惠所屬的信用卡不存在');
  if (typeof o?.name !== 'string' || !o.name.trim()) e.push('請輸入優惠名稱');
  else if (o.name.length > 60) e.push('優惠名稱最多 60 字');
  if (!optStr(o?.description, 1000)) e.push('優惠說明最多 1000 字');
  if (!KINDS.includes(o?.kind)) e.push('請選擇基本回饋或加碼回饋');
  if (!Number.isSafeInteger(o?.rateBp) || o.rateBp < 0 || o.rateBp > 10000) e.push('回饋率必須介於 0%～100%，最多兩位小數');
  if (!REWARD.includes(o?.rewardType)) e.push('請選擇回饋形式');
  if (o?.pointValue != null && !(typeof o.pointValue === 'number' && o.pointValue > 0 && o.pointValue <= 1000)) e.push('每單位價值必須是大於 0 的數字');
  if (!isBool(o?.valueConfirmed)) e.push('價值確認狀態格式錯誤');
  if (o?.valueConfirmed && o?.rewardType !== 'cash' && o?.pointValue == null) e.push('標示價值已確認時，請填寫每單位價值');
  for (const k of ['categoryIds', 'excludedCategoryIds']) {
    if (!Array.isArray(o?.[k])) e.push('消費類別格式錯誤');
    else for (const id of o[k]) if (!ctx.categoriesById?.get(id)) e.push('指定的消費類別不存在');
  }
  for (const k of ['merchants', 'excludedMerchants', 'paymentMethods']) if (!strArr(o?.[k])) e.push('通路與支付方式格式錯誤（每項最多 60 字）');
  if (!optStr(o?.exclusionsNote, 1000)) e.push('不適用項目說明最多 1000 字');
  if (!optInt(o?.minSpend, 1)) e.push('最低消費門檻必須是大於 0 的整數');
  const caps = o?.caps;
  if (!caps || typeof caps !== 'object') e.push('回饋上限格式錯誤');
  else for (const k of ['perTx', 'monthly', 'cycle', 'quarterly', 'yearly']) if (!optInt(caps[k], 0)) e.push('回饋上限必須是 0 以上的整數');
  if (o?.cycleStartDay != null && !(Number.isInteger(o.cycleStartDay) && o.cycleStartDay >= 1 && o.cycleStartDay <= 28)) e.push('帳單週期起始日必須是 1～28');
  if (!Array.isArray(o?.weekdays) || !o.weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) e.push('指定星期格式錯誤');
  if (!Array.isArray(o?.monthDays) || !o.monthDays.every((d) => Number.isInteger(d) && d >= 1 && d <= 31)) e.push('指定日期格式錯誤');
  if (o?.startDate != null && !isValidDate(o.startDate)) e.push('優惠開始日期格式錯誤');
  if (o?.endDate != null && !isValidDate(o.endDate)) e.push('優惠結束日期格式錯誤');
  if (o?.startDate && o?.endDate && isValidDate(o.startDate) && isValidDate(o.endDate) && o.startDate > o.endDate) e.push('優惠結束日期不可早於開始日期');
  if (!['active', 'paused'].includes(o?.status)) e.push('優惠狀態格式錯誤');
  if (!isBool(o?.requiresRegistration) || !isBool(o?.registered)) e.push('登錄狀態格式錯誤');
  if (!['stack', 'replace', 'unknown'].includes(o?.stacking)) e.push('與基本回饋的關係格式錯誤');
  if (!['yes', 'no', 'unknown'].includes(o?.combinable)) e.push('與其他加碼的關係格式錯誤');
  if (!optStr(o?.exclusiveGroup, 30)) e.push('互斥群組名稱最多 30 字');
  if (!['round', 'floor', 'unknown'].includes(o?.rounding)) e.push('取整方式格式錯誤');
  if (!SOURCES.includes(o?.sourceType)) e.push('請選擇資料來源類型');
  if (o?.sourceUrl != null && o.sourceUrl !== '' && !/^https?:\/\/\S+$/.test(o.sourceUrl)) e.push('資料來源網址必須以 http:// 或 https:// 開頭');
  if (o?.sourceType === 'official' && !o?.sourceUrl) e.push('標示為銀行官方來源時，必須填寫官方資料來源網址');
  if (o?.verifiedAt != null && !isValidDate(o.verifiedAt)) e.push('資料最後確認日期格式錯誤');
  if (!isBool(o?.conditionsConfirmed)) e.push('條件確認狀態格式錯誤');
  return e;
}

const RECORD_KINDS = ['earn', 'refund', 'manual'];
const RECORD_SOURCES = ['recommendation', 'transaction', 'manual'];

/** 回饋額度使用紀錄：額度一律由紀錄加總計算，不另存累計數字 */
export function validateRewardRecord(r, ctx = {}) {
  const e = [];
  if (!isId(r?.id)) e.push('紀錄 ID 無效');
  if (!isId(r?.spendId)) e.push('紀錄的消費識別無效');
  const offer = ctx.offersById?.get(r?.offerId);
  if (!ctx.cardsById?.get(r?.cardId)) e.push('紀錄的信用卡不存在');
  if (!offer) e.push('紀錄的優惠不存在');
  else if (offer.cardId !== r.cardId) e.push('紀錄的優惠不屬於這張信用卡');
  if (!isValidDate(r?.date)) e.push('紀錄日期格式錯誤');
  if (!RECORD_KINDS.includes(r?.kind)) e.push('紀錄類型錯誤');
  if (!RECORD_SOURCES.includes(r?.source)) e.push('紀錄來源錯誤');
  if (!Number.isSafeInteger(r?.spendAmount) || !Number.isSafeInteger(r?.rewardAmount)) e.push('金額必須是整數');
  else if (r.kind === 'earn' && !(r.spendAmount > 0 && r.rewardAmount >= 0)) e.push('消費紀錄的金額必須是正數');
  else if (r.kind === 'refund' && !(r.spendAmount < 0 && r.rewardAmount <= 0)) e.push('退款紀錄的金額必須是負數');
  else if (r.kind === 'manual' && (r.spendAmount < 0 || r.rewardAmount === 0)) e.push('手動紀錄的回饋不可為 0，消費金額不可為負數');
  if (r?.kind === 'manual' && (typeof r.note !== 'string' || !r.note.trim())) e.push('手動新增的紀錄必須填寫來源與備註');
  if (!optStr(r?.note, 500) || !optStr(r?.merchant, 60)) e.push('備註或通路名稱過長');
  if (offer && r?.rewardType !== offer.rewardType) e.push('紀錄的回饋形式與優惠不一致');
  if (r?.transactionId != null && typeof r.transactionId !== 'string') e.push('關聯交易格式錯誤');
  return e;
}

/** 跨紀錄的唯一性檢查：同一筆消費、同一筆 MoA 交易，對同一個優惠只能有一筆回饋 */
export function checkRewardUniqueness(records) {
  const e = [];
  const bySpend = new Set(), byTx = new Set();
  for (const r of records) {
    if (r.kind !== 'earn') continue;
    const k1 = `${r.spendId}|${r.offerId}`;
    if (bySpend.has(k1)) e.push('同一筆消費對同一個優惠重複計入回饋');
    bySpend.add(k1);
    if (r.transactionId) {
      const k2 = `${r.transactionId}|${r.offerId}`;
      if (byTx.has(k2)) e.push('同一筆交易對同一個優惠重複計入回饋');
      byTx.add(k2);
    }
  }
  return [...new Set(e)];
}
