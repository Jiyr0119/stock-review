/**
 * views/history.js — 历史查询
 *
 * 筛选栏 + 表格 + CSV 导出（调 repo.exportCSV）。
 * 数据来自 repo.listTracks(filter)，派生字段只读展示。
 */
import {
  formatPrice, formatPct, formatFlowWan, formatCode, signClass, escapeHtml, today,
} from '../utils/format.js';

export function initHistory(ctx) {
  const { repo, toast } = ctx;
  const root = document.querySelector('[data-view="history"]');
  if (!root) return { refresh() {} };

  const defaultFrom = '2026-12-15';
  const defaultTo = today();

  root.innerHTML = `
    <div class="card">
      <div class="card-head"><div class="card-title">筛选条件</div><span class="card-sub" id="hist-count"></span></div>
      <div class="filters">
        <div class="f"><label class="field">开始日期</label><input type="date" id="hf-from" value="${defaultFrom}"></div>
        <div class="f"><label class="field">结束日期</label><input type="date" id="hf-to" value="${defaultTo}"></div>
        <div class="f"><label class="field">代码 / 名称</label><input type="text" id="hf-kw" placeholder="如 000823 或 超声"></div>
        <div class="f"><label class="field">涨跌</label><select id="hf-dir"><option value="">全部</option><option value="up">上涨</option><option value="down">下跌</option></select></div>
        <div class="f"><label class="field">资金流向</label><select id="hf-flow"><option value="">全部</option><option value="in">净流入</option><option value="out">净流出</option></select></div>
      </div>
      <div class="btn-row">
        <button class="btn primary" data-act="hf-query">查询</button>
        <button class="btn" data-act="hf-reset">重置</button>
        <button class="btn" data-act="hf-export">导出 CSV</button>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><div class="card-title">历史记录</div><span class="card-sub">数据源：本机 repository</span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>日期</th><th>代码</th><th>名称</th><th>入选价</th><th>收盘价</th><th>当日涨跌%</th><th>漂移pct</th><th>主力净流入(万)</th></tr></thead>
        <tbody id="hf-body"></tbody>
      </table></div>
      <div class="tfoot-note" id="hf-empty" style="display:none;color:var(--warn)">没有符合条件的记录，请调整筛选条件。</div>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  let currentRows = [];

  function readFilters() {
    return {
      date_from: $('hf-from').value,
      date_to: $('hf-to').value,
      keyword: $('hf-kw').value.trim().toLowerCase(),
      dir: $('hf-dir').value,
      flow: $('hf-flow').value,
    };
  }

  async function query() {
    const f = readFilters();
    const rows = await repo.listTracks({ date_from: f.date_from, date_to: f.date_to });
    currentRows = rows.filter((r) => {
      const code = formatCode(r.code).toLowerCase();
      const name = (r.name || '').toLowerCase();
      if (f.keyword && !code.includes(f.keyword) && !name.includes(f.keyword)) return false;
      if (f.dir === 'up' && !(Number(r.change_pct) > 0)) return false;
      if (f.dir === 'down' && !(Number(r.change_pct) < 0)) return false;
      if (f.flow === 'in' && !(Number(r.main_net_wan) > 0)) return false;
      if (f.flow === 'out' && !(Number(r.main_net_wan) < 0)) return false;
      return true;
    });
    render();
  }

  function render() {
    $('hf-body').innerHTML = currentRows.map((r) => `<tr>
      <td class="num">${escapeHtml(r.pick_date)}</td>
      <td class="num">${escapeHtml(formatCode(r.code))}</td>
      <td>${escapeHtml(r.name || '')}</td>
      <td class="num">${formatPrice(r.pick_price)}</td>
      <td class="num">${formatPrice(r.close_price)}</td>
      <td class="num ${signClass(r.change_pct)}">${formatPct(r.change_pct)}</td>
      <td class="num ${signClass(r.drift_pct)}">${formatPct(r.drift_pct)}</td>
      <td class="num ${signClass(r.main_net_wan)}">${formatFlowWan(r.main_net_wan)}</td>
    </tr>`).join('');
    $('hist-count').textContent = `共 ${currentRows.length} 条记录`;
    $('hf-empty').style.display = currentRows.length ? 'none' : 'block';
  }

  async function exportCSV() {
    const f = readFilters();
    try {
      const csv = await repo.exportCSV({ date_from: f.date_from, date_to: f.date_to });
      const blob = new Blob(['\uFEFF', csv.replace(/^\uFEFF/, '')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `选股跟踪_${f.date_from}_${f.date_to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(`已导出 ${currentRows.length} 条记录（CSV）`);
    } catch (err) {
      toast(`导出失败：${err.message}`, true);
    }
  }

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'hf-query') query().then(() => toast('筛选完成'));
    else if (act === 'hf-reset') {
      $('hf-from').value = defaultFrom;
      $('hf-to').value = defaultTo;
      $('hf-kw').value = '';
      $('hf-dir').value = '';
      $('hf-flow').value = '';
      query().then(() => toast('筛选条件已重置'));
    } else if (act === 'hf-export') exportCSV();
  });

  async function refresh() { await query(); }

  return { refresh };
}

export default initHistory;
