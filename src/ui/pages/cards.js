// 信用卡回饋（Phase 2）：我的卡片、最佳推薦、優惠中心、回饋紀錄
import { h, select, segmented, field, money, emptyState, progressBar } from '../dom.js';
import { section } from '../common.js';
import { openSheet, attempt, confirmDialog } from '../sheet.js';
import { todayStr, parseAmount } from '../../core/util.js';
import {
  REWARD_TYPES, SOURCE_TYPES, OFFER_KINDS, STATUS_LABELS, recommend, offerStatus, offerIssues,
  isStale, isExpiringSoon, formatRate, unitLabel, usageSummary,
} from '../../core/rewards.js';
import {
  openCardForm, openOfferForm, openRecordFromRecommendation, openRecordFromTransaction,
  openManualRecord, openRefund, openRecordEdit, cardLabel,
} from '../card-forms.js';
import { parseOffersImport, OFFERS_TEMPLATE } from '../../io/offers-import.js';
import { saveFile } from '../data-tools.js';

const TABS = [
  { value: 'cards', label: '我的卡片' }, { value: 'recommend', label: '最佳推薦' },
  { value: 'offers', label: '優惠中心' }, { value: 'records', label: '回饋紀錄' },
];
const catName = (repo) => (id) => repo.categoriesById.get(id)?.name ?? '（已刪除的分類）';
const openOffer = (repo) => (cardId, offer) => openOfferForm(repo, cardId, offer);

export function renderCards(ctx) {
  const tab = ctx.state.cardsTab;
  const content = { cards: renderMyCards, recommend: renderRecommend, offers: renderOfferCenter, records: renderRecords }[tab](ctx);
  return h('div', { class: 'page' },
    h('header', { class: 'page-head' },
      h('div', { class: 'head-left' },
        h('button', { type: 'button', class: 'back-btn', 'aria-label': '返回金流管理', onclick: () => ctx.go('flow') }, '‹ 金流管理'),
        h('h1', {}, '信用卡回饋'))),
    segmented(TABS, tab, (v) => ctx.setState({ cardsTab: v }), { name: '信用卡回饋分頁' }),
    content);
}

