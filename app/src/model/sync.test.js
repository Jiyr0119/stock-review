/**
 * sync.test.js — 同步引擎（app/src/sync.js，picks.json 契约 v2）单元测试
 *
 * 口径：超短线只跟踪 T+5。tn 只允许 5；T+1/T+3 不再生成、不再参与统计。
 * 全部用真实 LocalAdapter（createRepository + MemoryStorage），只注入假 fetch 与内存 storage，
 * 不依赖浏览器 / 网络 / 真实 data/picks.json 的易变字段。
 * 运行：node --test app/src/model/sync.test.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import syncPicksDefault, { syncPicks, readSyncMeta, SYNC_META_KEY } from '../sync.js';
import { createRepository } from '../repository/index.js';
import { MemoryStorage } from '../storage/localStorage.js';
import { isArchived, isBatchArchived } from './derive.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../../../');

/** 假 fetch：返回固定 JSON，并记录调用参数 */
function makeFetch(payload) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => payload };
  };
  fn.calls = calls;
  return fn;
}

function makeRepo() {
  const storage = new MemoryStorage();
  const repo = createRepository({ mode: 'local', storage });
  return { repo, storage };
}

/** 合法的最小主观记录，可按需覆盖字段 */
function pick(over = {}) {
  return {
    code: '603119',
    pick_date: '2026-12-17',
    pick_time: '10:06',
    pick_price: 69.29,
    name: '浙江荣泰',
    signal_tags: [],
    sector: null,
    credibility: null,
    reason: null,
    plan_buy: null,
    plan_sell: null,
    ...over,
  };
}

function fileOf(records, extra = {}) {
  return {
    schema_version: 2,
    revision: 1,
    updated_at: '2026-12-17T21:55:00+08:00',
    source: 'test',
    records,
    ...extra,
  };
}

async function sync(repo, storage, data, extraOptions = {}) {
  return syncPicks(repo, { storage, fetchImpl: makeFetch(data), ...extraOptions });
}

function trackOf(tracks, code, pickDate = '2026-12-17') {
  return tracks.find((t) => t.code === code && t.pick_date === pickDate);
}

// ---------------------------------------------------------------------------
// ① 首次同步 / 幂等 / meta
// ---------------------------------------------------------------------------
test('首次同步：新增 N 条、前导零代码原样保留、数字代码补零、revision/updated_at 回填、meta 写入', async () => {
  const { repo, storage } = makeRepo();
  const data = fileOf([
    pick({ code: '603119' }),
    pick({ code: '000823', pick_price: 21.35, name: '超声电子' }),
    pick({ code: 823, pick_date: '2026-12-16', pick_price: 20.5, name: '超声电子(数字代码)' }),
  ], { revision: 7, updated_at: '2026-12-17T22:10:00+08:00' });
  const fetchImpl = makeFetch(data);

  const res = await syncPicks(repo, { storage, fetchImpl });

  assert.equal(res.fetched, true);
  assert.equal(res.added, 3);
  assert.equal(res.filled, 0);
  assert.equal(res.quotesApplied, 0);
  assert.equal(res.tnApplied, 0);
  assert.equal(res.skipped, 0);
  assert.equal(res.revision, 7);
  assert.equal(res.updated_at, '2026-12-17T22:10:00+08:00');
  assert.equal(res.changed, true);
  assert.match(res.message, /^同步完成：新增 3 条、补全 0 条、行情 0 条、/);

  // fetch 契约：默认地址 + no-store
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, './data/picks.json');
  assert.deepEqual(fetchImpl.calls[0].init, { cache: 'no-store' });

  const tracks = await repo.listTracks();
  assert.equal(tracks.length, 3);
  assert.ok(trackOf(tracks, '000823'), '前导零代码必须原样保留为 "000823"');
  assert.equal(trackOf(tracks, '000823').pick_price, 21.35);
  assert.ok(trackOf(tracks, '000823', '2026-12-16'), '数字代码 823 应补零为 "000823"');
  assert.equal(trackOf(tracks, '603119').name, '浙江荣泰');
  for (const t of tracks) {
    assert.deepEqual(Object.keys(t.forward_performance), ['5'], '每条只生成 T+5 一条');
  }

  // 同步元信息
  const meta = readSyncMeta(storage);
  assert.ok(meta, 'sr.sync.meta 必须可解析');
  assert.equal(storage.getItem(SYNC_META_KEY), storage.getItem('sr.sync.meta'), 'meta key 必须是 sr.sync.meta');
  assert.equal(meta.revision, 7);
  assert.equal(meta.updated_at, '2026-12-17T22:10:00+08:00');
  assert.equal(meta.added, 3);
  assert.equal(meta.filled, 0);
  assert.equal(meta.quotesApplied, 0);
  assert.equal(meta.tnApplied, 0);
  assert.ok(!Number.isNaN(Date.parse(meta.synced_at)), 'synced_at 必须是 ISO 时间');
  assert.equal(syncPicksDefault, syncPicks, '默认导出保留为 syncPicks');
});

