// Phase 2：信用卡智慧回饋單元測試（計算引擎、資料層、備份、升級、匯入）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { Repo, ValidationError } from '../../src/db/repo.js';
import { CORE_STORES, STORES, DB_VERSION, BACKUP_VERSION } from '../../src/core/constants.js';
import { computeTotals, monthlySummary } from '../../src/core/engine.js';
import { uuid } from '../../src/core/util.js';
import {
  parseRate, formatRate, applyRounding, periodRange, evaluateOffer, computeCard, recommend,
  recordsFromResult, refundRecords, usageSummary, offerIssues, offerStatus, isStale, isExpiringSoon,
} from '../../src/core/rewards.js';
import { createBackup, parseBackup } from '../../src/io/backup.js';
import { hasUserData, restoreWithSafetyBackup } from '../../src/io/restore.js';
import { parseOffersImport, OFFERS_TEMPLATE } from '../../src/io/offers-import.js';

// ---------------------------------------------------------------------
// 測試資料（皆為測試用的虛構規則，不代表任何真實銀行優惠）
// ---------------------------------------------------------------------
let seq = 0;
const O = (over = {}) => ({
  id: `offer-${++seq}-xxxx`, cardId: 'card-A-xxxx', name: `優惠${seq}`, description: '', kind: 'base', rateBp: 100,
  rewardType: 'cash', pointValue: null, valueConfirmed: true, categoryIds: [], excludedCategoryIds: [],
  merchants: [], excludedMerchants: [], exclusionsNote: '', minSpend: null,
  caps: { perTx: null, monthly: null, cycle: null, quarterly: null, yearly: null }, cycleStartDay: null,
  paymentMethods: [], weekdays: [], monthDays: [], startDate: null, endDate: null, status: 'active',
  requiresRegistration: false, registered: false, stacking: 'stack', combinable: 'yes', exclusiveGroup: '',
  rounding: 'round', sourceType: 'user', sourceUrl: '', verifiedAt: '2026-12-01', conditionsConfirmed: true,
  ...over, caps: { perTx: null, monthly: null, cycle: null, quarterly: null, yearly: null, ...(over.caps ?? {}) },
});
const CARD_A = { id: 'card-A-xxxx', bank: '測試銀行', name: '甲卡', alias: '', active: true, primary: false };
const CARD_B = { id: 'card-B-xxxx', bank: '測試銀行', name: '乙卡', alias: '', active: true, primary: false };
const IN = (over = {}) => ({ amount: 1000, categoryId: null, merchant: '', date: '2026-12-10', paymentMethod: '', ...over });
const R = (offer, date, rewardAmount, extra = {}) => ({ id: uuid(), spendId: uuid(), cardId: offer.cardId, offerId: offer.id, date, spendAmount: 1000, rewardAmount, rewardType: offer.rewardType, kind: 'earn', source: 'manual', ...extra });

// =====================================================================
// C. 回饋計算
// =====================================================================
test('C 回饋率解析與格式：以萬分比整數保存', () => {
  assert.equal(parseRate('3.5'), 350); assert.equal(parseRate('3.5%'), 350); assert.equal(parseRate('0.25'), 25);
  assert.equal(parseRate('100'), 10000); assert.equal(parseRate('101'), null); assert.equal(parseRate('1.234'), null);
  assert.equal(parseRate('-1'), null); assert.equal(parseRate('abc'), null);
  assert.equal(formatRate(350), '3.5%'); assert.equal(formatRate(100), '1%'); assert.equal(formatRate(25), '0.25%');
});

test('C 回饋金額取整：四捨五入、無條件捨去；未確認時以捨去保守估算並列入待確認', () => {
  assert.equal(applyRounding(1050, 100, 'round'), 11);
  assert.equal(applyRounding(1049, 100, 'round'), 10);
  assert.equal(applyRounding(1050, 100, 'floor'), 10);
  const e = evaluateOffer(O({ rounding: 'unknown' }), IN({ amount: 1050 }), []);
  assert.equal(e.reward, 10);
  assert.ok(e.issues.some((x) => x.includes('取整')) && e.estimate);
  assert.match(e.steps[0], /無條件捨去為 10 元/);
});

test('C 基本回饋', () => {
  const r = computeCard(CARD_A, [O({ rateBp: 100 })], IN({ amount: 2345 }), []);
  assert.equal(r.value, 23); assert.equal(r.applied.length, 1); assert.equal(r.estimate, false);
});

test('C 指定通路加碼：比對成功才加碼；不同通路不適用並說明原因', () => {
  const base = O({ rateBp: 100 });
  const bonus = O({ kind: 'bonus', rateBp: 200, merchants: ['全聯'], stacking: 'stack' });
  const hit = computeCard(CARD_A, [base, bonus], IN({ merchant: '全聯福利中心' }), []);
  assert.equal(hit.value, 30, '基本 10 ＋ 加碼 20');
  const miss = computeCard(CARD_A, [base, bonus], IN({ merchant: '家樂福' }), []);
  assert.equal(miss.value, 10);
  assert.match(miss.blocked[0].blocked, /不適用此通路/);
  const none = computeCard(CARD_A, [bonus], IN({ merchant: '' }), []);
  assert.match(none.blocked[0].blocked, /請輸入消費通路/);
});

test('C 基本回饋與加碼的關係：併用、取代、未確認（不相加，只取較高）', () => {
  const base = O({ rateBp: 100 });
  assert.equal(computeCard(CARD_A, [base, O({ kind: 'bonus', rateBp: 200, stacking: 'stack' })], IN(), []).value, 30);
  const replaced = computeCard(CARD_A, [base, O({ kind: 'bonus', rateBp: 300, stacking: 'replace' })], IN(), []);
  assert.equal(replaced.value, 30, '加碼 3% 已含基本，不另加');
  assert.ok(replaced.notes.some((n) => n.includes('取代')));
  const unknown = computeCard(CARD_A, [base, O({ kind: 'bonus', rateBp: 200, stacking: 'unknown' })], IN(), []);
  assert.equal(unknown.value, 20, '不相加，只取 20');
  assert.ok(unknown.estimate && unknown.issues.some((x) => x.includes('併用')));
});

