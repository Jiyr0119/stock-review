/**
 * sync.js — 中央数据文件（app/data/picks.json）→ 浏览器本地库 同步引擎（契约 v2）
 *
 * 背景：用户每天把选股截图发给 Agent，Agent 读图后更新 data/picks.json（含 revision）。
 * 应用启动 / 切回前台时拉取该文件合并进本地库；不上传任何用户数据。
 *
 * 合并口径：
 *  - 主观字段（signal_tags/sector/credibility/reason/plan_buy/plan_sell）：只补空，绝不覆盖用户手填值
 *  - 客观字段（daily_quotes 当日行情、forward_performance T+N）：中央文件权威，有差异才覆盖
 *  - 绝不编造：T+N 未到期 / 待补充 / tn_close 为空一律跳过，不产生收益
 *  - 幂等：同一份文件重复同步第二次零变更；拉取失败只返回失败对象，绝不抛异常
 *  - 旧版 v1（无 schema_version / revision）按 revision=0 兼容
 */

import { isPlaceholder, normalizeDate, normalizeText, toNumber, TN } from './model/derive.js';

const PICKS_URL = './data/picks.json';

/** 同步元信息在 storage 里的 key（header 徽章 / 调试用） */
export const SYNC_META_KEY = 'sr.sync.meta';

/** 主观字段：只做「本地为空则补」 */
const FILLABLE = ['signal_tags', 'sector', 'credibility', 'reason', 'plan_buy', 'plan_sell'];

/** 客观行情数值字段白名单（与 LocalAdapter.upsertDailyQuotes 的字段白名单保持一致） */
const QUOTE_NUMERIC_FIELDS = ['close_price', 'change_pct', 'entry_change_pct', 'main_net_wan', 'turnover_pct', 'volume_ratio'];
const QUOTE_FIELDS = ['quote_date', ...QUOTE_NUMERIC_FIELDS];

/** 超短线只跟踪 T+5：只回填 tn=5；推送中的 T+1/T+3 视为历史字段直接跳过（不生成、不统计） */
const TN_VALUES = new Set([TN]);
/** 这些状态表示「行情未到」，即便混入了 tn_close 也绝不采信 */
const TN_PENDING_STATUS = new Set(['pending', '待补充', 'not_due']);

/** 浮点比较容差：避免 68.5 与 68.5000000001 之间来回覆盖 */
const NUM_EPS = 1e-9;

// ---------------------------------------------------------------------------
// 纯函数工具
// ---------------------------------------------------------------------------

function numEq(a, b) {
  const x = toNumber(a);
  const y = toNumber(b);
  if (x === null || y === null) return x === null && y === null;
  return Math.abs(x - y) <= NUM_EPS;
}

/** 本地 / 推送值是否算「空」：null、空数组、占位串（'待补充'/'未设'…） */
function isBlank(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isPlaceholder(value);
}

/** 严格 YYYY-MM-DD（含真实日历校验，排除 2026-02-30） */
function isDateString(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * 代码规范化：字符串必须恰为 6 位数字（保留前导零）；上游给数字则左补零。
 * 7 位以上、小数、非数字一律判非法返回 null。
 */
function normalizeCode(raw) {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) return null;
    const s = String(raw);
    return s.length <= 6 ? s.padStart(6, '0') : null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    return /^\d{6}$/.test(s) ? s : null;
  }
  return null;
}

/** 有限正数（接受数字或纯数字字符串；0/负数/占位串/非数字 → null） */
function toPositiveNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

/** 逐条校验记录；非法返回 null（调用方 skipped++ 并继续处理其他记录） */
function validateRecord(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const code = normalizeCode(rec.code);
  const pickDate = isDateString(rec.pick_date) ? rec.pick_date.trim() : null;
  const pickPrice = toPositiveNumber(rec.pick_price);
  if (!code || !pickDate || pickPrice === null) return null;
  return { code, pick_date: pickDate, pick_price: pickPrice };
}

