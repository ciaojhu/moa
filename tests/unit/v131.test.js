// MoA v1.3.1：不同回饋形式的比較修正
// 規則：兩組都有確認新台幣價值 → 比較價值；同一種回饋形式 → 比較數量；
// 其他（不同形式且價值未確認）→ 無法比較：不判定哪一方較划算，不把不同形式加總成新台幣，
// 只計入有確認新台幣價值的回饋，其餘列為「無法比較的選項」，並標示「回饋價值無法比較，併用條件待確認」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCard, recommend, compareOptions, INCOMPARABLE_NOTE, recordsFromResult, refundRecords } from '../../src/core/rewards.js';

let seq = 0;
const O = (over = {}) => ({
  id: `v131-${++seq}`, cardId: 'card-1', name: `優惠${seq}`, kind: 'base', rateBp: 100, rewardType: 'cash',
  pointValue: null, valueConfirmed: true, categoryIds: [], excludedCategoryIds: [], merchants: [], excludedMerchants: [],
  minSpend: null, caps: {}, cycleStartDay: null, paymentMethods: [], weekdays: [], monthDays: [],
  startDate: null, endDate: null, status: 'active', requiresRegistration: false, registered: false,
  stacking: 'stack', combinable: 'yes', exclusiveGroup: '', rounding: 'round', conditionsConfirmed: true, ...over,
});
const CARD = { id: 'card-1', bank: '測試銀行', name: '測試卡', active: true };
const IN = { amount: 1000, categoryId: null, merchant: '', date: '2026-12-10', paymentMethod: '' };
const pts = (type, rateBp, over = {}) => O({ rewardType: type, rateBp, valueConfirmed: false, ...over });
const hasIncomparable = (r) => r.issues.some((x) => x.includes(INCOMPARABLE_NOTE));

// ---------------------------------------------------------------------
// 規格要求的四種情況（加碼與基本回饋的併用關係為「未確認」）
// ---------------------------------------------------------------------
test('1. 紅利點數與銀行點數都未確認價值：無法比較，不選任何一方、不加總，標示待確認', () => {
  const base = pts('bonus_points', 200);                                   // 20 點紅利
  const bonus = pts('bank_points', 300, { kind: 'bonus', stacking: 'unknown' }); // 30 點銀行點數
  const r = computeCard(CARD, [base, bonus], IN, []);
  assert.deepEqual(r.applied, [], '不因 30 > 20 就選銀行點數');
  assert.equal(r.value, 0, '不換算成新台幣');
  assert.deepEqual(r.byType, {}, '不加總不同形式');
  assert.ok(hasIncomparable(r), '標示「回饋價值無法比較，併用條件待確認」');
  assert.ok(!r.notes.some((n) => n.includes('只採用較高的一方')), '不宣稱較高');
  assert.deepEqual(r.alternatives.map((a) => a.entries.map((e) => [e.offer.rewardType, e.reward])), [[['bonus_points', 20]], [['bank_points', 30]]], '兩個選項都列出供參考');
  assert.equal(r.hasReward, false, '沒有可直接記錄的回饋（需使用者確認）');
  assert.equal(r.estimate, true);
  assert.equal(compareOptions([{ offer: base, reward: 20, value: null }], [{ offer: bonus, reward: 30, value: null }]), null);
});

test('2. 現金回饋與未確認價值的點數：無法比較，只計入可確認價值的現金，不宣稱現金較划算', () => {
  const base = O({ rateBp: 100 });                                                  // 10 元
  const bonus = pts('bonus_points', 500, { kind: 'bonus', stacking: 'unknown' });   // 50 點（價值未確認）
  const r = computeCard(CARD, [base, bonus], IN, []);
  assert.deepEqual(r.applied.map((e) => e.offer.id), [base.id]);
  assert.equal(r.value, 10, '只有現金計入新台幣價值');
  assert.deepEqual(r.byType, { cash: 10 }, '點數不加進現金');
  assert.ok(hasIncomparable(r));
  assert.ok(!r.notes.some((n) => n.includes('只採用較高的一方')));
  assert.deepEqual(r.alternatives.map((a) => a.entries.map((e) => [e.offer.rewardType, e.reward])), [[['bonus_points', 50]]]);
  // 反過來：基本回饋是未確認點數、加碼是現金
  const r2 = computeCard(CARD, [pts('bank_points', 500), O({ kind: 'bonus', rateBp: 100, stacking: 'unknown' })], IN, []);
  assert.deepEqual([r2.value, Object.keys(r2.byType)], [10, ['cash']]);
  assert.ok(hasIncomparable(r2));
});

