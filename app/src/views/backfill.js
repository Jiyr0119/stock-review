/**
 * views/backfill.js — T+5 回填（超短线仅跟踪 T+5）
 *
 * 按 target_date + status 扫描待回填项；四色徽章（未到期/待回填/已归档/待补充）；
 * 一键回填按钮调用 repo.backfillTN；每行提供手动填收益入口。
 * 关键：未取到行情时绝不编造收益，保持 null + 状态；回填基准 = 入选价（由数据层计算）。
 * 唯一 T+5 记录 status=filled 即「已归档 / 跟踪结束」，不再计入待回填待办。
 */
import {
  formatCode, formatPrice, formatPct, statusBadge, signClass, escapeHtml, today,
} from '../utils/format.js';
import { STATUS } from '../model/schema.js';

/** 超短线仅跟踪 T+5（数组常量，单一周期，勿扩展其他） */
const TNS = [5];

/** T+5 已回填的批次徽章：归档、跟踪结束 */
function archivedBadge() {
  return '<span class="badge badge--filled"><span class="badge-dot"></span>已归档 / 跟踪结束</span>';
}

function cellState(fp, targetDate, asOf) {
  if (!fp) return { key: STATUS.NOT_DUE, ret: null, tnClose: null };
  const status = fp.status;
  if (status === STATUS.FILLED || status === '已回填') {
    const ret = fp.tn_return !== null && fp.tn_return !== undefined ? fp.tn_return : fp.return_pct;
    return { key: STATUS.FILLED, ret, tnClose: fp.tn_close };
  }
  if (status === STATUS.MISSING || status === '待补充') {
    return { key: STATUS.MISSING, ret: null, tnClose: fp.tn_close };
  }
  // pending / not_due：以到期日 vs 基准日判定
  if (targetDate && asOf && targetDate > asOf) return { key: STATUS.NOT_DUE, ret: null, tnClose: null };
  return { key: STATUS.PENDING, ret: null, tnClose: null };
}