function sanitizeTags(value) {
  if (!Array.isArray(value)) return [];
  return value.map((t) => normalizeText(t)).filter((t) => t !== null);
}

/** 主观字段的推送值归一化；空值返回 undefined 表示「无可补内容」 */
function incomingFillValue(field, value) {
  if (field === 'signal_tags') {
    const tags = sanitizeTags(value);
    return tags.length ? tags : undefined;
  }
  const text = normalizeText(value);
  return text === null ? undefined : text;
}

/** 新记录只写 picks 自己的字段；daily_quotes / forward_performance 走各自的权威通道 */
function buildNewPick(rec, base) {
  return {
    code: base.code,
    pick_date: base.pick_date,
    pick_time: rec.pick_time ?? null,
    pick_price: base.pick_price,
    name: rec.name ?? '',
    signal_tags: sanitizeTags(rec.signal_tags),
    sector: normalizeText(rec.sector),
    credibility: normalizeText(rec.credibility !== undefined ? rec.credibility : rec.confidence),
    reason: normalizeText(rec.reason),
    plan_buy: normalizeText(rec.plan_buy),
    plan_sell: normalizeText(rec.plan_sell),
  };
}

/**
 * listTracks 返回的行带了 forward_performance 子对象（派生结构），不能原样写回 selections。
 * plan_price / exec_deviation / drift_pct 交给适配器按补全后的值重算，避免旧派生值锁死结果。
 */
function toPickPayload(row) {
  const { forward_performance: _fp, ...rest } = row;
  delete rest.exec_deviation;
  delete rest.plan_price;
  return rest;
}

/**
 * 归一化推送的 daily_quotes：必须含合法 quote_date；数值字段非法/缺失时按「未提供」跳过，
 * 绝不用一个坏值把本地已有的权威行情抹成 null。
 */
function normalizeIncomingQuotes(raw, base) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const quoteDate = isDateString(raw.quote_date) ? raw.quote_date.trim() : null;
  if (!quoteDate) return null;
  const payload = { quote_date: quoteDate, code: base.code, pick_date: base.pick_date };
  for (const f of QUOTE_NUMERIC_FIELDS) {
    if (raw[f] === undefined || raw[f] === null) continue;
    const n = toNumber(raw[f]);
    if (n !== null && Number.isFinite(n)) payload[f] = n;
  }
  return payload;
}

function quoteDiffer(local, incoming) {
  for (const f of QUOTE_FIELDS) {
    if (incoming[f] === undefined) continue;
    if (f === 'quote_date') {
      if (normalizeDate(local[f]) !== normalizeDate(incoming[f])) return true;
    } else if (!numEq(local[f], incoming[f])) {
      return true;
    }
  }
  return false;
}

/** listTracks 的 forward_performance 以数字 tn 为键，兼容字符串键 / 'T+1' 写法 */
function localTn(row, tn) {
  const fp = row?.forward_performance;
  if (!fp || typeof fp !== 'object') return null;
  return fp[tn] || fp[String(tn)] || fp[`T+${tn}`] || null;
}

/**
 * 归一化推送的一条 forward_performance。
 * 待补充 / pending / tn_close 为空或非正 / quote_date 非法 → 返回 null（跳过，绝不编造）。
 */
function normalizeIncomingTn(item, base) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const tn = Number(item.tn);
  if (!Number.isInteger(tn) || !TN_VALUES.has(tn)) return null;
  const status = typeof item.status === 'string' ? item.status.trim() : '';
  if (TN_PENDING_STATUS.has(status)) return null;
  const tnClose = toPositiveNumber(item.tn_close);
  if (tnClose === null) return null;
  const quoteDate = isDateString(item.quote_date) ? item.quote_date.trim() : null;
  if (!quoteDate) return null;
  return { code: base.code, pick_date: base.pick_date, tn, tn_close: tnClose, quote_date: quoteDate };
}

function tnDiffer(localRow, incoming) {
  if (!localRow) return true;
  if (!numEq(localRow.tn_close, incoming.tn_close)) return true;
  if (normalizeDate(localRow.quote_date) !== incoming.quote_date) return true;
  // 本地已有等值收盘但状态不是 filled（异常残留）时也修正一次，之后即收敛
  if (localRow.status !== 'filled') return true;
  return false;
}