test('options.url 透传到 fetch', async () => {
  const { repo, storage } = makeRepo();
  const fetchImpl = makeFetch(fileOf([]));
  await syncPicks(repo, { storage, fetchImpl, url: '/mirror/data/picks.json' });
  assert.equal(fetchImpl.calls[0].url, '/mirror/data/picks.json');
});

test('重复同步幂等：第二次 added/filled/quotesApplied/tnApplied 全为 0、changed=false', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, name: '贵州茅台' });
  const data = fileOf([
    pick({
      code: '600519',
      pick_price: 100,
      daily_quotes: {
        quote_date: '2026-12-17', close_price: 101, change_pct: 1.5, entry_change_pct: 0.5,
        main_net_wan: 1200, turnover_pct: 0.8, volume_ratio: 1.1,
      },
      forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }],
    }),
  ], { revision: 5, updated_at: '2026-12-18T16:00:00+08:00' });

  const first = await sync(repo, storage, data);
  assert.equal(first.added, 0);
  assert.equal(first.quotesApplied, 1);
  assert.equal(first.tnApplied, 1);
  assert.equal(first.changed, true);
  const afterFirst = await repo.listTracks();
  assert.equal(afterFirst[0].close_price, 101);
  assert.equal(afterFirst[0].forward_performance[5].tn_close, 110);
  assert.deepEqual(Object.keys(afterFirst[0].forward_performance), ['5']);

  const second = await sync(repo, storage, data);
  assert.equal(second.fetched, true);
  assert.equal(second.added, 0);
  assert.equal(second.filled, 0);
  assert.equal(second.quotesApplied, 0);
  assert.equal(second.tnApplied, 0);
  assert.equal(second.skipped, 0);
  assert.equal(second.changed, false);
  assert.equal(second.revision, 5);
  assert.match(second.message, /^同步完成：新增 0 条、补全 0 条、行情 0 条、T(?:\+5|\+N) 0 条$/);

  const afterSecond = await repo.listTracks();
  assert.deepEqual(afterSecond, afterFirst, '重复同步不得改写本地任何字段（含 updated_at）');

  // 无变更同步也要刷新 synced_at 与计数
  const meta = readSyncMeta(storage);
  assert.equal(meta.revision, 5);
  assert.equal(meta.quotesApplied, 0);
  assert.equal(meta.tnApplied, 0);
  assert.equal(meta.added, 0);
  assert.ok(!Number.isNaN(Date.parse(meta.synced_at)));
});

test('重复同步幂等且只产生 T+5 一条（推送含 tn=1/3/5 时只落 T+5，T+1/T+3 跳过）', async () => {
  const { repo, storage } = makeRepo();
  const data = fileOf([
    pick({
      code: '603119', pick_price: 69.29,
      forward_performance: [
        { tn: 1, quote_date: '2026-12-18', tn_close: 71, status: 'filled' },
        { tn: 3, quote_date: '2026-12-22', tn_close: 73, status: 'filled' },
        { tn: 5, quote_date: '2026-12-24', tn_close: 75, status: 'filled' },
      ],
    }),
  ], { revision: 2, updated_at: '2026-12-25T16:00:00+08:00' });

  const first = await sync(repo, storage, data);
  assert.equal(first.added, 1);
  assert.equal(first.tnApplied, 1, '推送里 T+1/T+3 不落库，只应用 T+5 一条');
  assert.equal(first.changed, true);

  let [t] = await repo.listTracks();
  assert.deepEqual(Object.keys(t.forward_performance), ['5'], '本地只产生 T+5 一条');
  assert.equal(t.forward_performance[5].tn_close, 75);
  assert.equal(t.forward_performance[5].tn_return, 8.24, '(75 − 69.29) / 69.29 × 100');
  assert.equal(t.forward_performance[1], undefined, 'T+1 不得生成');
  assert.equal(t.forward_performance[3], undefined, 'T+3 不得生成');

  const second = await sync(repo, storage, data);
  assert.equal(second.added, 0);
  assert.equal(second.tnApplied, 0, '重复同步幂等');
  assert.equal(second.changed, false);
  [t] = await repo.listTracks();
  assert.deepEqual(Object.keys(t.forward_performance), ['5'], '重复同步后仍只有 T+5 一条');
});

