/**
 * LocalAdapter.js — 阶段A 数据适配器（localStorage + IndexedDB）
 *
 * 所有派生字段（drift_pct / tn_return / exec_deviation）由 model/derive.js 计算，
 * 本适配器保证「写入时计算、结果只读」；统计由 model/stats.js 聚合，结果必带 n。
 *
 * 幂等键：
 *   pick              = (user_id='local', code, pick_date)
 *   forward_performance = (user_id='local', code, pick_date, tn)
 *   daily_review      = (user_id='local', pick_date)
 *
 * 导入口径：ON CONFLICT DO NOTHING（占位串 → null + 状态枚举）。
 */

import { DataRepository } from './DataRepository.js';
import {
  USER_SENTINEL, STORAGE_KEYS, STATUS,
  CSV_HEADERS, TN_DEFAULTS, TN,
} from '../model/schema.js';
import {
  deriveSelection, deriveForwardPerformance, parseCsv, csvNumber, csvText,
  normalizeText, toNumber, toCode, normalizeDate,
} from '../model/derive.js';
import {
  computeWinRate, computeAvgDrift, computeFlowGroupCompare,
  computeDriftDistribution, computeTagWinRate, computeSectorCompare,
  computeAvgReturnByDate, computeMissingCounts, computeArchiveSummary,
} from '../model/stats.js';
import { getTargetDate, addTradingDays, isTradingDay, listTradingDays } from '../model/trading-calendar.js';
import { resolveStorage, readJSON, writeJSON } from '../storage/localStorage.js';
import { ScreenshotStore } from '../storage/idb.js';

/** 一条 selection 的默认 T+5 子记录（超短线只跟踪 T+5，不再生成 T+1/T+3） */
function defaultForward(code, pickDate) {
  return [TN].map((tn) => ({
    ...TN_DEFAULTS,
    user_id: USER_SENTINEL,
    code,
    pick_date: pickDate,
    tn,
    // 目标交易日 = 入选日后第 5 个交易日（跳过周末/节假日）
    target_date: getTargetDate(pickDate, tn),
  }));
}

function keyOfPick(record) {
  return `${record.user_id}|${record.code}|${record.pick_date}`;
}

function keyOfTn(record) {
  return `${record.user_id}|${record.code}|${record.pick_date}|${record.tn}`;
}

/**
 * ROB-04：跨标签写锁名。所有标签页加载同一份代码，用同一个锁名串行化
 * 「读-改-写」整体，避免 A/B 两标签各读一份旧快照再互相覆盖导致静默丢记录。
 */
const WRITE_LOCK_NAME = 'stockreview:structured-write';

export class LocalAdapter extends DataRepository {
  constructor({ storage, idbFactory, keys, lockTimeoutMs } = {}) {
    super();
    this.storage = resolveStorage(storage);
    this.keys = { ...STORAGE_KEYS, ...(keys || {}) };
    this.screenshots = new ScreenshotStore({ factory: idbFactory });
    // 写锁等待上限。正常持锁只是同步 JSON 读写、几乎瞬时完成，1.8s 足够覆盖
    // 真实并发排队；超时即降级为无锁执行，宁可极小概率并发覆盖也不能让应用整体卡死。
    this.lockTimeoutMs = Number.isFinite(lockTimeoutMs) ? lockTimeoutMs : 1800;
    this._installWriteGuards();
  }

  /**
   * ROB-03 + ROB-04：对所有「多键读-改-写」操作统一套一层事务外壳：
   *   写入前快照 → 执行 → 任一步失败则整组回滚 → 抛中文错误。
   * 采用装饰的方式安装，原方法体一行不改，口径/派生逻辑零风险。
   * 锁用 Web Locks API（navigator.locks），Node/旧浏览器无此 API 时退化为
   * 直接执行——那些环境不存在跨标签并发，退化是安全的。
   */
  _installWriteGuards() {
    const guarded = [
      'createPick', 'saveReview', 'upsertDailyQuotes', 'backfillTN',
      'importCSV', 'setHolidays', 'reset',
    ];
    for (const name of guarded) {
      const raw = this[name].bind(this);
      this[name] = (...args) => this._transaction(() => raw(...args));
    }
  }

