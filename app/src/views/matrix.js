/**
 * views/matrix.js — T+5 矩阵（Ledger 账册美学）
 *
 * 行 = 选股批次（按 pick_date 分组，可折叠；组内每只股票一行）
 * 列 = T+5（超短线仅跟踪 T+5 单列）
 *
 * 数据口径红线：
 *   - 收益基准 = 入选价 pick_price，tn_return 由数据层算好，UI 只读直接读
 *   - 未到期 / 待回填 / 待补充一律显示「—」，绝不编造收益
 *   - T+5 已回填的批次显示「已归档 / 跟踪结束」，保留该格历史收益供归档查询
 *   - 代码保留前导零；两位小数；涨红跌绿
 *
 * ctx = { repo, toast, notifyAll? }；返回 { refresh() }
 */
import {
  formatCode, formatPrice, formatPct, statusBadge, signClass, escapeHtml, today,
} from '../utils/format.js';
import { STATUS } from '../model/schema.js';
import { getTargetDate } from '../model/trading-calendar.js';

/** 注入本组件专属的浅色变量与样式（scoped 在 .mx-root 内，不改其他文件） */
function injectStyles() {
  if (document.getElementById('mx-theme')) return;
  const css = `
  .mx-root{
    --mx-bg:#ffffff;--mx-raised:#fafafa;--mx-line:#f0f0f0;
    --mx-ink:#1f1f1f;--mx-ink-2:#595959;--mx-ink-3:#8c8c8c;
    --mx-brass:#1677ff;--mx-brass-dim:rgba(22,119,255,.08);
    --mx-up:#ff4d4f;--mx-down:#52c41a;--mx-flat:#8c8c8c;
    --mx-serif:"Songti SC","STSong","Noto Serif SC",Georgia,serif;
    --mx-sans:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
    --mx-mono:"SF Mono","JetBrains Mono","Menlo","Consolas",monospace;
    color:var(--mx-ink);font-family:var(--mx-sans);font-size:13px;
    background:var(--mx-bg);border:1px solid var(--mx-line);border-radius:2px;
    padding:28px 30px 34px;position:relative;overflow:hidden;
  }
  .mx-root::before{content:"";position:absolute;left:0;top:0;bottom:0;width:2px;background:var(--mx-brass)}
  .mx-root .up{color:var(--mx-up)}.mx-root .down{color:var(--mx-down)}
  .mx-root .muted{color:var(--mx-flat)}.mx-root .dim{color:var(--mx-ink-3)}
  .mx-head{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;flex-wrap:wrap;
    padding-bottom:18px;border-bottom:1px solid var(--mx-line)}
  .mx-eyebrow{font-family:var(--mx-mono);font-size:11px;letter-spacing:1.4px;color:var(--mx-brass);margin-bottom:8px}
  .mx-title{font-family:var(--mx-serif);font-size:24px;font-weight:600;margin:0 0 6px;color:var(--mx-ink)}
  .mx-sub{margin:0;font-size:12px;color:var(--mx-ink-2);max-width:560px;line-height:1.7}
  .mx-legend{display:flex;flex-direction:column;gap:7px;font-size:11px;color:var(--mx-ink-2)}
  .mx-legend-row{display:flex;align-items:center;gap:8px}
  .mx-legend-row .badge{transform:scale(.92);transform-origin:left center}
  .mx-note{font-size:11px;color:var(--mx-ink-3);padding:12px 0 18px;line-height:1.7}
  .mx-note b{color:var(--mx-brass);font-weight:600}
  .mx-table-wrap{overflow-x:auto;border-top:1px solid var(--mx-line)}
  .mx-table{width:100%;border-collapse:collapse;min-width:560px;font-size:13px}
  .mx-table th,.mx-table td{border-bottom:1px solid var(--mx-line);padding:10px 14px;white-space:nowrap}
  .mx-table thead th{font-family:var(--mx-mono);font-size:11px;font-weight:600;letter-spacing:.6px;
    color:var(--mx-ink-2);text-align:center;position:relative;background:var(--mx-bg)}
  .mx-table thead th:first-child{text-align:left}
  .mx-table thead th::after{content:"";position:absolute;left:14px;right:14px;bottom:-1px;height:1px;background:var(--mx-brass)}
  .mx-cell-label{position:sticky;left:0;z-index:2;background:var(--mx-raised);text-align:left;min-width:190px}
  thead .mx-cell-label{background:var(--mx-bg);z-index:3}
  .mx-code{font-family:var(--mx-mono);color:var(--mx-brass);font-size:12px;letter-spacing:.5px}
  .mx-name{margin-left:10px;color:var(--mx-ink)}
  .mx-stock:hover td,.mx-stock:hover .mx-cell-label{background:var(--mx-brass-dim)}
  .mx-stock:hover .mx-cell-label{box-shadow:inset 2px 0 0 var(--mx-brass)}
  .mx-group-head td{background:var(--mx-bg);cursor:pointer;user-select:none;padding:12px 14px}
  .mx-group-head:hover td{background:var(--mx-raised)}
  .mx-caret{display:inline-block;width:12px;color:var(--mx-brass);font-family:var(--mx-mono);transition:transform .2s ease-out}
  .mx-group-body.is-collapsed .mx-caret{transform:rotate(-90deg)}
  .mx-group-date{font-family:var(--mx-mono);font-size:13px;color:var(--mx-ink);letter-spacing:.5px}
  .mx-group-tag{font-size:11px;color:var(--mx-ink-3);margin-left:10px;border:1px solid var(--mx-line);padding:1px 7px;border-radius:2px}
  .mx-group-meta{font-family:var(--mx-mono);font-size:11px;color:var(--mx-ink-3);margin-left:14px}
  .mx-group-progress{float:right;font-family:var(--mx-mono);font-size:11px;color:var(--mx-brass)}
  .mx-group-body.is-collapsed .mx-stock,.mx-group-body.is-collapsed .mx-group-sum{display:none}
  .mx-group-sum td{background:var(--mx-bg);font-family:var(--mx-mono);font-size:11px;color:var(--mx-ink-3)}
  .mx-group-sum .mx-cell-label{color:var(--mx-ink-2)}
  .mx-grid-cell{text-align:center;min-width:96px}
  .mx-value{display:block;font-family:var(--mx-mono);font-variant-numeric:tabular-nums;font-size:14px;font-weight:600;line-height:1.3}
  .mx-value--dash{color:var(--mx-ink-3);font-weight:400}
  .mx-cell-badge{display:block;margin-top:4px}
  .mx-target{display:block;font-family:var(--mx-mono);font-size:10px;color:var(--mx-ink-3);margin-top:3px}
  .mx-cell--action{cursor:pointer}
  .mx-cell--action:hover{background:var(--mx-brass-dim)}
  .mx-cell--action .mx-target{color:var(--mx-brass)}
  .mx-empty{padding:56px 20px;text-align:center;color:var(--mx-ink-2)}
  .mx-empty-mark{font-family:var(--mx-mono);font-size:34px;color:var(--mx-brass);letter-spacing:3px;margin-bottom:14px}
  .mx-empty h3{font-family:var(--mx-serif);font-size:17px;color:var(--mx-ink);font-weight:600;margin:0 0 10px}
  .mx-empty p{font-size:12px;line-height:1.8;margin:4px 0;color:var(--mx-ink-3)}
  .mx-empty p b{color:var(--mx-brass)}
  `;
  const style = document.createElement('style');
  style.id = 'mx-theme';
  style.textContent = css;
  document.head.appendChild(style);
}

