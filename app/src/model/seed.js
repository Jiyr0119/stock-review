/**
 * seed.js — 首日（2026-12-17）10 条种子数据
 *
 * 来源：tracking/seed-2026-12-17.json（seed 智能体生成，校验 23 项全通过）
 * 原始 CSV：tracking/选股跟踪.csv（首日 10 条，19 列）
 *
 * 字段名与 DataRepository / derive.js 一致。派生值由 deriveSelection 程序计算，
 * 不在本文件手写：drift_pct = change_pct − entry_change_pct（合计 −16.65，均值 −1.665 ≈ −1.67）。
 * 首日 5 涨 5 跌；超短线只跟踪 T+5，首日 T+5 未到期，tn_return 为 null（绝不编造）。
 * 不再生成 T+1/T+3 子记录（历史字段仅旧数据兼容读取）。
 * 代码保留前导零（"000823"）；占位串一律 null + 状态枚举。
 */

import { deriveSelection, deriveForwardPerformance, TN } from './derive.js';
import { getTargetDate } from './trading-calendar.js';

/** 原始 10 条（已核对，未手填任何派生值） */
const RAW_SEED = [
  {"code":"603119","pick_date":"2026-12-17","pick_time":"10:06","pick_price":69.29,"name":"浙江荣泰","close_price":67.55,"change_pct":1.24,"entry_change_pct":3.85,"main_net_wan":2520,"turnover_pct":7.04,"volume_ratio":1.09,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"603991","pick_date":"2026-12-17","pick_time":"10:06","pick_price":133.01,"name":"领先股份","close_price":129.74,"change_pct":-3.54,"entry_change_pct":-1.11,"main_net_wan":-5596,"turnover_pct":2.22,"volume_ratio":0.58,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"603738","pick_date":"2026-12-17","pick_time":"10:06","pick_price":23.76,"name":"泰晶科技","close_price":23.68,"change_pct":1.41,"entry_change_pct":1.76,"main_net_wan":-1640,"turnover_pct":5.51,"volume_ratio":1,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"002980","pick_date":"2026-12-17","pick_time":"10:06","pick_price":67.88,"name":"华盛昌","close_price":67.56,"change_pct":0.91,"entry_change_pct":1.39,"main_net_wan":3408,"turnover_pct":6.37,"volume_ratio":0.69,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"603803","pick_date":"2026-12-17","pick_time":"10:06","pick_price":9.13,"name":"瑞斯康达","close_price":9.03,"change_pct":0.11,"entry_change_pct":1.22,"main_net_wan":-12,"turnover_pct":8.93,"volume_ratio":1.06,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"002048","pick_date":"2026-12-17","pick_time":"10:06","pick_price":21.03,"name":"宁波华翔","close_price":20.54,"change_pct":-0.48,"entry_change_pct":1.89,"main_net_wan":-10668,"turnover_pct":7.88,"volume_ratio":1.42,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"002213","pick_date":"2026-12-17","pick_time":"10:06","pick_price":20.99,"name":"大为股份","close_price":20.81,"change_pct":-2.02,"entry_change_pct":-1.18,"main_net_wan":-3166,"turnover_pct":10.1,"volume_ratio":1.49,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"603920","pick_date":"2026-12-17","pick_time":"10:06","pick_price":39.72,"name":"世运电路","close_price":38.64,"change_pct":-0.67,"entry_change_pct":2.11,"main_net_wan":-9475,"turnover_pct":3.62,"volume_ratio":1.14,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"000823","pick_date":"2026-12-17","pick_time":"10:06","pick_price":21.35,"name":"超声电子","close_price":20.87,"change_pct":0.34,"entry_change_pct":2.64,"main_net_wan":-19192,"turnover_pct":20.62,"volume_ratio":1.32,"signal_tags":["截图短线精灵：10:04 大笔卖出 2137 手"],"credibility":"低（单一盘口信号）","reason":"截图短线精灵10:04大笔卖出2137手","plan_buy":null,"plan_sell":null,"actual_execution":null},
  {"code":"603083","pick_date":"2026-12-17","pick_time":"10:06","pick_price":106.82,"name":"剑桥科技","close_price":105.35,"change_pct":-0.89,"entry_change_pct":0.49,"main_net_wan":-4849,"turnover_pct":10.4,"volume_ratio":1.25,"signal_tags":[],"credibility":null,"reason":null,"plan_buy":null,"plan_sell":null,"actual_execution":null},
];

/** 10 条 selection（派生字段由 deriveSelection 计算，只读） */
export const SEED_SELECTIONS = RAW_SEED.map((row) => deriveSelection(row, null));

/** 每条 selection 对应唯一 1 条 forward_performance（T+5 未到期，收益为 null） */
export const SEED_FORWARD = SEED_SELECTIONS.flatMap((pick) =>
  [TN].map((tn) =>
    deriveForwardPerformance(
      {
        code: pick.code,
        pick_date: pick.pick_date,
        tn,
        target_date: getTargetDate(pick.pick_date, tn),
        tn_close: null,
        status: 'not_due',
      },
      pick.pick_price,
      null,
    ),
  ),
);

/** 首日校验摘要（供看板/测试断言） */
export const SEED_STATS = Object.freeze({
  date: '2026-12-17',
  count: 10,
  up_count: 5,
  down_count: 5,
  drift_sum: -16.65,
  avg_drift_exact: -1.665,
  avg_drift_rounded: -1.67,
  tn: TN,
  tn_filled: 0,
});

/** 便捷：直接拿到带 forward_performance 子记录的 listTracks 形状 */
export const SEED_TRACKS = SEED_SELECTIONS.map((s) => ({
  ...s,
  forward_performance: Object.fromEntries(
    SEED_FORWARD.filter((t) => t.code === s.code && t.pick_date === s.pick_date).map((t) => [t.tn, t]),
  ),
}));

export default SEED_SELECTIONS;
