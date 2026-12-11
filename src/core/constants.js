// 常數定義：帳戶類型、交易類型、資金歸屬、預算分組、預設資料

export const ACCOUNT_TYPES = {
  bank: { label: '銀行帳戶', group: 'cash' },
  ewallet: { label: '電子支付', group: 'cash' },
  cash: { label: '現金', group: 'cash' },
  investment: { label: '投資帳戶', group: 'investment' },
  credit: { label: '信用卡', group: 'liability' },
};

// 資金類帳戶（計入總資金）
export const isCashAccount = (a) => ACCOUNT_TYPES[a?.type]?.group === 'cash';
export const isInvestmentAccount = (a) => a?.type === 'investment';
export const isCreditAccount = (a) => a?.type === 'credit';

export const TX_TYPES = {
  income: { label: '收入' },
  expense: { label: '支出' },
  transfer: { label: '帳戶轉帳' },
  credit_spend: { label: '信用卡消費' },
  credit_payment: { label: '信用卡繳款' },
  credit_refund: { label: '信用卡退款' },
  adjustment: { label: '餘額調整' },
};

export const OWNERSHIPS = {
  personal: { label: '個人' },
  ciao: { label: 'Ciao Metal Design 品牌', short: 'Ciao 品牌' },
  family: { label: '家庭' },
  other: { label: '其他' },
};

export const BUDGET_GROUPS = {
  living: { label: '個人生活費' },
  family: { label: '家庭支出' },
  ciao: { label: 'Ciao 品牌營運' },
  annual: { label: '年度費用準備' },
  saving: { label: '儲蓄及投資' },
};

export const GOAL_TYPES = {
  emergency: { label: '緊急預備金' },
  saving: { label: '一般儲蓄' },
};

// 分類種類：income 收入（計入收入）、expense 支出（計入支出）、
// flow 資金往來（影響餘額但不計入收支，例如朋友還款）、system 系統分類（轉帳、繳款、調整）
export const CATEGORY_KINDS = {
  income: '收入',
  expense: '支出',
  flow: '資金往來',
  system: '系統',
};

export const DEFAULT_ACCOUNTS = [
  { name: '台新 Richart', type: 'bank' },
  { name: '永豐大戶投', type: 'bank' },
  { name: '郵局', type: 'bank' },
  { name: '合作金庫', type: 'bank' },
  { name: '元大銀行', type: 'bank' },
  { name: '國泰世華 CUBE', type: 'bank' },
  { name: 'LINE Pay Money', type: 'ewallet' },
];

// key 為系統內部識別用，方便測試與交易自動指定系統分類
export const DEFAULT_CATEGORIES = [
  // 收入
  { key: 'salary', name: '薪資', kind: 'income' },
  { key: 'bonus', name: '獎金', kind: 'income' },
  { key: 'side', name: '兼職／接案', kind: 'income' },
  { key: 'sales', name: '品牌銷售', kind: 'income' },
  { key: 'market', name: '市集收入', kind: 'income' },
  { key: 'interest', name: '利息', kind: 'income' },
  { key: 'dividend', name: '股利', kind: 'income' },
  { key: 'income_other', name: '其他收入', kind: 'income' },
  // 支出（budgetGroup：個人／其他歸屬時使用的預算分組）
  { key: 'food', name: '餐飲', kind: 'expense', budgetGroup: 'living' },
  { key: 'transport', name: '交通', kind: 'expense', budgetGroup: 'living' },
  { key: 'daily', name: '日用品', kind: 'expense', budgetGroup: 'living' },
  { key: 'housing', name: '居住', kind: 'expense', budgetGroup: 'living' },
  { key: 'telecom', name: '電信網路', kind: 'expense', budgetGroup: 'living' },
  { key: 'medical', name: '醫療', kind: 'expense', budgetGroup: 'living' },
  { key: 'fun', name: '娛樂', kind: 'expense', budgetGroup: 'living' },
  { key: 'clothing', name: '服飾', kind: 'expense', budgetGroup: 'living' },
  { key: 'learning', name: '學習', kind: 'expense', budgetGroup: 'living' },
  { key: 'household', name: '家用', kind: 'expense', budgetGroup: 'living' },
  { key: 'parents', name: '孝親', kind: 'expense', budgetGroup: 'living' },
  { key: 'insurance', name: '保險', kind: 'expense', budgetGroup: 'annual' },
  { key: 'tax', name: '稅金', kind: 'expense', budgetGroup: 'annual' },
  { key: 'annual_fee', name: '年費／訂閱', kind: 'expense', budgetGroup: 'annual' },
  { key: 'material', name: '材料成本', kind: 'expense', budgetGroup: 'living' },
  { key: 'booth', name: '攤位費', kind: 'expense', budgetGroup: 'living' },
  { key: 'shipping', name: '包材運費', kind: 'expense', budgetGroup: 'living' },
  { key: 'platform_fee', name: '平台手續費', kind: 'expense', budgetGroup: 'living' },
  { key: 'marketing', name: '廣告行銷', kind: 'expense', budgetGroup: 'living' },
  { key: 'expense_other', name: '其他支出', kind: 'expense', budgetGroup: 'living' },
  // 資金往來（不計入收支）
  { key: 'friend_repay', name: '朋友還款', kind: 'flow' },
  { key: 'lend', name: '借出／代墊', kind: 'flow' },
  { key: 'family_flow', name: '家庭資金往來', kind: 'flow' },
  { key: 'flow_other', name: '其他資金往來', kind: 'flow' },
  // 系統分類
  { key: 'sys_transfer', name: '帳戶互轉', kind: 'system' },
  { key: 'sys_invest', name: '投資買進', kind: 'system' },
  { key: 'sys_divest', name: '投資賣出', kind: 'system' },
  { key: 'sys_card_payment', name: '信用卡繳款', kind: 'system' },
  { key: 'sys_adjust', name: '餘額調整', kind: 'system' },
];

export const BRAND = {
  name: 'MoA',
  nameKo: '모아',
  full: 'MoA 모아',
  tagline: '金流管理與理財規劃',
};
export const APP_VERSION = '1.3.5'; // 必須與 sw.js 的 VERSION 一致（有自動化測試檢查）

export const DB_NAME = 'moa';
export const DB_VERSION = 3; // v2（1.2.0）：預算每月獨立保存；v3（1.3.0）：新增信用卡回饋三個資料表（不更動既有資料）
export const CORE_STORES = ['accounts', 'transactions', 'categories', 'budgets', 'goals', 'settings'];
// Phase 2：信用卡智慧回饋（cards 信用卡產品、offers 優惠方案、rewardRecords 回饋額度使用紀錄）
export const CARD_STORES = ['cards', 'offers', 'rewardRecords'];
export const STORES = [...CORE_STORES, ...CARD_STORES];
export const BACKUP_FORMAT = 'moa-backup';
export const BACKUP_VERSION = 3; // v3：含信用卡回饋資料；仍可讀取 v1、v2 備份（沒有信用卡資料）
export const LEGACY_DUP_KEY = 'legacyBudgetDuplicates'; // 遷移時發現的重複舊預算，完整保留在設定中
