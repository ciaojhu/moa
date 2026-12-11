// 共用工具：UUID、金額、日期

export function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** 解析使用者輸入金額為整數新台幣元。無效時回傳 null。允許千分位逗號與「$」「元」。 */
export function parseAmount(input, { allowNegative = false } = {}) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || !Number.isInteger(input)) return null;
    if (!allowNegative && input < 0) return null;
    return input;
  }
  if (typeof input !== 'string') return null;
  let s = input.trim().replace(/[,\s，]/g, '').replace(/^NT\$|^\$|元$/gi, '');
  if (s.startsWith('(') && s.endsWith(')')) s = '-' + s.slice(1, -1);
  if (!/^[-+]?\d+(\.0+)?$/.test(s)) return null;
  const n = Number.parseInt(s, 10);
  if (!Number.isSafeInteger(n)) return null;
  if (!allowNegative && n < 0) return null;
  return n === 0 ? 0 : n; // 避免 -0
}

const nf = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 });
export function formatMoney(n, { sign = false } = {}) {
  const v = Number(n) || 0;
  const body = '$' + nf.format(Math.abs(v));
  if (v < 0) return '−' + body;
  if (sign && v > 0) return '+' + body;
  return body;
}

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function todayStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const monthOf = (dateStr) => dateStr.slice(0, 7);

export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

export function formatMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${y} 年 ${m} 月`;
}

/** 將 2026/1/5、2026.01.05、20260105 等格式正規化為 YYYY-MM-DD；無效回傳 null */
export function normalizeDate(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  let m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (!m) m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) {
    // 民國年 115/01/05
    const r = s.match(/^(\d{2,3})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (r) m = [r[0], String(Number(r[1]) + 1911), r[2], r[3]];
  }
  if (!m) return null;
  const out = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return isValidDate(out) ? out : null;
}
