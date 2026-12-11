// IndexedDB 封裝：只負責開啟資料庫與基本讀寫，不含商業邏輯
import { DB_NAME, DB_VERSION, STORES, LEGACY_DUP_KEY } from '../core/constants.js';
import { migrateLegacyBudgets } from '../core/budget.js';
import { todayStr } from '../core/util.js';

/** 在升級交易中遷移舊版預算（沒有 month 欄位的資料）；不刪除任何 store，不更動其他資料 */
function migrateBudgetsV2(tx) {
  const budgetsStore = tx.objectStore('budgets');
  const getB = budgetsStore.getAll();
  getB.onsuccess = () => {
    const budgets = getB.result;
    if (!budgets.some((b) => b.month == null)) return;
    const getT = tx.objectStore('transactions').getAll();
    getT.onsuccess = () => {
      const { budgets: next, dropped } = migrateLegacyBudgets(budgets, getT.result, todayStr().slice(0, 7));
      for (const b of next) budgetsStore.put(b);
      if (dropped.length) {
        const settings = tx.objectStore('settings');
        const getS = settings.get(LEGACY_DUP_KEY);
        getS.onsuccess = () => {
          settings.put({ key: LEGACY_DUP_KEY, value: [...(getS.result?.value ?? []), ...dropped] });
          for (const d of dropped) budgetsStore.delete(d.id); // 已完整保存在設定中
        };
      }
    };
  };
}

const reqP = (req) => new Promise((res, rej) => {
  req.onsuccess = () => res(req.result);
  req.onerror = () => rej(req.error);
});

/**
 * 開啟資料庫
 * @param hooks.onBlocked  其他分頁仍開著舊版本、升級暫時被擋住時呼叫（升級會在其他分頁關閉連線後自動繼續）
 * @param hooks.onVersionChange  其他分頁要升級資料庫時呼叫；此時本頁連線已關閉，需要重新整理
 */
export function openDB(name = DB_NAME, idb = globalThis.indexedDB, hooks = {}) {
  return new Promise((resolve, reject) => {
    if (!idb) { reject(new Error('此瀏覽器不支援 IndexedDB')); return; }
    const req = idb.open(name, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      for (const s of STORES) {
        if (db.objectStoreNames.contains(s)) continue;
        const store = db.createObjectStore(s, { keyPath: s === 'settings' ? 'key' : 'id' });
        if (s === 'transactions') {
          store.createIndex('date', 'date');
          store.createIndex('accountId', 'accountId');
          store.createIndex('toAccountId', 'toAccountId');
        }
        if (s === 'offers') store.createIndex('cardId', 'cardId');
        if (s === 'rewardRecords') {
          store.createIndex('offerId', 'offerId');
          store.createIndex('cardId', 'cardId');
        }
      }
      // v1 → v2：預算改為每月獨立保存。在同一個升級交易內完成，失敗時整個升級回復，資料維持 v1 原狀。
      if (ev.oldVersion >= 1 && ev.oldVersion < 2) migrateBudgetsV2(req.transaction);
    };
    req.onsuccess = () => {
      const db = req.result;
      const store = new Store(db);
      // 其他分頁要升級資料庫：立刻關閉本頁連線，避免擋住升級，並通知介面提示重新整理
      db.onversionchange = () => {
        db.close();
        store.closed = true;
        hooks.onVersionChange?.();
      };
      resolve(store);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => hooks.onBlocked?.();
  });
}

export class Store {
  constructor(db) { this.db = db; this.closed = false; }

  async getAll(store) {
    const tx = this.db.transaction(store, 'readonly');
    return reqP(tx.objectStore(store).getAll());
  }

  async get(store, key) {
    const tx = this.db.transaction(store, 'readonly');
    return reqP(tx.objectStore(store).get(key));
  }

  /**
   * 原子性批次寫入：ops = [{ store, op: 'put'|'delete'|'clear', value?, key? }]
   * 任一失敗則整批回滾。
   */
  write(ops) {
    if (this.closed) return Promise.reject(new Error('資料庫已在其他分頁更新，請重新整理頁面後再操作'));
    const names = [...new Set(ops.map((o) => o.store))];
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(names, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('寫入中止'));
      try {
        for (const o of ops) {
          const s = tx.objectStore(o.store);
          if (o.op === 'put') s.put(o.value);
          else if (o.op === 'delete') s.delete(o.key);
          else if (o.op === 'clear') s.clear();
        }
      } catch (err) { tx.abort(); reject(err); }
    });
  }

  close() { this.closed = true; this.db.close(); }
}
