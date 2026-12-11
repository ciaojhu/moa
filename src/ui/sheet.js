// 底部面板、確認視窗與提示訊息
import { h } from './dom.js';

let stack = [];
let escBound = false;

/**
 * B11：按 Escape 只關閉最上層的面板，等同按面板右上角「✕」（走同一個關閉流程，
 * 確認視窗按 Escape 等於「取消」）。以下情況不處理：
 * - 沒有開啟任何面板
 * - 正在用注音／倉頡等輸入法選字（Escape 是用來取消選字，不能把整個面板關掉）
 * - 其他程式已處理過這個按鍵
 */
function onKeydown(e) {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (e.isComposing || e.keyCode === 229) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  e.preventDefault();
  top.close();
}

export function openSheet({ title, body, footer, onClose }) {
  const root = document.getElementById('overlay-root');
  if (!escBound) { document.addEventListener('keydown', onKeydown); escBound = true; }
  let closed = false;
  const close = () => {
    if (closed) return; // 避免重複關閉（例如 Escape 與點擊同時發生）
    closed = true;
    overlay.classList.add('closing');
    stack = stack.filter((s) => s !== api);
    setTimeout(() => overlay.remove(), 160);
    if (!stack.length) document.body.classList.remove('locked');
    onClose?.();
  };
  const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sheet-head' },
      h('h2', {}, title),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '關閉', onclick: () => close() }, '✕')),
    h('div', { class: 'sheet-body' }, body),
    footer ? h('div', { class: 'sheet-foot' }, footer) : null);
  const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) close(); } }, panel);
  root.append(overlay);
  document.body.classList.add('locked');
  const api = { close, panel };
  stack.push(api);
  return api;
}

export function closeAllSheets() { [...stack].forEach((s) => s.close()); }

export function confirmDialog(message, { okText = '確定', danger = false, detail } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; sheet.close(); resolve(v); };
    const sheet = openSheet({
      title: '請確認',
      body: h('div', {}, h('p', { class: 'confirm-msg' }, message), detail ? h('p', { class: 'muted' }, detail) : null),
      footer: [
        h('button', { type: 'button', class: 'btn', onclick: () => finish(false) }, '取消'),
        h('button', { type: 'button', class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onclick: () => finish(true) }, okText),
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
  });
}

export function toast(message, { error = false } = {}) {
  const root = document.getElementById('toast-root');
  const el = h('div', { class: `toast ${error ? 'toast-error' : ''}`, role: 'status' }, message);
  root.append(el);
  setTimeout(() => el.classList.add('hide'), 2600);
  setTimeout(() => el.remove(), 3000);
}

/** 執行寫入並統一處理錯誤訊息 */
export async function attempt(fn, successMsg) {
  try {
    const r = await fn();
    if (successMsg) toast(successMsg);
    return r ?? true;
  } catch (err) {
    toast(err?.errors ? err.errors.join('；') : (err?.message || '發生錯誤'), { error: true });
    return false;
  }
}