test('C 多重優惠與互斥：可併用才相加；互斥群組只取最高；未確認只取最高並列入待確認', () => {
  const a = O({ kind: 'bonus', rateBp: 200, combinable: 'yes' });
  const b = O({ kind: 'bonus', rateBp: 300, combinable: 'yes' });
  assert.equal(computeCard(CARD_A, [a, b], IN(), []).value, 50, '兩個加碼都可併用');
  const c = O({ kind: 'bonus', rateBp: 300, combinable: 'no' });
  assert.equal(computeCard(CARD_A, [a, c], IN(), []).value, 30, '其中一個不可併用 → 只取最高');
  const g1 = O({ kind: 'bonus', rateBp: 200, combinable: 'yes', exclusiveGroup: '週末活動' });
  const g2 = O({ kind: 'bonus', rateBp: 500, combinable: 'yes', exclusiveGroup: '週末活動' });
  const grouped = computeCard(CARD_A, [g1, g2], IN(), []);
  assert.equal(grouped.value, 50); assert.ok(grouped.notes.some((n) => n.includes('互斥')));
  const u = O({ kind: 'bonus', rateBp: 400, combinable: 'unknown' });
  const r = computeCard(CARD_A, [a, u], IN(), []);
  assert.equal(r.value, 40); assert.ok(r.issues.some((x) => x.includes('同時適用尚未確認')));
});

test('C 單筆上限', () => {
  const e = evaluateOffer(O({ rateBp: 500, caps: { perTx: 200 } }), IN({ amount: 10000 }), []);
  assert.equal(e.raw, 500); assert.equal(e.reward, 200);
  assert.ok(e.steps.some((s) => s.includes('單筆上限')));
});

test('C 月上限：只計算同月份的已使用額度', () => {
  const o = O({ rateBp: 500, caps: { monthly: 300 } });
  const recs = [R(o, '2026-12-01', 250), R(o, '2026-11-30', 300)];
  const e = evaluateOffer(o, IN({ date: '2026-12-10' }), recs);
  assert.equal(e.reward, 50);
  assert.deepEqual(e.caps.map((c) => [c.period, c.used, c.remaining]), [['monthly', 250, 50]]);
});

test('C 期上限（帳單週期）：依起始日決定歸屬期間，含跨年', () => {
  assert.deepEqual(periodRange('cycle', '2026-12-10', 15), { key: '2026-11-15', start: '2026-11-15', end: '2026-12-14' });
  assert.deepEqual(periodRange('cycle', '2026-12-15', 15), { key: '2026-12-15', start: '2026-12-15', end: '2027-01-14' });
  assert.deepEqual(periodRange('cycle', '2027-01-05', 15), { key: '2026-12-15', start: '2026-12-15', end: '2027-01-14' });
  const o = O({ rateBp: 500, caps: { cycle: 100 }, cycleStartDay: 15 });
  const recs = [R(o, '2026-11-20', 80), R(o, '2026-12-15', 100)];
  assert.equal(evaluateOffer(o, IN({ date: '2026-12-10' }), recs).reward, 20, '11/20 屬同一期，12/15 屬下一期');
  const missing = evaluateOffer(O({ rateBp: 500, caps: { cycle: 100 } }), IN(), []);
  assert.ok(missing.estimate && missing.issues.some((x) => x.includes('帳單週期起始日')));
  assert.equal(missing.caps[0].unknown, true);
});

test('C 季上限與年上限', () => {
  assert.deepEqual(periodRange('quarterly', '2026-11-05'), { key: '2026-Q4', start: '2026-10-01', end: '2026-12-31' });
  assert.deepEqual(periodRange('yearly', '2026-02-05'), { key: '2026', start: '2026-01-01', end: '2026-12-31' });
  const q = O({ rateBp: 500, caps: { quarterly: 120 } });
  assert.equal(evaluateOffer(q, IN({ date: '2026-12-10' }), [R(q, '2026-10-02', 100), R(q, '2026-09-30', 100)]).reward, 20);
  const y = O({ rateBp: 500, caps: { yearly: 1000, monthly: 30 } });
  const e = evaluateOffer(y, IN({ date: '2026-12-10' }), [R(y, '2026-01-02', 990)]);
  assert.equal(e.reward, 10, '同時有月上限與年上限時取最嚴格者');
});

test('C 最低消費門檻', () => {
  const o = O({ minSpend: 1000 });
  assert.match(evaluateOffer(o, IN({ amount: 999 }), []).blocked, /未達最低消費 NT\$1,000/);
  assert.equal(evaluateOffer(o, IN({ amount: 1000 }), []).reward, 10);
});

test('C 優惠期間與狀態：過期、尚未開始、暫停都不適用', () => {
  assert.match(evaluateOffer(O({ endDate: '2026-12-09' }), IN(), []).blocked, /已於 2026-12-09 結束/);
  assert.match(evaluateOffer(O({ startDate: '2026-12-11' }), IN(), []).blocked, /尚未開始/);
  assert.match(evaluateOffer(O({ status: 'paused' }), IN(), []).blocked, /暫停/);
  assert.equal(evaluateOffer(O({ startDate: '2026-12-10', endDate: '2026-12-10' }), IN(), []).reward, 10, '起訖日當天有效');
  assert.equal(offerStatus(O({ endDate: '2026-12-09' }), '2026-12-10'), 'expired');
});

