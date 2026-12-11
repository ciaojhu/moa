// 頁面共用元件
import { h } from './dom.js';
import { addMonths, formatMonth } from '../core/util.js';

export function pageHeader(title, right) {
  return h('header', { class: 'page-head' }, h('h1', {}, title), right ?? null);
}

export function monthNav(ctx) {
  const { state } = ctx;
  return h('div', { class: 'month-nav' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '上個月', onclick: () => ctx.setState({ month: addMonths(state.month, -1) }) }, '‹'),
    h('span', { class: 'month-label' }, formatMonth(state.month)),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '下個月', onclick: () => ctx.setState({ month: addMonths(state.month, 1) }) }, '›'));
}

export function section(title, ...children) {
  return h('section', { class: 'section' }, title ? h('h2', { class: 'section-title' }, title) : null, ...children);
}