// ---------------------------------------------------------------------------
// ② 主观字段保护
// ---------------------------------------------------------------------------
test('主观字段保护：本地手填值不被覆盖，本地为空才补全（含 credibility/confidence 同步）', async () => {
  const { repo, storage } = makeRepo();
  // A：用户已手填理由
  await repo.createPick({
    code: '000823', pick_date: '2026-12-17', pick_price: 21.35, name: '超声电子',
    reason: '我自己手填的理由：盘口大单出货', sector: null, plan_buy: null, credibility: null,
  });
  // B：本地主观字段全空
  await repo.createPick({ code: '603119', pick_date: '2026-12-17', pick_price: 69.29, name: '浙江荣泰' });

  const data = fileOf([
    pick({
      code: '000823', pick_price: 21.35,
      reason: 'Agent 推送的另一个理由（不应覆盖）',
      sector: '电子元件', credibility: '中', plan_buy: '20.5', plan_sell: '未设',
      signal_tags: ['放量', ' 突破 ', ''],
    }),
    pick({ code: '603119', pick_price: 69.29, reason: 'Agent 推送的理由B', credibility: '待评估', sector: '待补充' }),
  ]);

  const res = await sync(repo, storage, data);
  assert.equal(res.added, 0);
  assert.equal(res.filled, 2);
  assert.equal(res.changed, true);

  const tracks = await repo.listTracks();
  const a = trackOf(tracks, '000823');
  assert.equal(a.reason, '我自己手填的理由：盘口大单出货', '本地非空 reason 绝不被覆盖');
  assert.equal(a.sector, '电子元件', '本地为空的 sector 应补全');
  assert.equal(a.credibility, '中', '本地为空的 credibility 应补全');
  assert.equal(a.confidence, '中', 'deriveSelection 里 confidence 优先于 credibility，必须同步');
  assert.equal(a.plan_buy, '20.5');
  assert.equal(a.plan_sell, null, '占位串「未设」不算可补内容');
  assert.deepEqual(a.signal_tags, ['放量', '突破']);

  const b = trackOf(tracks, '603119');
  assert.equal(b.reason, 'Agent 推送的理由B', '本地为空的 reason 应补全');
  assert.equal(b.reason_status, 'filled');
  assert.equal(b.sector, null, '占位串「待补充」不得写入');
  assert.equal(b.credibility, null, '占位串「待评估」不得写入');
  assert.deepEqual(b.signal_tags, []);

  // 再同步一次：没有新的可补内容 → 幂等
  const again = await sync(repo, storage, data);
  assert.equal(again.filled, 0);
  assert.equal(again.changed, false);
});

