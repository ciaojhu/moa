// JSON 備份與還原驗證（純函式）
import { BACKUP_FORMAT, BACKUP_VERSION, STORES, CORE_STORES, CARD_STORES, LEGACY_DUP_KEY } from '../core/constants.js';
import { migrateLegacyBudgets } from '../core/budget.js';
import { todayStr } from '../core/util.js';
import {
  validateAccount, validateCategory, validateTransaction, validateBudget, validateGoal,
  validateCard, validateOffer, validateRewardRecord, checkRewardUniqueness,
} from '../core/validate.js';

export function createBackup(snapshot, now = new Date()) {
  // 信用卡回饋資料表（Phase 2）若未提供，視為沒有資料（空陣列）；核心六個資料表照原樣保存與驗證
  const data = { ...snapshot };
  for (const s of CARD_STORES) if (data[s] === undefined) data[s] = [];
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    counts: Object.fromEntries(STORES.map((s) => [s, Array.isArray(data[s]) ? data[s].length : 0])),
    data,
  };
}

export function backupFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `moa-backup-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

/** 解析並完整驗證備份檔；失敗丟出含 errors 的錯誤 */
export function parseBackup(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { throw withErrors(['檔案不是有效的 JSON']); }
  if (obj?.format !== BACKUP_FORMAT) throw withErrors(['這不是 MoA 的備份檔']);
  if (!Number.isInteger(obj.version) || obj.version > BACKUP_VERSION) throw withErrors(['備份檔版本較新，請先更新 App']);
  const d = obj.data;
  const errors = [];
  for (const s of CORE_STORES) if (!Array.isArray(d?.[s])) errors.push(`缺少 ${s} 資料`);
  // 信用卡回饋資料：v3 起必須存在；v1、v2 備份沒有這些資料，還原後為空（不會沿用目前裝置上的信用卡資料）
  for (const s of CARD_STORES) {
    if (obj.version >= 3) { if (!Array.isArray(d?.[s])) errors.push(`缺少 ${s} 資料`); }
    else if (d && d[s] === undefined) d[s] = [];
    else if (!Array.isArray(d?.[s])) errors.push(`${s} 資料格式錯誤`);
  }
  if (errors.length) throw withErrors(errors);

  // 先在原始資料上檢查重複 ID，再做舊版預算遷移
  for (const s of STORES.filter((x) => x !== 'settings')) {
    const ids = d[s].map((x) => x?.id);
    if (new Set(ids).size !== ids.length) errors.push(`${s} 有重複的 ID`);
  }
  // 舊版備份（預算沒有 month 欄位）：依 B6 規則遷移，金額與 ID 不變
  const fallbackMonth = typeof obj.exportedAt === 'string' && /^\d{4}-\d{2}/.test(obj.exportedAt)
    ? obj.exportedAt.slice(0, 7) : todayStr().slice(0, 7);
  const mig = migrateLegacyBudgets(d.budgets, d.transactions, fallbackMonth);
  d.budgets = mig.budgets;
  if (mig.dropped.length) {
    d.settings = d.settings.filter((x) => x?.key !== LEGACY_DUP_KEY)
      .concat([{ key: LEGACY_DUP_KEY, value: mig.dropped }]);
  }

  const check = (list, fn, label) => list.forEach((x, i) => {
    const e = fn(x);
    if (e.length) errors.push(`${label}第 ${i + 1} 筆：${e.join('、')}`);
  });
  check(d.accounts, validateAccount, '帳戶');
  check(d.categories, validateCategory, '分類');
  check(d.budgets, validateBudget, '預算');
  d.goals.forEach((g, i) => {
    const e = validateGoal(g);
    if (e.length) errors.push(`目標第 ${i + 1} 筆${typeof g?.name === 'string' ? `「${g.name}」` : ''}：${e.join('、')}`);
  });
  // 提撥紀錄只能屬於一個目標
  const logOwner = new Map();
  d.goals.forEach((g) => (Array.isArray(g?.log) ? g.log : []).forEach((x) => {
    if (!x?.id) return;
    if (logOwner.has(x.id) && logOwner.get(x.id) !== g.id) errors.push(`提撥紀錄 ${x.id} 同時出現在兩個目標，無法確認所屬目標`);
    logOwner.set(x.id, g.id);
  }));
  // 每個月份的每個預算項目只能有一筆
  const seen = new Set();
  d.budgets.forEach((b) => {
    const k = `${b?.month}|${b?.group}`;
    if (seen.has(k)) errors.push(`預算 ${b.month}「${b.group}」重複`);
    seen.add(k);
  });
  const ctx = {
    accountsById: new Map(d.accounts.map((a) => [a.id, a])),
    categoriesById: new Map(d.categories.map((c) => [c.id, c])),
  };
  check(d.transactions, (t) => validateTransaction(t, ctx), '交易');
  // 信用卡回饋資料：逐筆驗證與關聯檢查（優惠 → 信用卡、紀錄 → 優惠與信用卡、信用卡 → 信用卡帳戶）
  const cardCtx = {
    accountsById: ctx.accountsById,
    categoriesById: ctx.categoriesById,
    cardsById: new Map(d.cards.map((c) => [c?.id, c])),
    offersById: new Map(d.offers.map((o) => [o?.id, o])),
  };
  check(d.cards, (c) => validateCard(c, cardCtx), '信用卡');
  check(d.offers, (o) => validateOffer(o, cardCtx), '優惠');
  check(d.rewardRecords, (r) => validateRewardRecord(r, cardCtx), '回饋紀錄');
  errors.push(...checkRewardUniqueness(d.rewardRecords));
  if (d.cards.filter((c) => c?.primary).length > 1) errors.push('有多張信用卡同時標示為主要推薦卡');
  if (d.settings.some((x) => typeof x?.key !== 'string')) errors.push('設定資料格式錯誤');
  if (errors.length) throw withErrors(errors.slice(0, 20).concat(errors.length > 20 ? [`…另有 ${errors.length - 20} 項錯誤`] : []));
  return { data: d, exportedAt: obj.exportedAt, counts: obj.counts };
}

function withErrors(errors) {
  const e = new Error(errors.join('；'));
  e.errors = errors;
  return e;
}
