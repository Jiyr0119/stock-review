/**
 * trading-calendar.js — A 股交易日推算（阶段A 纯本地计算）
 *
 * 日期统一使用 'YYYY-MM-DD' 字符串，内部运算全部走 UTC，
 * 避免本地时区导致跨日偏移。节假日由外部数组注入（年度刷新，不重排已有日期）。
 * 口径出处：应用规划-蜂群方案.md 第四节「trading_calendar 表」
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 把 'YYYY-MM-DD' 解析成 UTC 零点 Date，格式非法时抛错 */
export function parseDate(date) {
  const s = String(date ?? '').trim().slice(0, 10).replace(/\//g, '-');
  const m = DATE_RE.exec(s);
  if (!m) throw new TypeError(`非法日期格式：${date}，应为 YYYY-MM-DD`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new TypeError(`非法日期：${date}`);
  }
  return dt;
}

/** Date → 'YYYY-MM-DD'（UTC） */
export function formatDate(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toHolidaySet(holidays) {
  const list = Array.isArray(holidays) ? holidays : [];
  return new Set(list.map((h) => String(h).trim().slice(0, 10)));
}

function isWeekend(dt) {
  const day = dt.getUTCDay();
  return day === 0 || day === 6;
}

/** 判断某天是否为交易日（跳过周末 + 节假日） */
export function isTradingDay(date, holidays = []) {
  const dt = parseDate(date);
  return !isWeekend(dt) && !toHolidaySet(holidays).has(formatDate(dt));
}

/**
 * 从 date 出发向后推 n 个交易日（不含起始日本身）。
 * n=0 原样返回；n 必须是非负整数。
 */
export function addTradingDays(date, n, holidays = []) {
  const start = parseDate(date);
  const steps = Math.trunc(Number(n) || 0);
  if (steps < 0) throw new RangeError('n 不能为负数');
  const hs = toHolidaySet(holidays);
  let cursor = new Date(start.getTime());
  let remaining = steps;
  while (remaining > 0) {
    cursor = new Date(cursor.getTime() + DAY_MS);
    if (isWeekend(cursor)) continue;
    if (hs.has(formatDate(cursor))) continue;
    remaining -= 1;
  }
  return formatDate(cursor);
}

/**
 * 取 pickDate 之后第 N 个交易日的日期（T+N 到期日）。
 * T+1 = 下一个交易日，故直接委托 addTradingDays。
 */
export function getTargetDate(pickDate, n, holidays = []) {
  return addTradingDays(pickDate, n, holidays);
}

/** 统计起止日期之间的交易日数量（含首尾交易日） */
export function countTradingDays(startDate, endDate, holidays = []) {
  const start = parseDate(startDate);
  const end = parseDate(endDate);
  if (end.getTime() < start.getTime()) return 0;
  const hs = toHolidaySet(holidays);
  let cursor = new Date(start.getTime());
  let count = 0;
  while (cursor.getTime() <= end.getTime()) {
    if (!isWeekend(cursor) && !hs.has(formatDate(cursor))) count += 1;
    cursor = new Date(cursor.getTime() + DAY_MS);
  }
  return count;
}

/** 生成某年所有交易日（便于 getTradingCalendar(year) 返回） */
export function listTradingDays(year, holidays = []) {
  const y = Number(year);
  if (!Number.isInteger(y)) throw new TypeError('year 必须是整数');
  const start = `${y}-01-01`;
  const end = `${y}-12-31`;
  const hs = toHolidaySet(holidays);
  const out = [];
  let cursor = parseDate(start);
  const last = parseDate(end);
  while (cursor.getTime() <= last.getTime()) {
    if (!isWeekend(cursor) && !hs.has(formatDate(cursor))) out.push(formatDate(cursor));
    cursor = new Date(cursor.getTime() + DAY_MS);
  }
  return out;
}
