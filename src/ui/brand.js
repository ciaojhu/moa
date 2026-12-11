// MoA 品牌標誌：三道資金流匯聚成一點（聚集、匯流、累積）
import { h } from './dom.js';
import { BRAND } from '../core/constants.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

export function brandMark(size = 28) {
  const svg = el('svg', { viewBox: '0 0 512 512', width: size, height: size, class: 'brand-mark', 'aria-hidden': 'true' });
  svg.append(el('rect', { width: 512, height: 512, rx: 112, fill: '#1f5f4a' }));
  const g = el('g', { fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 28 });
  g.append(
    el('path', { d: 'M120 170C214 170 236 256 330 256', stroke: '#9fd4bc' }),
    el('path', { d: 'M120 342C214 342 236 256 330 256', stroke: '#9fd4bc' }),
    el('path', { d: 'M120 256H330', stroke: '#f6f5f1' }),
  );
  svg.append(g, el('circle', { cx: 362, cy: 256, r: 50, fill: '#f6f5f1' }));
  return svg;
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
