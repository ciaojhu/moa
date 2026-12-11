// MoA 品牌標誌：直接使用正式 App Icon 圖片（與主畫面圖示同一個檔案），不另外繪製
import { h } from './dom.js';
import { BRAND } from '../core/constants.js';

/** 正式品牌圖示：與 manifest／主畫面使用同一個檔案，已列入 Service Worker 預快取 */
export const BRAND_ICON_SRC = 'icons/icon-192.png';

export function brandMark(size = 28) {
  return h('img', {
    src: BRAND_ICON_SRC, width: size, height: size, alt: '', 'aria-hidden': 'true',
    class: 'brand-mark', decoding: 'async', draggable: 'false',
  });
}

/** 完整品牌：標誌＋MoA＋모아＋副標 */
export function brandLockup() {
  return h('div', { class: 'brand' }, brandMark(44),
    h('div', { class: 'brand-text' },
      h('div', { class: 'brand-name' }, BRAND.name, h('span', { class: 'brand-ko' }, BRAND.nameKo)),
      h('div', { class: 'brand-tagline' }, BRAND.tagline)));
}

/** 頁首右側的小標誌 */
export function brandBadge() {
  return h('span', { class: 'brand-badge', 'aria-label': BRAND.full }, brandMark(22), h('span', {}, BRAND.name));
}