// ---------------------------------------------------------------------
// 我的卡片
// ---------------------------------------------------------------------
function renderMyCards(ctx) {
  const { repo } = ctx;
  const today = todayStr();
  const cards = repo.cards;
  const accById = repo.accountsById;
  const rows = cards.map((c) => {
    const offers = repo.offers.filter((o) => o.cardId === c.id);
    const active = offers.filter((o) => offerStatus(o, today) === 'active').length;
    const pending = offers.filter((o) => offerIssues(o).length).length;
    return h('li', {},
      h('button', { type: 'button', class: `acc-row ${c.active ? '' : 'archived'}`, onclick: () => openCardForm(repo, c, openOffer(repo)) },
        h('div', {},
          h('div', { class: 'acc-name' }, cardLabel(c),
            c.primary ? h('small', { class: 'tag accent' }, '主要推薦') : null,
            c.active ? null : h('small', { class: 'tag' }, '停用')),
          h('div', { class: 'muted small' }, `${c.bank}・${c.name}${c.last4 ? `・末四碼 ${c.last4}` : ''}`),
          h('div', { class: 'muted small' }, `優惠 ${offers.length} 個（有效 ${active}）`, pending ? h('span', { class: 'warn-text' }, `・條件待確認 ${pending}`) : null,
            c.accountId ? `・連結帳戶：${accById.get(c.accountId)?.name ?? '（不存在）'}` : '')),
        h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')));
  });
  return h('div', {},
    cards.length ? section(null, h('ul', { class: 'acc-list' }, rows))
      : emptyState('還沒有信用卡', '新增你持有的信用卡，再為每張卡建立優惠方案，就能在消費前比較哪張卡最划算。'),
    h('button', { type: 'button', class: 'btn btn-block', onclick: () => openCardForm(repo, null, openOffer(repo)) }, '＋ 新增信用卡'),
    h('p', { class: 'muted small' }, '這裡的信用卡是「信用卡產品」，用來管理優惠與回饋；帳單欠款與繳款仍在「金流管理 › 帳戶」的信用卡帳戶中記錄，兩者可以連結，但不會互相重複計算。'));
}

// ---------------------------------------------------------------------
// 最佳推薦
// ---------------------------------------------------------------------
function renderRecommend(ctx) {
  const { repo, state } = ctx;
  const inp = state.recInput;
  const amount = h('input', { type: 'text', inputmode: 'numeric', class: 'input-amount', value: inp.amount ?? '', placeholder: '0', 'aria-label': '消費金額' });
  const cat = select([{ value: '', label: '不指定' }, ...repo.categories.filter((c) => c.kind === 'expense').map((c) => ({ value: c.id, label: c.name }))], inp.categoryId ?? '', { 'aria-label': '消費類別' });
  const merchant = h('input', { type: 'text', value: inp.merchant ?? '', maxlength: 60, placeholder: '例如：全聯、momo', 'aria-label': '消費通路或商店' });
  const date = h('input', { type: 'date', value: inp.date ?? todayStr(), 'aria-label': '消費日期' });
  const pay = h('input', { type: 'text', value: inp.paymentMethod ?? '', maxlength: 60, placeholder: '選填，例如：Apple Pay', 'aria-label': '支付方式' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const run = () => {
    const a = parseAmount(amount.value);
    if (!a) { err.textContent = '請輸入大於 0 的整數金額'; return; }
    if (!date.value) { err.textContent = '請選擇消費日期'; return; }
    ctx.setState({ recInput: { amount: a, categoryId: cat.value || null, merchant: merchant.value.trim(), date: date.value, paymentMethod: pay.value.trim(), computed: true } });
  };
  const form = h('div', { class: 'form rec-form' },
    field('消費金額', amount), field('消費類別', cat), field('消費通路或商店', merchant), field('消費日期', date), field('支付方式', pay), err,
    h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: run }, '計算推薦'));

  let results = null;
  if (inp.computed) {
    if (!repo.cards.length) results = emptyState('還沒有信用卡', '請先在「我的卡片」新增信用卡與優惠。');
    else {
      const input = { amount: inp.amount, categoryId: inp.categoryId, merchant: inp.merchant, date: inp.date, paymentMethod: inp.paymentMethod };
      const rec = recommend({ cards: repo.cards, offers: repo.offers, records: repo.rewardRecords }, input, catName(repo));
      results = renderRecResults(ctx, rec, input);
    }
  }
  return h('div', {}, section(null, form), results);
}

function renderRecResults(ctx, rec, input) {
  const { repo } = ctx;
  const out = [];
  if (!rec.results.length) return section(null, emptyState('沒有啟用中的信用卡', '停用的卡片不列入推薦。'));
  if (rec.noMatch) {
    out.push(h('div', { class: 'notice warn', 'data-result': 'no-match' }, '目前沒有任何卡片有符合條件、可確認價值的回饋，因此不推薦特定卡片。以下列出各卡不適用的原因。'));
  } else {
    out.push(section(rec.tie ? `並列推薦（${rec.best.length} 張卡預估回饋相同）` : '最推薦',
      ...rec.best.map((r) => resultCard(repo, r, input, true))));
  }
  if (rec.valueUnknownOnly.length) {
    out.push(h('p', { class: 'notice plain small' }, `${rec.valueUnknownOnly.map((r) => cardLabel(r.card)).join('、')} 有點數或其他回饋，但價值尚未確認，無法與現金回饋直接比較。`));
  }
  const others = rec.results.filter((r) => !rec.best.includes(r));
  if (others.length) {
    out.push(section(rec.noMatch ? '各卡比較' : '其他卡片比較', h('ul', { class: 'cmp-list' }, others.map((r) => h('li', {},
      h('details', {}, h('summary', {}, h('span', { class: 'cmp-name' }, cardLabel(r.card)),
        h('span', { class: 'cmp-val' }, r.value > 0 ? `NT$${r.value.toLocaleString('en-US')}` : (r.unvalued.length || r.alternatives.length) ? '價值待確認' : '沒有回饋')),
      resultCard(repo, r, input, false)))))));
  }
  if (rec.inactiveCount) out.push(h('p', { class: 'muted small' }, `另有 ${rec.inactiveCount} 張停用的卡片未列入推薦。`));
  return h('div', { class: 'rec-results' }, out);
}

function resultCard(repo, r, input, highlight) {
  const lines = [];
  lines.push(h('div', { class: 'rec-head' },
    h('div', {}, h('div', { class: 'acc-name' }, cardLabel(r.card), r.card.primary ? h('small', { class: 'tag accent' }, '主要推薦') : null),
      h('div', { class: 'muted small' }, `${r.card.bank}・${r.card.name}`)),
    h('div', { class: 'rec-value' },
      h('small', {}, r.estimate ? '預估回饋（估算）' : '預估回饋'),
      r.value > 0 ? money(r.value, { class: 'strong' }) : h('span', { class: 'muted' }, (r.unvalued.length || r.alternatives.length) ? '價值待確認' : 'NT$0'))));
  const typeLines = Object.entries(r.byType).filter(([, v]) => v > 0).map(([t, v]) => `${REWARD_TYPES[t].label} ${v.toLocaleString('en-US')} ${REWARD_TYPES[t].unit}`);
  if (typeLines.length > 1 || (typeLines.length === 1 && !r.byType.cash)) lines.push(h('p', { class: 'muted small' }, `回饋內容：${typeLines.join('＋')}（不同形式分開計算）`));
  for (const e of r.applied) {
    const o = e.offer;
    lines.push(h('div', { class: 'rec-offer' },
      h('div', { class: 'row-between' }, h('strong', {}, o.name, h('small', { class: 'tag' }, OFFER_KINDS[o.kind])), h('span', { class: 'num' }, unitLabel(o, e.reward))),
      h('ul', { class: 'plain-list small' },
        ...e.steps.map((s) => h('li', {}, s)),
        ...e.caps.map((c) => h('li', {}, c.unknown ? `${c.label}上限 ${unitLabel(o, c.cap)}：缺少帳單週期起始日，無法計算剩餘額度` : c.period === 'perTx' ? `單筆上限 ${unitLabel(o, c.cap)}` : `${c.label}上限 ${unitLabel(o, c.cap)}，本次前剩餘 ${unitLabel(o, c.remaining)}`)),
        h('li', {}, o.requiresRegistration ? `需要登錄：${o.registered ? '已完成' : '尚未完成'}` : '不需要登錄'),
        o.minSpend != null ? h('li', {}, `最低消費門檻 NT$${o.minSpend.toLocaleString('en-US')}（已達成）`) : null,
        h('li', {}, o.endDate ? `優惠到期日：${o.endDate}` : '未設定到期日'))));
  }
  if (!r.applied.length) lines.push(h('p', { class: 'muted small' }, '沒有適用的優惠。'));
  if (r.notes.length) lines.push(h('ul', { class: 'plain-list small muted' }, r.notes.map((n) => h('li', {}, n))));
  if (r.alternatives.length) {
    lines.push(h('div', { class: 'rec-sub warn', 'data-alternatives': '' }, h('h4', {}, '回饋價值無法比較的選項（未計入）'),
      h('ul', { class: 'plain-list small' }, r.alternatives.map((a) => h('li', {},
        `${a.context}：${a.entries.map((e) => `${e.offer.name} ${unitLabel(e.offer, e.reward)}`).join('＋')}`))),
      h('p', { class: 'small' }, '不同回饋形式且價值未確認，無法判斷哪一方較划算；確認點數價值或併用條件後即可比較。')));
  }
  if (r.pending.length) {
    lines.push(h('div', { class: 'rec-sub' }, h('h4', {}, '完成以下條件後才能取得（未計入）'),
      h('ul', { class: 'plain-list small' }, r.pending.map((e) => h('li', {}, `${e.offer.name}：${e.pending.join('；')}${e.reward ? `（可得 ${unitLabel(e.offer, e.reward)}）` : ''}`)))));
  }
  if (r.issues.length) {
    lines.push(h('div', { class: 'rec-sub warn' }, h('h4', {}, '尚未確認的條件'), h('ul', { class: 'plain-list small' }, r.issues.map((x) => h('li', {}, x)))));
  }
  if (r.blocked.length) {
    lines.push(h('details', { class: 'rec-blocked' }, h('summary', {}, `不適用的優惠（${r.blocked.length}）`),
      h('ul', { class: 'plain-list small' }, r.blocked.map((e) => h('li', {}, `${e.offer.name}：${e.blocked}`)))));
  }
  if (r.hasReward) {
    lines.push(h('button', { type: 'button', class: 'btn btn-sm', onclick: () => openRecordFromRecommendation(repo, r, input) }, '記錄這筆回饋'));
  }
  return h('div', { class: `rec-card ${highlight ? 'best' : ''}`, 'data-card': r.card.id }, lines);
}

// ---------------------------------------------------------------------
// 優惠中心
// ---------------------------------------------------------------------
const OFFER_GROUPS = [
  { value: 'active', label: '有效', test: (o, t) => offerStatus(o, t) === 'active' },
  { value: 'expiring', label: '即將到期', test: (o, t) => isExpiringSoon(o, t) },
  { value: 'expired', label: '已過期', test: (o, t) => offerStatus(o, t) === 'expired' },
  { value: 'unregistered', label: '尚未登錄', test: (o, t) => o.requiresRegistration && !o.registered && offerStatus(o, t) !== 'expired' },
  { value: 'pending', label: '條件待確認', test: (o) => offerIssues(o).length > 0 },
  { value: 'stale', label: '久未確認', test: (o, t) => isStale(o, t) },
  { value: 'all', label: '全部', test: () => true },
];

function renderOfferCenter(ctx) {
  const { repo, state } = ctx;
  const today = todayStr();
  const offers = repo.offers;
  const filter = state.offersFilter;
  const counts = Object.fromEntries(OFFER_GROUPS.map((g) => [g.value, offers.filter((o) => g.test(o, today)).length]));
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': '優惠篩選' }, OFFER_GROUPS.map((g) => h('button', {
    type: 'button', class: `chip ${filter === g.value ? 'on' : ''}`, 'aria-pressed': String(filter === g.value), onclick: () => ctx.setState({ offersFilter: g.value }),
  }, `${g.label} ${counts[g.value]}`)));
  const group = OFFER_GROUPS.find((g) => g.value === filter) ?? OFFER_GROUPS[0];
  const shown = offers.filter((o) => group.test(o, today));
  const rows = shown.map((o) => {
    const card = repo.cardsById.get(o.cardId);
    const issues = offerIssues(o);
    return h('li', { class: 'offer-row' },
      h('button', { type: 'button', class: 'offer-main', onclick: () => openOfferForm(repo, o.cardId, o) },
        h('div', { class: 'row-between' }, h('strong', {}, o.name), h('span', { class: 'num' }, formatRate(o.rateBp))),
        h('div', { class: 'muted small' }, `${cardLabel(card)}・${REWARD_TYPES[o.rewardType].label}・${STATUS_LABELS[offerStatus(o, today)]}`),
        h('div', { class: 'small' }, `有效期間：${o.startDate ?? '未設定'} ～ ${o.endDate ?? '未設定'}`),
        h('div', { class: 'small' }, h('span', { class: `src src-${o.sourceType}` }, SOURCE_TYPES[o.sourceType]),
          `・最後確認：${o.verifiedAt ?? '尚未確認'}`, isStale(o, today) ? h('span', { class: 'warn-text' }, '（久未確認）') : null),
        o.requiresRegistration ? h('div', { class: 'small' }, `登錄：${o.registered ? '已完成' : '尚未完成'}`) : null,
        issues.length ? h('div', { class: 'small warn-text' }, `條件待確認 ${issues.length} 項`) : null),
      o.sourceUrl ? h('a', { class: 'src-link small', href: o.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, '開啟資料來源') : null);
  });
  return h('div', {},
    section(null, chips,
      shown.length ? h('ul', { class: 'offer-list' }, rows) : emptyState(offers.length ? '這個分類沒有優惠' : '還沒有優惠', offers.length ? null : '在「我的卡片」點選信用卡即可新增優惠，或匯入整理好的優惠資料。')),
    section('匯入優惠資料',
      h('p', { class: 'muted small' }, 'MoA 不會自動連線抓取銀行優惠。你可以手動新增，或把整理好的優惠資料（例如請 ChatGPT 依銀行官方公告整理的 JSON）匯入；匯入時會比對你的卡片並先預覽。沒有標示來源的資料一律視為第三方資訊。'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => startOfferImport(repo) }, '選擇優惠資料檔'),
        h('button', { type: 'button', class: 'btn', onclick: () => saveFile('moa-offers-template.json', JSON.stringify(OFFERS_TEMPLATE, null, 2), 'application/json') }, '下載匯入範本'))),
    h('p', { class: 'muted small' }, `「即將到期」為 14 天內到期；「久未確認」為超過 90 天未確認或從未確認。`));
}

