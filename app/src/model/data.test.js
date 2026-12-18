/**
 * data.test.js — 数据层单元测试（node:test，零依赖）
 *
 * 覆盖：① 派生字段计算 ② CSV 导入导出往返 ③ T+5 交易日 ④ 统计公式带样本量 n
 * 口径：超短线只跟踪 T+5；tn 只允许 5，T+1/T+3 不再生成、不再参与统计。
 * 运行：npm test（或 node --test app/src/model/data.test.js）
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRepository } from '../repository/index.js';
import { MemoryStorage, writeJSON } from '../storage/localStorage.js';
import {
  deriveDrift, deriveTnReturn, deriveExecDeviation, deriveSelection,
  isArchived, isBatchArchived,
  toCode, toNumber, round2, parseCsv, CSV_HEADERS,
} from './derive.js';
import {
  computeWinRate, computeAvgDrift, computeFlowGroupCompare, computeDriftDistribution,
} from './stats.js';
import { getTargetDate, addTradingDays, isTradingDay } from './trading-calendar.js';
import { SEED_SELECTIONS, SEED_TRACKS, SEED_STATS } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../../../');

function makeRepo() {
  return createRepository({ mode: 'local', storage: new MemoryStorage() });
}

// ---------------------------------------------------------------------------
// ① 派生字段计算
// ---------------------------------------------------------------------------
test('deriveDrift：漂移 = 收盘涨幅 − 入选时涨幅', () => {
  assert.equal(deriveDrift(1.24, 3.85).drift_pct, -2.61);
  assert.equal(deriveDrift(-0.67, 2.11).drift_pct, -2.78);
  assert.equal(deriveDrift(0.34, 2.64).drift_pct, -2.3);
  // 无 entry 但有 CSV 漂移时反推 entry，再重算漂移（口径唯一）
  const back = deriveDrift(1.24, null, -2.61);
  assert.equal(back.entry_change_pct, 3.85);
  assert.equal(back.drift_pct, -2.61);
});

test('deriveTnReturn：收益基准是入选价 pick_price，不是收盘价', () => {
  assert.equal(deriveTnReturn(110, 100), 10);
  assert.equal(deriveTnReturn(95, 100), -5);
  // 用收盘价当分母会得到不同结果，证明口径正确
  assert.notEqual(deriveTnReturn(110, 100), round2(((110 - 105) / 105) * 100));
  assert.equal(deriveTnReturn(null, 100), null);
  assert.equal(deriveTnReturn(110, 0), null);
});

test('deriveExecDeviation：执行偏差 = 实际价 − 计划价，缺失为 null', () => {
  assert.equal(deriveExecDeviation(25.5, 25), 0.5);
  assert.equal(deriveExecDeviation(null, 25), null);
  assert.equal(deriveExecDeviation(25.5, null), null);
});

test('占位串转 null + 状态枚举，代码保留前导零', () => {
  assert.equal(toCode('000823'), '000823');
  assert.equal(toCode('002048'), '002048');
  assert.equal(toNumber('待填'), null);
  assert.equal(toNumber('未设'), null);
  const rec = deriveSelection({
    code: '000823', pick_date: '2026-12-17', change_pct: 0.34, entry_change_pct: 2.64,
    reason: '待补充', plan_buy: '未设', plan_sell: '未设', actual_execution: '待补充',
    credibility: '待评估',
  });
  assert.equal(rec.reason, null);
  assert.equal(rec.reason_status, 'pending');
  assert.equal(rec.plan_buy, null);
  assert.equal(rec.plan_buy_status, 'missing');
  assert.equal(rec.credibility, null);
  assert.equal(rec.drift_pct, -2.3);
  assert.equal(rec.user_id, 'local');
  assert.equal(rec.sync_status, 'local');
});

test('首日 seed：程序算出的漂移合计 −16.65、均值 −1.665、5 涨 5 跌、只留 T+5', () => {
  assert.equal(SEED_SELECTIONS.length, 10);
  const sum = round2(SEED_SELECTIONS.reduce((a, r) => a + r.drift_pct, 0));
  const ups = SEED_SELECTIONS.filter((r) => r.change_pct > 0).length;
  const downs = SEED_SELECTIONS.filter((r) => r.change_pct < 0).length;
  assert.equal(sum, -16.65);
  assert.equal(round2(sum / 10), -1.67);
  assert.equal(ups, 5);
  assert.equal(downs, 5);
  assert.equal(SEED_STATS.avg_drift_exact, -1.665);
  assert.ok(SEED_SELECTIONS.some((r) => r.code === '000823'));
  assert.ok(SEED_TRACKS.every((r) => r.forward_performance[5].tn_return === null), '首日 T+5 未到期，收益必须为 null');
  assert.ok(
    SEED_TRACKS.every((r) => r.forward_performance[1] === undefined && r.forward_performance[3] === undefined),
    'T+1 / T+3 不再生成',
  );
});

// ---------------------------------------------------------------------------
// ② CSV 导入导出往返
// ---------------------------------------------------------------------------
test('CSV 19 列表头与源文件一致', () => {
  assert.equal(CSV_HEADERS.length, 19);
  const src = fs.readFileSync(path.join(PROJECT_ROOT, 'tracking/选股跟踪.csv'), 'utf8').replace(/^\uFEFF/, '');
  const header = src.split(/\r?\n/)[0].split(',');
  assert.deepEqual([...CSV_HEADERS], header);
});

test('CSV 导入导出往返：首日 10 条逐字段还原', async () => {
  const repo = makeRepo();
  const csv = fs.readFileSync(path.join(PROJECT_ROOT, 'tracking/选股跟踪.csv'), 'utf8');
  const result = await repo.importCSV(csv);
  assert.equal(result.added, 10);
  assert.equal(result.skipped, 0);

  const exported = await repo.exportCSV();
  assert.ok(exported.startsWith('\uFEFF'), '导出必须带 BOM');

  const origRows = parseCsv(csv);
  const newRows = parseCsv(exported);
  assert.equal(newRows.length, origRows.length);
  for (let i = 0; i < origRows.length; i += 1) {
    assert.deepEqual(newRows[i], origRows[i], `第 ${i} 行往返不一致`);
  }
});

test('CSV 导入幂等：ON CONFLICT DO NOTHING', async () => {
  const repo = makeRepo();
  const csv = fs.readFileSync(path.join(PROJECT_ROOT, 'tracking/选股跟踪.csv'), 'utf8');
  const first = await repo.importCSV(csv);
  const second = await repo.importCSV(csv);
  assert.equal(first.added, 10);
  assert.equal(second.added, 0);
  assert.equal(second.skipped, 10);
  const tracks = await repo.listTracks();
  assert.equal(tracks.length, 10);
});

test('repository：createPick 幂等 + backfillTN 只回填 T+5', async () => {
  const repo = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, change_pct: 1, entry_change_pct: 0.5 });
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, change_pct: 2, entry_change_pct: 1 });
  let tracks = await repo.listTracks();
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].drift_pct, 1);
  assert.deepEqual(Object.keys(tracks[0].forward_performance), ['5'], '只生成 T+5 一条');

  const tn = await repo.backfillTN({
    code: '600519', pick_date: '2026-12-17', tn: 5, tn_close: 110, quote_date: '2026-12-24',
  });
  assert.equal(tn.tn_return, 10);
  tracks = await repo.listTracks();
  assert.equal(tracks[0].forward_performance[5].tn_return, 10);
  assert.deepEqual(Object.keys(tracks[0].forward_performance), ['5'], '回填后仍只有 T+5');

  await assert.rejects(
    () => repo.backfillTN({ code: '600519', pick_date: '2026-12-17', tn: 1, tn_close: 101, quote_date: '2026-12-18' }),
    /tn.*5/,
    'tn 只允许 5',
  );
});

test('未到期 T+5：tn_close 为 null、status=not_due、目标交易日 2026-12-24', async () => {
  const repo = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 });
  const [rec] = await repo.listTracks();
  const fp = rec.forward_performance[5];
  assert.ok(fp, '必须存在 T+5 子记录');
  assert.equal(fp.tn, 5);
  assert.equal(fp.tn_close, null, '未到期不得有收盘价');
  assert.equal(fp.tn_return, null, '未到期不得有收益，绝不编造');
  assert.equal(fp.status, 'not_due');
  assert.equal(fp.target_date, '2026-12-24', '首日 T+5 目标交易日为 2026-12-24（跳过周末）');
  assert.equal(rec.forward_performance[1], undefined, 'T+1 不再生成');
  assert.equal(rec.forward_performance[3], undefined, 'T+3 不再生成');
});

test('T+5 filled 后批次判定为已归档（只读派生，不落库）', async () => {
  const storage = new MemoryStorage();
  const repo = createRepository({ mode: 'local', storage });
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 });
  let tracks = await repo.listTracks();
  assert.equal(isArchived(tracks[0].forward_performance[5]), false, '未到期 T+5 不算归档');
  assert.equal(isBatchArchived(tracks), false, '批次内有未归档记录');

  await repo.backfillTN({
    code: '600519', pick_date: '2026-12-17', tn: 5, tn_close: 110, quote_date: '2026-12-24',
  });
  tracks = await repo.listTracks();
  assert.equal(tracks[0].forward_performance[5].status, 'filled');
  assert.equal(isArchived(tracks[0].forward_performance[5]), true, 'T+5 filled 即归档');
  assert.equal(isBatchArchived(tracks), true, '全部 T+5 filled → 批次已归档');

  // 归档只读派生：落库记录不带 archived 字段
  const raw = JSON.parse(storage.getItem('stockreview:tn') || '[]');
  assert.equal(raw.some((r) => 'archived' in r), false, '归档不得写入记录');
});

// ---------------------------------------------------------------------------
// ③ T+5 交易日计算
// ---------------------------------------------------------------------------
test('T+5 跳过周末：2026-12-17(周四) → 2026-12-24(周四)', () => {
  assert.equal(getTargetDate('2026-12-17', 5), '2026-12-24');
  assert.equal(isTradingDay('2026-12-19'), false, '周六非交易日');
  assert.equal(isTradingDay('2026-12-20'), false, '周日非交易日');
});

test('T+5 跳过节假日数组', () => {
  const holidays = ['2026-12-18'];
  assert.equal(getTargetDate('2026-12-17', 5, holidays), '2026-12-25');
  assert.equal(addTradingDays('2026-12-17', 5, holidays), '2026-12-25');
});

test('getTradingCalendar 返回某年交易日与工具函数（T+5 口径）', async () => {
  const repo = makeRepo();
  await repo.setHolidays(2026, ['2026-12-18']);
  const cal = await repo.getTradingCalendar(2026);
  assert.equal(cal.year, 2026);
  assert.ok(cal.trading_days.length > 200);
  assert.equal(cal.getTargetDate('2026-12-17', 5), '2026-12-25');
});

// ---------------------------------------------------------------------------
// ④ 统计公式带样本量 n（仅 T+5）
// ---------------------------------------------------------------------------
function sampleRecords() {
  return [
    {
      drift_pct: -1, main_net_wan: 100, is_retroactive: false,
      forward_performance: { 5: { tn_return: 5, status: 'filled' }, 1: { tn_return: 999, status: 'filled' }, 3: { tn_return: 999, status: 'filled' } },
    },
    { drift_pct: -3, main_net_wan: 200, is_retroactive: false, forward_performance: { 5: { tn_return: -2, status: 'filled' } } },
    { drift_pct: 1, main_net_wan: -50, is_retroactive: false, forward_performance: { 5: { tn_return: 8, status: 'filled' } } },
    { drift_pct: -2, main_net_wan: -80, is_retroactive: false, forward_performance: { 5: { tn_return: -4, status: 'filled' } } },
    { drift_pct: 0, main_net_wan: -10, is_retroactive: false, forward_performance: { 5: { tn_return: null, status: 'not_due' } } },
    { drift_pct: -9, main_net_wan: 30, is_retroactive: true, forward_performance: { 5: { tn_return: 99, status: 'filled' } } },
  ];
}

test('computeWinRate：T+5 的 COUNT(>0)/COUNT(filled)，排除未到期/retroactive/T+1/T+3，wins 可用', () => {
  const wr = computeWinRate(sampleRecords(), 5);
  assert.equal(wr.n, 4);
  assert.equal(wr.wins, 2, 'wins 字段可用且等于 T+5 正收益条数');
  assert.equal(wr.win_rate, 50);
  assert.equal(wr.avg_return, 1.75, 'T+1/T+3 的 999 不得混入 T+5 均值');
  // T+1/T+3 不再参与统计：即便记录里残留 1/3 子记录也不计入 T+5 口径
  assert.equal(computeWinRate(sampleRecords(), 1).n, 0);
  assert.equal(computeWinRate(sampleRecords(), 3).n, 0);
});

test('wins 字段可用：getStats().win_rate[5] / t5 的 wins 是数字且与 n 一致', async () => {
  const repo = makeRepo();
  await repo.importCSV(fs.readFileSync(path.join(PROJECT_ROOT, 'tracking/选股跟踪.csv'), 'utf8'));
  await repo.backfillTN({ code: '000823', pick_date: '2026-12-17', tn: 5, tn_close: 23.485, quote_date: '2026-12-24' });
  const stats = await repo.getStats();
  const wr5 = stats.win_rate[5];
  assert.equal(typeof wr5.wins, 'number', 'wins 必须直接给出，不得由 win_rate 反推');
  assert.equal(wr5.wins, 1, '000823 入选价 21.35 → 23.485 为正收益');
  assert.equal(wr5.n, 1);
  assert.equal(wr5.win_rate, 100);
  assert.equal(stats.t5.wins, wr5.wins, 'stats.t5 与 stats.win_rate[5] 同一口径');
  assert.equal(stats.t5.n, 1);
});

test('computeAvgDrift：仅计入有效记录，带 n，retroactive 统一排除', () => {
  const ad = computeAvgDrift(sampleRecords());
  assert.equal(ad.n, 5, 'retroactive 的漂移不计入');
  assert.equal(ad.avg_drift, -1);
});

test('computeFlowGroupCompare：按资金正负分组，只比 T+5，每组必须带 n', () => {
  const fg = computeFlowGroupCompare(sampleRecords(), 5);
  assert.equal(fg.N, 5);
  assert.equal(fg.inflow.n, 2, '净流入组：2 条有效');
  assert.equal(fg.inflow.win_rate, 50);
  assert.equal(fg.outflow.n, 2, '净流出组：2 条有效');
  assert.equal(fg.outflow.win_rate, 50);
  assert.equal(fg.flat.n, 0);
  for (const g of [fg.inflow, fg.outflow, fg.flat]) {
    assert.ok('n' in g, '每组必须披露样本量 n');
  }
});

test('computeDriftDistribution：分布计数合计等于 n，retroactive 排除', () => {
  const dist = computeDriftDistribution(sampleRecords());
  assert.equal(dist.n, 5);
  assert.equal(dist.buckets.reduce((a, b) => a + b.count, 0), 5);
});

test('retroactive=true 的记录被统计与漂移聚合统一排除', async () => {
  const repo = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, change_pct: 1, entry_change_pct: 0.5 });
  await repo.createPick({
    code: '000823', pick_date: '2026-12-17', pick_price: 10, change_pct: 9, entry_change_pct: 1,
    is_retroactive: true,
  });
  await repo.backfillTN({ code: '600519', pick_date: '2026-12-17', tn: 5, tn_close: 110, quote_date: '2026-12-24' });
  await repo.backfillTN({
    code: '000823', pick_date: '2026-12-17', tn: 5, tn_close: 99, quote_date: '2026-12-24',
    is_retroactive: true,
  });
  const stats = await repo.getStats();
  assert.equal(stats.n, 2, 'getStats().n 是全部记录数');
  assert.equal(stats.win_rate[5].n, 1, 'retroactive 的 T+5 不计入胜率样本');
  assert.equal(stats.win_rate[5].wins, 1);
  assert.equal(stats.avg_drift.n, 1, 'retroactive 的漂移不计入平均漂移');
  assert.equal(stats.avg_drift.avg_drift, 0.5);
  assert.equal(stats.drift_distribution.n, 1, 'retroactive 不计入漂移分布');
  assert.deepEqual(Object.keys(stats.win_rate), ['5'], 'win_rate 只保留 T+5');
  assert.equal(stats.archived_count, 1, 'retroactive 的 T+5 虽 filled 但不计入归档批次');
});

test('getStats：聚合结果各项均带样本量 n，且只有 T+5', async () => {
  const repo = makeRepo();
  await repo.importCSV(fs.readFileSync(path.join(PROJECT_ROOT, 'tracking/选股跟踪.csv'), 'utf8'));
  const stats = await repo.getStats();
  assert.equal(stats.n, 10);
  assert.deepEqual(Object.keys(stats.win_rate), ['5'], 'T+1/T+3 不再参与统计');
  assert.equal(stats.win_rate[5].n, 0, '首日 T+5 未到期，有效样本为 0，绝不编造');
  assert.equal(stats.win_rate[5].wins, 0);
  assert.equal(stats.avg_drift.n, 10);
  assert.equal(stats.avg_drift.avg_drift, -1.67);
  assert.ok('n' in stats.flow_group.inflow);
  assert.ok('n' in stats.flow_group.outflow);
});

// ---------------------------------------------------------------------------
// ⑤ 写入健壮性回归：ROB-01 回显 / ROB-03 配额回滚
// ---------------------------------------------------------------------------
test('ROB-01 listReviews：保存后按 pick_date 读回，字段结构与 saveReview 一致', async () => {
  const repo = makeRepo();
  const saved = await repo.saveReview('2026-12-17', {
    conclusion: '结论A', did_right: '做对A', did_wrong: '做错A', next_rule: '规则A',
  });
  await repo.saveReview('2026-12-16', {
    conclusion: '结论B', did_right: '做对B', did_wrong: '做错B', next_rule: '规则B',
  });

  const byDate = await repo.listReviews('2026-12-17');
  assert.equal(byDate.length, 1, '只返回 pick_date=2026-12-17 的一条');
  assert.equal(byDate[0].pick_date, '2026-12-17');
  assert.equal(byDate[0].did_right, '做对A');
  assert.equal(byDate[0].did_wrong, '做错A');
  assert.equal(byDate[0].next_rule, '规则A');
  assert.equal(byDate[0].conclusion, '结论A');
  assert.equal(byDate[0].user_id, 'local');
  assert.deepEqual(Object.keys(byDate[0]).sort(), Object.keys(saved).sort(), '回读结构须与 saveReview 落库结构完全一致');

  const all = await repo.listReviews();
  assert.equal(all.length, 2, 'date 为空返回全部');
  assert.deepEqual(await repo.listReviews('2026-01-01'), [], '无匹配返回 []，调用方可安全取 [0]');

  // 覆盖保存：同一天更新而非新增，created_at 不变
  await repo.saveReview('2026-12-17', { did_right: '改后', did_wrong: '做错A', next_rule: '规则A' });
  const again = await repo.listReviews('2026-12-17');
  assert.equal(again.length, 1);
  assert.equal(again[0].did_right, '改后');
  assert.equal(again[0].created_at, saved.created_at);
});

test('ROB-03 writeJSON：QuotaExceededError 转为带 CSV 归档指引的中文错误', () => {
  const storage = new MemoryStorage();
  storage.setItem = () => {
    const err = new Error('mock quota');
    err.name = 'QuotaExceededError';
    throw err;
  };
  assert.throws(() => writeJSON(storage, 'stockreview:tn', [1]), /导出 CSV 归档/);
});

/** 注入式故障存储：第一次写 T+N 抛配额错，回滚写回时放行（模拟配额触顶） */
class QuotaOnTnStorage extends MemoryStorage {
  constructor(initial = {}) {
    super(initial);
    this.tnFailed = false;
  }

