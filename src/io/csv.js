// CSV 解析與交易匯入對應（純函式，不依賴瀏覽器）
import { TX_TYPES, OWNERSHIPS, isCreditAccount } from '../core/constants.js';
import { parseAmount, normalizeDate } from '../core/util.js';
import { validateTransaction } from '../core/validate.js';

/**
 * 解析 CSV，並記錄每一列在原始檔案中的起始行號（含空白列與欄位內換行，B7）
 * @returns { rows: string[][], lines: number[] }
 */
export function parseCSVWithLines(text) {
  if (typeof text !== 'string') return { rows: [], lines: [] };
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delim = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows = [], lines = [];
  let row = [], cell = '', inQ = false, line = 1, rowStart = 1;
  const endRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) { rows.push(row); lines.push(rowStart); }
    row = []; cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && cell === '') inQ = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      line++; rowStart = line;
    } else cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return { rows, lines };
}

/** 解析 CSV 文字為二維陣列；支援引號、跳脫引號、CRLF、BOM，自動判斷逗號或 Tab 分隔 */
export function parseCSV(text) {
  return parseCSVWithLines(text).rows;
}

const HEADERS = {
  date: ['日期', '交易日期', '記帳日', 'date'],
  type: ['類型', '交易類型', 'type'],
  amount: ['金額', '交易金額', 'amount'],
  withdraw: ['支出金額', '提款', '提出', '支出', '轉出金額'],
  deposit: ['存入金額', '存款', '存入', '收入', '轉入金額'],
  account: ['帳戶', '轉出帳戶', '扣款帳戶', 'account'],
  toAccount: ['轉入帳戶', '繳款信用卡', 'toaccount', 'to account'],
  category: ['分類', '類別', 'category'],
  ownership: ['資金歸屬', '歸屬', 'ownership'],
  note: ['備註', '說明', '摘要', 'note', 'memo'],
};

export function mapHeaders(headerRow) {
  const map = {};
  headerRow.forEach((raw, idx) => {
    const name = raw.trim().toLowerCase();
    for (const [key, names] of Object.entries(HEADERS)) {
      if (map[key] == null && names.some((n) => n.toLowerCase() === name)) { map[key] = idx; break; }
    }
  });
  return map;
}

const TYPE_LOOKUP = new Map(Object.entries(TX_TYPES).flatMap(([k, t]) => [[k, k], [t.label, k]]).concat([
  ['轉帳', 'transfer'], ['刷卡', 'credit_spend'], ['繳卡費', 'credit_payment'], ['退款', 'credit_refund'], ['調整', 'adjustment'],
]));
const OWNER_LOOKUP = new Map(Object.entries(OWNERSHIPS).flatMap(([k, o]) => [[k, k], [o.label, k], [o.short ?? o.label, k]]).concat([
  ['ciao', 'ciao'], ['品牌', 'ciao'], ['Ciao', 'ciao'],
]));

export const CSV_TEMPLATE = '﻿日期,類型,金額,帳戶,轉入帳戶,分類,資金歸屬,備註\n'
  + '2026-12-01,收入,45000,台新 Richart,,薪資,個人,12月薪資\n'
  + '2026-12-02,支出,180,LINE Pay Money,,餐飲,個人,午餐\n'
  + '2026-12-03,帳戶轉帳,5000,台新 Richart,郵局,,個人,\n'
  + '2026-12-05,收入,3200,永豐大戶投,,市集收入,Ciao 品牌,週末市集\n';

/**
 * 將 CSV 轉為待匯入交易
 * @param ctx { accounts, categories, existing, defaultAccountId, defaultOwnership }
 * @returns { rows: [{ line, input, errors, duplicate }], missing: string[] }
 */