test('C 登錄未完成：不計入預估回饋，列為完成後可取得', () => {
  const o = O({ kind: 'bonus', rateBp: 300, requiresRegistration: true, registered: false });
  const r = computeCard(CARD_A, [O({ rateBp: 100 }), o], IN(), []);
  assert.equal(r.value, 10);
  assert.equal(r.pending.length, 1); assert.match(r.pending[0].pending[0], /登錄/);
  const ok = computeCard(CARD_A, [O({ rateBp: 100 }), { ...o, registered: true }], IN(), []);
  assert.equal(ok.value, 40);
});

test('C 指定支付方式、指定星期與日期、排除通路與類別', () => {
  const pay = O({ paymentMethods: ['Apple Pay'] });
  assert.equal(evaluateOffer(pay, IN(), []).pending.length, 1, '未填支付方式 → 待確認，不計入');
  assert.match(evaluateOffer(pay, IN({ paymentMethod: 'LINE Pay' }), []).blocked, /指定支付方式/);
  assert.equal(evaluateOffer(pay, IN({ paymentMethod: 'apple pay' }), []).pending.length, 0);
  assert.match(evaluateOffer(O({ weekdays: [6, 0] }), IN({ date: '2026-12-10' }), []).blocked, /僅限每週六、日/); // 2026-12-10 是週四
  assert.equal(evaluateOffer(O({ weekdays: [4] }), IN({ date: '2026-12-10' }), []).blocked, null);
  assert.match(evaluateOffer(O({ monthDays: [1, 15] }), IN(), []).blocked, /每月 1、15 日/);
  assert.match(evaluateOffer(O({ excludedMerchants: ['繳稅'] }), IN({ merchant: '線上繳稅' }), []).blocked, /排除此通路/);
  assert.match(evaluateOffer(O({ excludedCategoryIds: ['cat-tax'] }), IN({ categoryId: 'cat-tax' }), [], () => '稅金').blocked, /排除此消費類別（稅金）/);
  assert.match(evaluateOffer(O({ categoryIds: ['cat-food'] }), IN(), []).blocked, /請選擇消費類別/);
  assert.equal(evaluateOffer(O({ categoryIds: ['cat-food'] }), IN({ categoryId: 'cat-food' }), []).reward, 10);
});

test('C 點數與現金不可直接混算：價值未確認不換算；確認後才比較', () => {
  const cash = O({ cardId: CARD_A.id, rateBp: 100 });
  const pts = O({ cardId: CARD_B.id, rateBp: 300, rewardType: 'bonus_points', valueConfirmed: false });
  const rec = recommend({ cards: [CARD_A, CARD_B], offers: [cash, pts], records: [] }, IN());
  assert.equal(rec.best.length, 1); assert.equal(rec.best[0].card.id, CARD_A.id);
  const b = rec.results.find((r) => r.card.id === CARD_B.id);
  assert.equal(b.value, 0); assert.equal(b.byType.bonus_points, 30); assert.equal(rec.valueUnknownOnly.length, 1);
  assert.ok(b.issues.some((x) => x.includes('價值待確認')));
  const confirmed = { ...pts, valueConfirmed: true, pointValue: 0.5 };
  const rec2 = recommend({ cards: [CARD_A, CARD_B], offers: [cash, confirmed], records: [] }, IN());
  assert.equal(rec2.best[0].card.id, CARD_B.id, '30 點 × 0.5 = 15 元 > 10 元');
  assert.equal(rec2.best[0].value, 15);
  const mixed = computeCard(CARD_A, [cash, O({ kind: 'bonus', rateBp: 200, rewardType: 'bank_points', valueConfirmed: false })], IN(), []);
  assert.deepEqual(mixed.byType, { cash: 10, bank_points: 20 }, '不同形式分開計算，不相加');
  assert.equal(mixed.value, 10);
});

test('C 推薦排序：依實際可得價值；相同時並列；沒有符合條件時不推薦；停用卡不列入', () => {
  const a = O({ cardId: CARD_A.id, rateBp: 200 });
  const b = O({ cardId: CARD_B.id, rateBp: 200 });
  const tie = recommend({ cards: [CARD_A, CARD_B], offers: [a, b], records: [] }, IN());
  assert.equal(tie.tie, true); assert.equal(tie.best.length, 2);
  const capped = recommend({ cards: [CARD_A, CARD_B], offers: [O({ cardId: CARD_A.id, rateBp: 500, caps: { monthly: 30 } }), b], records: [] }, IN());
  assert.equal(capped.best[0].card.id, CARD_A.id); assert.equal(capped.best[0].value, 30, '表面 5% 但受上限 30 → 仍高於 20');
  const usedUp = recommend({ cards: [CARD_A, CARD_B], offers: [O({ id: 'cap-offer-1', cardId: CARD_A.id, rateBp: 500, caps: { monthly: 30 } }), b], records: [R({ id: 'cap-offer-1', cardId: CARD_A.id, rewardType: 'cash' }, '2026-12-01', 30)] }, IN());
  assert.equal(usedUp.best[0].card.id, CARD_B.id, '額度用完後改推薦乙卡，不只看表面回饋率');
  const none = recommend({ cards: [CARD_A], offers: [O({ cardId: CARD_A.id, merchants: ['momo'] })], records: [] }, IN({ merchant: '全聯' }));
  assert.equal(none.noMatch, true); assert.equal(none.best.length, 0);
  const inactive = recommend({ cards: [CARD_A, { ...CARD_B, active: false }], offers: [a, O({ cardId: CARD_B.id, rateBp: 900 })], records: [] }, IN());
  assert.equal(inactive.best[0].card.id, CARD_A.id); assert.equal(inactive.inactiveCount, 1);
});

