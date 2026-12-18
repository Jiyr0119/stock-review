/**
 * stats.js — 复盘统计公式（纯函数）
 *
 * 输入记录约定：listTracks() 返回的选股对象数组，每条含
 *   { code, pick_date, change_pct, entry_change_pct, drift_pct,
 *     main_net_wan, is_retroactive, forward_performance: { 5: {...} } }
 *
 * 超短线只跟踪 T+5：所有统计函数只消费 tn=5 的 forward_performance；
 * T+1/T+3 历史字段仍可被读取（旧库兼容），但不再参与任何统计。
 * 所有函数都返回含 n（有效样本数）的结果对象；胜率/分组类必带 wins。
 * 空值 / 未到期 / retroactive / 非 T+5 一律不计入，禁止编造收益。
 *
 * 口径出处：应用规划-蜂群方案.md 第四节「三个统计公式」+ T+5 收敛口径
 */

import { round2, TN, STATUS, isArchived } from './derive.js';

function asRecords(records) {
  return Array.isArray(records) ? records : [];
}

/** 取一条记录里 T+5 的 forward_performance 子记录（兼容 seed 的 "T+5" 键；不读取 T+1/T+3） */
function fp5Of(record) {
  const fp = record && record.forward_performance;
  if (!fp || typeof fp !== 'object') return null;
  if (fp[TN] != null) return fp[TN];
  if (fp[String(TN)] != null) return fp[String(TN)];
  if (fp[`T+${TN}`] != null) return fp[`T+${TN}`];
  return null;
}

function returnOf(fp) {
  return fp.tn_return != null ? fp.tn_return : fp.return_pct;
}

/**
 * 该条记录的 T+5 收益是否可作为统计样本：
 * 记录与子记录都非 retroactive，子记录已归档（tn=5 且 filled），且收益为有限数字。
 */
function isFilled(record, fp) {
  if (!record || record.is_retroactive || record.isRetroactive) return false;
  if (!fp) return false;
  if (fp.is_retroactive || fp.isRetroactive) return false;
  if (!isArchived(record, fp)) return false;
  const r = returnOf(fp);
  return typeof r === 'number' && Number.isFinite(r);
}

/** 空样本结果（显式请求 T+1/T+3 旧周期时返回，绝不偷偷回填 T+5 数字） */
function emptyWinRate(N) {
  return { N, n: 0, wins: 0, losses: 0, win_rate: null, avg_return: null };
}

/** 兼容旧签名的周期参数：未传按 T+5；显式传非 5（如旧 T+1/T+3）返回 null 表示不再统计 */
function legacyPeriodRejected(N) {
  if (N === undefined || N === null) return false;
  return Number(N) !== TN;
}

/**
 * T+5 胜率：win_rate_5 = COUNT(tn_return>0) / COUNT(filled) × 100
 * 超短线只跟踪 T+5：显式传入旧周期（1 / 3）不再参与统计，返回 n=0 的空结果。
 * @param {Array} records
 * @param {number} [N] 未传或 5 → T+5 口径；其它值 → 空结果（T+1/T+3 不参与统计）
 * @returns {{N:number,n:number,wins:number,losses:number,win_rate:number|null,avg_return:number|null}}
 */
export function computeWinRate(records, N) {
  if (legacyPeriodRejected(N)) return emptyWinRate(Number(N));
  let wins = 0;
  let n = 0;
  let sum = 0;
  for (const record of asRecords(records)) {
    const fp = fp5Of(record);
    if (!isFilled(record, fp)) continue;
    const r = returnOf(fp);
    n += 1;
    sum += r;
    if (r > 0) wins += 1;
  }
  return {
    N: TN,
    n,
    wins,
    losses: n - wins,
    win_rate: n > 0 ? round2((wins / n) * 100) : null,
    avg_return: n > 0 ? round2(sum / n) : null,
  };
}

/**
 * 平均盘中→收盘漂移：avg_drift = AVG(change_pct − entry_change_pct)
 * drift_pct 为只读派生字段，优先直接读取；缺失时按公式重算。
 * 统一排除 is_retroactive=true。
 * @returns {{n:number,avg_drift:number|null,sum_drift:number|null}}
 */