// ---------------------------------------------------------------------------
// ③ 客观行情：权威覆盖，有差异才写
// ---------------------------------------------------------------------------
test('行情：差异才覆盖（容差 1e-9），相同值 0 变更，局部行情不抹掉已有字段', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, name: '贵州茅台' });

  // 只推客观行情，不带任何主观字段，便于隔离「行情覆盖」与「主观补空」
  const withQuote = (q) => fileOf([pick({ code: '600519', pick_price: 100, daily_quotes: q })]);

  // 首次：本地无行情 → 写入
  const first = await sync(repo, storage, withQuote({
    quote_date: '2026-12-17', close_price: 98.5, change_pct: -1.2, entry_change_pct: 0.8,
    main_net_wan: -5000, turnover_pct: 5.2, volume_ratio: 1.3,
  }));
  assert.equal(first.quotesApplied, 1);
  assert.equal(first.filled, 0, '文件未带主观字段，不应产生补全');
  let t = (await repo.listTracks())[0];
  assert.equal(t.close_price, 98.5);
  assert.equal(t.change_pct, -1.2);
  assert.equal(t.entry_change_pct, 0.8);
  assert.equal(t.drift_pct, -2, 'drift 由适配器派生 = -1.2 − 0.8');
  assert.equal(t.main_net_wan, -5000);
  assert.equal(t.turnover_pct, 5.2);
  assert.equal(t.volume_ratio, 1.3);
  assert.equal(t.quote_date, '2026-12-17');
  assert.equal(t.pick_price, 100, '行情不得动入选价');
  assert.equal(t.reason, null, '行情不得动主观字段');

  // 同一份文件：0 变更
  const same = await sync(repo, storage, withQuote({
    quote_date: '2026-12-17', close_price: 98.5, change_pct: -1.2, entry_change_pct: 0.8,
    main_net_wan: -5000, turnover_pct: 5.2, volume_ratio: 1.3,
  }));
  assert.equal(same.quotesApplied, 0);
  assert.equal(same.changed, false);

  // 容差 1e-9 以内：视为相同，不写
  const tiny = await sync(repo, storage, withQuote({
    quote_date: '2026-12-17', close_price: 98.5 + 1e-10, change_pct: -1.2, entry_change_pct: 0.8,
    main_net_wan: -5000, turnover_pct: 5.2, volume_ratio: 1.3,
  }));
  assert.equal(tiny.quotesApplied, 0);
  assert.equal(tiny.changed, false);

  // 改 close_price：权威覆盖
  const changed = await sync(repo, storage, withQuote({
    quote_date: '2026-12-17', close_price: 99.75, change_pct: -1.2, entry_change_pct: 0.8,
    main_net_wan: -5000, turnover_pct: 5.2, volume_ratio: 1.3,
  }));
  assert.equal(changed.quotesApplied, 1);
  assert.equal(changed.filled, 0);
  t = (await repo.listTracks())[0];
  assert.equal(t.close_price, 99.75);
  assert.equal(t.pick_price, 100);
  assert.equal(t.reason, null, '行情覆盖不得动主观字段');

  // 局部行情（只带 close_price）：只改该字段，不清空其他已有行情
  const partial = await sync(repo, storage, withQuote({ quote_date: '2026-12-17', close_price: 100.25 }));
  assert.equal(partial.quotesApplied, 1);
  t = (await repo.listTracks())[0];
  assert.equal(t.close_price, 100.25);
  assert.equal(t.change_pct, -1.2, '未提供的字段保持本地值');
  assert.equal(t.entry_change_pct, 0.8);
  assert.equal(t.main_net_wan, -5000);
  assert.equal(t.drift_pct, -2);

  // 非法 quote_date / 非对象 daily_quotes：整段忽略，不覆盖也不报错
  const bad = await sync(repo, storage, fileOf([
    pick({ code: '600519', pick_price: 100, daily_quotes: { quote_date: '2026/12/17', close_price: 1 } }),
    pick({ code: '600519', pick_price: 100, daily_quotes: 'oops' }),
  ]));
  assert.equal(bad.quotesApplied, 0);
  assert.equal(bad.changed, false);
  t = (await repo.listTracks())[0];
  assert.equal(t.close_price, 100.25, '非法 daily_quotes 不得覆盖本地行情');
});

test('新记录自带 daily_quotes 与 T+5 forward_performance：首同步即应用权威客观数据', async () => {
  const { repo, storage } = makeRepo();
  const data = fileOf([
    pick({
      code: '000823', pick_price: 70, name: '超声电子',
      daily_quotes: {
        quote_date: '2026-12-17', close_price: 68.5, change_pct: -1.2, entry_change_pct: 0.8,
        main_net_wan: -5000, turnover_pct: 5.2, volume_ratio: 1.3,
      },
      forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 75, status: 'filled' }],
    }),
  ]);

  const first = await sync(repo, storage, data);
  assert.equal(first.added, 1);
  assert.equal(first.filled, 0);
  assert.equal(first.quotesApplied, 1);
  assert.equal(first.tnApplied, 1);
  assert.equal(first.changed, true);

  const t = (await repo.listTracks())[0];
  assert.equal(t.code, '000823');
  assert.equal(t.close_price, 68.5);
  assert.equal(t.change_pct, -1.2);
  assert.equal(t.drift_pct, -2);
  assert.equal(t.forward_performance[5].tn_close, 75);
  assert.equal(t.forward_performance[5].tn_return, 7.14, 'T+5 收益由适配器按 pick_price=70 派生');
  assert.deepEqual(Object.keys(t.forward_performance), ['5']);

  const second = await sync(repo, storage, data);
  assert.equal(second.added, 0);
  assert.equal(second.quotesApplied, 0);
  assert.equal(second.tnApplied, 0);
  assert.equal(second.changed, false);
});

