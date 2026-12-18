/**
 * derive.js — 派生字段与占位串归一化（纯函数，唯一事实源）
 *
 * 口径出处：数据字段规范.md / 应用规划-蜂群方案.md 第四、六节 / 项目约定.md §4
 * 红线：禁止手写派生值。drift_pct、tn_return、exec_deviation 一律在此计算，UI 只读。
 *
 * 派生公式：
 *   drift_pct      = round2(change_pct − entry_change_pct)
 *   tn_return      = round2((tn_close − pick_price) / pick_price × 100)   ← 基准是入选价
 *   exec_deviation = round2(actual_price − plan_price)                    ← 无实际执行价则 null
 */

/** 阶段A 用户哨兵值 */
export const USER_SENTINEL = 'local';

/** 占位串 → null；同时给出状态枚举 */
export const PLACEHOLDERS = Object.freeze(['', '待填', '未设', '待评估', '待补充', 'null', 'undefined', '-', '--', 'N/A']);

export const STATUS = Object.freeze({
  FILLED: 'filled',
  PENDING: 'pending',
  NOT_DUE: 'not_due',
  MISSING: 'missing',
});

/**
 * 超短线只跟踪 T+5：唯一允许的正向跟踪周期。
 * T+1/T+3 仅作为旧数据兼容读取（不生成、不参与统计）；CSV 历史列保留但不再写入。
 */
export const TN = 5;
export const TN_VALUES = Object.freeze([TN]);
/** 兼容旧调用方的常量名，取值已收敛为唯一 [5] */
export const TN_ALLOWED = TN_VALUES;

/**
 * 归档判定（只读派生，不落库）：仅 tn=5 且 status=filled 视为已归档。
 * 可传一条 forward_performance 子记录，或一条带 forward_performance 的 selection；
 * fp 缺 tn 字段时用 tnHint（默认 5）按查找键推断，兼容历史落库结构。
 */
export function isArchived(recordOrFp, fp = null, tnHint = TN) {
  if (!recordOrFp || typeof recordOrFp !== 'object') return false;
  if (recordOrFp.is_retroactive || recordOrFp.isRetroactive) return false;
  let target = fp || recordOrFp;
  if (!fp && target.forward_performance && typeof target.forward_performance === 'object') {
    const fps = target.forward_performance;
    target = fps[TN] ?? fps[String(TN)] ?? fps[`T+${TN}`] ?? null;
  }
  if (!target || typeof target !== 'object') return false;
  if (target !== recordOrFp && (target.is_retroactive || target.isRetroactive)) return false;
  const rawTn = target.tn;
  const tn = rawTn === undefined || rawTn === null ? Number(tnHint) : Number(rawTn);
  return tn === TN && target.status === STATUS.FILLED;
}

/** 批次归档：非空数组内每条记录的 T+5 均已 filled；空批次视为未归档 */
export function isBatchArchived(records) {
  const list = Array.isArray(records) ? records : [];
  return list.length > 0 && list.every((r) => isArchived(r));
}

/** 批次中已归档的条数（retroactive 记录不计入归档） */
export function countArchived(records) {
  return (Array.isArray(records) ? records : []).filter((r) => isArchived(r)).length;
}

/**
 * 保留两位小数（四舍五入，含负数：−1.665 → −1.67）
 * 用「先取绝对值再按符号还原」避免 JS Math.round 对负数 .5 向上取整的偏差。
 */
export function round2(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100;
}

/** 是否占位串 */
export function isPlaceholder(value) {
  if (value === null || value === undefined) return true;
  return PLACEHOLDERS.includes(String(value).trim());
}

/** 占位串转 null，否则 trim。返回 null 时调用方决定状态枚举 */
export function normalizeText(value) {
  if (isPlaceholder(value)) return null;
  return String(value).trim();
}

/** 股票代码永远当字符串处理，保留前导零（000823），兼容表格软件导出的 823.0 */
export function toCode(value) {
  if (value === null || value === undefined) return '';
  let s = String(value).trim();
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  return s.replace(/\D/g, '');
}

