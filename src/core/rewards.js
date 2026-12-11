// 信用卡回饋計算引擎（Phase 2）：純函式，不依賴介面或資料庫。
//
// 單位與精度：
// - 消費金額：整數新台幣元。
// - 回饋率：以萬分比整數（basis point）保存，1% = 100、3.5% = 350，避免小數誤差。
// - 回饋數量：整數「回饋單位」。現金回饋與折抵金的單位是元，紅利／銀行點數的單位是點。
// - 不同回饋形式不直接相加；只有現金回饋，或使用者已確認「每單位價值」的回饋，才換算成新台幣比較。
//
// 每個數字都附上計算步驟（steps），規則不完整時列出「條件待確認」（issues），結果標示為估算。
import { addMonths } from './util.js';

export const REWARD_TYPES = {
  cash: { label: '現金回饋', unit: '元' },
  bonus_points: { label: '紅利點數', unit: '點' },
  bank_points: { label: '銀行點數', unit: '點' },
  voucher: { label: '折抵金', unit: '元' },
  other: { label: '其他', unit: '單位' },
};
export const SOURCE_TYPES = {
  official: '銀行官方網站或官方公告',
  third_party: '第三方資訊',
  user: '使用者自行輸入',
};
export const OFFER_KINDS = { base: '基本回饋', bonus: '加碼回饋' };
export const STACKING = { stack: '可與基本回饋併用（另外加碼）', replace: '取代基本回饋（加碼率已含基本回饋）', unknown: '未確認' };
export const COMBINABLE = { yes: '可與其他加碼同時適用', no: '不可與其他加碼同時適用', unknown: '未確認' };
export const ROUNDING = { round: '四捨五入', floor: '無條件捨去', unknown: '未確認（以無條件捨去保守估算）' };
export const CAP_PERIODS = { perTx: '單筆', monthly: '每月', cycle: '每期（帳單週期）', quarterly: '每季', yearly: '每年' };
export const PERIOD_KEYS = ['monthly', 'cycle', 'quarterly', 'yearly'];
export const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
export const EXPIRING_DAYS = 14;
export const STALE_DAYS = 90;

// ---------------------------------------------------------------------
// 基本工具
// ---------------------------------------------------------------------

/** "3.5"、"3.5%" → 350（萬分比）；最多兩位小數，0–100%；無效回傳 null */
export function parseRate(input) {
  if (typeof input === 'number') input = String(input);
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/%$/, '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  const bp = Number(i) * 100 + Number((f + '00').slice(0, 2));
  return bp <= 10000 ? bp : null;
}
export const formatRate = (bp) => `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;

/** 回饋單位 → 新台幣價值；只有現金回饋或已確認價值時回傳整數元，否則 null */
export function valueOf(units, offer) {
  if (offer.rewardType === 'cash') return units;
  if (offer.valueConfirmed && typeof offer.pointValue === 'number' && offer.pointValue > 0) return Math.round(units * offer.pointValue);
  return null;
}

export function unitLabel(offer, n) {
  return `${n.toLocaleString('en-US')} ${REWARD_TYPES[offer.rewardType]?.unit ?? '單位'}`;
}

/** 依取整規則換算回饋數量（未確認時以無條件捨去保守估算） */
export function applyRounding(amount, bp, rounding) {
  const exact = amount * bp; // 實際值 = exact / 10000
  if (rounding === 'round') return Math.floor((exact + 5000) / 10000); // 四捨五入（金額與費率都非負）
  return Math.floor(exact / 10000);
}

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * 某個日期所在的計算週期（起訖皆含）。帳單週期需要「每期起始日」（1–28）；缺少時回傳 null。
 */
export function periodRange(period, date, cycleStartDay) {
  const [y, m, d] = date.split('-').map(Number);
  if (period === 'monthly') return { key: `${y}-${pad(m)}`, start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
  if (period === 'quarterly') {
    const q = Math.floor((m - 1) / 3), sm = q * 3 + 1, em = sm + 2;
    return { key: `${y}-Q${q + 1}`, start: `${y}-${pad(sm)}-01`, end: `${y}-${pad(em)}-${pad(lastDay(y, em))}` };
  }
  if (period === 'yearly') return { key: `${y}`, start: `${y}-01-01`, end: `${y}-12-31` };
  if (period === 'cycle') {
    if (!Number.isInteger(cycleStartDay) || cycleStartDay < 1 || cycleStartDay > 28) return null;
    const startYm = d >= cycleStartDay ? `${y}-${pad(m)}` : addMonths(`${y}-${pad(m)}`, -1);
    const start = `${startYm}-${pad(cycleStartDay)}`;
    const nextYm = addMonths(startYm, 1);
    const endDate = new Date(Date.parse(`${nextYm}-${pad(cycleStartDay)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    return { key: start, start, end: endDate };
  }
  return null;
}