/** T+5 已回填 → 批次归档、跟踪结束（历史收益保留供查询） */
function archivedBadge() {
  return '<span class="badge badge--filled" title="已归档 / 跟踪结束"><span class="badge-dot"></span>已归档</span>';
}

/** 读数据层已算好的格子状态；UI 不自行计算收益 */
function cellState(fp, pickDate, tn) {
  const targetDate = (fp && fp.target_date) || getTargetDate(pickDate, tn);
  if (!fp) return { key: STATUS.NOT_DUE, targetDate, ret: null };
  const st = fp.status;
  if (st === STATUS.FILLED || st === '已回填') {
    const ret = (fp.tn_return !== null && fp.tn_return !== undefined)
      ? fp.tn_return : (fp.return_pct !== undefined ? fp.return_pct : null);
    return { key: STATUS.FILLED, targetDate, ret };
  }
  if (st === STATUS.MISSING || st === '待补充') return { key: STATUS.MISSING, targetDate, ret: null };
  if (st === STATUS.PENDING || st === '待回填') return { key: STATUS.PENDING, targetDate, ret: null };
  return { key: STATUS.NOT_DUE, targetDate, ret: null };
}

export function initMatrix(ctx) {
  const { repo, toast, notifyAll } = ctx || {};
  const root = document.querySelector('[data-view="matrix"]');
  if (!root) return { refresh() {} };

  injectStyles();

  // 超短线仅跟踪 T+5 单列
  const TNS = [5];
  root.innerHTML = `
    <div class="mx-root">
      <div class="mx-head">
        <div>
          <div class="mx-eyebrow">04 / MATRIX</div>
          <h2 class="mx-title">T+5 延续性矩阵</h2>
          <p class="mx-sub">按选股批次成行，仅 T+5 一列（超短线只跟踪 T+5）。点批次标题折叠或展开；未到期的格子只给目标日期，不预估收益。</p>
        </div>
        <div class="mx-legend">
          <div class="mx-legend-row">${statusBadge(STATUS.NOT_DUE)}<span>尚未到目标交易日</span></div>
          <div class="mx-legend-row">${statusBadge(STATUS.PENDING)}<span>已到期，待填收盘价（可点格子回填）</span></div>
          <div class="mx-legend-row">${archivedBadge()}<span>已归档 / 跟踪结束，保留 T+5 历史收益供查询</span></div>
          <div class="mx-legend-row">${statusBadge(STATUS.MISSING)}<span>取数失败 / 需人工补充</span></div>
        </div>
      </div>
      <div class="mx-note">收益基准 = <b>入选价 pick_price</b>，由数据层计算、UI 只读；未到期一律留空「—」，<b>绝不编造收益</b>。T+5 已回填的批次显示「<b>已归档 / 跟踪结束</b>」，历史收益保留供归档查询。</div>
      <div class="mx-table-wrap" id="mx-wrap">
        <table class="mx-table">
          <thead><tr>
            <th class="mx-cell-label">选股标的</th>
            <th>T+5</th>
          </tr></thead>
          <tbody id="mx-body"></tbody>
        </table>
      </div>
      <div class="mx-empty" id="mx-empty" style="display:none">
        <div class="mx-empty-mark">T + 5</div>
        <h3>还没有可复盘的选股批次</h3>
        <p>在「每日录入」写入选股后，这里会按批次展开成矩阵：</p>
        <p>行是每一次选股，列是 <b>T+5</b> 的延续表现（超短线只跟踪 T+5）。</p>
        <p>未到期的格子显示目标日期与「未到期」，<b>不会预估收益</b>。</p>
      </div>
    </div>`;

  // $ 只接不带 # 的 id；内部统一补 '#'
  const $ = (id) => root.querySelector(`#${id}`);
  let records = [];
  const collapsed = new Set();

  function renderCell(cell, code, pickDate, tn) {
    if (cell.key === STATUS.FILLED) {
      // 保留 T+5 历史收益供归档查询；批次标记为已归档 / 跟踪结束
      const retText = cell.ret === null
        ? '<span class="mx-value mx-value--dash">—</span>'
        : `<span class="mx-value ${signClass(cell.ret)}">${escapeHtml(formatPct(cell.ret))}</span>`;
      return `<td class="mx-grid-cell">${retText}<span class="mx-cell-badge">${archivedBadge()}</span></td>`;
    }
    const attrs = cell.key === STATUS.PENDING
      ? ` class="mx-grid-cell mx-cell--action" data-act="mx-fill" data-code="${escapeHtml(code)}" data-pick="${escapeHtml(pickDate)}" data-tn="${tn}" title="点击回填 T+5 收盘价"`
      : ' class="mx-grid-cell"';
    // 未到期 / 待回填 / 待补充：一律「—」，绝不出现数字
    return `<td${attrs}>
      <span class="mx-value mx-value--dash">—</span>
      <span class="mx-cell-badge">${statusBadge(cell.key)}</span>
      <span class="mx-target">到期 ${escapeHtml(cell.targetDate || '—')}</span>
    </td>`;
  }

  function renderGroup(date, rows) {
    const isCollapsed = collapsed.has(date);
    const cells = rows.flatMap((r) => TNS.map((tn) => cellState(
      (r.forward_performance || {})[tn] || (r.forward_performance || {})[String(tn)] || null,
      r.pick_date, tn,
    )));
    const total = rows.length * TNS.length;
    const filled = cells.filter((c) => c.key === STATUS.FILLED).length;
    const perTn = TNS.map((tn) => {
      const col = rows.map((r) => cellState(
        (r.forward_performance || {})[tn] || (r.forward_performance || {})[String(tn)] || null,
        r.pick_date, tn,
      ));
      return col.filter((c) => c.key === STATUS.FILLED).length;
    });
    const targets = TNS.map((tn) => `T+${tn} ${getTargetDate(date, tn)}`).join(' · ');

    const stockRows = rows.map((r) => {
      const fp = r.forward_performance || {};
      const code = formatCode(r.code);
      return `<tr class="mx-stock">
        <td class="mx-cell-label"><span class="mx-code">${escapeHtml(code)}</span><span class="mx-name">${escapeHtml(r.name || '')}</span></td>
        ${TNS.map((tn) => renderCell(
          cellState(fp[tn] || fp[String(tn)] || null, r.pick_date, tn), code, r.pick_date, tn,
        )).join('')}
      </tr>`;
    }).join('');

    return `<tbody class="mx-group-body${isCollapsed ? ' is-collapsed' : ''}" data-group="${escapeHtml(date)}">
      <tr class="mx-group-head" data-act="mx-toggle" data-group="${escapeHtml(date)}">
        <td colspan="2">
          <span class="mx-caret">▾</span>
          <span class="mx-group-date">${escapeHtml(date)}</span>
          <span class="mx-group-tag">选股批次</span>
          <span class="mx-group-meta">${rows.length} 只 · 到期 ${escapeHtml(targets)}</span>
          <span class="mx-group-progress">已归档 ${filled}/${total}</span>
        </td>
      </tr>
      ${stockRows}
      <tr class="mx-group-sum">
        <td class="mx-cell-label">该批次已归档 ${filled}/${total} · 入选价 ${escapeHtml(formatPrice(rows[0].pick_price))}</td>
        ${perTn.map((n) => `<td class="mx-grid-cell">${n}/${rows.length}</td>`).join('')}
      </tr>
    </tbody>`;
  }

  function render() {
    const wrap = $('mx-wrap');
    const empty = $('mx-empty');
    if (!records.length) {
      wrap.style.display = 'none';
      empty.style.display = 'block';
      return;
    }
    wrap.style.display = 'block';
    empty.style.display = 'none';

    // listTracks 已按 pick_date 降序、code 升序排好；此处仅按 pick_date 聚合
    const groups = [];
    const byDate = new Map();
    for (const r of records) {
      const d = r.pick_date;
      if (!byDate.has(d)) { byDate.set(d, []); groups.push(d); }
      byDate.get(d).push(r);
    }
    $('mx-body').innerHTML = groups.map((d) => renderGroup(d, byDate.get(d))).join('');
  }

  /** 点「待回填」格子：手填收盘价 → 调 repo.backfillTN（保持数据契约） */
  async function fillCell(code, pickDate, tn) {
    const fpRow = records.find((r) => formatCode(r.code) === code && r.pick_date === pickDate);
    const fp = fpRow && ((fpRow.forward_performance || {})[tn] || (fpRow.forward_performance || {})[String(tn)]);
    const targetDate = (fp && fp.target_date) || getTargetDate(pickDate, tn);
    const answer = window.prompt(
      `${code}  T+${tn} 回填\n目标日期：${targetDate}\n请输入该日收盘价（取消则不做任何改动）：`,
      '',
    );
    if (answer === null) return;
    const close = Number(String(answer).trim());
    if (!Number.isFinite(close) || close <= 0) { toast('请输入有效的收盘价', true); return; }
    try {
      // quote_date 写该格 T+5 到期收盘日（targetDate），补录晚了也不挂到补录当天
      await repo.backfillTN({ code, pick_date: pickDate, tn, tn_close: close, quote_date: targetDate || today() });
      toast(`${code} T+${tn} 已归档（跟踪结束）`);
      await refresh();
      if (typeof notifyAll === 'function') notifyAll('matrix');
    } catch (err) {
      toast(`回填失败：${err?.message || err}`, true);
    }
  }

  root.addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-act="mx-toggle"]');
    if (toggle) {
      const date = toggle.dataset.group;
      if (collapsed.has(date)) collapsed.delete(date); else collapsed.add(date);
      render();
      return;
    }
    const fill = e.target.closest('[data-act="mx-fill"]');
    if (fill) {
      const { code, pick, tn } = fill.dataset;
      fillCell(code, pick, Number(tn));
    }
  });

  async function refresh() {
    records = await repo.listTracks();
    render();
  }

  return { refresh };
}

export default initMatrix;