test('3. 兩種相同點數形式：單位一致，可以比較數量並採用較高者', () => {
  const r = computeCard(CARD, [pts('bonus_points', 200), pts('bonus_points', 300, { kind: 'bonus', stacking: 'unknown' })], IN, []);
  assert.deepEqual(r.applied.map((e) => [e.offer.rewardType, e.reward]), [['bonus_points', 30]], '30 點 > 20 點');
  assert.equal(hasIncomparable(r), false);
  assert.ok(r.notes.some((n) => n.includes('只採用較高的一方')));
  assert.deepEqual(r.alternatives, []);
  const reverse = computeCard(CARD, [pts('bonus_points', 400), pts('bonus_points', 300, { kind: 'bonus', stacking: 'unknown' })], IN, []);
  assert.deepEqual(reverse.applied.map((e) => e.reward), [40], '基本回饋較多時採用基本回饋');
});

test('4. 兩種已確認新台幣價值的回饋：依新台幣價值比較（不同形式也可比較）', () => {
  const base = O({ rateBp: 100 });                                                                         // 現金 10 元
  const bonus = O({ kind: 'bonus', rewardType: 'bank_points', rateBp: 300, valueConfirmed: true, pointValue: 0.5, stacking: 'unknown' }); // 30 點 × 0.5 = 15 元
  const r = computeCard(CARD, [base, bonus], IN, []);
  assert.deepEqual(r.applied.map((e) => e.offer.id), [bonus.id]);
  assert.equal(r.value, 15);
  assert.equal(hasIncomparable(r), false);
  const lower = { ...bonus, pointValue: 0.2 }; // 30 點 × 0.2 = 6 元 < 10 元
  const r2 = computeCard(CARD, [base, lower], IN, []);
  assert.deepEqual([r2.applied.map((e) => e.offer.id), r2.value], [[base.id], 10]);
  const pa = O({ rewardType: 'bonus_points', valueConfirmed: true, pointValue: 1, rateBp: 200 });             // 20 元
  const pb = O({ kind: 'bonus', rewardType: 'voucher', valueConfirmed: true, pointValue: 1, rateBp: 250, stacking: 'unknown' }); // 25 元
  assert.equal(computeCard(CARD, [pa, pb], IN, []).value, 25, '兩種已確認價值的非現金回饋也依價值比較');
});

// ---------------------------------------------------------------------
// 同一個比較規則也套用在互斥群組、不可併用的加碼、多個基本回饋
// ---------------------------------------------------------------------
test('互斥群組內不同形式且價值未確認：不依數量挑選，列為無法比較；同形式時照常取最高', () => {
  const g1 = pts('bonus_points', 300, { kind: 'bonus', exclusiveGroup: '活動' });
  const g2 = pts('bank_points', 200, { kind: 'bonus', exclusiveGroup: '活動' });
  const r = computeCard(CARD, [g1, g2], IN, []);
  assert.deepEqual(r.applied, []);
  assert.ok(hasIncomparable(r));
  assert.equal(r.alternatives.length, 2);
  const same = computeCard(CARD, [g1, pts('bonus_points', 200, { kind: 'bonus', exclusiveGroup: '活動' })], IN, []);
  assert.deepEqual(same.applied.map((e) => e.reward), [30]);
  assert.ok(same.notes.some((n) => n.includes('互斥')) && !hasIncomparable(same));
  const mixedKnown = computeCard(CARD, [O({ kind: 'bonus', rateBp: 200, exclusiveGroup: '活動' }), g2], IN, []);
  assert.deepEqual([mixedKnown.value, mixedKnown.applied.length], [20, 1], '現金與未確認點數互斥：只計入現金，點數列為選項');
  assert.ok(hasIncomparable(mixedKnown));
});

