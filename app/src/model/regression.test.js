/**
 * regression.test.js — P0 修复回归测试（node:test，零依赖）
 *
 * 锁定 4 项 P0 修复，防止回退：
 *   ROB-01 复盘笔记「保存 → 刷新 → 回显」（DataRepository.listReviews）
 *   ROB-02 跨视图联动（main.js 注入 notifyAll → views/index.js refreshAll）
 *   数据红线不变量（SEED_SELECTIONS：口径/前导零/未到期不编造、只留 T+5）
 *   SEC-02 不得把 repo 暴露到 window 全局
 *   合规文案：用户可见文案不含「胜率/稳赚/荐股/牛股」，改为中性表述
 *
 * 运行：cd app && node --test src/model/*.test.js
 * 约定：每个用例自带 setup（独立 MemoryStorage），不依赖执行顺序；
 *       不依赖真实浏览器 API，不依赖 DOM，静态检查只扫「去注释后」的生效源码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRepository } from '../repository/index.js';
import { MemoryStorage } from '../storage/localStorage.js';
import { refreshAll } from '../views/index.js';
import { roundHalfUp } from '../utils/format.js';
import { SEED_SELECTIONS, SEED_TRACKS, SEED_STATS } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel) => fs.readFileSync(path.join(APP_ROOT, rel), 'utf8');

/** 去注释：允许内部变量名/注释含敏感词，只校验真正生效的源码与用户可见文案 */
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')   // HTML 注释
    .replace(/\/\*[\s\S]*?\*\//g, '')  // JS 块注释
    .replace(/\/\/[^\r\n]*/g, '');     // JS 行注释（含 // 兜底注释）
}

// ---------------------------------------------------------------------------
// ROB-01 复盘回显：保存 → 刷新 → listReviews 读回
// ---------------------------------------------------------------------------
test('ROB-01：saveReview 后 listReviews(date) 可回读，刷新后字段与写入一致', async () => {
  // setup：每个用例独立 storage，避免顺序耦合
  const storage = new MemoryStorage();
  const repo = createRepository({ mode: 'local', storage });
  const date = '2026-12-17';
  const payload = {
    conclusion: '今日收官：严格控制回撤',
    did_right: '按计划在高开时减仓',
    did_wrong: '尾盘追高了一笔',
    next_rule: '单票仓位不超过两成',
  };

  await repo.saveReview(date, payload);

  // 模拟浏览器刷新：localStorage 内容保留，重新构造 repo
  const reloaded = createRepository({ mode: 'local', storage });
  assert.equal(
    typeof reloaded.listReviews, 'function',
    'DataRepository/LocalAdapter 必须实现 listReviews(date)，否则复盘笔记刷新即丢（ROB-01）',
  );

  const list = await reloaded.listReviews(date);
  assert.ok(Array.isArray(list), 'listReviews 必须返回数组');
  assert.equal(list.length, 1, '按日期应恰好读回 1 条复盘');
  const got = list[0];
  for (const key of Object.keys(payload)) {
    assert.equal(got[key], payload[key], `复盘字段 ${key} 刷新后必须与写入一致`);
  }
  assert.equal(got.pick_date, date, '回读记录必须按 pick_date 精确过滤');

  // 无匹配的日期必须安全返回空数组，不能抛错（调用方直接取 [0]）
  assert.deepEqual(await reloaded.listReviews('2020-01-01'), [], '无匹配日期返回 []');
});

// ---------------------------------------------------------------------------
// ROB-02 跨视图联动：notifyAll → refreshAll
// ---------------------------------------------------------------------------
test('ROB-02：refreshAll(handlers, cause) 刷新除 cause 外全部视图', async () => {
  // setup：mock 每个视图的 refresh 计数，不触碰真实 DOM
  const names = ['entry', 'review', 'backfill', 'history', 'heatmap', 'matrix', 'dashboard'];
  const calls = [];
  const handlers = Object.fromEntries(
    names.map((name) => [name, {
      refresh: async () => { calls.push(name); },
      show() {},
    }]),
  );

  await refreshAll(handlers, 'entry');

  assert.ok(!calls.includes('entry'), 'cause 视图自身不应被重复刷新');
  assert.deepEqual(
    [...calls].sort(),
    names.filter((n) => n !== 'entry').sort(),
    '除 entry 外其它视图的 refresh 均应且仅应被调用一次（notifyAll 链路）',
  );
});

test('ROB-02 布线：main.js 注入 notifyAll 并接到 refreshAll(handlers, ...)', () => {
  const code = stripComments(readSrc('src/main.js'));
  assert.match(code, /notifyAll\s*:/, 'main.js 必须在 initViews 上下文注入 notifyAll');
  assert.match(
    code,
    /refreshAll\s*\(\s*handlers\s*(?:,|\))/,
    'notifyAll 必须接到 refreshAll(handlers, cause)，否则三个视图里的调用是死代码',
  );
});