  setItem(key, value) {
    if (String(key) === 'stockreview:tn' && !this.tnFailed) {
      this.tnFailed = true;
      const err = new Error('mock quota exceeded');
      err.name = 'QuotaExceededError';
      throw err;
    }
    super.setItem(key, value);
  }
}

test('ROB-03 写入失败整体回滚，不产生半提交态', async () => {
  const existing = { user_id: 'local', code: '000823', pick_date: '2026-12-16', pick_price: 10 };
  const storage = new QuotaOnTnStorage({
    'stockreview:selections': JSON.stringify([existing]),
    'stockreview:tn': '[]',
    'stockreview:reviews': '[]',
  });
  const repo = createRepository({ mode: 'local', storage });

  await assert.rejects(
    () => repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 }),
    /导出 CSV 归档/,
    '配额错误必须带中文归档提示',
  );

  const rawSel = JSON.parse(storage.getItem('stockreview:selections'));
  const rawTn = JSON.parse(storage.getItem('stockreview:tn'));
  assert.equal(rawSel.length, 1, 'selections 必须回滚到写入前快照');
  assert.equal(rawSel[0].code, '000823', '原有记录不得被新记录覆盖');
  assert.equal(rawTn.length, 0, 'T+N 不得留下半提交残片');
  const tracks = await repo.listTracks();
  assert.equal(tracks.length, 1, '对外读到的仍是写入前的一致状态');
});