// ---------------------------------------------------------------------------
// ④ T+5 回填：只回填权威收盘，收益由适配器派生，绝不编造
// ---------------------------------------------------------------------------
test('T+5 回填：tn_close 写入、tn_return 由适配器派生；重复 0 变更；改值/改日期才回填', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, name: '贵州茅台' });

  const withFp = (fp) => fileOf([pick({ code: '600519', pick_price: 100, forward_performance: fp })]);

  const first = await sync(repo, storage, withFp([{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }]));
  assert.equal(first.tnApplied, 1);
  assert.equal(first.changed, true);
  let t = (await repo.listTracks())[0];
  assert.equal(t.forward_performance[5].tn_close, 110);
  assert.equal(t.forward_performance[5].tn_return, 10, '派生收益 = (110 − 100) / 100 × 100');
  assert.equal(t.forward_performance[5].return_pct, 10);
  assert.equal(t.forward_performance[5].quote_date, '2026-12-24');
  assert.equal(t.forward_performance[5].status, 'filled');
  assert.equal(t.forward_performance[1], undefined, 'T+1 不再生成');
  assert.equal(t.forward_performance[3], undefined, 'T+3 不再生成');

  const second = await sync(repo, storage, withFp([{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }]));
  assert.equal(second.tnApplied, 0);
  assert.equal(second.changed, false);

  // 改收盘价 → 重新回填并重算收益
  const changed = await sync(repo, storage, withFp([{ tn: 5, quote_date: '2026-12-24', tn_close: 121, status: 'filled' }]));
  assert.equal(changed.tnApplied, 1);
  t = (await repo.listTracks())[0];
  assert.equal(t.forward_performance[5].tn_close, 121);
  assert.equal(t.forward_performance[5].tn_return, 21);

  // 收盘价相同但 quote_date 变了 → 也需回填（权威日期）
  const dateChanged = await sync(repo, storage, withFp([{ tn: 5, quote_date: '2026-12-25', tn_close: 121, status: 'filled' }]));
  assert.equal(dateChanged.tnApplied, 1);
  t = (await repo.listTracks())[0];
  assert.equal(t.forward_performance[5].quote_date, '2026-12-25');
  assert.equal(t.forward_performance[5].tn_return, 21, '收盘价未变，收益不变');
});

test('T+5 未到期：tn_close 为 null、status=not_due、target_date=2026-12-24', async () => {
  const { repo, storage } = makeRepo();
  const data = fileOf([
    pick({
      code: '600519', pick_price: 100,
      forward_performance: [
        { tn: 5, quote_date: '2026-12-24', tn_close: null, status: 'not_due' },
        { tn: 5, quote_date: '2026-12-24', tn_close: '待补充', status: 'pending' },
      ],
    }),
  ]);

  const res = await sync(repo, storage, data);
  assert.equal(res.added, 1);
  assert.equal(res.tnApplied, 0, '未到期 / 待补充一律不回填，绝不编造');

  const t = (await repo.listTracks())[0];
  const fp = t.forward_performance[5];
  assert.equal(fp.tn_close, null, '未到期 tn_close 必须为 null');
  assert.equal(fp.tn_return, null, '未到期 tn_return 必须为 null');
  assert.equal(fp.status, 'not_due', '本地新建的 T+5 状态为 not_due');
  assert.equal(fp.target_date, '2026-12-24', '首日 T+5 目标交易日为 2026-12-24');
  assert.deepEqual(Object.keys(t.forward_performance), ['5']);
});

test('T+5 绝不编造：tn=1/3/7、tn_close 为空/非正/占位、pending/待补充、非法 quote_date 一律跳过', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100, name: '贵州茅台' });

  const fp = [
    { tn: 5, quote_date: '2026-12-24', tn_close: null, status: 'filled' },
    { tn: 5, quote_date: '2026-12-24', tn_close: 115, status: 'pending' },
    { tn: 5, quote_date: '2026-12-24', tn_close: 120, status: '待补充' },
    { tn: 5, quote_date: '2026-12-24', tn_close: '待补充', status: 'pending' },
    { tn: 5, quote_date: '2026-12-24', tn_close: 0, status: 'filled' },
    { tn: 5, quote_date: '2026-12-24', tn_close: -5, status: 'filled' },
    { tn: 5, quote_date: '2026-12-24', tn_close: '', status: 'filled' },
    { tn: 1, quote_date: '2026-12-18', tn_close: 110, status: 'filled' },
    { tn: 3, quote_date: '2026-12-22', tn_close: 120, status: 'filled' },
    { tn: 7, quote_date: '2026-12-28', tn_close: 130, status: 'filled' },
    { tn: 5, quote_date: '2026/12/24', tn_close: 130, status: 'filled' },
    { tn: 5, tn_close: 130, status: 'filled' },
    { tn: 5, quote_date: '2026-02-30', tn_close: 130, status: 'filled' },
    null,
    'oops',
    [], // 最后一条合法：证明跳过前面的脏数据不影响正常条目
    { tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' },
  ];

  const res = await sync(repo, storage, fileOf([pick({ code: '600519', pick_price: 100, forward_performance: fp })]));
  assert.equal(res.tnApplied, 1);
  assert.equal(res.changed, true);
  assert.equal(res.filled, 0);

  const t = (await repo.listTracks())[0];
  assert.equal(t.forward_performance[5].tn_close, 110);
  assert.equal(t.forward_performance[5].tn_return, 10);
  assert.equal(t.forward_performance[5].status, 'filled');
  for (const n of [1, 3, 7]) {
    assert.equal(t.forward_performance[n], undefined, `T+${n} 不得建档`);
  }
  assert.deepEqual(Object.keys(t.forward_performance), ['5'], '只存在 T+5 一条');

  // 全是待补充数据：tnApplied 恒为 0
  const pendingOnly = await sync(repo, storage, fileOf([pick({
    code: '600519', pick_price: 100,
    forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: null, status: '待补充' }],
  })]));
  assert.equal(pendingOnly.tnApplied, 0);
  assert.equal(pendingOnly.changed, false);
});