test('C 退款與取消：依比例沖回（四捨五入），全額退款沖回全部，不可超過原消費', () => {
  const o1 = O({ id: 'o1-xxxxxxxx', rateBp: 100 }), o2 = O({ id: 'o2-xxxxxxxx', kind: 'bonus', rateBp: 200 });
  const res = computeCard(CARD_A, [o1, o2], IN({ amount: 1000 }), []);
  const earns = recordsFromResult(res, IN({ amount: 1000 }), { spendId: 'spend-0001', source: 'recommendation', now: 'x' }).map((r) => ({ ...r, id: uuid() }));
  assert.deepEqual(earns.map((r) => r.rewardAmount), [10, 20]);
  const r1 = refundRecords(earns, 500, '2026-12-12', { now: 'x' });
  assert.deepEqual(r1.records.map((r) => r.rewardAmount), [-5, -10]);
  const after1 = [...earns, ...r1.records.map((r) => ({ ...r, id: uuid() }))];
  assert.throws(() => refundRecords(after1, 600, '2026-12-13', { now: 'x' }), /超過可退款金額 NT\$500/);
  const r2 = refundRecords(after1, 500, '2026-12-13', { now: 'x' });
  assert.deepEqual(r2.records.map((r) => r.rewardAmount), [-5, -10], '全額退款：沖回剩餘全部');
  const seven = [{ ...earns[0], rewardAmount: 7 }];
  assert.equal(refundRecords(seven, 500, '2026-12-12', { now: 'x' }).records[0].rewardAmount, -4, '7 × 1/2 = 3.5 → 4');
  assert.throws(() => refundRecords(earns, 0, '2026-12-12', { now: 'x' }), /大於 0/);
});

test('B 條件不完整警示、即將到期、久未確認', () => {
  const o = O({ kind: 'bonus', stacking: 'unknown', rounding: 'unknown', conditionsConfirmed: false, rewardType: 'bonus_points', valueConfirmed: false, caps: { cycle: 10 } });
  const issues = offerIssues(o);
  assert.equal(issues.length, 5, JSON.stringify(issues));
  assert.equal(offerIssues(O()).length, 0);
  assert.equal(isExpiringSoon(O({ endDate: '2026-12-20' }), '2026-12-10'), true);
  assert.equal(isExpiringSoon(O({ endDate: '2027-01-30' }), '2026-12-10'), false);
  assert.equal(isStale(O({ verifiedAt: '2026-08-01' }), '2026-12-10'), true);
  assert.equal(isStale(O({ verifiedAt: null }), '2026-12-10'), true);
  assert.equal(isStale(O({ verifiedAt: '2026-11-01' }), '2026-12-10'), false);
});

// =====================================================================
// A、B、D：資料層（實際 IndexedDB）
// =====================================================================
let n = 0;
async function repoWithCards() {
  const repo = await Repo.open(`p2-${++n}`, new IDBFactory());
  const e = repo.defaultSetupEntries(); e[0].initialBalance = 50000;
  await repo.completeSetup(e);
  const creditAcc = await repo.saveAccount({ name: '測試信用卡帳戶', type: 'credit', initialBalance: 0 });
  const a = await repo.saveCard({ bank: '測試銀行', name: '甲卡', alias: '日常卡', last4: '1234', accountId: creditAcc.id });
  const b = await repo.saveCard({ bank: '測試銀行', name: '乙卡' });
  return { repo, creditAcc, a, b };
}
const offerInput = (cardId, over = {}) => ({ cardId, name: '基本回饋', kind: 'base', rateBp: 100, rewardType: 'cash', rounding: 'round', conditionsConfirmed: true, ...over });

test('A 信用卡：新增、同銀行多張卡（唯一 ID）、編輯、主要推薦卡唯一', async () => {
  const { repo, a, b } = await repoWithCards();
  assert.notEqual(a.id, b.id); assert.equal(repo.cards.filter((c) => c.bank === '測試銀行').length, 2);
  await repo.saveCard({ id: a.id, alias: '超市卡', annualFee: '首年免年費', note: '測試' });
  assert.deepEqual([repo.cardsById.get(a.id).alias, repo.cardsById.get(a.id).annualFee], ['超市卡', '首年免年費']);
  await repo.saveCard({ id: a.id, primary: true });
  await repo.saveCard({ id: b.id, primary: true });
  assert.deepEqual(repo.cards.map((c) => c.primary), [false, true], '設定新的主要卡時，取消舊的');
});

test('A 信用卡：只能保存末四碼，不可輸入完整卡號；只能連結信用卡帳戶', async () => {
  const { repo } = await repoWithCards();
  await assert.rejects(repo.saveCard({ bank: '銀行', name: '卡', last4: '12345' }), /末四碼/);
  await assert.rejects(repo.saveCard({ bank: '銀行', name: '卡 4111 1111 1111 1111' }), /完整卡號/);
  await assert.rejects(repo.saveCard({ bank: '銀行', name: '卡', note: '卡號4111-1111-1111-1111' }), /完整卡號/);
  await assert.rejects(repo.saveCard({ bank: '銀行', name: '卡', accountId: repo.accounts[0].id }), /只能連結「信用卡」類型的帳戶/);
  await assert.rejects(repo.saveCard({ bank: '', name: '卡' }), /發卡銀行/);
});

