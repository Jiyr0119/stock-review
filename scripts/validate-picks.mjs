#!/usr/bin/env node
/**
 * validate-picks.mjs — 中央数据文件 app/data/picks.json 的零依赖校验器（Node >= 18，ESM）
 *
 * 依据：docs/数据发布SOP.md / 数据字段规范.md / app/src/model/derive.js（口径唯一事实源）
 * 用法：
 *   node scripts/validate-picks.mjs [文件路径] [--json]
 *   默认校验 <项目根>/app/data/picks.json；通过退出码 0，任一错误退出码 1。
 * 测试：import { validatePicks } from './scripts/validate-picks.mjs' 直接调用纯函数。
 *
 * 口径（与 app/src/model/derive.js 对齐，禁止另立一套）：
 *   drift_pct = roundHalfUp(change_pct − entry_change_pct, 2)
 *   tn_return = roundHalfUp((tn_close − pick_price) / pick_price × 100, 2)
 *   占位串（待补充 / 待填 / - / 空串 …）一律判错 → 应为 null 或省略，并写对应 *_status
 *   红线：未到期不得标 filled；filled 必须有 tn_close；不估不编造。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.resolve(SCRIPT_DIR, '..', 'app', 'data', 'picks.json');

/** 占位串黑名单（derive.js PLACEHOLDERS 的超集；比较前 trim） */
const PLACEHOLDERS = new Set([
  '', '待填', '未设', '待评估', '待补充', 'null', 'undefined', '-', '--', '—', '–', 'N/A', 'n/a', 'NA',
]);

/** 状态枚举（英文与 schema.js STATUS / REASON_STATUS 一致；中文与现有 picks.json 实际取值一致） */
const STATUS_EN = ['filled', 'pending', 'missing', 'not_due', 'retroactive'];
const STATUS_ALLOWED = Object.freeze({
  signal_status: ['已记录', '已补充', '待补充', ...STATUS_EN],
  sector_status: ['已补充', '已记录', '待补充', ...STATUS_EN],
  credibility_status: ['已评估', '待评估', ...STATUS_EN],
  reason_status: ['已记录', '已补充', '待评估', '待补充', '回溯补充', ...STATUS_EN],
});

/** 超短线只跟踪 T+5：tn 只允许 5；T+1/T+3 为历史字段，不再生成、不参与统计 */
const TN_ALLOWED = [5];
const TN_LEGACY = [1, 3];
const TN_STATUS_ALLOWED = ['filled', 'pending', 'not_due', 'missing', 'retroactive'];
const TN_EMPTY_ALLOWED = ['pending', 'not_due', 'missing'];

/** daily_quotes 允许的数值字段（出现则必须是有限数字或 null） */
const DAILY_QUOTE_NUMBERS = [
  'close_price', 'change_pct', 'entry_change_pct', 'drift_pct',
  'main_net_wan', 'turnover_pct', 'volume_ratio',
];

/** 已由专门规则校验的键：占位串扫描跳过，避免同一问题重复报两行 */
const SCAN_SKIP_KEYS = new Set([
  'code', 'pick_date', 'pick_price', 'name', 'pick_time',
  'quote_date', 'tn', 'tn_close', 'tn_return', 'status',
  ...DAILY_QUOTE_NUMBERS,
]);

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function typeName(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return '数组';
  return typeof v;
}

function describe(v) {
  if (v === undefined) return '缺失';
  if (v === null) return 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `数组(${v.length})`;
  return typeName(v);
}