/** 某優惠在某週期內已使用的回饋（由紀錄加總，退款為負數） */
export function usedInRange(records, offerId, range) {
  let sum = 0;
  for (const r of records) if (r.offerId === offerId && r.date >= range.start && r.date <= range.end) sum += r.rewardAmount;
  return sum;
}

/** 優惠目前狀態（以指定日期判斷） */
export function offerStatus(offer, date) {
  if (offer.status === 'paused') return 'paused';
  if (offer.startDate && date < offer.startDate) return 'upcoming';
  if (offer.endDate && date > offer.endDate) return 'expired';
  return 'active';
}
export const STATUS_LABELS = { active: '有效', upcoming: '尚未開始', expired: '已過期', paused: '已暫停' };

/** 優惠本身的「條件待確認」項目（不含消費情境） */
export function offerIssues(offer) {
  const out = [];
  if (!offer.conditionsConfirmed) out.push('優惠條件尚未標示為完整確認');
  if (offer.kind === 'bonus' && offer.stacking === 'unknown') out.push('加碼是否可與基本回饋併用尚未確認');
  if (offer.rounding === 'unknown') out.push('回饋取整方式尚未確認（以無條件捨去保守估算）');
  if (offer.caps?.cycle != null && !offer.cycleStartDay) out.push('設定了每期上限，但缺少帳單週期起始日');
  if (offer.rewardType !== 'cash' && !offer.valueConfirmed) out.push(`${REWARD_TYPES[offer.rewardType]?.label ?? '回饋'}的價值待確認，不換算成現金比較`);
  return out;
}

