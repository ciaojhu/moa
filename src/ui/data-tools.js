// 資料工具：CSV 匯入、JSON 備份與還原
import { h, select, segmented, field, money } from './dom.js';
import { openSheet, confirmDialog, attempt, toast } from './sheet.js';
import { section } from './common.js';
import { csvToTransactions, CSV_TEMPLATE } from '../io/csv.js';
import { parseBackup } from '../io/backup.js';
import { restoreWithSafetyBackup, buildVerifiedBackup, hasUserData } from '../io/restore.js';
import { OWNERSHIPS, TX_TYPES, BRAND, APP_VERSION } from '../core/constants.js';

const isIOSStandalone = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  && (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone);

/**
 * 儲存檔案。回傳 true 代表已交給系統下載或分享；使用者取消分享時回傳 false；發生錯誤時丟出例外。
 * 注意：瀏覽器不會回報檔案是否真的寫入磁碟，只能確認下載已成功觸發。
 */
export async function saveFile(name, text, mime) {
  const blob = new Blob([text], { type: mime });
  if (isIOSStandalone() && navigator.canShare) {
    const file = new File([blob], name, { type: mime });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return true; } catch (e) { if (e?.name === 'AbortError') return false; }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return true;
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, style: { display: 'none' } });
    input.addEventListener('change', () => { resolve(input.files?.[0] ?? null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

async function readText(file) {
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  // 台灣銀行常見 Big5 編碼：UTF-8 解碼出現大量替代字元時改用 Big5
  if ((text.match(/�/g)?.length ?? 0) > 2) {
    try { text = new TextDecoder('big5').decode(buf); } catch { /* 不支援時保留 UTF-8 */ }
  }
  return text;
}

/** 下載目前資料的備份；只有下載成功觸發時才更新「上次備份」日期 */
export async function exportBackup(repo) {
  const built = buildVerifiedBackup(repo.snapshot());
  const saved = await saveFile(built.fileName, built.text, 'application/json');
  if (!saved) { toast('已取消備份'); return false; }
  await repo.setSetting('lastBackupAt', built.exportedAt);
  toast('已產生備份檔');
  return true;
}

export async function pickRestoreFile(repo) {
  const file = await pickFile('application/json,.json');
  if (!file) return;
  let parsed;
  try { parsed = parseBackup(await readText(file)); } catch (err) {
    openSheet({ title: '無法還原', body: h('div', {}, h('p', {}, '備份檔有以下問題，資料沒有任何變更：'), h('ul', { class: 'error-list' }, (err.errors ?? [err.message]).map((e) => h('li', {}, e)))) });
    return;
  }
  const c = parsed.counts ?? {};
  const when = parsed.exportedAt ? new Date(parsed.exportedAt).toLocaleString('zh-TW') : '未知';
  const willBackup = hasUserData(repo);
  const ok = await confirmDialog('還原會以備份檔「完全取代」目前裝置上的所有資料，確定繼續？', {
    okText: willBackup ? '先備份再還原' : '還原', danger: true,
    detail: `備份時間：${when}｜帳戶 ${c.accounts ?? parsed.data.accounts.length} 個、交易 ${c.transactions ?? parsed.data.transactions.length} 筆、目標 ${c.goals ?? parsed.data.goals.length} 個。`
      + (willBackup ? '還原前會先自動下載目前資料的備份；備份沒有完成就不會還原。' : '目前裝置上沒有資料，會直接還原。'),
  });
  if (!ok) return;
  try {
    const r = await restoreWithSafetyBackup({ repo, parsed, saveBackup: (name, text) => saveFile(name, text, 'application/json') });
    toast(r.safetyBackup ? `已備份原資料（${r.safetyBackup.fileName}）並完成還原` : '已還原備份');
  } catch (err) {
    openSheet({ title: '沒有還原', body: h('div', {}, h('p', {}, err?.message || '還原失敗，原有資料沒有任何變更。')) });
  }
}

async function startCsvImport(ctx, opts) {
  const { repo } = ctx;
  const file = await pickFile('.csv,text/csv,text/plain');
  if (!file) return;
  const text = await readText(file);
  const result = csvToTransactions(text, {
    accounts: repo.accounts, categories: repo.categories, existing: repo.transactions,
    defaultAccountId: opts.accountId, defaultOwnership: opts.ownership,
  });
  if (result.missing.length) {
    openSheet({ title: '無法匯入', body: h('div', {}, h('ul', { class: 'error-list' }, result.missing.map((m) => h('li', {}, m))),
      h('p', { class: 'muted small' }, '可下載 CSV 範本參考欄位格式。')) });
    return;
  }
  openImportPreview(repo, file.name, result);
}

function dupLabel(r) {
  if (r.dupReason === 'existing') return r.dupOfLine ? `與現有交易相同（也與第 ${r.dupOfLine} 行相同）` : '與現有交易相同';
  return `與第 ${r.dupOfLine} 行相同`;
}

function openImportPreview(repo, fileName, { rows }) {
  const valid = rows.filter((r) => !r.errors.length);
  const bad = rows.filter((r) => r.errors.length);
  const dups = valid.filter((r) => r.duplicate);
  const state = { skipDup: true };
  const accById = repo.accountsById, catById = repo.categoriesById;
  const countEl = h('strong', {});
  const btn = h('button', { type: 'button', class: 'btn btn-primary' });
  const toImport = () => valid.filter((r) => !(state.skipDup && r.duplicate));
  const refresh = () => {
    const n = toImport().length;
    countEl.textContent = String(n);
    btn.textContent = `匯入 ${n} 筆`;
    btn.disabled = n === 0;
  };
  const preview = valid.slice(0, 50).map((r) => h('li', { class: r.duplicate ? 'dup' : '' },
    h('span', {}, h('span', { class: 'muted small' }, r.input.date + ' '),
      `${TX_TYPES[r.input.type].label}・${accById.get(r.input.accountId)?.name}`,
      r.input.categoryId ? `・${catById.get(r.input.categoryId)?.name}` : '',
      r.duplicate ? h('small', { class: 'tag' }, dupLabel(r)) : null),
    money(r.input.type === 'adjustment' ? r.input.amount : r.input.amount)));

  btn.addEventListener('click', async () => {
    const list = toImport().map((r) => r.input);
    const ok = await attempt(() => repo.importTransactions(list), `已匯入 ${list.length} 筆交易`);
    if (ok) sheet.close();
  });

  const body = h('div', { class: 'form' },
    h('p', {}, `檔案：${fileName}`),
    h('div', { class: 'summary-strip' },
      h('div', {}, h('small', {}, '可匯入'), h('span', { class: 'num' }, String(valid.length))),
      h('div', {}, h('small', {}, '有錯誤'), h('span', { class: `num ${bad.length ? 'neg' : ''}` }, String(bad.length))),
      h('div', {}, h('small', {}, '疑似重複'), h('span', { class: 'num' }, String(dups.length)))),
    dups.length ? h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: true, onchange: (e) => { state.skipDup = e.target.checked; refresh(); } }),
      '略過疑似重複的資料：與現有交易相同（日期、類型、金額、帳戶、備註都相同），或與同一檔案中前面的列完全相同') : null,
    dups.length ? h('div', { class: 'subsection', 'data-section': 'dups' }, h('h3', {}, '疑似重複（勾選略過時不會匯入）'),
      h('ul', { class: 'error-list dup-list' }, dups.slice(0, 50).map((r) => h('li', {}, `第 ${r.line} 行：${dupLabel(r)}`)))) : null,
    bad.length ? h('div', { class: 'subsection' }, h('h3', {}, '以下資料不會匯入'),
      h('ul', { class: 'error-list' }, bad.slice(0, 50).map((r) => h('li', {}, `第 ${r.line} 行：${r.errors.join('、')}`)))) : null,
    valid.length ? h('div', { class: 'subsection' }, h('h3', {}, `預覽${valid.length > 50 ? '（前 50 筆）' : ''}`), h('ul', { class: 'mini-list' }, preview)) : null,
    h('p', { class: 'muted small' }, '將匯入 ', countEl, ' 筆。匯入後可在交易列表逐筆修改或刪除。'));
  refresh();
  const sheet = openSheet({ title: 'CSV 匯入預覽', body, footer: [btn] });
}