/** 解析同步元信息；未写入 / 损坏 / storage 不可用一律返回 null */
export function readSyncMeta(storage) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(SYNC_META_KEY);
    if (raw === null || raw === undefined || raw === '') return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_err) {
    return null;
  }
}

/** 写同步元信息：只是辅助信息，隐私模式 / 配额异常一律吞掉 */
function writeSyncMeta(storage, meta) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  } catch (_err) {
    // 忽略：元信息写失败不影响已落库的数据
  }
}

function failResult(message) {
  return {
    fetched: false,
    added: 0,
    filled: 0,
    quotesApplied: 0,
    tnApplied: 0,
    skipped: 0,
    revision: null,
    updated_at: null,
    changed: false,
    message,
  };
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

/**
 * 拉取并合并中央数据文件。
 * @param {import('./repository/DataRepository.js').DataRepository} repo
 * @param {{url?:string, storage?:Storage|null, fetchImpl?:Function, fetchData?:Function, force?:boolean}} [options]
 * @returns {Promise<{fetched:boolean, added:number, filled:number, quotesApplied:number, tnApplied:number,
 *   skipped:number, revision:number|null, updated_at:string|null, changed:boolean, message:string}>}
 */
export async function syncPicks(repo, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const url = typeof opts.url === 'string' && opts.url ? opts.url : PICKS_URL;
  const storage = opts.storage !== undefined
    ? opts.storage
    : (typeof localStorage !== 'undefined' ? localStorage : null);
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  const force = Boolean(opts.force);

  // 拉取阶段的任何失败都收敛成失败对象，不抛异常：拉取失败 ≠ 本地数据不可用
  let data;
  if (typeof opts.fetchData === 'function') {
    // 云数据源：由调用方注入，返回已解析的数据对象（null 表示失败）。合并口径保持不变。
    try {
      data = await opts.fetchData();
    } catch (err) {
      return failResult(`拉取失败：${err?.message || err}`);
    }
  } else {
    // 原有中央文件拉取路径：默认地址 + no-store，逻辑完全不变
    if (typeof fetchImpl !== 'function') return failResult('拉取失败：当前环境不支持 fetch');
    try {
      const resp = await fetchImpl(url, { cache: 'no-store' });
      if (!resp || !resp.ok) return failResult(`拉取失败：HTTP ${resp?.status ?? '无响应'}`);
      data = await resp.json();
    } catch (err) {
      return failResult(`拉取失败：${err?.message || err}`);
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return failResult('拉取失败：数据格式非法（应为 JSON 对象）');
  }

  // v1 兼容：无 revision 按 0 处理
  const revisionRaw = Number(data.revision);
  const revision = Number.isFinite(revisionRaw) && revisionRaw >= 0 ? Math.floor(revisionRaw) : 0;
  const updatedAt = typeof data.updated_at === 'string' && data.updated_at.trim() ? data.updated_at.trim() : null;
  const incoming = Array.isArray(data.records) ? data.records : [];

  const existing = await repo.listTracks();
  const byKey = new Map(existing.map((r) => [`${r.code}|${r.pick_date}`, r]));

  let added = 0;
  let filled = 0;
  let quotesApplied = 0;
  let tnApplied = 0;
  let skipped = 0;

  for (const rec of incoming) {
    const base = validateRecord(rec);
    if (!base) {
      skipped += 1;
      continue;
    }
    const key = `${base.code}|${base.pick_date}`;
    let old = byKey.get(key) || null;

    if (!old) {
      // 新记录：只写 picks 字段，T+N 默认子记录由适配器自动生成
      const created = await repo.createPick(buildNewPick(rec, base));
      added += 1;
      // 后续行情 / T+N 以「刚创建的空行情基线」做比较，保证首同步就带上文件里的权威客观数据
      old = {
        ...(created && typeof created === 'object' ? created : buildNewPick(rec, base)),
        forward_performance: {},
      };
      byKey.set(key, old);
    } else {
      // 已存在：主观字段只补空，绝不覆盖用户手填值
      const patch = {};
      for (const f of FILLABLE) {
        if (!isBlank(old[f])) continue;
        const v = incomingFillValue(f, rec[f]);
        if (v !== undefined) patch[f] = v;
      }
      if (Object.keys(patch).length) {
        const payload = toPickPayload(old);
        Object.assign(payload, patch);
        // deriveSelection 中 confidence 优先于 credibility，而旧行两者都有键：补 credibility 时必须同步改 confidence
        if ('credibility' in patch) payload.confidence = patch.credibility;
        const saved = await repo.createPick(payload);
        filled += 1;
        const fp = old.forward_performance;
        old = { ...old, ...patch, ...(saved && typeof saved === 'object' ? saved : {}), forward_performance: fp };
        byKey.set(key, old);
      }
    }

    // 客观当日行情：权威覆盖，只在有差异或 force 时写，保证重复同步零变更
    const quotePayload = normalizeIncomingQuotes(rec.daily_quotes, base);
    if (quotePayload && (force || quoteDiffer(old, quotePayload))) {
      const res = await repo.upsertDailyQuotes(quotePayload);
      // 适配器按 (code, pick_date) 定位记录；若返回 updated=0 说明没落到本地（见风险说明），不得谎报已应用
      if (res && typeof res.updated === 'number' && res.updated === 0) {
        console.warn(`[sync] 行情未写入本地（quote_date 与 pick_date 可能不一致）：${key}`);
      } else {
        quotesApplied += 1;
        for (const f of QUOTE_FIELDS) if (quotePayload[f] !== undefined) old[f] = quotePayload[f];
      }
    }

    // T+N 到期收盘：权威覆盖；不合法 / 未到期 / 待补充一律跳过，绝不编造
    if (Array.isArray(rec.forward_performance)) {
      for (const item of rec.forward_performance) {
        const tnPayload = normalizeIncomingTn(item, base);
        if (!tnPayload) continue;
        const localRow = localTn(old, tnPayload.tn);
        if (!force && !tnDiffer(localRow, tnPayload)) continue;
        try {
          const saved = await repo.backfillTN({ ...tnPayload, status: 'filled' });
          tnApplied += 1;
          if (!old.forward_performance || typeof old.forward_performance !== 'object') old.forward_performance = {};
          old.forward_performance[tnPayload.tn] = (saved && typeof saved === 'object')
            ? saved
            : { ...(localRow || {}), ...tnPayload, status: 'filled' };
        } catch (err) {
          // 单条回填失败只告警，不影响同条记录的其他 T+N 与其他记录
          console.warn(`[sync] T+${tnPayload.tn} 回填失败已跳过（${key}）：${err?.message || err}`);
        }
      }
    }
  }

  const changed = added + filled + quotesApplied + tnApplied > 0;
  const skippedNote = skipped > 0 ? `、跳过 ${skipped} 条非法记录` : '';
  const result = {
    fetched: true,
    added,
    filled,
    quotesApplied,
    tnApplied,
    skipped,
    revision,
    updated_at: updatedAt,
    changed,
    message: `同步完成：新增 ${added} 条、补全 ${filled} 条、行情 ${quotesApplied} 条、T+N ${tnApplied} 条${skippedNote}`,
  };

  writeSyncMeta(storage, {
    revision,
    updated_at: updatedAt,
    synced_at: new Date().toISOString(),
    added,
    filled,
    quotesApplied,
    tnApplied,
  });

  // 广播同步结果：录入页「拉取今日推送」等手动同步路径也能立即刷新 header 徽章。
  // 仅在浏览器环境派发；监听方（main.js）负责渲染，派发失败不影响同步本身。
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent('sr:sync', { detail: result }));
    } catch (_) { /* 忽略：事件通知属增强能力 */ }
  }

  return result;
}

export default syncPicks;
