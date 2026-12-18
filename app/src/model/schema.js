/**
 * schema.js — 数据模型定义（阶段A 浏览器内等价结构）
 *
 * 8 张表出处：应用规划-蜂群方案.md 第四节
 *   1 trading_calendar  2 pick  3 signal_tag + pick_tag  4 tn_performance
 *   5 pick_metrics  6 daily_review  7 field_audit（+ reviews 存 daily_review）
 *
 * 本模块只放字段常量 / 枚举 / 默认值 / 幂等键，不含存储逻辑与派生计算。
 */

import {
  CSV_HEADERS as CSV_HEADERS_FROM_DERIVE,
  TN as TN_FROM_DERIVE,
  TN_VALUES as TN_VALUES_FROM_DERIVE,
} from './derive.js';

/** 唯一正向跟踪周期：T+5（唯一事实源在 derive.js） */
export const TN = TN_FROM_DERIVE;
export const TN_LIST = TN_VALUES_FROM_DERIVE;
export const TN_VALUES = TN_VALUES_FROM_DERIVE;

/** 阶段A 用户哨兵值 */
export const USER_SENTINEL = 'local';

/** 状态枚举（占位串「待填/未设/待评估/待补充」→ null + 这些枚举） */
export const STATUS = Object.freeze({
  FILLED: 'filled',
  PENDING: 'pending',
  NOT_DUE: 'not_due',
  MISSING: 'missing',
  RETROACTIVE: 'retroactive',
});

/** 理由录入状态，用于反编造 */
export const REASON_STATUS = Object.freeze({
  FILLED: 'filled',
  PENDING: 'pending',
  RETROACTIVE: 'retroactive',
});

/** 同步状态：阶段A 一律 local */
export const SYNC_STATUS = Object.freeze({ LOCAL: 'local', SYNCED: 'synced', DIRTY: 'dirty' });

/** localStorage 键名（结构化记录 JSON） */
export const STORAGE_KEYS = Object.freeze({
  selections: 'stockreview:selections',
  reviews: 'stockreview:reviews',
  forward_performance: 'stockreview:tn',
  trading_calendar: 'stockreview:calendar',
});

/** IndexedDB 配置（截图 Blob 附件） */
export const IDB_CONFIG = Object.freeze({ dbName: 'stockreview-media', version: 1, store: 'screenshots' });

/** 唯一键定义 */
export const PRIMARY_KEYS = Object.freeze({
  pick: ['user_id', 'code', 'pick_date'],
  tn_performance: ['user_id', 'code', 'pick_date', 'tn'],
  daily_review: ['user_id', 'pick_date'],
  trading_calendar: ['trade_date'],
});

/** 各表字段清单（文档/校验用；实际落库对象可能含兼容别名） */
export const TABLE_FIELDS = Object.freeze({
  trading_calendar: ['trade_date', 'trading_seq', 'is_trading_day', 'holiday_name', 'user_id', 'updated_at', 'sync_status'],
  pick: [
    'user_id', 'code', 'name', 'pick_date', 'pick_time', 'pick_price', 'close_price',
    'change_pct', 'entry_change_pct', 'drift_pct', 'main_net_wan', 'turnover_pct', 'volume_ratio',
    'signal_tags', 'sector', 'credibility', 'reason', 'reason_status', 'reason_recorded_at',
    'is_retroactive', 'plan_buy', 'plan_sell', 'actual_execution', 'exec_deviation',
    'created_at', 'updated_at', 'sync_status',
  ],
  signal_tag: ['tag_id', 'tag_name', 'category'],
  pick_tag: ['user_id', 'code', 'pick_date', 'tag_name'],
  tn_performance: [
    'user_id', 'code', 'pick_date', 'tn', 'target_date', 'quote_date',
    'tn_close', 'tn_return', 'status', 'is_retroactive', 'created_at', 'updated_at', 'sync_status',
  ],
  pick_metrics: ['user_id', 'code', 'pick_date', 'max_return', 'max_drawdown', 'flow_group', 'week_no'],
  daily_review: ['user_id', 'pick_date', 'conclusion', 'did_right', 'did_wrong', 'next_rule', 'created_at', 'updated_at', 'sync_status'],
  field_audit: ['seq', 'user_id', 'table_name', 'record_key', 'field', 'old_value', 'new_value', 'changed_at'],
});

/** 一条新 selection 的默认值 */
export const PICK_DEFAULTS = Object.freeze({
  user_id: USER_SENTINEL,
  sync_status: SYNC_STATUS.LOCAL,
  signal_tags: [],
  reason_status: REASON_STATUS.PENDING,
  is_retroactive: false,
  reason_recorded_at: null,
  plan_buy_status: STATUS.MISSING,
  plan_sell_status: STATUS.MISSING,
  execution_status: STATUS.PENDING,
});

/** 一条新 forward_performance 的默认值 */
export const TN_DEFAULTS = Object.freeze({
  user_id: USER_SENTINEL,
  sync_status: SYNC_STATUS.LOCAL,
  status: STATUS.NOT_DUE,
  is_retroactive: false,
  tn_close: null,
  tn_return: null,
});

/** 19 列表头（与 derive.js 同源，严格对齐 tracking/选股跟踪.csv） */
export const CSV_HEADERS = CSV_HEADERS_FROM_DERIVE;

export { CSV_HEADERS_FROM_DERIVE };