export function renderDataTab(ctx) {
  const { repo } = ctx;
  const last = repo.setting('lastBackupAt');
  const days = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null;
  // B10：預設帳戶與歸屬保存在 App 狀態中，資料變動重新繪製時不會被重設。
  // 選擇的帳戶被刪除或封存時，回到「依 CSV 帳戶欄位」，不會選到封存帳戶。
  const { state } = ctx;
  const usable = repo.accounts.filter((a) => !a.archived);
  if (state.importAccount && !usable.some((a) => a.id === state.importAccount)) state.importAccount = '';
  const opts = {
    get accountId() { return state.importAccount ?? ''; },
    get ownership() { return state.importOwnership ?? 'personal'; },
  };
  const accSel = select([{ value: '', label: '依 CSV「帳戶」欄位' }, ...usable.map((a) => ({ value: a.id, label: a.name }))], opts.accountId,
    { 'aria-label': '預設帳戶', onchange: (e) => { state.importAccount = e.target.value; } });

  return h('div', {},
    section('CSV 匯入',
      h('p', { class: 'muted small' }, '支援欄位：日期、類型、金額、帳戶、轉入帳戶、分類、資金歸屬、備註。有填「類型」時，金額一律填正數，由類型決定收支方向（餘額調整可填負數）；沒有「類型」時，負數視為支出、正數視為收入。也支援銀行對帳單的「支出金額／存入金額」兩欄格式（填正數，兩欄擇一）。'),
      field('預設帳戶（CSV 沒有帳戶欄位時使用）', accSel),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, '預設資金歸屬'),
        segmented(Object.entries(OWNERSHIPS).map(([value, o]) => ({ value, label: o.short ?? o.label })), opts.ownership, (v) => { state.importOwnership = v; }, { name: '預設資金歸屬', small: true })),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => startCsvImport(ctx, opts) }, '選擇 CSV 檔案'),
        h('button', { type: 'button', class: 'btn', onclick: () => saveFile('moa-import-template.csv', CSV_TEMPLATE, 'text/csv') }, '下載範本'))),
    section('備份與還原',
      h('p', { class: days == null || days > 30 ? 'notice warn' : 'muted small' },
        last ? `上次備份：${new Date(last).toLocaleString('zh-TW')}（${days} 天前）` : '尚未備份過。資料只存在這台裝置，建議定期下載備份。'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => attempt(() => exportBackup(repo)) }, '下載 JSON 備份'),
        h('button', { type: 'button', class: 'btn', onclick: () => pickRestoreFile(repo) }, '從備份還原')),
      h('p', { class: 'muted small' }, '備份檔包含帳戶、交易、分類、預算、目標與設定。換手機或清除瀏覽器資料前，請先備份。')),
    section('隱私',
      h('p', { class: 'muted small' }, '所有資料儲存在這台裝置的瀏覽器資料庫（IndexedDB），不會上傳到任何伺服器，也不需要註冊。App 不保存銀行密碼或完整卡號。'),
      h('p', { class: 'muted small about' }, `${BRAND.full}・${BRAND.tagline}・版本 ${APP_VERSION}`)));
}