test('A 信用卡：有優惠或紀錄時不可刪除；停用保留紀錄且不列入推薦；連結中的帳戶不可刪除', async () => {
  const { repo, a, b, creditAcc } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id));
  await assert.rejects(repo.deleteCard(a.id), /1 個優惠/);
  await repo.addRewardRecords([{ spendId: uuid(), cardId: a.id, offerId: o.id, date: '2026-12-01', spendAmount: 100, rewardAmount: 1, rewardType: 'cash', kind: 'earn', source: 'manual' }]);
  await repo.saveCard({ id: a.id, active: false });
  assert.equal(repo.rewardRecords.length, 1, '停用不刪除紀錄');
  const rec = recommend({ cards: repo.cards, offers: repo.offers, records: repo.rewardRecords }, IN());
  assert.ok(!rec.results.some((r) => r.card.id === a.id));
  await repo.deleteCard(b.id);
  assert.equal(repo.cardsById.has(b.id), false, '沒有關聯資料的卡可以刪除');
  await assert.rejects(repo.deleteAccount(creditAcc.id), /已連結信用卡/);
});

test('B 優惠：新增、修改、刪除；有紀錄時不可刪除或改形式；官方來源必須有網址；日期順序', async () => {
  const { repo, a, b } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id));
  assert.equal(o.valueConfirmed, true, '現金回饋自動視為價值確定');
  await repo.saveOffer({ id: o.id, name: '基本回饋（改）', rateBp: 120 });
  assert.equal(repo.offersById.get(o.id).rateBp, 120);
  await assert.rejects(repo.saveOffer(offerInput(a.id, { sourceType: 'official', sourceUrl: '' })), /官方資料來源網址/);
  await repo.saveOffer(offerInput(a.id, { name: '官方優惠', sourceType: 'official', sourceUrl: 'https://example.com/offer' }));
  await assert.rejects(repo.saveOffer(offerInput(a.id, { startDate: '2026-12-31', endDate: '2026-12-01' })), /結束日期不可早於開始日期/);
  await assert.rejects(repo.saveOffer(offerInput(a.id, { rewardType: 'bonus_points', valueConfirmed: true, pointValue: null })), /每單位價值/);
  await assert.rejects(repo.saveOffer(offerInput(a.id, { rateBp: 10001 })), /回饋率/);
  await assert.rejects(repo.saveOffer(offerInput('no-such-card'), /信用卡不存在/));
  await repo.addRewardRecords([{ spendId: uuid(), cardId: a.id, offerId: o.id, date: '2026-12-01', spendAmount: 100, rewardAmount: 1, rewardType: 'cash', kind: 'earn', source: 'manual' }]);
  await assert.rejects(repo.deleteOffer(o.id), /1 筆回饋紀錄/);
  await assert.rejects(repo.saveOffer({ id: o.id, rewardType: 'bonus_points' }), /不能變更回饋形式/);
  await assert.rejects(repo.saveOffer({ id: o.id, cardId: b.id }), /不能改到其他信用卡/);
  const free = await repo.saveOffer(offerInput(a.id, { name: '可刪除' }));
  await repo.deleteOffer(free.id);
  assert.equal(repo.offersById.has(free.id), false);
});

test('B 不同回饋形式、登錄條件與來源類別都能保存', async () => {
  const { repo, a } = await repoWithCards();
  for (const t of ['cash', 'bonus_points', 'bank_points', 'voucher', 'other']) {
    const o = await repo.saveOffer(offerInput(a.id, { name: t, rewardType: t, pointValue: t === 'cash' ? null : 1, valueConfirmed: t !== 'cash' }));
    assert.equal(o.rewardType, t);
  }
  const reg = await repo.saveOffer(offerInput(a.id, { name: '需登錄', requiresRegistration: true, registered: false }));
  assert.deepEqual([reg.requiresRegistration, reg.registered], [true, false]);
  const noReg = await repo.saveOffer(offerInput(a.id, { name: '不需登錄', requiresRegistration: false, registered: true }));
  assert.equal(noReg.registered, false, '不需登錄時不會保留「已登錄」');
  for (const s of ['official', 'third_party', 'user']) {
    const o = await repo.saveOffer(offerInput(a.id, { name: s, sourceType: s, sourceUrl: s === 'official' ? 'https://example.com' : '' }));
    assert.equal(o.sourceType, s);
  }
});

test('D 額度追蹤：由紀錄計算已用與剩餘；修改、刪除後重新計算；不同週期', async () => {
  const { repo, a } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id, { kind: 'bonus', rateBp: 500, stacking: 'stack', combinable: 'yes', caps: { monthly: 300, cycle: 500, quarterly: 800, yearly: 2000 }, cycleStartDay: 20 }));
  const [rec] = await repo.addRewardRecords([{ spendId: uuid(), cardId: a.id, offerId: o.id, date: '2026-12-05', spendAmount: 4000, rewardAmount: 200, rewardType: 'cash', kind: 'earn', source: 'manual' }]);
  await repo.addRewardRecords([{ spendId: uuid(), cardId: a.id, offerId: o.id, date: '2026-11-25', spendAmount: 1000, rewardAmount: 50, rewardType: 'cash', kind: 'earn', source: 'manual' }]);
  const u = Object.fromEntries(usageSummary(repo.offersById.get(o.id), repo.rewardRecords, '2026-12-10').periods.map((p) => [p.period, [p.used, p.remaining]]));
  assert.deepEqual(u, { monthly: [200, 100], cycle: [250, 250], quarterly: [250, 550], yearly: [250, 1750] });
  await repo.updateRewardRecord(rec.id, { rewardAmount: 280 });
  assert.equal(usageSummary(repo.offersById.get(o.id), repo.rewardRecords, '2026-12-10').periods[0].used, 280, '修改後重新計算');
  await repo.deleteRewardRecord(rec.id);
  assert.equal(usageSummary(repo.offersById.get(o.id), repo.rewardRecords, '2026-12-10').periods[0].used, 0, '刪除後重新計算');
});