/** 数值解析：占位串/非法值 → null */
export function toNumber(value) {
  if (isPlaceholder(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = String(value).trim().replace(/[,，%+\s]/g, '');
  if (cleaned === '') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** 日期规范化：'YYYY-MM-DD'；非法返回 null */
export function normalizeDate(value) {
  if (isPlaceholder(value)) return null;
  const s = String(value).trim().slice(0, 10).replace(/\//g, '-');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** HH:mm 规范化 */
export function normalizeTime(value) {
  if (isPlaceholder(value)) return null;
  const s = String(value).trim().slice(0, 5);
  return /^\d{2}:\d{2}$/.test(s) ? s : null;
}

/**
 * 漂移派生：drift = change_pct − entry_change_pct
 * CSV 场景只有 当日涨跌% 与 盘中收盘漂移pct，由二者反推 entry_change_pct 一次并落库，
 * 之后 drift 始终由公式重算，绝不信任 CSV 里手写的漂移值。
 */
export function deriveDrift(changePct, entryChangePct, importedDrift = null) {
  const change = toNumber(changePct);
  let entry = toNumber(entryChangePct);
  if (entry === null && change !== null && importedDrift !== null && importedDrift !== undefined) {
    const d = toNumber(importedDrift);
    if (d !== null) entry = round2(change - d);
  }
  const drift = change !== null && entry !== null ? round2(change - entry) : null;
  return { change_pct: change, entry_change_pct: entry, drift_pct: drift };
}

/**
 * T+N 收益派生：基准 = 入选价 pick_price（不是收盘价！）
 */
export function deriveTnReturn(tnClose, pickPrice) {
  const close = toNumber(tnClose);
  const base = toNumber(pickPrice);
  if (close === null || base === null || base === 0) return null;
  return round2(((close - base) / base) * 100);
}

/** 执行偏差：有实际价与计划价才算，否则 null */
export function deriveExecDeviation(actualPrice, planPrice) {
  const actual = toNumber(actualPrice);
  const plan = toNumber(planPrice);
  if (actual === null || plan === null) return null;
  return round2(actual - plan);
}

/** 值 + 占位串 → { value:null, status:'pending' } 或 { value, status:'filled' } */
export function valueWithStatus(value, { missingStatus = STATUS.PENDING } = {}) {
  const v = normalizeText(value);
  return v === null ? { value: null, status: missingStatus } : { value: v, status: STATUS.FILLED };
}

/**
 * 归一化一条 selection（主观+客观同表）。
 * @param {object} raw 输入对象（支持 seed JSON 的 credibility / return_pct 别名）
 * @param {object} existing 已存在的同键记录（用于幂等 upsert 保留 created_at）
 * @returns {object} 落库对象，含只读派生字段
 */
export function deriveSelection(raw = {}, existing = null) {
  const code = toCode(raw.code);
  const pick_date = normalizeDate(raw.pick_date);
  if (!code) throw new TypeError('code 必填且必须是股票代码字符串');
  if (!pick_date) throw new TypeError('pick_date 必填，格式 YYYY-MM-DD');

  const { change_pct, entry_change_pct, drift_pct } = deriveDrift(
    raw.change_pct,
    raw.entry_change_pct,
    raw.drift_pct,
  );
  const pick_price = toNumber(raw.pick_price);
  const close_price = toNumber(raw.close_price);

  const reason = valueWithStatus(raw.reason);
  const sector = valueWithStatus(raw.sector);
  const confidenceRaw = raw.confidence !== undefined ? raw.confidence : raw.credibility;
  const confidence = valueWithStatus(confidenceRaw, { missingStatus: 'pending' });
  const plan_buy = valueWithStatus(raw.plan_buy, { missingStatus: STATUS.MISSING });
  const plan_sell = valueWithStatus(raw.plan_sell, { missingStatus: STATUS.MISSING });
  const actual_execution = valueWithStatus(raw.actual_execution);

  const signal_tags = Array.isArray(raw.signal_tags)
    ? raw.signal_tags.filter((t) => normalizeText(t) !== null).map((t) => String(t).trim())
    : [];

  const actual_price = toNumber(raw.actual_price);
  const plan_price = toNumber(raw.plan_price !== undefined ? raw.plan_price : (plan_sell.value ?? plan_buy.value));
  const now = new Date().toISOString();

  const isRetroactive = Boolean(raw.is_retroactive);
  const reasonStatus = isRetroactive ? 'retroactive' : reason.status;

  return {
    // === 主键 / 元数据 ===
    id: `${USER_SENTINEL}_${code}_${pick_date}`,
    user_id: USER_SENTINEL,
    code,
    pick_date,
    created_at: existing?.created_at || normalizeText(raw.created_at) || now,
    updated_at: now,
    sync_status: USER_SENTINEL,
    // === 客观字段 ===
    name: normalizeText(raw.name) || '',
    pick_time: normalizeTime(raw.pick_time),
    pick_price,
    close_price,
    change_pct,
    entry_change_pct,
    drift_pct, // 只读派生
    main_net_wan: toNumber(raw.main_net_wan),
    turnover_pct: toNumber(raw.turnover_pct),
    volume_ratio: toNumber(raw.volume_ratio),
    // === 主观字段 ===
    signal_tags,
    signal_status: signal_tags.length ? STATUS.FILLED : raw.signal_status || STATUS.PENDING,
    sector: sector.value,
    sector_status: sector.status,
    confidence: confidence.value,
    confidence_status: confidence.status,
    credibility: confidence.value, // seed JSON 兼容别名
    credibility_status: confidence.status,
    reason: reason.value,
    reason_status: reasonStatus,
    reason_recorded_at: reason.value ? (normalizeText(raw.reason_recorded_at) || now) : null,
    is_retroactive: isRetroactive,
    plan_buy: plan_buy.value,
    plan_buy_status: plan_buy.status,
    plan_sell: plan_sell.value,
    plan_sell_status: plan_sell.status,
    actual_execution: actual_execution.value,
    execution_status: actual_execution.status,
    actual_price,
    plan_price,
    exec_deviation: deriveExecDeviation(actual_price, plan_price), // 只读派生
  };
}

/**
 * 归一化一条 forward_performance 子记录，键 = (code, pick_date, tn)
 */
export function deriveForwardPerformance(raw = {}, pickPriceFromSelection = null, existing = null) {
  const code = toCode(raw.code);
  const pick_date = normalizeDate(raw.pick_date);
  const tn = Number(raw.tn);
  if (!code || !pick_date || tn !== TN) {
    throw new TypeError('forward_performance 需要 code / pick_date / tn=5（超短线只跟踪 T+5）');
  }
  const pick_price = toNumber(pickPriceFromSelection !== null && pickPriceFromSelection !== undefined
    ? pickPriceFromSelection
    : raw.pick_price);
  const tn_close = toNumber(raw.tn_close !== undefined ? raw.tn_close : raw.close_price);
  const tn_return = deriveTnReturn(tn_close, pick_price);
  const now = new Date().toISOString();
  const status = tn_close === null ? (raw.status || STATUS.NOT_DUE) : STATUS.FILLED;
  // 保留导入时的原始占位串，便于 exportCSV 逐字节还原原表（'待填' 与 空串 是两种写法）
  const rawClose = raw.tn_close !== undefined && raw.tn_close !== null ? String(raw.tn_close).trim() : null;
  return {
    id: `${USER_SENTINEL}_${code}_${pick_date}_${tn}`,
    user_id: USER_SENTINEL,
    code,
    pick_date,
    tn,
    target_date: normalizeDate(raw.target_date),
    quote_date: normalizeDate(raw.quote_date),
    tn_close,
    tn_return, // 只读派生，基准 pick_price
    return_pct: tn_return, // seed JSON 兼容别名
    raw_close: tn_close === null ? rawClose : null,
    status,
    is_retroactive: Boolean(raw.is_retroactive),
    created_at: existing?.created_at || normalizeText(raw.created_at) || now,
    updated_at: now,
    sync_status: USER_SENTINEL,
  };
}

/**
 * 19 列表头，严格对齐 tracking/选股跟踪.csv（含 BOM 由 exportCSV 添加）。
 * T+1/T+3 四列为历史列：保留用于旧表兼容读取与逐字节往返，新的导入/导出不再为其生成数据。
 */
export const CSV_HEADERS = Object.freeze([
  '日期', '代码', '名称', '入选价', '入选时点', '收盘价', '当日涨跌%', '盘中收盘漂移pct',
  '主力净流入万', 'T+1收盘', 'T+1收益%', 'T+3收盘', 'T+3收益%', 'T+5收盘', 'T+5收益%',
  '选股理由', '计划买点', '计划卖点', '实际执行',
]);

/** 数字保留两位小数用于 CSV 输出；null → 占位串 */
export function csvNumber(value, placeholder = '') {
  const n = toNumber(value);
  return n === null ? placeholder : n.toFixed(2);
}

/** 占位串回填：值存在就输出，否则输出原占位串 */
export function csvText(value, placeholder) {
  const v = normalizeText(value);
  return v === null ? placeholder : v;
}

/** 解析 CSV 文本（支持 BOM、引号包裹、逗号转义、CRLF/LF） */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}
