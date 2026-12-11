// App 進入點：狀態、導覽、重新繪製
import { h } from './dom.js';
import { Repo } from '../db/repo.js';
import { todayStr, monthOf } from '../core/util.js';
import { renderOverview } from './pages/overview.js';
import { renderFlow } from './pages/flow.js';
import { renderBudget } from './pages/budget.js';
import { renderPlanning } from './pages/planning.js';
import { renderCards } from './pages/cards.js';
import { openTransactionForm } from './forms.js';
import { closeAllSheets } from './sheet.js';
import { BRAND } from '../core/constants.js';

const PAGES = {
  overview: { label: '財務總覽', icon: 'M3 12h4v8H3zM10 4h4v16h-4zM17 9h4v11h-4z', render: renderOverview },
  flow: { label: '金流管理', icon: 'M4 7h13l-3-3M20 17H7l3 3', render: renderFlow },
  budget: { label: '預算分配', icon: 'M12 3a9 9 0 1 0 9 9h-9z M14 2.5V10h7.5A8 8 0 0 0 14 2.5z', render: renderBudget },
  planning: { label: '財務規劃', icon: 'M4 20V10M10 20V4M16 20v-7M22 20H2', render: renderPlanning },
  // Phase 2：信用卡回饋。不放進底部導覽（維持四個主要頁面），從「金流管理」頁首進入，導覽列標示在金流管理
  cards: { label: '信用卡回饋', render: renderCards, hidden: true, parent: 'flow' },
};

export async function startApp(root) {
  let repo;
  try {
    repo = await Repo.open(undefined, undefined, {
      onBlocked: () => root.replaceChildren(h('div', { class: 'page' }, h('h1', {}, '正在更新資料庫'),
        h('p', {}, `請關閉其他開著 ${BRAND.name} 的分頁或視窗，更新完成後會自動繼續。`))),
      onVersionChange: () => showReloadRequired(),
    });
  } catch (err) {
    root.replaceChildren(h('div', { class: 'page' }, h('h1', {}, '無法開啟資料庫'),
      h('p', {}, err?.message ?? String(err)),
      h('p', { class: 'muted' }, '請確認瀏覽器沒有使用私密瀏覽模式，或允許網站儲存資料。')));
    return;
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

  const initialPage = PAGES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
  const state = {
    page: initialPage, month: monthOf(todayStr()),
    overviewOwner: 'all', flowTab: 'tx', flowAccount: 'all', flowOwner: 'all', flowQuery: '',
    importAccount: '', importOwnership: 'personal',
    cardsTab: 'cards', recInput: { date: todayStr(), computed: false }, offersFilter: 'active',
  };
  const scrollPos = {};

  const main = h('main', { id: 'main', tabindex: '-1' });
  const fab = h('button', { type: 'button', class: 'fab', 'aria-label': '新增交易', onclick: () => openTransactionForm(repo) }, '+');
  const nav = h('nav', { class: 'tabbar', 'aria-label': '主要導覽' });
  root.replaceChildren(main, fab, nav);

  const ctx = {
    repo, state,
    setState(patch, { keepFocus } = {}) { Object.assign(state, patch); render({ keepFocus }); },
    go(page, patch = {}) {
      scrollPos[state.page] = window.scrollY;
      Object.assign(state, patch, { page });
      history.replaceState(null, '', `#${page}`);
      render({ resetScroll: true });
    },
  };

  function renderNav() {
    const current = PAGES[state.page]?.parent ?? state.page;
    nav.replaceChildren(...Object.entries(PAGES).filter(([, p]) => !p.hidden).map(([key, p]) => h('button', {
      type: 'button', class: `tab ${current === key ? 'on' : ''}`, 'aria-current': current === key ? 'page' : null,
      onclick: () => (state.page === key ? window.scrollTo({ top: 0, behavior: 'smooth' }) : ctx.go(key)),
    }, svgIcon(p.icon), h('span', {}, p.label))));
  }

  function render({ keepFocus, resetScroll } = {}) {
    const y = window.scrollY;
    let caret = null;
    if (keepFocus) { const a = document.activeElement; caret = a?.selectionStart ?? null; }
    main.replaceChildren(PAGES[state.page].render(ctx));
    renderNav();
    fab.hidden = !repo.isSetupDone;
    nav.hidden = !repo.isSetupDone;
    if (resetScroll) window.scrollTo(0, scrollPos[state.page] ?? 0);
    else window.scrollTo(0, y);
    if (keepFocus) {
      const el = main.querySelector(`[data-focus-key="${keepFocus}"]`);
      if (el) { el.focus({ preventScroll: true }); if (caret != null) el.setSelectionRange(caret, caret); }
    }
  }

  // B9：跨月自動更新。只有使用者正在看「當月」時才跟著換月；查看歷史月份時不動。
  // 只重新繪製頁面主體，開著的面板（未送出的表單）不受影響。不使用高頻輪詢：
  // 只在「下個月 1 日 00:00」排一次計時器，並在回到前景、視窗取得焦點時重新確認。
  state.currentMonth = state.month;
  const checkMonth = () => {
    const m = monthOf(todayStr());
    if (m === state.currentMonth) return false;
    const following = state.month === state.currentMonth;
    state.currentMonth = m;
    if (following) { state.month = m; render(); }
    return true;
  };
  let monthTimer = null;
  const scheduleMonthCheck = () => {
    clearTimeout(monthTimer);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 1);
    monthTimer = setTimeout(() => { checkMonth(); scheduleMonthCheck(); }, Math.min(next - now, 2 ** 31 - 1));
  };
  const onResume = () => { if (document.visibilityState !== 'hidden') { checkMonth(); scheduleMonthCheck(); } };
  document.addEventListener('visibilitychange', onResume);
  window.addEventListener('focus', onResume);
  window.addEventListener('pageshow', onResume);
  scheduleMonthCheck();

  repo.subscribe(() => render());
  window.addEventListener('hashchange', () => { const p = location.hash.slice(1); if (PAGES[p] && p !== state.page) ctx.go(p); });
  render();
  window.__moa = { repo, ctx }; // 供自動化測試使用
}

/** 其他分頁升級了資料庫：本頁連線已關閉，擋住畫面並請使用者重新整理 */
function showReloadRequired() {
  closeAllSheets();
  if (document.querySelector('.blocking')) return;
  document.body.append(h('div', { class: 'blocking', role: 'alertdialog', 'aria-label': '需要重新整理' },
    h('div', {},
      h('h2', {}, `${BRAND.name} 已在其他分頁更新`),
      h('p', { class: 'muted' }, '為了保護資料，這個頁面已停止存取資料庫。請重新整理後繼續使用。'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => location.reload() }, '重新整理'))));
}

function svgIcon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