function startOfferImport(repo) {
  const input = h('input', { type: 'file', accept: 'application/json,.json', style: { display: 'none' } });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    const result = parseOffersImport(await file.text(), { cards: repo.cards, categories: repo.categories, offers: repo.offers });
    if (result.fatal.length) { openSheet({ title: '無法匯入', body: h('ul', { class: 'error-list' }, result.fatal.map((x) => h('li', {}, x))) }); return; }
    const valid = result.rows.filter((r) => !r.errors.length);
    const bad = result.rows.filter((r) => r.errors.length);
    const state = { skipDup: true };
    const btn = h('button', { type: 'button', class: 'btn btn-primary' });
    const toImport = () => valid.filter((r) => !(state.skipDup && r.duplicate));
    const refresh = () => { const n = toImport().length; btn.textContent = `匯入 ${n} 筆`; btn.disabled = n === 0; };
    btn.addEventListener('click', async () => {
      if (await attempt(() => repo.importOffers(toImport().map((r) => r.input)), `已匯入 ${toImport().length} 筆優惠`)) sheet.close();
    });
    const sheet = openSheet({
      title: '優惠匯入預覽',
      body: h('div', { class: 'form' },
        h('p', {}, `可匯入 ${valid.length} 筆、有錯誤 ${bad.length} 筆、疑似重複 ${valid.filter((r) => r.duplicate).length} 筆`),
        valid.some((r) => r.duplicate) ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { state.skipDup = e.target.checked; refresh(); } }), '略過同一張卡已有同名、同開始日期的優惠') : null,
        bad.length ? h('div', { class: 'subsection' }, h('h3', {}, '以下資料不會匯入'), h('ul', { class: 'error-list' }, bad.map((r) => h('li', {}, `第 ${r.index} 筆：${r.errors.join('；')}`)))) : null,
        valid.length ? h('div', { class: 'subsection' }, h('h3', {}, '預覽'), h('ul', { class: 'mini-list' }, valid.map((r) => h('li', { class: r.duplicate ? 'dup' : '' },
          h('span', {}, `${r.cardLabel}・${r.input.name}`, h('small', { class: 'tag' }, SOURCE_TYPES[r.input.sourceType]), r.duplicate ? h('small', { class: 'tag' }, '疑似重複') : null),
          h('span', { class: 'num' }, formatRate(r.input.rateBp)))))) : null,
        h('p', { class: 'muted small' }, '匯入的優惠一律標示為「尚未登錄」，請完成登錄後自行更新。')),
      footer: [btn],
    });
    refresh();
  });
  document.body.append(input);
  input.click();
}