test('T+5：某一条 backfillTN 抛错只 warn 跳过，不影响其它记录', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 });
  await repo.createPick({ code: '000823', pick_date: '2026-12-17', pick_price: 10 });

  const original = repo.backfillTN.bind(repo);
  repo.backfillTN = async (payload) => {
    if (payload.code === '600519') throw new TypeError('mock backfill failure');
    return original(payload);
  };
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => { warns.push(args.join(' ')); };
  try {
    const res = await sync(repo, storage, fileOf([
      pick({ code: '600519', pick_price: 100, forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }] }),
      pick({ code: '000823', pick_price: 10, forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 12, status: 'filled' }] }),
    ]));
    assert.equal(res.tnApplied, 1);
    assert.ok(warns.some((w) => w.includes('T+5')), '失败条目必须留下 warn 日志');
    const tracks = await repo.listTracks();
    assert.equal(trackOf(tracks, '600519').forward_performance[5].tn_close, null);
    assert.equal(trackOf(tracks, '000823').forward_performance[5].tn_close, 12);
    assert.equal(trackOf(tracks, '000823').forward_performance[5].tn_return, 20);
  } finally {
    console.warn = origWarn;
    repo.backfillTN = original;
  }
});

test('T+5 filled 后批次判定为已归档', async () => {
  const { repo, storage } = makeRepo();
  // 两条记录同一批次（同一 pick_date）
  const data = fileOf([
    pick({ code: '600519', pick_price: 100, name: '贵州茅台', forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }] }),
    pick({ code: '000823', pick_price: 21.35, name: '超声电子', forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 22, status: 'filled' }] }),
  ], { revision: 3 });

  const res = await sync(repo, storage, data);
  assert.equal(res.added, 2);
  assert.equal(res.tnApplied, 2);

  const tracks = await repo.listTracks();
  assert.equal(tracks.length, 2);
  for (const t of tracks) {
    const fp = t.forward_performance[5];
    assert.equal(fp.status, 'filled');
    assert.equal(typeof fp.tn_return, 'number', 'T+5 filled 必须有派生收益');
    assert.equal(isArchived(t), true, `${t.code} 的 T+5 filled 应判定为已归档`);
    assert.equal(isArchived(fp), true, '单条 T+5 filled 即归档');
  }
  assert.equal(isBatchArchived(tracks), true, '批次全部记录 T+5 filled → 已归档');

  const stats = await repo.getStats();
  assert.equal(stats.archived, true, 'getStats().archived 反映批次已归档');
  assert.equal(stats.archived_count, 2);
});

test('T+5 未全部 filled 时批次未归档，getStats().archived=false', async () => {
  const { repo, storage } = makeRepo();
  const data = fileOf([
    pick({ code: '600519', pick_price: 100, name: '贵州茅台', forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }] }),
    pick({ code: '000823', pick_price: 21.35, name: '超声电子' }),
  ]);
  await sync(repo, storage, data);
  const tracks = await repo.listTracks();
  assert.equal(isBatchArchived(tracks), false, '有 T+5 未到期记录 → 批次未归档');
  const stats = await repo.getStats();
  assert.equal(stats.archived, false);
  assert.equal(stats.archived_count, 1, '仅 600519 已归档');
});