test('D 同一筆消費、同一筆交易不得重複計入（整批不寫入）；手動紀錄必須有來源與備註', async () => {
  const { repo, a } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id));
  const spendId = uuid();
  const base = { spendId, cardId: a.id, offerId: o.id, date: '2026-12-01', spendAmount: 1000, rewardAmount: 10, rewardType: 'cash', kind: 'earn', source: 'recommendation' };
  await assert.rejects(repo.addRewardRecords([base, { ...base }]), /同一筆消費/);
  assert.equal(repo.rewardRecords.length, 0, '整批不寫入');
  await repo.addRewardRecords([{ ...base, transactionId: 'tx-same-001' }]);
  await assert.rejects(repo.addRewardRecords([{ ...base, spendId: uuid(), transactionId: 'tx-same-001' }]), /同一筆交易/);
  await assert.rejects(repo.addRewardRecords([{ ...base, spendId: uuid(), kind: 'manual', source: 'manual', note: '' }]), /來源與備註/);
  await repo.addRewardRecords([{ ...base, spendId: uuid(), kind: 'manual', source: 'manual', rewardAmount: -3, note: '銀行調整' }]);
  await assert.rejects(repo.addRewardRecords([{ ...base, spendId: uuid(), rewardType: 'bonus_points' }]), /回饋形式與優惠不一致/);
  assert.equal(repo.rewardRecords.length, 2);
});

test('D 退款透過資料層：產生負數紀錄、額度恢復；有退款時不可單獨刪除原紀錄；取消整筆刪除全部', async () => {
  const { repo, a } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id, { rateBp: 300, caps: { monthly: 100 } }));
  const input = IN({ amount: 3000, date: '2026-12-05' });
  const res = computeCard(repo.cardsById.get(a.id), repo.offers, input, repo.rewardRecords);
  const spendId = uuid();
  const [earn] = await repo.addRewardRecords(recordsFromResult(res, input, { spendId, source: 'recommendation', now: new Date().toISOString() }));
  assert.equal(earn.rewardAmount, 90);
  const used = () => usageSummary(repo.offersById.get(o.id), repo.rewardRecords, '2026-12-10').periods[0].used;
  assert.equal(used(), 90);
  await repo.refundSpend(spendId, 1000, '2026-12-08', '退一件');
  assert.equal(used(), 60, '退 1/3：沖回 30');
  await assert.rejects(repo.deleteRewardRecord(earn.id), /已有退款紀錄/);
  await assert.rejects(repo.refundSpend(spendId, 2001), /超過可退款金額/);
  await repo.deleteSpend(spendId);
  assert.equal(repo.rewardRecords.length, 0); assert.equal(used(), 0);
});

// =====================================================================
// F. 跨功能情境（實際 Repo）
// =====================================================================
test('F1–F3：新增卡片 → 建立優惠 → 推薦 → 記錄 → 再次推薦剩餘額度正確 → 退款後額度恢復', async () => {
  const { repo, a, b } = await repoWithCards();
  await repo.saveOffer(offerInput(a.id, { name: '甲卡基本', rateBp: 50 }));
  const bonusA = await repo.saveOffer(offerInput(a.id, { name: '甲卡超市加碼', kind: 'bonus', rateBp: 500, merchants: ['全聯'], stacking: 'stack', combinable: 'yes', caps: { monthly: 100 } }));
  await repo.saveOffer(offerInput(b.id, { name: '乙卡基本', rateBp: 200 }));
  const input = IN({ amount: 1500, merchant: '全聯', date: '2026-12-05' });
  const rec = () => recommend({ cards: repo.cards, offers: repo.offers, records: repo.rewardRecords }, input);
  let r = rec();
  assert.equal(r.best[0].card.id, a.id); assert.equal(r.best[0].value, 83, '1500×0.5%=7.5→8，加碼 75 → 83');
  const spendId = uuid();
  await repo.addRewardRecords(recordsFromResult(r.best[0], input, { spendId, source: 'recommendation', now: new Date().toISOString() }));
  r = rec();
  const capInfo = r.results.find((x) => x.card.id === a.id).applied.find((e) => e.offer.id === bonusA.id).caps[0];
  assert.equal(capInfo.remaining, 25, '月上限 100 已用 75');
  assert.equal(r.results.find((x) => x.card.id === a.id).value, 33, '加碼只剩 25 ＋ 基本 8');
  assert.equal(r.best[0].card.id, a.id, '33 仍高於乙卡 30');
  await repo.refundSpend(spendId, 1500, '2026-12-06');
  r = rec();
  assert.equal(r.results.find((x) => x.card.id === a.id).applied.find((e) => e.offer.id === bonusA.id).caps[0].remaining, 100, '全額退款後額度恢復');
});

test('F4：備份 → 全新環境還原 → 信用卡、優惠、使用紀錄逐筆一致；舊版（v2）備份還原後沒有信用卡資料', async () => {
  const { repo, a } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id, { name: '點數加碼', kind: 'bonus', rewardType: 'bonus_points', rateBp: 300, stacking: 'stack', combinable: 'yes', categoryIds: [repo.categoryByKey('food').id] }));
  await repo.addRewardRecords([{ spendId: uuid(), cardId: a.id, offerId: o.id, date: '2026-12-01', spendAmount: 1000, rewardAmount: 30, rewardType: 'bonus_points', kind: 'earn', source: 'manual', merchant: '測試' }]);
  const text = JSON.stringify(createBackup(repo.snapshot()));
  assert.equal(JSON.parse(text).version, 3);
  const target = await Repo.open(`p2-target-${++n}`, new IDBFactory());
  await restoreWithSafetyBackup({ repo: target, parsed: parseBackup(text), saveBackup: async () => true });
  const sort = (x) => x.slice().sort((p, q) => p.id.localeCompare(q.id));
  for (const s of STORES.filter((x) => x !== 'settings')) assert.deepEqual(sort(target.data[s]), sort(repo.data[s]), s);
  const noBackupKey = (x) => x.filter((k) => k.key !== 'lastBackupAt').sort((p, q) => p.key.localeCompare(q.key));
  assert.deepEqual(noBackupKey(target.data.settings), noBackupKey(repo.data.settings), '設定相同（還原後另外記錄上次備份時間）');
  assert.deepEqual(sort(target.data.cards), sort(repo.data.cards));
  assert.deepEqual(sort(target.data.offers), sort(repo.data.offers));
  assert.deepEqual(sort(target.data.rewardRecords), sort(repo.data.rewardRecords));
  // v2 備份：沒有信用卡資料 → 還原後為空，且需要先備份目前的信用卡資料
  const v2 = { format: 'moa-backup', version: 2, exportedAt: '2026-11-01T00:00:00.000Z', data: Object.fromEntries(CORE_STORES.map((s) => [s, s === 'categories' ? repo.data.categories : []])) };
  let safety = null;
  await restoreWithSafetyBackup({ repo: target, parsed: parseBackup(JSON.stringify(v2)), saveBackup: async (_, t) => { safety = JSON.parse(t); return true; } });
  assert.equal(safety.data.cards.length, 2, '還原前先備份了信用卡資料');
  assert.deepEqual([target.cards.length, target.offers.length, target.rewardRecords.length], [0, 0, 0]);
});

