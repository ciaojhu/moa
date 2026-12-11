// 輕量 DOM 工具：一律使用 textContent，避免 XSS
import { formatMoney } from '../core/util.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const money = (n, opts = {}) => h('span', {
  class: `num ${opts.tone ?? (opts.colored ? (n > 0 ? 'pos' : n < 0 ? 'neg' : '') : '')} ${opts.class ?? ''}`,
}, formatMoney(n, opts));

export function select(options, value, attrs = {}) {
  return h('select', attrs, options.map((o) => o.group
    ? h('optgroup', { label: o.group }, o.options.map((x) => h('option', { value: x.value, selected: x.value === value }, x.label)))
    : h('option', { value: o.value, selected: o.value === value, disabled: o.disabled }, o.label)));
}

/** 分段選擇鈕 */
export function segmented(options, value, onChange, { name = 'seg', small = false } = {}) {
  const wrap = h('div', { class: `seg ${small ? 'seg-sm' : ''}`, role: 'radiogroup', 'aria-label': name });
  const render = (cur) => {
    wrap.replaceChildren(...options.map((o) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(o.value === cur),
      class: o.value === cur ? 'on' : '',
      onclick: () => { render(o.value); onChange(o.value); },
    }, o.label)));
  };
  render(value);
  return wrap;
}

export function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, hint ? h('span', { class: 'field-hint' }, hint) : null);
}

export function progressBar(ratio, { over = false } = {}) {
  const pct = Math.max(0, Math.min(1, ratio)) * 100;
  return h('div', { class: `bar ${over ? 'over' : ''}`, role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 },
    h('div', { class: 'bar-fill', style: { width: `${pct}%` } }));
}

export function emptyState(title, text, action) {
  return h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, title), text ? h('p', { class: 'muted' }, text) : null, action);
}