/** roundHalfUp 保留两位（与 derive.js round2 同算法；负数按绝对值四舍五入再还原符号） */
export function round2(value) {
  if (!Number.isFinite(value)) return null;
  const sign = value < 0 ? -1 : 1;
  return (sign * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
}

/** 真实存在的 YYYY-MM-DD（拒绝 2026-02-30 / 2026-13-01） */
export function isRealDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(0);
  dt.setUTCHours(0, 0, 0, 0);
  dt.setUTCFullYear(y, m - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** ISO 8601 时间且显式带时区（Z 或 ±HH:MM），且可被 Date.parse 解析 */
export function isIsoWithZone(s) {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(s);
  if (!m) return false;
  if (!isRealDate(m[1])) return false;
  if (Number(m[2]) > 23 || Number(m[3]) > 59) return false;
  if (m[4] !== undefined && Number(m[4]) > 59) return false;
  if (m[6] !== 'Z') {
    if (Number(m[8]) > 14 || Number(m[9]) > 59) return false;
  }
  return Number.isFinite(Date.parse(s));
}

/** 递归扫描占位串（跳过 *_status / status 及已专门校验的键） */
function scanPlaceholders(value, pathStr, cb) {
  if (typeof value === 'string') {
    if (PLACEHOLDERS.has(value.trim())) {
      cb(pathStr, `占位串 ${JSON.stringify(value)} 不允许，应为 null 或省略，并写对应 *_status`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanPlaceholders(v, `${pathStr}[${i}]`, cb));
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'status' || k.endsWith('_status') || SCAN_SKIP_KEYS.has(k)) continue;
      scanPlaceholders(v, pathStr ? `${pathStr}.${k}` : k, cb);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 核心校验（纯函数）                                                   */
/* ------------------------------------------------------------------ */

/**
 * @param {unknown} data 已解析的 picks.json 对象
 * @returns {{ ok: boolean, errors: string[], summary: { records: number, filledTN: number, pendingTN: number, quotes: number } }}
 */
export function validatePicks(data) {
  /** @type {string[]} */
  const errors = [];
  const summary = { records: 0, filledTN: 0, pendingTN: 0, quotes: 0 };

  const top = (msg) => errors.push(`✗ [顶层] ${msg}`);
  const rec = (idx, code, msg, sub) =>
    errors.push(`✗ [${idx} ${code}${sub ? ` · ${sub}` : ''}] ${msg}`);

  /* ---------- 1. 顶层 ---------- */
  if (!isPlainObject(data)) {
    top(`文件内容必须是 JSON 对象（当前：${typeName(data)}）`);
    return { ok: false, errors, summary };
  }
  if (data.schema_version !== 2) {
    top(`schema_version 必须为数字 2（当前：${describe(data.schema_version)}）`);
  }
  if (!Number.isInteger(data.revision) || data.revision < 1) {
    top(`revision 必须为 >= 1 的整数（当前：${describe(data.revision)}）`);
  }
  if (!isIsoWithZone(data.updated_at)) {
    top(`updated_at 必须为带时区的 ISO 8601 时间，如 2026-12-17T21:55:00+08:00 或 ...Z（当前：${describe(data.updated_at)}）`);
  }
  if (!Array.isArray(data.records) || data.records.length === 0) {
    top(`records 必须为非空数组（当前：${Array.isArray(data.records) ? '空数组' : typeName(data.records)}）`);
    return { ok: false, errors, summary };
  }
  summary.records = data.records.length;

  /* ---------- 2~5. 逐条记录 ---------- */
  const seen = new Map();

  data.records.forEach((r, i) => {
    const idx = i + 1;
    if (!isPlainObject(r)) {
      rec(idx, '?', `记录必须为 JSON 对象（当前：${typeName(r)}）`);
      return;
    }
    const rawCode = r.code;
    const label = rawCode === undefined || rawCode === null || rawCode === ''
      ? '?'
      : (typeof rawCode === 'string' ? rawCode : String(rawCode));

    /* code：必须是保留前导零的 6 位字符串（拒绝数字类型） */
    if (typeof rawCode !== 'string') {
      rec(idx, label, `code 必须为字符串（6 位数字，保留前导零；当前为 ${typeName(rawCode)}：${describe(rawCode)}）`);
    } else if (!/^\d{6}$/.test(rawCode)) {
      rec(idx, label, `code ${JSON.stringify(rawCode)} 不是 6 位数字字符串`);
    }

    /* pick_date：真实存在的 YYYY-MM-DD */
    if (!isRealDate(r.pick_date)) {
      rec(idx, label, `pick_date 必须为真实存在的 YYYY-MM-DD 日期（当前：${describe(r.pick_date)}）`);
    }

    /* pick_price：有限正数 */
    if (!isFiniteNumber(r.pick_price) || r.pick_price <= 0) {
      rec(idx, label, `pick_price 必须为有限正数（当前：${describe(r.pick_price)}）`);
    }

    /* name：非空字符串 */
    if (typeof r.name !== 'string' || r.name.trim() === '') {
      rec(idx, label, `name 必须为非空字符串（当前：${describe(r.name)}）`);
    }

    /* (code, pick_date) 唯一 */
    if (typeof rawCode === 'string' && rawCode !== '' && typeof r.pick_date === 'string' && r.pick_date !== '') {
      const key = `${rawCode}|${r.pick_date}`;
      if (seen.has(key)) {
        rec(idx, label, `(code, pick_date)=(${rawCode}, ${r.pick_date}) 与第 ${seen.get(key)} 条重复`);
      } else {
        seen.set(key, idx);
      }
    }

    /* signal_tags：若存在必须为字符串数组 */
    if (r.signal_tags !== undefined) {
      if (!Array.isArray(r.signal_tags)) {
        rec(idx, label, `signal_tags 必须为字符串数组（当前：${typeName(r.signal_tags)}）`);
      } else {
        r.signal_tags.forEach((t, j) => {
          if (typeof t !== 'string') rec(idx, label, `signal_tags[${j}] 必须为字符串（当前：${describe(t)}）`);
          else if (t.trim() === '') rec(idx, label, `signal_tags[${j}] 不能为空串；无标签请写 []`);
        });
      }
    }

    /* 状态枚举（null 允许 = 不适用/未知） */
    for (const [field, allowed] of Object.entries(STATUS_ALLOWED)) {
      if (!(field in r)) continue;
      const v = r[field];
      if (v === null) continue;
      if (typeof v !== 'string' || !allowed.includes(v)) {
        rec(idx, label, `${field} 取值 ${describe(v)} 不在允许枚举内（允许：${allowed.join(' / ')}；或 null）`);
      }
    }

    /* ---------- 4. daily_quotes（可选对象） ---------- */
    if (r.daily_quotes !== undefined) {
      const q = r.daily_quotes;
      if (!isPlainObject(q)) {
        rec(idx, label, `daily_quotes 必须为对象（不需要请省略；当前：${typeName(q)}）`, 'daily_quotes');
      } else {
        summary.quotes += 1;

        if (!isRealDate(q.quote_date)) {
          rec(idx, label, `quote_date 必须为真实存在的 YYYY-MM-DD 日期（当前：${describe(q.quote_date)}）`, 'daily_quotes');
        } else if (isRealDate(r.pick_date) && q.quote_date < r.pick_date) {
          rec(idx, label, `quote_date ${q.quote_date} 早于 pick_date ${r.pick_date}`, 'daily_quotes');
        }

        for (const f of DAILY_QUOTE_NUMBERS) {
          if (q[f] === undefined || q[f] === null) continue;
          if (!isFiniteNumber(q[f])) {
            rec(idx, label, `${f} 必须为有限数字或 null（占位串请置 null 或省略；当前：${describe(q[f])}）`, 'daily_quotes');
          }
        }

        /* 漂移口径：drift_pct = roundHalfUp(change_pct − entry_change_pct, 2)，容差 0.005 */
        const driftGiven = q.drift_pct !== undefined && q.drift_pct !== null;
        if (driftGiven && isFiniteNumber(q.drift_pct) && isFiniteNumber(q.change_pct) && isFiniteNumber(q.entry_change_pct)) {
          const expected = round2(q.change_pct - q.entry_change_pct);
          const delta = Math.abs(q.drift_pct - expected);
          if (delta > 0.005 + 1e-9) {
            rec(idx, label, `drift_pct ${q.drift_pct} 与 change_pct − entry_change_pct = ${expected} 不一致（偏差 ${Number(delta.toFixed(6))} > 容差 0.005）；派生值应由程序计算`, 'daily_quotes');
          }
        }
      }
    }

    /* ---------- 5. forward_performance（可选数组） ---------- */
    if (r.forward_performance !== undefined) {
      const fp = r.forward_performance;
      if (!Array.isArray(fp)) {
        rec(idx, label, `forward_performance 必须为数组（当前：${typeName(fp)}）`, 'forward_performance');
      } else {
        const tnSeen = new Set();
        fp.forEach((item, j) => {
          if (!isPlainObject(item)) {
            rec(idx, label, `第 ${j + 1} 项必须为对象（当前：${typeName(item)}）`, `forward_performance[${j}]`);
            return;
          }
          const tn = item.tn;
          const tag = `forward_performance[${TN_ALLOWED.includes(tn) ? `tn=${tn}` : j}]`;

          if (!TN_ALLOWED.includes(tn)) {
            rec(idx, label, TN_LEGACY.includes(tn)
              ? `tn=${tn} 为历史字段，已收敛为唯一 T+5，不再生成新数据（请改为 tn=5 或移除）`
              : `tn 必须为 5（当前：${describe(tn)}）`, tag);
          } else if (tnSeen.has(tn)) {
            rec(idx, label, `tn=${tn} 在同一记录内重复`, tag);
          } else {
            tnSeen.add(tn);
          }

          const status = item.status;
          const statusOk = typeof status === 'string' && TN_STATUS_ALLOWED.includes(status);
          const isFilled = status === 'filled';
          if (!statusOk) {
            rec(idx, label, `status 必须为 ${TN_STATUS_ALLOWED.join(' / ')} 之一（当前：${describe(status)}）`, tag);
          }

          const hasClose = item.tn_close !== undefined && item.tn_close !== null;
          if (hasClose && (!isFiniteNumber(item.tn_close) || item.tn_close <= 0)) {
            rec(idx, label, `tn_close 必须为有限正数或 null（占位串请置 null；当前：${describe(item.tn_close)}）`, tag);
          }

          /* 反编造：filled ⇔ 有 tn_close + 合法 quote_date；tn_close 为空只允许 pending / not_due / missing */
          if (isFilled) {
            if (!hasClose) {
              rec(idx, label, 'status=filled 但缺少 tn_close（反编造红线：未取到收盘价不得标 filled，应改为 pending 且 tn_close=null）', tag);
            }
            if (!isRealDate(item.quote_date)) {
              rec(idx, label, `status=filled 时 quote_date 必须为真实存在的 YYYY-MM-DD 日期（当前：${describe(item.quote_date)}）`, tag);
            }
          } else if (statusOk) {
            if (hasClose) {
              rec(idx, label, `status=${status} 但已给出 tn_close；取到收盘价应标 filled`, tag);
            } else if (!TN_EMPTY_ALLOWED.includes(status)) {
              rec(idx, label, `tn_close 为空时 status 只能为 ${TN_EMPTY_ALLOWED.join(' / ')}（当前：${describe(status)}）`, tag);
            }
          }

          /* quote_date：给了就必须是真实日期且不早于 pick_date（filled 分支已单独报错，避免重复） */
          if (item.quote_date !== undefined && item.quote_date !== null) {
            if (!isRealDate(item.quote_date)) {
              if (!isFilled) {
                rec(idx, label, `quote_date 必须为真实存在的 YYYY-MM-DD 日期（当前：${describe(item.quote_date)}）`, tag);
              }
            } else if (isRealDate(r.pick_date) && item.quote_date < r.pick_date) {
              rec(idx, label, `quote_date ${item.quote_date} 早于 pick_date ${r.pick_date}`, tag);
            }
          }

          /* tn_return：可省略；出现则必须为有限数字且与派生公式一致（容差 0.011） */
          const hasReturn = item.tn_return !== undefined && item.tn_return !== null;
          if (hasReturn) {
            if (!isFiniteNumber(item.tn_return)) {
              rec(idx, label, `tn_return 必须为有限数字或 null（占位串请置 null 或省略；当前：${describe(item.tn_return)}）`, tag);
            } else if (!hasClose || !isFiniteNumber(item.tn_close) || !isFiniteNumber(r.pick_price) || r.pick_price <= 0) {
              rec(idx, label, '给出 tn_return 但缺少可用的 tn_close / pick_price，无法核对（收益由应用派生，建议省略 tn_return）', tag);
            } else {
              const expected = round2(((item.tn_close - r.pick_price) / r.pick_price) * 100);
              const delta = Math.abs(item.tn_return - expected);
              if (delta > 0.011 + 1e-9) {
                rec(idx, label, `tn_return ${item.tn_return} 与派生值 (tn_close − pick_price) / pick_price × 100 = ${expected} 不一致（偏差 ${Number(delta.toFixed(6))} > 容差 0.011）；收益由应用派生，不应手写`, tag);
              }
            }
          }

          if (isFilled) summary.filledTN += 1;
          else summary.pendingTN += 1;
        });
      }
    }

    /* ---------- 占位串扫描（自由文本字段） ---------- */
    scanPlaceholders(r, '', (p, msg) => rec(idx, label, `${p}：${msg}`));
  });

  return { ok: errors.length === 0, errors, summary };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

function usage() {
  return [
    '用法：node scripts/validate-picks.mjs [文件路径] [--json]',
    '',
    '  [文件路径]   待校验的 picks.json，默认 <项目根>/app/data/picks.json',
    '  --json       以 JSON 输出 { file, ok, errors, summary }',
    '  -h, --help   显示本帮助',
    '',
    '退出码：0 = 校验通过；1 = 校验失败 / 文件不可读；2 = 参数错误',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = { file: null, json: false, help: false };
  for (const a of argv) {
    if (a === '--json') opts.json = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a.startsWith('--')) throw new Error(`未知参数：${a}`);
    else if (opts.file === null) opts.file = a;
    else throw new Error(`多余参数：${a}`);
  }
  return opts;
}

function displayPath(abs) {
  const rel = path.relative(process.cwd(), abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : abs;
}

/** CLI 入口（返回退出码，不直接调 process.exit，便于测试） */
export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`✗ [参数] ${err.message}`);
    console.error(usage());
    return 2;
  }
  if (opts.help) {
    console.log(usage());
    return 0;
  }

  const file = opts.file ? path.resolve(process.cwd(), opts.file) : DEFAULT_FILE;
  const shown = displayPath(file);

  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`✗ [文件] 无法读取 ${shown}：${err.message}`);
    return 1;
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    console.error(`✗ [文件] ${shown} 不是合法 JSON：${err.message}`);
    return 1;
  }

  const result = validatePicks(data);

  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ file: shown, ...result }, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }

  if (result.ok) {
    const { records, filledTN, pendingTN, quotes } = result.summary;
    console.log('✓ 校验通过');
    console.log(`  文件：${shown}`);
    console.log(`  数据：schema_version ${data.schema_version} · revision ${data.revision} · updated_at ${data.updated_at}`);
    console.log(`  摘要：记录 ${records} 条 · daily_quotes ${quotes} 条 · T+5 已填 ${filledTN} 项 · 未到期/待补 ${pendingTN} 项 · 错误 0`);
    return 0;
  }

  for (const line of result.errors) console.error(line);
  console.error(`✗ 校验失败：共 ${result.errors.length} 项错误（记录 ${result.summary.records} 条）`);
  return 1;
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === invokedPath) {
  process.exitCode = main();
}
