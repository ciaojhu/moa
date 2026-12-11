// 優惠資料匯入（Phase 2）：匯入整理好的優惠 JSON，例如由 ChatGPT 依銀行官方公告整理的資料。
// 原則：
// - 只匯入到使用者「已持有」的信用卡，以發卡銀行＋卡片名稱（或別名）比對，必須剛好對到一張卡。
// - 沒有標示來源類型時一律視為「第三方資訊」，不會自動標示為銀行官方。
// - 登錄狀態一律匯入為「尚未登錄」，由使用者自行確認。
// - 全部資料先預覽與驗證，確認後才一次寫入。
import { parseRate } from '../core/rewards.js';
import { validateOffer } from '../core/validate.js';

export const OFFERS_FORMAT = 'moa-offers';
export const OFFERS_TEMPLATE = {
  format: OFFERS_FORMAT,
  version: 1,
  note: '範例格式：請把內容換成實際查到的優惠。rate 為百分比（例如 "3.5" 代表 3.5%）；金額與上限為整數；日期為 YYYY-MM-DD。',
  offers: [{
    bank: '（發卡銀行，需與「我的信用卡」相同）',
    cardName: '（信用卡名稱或別名，需與「我的信用卡」相同）',
    name: '（優惠名稱）',
    description: '',
    kind: 'bonus',
    rate: '0',
    rewardType: 'cash',
    pointValue: null,
    valueConfirmed: false,
    categories: [],
    excludedCategories: [],
    merchants: [],
    excludedMerchants: [],
    exclusionsNote: '',
    minSpend: null,
    caps: { perTx: null, monthly: null, cycle: null, quarterly: null, yearly: null },
    cycleStartDay: null,
    paymentMethods: [],
    weekdays: [],
    monthDays: [],
    startDate: null,
    endDate: null,
    requiresRegistration: false,
    stacking: 'unknown',
    combinable: 'unknown',
    exclusiveGroup: '',
    rounding: 'unknown',
    sourceType: 'third_party',
    sourceUrl: '',
    verifiedAt: null,
    conditionsConfirmed: false,
  }],
};

const norm = (s) => String(s ?? '').trim().toLowerCase();

/**
 * @param ctx { cards, categories, offers(既有優惠) }
 * @returns { rows: [{ index, input, errors, duplicate, cardLabel }], fatal: string[] }
 */
export function parseOffersImport(text, ctx) {
  let obj;
  try { obj = JSON.parse(text); } catch { return { rows: [], fatal: ['檔案不是有效的 JSON'] }; }
  if (obj?.format !== OFFERS_FORMAT) return { rows: [], fatal: ['這不是 MoA 優惠資料檔（format 應為 moa-offers）'] };
  if (obj.version !== 1) return { rows: [], fatal: ['優惠資料檔版本不支援'] };
  if (!Array.isArray(obj.offers) || !obj.offers.length) return { rows: [], fatal: ['檔案中沒有優惠資料'] };

  const expenseCats = ctx.categories.filter((c) => c.kind === 'expense');
  const catByName = new Map(expenseCats.map((c) => [norm(c.name), c.id]));
  const cardsById = new Map(ctx.cards.map((c) => [c.id, c]));
  const categoriesById = new Map(ctx.categories.map((c) => [c.id, c]));

  const rows = obj.offers.map((x, i) => {
    const errors = [];
    const matches = ctx.cards.filter((c) => norm(c.bank) === norm(x?.bank) && (norm(c.name) === norm(x?.cardName) || (c.alias && norm(c.alias) === norm(x?.cardName))));
    if (!matches.length) errors.push(`找不到信用卡「${x?.bank ?? ''} ${x?.cardName ?? ''}」，請先在「我的信用卡」新增，或確認銀行與卡名相同`);
    else if (matches.length > 1) errors.push(`「${x.bank} ${x.cardName}」對應到多張卡，請用不同的別名區分`);
    const card = matches.length === 1 ? matches[0] : null;
    const mapCats = (names, label) => (Array.isArray(names) ? names : []).map((n) => {
      const id = catByName.get(norm(n));
      if (!id) errors.push(`${label}「${n}」不是現有的支出分類`);
      return id;
    }).filter(Boolean);
    const rateBp = parseRate(x?.rate);
    if (rateBp == null) errors.push(`回饋率「${x?.rate}」格式錯誤（例如 "3.5" 代表 3.5%）`);
    const input = {
      cardId: card?.id,
      name: x?.name, description: x?.description ?? '', kind: x?.kind, rateBp: rateBp ?? 0,
      rewardType: x?.rewardType, pointValue: x?.pointValue ?? null, valueConfirmed: x?.valueConfirmed === true,
      categoryIds: mapCats(x?.categories, '指定類別'), excludedCategoryIds: mapCats(x?.excludedCategories, '排除類別'),
      merchants: x?.merchants ?? [], excludedMerchants: x?.excludedMerchants ?? [], exclusionsNote: x?.exclusionsNote ?? '',
      minSpend: x?.minSpend ?? null, caps: { perTx: null, monthly: null, cycle: null, quarterly: null, yearly: null, ...(x?.caps ?? {}) },
      cycleStartDay: x?.cycleStartDay ?? null, paymentMethods: x?.paymentMethods ?? [],
      weekdays: x?.weekdays ?? [], monthDays: x?.monthDays ?? [],
      startDate: x?.startDate ?? null, endDate: x?.endDate ?? null, status: 'active',
      requiresRegistration: x?.requiresRegistration === true, registered: false,
      stacking: x?.stacking ?? 'unknown', combinable: x?.combinable ?? 'unknown', exclusiveGroup: x?.exclusiveGroup ?? '',
      rounding: x?.rounding ?? 'unknown',
      sourceType: x?.sourceType ?? 'third_party', sourceUrl: x?.sourceUrl ?? '', verifiedAt: x?.verifiedAt ?? null,
      conditionsConfirmed: x?.conditionsConfirmed === true,
    };
    if (input.rewardType === 'cash') { input.pointValue = null; input.valueConfirmed = true; }
    if (input.kind === 'base') input.stacking = 'stack';
    if (card && rateBp != null) {
      const probe = { ...input, id: `import-${i}-probe`, createdAt: '', updatedAt: '' };
      errors.push(...validateOffer(probe, { cardsById, categoriesById }));
    }
    const duplicate = !!card && ctx.offers.some((o) => o.cardId === card.id && norm(o.name) === norm(input.name) && (o.startDate ?? null) === input.startDate);
    return { index: i + 1, input, errors: [...new Set(errors)], duplicate, cardLabel: card ? (card.alias || `${card.bank} ${card.name}`) : null };
  });
  return { rows, fatal: [] };
}