export function isStale(offer, today) {
  return !offer.verifiedAt || dayDiff(offer.verifiedAt, today) > STALE_DAYS;
}
export function isExpiringSoon(offer, today) {
  return offerStatus(offer, today) === 'active' && !!offer.endDate && dayDiff(today, offer.endDate) <= EXPIRING_DAYS;
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');
/** 通路比對：輸入的商店名稱包含優惠指定的關鍵字（例如「全聯」可比對「全聯福利中心」） */
export function merchantMatches(terms, merchant) {
  const m = norm(merchant);
  if (!m) return null;
  return terms.find((t) => norm(t) && m.includes(norm(t))) ?? null;
}
function payMatches(methods, pm) {
  const p = norm(pm);
  return methods.some((x) => norm(x) === p);
}

// ---------------------------------------------------------------------
// 單一優惠的評估
// ---------------------------------------------------------------------

/**
 * @param input { amount, categoryId, merchant, date, paymentMethod }
 * @returns {
 *   offer, applicable: boolean,         // 是否符合消費條件（不含登錄、支付方式待確認）
 *   blocked: string|null,                 // 不適用原因
 *   pending: string[],                    // 尚未滿足、但完成後可適用（登錄、未填支付方式）
 *   raw, reward, value, steps, caps, issues, estimate
 * }
 */
export function evaluateOffer(offer, input, records, categoryName = (id) => id) {
  const res = { offer, applicable: false, blocked: null, pending: [], raw: 0, reward: 0, value: null, steps: [], caps: [], issues: offerIssues(offer), estimate: false };
  const block = (why) => { res.blocked = why; return res; };
  const status = offerStatus(offer, input.date);
  if (status === 'paused') return block('優惠已暫停');
  if (status === 'upcoming') return block(`優惠尚未開始（${offer.startDate} 起）`);
  if (status === 'expired') return block(`優惠已於 ${offer.endDate} 結束`);

  const dow = new Date(`${input.date}T00:00:00Z`).getUTCDay();
  const dom = Number(input.date.slice(8));
  if (offer.weekdays?.length && !offer.weekdays.includes(dow)) return block(`僅限每週${offer.weekdays.map((w) => WEEKDAYS[w]).join('、')}`);
  if (offer.monthDays?.length && !offer.monthDays.includes(dom)) return block(`僅限每月 ${offer.monthDays.join('、')} 日`);

  if (input.categoryId && offer.excludedCategoryIds?.includes(input.categoryId)) return block(`排除此消費類別（${categoryName(input.categoryId)}）`);
  if (offer.categoryIds?.length) {
    if (!input.categoryId) return block('此優惠限指定消費類別，請選擇消費類別');
    if (!offer.categoryIds.includes(input.categoryId)) return block(`不適用此消費類別（限：${offer.categoryIds.map(categoryName).join('、')}）`);
  }
  const excluded = offer.excludedMerchants?.length ? merchantMatches(offer.excludedMerchants, input.merchant) : null;
  if (excluded) return block(`排除此通路（${excluded}）`);
  if (offer.merchants?.length) {
    if (!norm(input.merchant)) return block('此優惠限指定通路，請輸入消費通路或商店');
    if (!merchantMatches(offer.merchants, input.merchant)) return block(`不適用此通路（限：${offer.merchants.join('、')}）`);
  }
  if (offer.minSpend != null && input.amount < offer.minSpend) return block(`未達最低消費 NT$${offer.minSpend.toLocaleString('en-US')}`);
  if (offer.paymentMethods?.length) {
    if (!norm(input.paymentMethod)) res.pending.push(`需使用指定支付方式：${offer.paymentMethods.join('、')}（尚未填寫支付方式）`);
    else if (!payMatches(offer.paymentMethods, input.paymentMethod)) return block(`需使用指定支付方式：${offer.paymentMethods.join('、')}`);
  }
  if (offer.requiresRegistration && !offer.registered) res.pending.push('需先完成登錄（目前標示為尚未登錄）');

  res.applicable = true;
  // 回饋計算
  const rounding = offer.rounding === 'round' ? 'round' : 'floor';
  res.raw = applyRounding(input.amount, offer.rateBp, rounding);
  res.steps.push(`NT$${input.amount.toLocaleString('en-US')} × ${formatRate(offer.rateBp)} = ${(input.amount * offer.rateBp / 10000).toLocaleString('en-US', { maximumFractionDigits: 4 })}，${rounding === 'round' ? '四捨五入' : '無條件捨去'}為 ${unitLabel(offer, res.raw)}`);
  let reward = res.raw;
  const caps = offer.caps ?? {};
  if (caps.perTx != null) {
    res.caps.push({ period: 'perTx', label: CAP_PERIODS.perTx, cap: caps.perTx, used: 0, remaining: caps.perTx });
    if (reward > caps.perTx) { reward = caps.perTx; res.steps.push(`單筆上限 ${unitLabel(offer, caps.perTx)}，以上限計`); }
  }
  for (const p of PERIOD_KEYS) {
    if (caps[p] == null) continue;
    const range = periodRange(p, input.date, offer.cycleStartDay);
    if (!range) { res.caps.push({ period: p, label: CAP_PERIODS[p], cap: caps[p], used: null, remaining: null, unknown: true }); res.estimate = true; continue; }
    const used = usedInRange(records, offer.id, range);
    const remaining = Math.max(0, caps[p] - used);
    res.caps.push({ period: p, label: CAP_PERIODS[p], cap: caps[p], used, remaining, range });
    if (reward > remaining) {
      res.steps.push(`${CAP_PERIODS[p]}上限 ${unitLabel(offer, caps[p])}，${range.start}～${range.end} 已使用 ${unitLabel(offer, used)}，剩餘 ${unitLabel(offer, remaining)}`);
      reward = remaining;
    }
  }
  res.reward = reward;
  res.value = valueOf(reward, offer);
  if (offer.rewardType !== 'cash') {
    res.steps.push(res.value != null
      ? `${unitLabel(offer, reward)} × 每${REWARD_TYPES[offer.rewardType].unit} NT$${offer.pointValue}（已確認）≈ NT$${res.value}`
      : `${REWARD_TYPES[offer.rewardType].label}價值待確認，不換算成現金`);
  }
  if (res.issues.length) res.estimate = true;
  return res;
}

// ---------------------------------------------------------------------
// 單張卡片：基本回饋、加碼、互斥與併用
// ---------------------------------------------------------------------

export const INCOMPARABLE_NOTE = '回饋價值無法比較，併用條件待確認';

/** 一組回饋的新台幣價值；只要有任何一項價值未確認就回傳 null（不把未確認的回饋當成 0 元） */
function optionValue(list) {
  return list.every((e) => e.value != null) ? list.reduce((s, e) => s + e.value, 0) : null;
}
/** 一組回饋若全部是同一種回饋形式，回傳該形式與數量合計；混合形式回傳 null */
function optionUnits(list) {
  if (!list.length) return null;
  const type = list[0].offer.rewardType;
  return list.every((e) => e.offer.rewardType === type) ? { type, units: list.reduce((s, e) => s + e.reward, 0) } : null;
}
/**
 * 比較兩組回饋（v1.3.1）：
 * 1. 兩組都有確認的新台幣價值 → 比較價值（現金回饋、已確認價值的點數或折抵金）。
 * 2. 否則，兩組是同一種回饋形式（單位一致）→ 比較數量。
 * 3. 其他情況（不同形式且至少一方價值未確認）→ 無法比較，回傳 null。
 * 回傳 >0 代表 a 較高、<0 代表 b 較高、0 代表相同。
 */
export function compareOptions(a, b) {
  const va = optionValue(a), vb = optionValue(b);
  if (va != null && vb != null) return va - vb;
  const ua = optionUnits(a), ub = optionUnits(b);
  if (ua && ub && ua.type === ub.type) return ua.units - ub.units;
  return null;
}
/**
 * 從多個互斥的回饋中選出一個。能明確比出最高者時回傳它；
 * 無法比較時不任意挑選：只採用有確認新台幣價值且最高的一個（都沒有則不採用），其餘列為「無法比較的選項」。
 */
function pickBest(list) {
  if (list.length <= 1) return { best: list[0] ?? null, incomparable: false, others: [] };
  const winner = list.find((e) => list.every((o) => o === e || ((c) => c != null && c >= 0)(compareOptions([e], [o]))));
  if (winner) return { best: winner, incomparable: false, others: list.filter((e) => e !== winner) };
  const valued = list.filter((e) => e.value != null).sort((x, y) => y.value - x.value);
  const best = valued[0] ?? null;
  return { best, incomparable: true, others: list.filter((e) => e !== best) };
}

/** 把多個評估結果加總（依回饋形式分開） */
function sumByType(list) {
  const out = {};
  for (const e of list) out[e.offer.rewardType] = (out[e.offer.rewardType] ?? 0) + e.reward;
  return out;
}
const totalValue = (list) => list.reduce((s, e) => s + (e.value ?? 0), 0);

/**
 * 計算一張卡在此消費情境的回饋。
 * 規則（保守）：
 * 1. 基本回饋：只採用一個（若有多個，採最高者並列入待確認）。
 * 2. 加碼：同一「互斥群組」只取最高的一個；不同群組要同時適用，必須每個都標示「可與其他加碼同時適用」，
 *    否則只採用最高的一個（有「未確認」時列入待確認）。
 * 3. 加碼與基本回饋：「併用」→ 相加；「取代」→ 不另計基本回饋；「未確認」→ 只採用兩者中較高者，不相加。
 * 4. 尚未登錄、未填支付方式的優惠不計入，另列「完成後可取得」。
 */
export function computeCard(card, offers, input, records, categoryName) {
  const evals = offers.filter((o) => o.cardId === card.id).map((o) => evaluateOffer(o, input, records, categoryName));
  const usable = evals.filter((e) => e.applicable && !e.pending.length);
  const pending = evals.filter((e) => e.applicable && e.pending.length);
  const blocked = evals.filter((e) => !e.applicable);
  const notes = [];

  const alternatives = []; // 價值無法比較、未計入的回饋選項
  const noteIncomparable = (others, context) => {
    if (!others.length) return;
    alternatives.push(...others.map((e) => ({ entries: [e], context })));
    notes.push(`${context}：${INCOMPARABLE_NOTE}，只計入可確認新台幣價值的回饋，其餘列為無法比較的選項`);
  };

  const basesAll = usable.filter((e) => e.offer.kind === 'base');
  const basePick = pickBest(basesAll);
  if (basesAll.length > 1 && !basePick.incomparable) notes.push(`有 ${basesAll.length} 個基本回饋方案同時適用，只採用最高的一個`);
  if (basePick.incomparable) noteIncomparable(basePick.others, '多個基本回饋方案的回饋形式不同');
  const base = basePick.best;

  const bonuses = usable.filter((e) => e.offer.kind === 'bonus');
  const groups = new Map();
  for (const e of bonuses) {
    const g = e.offer.exclusiveGroup?.trim() || `__${e.offer.id}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(e);
  }
  let chosen = [...groups.values()].map((list) => {
    const pick = pickBest(list);
    if (pick.incomparable) noteIncomparable(pick.others, `「${list[0].offer.exclusiveGroup}」群組的互斥優惠回饋形式不同`);
    else if (list.length > 1) notes.push(`「${pick.best.offer.exclusiveGroup}」群組的優惠互斥，只採用「${pick.best.offer.name}」`);
    return pick.best;
  }).filter(Boolean);
  if (chosen.length > 1 && !chosen.every((e) => e.offer.combinable === 'yes')) {
    const pick = pickBest(chosen);
    if (pick.incomparable) noteIncomparable(pick.others, '多個加碼不可同時適用且回饋形式不同');
    else if (chosen.some((e) => e.offer.combinable === 'unknown')) notes.push('多個加碼是否可同時適用尚未確認，只採用最高的一個');
    else notes.push('加碼優惠不可同時適用，只採用最高的一個');
    chosen = pick.best ? [pick.best] : [];
  }

  let applied = [];
  if (!chosen.length) applied = base ? [base] : [];
  else if (!base) applied = chosen;
  else if (chosen.some((e) => e.offer.stacking === 'replace')) {
    applied = chosen;
    notes.push('加碼優惠取代基本回饋，不另計基本回饋');
  } else if (chosen.some((e) => e.offer.stacking === 'unknown')) {
    const cmp = compareOptions(chosen, [base]);
    if (cmp == null) {
      // 不同回饋形式且價值未確認：不宣稱任何一方較划算；只計入有確認新台幣價值的一方，另一方列為無法比較的選項
      const baseKnown = optionValue([base]) != null, chosenKnown = optionValue(chosen) != null;
      applied = baseKnown && !chosenKnown ? [base] : chosenKnown && !baseKnown ? chosen : [];
      const others = [[base], chosen].filter((opt) => opt !== applied && !(opt.length === applied.length && opt.every((e, i) => e === applied[i])));
      alternatives.push(...others.map((entries) => ({ entries, context: '加碼與基本回饋擇一' })));
      notes.push(`加碼是否可與基本回饋併用尚未確認，且${INCOMPARABLE_NOTE}；不相加，也不判定哪一方較划算`);
    } else {
      applied = cmp > 0 ? chosen : [base];
      notes.push('加碼是否可與基本回饋併用尚未確認，只採用較高的一方，不相加');
    }
  } else {
    applied = [base, ...chosen];
  }
  applied = applied.filter((e) => e.reward > 0 || e.caps.some((c) => c.remaining === 0));

  const altEntries = alternatives.flatMap((a) => a.entries);
  const issues = [...new Set([...applied.flatMap((e) => e.issues), ...altEntries.flatMap((e) => e.issues), ...notes.filter((n) => n.includes('尚未確認') || n.includes(INCOMPARABLE_NOTE))])];
  const value = totalValue(applied.filter((e) => e.value != null));
  const unvalued = applied.filter((e) => e.value == null && e.reward > 0);
  const potential = pending.map((e) => ({ ...e, potentialValue: e.value }));
  return {
    card, applied, byType: sumByType(applied), value, unvalued, pending: potential, blocked, notes, issues,
    alternatives: alternatives.filter((a) => a.entries.some((e) => e.reward > 0)),
    estimate: applied.some((e) => e.estimate) || issues.length > 0 || alternatives.length > 0,
    hasReward: applied.some((e) => e.reward > 0),
  };
}

/**
 * 消費最佳推薦：依「可確認的新台幣價值」排序；相同價值並列；
 * 沒有任何卡有可確認價值的回饋時，不強行推薦。停用卡片不列入。
 */
export function recommend({ cards, offers, records }, input, categoryName) {
  const active = cards.filter((c) => c.active !== false);
  const results = active.map((c) => computeCard(c, offers, input, records, categoryName))
    .sort((a, b) => (b.value - a.value) || (Number(b.hasReward) - Number(a.hasReward)));
  const top = results.length ? results[0].value : 0;
  const best = top > 0 ? results.filter((r) => r.value === top) : [];
  const valueUnknownOnly = results.filter((r) => r.value === 0 && (r.unvalued.length || r.alternatives.length));
  return {
    input, results, best, tie: best.length > 1, noMatch: best.length === 0,
    valueUnknownOnly, inactiveCount: cards.length - active.length,
  };
}

// ---------------------------------------------------------------------
// 紀錄與退款
// ---------------------------------------------------------------------

/** 依卡片計算結果產生回饋紀錄（只記錄實際有回饋的優惠） */
export function recordsFromResult(result, input, { spendId, source, transactionId = null, note = '', now }) {
  return result.applied.filter((e) => e.reward > 0).map((e) => ({
    spendId, cardId: result.card.id, offerId: e.offer.id, date: input.date,
    spendAmount: input.amount, rewardAmount: e.reward, rewardType: e.offer.rewardType,
    kind: 'earn', source, transactionId, merchant: input.merchant ?? '', categoryId: input.categoryId ?? null,
    note, createdAt: now, updatedAt: now,
  }));
}

/**
 * 退款：依退款金額比例沖回回饋（四捨五入），沖回後不會低於 0；退款累計達原消費金額時沖回全部剩餘回饋。
 * @param spendRecords 同一筆消費（spendId）的所有紀錄（含先前的退款）
 * @returns { records, refundedBefore, spendAmount } 或丟出錯誤
 */
export function refundRecords(spendRecords, refundAmount, date, { now, note = '' }) {
  const earns = spendRecords.filter((r) => r.kind === 'earn');
  if (!earns.length) throw new Error('這筆消費沒有可退款的回饋紀錄');
  const spendAmount = earns[0].spendAmount;
  // 每次退款會為每個優惠各建立一筆紀錄（消費金額皆為 -退款金額），以第一個優惠的退款紀錄計算已退款金額
  const refundedBefore = -spendRecords.filter((r) => r.kind === 'refund' && r.offerId === earns[0].offerId).reduce((s, r) => s + r.spendAmount, 0);
  if (!Number.isSafeInteger(refundAmount) || refundAmount <= 0) throw new Error('退款金額必須是大於 0 的整數');
  if (refundAmount > spendAmount - refundedBefore) throw new Error(`退款金額超過可退款金額 NT$${spendAmount - refundedBefore}`);
  const fullyRefunded = refundedBefore + refundAmount >= spendAmount;
  const out = [];
  for (const e of earns) {
    const earned = spendRecords.filter((r) => r.offerId === e.offerId).reduce((s, r) => s + r.rewardAmount, 0);
    let back = fullyRefunded ? earned : Math.floor((e.rewardAmount * refundAmount * 2 + spendAmount) / (2 * spendAmount));
    back = Math.min(back, earned);
    out.push({
      spendId: e.spendId, cardId: e.cardId, offerId: e.offerId, date,
      spendAmount: -refundAmount, rewardAmount: -back, rewardType: e.rewardType,
      kind: 'refund', source: e.source, transactionId: null, refundOf: e.id,
      merchant: e.merchant, categoryId: e.categoryId, note, createdAt: now, updatedAt: now,
    });
  }
  return { records: out, refundedBefore, spendAmount };
}

/** 優惠在指定日期所屬各週期的使用與剩餘（由紀錄計算） */
export function usageSummary(offer, records, date) {
  const out = [];
  for (const p of PERIOD_KEYS) {
    if (offer.caps?.[p] == null) continue;
    const range = periodRange(p, date, offer.cycleStartDay);
    if (!range) { out.push({ period: p, label: CAP_PERIODS[p], cap: offer.caps[p], used: null, remaining: null, unknown: true }); continue; }
    const used = usedInRange(records, offer.id, range);
    out.push({ period: p, label: CAP_PERIODS[p], cap: offer.caps[p], used, remaining: Math.max(0, offer.caps[p] - used), range });
  }
  const total = records.filter((r) => r.offerId === offer.id).reduce((s, r) => s + r.rewardAmount, 0);
  return { periods: out, total };
}