export function csvToTransactions(text, ctx) {
  const { rows: table, lines: lineNos } = parseCSVWithLines(text);
  if (!table.length) return { rows: [], missing: ['檔案沒有內容'] };
  const map = mapHeaders(table[0]);
  const missing = [];
  if (map.date == null) missing.push('缺少「日期」欄位');
  if (map.amount == null && map.withdraw == null && map.deposit == null) missing.push('缺少「金額」欄位');
  if (map.account == null && !ctx.defaultAccountId) missing.push('缺少「帳戶」欄位，請選擇預設帳戶');
  if (missing.length) return { rows: [], missing };

  const byName = (list) => new Map(list.map((x) => [x.name.trim().toLowerCase(), x]));
  const accByName = byName(ctx.accounts);
  const catByName = byName(ctx.categories.filter((c) => c.kind !== 'system'));
  const accountsById = new Map(ctx.accounts.map((a) => [a.id, a]));
  const categoriesById = new Map(ctx.categories.map((c) => [c.id, c]));
  const fallbackCat = (kind) => ctx.categories.find((c) => c.key === (kind === 'income' ? 'income_other' : 'expense_other'));
  const existingKeys = new Set((ctx.existing ?? []).map(dupKey));

  const rows = table.slice(1).map((cells, i) => {
    const get = (k) => (map[k] == null ? '' : (cells[map[k]] ?? '').trim());
    const errors = [];
    const date = normalizeDate(get('date'));
    if (!date) errors.push(`日期「${get('date')}」無法辨識`);

    let amount = null;
    let column = null; // 'amount'｜'withdraw'｜'deposit'
    const rawAmount = get('amount');
    if (map.amount != null && rawAmount !== '') {
      column = 'amount';
      amount = parseAmount(rawAmount, { allowNegative: true });
      if (amount == null) errors.push(`金額「${rawAmount}」需為整數（不可有小數）`);
    } else {
      const wRaw = get('withdraw'), dRaw = get('deposit');
      if (wRaw && dRaw) errors.push(`「支出金額」與「存入金額」不可同時填寫（${wRaw}／${dRaw}），請只保留一欄`);
      else if (wRaw || dRaw) {
        column = wRaw ? 'withdraw' : 'deposit';
        const v = parseAmount(wRaw || dRaw);
        if (v == null) errors.push(`金額「${wRaw || dRaw}」需為不含負號的整數`);
        else amount = column === 'withdraw' ? -v : v;
      } else errors.push('沒有填寫金額');
    }

    const accName = get('account');
    const acc = accName ? accByName.get(accName.toLowerCase()) : accountsById.get(ctx.defaultAccountId);
    if (!acc) errors.push(accName ? `找不到帳戶「${accName}」` : '未指定帳戶');

    let type = null;
    const typeRaw = get('type');
    if (typeRaw) {
      type = TYPE_LOOKUP.get(typeRaw) ?? TYPE_LOOKUP.get(typeRaw.toLowerCase());
      if (!type) errors.push(`類型「${typeRaw}」無法辨識`);
    } else if (amount != null && acc) {
      // 沒有填類型：正數＝收入（信用卡為退款）、負數＝支出（信用卡為消費）
      type = isCreditAccount(acc) ? (amount < 0 ? 'credit_spend' : 'credit_refund') : (amount < 0 ? 'expense' : 'income');
      amount = Math.abs(amount); // 方向已由正負號決定，這裡轉成交易金額，不會改變收支方向
    }
    // B8：有填類型時，金額一律填正數（餘額調整除外），不再默默取絕對值
    if (typeRaw && type && amount != null && type !== 'adjustment') {
      const label = TX_TYPES[type].label;
      if (column === 'amount' && amount < 0) {
        errors.push(type === 'income'
          ? `類型為「收入」時金額必須是正數，目前是 ${rawAmount}。修正方式：改填正數（例如 ${-amount}）；如果這筆其實是支出，請把類型改為「支出」並填正數`
          : `類型為「${label}」時金額請填正數，目前是 ${rawAmount}。修正方式：去掉負號填 ${-amount}；有填類型時由類型決定收支方向`);
        amount = null;
      } else if (column === 'withdraw' && ['income', 'credit_refund'].includes(type)) {
        errors.push(`類型為「${label}」，金額卻填在「支出金額」欄。修正方式：改填到「存入金額」欄，或把類型改為支出`);
        amount = null;
      } else if (column === 'deposit' && ['expense', 'credit_spend'].includes(type)) {
        errors.push(`類型為「${label}」，金額卻填在「存入金額」欄。修正方式：改填到「支出金額」欄，或把類型改為收入`);
        amount = null;
      } else if (amount < 0) amount = -amount; // 支出金額欄：方向已由欄位與類型確認一致
    }

    let toAccountId;
    if (type === 'transfer' || type === 'credit_payment') {
      const toName = get('toAccount');
      const to = toName ? accByName.get(toName.toLowerCase()) : null;
      if (!to) errors.push(toName ? `找不到轉入帳戶「${toName}」` : '轉帳／繳款需要「轉入帳戶」');
      toAccountId = to?.id;
    }

    let categoryId = null;
    if (type && !['transfer', 'credit_payment', 'adjustment'].includes(type)) {
      const catName = get('category');
      if (catName) {
        const c = catByName.get(catName.toLowerCase());
        if (!c) errors.push(`找不到分類「${catName}」`);
        categoryId = c?.id ?? null;
      } else categoryId = fallbackCat(type === 'income' ? 'income' : 'expense')?.id ?? null;
    }

    const ownRaw = get('ownership');
    const ownership = ownRaw ? OWNER_LOOKUP.get(ownRaw) ?? OWNER_LOOKUP.get(ownRaw.toLowerCase()) : (ctx.defaultOwnership ?? 'personal');
    if (!ownership) errors.push(`資金歸屬「${ownRaw}」無法辨識`);

    const input = { date, type, amount, accountId: acc?.id, toAccountId, categoryId, ownership: ownership ?? 'personal', note: get('note').slice(0, 500) };
    if (!errors.length) {
      // 用正式驗證規則再檢查一次（系統分類以佔位處理）
      const probe = { ...input, id: 'probe-0000', categoryId: categoryId ?? ctx.categories.find((c) => c.kind === 'system')?.id };
      if (!toAccountId) delete probe.toAccountId;
      errors.push(...validateTransaction(probe, { accountsById, categoriesById }));
    }
    const dupExisting = !errors.length && existingKeys.has(dupKey(input));
    return { line: lineNos[i + 1], input, errors, duplicate: dupExisting, dupReason: dupExisting ? 'existing' : null, dupOfLine: null };
  });
  // B7：同一檔案內，日期、類型、金額、帳戶、轉入帳戶、分類、歸屬、備註都相同的列，第二筆起標為疑似重複
  const firstSeen = new Map();
  for (const r of rows) {
    if (r.errors.length) continue;
    const k = fileDupKey(r.input);
    if (firstSeen.has(k)) {
      if (!r.duplicate) { r.duplicate = true; r.dupReason = 'file'; }
      r.dupOfLine = firstSeen.get(k);
    } else firstSeen.set(k, r.line);
  }
  return { rows, missing };
}

/** 同檔重複判斷用的欄位組合（比資料庫比對多了分類與歸屬，避免把不同交易誤判為重複） */
export function fileDupKey(t) {
  return [dupKey(t), t.categoryId ?? '', t.ownership ?? ''].join('|');
}

export function dupKey(t) {
  return [t.date, t.type, t.amount, t.accountId, t.toAccountId ?? '', (t.note ?? '').trim()].join('|');
}
