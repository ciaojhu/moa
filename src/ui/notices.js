// 總覽頁的精簡提醒：備份提醒（R7）與 iPhone 加入主畫面提醒（R5）
import { h } from './dom.js';
import { attempt } from './sheet.js';
import { exportBackup } from './data-tools.js';
import { BRAND } from '../core/constants.js';
import { hasUserData } from '../io/restore.js';

export const BACKUP_REMIND_DAYS = 30;

/** 是否需要備份提醒：有資料，且從未備份或超過 30 天 */
export function backupReminder(repo, now = Date.now()) {
  if (!hasUserData(repo)) return null;
  const last = repo.setting('lastBackupAt');
  if (!last) return { never: true, days: null };
  const days = Math.floor((now - new Date(last).getTime()) / 86400000);
  return days > BACKUP_REMIND_DAYS ? { never: false, days } : null;
}

/** iOS／iPadOS 的瀏覽器分頁（尚未加入主畫面） */
export function isIOSBrowserTab(nav = navigator, mm = window.matchMedia?.bind(window)) {
  const ua = nav.userAgent || '';
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1);
  if (!iOS) return false;
  const standalone = nav.standalone === true || !!mm?.('(display-mode: standalone)').matches;
  return !standalone;
}

export function renderOverviewNotices(ctx) {
  const { repo } = ctx;
  const out = [];
  const b = backupReminder(repo);
  if (b) {
    out.push(h('div', { class: 'notice-compact warn', 'data-notice': 'backup' },
      h('span', { class: 'nc-text' }, b.never ? '還沒有備份過資料，建議下載一份備份。' : `已 ${b.days} 天沒有備份。`),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => attempt(() => exportBackup(repo)) }, '立即備份')));
  }
  if (isIOSBrowserTab() && !repo.setting('a2hsDismissed', false)) {
    out.push(h('div', { class: 'notice-compact', 'data-notice': 'a2hs' },
      h('span', { class: 'nc-text' }, `建議把 ${BRAND.name} 加入主畫面：資料保存更穩定，也能離線使用。做法：在 Safari 點「分享」按鈕，選「加入主畫面」。`),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '不再提醒', onclick: () => attempt(() => repo.setSetting('a2hsDismissed', true)) }, '✕')));
  }
  return out;
}