test('F5：原有信用卡消費與繳款不會被新功能重複計算；繳款與轉帳不能建立回饋', async () => {
  const { repo, a, creditAcc } = await repoWithCards();
  await repo.saveOffer(offerInput(a.id, { rateBp: 100 }));
  const spend = await repo.addTransaction({ date: '2026-12-03', type: 'credit_spend', amount: 2000, accountId: creditAcc.id, categoryId: repo.categoryByKey('food').id, note: '晚餐' });
  await repo.addTransaction({ date: '2026-12-20', type: 'credit_payment', amount: 2000, accountId: repo.accounts[0].id, toAccountId: creditAcc.id });
  await repo.addTransaction({ date: '2026-12-21', type: 'transfer', amount: 500, accountId: repo.accounts[0].id, toAccountId: repo.accounts[1].id });
  const before = { t: computeTotals(repo.accounts, repo.transactions, repo.goals), s: monthlySummary(repo.transactions, repo.categoriesById, '2026-12') };
  const { linkableTransactions } = await import('../../src/ui/card-forms.js');
  const linkable = linkableTransactions(repo, repo.cardsById.get(a.id));
  assert.deepEqual(linkable.map((t) => t.id), [spend.id], '只有信用卡消費可建立回饋，繳款與轉帳不列入');
  const input = { amount: spend.amount, categoryId: spend.categoryId, merchant: '晚餐', date: spend.date, paymentMethod: '' };
  const res = computeCard(repo.cardsById.get(a.id), repo.offers, input, repo.rewardRecords);
  await repo.addRewardRecords(recordsFromResult(res, input, { spendId: uuid(), source: 'transaction', transactionId: spend.id, now: new Date().toISOString() }));
  assert.equal(linkableTransactions(repo, repo.cardsById.get(a.id)).length, 0, '已記錄的交易不會再出現');
  await assert.rejects(repo.addRewardRecords(recordsFromResult(res, input, { spendId: uuid(), source: 'transaction', transactionId: spend.id, now: 'x' })), /同一筆交易/);
  const after = { t: computeTotals(repo.accounts, repo.transactions, repo.goals), s: monthlySummary(repo.transactions, repo.categoriesById, '2026-12') };
  assert.deepEqual([after.t.totalFunds, after.t.creditDebt, after.s.expense, after.s.income], [before.t.totalFunds, before.t.creditDebt, before.s.expense, before.s.income], '回饋紀錄不影響總資金、卡債與收支');
  assert.equal(after.s.expense, 2000, '信用卡消費只計一次支出，繳款不重複計入');
  assert.equal(after.t.creditDebt, 0);
});

// =====================================================================
// 備份驗證、資料庫升級、使用者資料判斷、優惠匯入
// =====================================================================
test('備份驗證：信用卡資料逐筆驗證與關聯檢查，錯誤時整份拒絕', async () => {
  const { repo, a } = await repoWithCards();
  const o = await repo.saveOffer(offerInput(a.id));
  await repo.addRewardRecords([{ spendId: 'spend-x-0001', cardId: a.id, offerId: o.id, date: '2026-12-01', spendAmount: 100, rewardAmount: 1, rewardType: 'cash', kind: 'earn', source: 'manual' }]);
  const ok = createBackup(repo.snapshot());
  const mutate = (fn) => { const b = structuredClone(ok); fn(b.data); return JSON.stringify(b); };
  assert.ok(parseBackup(JSON.stringify(ok)));
  const cases = {
    'v3 缺少 cards': (d) => { delete d.cards; },
    '優惠的信用卡不存在': (d) => { d.offers[0].cardId = 'nope-nope-01'; },
    '紀錄的優惠不存在': (d) => { d.rewardRecords[0].offerId = 'nope-nope-02'; },
    '紀錄的優惠不屬於該卡': (d) => { d.rewardRecords[0].cardId = d.cards[1].id; },
    '同一筆消費重複計入': (d) => { d.rewardRecords.push({ ...d.rewardRecords[0], id: 'dup-rec-0001' }); },
    '兩張主要推薦卡': (d) => { d.cards[0].primary = true; d.cards[1].primary = true; },
    '完整卡號': (d) => { d.cards[0].note = '4111111111111111'; },
    '連結的帳戶不存在': (d) => { d.cards[0].accountId = 'nope-nope-03'; },
    '信用卡重複 ID': (d) => { d.cards.push(d.cards[0]); },
  };
  for (const [label, fn] of Object.entries(cases)) assert.throws(() => parseBackup(mutate(fn)), Error, label);
});