export function computeAvgDrift(records) {
  let n = 0;
  let sum = 0;
  for (const record of asRecords(records)) {
    if (!record || record.is_retroactive || record.isRetroactive) continue;
    let d = record.drift_pct;
    if (d == null && record.change_pct != null && record.entry_change_pct != null) {
      d = round2(Number(record.change_pct) - Number(record.entry_change_pct));
    }
    if (typeof d !== 'number' || !Number.isFinite(d)) continue;
    n += 1;
    sum += d;
  }
  return {
    n,
    avg_drift: n > 0 ? round2(sum / n) : null,
    sum_drift: n > 0 ? round2(sum) : null,
  };
}

function newGroup() {
  return { n: 0, wins: 0, sum_return: 0 };
}

/**
 * 资金流向分组对比：按 main_net_wan 正负分组，比 T+5 胜率与平均收益。
 * 【重要】每组必须同时返回样本数 n（本批 n=2 vs 8，不可下结论）。
 * N 参数仅为兼容旧调用签名保留，口径固定 T+5。
 * @param {Array} records
 * @param {number} [_N] 兼容参数，忽略
 * @returns {{N:number,inflow:object,outflow:object,flat:object,note:string}}
 */
export function computeFlowGroupCompare(records, _N) {
  const rejected = legacyPeriodRejected(_N);
  const nTarget = rejected ? Number(_N) : TN;
  const groups = { inflow: newGroup(), outflow: newGroup(), flat: newGroup() };
  for (const record of asRecords(records)) {
    if (rejected) break;
    const net = record && record.main_net_wan;
    if (typeof net !== 'number' || !Number.isFinite(net)) continue;
    const key = net > 0 ? 'inflow' : net < 0 ? 'outflow' : 'flat';
    const fp = fp5Of(record);
    if (!isFilled(record, fp)) continue;
    const r = returnOf(fp);
    groups[key].n += 1;
    groups[key].sum_return += r;
    if (r > 0) groups[key].wins += 1;
  }
  const result = { N: nTarget };
  for (const [key, g] of Object.entries(groups)) {
    result[key] = {
      n: g.n,
      wins: g.wins,
      win_rate: g.n > 0 ? round2((g.wins / g.n) * 100) : null,
      avg_return: g.n > 0 ? round2(g.sum_return / g.n) : null,
    };
  }
  result.note = '样本量 n 小时不得据此下结论；未到期/retroactive/非 T+5 不计入。';
  return result;
}

/**
 * 按选股日期的 T+5 平均收益单系列（看板用）
 * 只统计已归档（tn=5 且 filled）且非 retroactive 的记录；按 pick_date 升序。
 * @returns {Array<{pick_date:string,n:number,avg_return:number|null}>}
 */
export function computeAvgReturnByDate(records) {
  const map = new Map();
  for (const record of asRecords(records)) {
    const date = record && typeof record.pick_date === 'string' ? record.pick_date : null;
    if (!date) continue;
    if (!map.has(date)) map.set(date, { n: 0, sum: 0 });
    const fp = fp5Of(record);
    if (!isFilled(record, fp)) continue;
    const g = map.get(date);
    g.n += 1;
    g.sum += returnOf(fp);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([pick_date, g]) => ({
      pick_date,
      n: g.n,
      avg_return: g.n > 0 ? round2(g.sum / g.n) : null,
    }));
}

/**
 * 主观字段缺失计数（只读汇总，统一排除 is_retroactive=true）
 * plan_sell / plan_buy 缺失 = null 或空串；reason / sector 同理。
 * @returns {{plan_sell:number,plan_buy:number,reason:number,sector:number,total:number}}
 */
export function computeMissingCounts(records) {
  const counts = { plan_sell: 0, plan_buy: 0, reason: 0, sector: 0 };
  let total = 0;
  for (const record of asRecords(records)) {
    if (!record || record.is_retroactive || record.isRetroactive) continue;
    total += 1;
    for (const f of Object.keys(counts)) {
      const v = record[f];
      if (v === null || v === undefined || String(v).trim() === '') counts[f] += 1;
    }
  }
  return { ...counts, total };
}