  /** 参与快照/回滚的键集合（写操作涉及的几组结构化数据） */
  _txKeys() {
    return [this.keys.selections, this.keys.forward_performance, this.keys.reviews];
  }

  /** 写入前快照：保存原始字符串（含 key 不存在的 null 标记），避免解析/重排引入偏差 */
  _snapshot() {
    const snap = new Map();
    for (const k of this._txKeys()) snap.set(k, this.storage.getItem(k));
    return snap;
  }

  /** 失败回滚：用原生 setItem 原样写回字节串，不再经过 writeJSON（避免二次配额报错覆盖根因） */
  _rollback(snap) {
    for (const [k, raw] of snap) {
      if (raw === null || raw === undefined) this.storage.removeItem(k);
      else this.storage.setItem(k, raw);
    }
  }

  /** 在写锁内执行事务；失败整体回滚并向上抛错 */
  async _transaction(fn) {
    const run = async () => {
      const snap = this._snapshot();
      try {
        return await fn();
      } catch (err) {
        try {
          this._rollback(snap);
        } catch (_rbErr) {
          // 回滚本身失败（存储彻底不可写）不覆盖原始错误，交由上层提示用户导出归档
        }
        throw err;
      }
    };
    const locks = globalThis.navigator && globalThis.navigator.locks;
    if (!locks || typeof locks.request !== 'function') return run();

    // 浏览器里 navigator.locks 存在，但锁请求可能因环境原因永不 resolve
    // （Chrome headless 实测：bootstrap 的 await createPick 永久挂起 → seed 未导入 → 全部视图空白）。
    // 三重保护：① 超时降级 ② request 抛错降级 ③ done 标志防止「超时降级后原锁又拿到」重复执行同一写操作。
    let done = false;
    const runOnce = () => {
      if (done) return undefined;
      done = true;
      return run();
    };
    const TIMEOUT = Symbol('stockreview-lock-timeout');
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), this.lockTimeoutMs);
    });
    let locked;
    try {
      locked = locks.request(WRITE_LOCK_NAME, runOnce);
    } catch (_lockErr) {
      // 锁请求本身同步抛错（如非安全上下文）→ 直接降级
      clearTimeout(timer);
      return runOnce();
    }
    try {
      const result = await Promise.race([locked, timeout]);
      if (result === TIMEOUT) return runOnce(); // 超时：不等锁，立即降级执行
      return result; // 锁正常获得，回调内已执行 run()
    } catch (err) {
      // done=true 说明 run() 曾在锁回调内执行过：此时错误来自业务写本身
      // （配额失败 + 回滚后的原错误），必须原样上抛，绝不能被降级逻辑吞掉。
      if (done) throw err;
      // 否则是锁请求自身 reject 且 run 尚未执行 → 降级执行
      return runOnce();
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- 内部读写入口 -------------------------------------------------------
  _readSelections() {
    return readJSON(this.storage, this.keys.selections, []);
  }

  _writeSelections(rows) {
    writeJSON(this.storage, this.keys.selections, rows);
  }

  _readForward() {
    return readJSON(this.storage, this.keys.forward_performance, []);
  }

  _writeForward(rows) {
    writeJSON(this.storage, this.keys.forward_performance, rows);
  }

  _readReviews() {
    return readJSON(this.storage, this.keys.reviews, []);
  }

  _writeReviews(rows) {
    writeJSON(this.storage, this.keys.reviews, rows);
  }

  _readCalendar() {
    return readJSON(this.storage, this.keys.trading_calendar, {});
  }

  // ---- 接口实现 -----------------------------------------------------------
  /**
   * 新增/更新一条选股。唯一键 (local, code, pick_date)。
   * 若为新记录，同时生成 1 条 T+5 子记录（未到期）；旧库里若只有 T+1/T+3 历史记录，
   * 仍会补齐缺失的 T+5 子记录（历史记录保留可读，不删除）。
   */
  async createPick(pick) {
    const selections = this._readSelections();
    const idx = selections.findIndex(
      (r) => r.user_id === USER_SENTINEL && r.code === toCode(pick?.code) && r.pick_date === normalizeDate(pick?.pick_date),
    );
    const existing = idx >= 0 ? selections[idx] : null;
    const record = deriveSelection(pick, existing);
    if (idx >= 0) {
      selections[idx] = { ...existing, ...record, created_at: existing.created_at };
    } else {
      selections.push(record);
    }
    this._writeSelections(selections);

    const forward = this._readForward();
    const hasTn = forward.some(
      (r) => r.code === record.code && r.pick_date === record.pick_date && Number(r.tn) === TN,
    );
    if (!hasTn) {
      forward.push(...defaultForward(record.code, record.pick_date));
      this._writeForward(forward);
    }
    return record;
  }

  /** 保存每日复盘正文，签名 saveReview(date, review) */
  async saveReview(date, review = {}) {
    const pickDate = normalizeDate(date ?? review?.pick_date);
    if (!pickDate) throw new TypeError('saveReview 需要 date（YYYY-MM-DD）');
    const rows = this._readReviews();
    const idx = rows.findIndex((r) => r.user_id === USER_SENTINEL && r.pick_date === pickDate);
    const existing = idx >= 0 ? rows[idx] : null;
    const now = new Date().toISOString();
    const record = {
      user_id: USER_SENTINEL,
      pick_date: pickDate,
      conclusion: normalizeText(review.conclusion) || '',
      did_right: normalizeText(review.did_right) || '',
      did_wrong: normalizeText(review.did_wrong) || '',
      next_rule: normalizeText(review.next_rule) || '',
      created_at: existing?.created_at || now,
      updated_at: now,
      sync_status: USER_SENTINEL,
    };
    if (idx >= 0) rows[idx] = record; else rows.push(record);
    this._writeReviews(rows);
    return record;
  }

  /**
   * ROB-01：列出复盘笔记供 views/review.js 回显。
   * date 为空/未传 → 返回全部；否则按 pick_date 精确过滤（与 saveReview 口径一致）。
   * 直接返回落库记录原样（含 did_right/did_wrong/next_rule/conclusion 等字段），
   * 保持与 saveReview 写入结构完全一致；无匹配返回 []，调用方可安全取 [0]。
   */
  async listReviews(date) {
    const rows = this._readReviews();
    if (date === undefined || date === null || date === '') return rows.slice();
    const pickDate = normalizeDate(date) || String(date);
    return rows.filter((r) => r && r.pick_date === pickDate);
  }

  /** 批量 upsert 当日收盘行情（客观字段），自动重算 drift_pct */
  async upsertDailyQuotes(quotes) {
    const list = Array.isArray(quotes) ? quotes : (Array.isArray(quotes?.quotes) ? quotes.quotes : [quotes]);
    const selections = this._readSelections();
    let updated = 0;
    for (const q of list) {
      if (!q || q.code == null) continue;
      const code = toCode(q.code);
      // 定位键是「选股日」：优先用 pick_date；行情日期可能晚于选股日（如盘后补录），
      // 用它去找会匹配不到记录，导致行情静默丢失
      const date = normalizeDate(q.pick_date || q.quote_date);
      const idx = selections.findIndex(
        (r) => r.user_id === USER_SENTINEL && r.code === code && (!date || r.pick_date === date),
      );
      if (idx < 0) continue;
      const row = { ...selections[idx] };
      // 客观字段白名单，避免主观字段被行情导入覆盖
      const fields = ['close_price', 'change_pct', 'entry_change_pct', 'main_net_wan', 'turnover_pct', 'volume_ratio', 'quote_date'];
      for (const f of fields) {
        if (q[f] !== undefined) row[f] = ['close_price', 'change_pct', 'entry_change_pct', 'main_net_wan', 'turnover_pct', 'volume_ratio'].includes(f)
          ? toNumber(q[f]) : normalizeDate(q[f]);
      }
      // 派生字段唯一事实源：drift = change − entry（即使 CSV 带了漂移也不采信）
      const change = toNumber(row.change_pct);
      const entry = toNumber(row.entry_change_pct);
      if (change === null && row.drift_pct !== null && entry !== null) row.change_pct = Number((Number(row.drift_pct) + Number(entry)).toFixed(2));
      if (entry === null && change !== null && row.drift_pct !== null) row.entry_change_pct = Number((change - Number(row.drift_pct)).toFixed(2));
      row.drift_pct = (row.change_pct !== null && row.entry_change_pct !== null)
        ? Number((Number(row.change_pct) - Number(row.entry_change_pct)).toFixed(2)) : null;
      row.updated_at = new Date().toISOString();
      selections[idx] = row;
      updated += 1;
    }
    this._writeSelections(selections);
    return { updated, total: selections.length };
  }

  /**
   * 回填 T+5，键 (local, code, pick_date, tn=5)。收益基准 = pick_price。
   * 超短线只跟踪 T+5：tn≠5 一律拒绝（历史 T+1/T+3 记录只读、不再回填）。
   * 幂等：已 filled 且 tn_close / quote_date 未变时不重写（保留原 updated_at）。
   * payload: { code, pick_date, tn, tn_close, quote_date?, status? }
   */
  async backfillTN(payload = {}) {
    const code = toCode(payload.code);
    const pickDate = normalizeDate(payload.pick_date);
    const tn = Number(payload.tn);
    if (!code || !pickDate || tn !== TN) {
      throw new TypeError('backfillTN 需要 code / pick_date / tn=5（超短线只跟踪 T+5）');
    }
    const selections = this._readSelections();
    const pick = selections.find((r) => r.user_id === USER_SENTINEL && r.code === code && r.pick_date === pickDate);
    const forward = this._readForward();
    let idx = forward.findIndex(
      (r) => r.user_id === USER_SENTINEL && r.code === code && r.pick_date === pickDate && Number(r.tn) === tn,
    );
    const existing = idx >= 0 ? forward[idx] : null;
    const isPendingPayload = payload.status === 'pending' || payload.status === '待补充';
    if (existing && existing.status === STATUS.FILLED && !isPendingPayload) {
      const nextClose = payload.tn_close !== undefined ? toNumber(payload.tn_close) : toNumber(existing.tn_close);
      const nextQuote = normalizeDate(payload.quote_date) ?? existing.quote_date ?? null;
      if (nextClose !== null && nextClose === toNumber(existing.tn_close) && nextQuote === normalizeDate(existing.quote_date)) {
        return existing;
      }
    }
    const merged = {
      ...(existing || {}),
      code,
      pick_date: pickDate,
      tn,
      user_id: USER_SENTINEL,
      quote_date: normalizeDate(payload.quote_date) ?? existing?.quote_date ?? null,
    };
    if (payload.tn_close !== undefined) merged.tn_close = toNumber(payload.tn_close);
    const record = deriveForwardPerformance(merged, pick?.pick_price, existing);
    // 未取到行情时绝不编造收益：保持 null + 状态
    if (isPendingPayload) {
      record.status = STATUS.PENDING;
      record.tn_close = null;
      record.tn_return = null;
      record.return_pct = null;
    }
    if (idx >= 0) forward[idx] = record; else { forward.push(record); idx = forward.length - 1; }
    this._writeForward(forward);
    return record;
  }

  /**
   * 统计聚合，结果必带样本量 n。
   * T+5 收敛：只统计 tn=5；统一排除 is_retroactive=true（模型层唯一过滤点）。
   * 兼容保留 win_rate 键名但只含 '5'；同时提供 t5 别名与 avg_return_by_date / missing_counts / 归档汇总。
   */
  async getStats(options = {}) {
    const records = await this.listTracks(options);
    const t5 = computeWinRate(records, 5);
    const missingCounts = computeMissingCounts(records);
    const archive = computeArchiveSummary(records);
    return {
      n: records.length,
      N: 5,
      t5,
      win_rate: { 5: t5 },
      avg_return_by_date: computeAvgReturnByDate(records),
      avg_drift: computeAvgDrift(records),
      flow_group: computeFlowGroupCompare(records, 5),
      drift_distribution: computeDriftDistribution(records),
      tag_win_rate: computeTagWinRate(records, 5),
      sector_compare: computeSectorCompare(records, 5),
      missing_counts: missingCounts,
      plan_sell_missing: missingCounts.plan_sell,
      archived_count: archive.archived_count,
      archived: archive.archived,
      pending_count: archive.pending_count,
    };
  }

  /** 列出跟踪记录（含 forward_performance 子记录） */
  async listTracks(filter = {}) {
    const forward = this._readForward();
    const tnByKey = new Map();
    for (const t of forward) {
      const k = `${t.code}|${t.pick_date}`;
      if (!tnByKey.has(k)) tnByKey.set(k, {});
      tnByKey.get(k)[Number(t.tn)] = t;
    }
    let rows = this._readSelections().map((s) => ({
      ...s,
      forward_performance: tnByKey.get(`${s.code}|${s.pick_date}`) || {},
    }));
    if (filter.pick_date) rows = rows.filter((r) => r.pick_date === normalizeDate(filter.pick_date));
    if (filter.code) rows = rows.filter((r) => r.code === toCode(filter.code));
    if (filter.date_from) rows = rows.filter((r) => r.pick_date >= normalizeDate(filter.date_from));
    if (filter.date_to) rows = rows.filter((r) => r.pick_date <= normalizeDate(filter.date_to));
    if (Array.isArray(filter.codes) && filter.codes.length) {
      const set = new Set(filter.codes.map(toCode));
      rows = rows.filter((r) => set.has(r.code));
    }
    rows.sort((a, b) => b.pick_date.localeCompare(a.pick_date) || a.code.localeCompare(b.code));
    return rows;
  }

  /** 交易日历：返回某年交易日数组 + 工具函数 */
  async getTradingCalendar(year) {
    const y = Number(year) || new Date().getFullYear();
    const stored = this._readCalendar();
    const holidays = Array.isArray(stored?.holidays) ? stored.holidays : [];
    const tradingDays = listTradingDays(y, holidays);
    return {
      year: y,
      holidays,
      trading_days: tradingDays,
      getTargetDate: (pickDate, n) => getTargetDate(pickDate, n, holidays),
      addTradingDays: (date, n) => addTradingDays(date, n, holidays),
      isTradingDay: (date) => isTradingDay(date, holidays),
    };
  }

  /** 设置节假日（年度刷新，不重排已有日期） */
  async setHolidays(year, holidays = []) {
    const stored = this._readCalendar();
    const years = { ...(stored || {}) };
    years.holidays = holidays.map((h) => normalizeDate(h)).filter(Boolean);
    years.updated_year = Number(year) || new Date().getFullYear();
    writeJSON(this.storage, this.keys.trading_calendar, years);
    return years.holidays;
  }

  /**
   * CSV 导入：严格解析 19 列，ON CONFLICT DO NOTHING（幂等）。
   * 返回 {added, skipped, total}。
   */
  async importCSV(text) {
    const rows = parseCsv(text);
    if (!rows.length) return { added: 0, skipped: 0, total: 0 };
    // 校验表头：缺失表头时仍按 19 列顺序解析
    const first = rows[0].map((c) => String(c).trim().replace(/^\uFEFF/, ''));
    const hasHeader = first.includes('日期') && first.includes('代码');
    const dataRows = hasHeader ? rows.slice(1) : rows;

    let selections = this._readSelections();
    let forward = this._readForward();
    const existingPickKeys = new Set(selections
      .filter((r) => r.user_id === USER_SENTINEL)
      .map((r) => `${r.code}|${r.pick_date}`));
    const existingTnKeys = new Set(forward
      .filter((r) => r.user_id === USER_SENTINEL)
      .map((r) => `${r.code}|${r.pick_date}|${r.tn}`));

    let added = 0;
    let skipped = 0;

    for (const cells of dataRows) {
      if (cells.length < 19) { skipped += 1; continue; }
      const pickDate = normalizeDate(cells[0]);
      const code = toCode(cells[1]);
      if (!pickDate || !code) { skipped += 1; continue; }
      const pickKey = `${code}|${pickDate}`;

      // ON CONFLICT DO NOTHING
      if (existingPickKeys.has(pickKey)) {
        skipped += 1;
        continue;
      }

      const rawPick = {
        code,
        pick_date: pickDate,
        name: cells[2],
        pick_price: cells[3],
        pick_time: cells[4],
        close_price: cells[5],
        change_pct: cells[6],
        drift_pct: cells[7], // 仅用于反推 entry_change_pct，绝不直接采信
        main_net_wan: cells[8],
        reason: cells[15],
        plan_buy: cells[16],
        plan_sell: cells[17],
        actual_execution: cells[18],
      };
      const pick = deriveSelection(rawPick, null);
      // 历史列（T+1/T+3 收盘与收益）只读兼容：原样保存原始单元格，仅用于 exportCSV 逐字节还原；
      // 不生成 T+1/T+3 forward_performance，不参与统计。
      pick.legacy_tn_raw = {
        1: { close: cells[9], return_pct: cells[10] },
        3: { close: cells[11], return_pct: cells[12] },
      };
      selections.push(pick);
      existingPickKeys.add(pickKey);
      added += 1;

      // 1 行 CSV → 1 条 pick + 1 条 forward_performance（T+5）。
      // 19 列仍按原顺序解析；历史 T+1/T+3 四列（索引 9~12）只读兼容，不再生成子记录、不参与统计。
      const tnCols = [[5, 13]];
      for (const [tn, closeIdx] of tnCols) {
        const tnKey = `${code}|${pickDate}|${tn}`;
        if (existingTnKeys.has(tnKey)) continue;
        const targetDate = getTargetDate(pickDate, tn);
        const record = deriveForwardPerformance({
          code,
          pick_date: pickDate,
          tn,
          target_date: targetDate,
          tn_close: cells[closeIdx],
          raw_close: cells[closeIdx],
        }, pick.pick_price, null);
        forward.push(record);
        existingTnKeys.add(tnKey);
      }
    }

    this._writeSelections(selections);
    this._writeForward(forward);
    return { added, skipped, total: selections.length };
  }

  /** 小写别名（兼容早期调用方） */
  async importCsv(text) {
    return this.importCSV(text);
  }

  /**
   * 导出 19 列 CSV（含 BOM），严格对齐 tracking/选股跟踪.csv。
   * 超短线只跟踪 T+5：T+5 列由 tn=5 子记录输出；T+1/T+3 四列为历史列保留（旧记录有值则兼容回写，
   * 否则占位串），保证与旧 CSV 逐字节往返，不再生成新内容。
   * filter 支持 { pick_date, code, codes, date_from, date_to }。
   */
  async exportCSV(filter = {}) {
    // 导出必须保留原始插入顺序（CSV 往返逐行对齐），不能用 listTracks 的排序结果
    const forward = this._readForward();
    const tnByKey = new Map();
    for (const t of forward) {
      const k = `${t.code}|${t.pick_date}`;
      if (!tnByKey.has(k)) tnByKey.set(k, {});
      tnByKey.get(k)[Number(t.tn)] = t;
    }
    let records = this._readSelections().map((s) => ({
      ...s,
      forward_performance: tnByKey.get(`${s.code}|${s.pick_date}`) || {},
    }));
    if (filter.pick_date) records = records.filter((r) => r.pick_date === normalizeDate(filter.pick_date));
    if (filter.code) records = records.filter((r) => r.code === toCode(filter.code));
    if (filter.date_from) records = records.filter((r) => r.pick_date >= normalizeDate(filter.date_from));
    if (filter.date_to) records = records.filter((r) => r.pick_date <= normalizeDate(filter.date_to));
    const line = (cells) => cells.map((c) => {
      const s = c === null || c === undefined ? '' : String(c);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',');

    const header = line(CSV_HEADERS);
    const body = records.map((s) => {
      const fp = s.forward_performance || {};
      const tnOf = (n) => fp[n] || fp[String(n)] || fp[`T+${n}`] || {};
      // 历史 T+1/T+3 原始单元格（CSV 导入时兼容保存）：仅在无对应子记录时用于占位还原
      const legacyRaw = (n, kind) => {
        const raw = s.legacy_tn_raw;
        if (!raw || typeof raw !== 'object') return undefined;
        const row = raw[n] ?? raw[String(n)] ?? raw[`T+${n}`];
        if (!row || typeof row !== 'object') return undefined;
        const v = kind === 'close' ? (row.close ?? row.tn_close) : (row.return_pct ?? row.tn_return);
        return v === undefined || v === null ? undefined : String(v);
      };
      const closeOf = (n) => {
        const t = tnOf(n);
        if (toNumber(t.tn_close) !== null) return csvNumber(t.tn_close);
        // 保留原占位串（含空串），确保往返逐字段一致
        if (t.raw_close !== null && t.raw_close !== undefined) return String(t.raw_close).trim();
        const legacyClose = legacyRaw(n, 'close');
        if (legacyClose !== undefined) return legacyClose;
        return '待填';
      };
      const returnOf = (n) => {
        const t = tnOf(n);
        if (toNumber(t.tn_return) !== null) return csvNumber(t.tn_return);
        const legacyReturn = legacyRaw(n, 'return');
        return legacyReturn !== undefined ? legacyReturn : '';
      };
      const mainNet = toNumber(s.main_net_wan);
      return line([
        s.pick_date,
        s.code,
        s.name || '',
        csvNumber(s.pick_price),
        s.pick_time || '',
        csvNumber(s.close_price),
        csvNumber(s.change_pct),
        csvNumber(s.drift_pct),
        mainNet === null ? '' : String(mainNet),
        closeOf(1), returnOf(1),
        closeOf(3), returnOf(3),
        closeOf(5), returnOf(5),
        csvText(s.reason, '待补充'),
        csvText(s.plan_buy, '未设'),
        csvText(s.plan_sell, '未设'),
        csvText(s.actual_execution, '待补充'),
      ]);
    });
    return `\uFEFF${[header, ...body].join('\r\n')}\r\n`;
  }

  /** 小写别名 */
  async exportCsv(filter = {}) {
    return this.exportCSV(filter);
  }

  // ---- 截图附件 -----------------------------------------------------------
  async saveScreenshot(blob, meta = {}) {
    return this.screenshots.saveScreenshot(blob, meta);
  }

  async getScreenshot(key) {
    return this.screenshots.getScreenshot(key);
  }

  /** 清空结构化数据（仅供测试/重置使用） */
  async reset() {
    this._writeSelections([]);
    this._writeForward([]);
    this._writeReviews([]);
  }
}

export default LocalAdapter;
