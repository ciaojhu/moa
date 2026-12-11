// 首次使用設定：確認帳戶名稱並輸入初始餘額（不預設任何金額）
import { h } from './dom.js';
import { attempt } from './sheet.js';
import { parseAmount } from '../core/util.js';
import { ACCOUNT_TYPES } from '../core/constants.js';
import { pickRestoreFile } from './data-tools.js';
import { brandLockup } from './brand.js';
import { BRAND } from '../core/constants.js';

export function renderSetup(ctx) {
  const { repo } = ctx;
  const entries = repo.defaultSetupEntries();
  const err = h('p', { class: 'form-error', role: 'alert' });
  const rows = entries.map((e) => {
    const nameEl = h('input', { type: 'text', value: e.name, maxlength: 40, 'aria-label': '帳戶名稱' });
    const balEl = h('input', { type: 'text', inputmode: 'numeric', placeholder: '餘額', class: 'num-input', 'aria-label': `${e.name} 初始餘額` });
    return { e, nameEl, balEl, el: h('li', { class: 'setup-row' }, h('div', { class: 'setup-name' }, nameEl, h('small', { class: 'muted' }, ACCOUNT_TYPES[e.type].label)), balEl) };
  });

  const finish = async () => {
    err.textContent = '';
    const out = [];
    for (const r of rows) {
      const raw = r.balEl.value.trim();
      const v = raw === '' ? null : parseAmount(raw, { allowNegative: true });
      if (raw !== '' && v == null) { err.textContent = `「${r.nameEl.value}」的餘額請輸入整數`; r.balEl.focus(); return; }
      out.push({ ...r.e, name: r.nameEl.value, initialBalance: v });
    }
    await attempt(() => repo.completeSetup(out), '設定完成');
  };

  return h('div', { class: 'page setup' },
    h('header', { class: 'page-head setup-head' }, brandLockup()),
    h('h1', { class: 'setup-title' }, `歡迎使用 ${BRAND.name}`),
    h('p', { class: 'lead' }, '先確認你的帳戶，並輸入今天的餘額。所有資料只存在這台裝置上，不會上傳。'),
    h('ol', { class: 'setup-steps muted small' },
      h('li', {}, '輸入各帳戶目前餘額（不知道可以先留空，之後再補）'),
      h('li', {}, '之後可在「金流管理 › 帳戶」修改名稱、用途，或新增信用卡、投資帳戶'),
      h('li', {}, '開始記錄收入與支出')),
    h('ul', { class: 'setup-list' }, rows.map((r) => r.el)),
    h('p', { class: 'muted small' }, '只需輸入帳戶名稱與餘額，請勿輸入銀行密碼或完整卡號。'),
    err,
    h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: finish }, '完成設定'),
    h('button', { type: 'button', class: 'btn btn-block btn-ghost', onclick: () => pickRestoreFile(repo) }, '從 JSON 備份還原'));
}