const DRIFT_BUCKETS = [
  { label: '<=-3', min: -Infinity, max: -3 },
  { label: '-3~-2', min: -3, max: -2 },
  { label: '-2~-1', min: -2, max: -1 },
  { label: '-1~0', min: -1, max: 0 },
  { label: '0~1', min: 0, max: 1 },
  { label: '1~2', min: 1, max: 2 },
  { label: '>=2', min: 2, max: Infinity },
];

/**
 * 盘中→收盘漂移分布（看板图④）
 * 统一排除 is_retroactive=true。
 * @returns {{n:number,avg_drift:number|null,buckets:Array<{label,min,max,count,ratio}>}}
 */
export function computeDriftDistribution(records) {
  const buckets = DRIFT_BUCKETS.map((b) => ({ ...b, count: 0, ratio: null }));
  let n = 0;
  let sum = 0;
  for (const record of asRecords(records)) {
    if (!record || record.is_retroactive || record.isRetroactive) continue;
    let d = record.drift_pct;
    if (d == null && record.change_pct != null && record.entry_change_pct != null) {
      d = round2(Number(record.change_pct) - Number(record.entry_change_pct));
    }
    if (typeof d !== 'number' || !Number.isFinite(d)) continue;
    n += 1;
    sum += d;
    const idx = buckets.findIndex((b) => d >= b.min && d < b.max);
    buckets[idx >= 0 ? idx : buckets.length - 1].count += 1;
  }
  for (const b of buckets) b.ratio = n > 0 ? round2((b.count / n) * 100) : null;
  return { n, avg_drift: n > 0 ? round2(sum / n) : null, buckets };
}

/**
 * 各信号标签 T+5 胜率排行（看板图⑤，按 signal_tags 展开，样本量 + wins 随结果返回）
 * @returns {Array<{tag:string,n:number,wins:number,win_rate:number|null,avg_return:number|null}>}
 */
export function computeTagWinRate(records, _N) {
  if (legacyPeriodRejected(_N)) return [];
  const tagMap = new Map();
  for (const record of asRecords(records)) {
    const tags = Array.isArray(record?.signal_tags) ? record.signal_tags : [];
    for (const tag of tags) {
      if (!tagMap.has(tag)) tagMap.set(tag, []);
      tagMap.get(tag).push(record);
    }
  }
  return [...tagMap.entries()]
    .map(([tag, rows]) => {
      const wr = computeWinRate(rows, TN);
      return { tag, n: wr.n, wins: wr.wins, win_rate: wr.win_rate, avg_return: wr.avg_return };
    })
    .sort((a, b) => (b.win_rate ?? -1) - (a.win_rate ?? -1));
}

/**
 * 各板块 T+5 收益对比（看板图⑥）
 * @returns {Array<{sector:string,n:number,wins:number,win_rate:number|null,avg_return:number|null}>}
 */
export function computeSectorCompare(records, _N) {
  if (legacyPeriodRejected(_N)) return [];
  const map = new Map();
  for (const record of asRecords(records)) {
    const key = record?.sector || '未设板块';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(record);
  }
  return [...map.entries()]
    .map(([sector, rows]) => {
      const wr = computeWinRate(rows, TN);
      return { sector, n: wr.n, wins: wr.wins, win_rate: wr.win_rate, avg_return: wr.avg_return };
    })
    .sort((a, b) => (b.avg_return ?? -Infinity) - (a.avg_return ?? -Infinity));
}

/** 一次性算出 T+5 胜率（T+1/T+3 已不再统计） */
export function computeAllWinRates(records) {
  return { [TN]: computeWinRate(records, TN) };
}

/**
 * T+5 归档状态汇总：{n, archived_count, archived, pending_count}
 * 归档只读派生：仅非 retroactive 且 tn=5 filled 计入 archived_count；
 * n 为全部记录数；pending_count 只统计非 retroactive 且未归档的记录（retroactive 不算待办）。
 */
export function computeArchiveSummary(records) {
  const list = asRecords(records);
  const effective = list.filter((r) => r && !r.is_retroactive && !r.isRetroactive);
  const archivedCount = effective.filter((r) => isArchived(r)).length;
  return {
    n: list.length,
    archived_count: archivedCount,
    archived: effective.length > 0 && archivedCount === effective.length,
    pending_count: effective.length - archivedCount,
  };
}

export { STATUS };