test('資料庫升級：實際 v2 資料庫（6 個資料表）升級到 v3，新增 3 個資料表，原資料不變', async () => {
  const idb = new IDBFactory();
  await new Promise((resolve) => {
    const req = idb.open('v2db', 2);
    req.onupgradeneeded = () => {
      for (const s of CORE_STORES) {
        const st = req.result.createObjectStore(s, { keyPath: s === 'settings' ? 'key' : 'id' });
        if (s === 'transactions') { st.createIndex('date', 'date'); st.createIndex('accountId', 'accountId'); st.createIndex('toAccountId', 'toAccountId'); }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['accounts', 'budgets', 'settings'], 'readwrite');
      tx.objectStore('accounts').put({ id: 'acc-v2-000001', name: '郵局', type: 'bank', initialBalance: 100, balanceSet: true, order: 0, archived: false, purpose: '' });
      tx.objectStore('budgets').put({ id: 'bud-v2-000001', month: '2026-11', group: 'living', amount: 5000 });
      tx.objectStore('settings').put({ key: 'setupDone', value: true });
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  });
  const repo = await Repo.open('v2db', idb);
  assert.equal(DB_VERSION, 3); assert.equal(BACKUP_VERSION, 3);
  assert.deepEqual([...repo.store.db.objectStoreNames].sort(), STORES.slice().sort());
  assert.equal(repo.store.db.version, 3);
  assert.deepEqual(repo.budgets.map((b) => [b.id, b.month, b.amount]), [['bud-v2-000001', '2026-11', 5000]], '預算不被重新遷移');
  assert.equal(repo.accounts.length, 1); assert.equal(repo.isSetupDone, true);
  assert.deepEqual([repo.cards.length, repo.offers.length, repo.rewardRecords.length], [0, 0, 0]);
  const c = await repo.saveCard({ bank: '銀行', name: '升級後新增' });
  assert.ok(repo.cardsById.has(c.id));
});

test('使用者資料判斷：信用卡、優惠、紀錄都算資料；欄位異常時保守判斷；舊資料形狀不受影響', async () => {
  const fresh = await Repo.open(`p2-fresh-${++n}`, new IDBFactory());
  assert.equal(hasUserData(fresh), false);
  await fresh.saveCard({ bank: '銀行', name: '卡' });
  assert.equal(hasUserData(fresh), true, '只有一張信用卡');
  const r2 = await Repo.open(`p2-fresh-${++n}`, new IDBFactory());
  Object.defineProperty(r2, 'offers', { configurable: true, get: () => undefined });
  assert.equal(hasUserData(r2), true, '實際 Repo 的 offers 為 undefined');
  const r3 = await Repo.open(`p2-fresh-${++n}`, new IDBFactory());
  Object.defineProperty(r3, 'rewardRecords', { configurable: true, get: () => [{}] });
  assert.equal(hasUserData(r3), true);
});

test('優惠匯入：比對已持有的卡片；預設為第三方來源與尚未登錄；錯誤與重複先預覽；全部通過才寫入', async () => {
  const { repo, a } = await repoWithCards();
  await repo.saveOffer(offerInput(a.id, { name: '既有優惠' }));
  const file = {
    format: 'moa-offers', version: 1, offers: [
      { bank: '測試銀行', cardName: '甲卡', name: '超市加碼', kind: 'bonus', rate: '3', rewardType: 'cash', categories: ['日用品'], merchants: ['全聯'], requiresRegistration: true, stacking: 'stack', combinable: 'no', rounding: 'floor', sourceUrl: 'https://example.com', verifiedAt: '2026-12-01' },
      { bank: '測試銀行', cardName: '日常卡', name: '既有優惠', kind: 'base', rate: '1', rewardType: 'cash' },
      { bank: '測試銀行', cardName: '丙卡', name: '不存在的卡', kind: 'base', rate: '1', rewardType: 'cash' },
      { bank: '測試銀行', cardName: '甲卡', name: '錯誤費率', kind: 'base', rate: '1.234', rewardType: 'cash' },
      { bank: '測試銀行', cardName: '甲卡', name: '假官方', kind: 'base', rate: '1', rewardType: 'cash', sourceType: 'official' },
      { bank: '測試銀行', cardName: '甲卡', name: '錯誤類別', kind: 'base', rate: '1', rewardType: 'cash', categories: ['不存在'] },
    ],
  };
  const { rows, fatal } = parseOffersImport(JSON.stringify(file), { cards: repo.cards, categories: repo.categories, offers: repo.offers });
  assert.deepEqual(fatal, []);
  assert.deepEqual(rows.map((r) => r.errors.length > 0), [false, false, true, true, true, true]);
  assert.equal(rows[0].input.sourceType, 'third_party', '未標示來源 → 第三方');
  assert.equal(rows[0].input.registered, false, '匯入一律為尚未登錄');
  assert.deepEqual(rows[0].input.categoryIds, [repo.categoryByKey('daily').id]);
  assert.equal(rows[1].duplicate, true, '同卡同名同開始日期 → 疑似重複');
  assert.match(rows[2].errors.join(), /找不到信用卡/);
  assert.match(rows[4].errors.join(), /官方資料來源網址/);
  await assert.rejects(repo.importOffers([rows[0].input, { ...rows[0].input, rateBp: -1 }]), ValidationError);
  assert.equal(repo.offers.length, 1, '整批不寫入');
  await repo.importOffers([rows[0].input]);
  assert.equal(repo.offers.length, 2);
  assert.deepEqual(parseOffersImport('{', {}).fatal, ['檔案不是有效的 JSON']);
  assert.match(parseOffersImport(JSON.stringify({ format: 'x' }), {}).fatal[0], /moa-offers/);
  assert.equal(OFFERS_TEMPLATE.offers[0].sourceType, 'third_party');
});
