// Service Worker 註冊與版本更新提示
import { h } from './dom.js';
import { BRAND } from '../core/constants.js';

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  if (new URLSearchParams(location.search).has('nosw')) return;

  let userAccepted = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // 只有使用者按下「重新整理」才換版，避免頁面在操作中被重新載入
    if (userAccepted) location.reload();
  });

  window.addEventListener('load', async () => {
    let reg;
    try { reg = await navigator.serviceWorker.register('./sw.js'); } catch { return; } // 失敗時不影響使用
    const offer = (worker) => {
      if (!worker || !navigator.serviceWorker.controller) return; // 首次安裝不需提示
      showUpdateBar(() => { userAccepted = true; worker.postMessage({ type: 'SKIP_WAITING' }); });
    };
    if (reg.waiting) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
    window.__moaSW = reg; // 供自動化測試使用
  });
}

function showUpdateBar(onAccept) {
  if (document.querySelector('.update-bar')) return;
  const bar = h('div', { class: 'update-bar', role: 'status' },
    h('span', {}, `${BRAND.name} 有新版本`),
    h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: () => { bar.querySelector('button').disabled = true; onAccept(); } }, '重新整理'),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '稍後', onclick: () => bar.remove() }, '✕'));
  document.body.append(bar);
}
