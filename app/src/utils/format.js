/**
 * format.js — 展示层格式化工具（纯函数，不参与任何派生计算）
 *
 * 约定：派生字段（drift_pct / tn_return / exec_deviation）只从 repository/model 读取，
 * 本模块仅负责「已有数值 → 字符串」的展示转换，以及状态枚举 → 中文徽章。
 */

/** 统一的空值占位文案 */
export const PLACEHOLDER_TEXT = '待补充';

/** 状态 → { label, cls }。兼容数据层 STATUS（filled/pending/not_due/missing）与中文占位串。 */
const STATUS_MAP = Object.freeze({
  filled: { label: '已回填', cls: 'badge--filled' },
  '已回填': { label: '已回填', cls: 'badge--filled' },
  pending: { label: '待回填', cls: 'badge--pending' },
  '待回填': { label: '待回填', cls: 'badge--pending' },
  '待填': { label: '待回填', cls: 'badge--pending' },
  due: { label: '未到期', cls: 'badge--due' },
  not_due: { label: '未到期', cls: 'badge--due' },
  '未到期': { label: '未到期', cls: 'badge--due' },
  missing: { label: '待补充', cls: 'badge--missing' },
  na: { label: '待补充', cls: 'badge--missing' },
  '待补充': { label: '待补充', cls: 'badge--missing' },
  '未设': { label: '待补充', cls: 'badge--missing' },
  retroactive: { label: '待补充', cls: 'badge--missing' },
});

function statusInfo(status) {
  if (status === null || status === undefined || status === '') return STATUS_MAP.na;
  return STATUS_MAP[status] || STATUS_MAP.na;
}

/** 状态 → 中文文案 */
export function statusLabel(status) {
  return statusInfo(status).label;
}

/** 状态 → 徽章 HTML（四态：未到期/待回填/已回填/待补充） */
export function statusBadge(status) {
  const { label, cls } = statusInfo(status);
  return `<span class="badge ${cls}"><span class="badge-dot"></span>${label}</span>`;
}

/** 四舍五入（round-half-up）：先取绝对值再舍入，规避 toFixed 的浮点尾差 / 银行家舍入 */
export function roundHalfUp(value, digits = 2) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  // 先取绝对值再按 derive.js round2 口径舍入（先加 EPSILON 再乘），保证负号对称半进位
  const rounded = Math.round((Math.abs(n) + Number.EPSILON) * factor) / factor;
  return n < 0 ? -rounded : rounded;
}

/** 价格：两位小数；空值 → 待补充 */
export function formatPrice(value, digits = 2) {
  const rounded = roundHalfUp(value, digits);
  if (rounded === null) return PLACEHOLDER_TEXT;
  return rounded.toFixed(digits);
}

/** 百分比：两位小数、带正负号（0 不带号）；空值 → 待补充。口径与 derive.js round2 一致（先绝对值再舍入） */
export function formatPct(value, { sign = true, digits = 2 } = {}) {
  const rounded = roundHalfUp(value, digits);
  if (rounded === null) return PLACEHOLDER_TEXT;
  const body = Math.abs(rounded).toFixed(digits);
  if (!sign) return `${rounded < 0 ? '-' : ''}${body}`;
  if (rounded > 0) return `+${body}`;
  if (rounded < 0) return `-${body}`;
  return body;
}

/** 资金（单位：万元）：带符号千分位；空值 → 待补充 */
export function formatFlowWan(value) {
  if (value === null || value === undefined || value === '') return PLACEHOLDER_TEXT;
  const n = Number(value);
  if (!Number.isFinite(n)) return PLACEHOLDER_TEXT;
  const body = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${body}`;
}

/** 代码：始终当字符串处理，保留前导零；兼容 823.0 形式的脏数据 */
export function formatCode(value) {
  if (value === null || value === undefined) return PLACEHOLDER_TEXT;
  let s = String(value).trim();
  if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
  const digits = s.replace(/\D/g, '');
  return digits || s;
}

/** 数值语义色类：涨红 / 跌绿 / 平灰 */
export function signClass(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 'muted';
  return n > 0 ? 'up' : n < 0 ? 'down' : 'muted';
}

/** HTML 文本转义（本地数据也做基本防护，避免 XSS） */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 今日日期 YYYY-MM-DD（本地时区） */
export function today() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export default {
  PLACEHOLDER_TEXT,
  roundHalfUp,
  statusLabel,
  statusBadge,
  formatPrice,
  formatPct,
  formatFlowWan,
  formatCode,
  signClass,
  escapeHtml,
  today,
};