// ---------------------------------------------------------------------
// 回饋紀錄
// ---------------------------------------------------------------------
function renderRecords(ctx) {
  const { repo } = ctx;
  const today = todayStr();
  const records = repo.rewardRecords;
  const offersById = repo.offersById, cardsById = repo.cardsById;
  const txIds = new Set(repo.transactions.map((t) => t.id));

  const capped = repo.offers.filter((o) => Object.values(o.caps ?? {}).some((v) => v != null) && offerStatus(o, today) !== 'expired');
  const usage = capped.map((o) => {
    const u = usageSummary(o, repo.rewardRecords, today);
    return h('li', { class: 'usage-row' },
      h('div', { class: 'row-between' }, h('strong', {}, o.name), h('span', { class: 'muted small' }, cardLabel(cardsById.get(o.cardId)))),
      u.periods.length ? u.periods.map((p) => h('div', { class: 'usage-period' },
        h('div', { class: 'row-between small' }, h('span', {}, `${p.label}${p.range ? `（${p.range.start}～${p.range.end}）` : ''}`),
          h('span', { class: 'num' }, p.unknown ? '缺少週期起始日' : `已用 ${unitLabel(o, p.used)}／剩餘 ${unitLabel(o, p.remaining)}`)),
        p.unknown ? null : progressBar(p.cap ? p.used / p.cap : 0, { over: p.used >= p.cap }))) : h('p', { class: 'muted small' }, `只有單筆上限 ${unitLabel(o, o.caps.perTx)}`));
  });

  const groups = new Map();
  for (const r of records) { if (!groups.has(r.spendId)) groups.set(r.spendId, []); groups.get(r.spendId).push(r); }
  const KIND = { earn: '回饋', refund: '退款沖回', manual: '手動' };
  const SRC = { recommendation: '推薦記錄', transaction: '信用卡消費', manual: '手動新增' };
  const items = [...groups.entries()].map(([spendId, list]) => {
    const earn = list.find((r) => r.kind === 'earn') ?? list[0];
    const card = cardsById.get(earn.cardId);
    const linkedTx = list.find((r) => r.transactionId)?.transactionId;
    const canRefund = list.some((r) => r.kind === 'earn');
    return h('li', { class: 'rec-group' },
      h('div', { class: 'row-between' },
        h('div', {}, h('strong', {}, cardLabel(card)), h('div', { class: 'muted small' }, `${earn.date}${earn.merchant ? `・${earn.merchant}` : ''}${earn.kind !== 'manual' ? `・消費 NT$${earn.spendAmount.toLocaleString('en-US')}` : ''}・${SRC[earn.source]}`)),
        linkedTx ? h('small', { class: `tag ${txIds.has(linkedTx) ? '' : 'warn'}` }, txIds.has(linkedTx) ? '已連結交易' : '關聯交易已刪除') : null),
      h('ul', { class: 'mini-list' }, list.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => {
        const o = offersById.get(r.offerId);
        return h('li', { class: 'clickable', onclick: () => openRecordEdit(repo, r) },
          h('span', {}, h('small', { class: 'muted' }, `${r.date} `), o?.name ?? '（已刪除的優惠）', h('small', { class: 'tag' }, KIND[r.kind]), r.note ? h('small', { class: 'muted' }, ` ${r.note}`) : null),
          h('span', { class: `num ${r.rewardAmount < 0 ? 'neg' : ''}` }, o ? unitLabel(o, r.rewardAmount) : r.rewardAmount));
      })),
      h('div', { class: 'btn-row' },
        canRefund ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => openRefund(repo, spendId) }, '退款') : null,
        h('button', {
          type: 'button', class: 'btn btn-sm btn-danger-text', onclick: async () => {
            if (await confirmDialog('取消整筆消費會刪除它的所有回饋與退款紀錄，額度會重新計算。確定嗎？', { okText: '取消整筆', danger: true })) {
              await attempt(() => repo.deleteSpend(spendId), '已取消整筆消費');
            }
          },
        }, '取消整筆')));
  });

  return h('div', {},
    section('額度使用狀況', capped.length ? h('ul', { class: 'usage-list' }, usage) : h('p', { class: 'muted small' }, '沒有設定回饋上限的有效優惠。'),
      h('p', { class: 'muted small' }, '已使用額度一律由下方紀錄加總計算；退款以負數沖回。')),
    section('新增紀錄',
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => openRecordFromTransaction(repo) }, '從信用卡消費建立'),
        h('button', { type: 'button', class: 'btn', onclick: () => openManualRecord(repo) }, '手動新增紀錄')),
      h('p', { class: 'muted small' }, '也可以在「最佳推薦」計算後直接記錄。信用卡繳款、轉帳不會被當成消費。')),
    section(`紀錄（${groups.size} 筆消費）`, items.length ? h('ul', { class: 'rec-groups' }, items) : emptyState('還沒有回饋紀錄', null)));
}