test('ROB-04 写操作经 Web Locks 串行化，并发写入不互相覆盖', async () => {
  const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let held = false;
  let concurrent = 0;
  let maxConcurrent = 0;
  const locks = {
    async request(name, fn) {
      assert.equal(name, 'stockreview:structured-write', '所有标签必须用同一把锁');
      while (held) await new Promise((r) => setTimeout(r, 0));
      held = true;
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      try {
        return await fn();
      } finally {
        held = false;
        concurrent -= 1;
      }
    },
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  try {
    const repo = makeRepo();
    await Promise.all([
      repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 }),
      repo.createPick({ code: '000823', pick_date: '2026-12-17', pick_price: 10 }),
    ]);
    const tracks = await repo.listTracks();
    assert.equal(tracks.length, 2, '两次并发写入均落库，无覆盖丢失');
    assert.equal(maxConcurrent, 1, '写锁内同一时刻最多一个事务');
  } finally {
    if (originalNav) Object.defineProperty(globalThis, 'navigator', originalNav);
    else delete globalThis.navigator;
  }
});

test('ROB-04 回归：锁请求永不 resolve 时超时降级，createPick 不挂起', async () => {
  const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let callbackGranted = false;
  const locks = {
    request(_name, fn) {
      // 模拟浏览器里 navigator.locks 存在但永不授予锁（headless 实测卡死场景）
      setTimeout(() => { callbackGranted = true; fn(); }, 60); // 超时后才"姗姗来迟"授予
      return new Promise(() => {}); // 永远 pending
    },
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  try {
    const repo = makeRepo();
    repo.lockTimeoutMs = 20; // 缩短超时，避免测试变慢
    const started = Date.now();
    const rec = await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 });
    const elapsed = Date.now() - started;
    assert.equal(rec.code, '600519', '超时后必须降级执行并返回正常记录');
    assert.ok(elapsed < 1000, `不得无限等待（实际 ${elapsed}ms）`);

    const tracks = await repo.listTracks();
    assert.equal(tracks.length, 1, '降级路径写入必须落库');
    // 等迟到的锁回调被触发：done 标志必须阻止重复执行同一写操作
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(callbackGranted, true, '测试确实触发了迟到的锁回调');
    const again = await repo.listTracks();
    assert.equal(again.length, 1, '迟到锁回调不得导致二次写入/重复插入');
  } finally {
    if (originalNav) Object.defineProperty(globalThis, 'navigator', originalNav);
    else delete globalThis.navigator;
  }
});

test('ROB-04 回归：锁请求同步抛错时降级执行', async () => {
  const originalNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request() { throw new Error('locks unavailable in this context'); } } },
  });
  try {
    const repo = makeRepo();
    const rec = await repo.createPick({ code: '000823', pick_date: '2026-12-17', pick_price: 12 });
    assert.equal(rec.code, '000823', '锁请求抛错必须降级执行，不向调用方抛错');
    assert.equal((await repo.listTracks()).length, 1, '降级后写入落库');
  } finally {
    if (originalNav) Object.defineProperty(globalThis, 'navigator', originalNav);
    else delete globalThis.navigator;
  }
});
