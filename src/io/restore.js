// 還原流程：先備份目前資料，備份成功才還原（R3）
import { createBackup, backupFileName } from './backup.js';
import { STORES, DEFAULT_CATEGORIES } from '../core/constants.js';

export class SafetyBackupError extends Error {
  constructor(message) { super(message); this.name = 'SafetyBackupError'; this.errors = [message]; }
}

const APP_ONLY_SETTING_KEYS = new Set(['lastBackupAt', 'a2hsDismissed', 'setupDone']);
const DEFAULT_BY_KEY = new Map(DEFAULT_CATEGORIES.map((c) => [c.key, c]));

/**
 * 系統預設分類是否異常或被使用者修改過（改名、改種類、改預算項目）。
 * 缺少 key、或 key 不在預設清單內，都無法確認是否為原始預設分類，視為資料異常（回傳 true）。
 */
function isModifiedDefault(c) {
  if (typeof c.key !== 'string' || !c.key) return true;
  const d = DEFAULT_BY_KEY.get(c.key);
  if (!d) return true;
  return c.name !== d.name || c.kind !== d.kind || (c.budgetGroup ?? null) !== (d.budgetGroup ?? null);
}

/**
 * 讀取判斷所需的六種資料。任何一種缺少（undefined）、不是陣列或讀取時發生錯誤，回傳 null。
 * 實際 Repo：accounts／transactions／goals／budgets／categories 為 getter，settings 存在 repo.data.settings，
 * 全新安裝時六者都是陣列（categories 為 37 個預設分類），因此不會被誤判。
 */
function readCollections(repo) {
  const settings = repo.data !== undefined ? repo.data?.settings : repo.settings;
  const out = {
    accounts: repo.accounts,
    transactions: repo.transactions,
    goals: repo.goals,
    budgets: repo.budgets,
    categories: repo.categories,
    settings,
  };
  if (!Object.values(out).every(Array.isArray)) return null;
  // Phase 2：信用卡回饋資料。實際 Repo 一定提供這三個欄位（getter），提供時必須是陣列，否則視為無法確認；
  // 沒有提供這些欄位的資料來源（Phase 2 之前的資料形狀）視為沒有信用卡資料。
  for (const k of ['cards', 'offers', 'rewardRecords']) {
    if (!(k in repo)) { out[k] = []; continue; }
    const v = repo[k];
    if (!Array.isArray(v)) return null;
    out[k] = v;
  }
  return out;
}

/**
 * 目前裝置上是否有需要保護的使用者資料（備份提醒與還原前判斷共用，Phase 1B.1）。
 * 以下任一項成立就算有資料：
 * - 帳戶（不論餘額，包含 0 或未設定）、交易、預算（不論金額，包含 0）、目標（不論是否提撥）
 * - 信用卡產品、優惠方案、回饋紀錄（Phase 2）
 * - 自訂分類；或系統預設分類被改名、改種類、改預算項目、被刪除（缺少任何一項，包含全部消失）
 * - App 內部用途以外的設定
 * 只有完整、未修改的系統預設分類與 App 內部設定時，不算有資料（真正的全新安裝）。
 * 無法確認資料狀態時，一律採保守原則視為有資料：
 * - 六種資料任一缺少（undefined）、不是陣列或讀取發生錯誤
 * - 分類資料損壞、預設分類缺少 key 或使用未知的 key、同一個 key 出現多次
 */
export function hasUserData(repo) {
  try {
    const c = readCollections(repo);
    if (!c) return true;
    if (c.accounts.length || c.transactions.length || c.goals.length || c.budgets.length) return true;
    if (c.cards.length || c.offers.length || c.rewardRecords.length) return true; // 信用卡、優惠、回饋紀錄
    if (c.categories.some((x) => !x || typeof x !== 'object' || x.builtin !== true || isModifiedDefault(x))) return true;
    // 預設分類必須完整存在：缺少任何一項（包含全部消失、分類資料為空）都視為已有使用者資料
    const keys = new Set(c.categories.map((x) => x.key));
    // v1.2.2：分類 key 必須唯一。前面的檢查已確保每個分類都是 key 合法、未修改的預設分類，
    // 因此數量不同只可能是同一個 key 出現多次（例如被複製、ID 不同但 key 相同），視為已有資料。
    if (keys.size !== c.categories.length) return true;
    if (DEFAULT_CATEGORIES.some((d) => !keys.has(d.key))) return true;
    return c.settings.some((x) => !x || typeof x.key !== 'string' || !APP_ONLY_SETTING_KEYS.has(x.key));
  } catch {
    return true;
  }
}

/** 產生目前資料的備份文字，並確認內容可完整讀回 */
export function buildVerifiedBackup(snapshot, now = new Date()) {
  const backup = createBackup(snapshot, now);
  const text = JSON.stringify(backup, null, 2);
  const back = JSON.parse(text);
  for (const s of STORES) {
    if (!Array.isArray(back.data?.[s]) || back.data[s].length !== snapshot[s].length) {
      throw new SafetyBackupError('目前資料的備份內容不完整，已取消還原，原有資料沒有任何變更');
    }
  }
  return { text, fileName: backupFileName(now), exportedAt: backup.exportedAt };
}

/**
 * @param repo       資料存取層
 * @param parsed     parseBackup() 的結果（已驗證）
 * @param saveBackup (fileName, text) => Promise<boolean>，只有回傳 true 才視為備份成功
 */
export async function restoreWithSafetyBackup({ repo, parsed, saveBackup }) {
  let safety = null;
  if (hasUserData(repo)) {
    let built;
    try { built = buildVerifiedBackup(repo.snapshot()); } catch (err) {
      throw err instanceof SafetyBackupError ? err : new SafetyBackupError('無法產生目前資料的備份，已取消還原，原有資料沒有任何變更');
    }
    let saved = false;
    try { saved = await saveBackup(built.fileName, built.text); } catch { saved = false; }
    if (saved !== true) throw new SafetyBackupError('目前資料的備份沒有完成，已取消還原，原有資料沒有任何變更');
    safety = built;
  }
  await repo.replaceAll(parsed.data);
  // 還原後的資料與該備份檔完全相同，因此把該檔的備份時間記為「上次備份」
  if (parsed.exportedAt) {
    const restored = repo.setting('lastBackupAt');
    if (!restored || restored < parsed.exportedAt) await repo.setSetting('lastBackupAt', parsed.exportedAt);
  }
  return { safetyBackup: safety ? { fileName: safety.fileName, exportedAt: safety.exportedAt } : null };
}