// ---------------------------------------------------------------------------
// ⑤ 非法记录 / 拉取失败 / 旧版兼容 / force
// ---------------------------------------------------------------------------
test('非法记录跳过：代码非 6 位、pick_price 非正、日期非法等计入 skipped 且不入库', async () => {
  const { repo, storage } = makeRepo();
  const invalid = [
    pick({ code: '12345', pick_price: 10 }),          // 字符串 5 位
    pick({ code: '6031190', pick_price: 10 }),        // 字符串 7 位
    pick({ code: 1234567, pick_price: 10 }),          // 数字 7 位
    pick({ code: '000823', pick_price: 0 }),
    pick({ code: '000823', pick_price: -3 }),
    pick({ code: '000823', pick_price: 'abc' }),
    pick({ code: '000823', pick_price: undefined }),
    pick({ code: '000823', pick_price: '待补充' }),
    pick({ code: '000823', pick_date: '2026/12/17', pick_price: 10 }),
    pick({ code: '000823', pick_date: '2026-02-30', pick_price: 10 }),
    null,
    'oops',
    [],
  ];
  const data = fileOf([...invalid, pick({ code: '000823', pick_price: 10.5, name: '超声电子' })]);

  const res = await sync(repo, storage, data);
  assert.equal(res.fetched, true);
  assert.equal(res.skipped, invalid.length);
  assert.equal(res.added, 1);
  assert.equal(res.changed, true);
  assert.match(res.message, /^同步完成：新增 1 条/);
  assert.ok(res.message.includes(`跳过 ${invalid.length} 条非法记录`));

  const tracks = await repo.listTracks();
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].code, '000823');
  assert.equal(tracks[0].pick_price, 10.5);
  // 非法记录不写 meta 计数之外的任何东西；再次同步仍跳过同样数量、不再新增
  const again = await sync(repo, storage, data);
  assert.equal(again.added, 0);
  assert.equal(again.skipped, invalid.length);
  assert.equal(again.changed, false);
});

test('fetch 失败（HTTP 非 2xx / 网络异常 / JSON 解析失败）：返回 fetched=false、不抛、不改本地库', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 });
  const rawBefore = {
    selections: storage.getItem('stockreview:selections'),
    tn: storage.getItem('stockreview:tn'),
  };

  const cases = [
    { label: 'HTTP 500', fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }), match: /^拉取失败：.*500/ },
    { label: '网络异常', fetchImpl: async () => { throw new Error('network down'); }, match: /^拉取失败：.*network down/ },
    {
      label: 'JSON 解析失败',
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }),
      match: /^拉取失败：.*Unexpected token/,
    },
    { label: '非对象 JSON', fetchImpl: async () => ({ ok: true, status: 200, json: async () => null }), match: /^拉取失败：/ },
  ];

  for (const c of cases) {
    const res = await syncPicks(repo, { storage, fetchImpl: c.fetchImpl });
    assert.equal(res.fetched, false, c.label);
    assert.equal(res.added, 0, c.label);
    assert.equal(res.filled, 0, c.label);
    assert.equal(res.quotesApplied, 0, c.label);
    assert.equal(res.tnApplied, 0, c.label);
    assert.equal(res.skipped, 0, c.label);
    assert.equal(res.revision, null, c.label);
    assert.equal(res.updated_at, null, c.label);
    assert.equal(res.changed, false, c.label);
    assert.match(res.message, c.match, `${c.label} 的 message 必须说明拉取失败`);

    assert.equal(storage.getItem('stockreview:selections'), rawBefore.selections, `${c.label} 不得改本地 selections`);
    assert.equal(storage.getItem('stockreview:tn'), rawBefore.tn, `${c.label} 不得改本地 T+5`);
    assert.equal(readSyncMeta(storage), null, `${c.label} 不得写同步元信息`);
  }
  assert.equal((await repo.listTracks()).length, 1);
});

test('v1 旧文件兼容：无 schema_version / revision 按 revision=0，无客观字段也正常入库', async () => {
  const { repo, storage } = makeRepo();
  const v1 = {
    updated_at: '2026-12-16T21:00:00+08:00',
    source: 'v1 旧格式',
    records: [
      { code: '603119', pick_date: '2026-12-17', pick_time: '10:06', pick_price: 69.29, name: '浙江荣泰' },
      { code: '000823', pick_date: '2026-12-17', pick_time: '10:06', pick_price: 21.35, name: '超声电子', reason: '旧格式理由' },
    ],
  };

  const res = await sync(repo, storage, v1);
  assert.equal(res.fetched, true);
  assert.equal(res.revision, 0, '无 revision 按 0 处理');
  assert.equal(res.updated_at, '2026-12-16T21:00:00+08:00');
  assert.equal(res.added, 2);
  assert.equal(res.quotesApplied, 0);
  assert.equal(res.tnApplied, 0);
  assert.equal(res.skipped, 0);
  assert.equal(res.changed, true);
  assert.equal(readSyncMeta(storage).revision, 0);

  const tracks = await repo.listTracks();
  assert.equal(tracks.length, 2);
  assert.equal(trackOf(tracks, '000823').reason, '旧格式理由');
  assert.equal(trackOf(tracks, '000823').close_price, null);

  const again = await sync(repo, storage, v1);
  assert.equal(again.added, 0);
  assert.equal(again.filled, 0);
  assert.equal(again.changed, false);
});