test('不可同時適用的多個加碼、多個基本回饋：同樣不跨形式比較數量', () => {
  const a = pts('bonus_points', 500, { kind: 'bonus', combinable: 'no' });
  const b = pts('bank_points', 100, { kind: 'bonus', combinable: 'no' });
  const r = computeCard(CARD, [a, b], IN, []);
  assert.deepEqual(r.applied, []);
  assert.ok(hasIncomparable(r));
  const bases = computeCard(CARD, [pts('bonus_points', 300), pts('bank_points', 100)], IN, []);
  assert.deepEqual(bases.applied, []);
  assert.ok(hasIncomparable(bases));
  const basesSame = computeCard(CARD, [O({ rateBp: 100 }), O({ rateBp: 200 })], IN, []);
  assert.deepEqual([basesSame.value, hasIncomparable(basesSame)], [20, false], '同為現金的多個基本回饋照常取最高');
});

test('推薦：無法比較的卡片不被當成較划算；可確認價值的卡片照常推薦；無法比較的卡列為價值待確認', () => {
  const cardB = { id: 'card-2', bank: '測試銀行', name: '乙卡', active: true };
  const offers = [
    pts('bonus_points', 200, { cardId: CARD.id }), pts('bank_points', 900, { cardId: CARD.id, kind: 'bonus', stacking: 'unknown' }),
    O({ cardId: cardB.id, rateBp: 50 }),
  ];
  const rec = recommend({ cards: [CARD, cardB], offers, records: [] }, IN);
  assert.equal(rec.best.length, 1);
  assert.equal(rec.best[0].card.id, cardB.id, '只有乙卡有可確認價值（5 元）');
  const a = rec.results.find((r) => r.card.id === CARD.id);
  assert.equal(a.value, 0);
  assert.ok(rec.valueUnknownOnly.includes(a), '甲卡列為價值待確認');
  const onlyIncomparable = recommend({ cards: [CARD], offers: offers.slice(0, 2), records: [] }, IN);
  assert.equal(onlyIncomparable.noMatch, true, '沒有可確認價值時不推薦任何卡');
});

test('既有功能不受影響：併用、取代、上限、互斥（同形式）、紀錄與退款', () => {
  const base = O({ rateBp: 100 });
  assert.equal(computeCard(CARD, [base, O({ kind: 'bonus', rateBp: 200, stacking: 'stack' })], IN, []).value, 30);
  assert.equal(computeCard(CARD, [base, O({ kind: 'bonus', rateBp: 300, stacking: 'replace' })], IN, []).value, 30);
  assert.equal(computeCard(CARD, [base, O({ kind: 'bonus', rateBp: 200, stacking: 'unknown' })], IN, []).value, 20);
  const mixedStack = computeCard(CARD, [base, pts('bank_points', 200, { kind: 'bonus', stacking: 'stack' })], IN, []);
  assert.deepEqual([mixedStack.byType, mixedStack.value], [{ cash: 10, bank_points: 20 }, 10], '明確可併用時分開列出，不加總成新台幣');
  const capped = computeCard(CARD, [O({ rateBp: 500, caps: { perTx: 30 } })], IN, []);
  assert.equal(capped.value, 30);
  const res = computeCard(CARD, [base, O({ id: 'v131-bonus', kind: 'bonus', rateBp: 200, stacking: 'stack' })], IN, []);
  const recs = recordsFromResult(res, IN, { spendId: 'spend-1', source: 'recommendation', now: 'x' }).map((r, i) => ({ ...r, id: `rec-${i}` }));
  assert.deepEqual(refundRecords(recs, 500, '2026-12-11', { now: 'x' }).records.map((r) => r.rewardAmount), [-5, -10]);
});