// ---------------------------------------------------------------------------
// 数据红线不变量（口径唯一 / 不编造 / 前导零 / 只跟踪 T+5）
// ---------------------------------------------------------------------------
test('数据红线：10 条 / 5 涨 5 跌 / 平均漂移 −1.665(−1.67) / 资金 −48670 万 / 000823 前导零 / 只留 T+5 且为 null', () => {
  assert.equal(SEED_SELECTIONS.length, 10, '首日样本必须恰好 10 条');
  assert.equal(SEED_SELECTIONS.filter((r) => r.change_pct > 0).length, 5, '必须 5 涨');
  assert.equal(SEED_SELECTIONS.filter((r) => r.change_pct < 0).length, 5, '必须 5 跌');

  const driftSum = roundHalfUp(SEED_SELECTIONS.reduce((a, r) => a + r.drift_pct, 0), 2);
  assert.equal(driftSum, -16.65, '漂移合计 −16.65');
  const avgExact = roundHalfUp(driftSum / 10, 3);
  assert.equal(avgExact, -1.665, '平均漂移原始口径 −1.665');
  assert.equal(SEED_STATS.avg_drift_exact, -1.665, 'SEED_STATS 摘要口径一致');
  assert.equal(roundHalfUp(avgExact, 2), -1.67, 'roundHalfUp 后为 −1.67');

  const flowWan = SEED_SELECTIONS.reduce((a, r) => a + (r.main_net_wan || 0), 0);
  assert.equal(flowWan, -48670, '主力资金合计必须为 −48670 万');

  assert.ok(SEED_SELECTIONS.some((r) => r.code === '000823'), '代码 000823 的前导零必须保留');

  for (const rec of SEED_TRACKS) {
    const fp = rec.forward_performance || {};
    assert.equal(
      fp[5]?.tn_return ?? null,
      null,
      `${rec.code} 的 T+5 未到期，收益必须为 null，绝不编造`,
    );
    assert.equal(fp[5]?.status, 'not_due', `${rec.code} 的 T+5 状态必须为 not_due`);
    assert.equal(fp[1], undefined, `${rec.code} 不得生成 T+1 子记录`);
    assert.equal(fp[3], undefined, `${rec.code} 不得生成 T+3 子记录`);
  }
});

// ---------------------------------------------------------------------------
// 合规文案静态检查（去注释后，只看用户可见文案）
// ---------------------------------------------------------------------------
const FORBIDDEN_WORDS = ['胜率', '稳赚', '荐股', '牛股'];

test('合规文案：用户可见文案不含「胜率/稳赚/荐股/牛股」，且含中性表述', () => {
  const viewDir = path.join(APP_ROOT, 'src/views');
  const viewFiles = fs.readdirSync(viewDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => `src/views/${f}`);
  const files = ['index.html', ...viewFiles];
  const visible = files.map((rel) => ({ rel, code: stripComments(readSrc(rel)) }));

  for (const { rel, code } of visible) {
    for (const word of FORBIDDEN_WORDS) {
      assert.ok(
        !code.includes(word),
        `${rel} 的用户可见文案仍含「${word}」（内部变量名/注释不算），须改为中性表述`,
      );
    }
  }

  const joined = visible.map((f) => f.code).join('\n');
  assert.match(
    joined,
    /历史上涨次数占比|上涨次数占比|历史上涨占比|上涨日占比|上涨天数占比|正收益次数占比|上涨比例/,
    '应出现「历史上涨次数占比」等中性表述，明确是历史样本统计而非胜率承诺',
  );
});

// ---------------------------------------------------------------------------
// SEC-02 全局暴露检查（去注释后）
// ---------------------------------------------------------------------------
test('SEC-02：main.js 不得把 repo 挂到 window 全局（除非在 DEV 守卫内）', () => {
  const code = stripComments(readSrc('src/main.js'));
  const hits = code.match(/window\.__repo\s*=/g) || [];
  if (hits.length === 0) return; // 彻底移除，最佳结果

  // 兼容「仅在开发模式注入」的修复方案：赋值附近必须出现 DEV 守卫
  const devGuarded =
    /import\.meta\.env\.DEV[\s\S]{0,500}window\.__repo\s*=/.test(code) ||
    /window\.__repo\s*=[\s\S]{0,300}import\.meta\.env\.DEV/.test(code) ||
    /if\s*\([^)]*DEV[^)]*\)[\s\S]{0,500}window\.__repo\s*=/.test(code);
  assert.ok(
    devGuarded,
    'window.__repo 赋值必须移除，或仅出现在 import.meta.env.DEV 守卫内',
  );
});