test('force=true：无差异也重写权威行情与 T+5，但不重复新增/补全', async () => {
  const { repo, storage } = makeRepo();
  await repo.createPick({ code: '600519', pick_date: '2026-12-17', pick_price: 100 });
  const data = fileOf([pick({
    code: '600519', pick_price: 100,
    daily_quotes: { quote_date: '2026-12-17', close_price: 101, change_pct: 1.5, entry_change_pct: 0.5 },
    forward_performance: [{ tn: 5, quote_date: '2026-12-24', tn_close: 110, status: 'filled' }],
  })]);

  const first = await sync(repo, storage, data);
  assert.equal(first.quotesApplied, 1);
  assert.equal(first.tnApplied, 1);

  const forced = await sync(repo, storage, data, { force: true });
  assert.equal(forced.added, 0);
  assert.equal(forced.filled, 0);
  assert.equal(forced.quotesApplied, 1);
  assert.equal(forced.tnApplied, 1);
  assert.equal(forced.changed, true);
  const t = (await repo.listTracks())[0];
  assert.equal(t.close_price, 101);
  assert.equal(t.forward_performance[5].tn_return, 10);
});

// ---------------------------------------------------------------------------
// ⑥ 元信息读取与容错
// ---------------------------------------------------------------------------
test('readSyncMeta：缺 key / 坏 JSON / 空 storage 返回 null；storage 写入失败不影响同步', async () => {
  const fresh = new MemoryStorage();
  assert.equal(readSyncMeta(fresh), null);
  assert.equal(readSyncMeta(null), null);
  assert.equal(readSyncMeta(undefined), null);
  fresh.setItem('sr.sync.meta', '{broken json');
  assert.equal(readSyncMeta(fresh), null);
  fresh.setItem('sr.sync.meta', '[]');
  assert.equal(readSyncMeta(fresh), null);

  // storage 不可写（隐私模式 / 配额满）：同步仍成功返回，不抛异常
  const { repo } = makeRepo();
  const broken = new MemoryStorage();
  broken.setItem = () => {
    const err = new Error('quota');
    err.name = 'QuotaExceededError';
    throw err;
  };
  const res = await sync(repo, broken, fileOf([pick({ code: '603119' })]));
  assert.equal(res.fetched, true);
  assert.equal(res.added, 1);
  assert.equal(readSyncMeta(broken), null);
  assert.equal((await repo.listTracks()).length, 1);

  // storage 为 null：跳过元信息，不影响同步
  const resNull = await sync(repo, null, fileOf([pick({ code: '000823', pick_price: 21.35 })]));
  assert.equal(resNull.fetched, true);
  assert.equal(resNull.added, 1);
});

// ---------------------------------------------------------------------------
// ⑦ 真实中央文件集成：app/data/picks.json 可被完整同步且重复同步幂等
// ---------------------------------------------------------------------------
test('真实 app/data/picks.json：v2 文件可完整同步，代码 6 位、只落 T+5、重复同步幂等', async () => {
  const file = path.join(PROJECT_ROOT, 'app/data/picks.json');
  if (!fs.existsSync(file)) return; // 文件不存在时跳过，不误报
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const records = Array.isArray(data.records) ? data.records : [];
  assert.ok(records.length > 0, 'picks.json 应有记录');

  const { repo, storage } = makeRepo();
  const first = await sync(repo, storage, data);
  assert.equal(first.fetched, true);
  assert.ok(Number.isInteger(first.revision) && first.revision >= 0);
  assert.equal(first.added, records.length);
  assert.equal(first.skipped, 0, '当前中央文件里的记录应全部合法');
  assert.equal(first.changed, true);

  let tracks = await repo.listTracks();
  assert.equal(tracks.length, records.length);
  for (const t of tracks) {
    assert.match(t.code, /^\d{6}$/, `代码 ${t.code} 必须为 6 位字符串`);
    assert.ok(t.pick_price > 0);
    assert.deepEqual(Object.keys(t.forward_performance), ['5'], `${t.code} 只生成 T+5 一条`);
  }
  const zeroCode = tracks.find((t) => t.code === '000823');
  if (records.some((r) => String(r.code) === '000823')) {
    assert.ok(zeroCode, '000823 前导零必须保留');
  }

  const second = await sync(repo, storage, data);
  assert.equal(second.added, 0);
  assert.equal(second.filled, 0);
  assert.equal(second.quotesApplied, 0);
  assert.equal(second.tnApplied, 0);
  assert.equal(second.changed, false, '同一份中央文件重复同步必须 0 变更');
  tracks = await repo.listTracks();
  assert.equal(tracks.length, records.length);
});