export function initBackfill(ctx) {
  const { repo, toast, notifyAll } = ctx;
  const root = document.querySelector('[data-view="backfill"]');
  if (!root) return { refresh() {} };

  root.innerHTML = `
    <div class="hint">
      超短线仅跟踪 <b>T+5</b>：按 <b>target_date + status</b> 扫描待回填项。收益基准 = 入选价，由数据层计算；未到期不预估、取数失败记为「待补充」，
      绝不编造。T+5 回填后该批次「已归档 / 跟踪结束」，不再计入待办。基准日：<b id="bf-asof"></b>。
    </div>
    <div class="card">
      <div class="card-head">
        <div class="card-title">回填进度</div>
        <button class="btn warn" data-act="bf-all">一键回填今日到期 T+5</button>
      </div>
      <div class="backfill-summary">
        <div class="sum-card"><div class="n up" id="bf-pending">0</div><div class="l">待回填待办（T+5）</div></div>
        <div class="sum-card"><div class="n down" id="bf-filled">0</div><div class="l">已归档 / 跟踪结束</div></div>
        <div class="sum-card"><div class="n muted" id="bf-notdue">0</div><div class="l">未到期（T+5）</div></div>
        <div class="sum-card"><div class="n" id="bf-missing" style="color:var(--purple)">0</div><div class="l">待补充（T+5）</div></div>
      </div>
      <div class="legend">
        <span><span class="badge badge--due"><span class="badge-dot"></span>未到期</span></span>
        <span><span class="badge badge--pending"><span class="badge-dot"></span>待回填</span></span>
        <span>${archivedBadge()}</span>
        <span><span class="badge badge--missing"><span class="badge-dot"></span>待补充</span></span>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><div class="card-title">选股跟踪 · T+5 状态</div><span class="card-sub">输入收盘价后点「回填 T+5」，或点顶部一键回填</span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>代码</th><th>名称</th><th>入选价</th><th>T+5</th><th>到期日</th><th>状态 / 收益</th><th>回填收盘价</th><th>操作</th></tr></thead>
        <tbody id="bf-body"></tbody>
      </table></div>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  let records = [];
  let asOf = today();

  function buildRows() {
    const out = [];
    for (const r of records) {
      const fpMap = r.forward_performance || {};
      for (const tn of TNS) {
        const fp = fpMap[tn] || fpMap[String(tn)] || fpMap[`T+${tn}`] || null;
        const targetDate = fp?.target_date || null;
        const st = cellState(fp, targetDate, asOf);
        out.push({ code: r.code, name: r.name, pickPrice: r.pick_price, pickDate: r.pick_date, tn, targetDate, ...st });
      }
    }
    return out;
  }

  function render() {
    const items = buildRows();
    const count = (k) => items.filter((x) => x.key === k).length;
    $('bf-asof').textContent = asOf;
    $('bf-pending').textContent = String(count(STATUS.PENDING));
    $('bf-filled').textContent = String(count(STATUS.FILLED));
    $('bf-notdue').textContent = String(count(STATUS.NOT_DUE));
    $('bf-missing').textContent = String(count(STATUS.MISSING));

    $('bf-body').innerHTML = items.map((x, i) => {
      const retText = x.key === STATUS.FILLED
        ? `<span class="${signClass(x.ret)}">${formatPct(x.ret)}</span>`
        : '<span class="dim">—</span>';
      // T+5 已回填即归档：跟踪结束，不在待回填待办内
      const badge = x.key === STATUS.FILLED ? archivedBadge() : statusBadge(x.key);
      const canFill = x.key === STATUS.PENDING;
      return `<tr>
        <td class="num">${escapeHtml(formatCode(x.code))}</td>
        <td>${escapeHtml(x.name || '')}</td>
        <td class="num">${formatPrice(x.pickPrice)}</td>
        <td class="num">T+${x.tn}</td>
        <td class="num">${escapeHtml(x.targetDate || '—')}</td>
        <td>${badge} <span style="margin-left:6px">${retText}</span></td>
        <td>${canFill ? `<input class="cell-input" type="number" step="0.01" data-i="${i}" placeholder="收盘价">` : '<span class="dim">—</span>'}</td>
        <td>${canFill ? `<button class="btn" data-act="bf-one" data-i="${i}">回填 T+5</button>` : ''}</td>
      </tr>`;
    }).join('');
    root._bfItems = items;
  }

  async function doBackfill(itemsToFill) {
    if (!itemsToFill.length) { toast('没有可回填的待办项', true); return; }
    let done = 0;
    for (const x of itemsToFill) {
      try {
        // quote_date 写该行 T+5 实际到期收盘日（targetDate），补录晚了也不挂到补录当天
        await repo.backfillTN({
          code: x.code, pick_date: x.pickDate, tn: x.tn,
          tn_close: x.tnClose, quote_date: x.targetDate || asOf,
        });
        done += 1;
      } catch (err) {
        toast(`回填 ${formatCode(x.code)} T+${x.tn} 失败：${err.message}`, true);
      }
    }
    if (done) {
      toast(`已归档 ${done} 条 T+5 收益（跟踪结束）`);
      await refresh();
      if (typeof notifyAll === 'function') notifyAll('backfill');
    }
  }

  function collectInput(i) {
    const input = $(`bf-body input[data-i="${i}"]`);
    const val = input ? Number(input.value) : NaN;
    return Number.isFinite(val) && val > 0 ? val : null;
  }

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'bf-one') {
      const i = Number(e.target.closest('[data-i]').dataset.i);
      const item = root._bfItems[i];
      const close = collectInput(i);
      if (close === null) { toast('请先输入有效的回填收盘价', true); return; }
      doBackfill([{ ...item, tnClose: close }]);
      return;
    }
    if (act === 'bf-all') {
      const items = (root._bfItems || [])
        .map((x, i) => ({ x, close: collectInput(i) }))
        .filter((o) => o.x.key === STATUS.PENDING && o.close !== null)
        .map((o) => ({ ...o.x, tnClose: o.close }));
      if (!items.length) { toast('请先为待回填项输入收盘价', true); return; }
      doBackfill(items);
    }
  });

  async function refresh() {
    records = await repo.listTracks();
    // 基准日一律取今天（真实自然日），与 matrix.js 以 fp.status 判定一致；
    // 不设「演示基准日」：未到期的 T+5 必须显示未到期，绝不提前变成待回填。
    asOf = today();
    render();
  }

  return { refresh };
}

export default initBackfill;
