/**
 * views/entry.js — 每日录入
 *
 * 职责：批量粘贴代码 → 生成表格；信号标签多选 / 板块 / 可信度 / 纪律价编辑；
 *       纪律价必填 + 至少 1 个信号标签才可保存；保存统一走 repo.createPick。
 * 红线：当日涨跌、漂移等派生字段只读，UI 不自行计算，直接展示 repository 返回值。
 */
import {
  formatPrice, formatPct, formatFlowWan, formatCode, signClass, escapeHtml, today,
} from '../utils/format.js';
import { syncPicks } from '../sync.js';
import { fetchSnapshot } from '../cloud.js';

const SIGNALS = ['放量突破', '板块催化', '资金流入', '回踩均线', '消息刺激', '龙头跟风', '待补充'];
const SECTORS = ['汽车零部件', '通用设备', '电子元件', '仪器仪表', '通信设备', '半导体', '医药生物', '新能源', '食品饮料', '待补充'];
const CREDIBLES = ['高', '中', '低', '待评估'];

export function initEntry(ctx) {
  const { repo, toast, notifyAll } = ctx;
  const root = document.querySelector('[data-view="entry"]');
  if (!root) return { refresh() {} };

  root.innerHTML = `
    <div class="hint">
      行情数字为首日真实数据；派生字段（当日涨跌、盘中→收盘漂移）由系统按统一口径计算，<b>只读</b>。
      信号标签、板块、纪律价请在右侧补全：标签至少 1 个、纪律价不为空才允许保存。
      本工具仅记录您自己的判断，不提供任何证券买卖建议。
    </div>
    <div class="grid-2">
      <div class="card">
        <div class="card-head"><div class="card-title">批量粘贴代码</div><span class="card-sub">一行一个，支持逗号 / 空格分隔</span></div>
        <textarea class="code-input" id="entry-codes" spellcheck="false" placeholder="603119\n000823"></textarea>
        <div class="btn-row">
          <button class="btn primary" data-act="gen">生成表格</button>
          <button class="btn" data-act="clear">清空</button>
          <button class="btn" data-act="pull">拉取今日推送</button>
          <span class="card-sub" id="entry-geninfo"></span>
        </div>
        <div class="tfoot-note" id="entry-syninfo" style="margin-top:8px"></div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title">编辑选中股票</div><span class="card-sub" id="entry-editing">点击左侧表格行切换</span></div>
        <label class="field">信号标签（可多选，≥1 必选）</label>
        <div class="chips" id="entry-chips"></div>
        <div class="spacer"></div>
        <div class="grid-2" style="gap:12px">
          <div><label class="field">板块归属</label><select id="entry-sector"></select></div>
          <div><label class="field">信号可信度</label><div class="radios" id="entry-cred"></div></div>
        </div>
        <div class="spacer"></div>
        <label class="field">本人执行纪律价（仅自查、非系统建议；必填）</label>
        <input type="text" id="entry-sell" class="num" placeholder="记录本人自查价，如 72.50">
      </div>
    </div>
    <div class="card">
      <div class="card-head">
        <div class="card-title">当日选股明细</div>
        <button class="btn warn" data-act="save">保存 <span id="entry-save-n">0</span> 条记录</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>代码</th><th>名称</th><th>入选价</th><th>收盘价</th>
          <th>当日涨跌%</th><th>10:06涨幅</th><th>漂移pct</th>
          <th>主力净流入(万)</th><th>信号标签</th><th>纪律价</th>
        </tr></thead>
        <tbody id="entry-body"></tbody>
      </table></div>
      <div class="tfoot-note">代码按字符串处理，保留前导零。漂移 = 收盘涨幅 − 10:06 时涨幅，由数据层计算，界面只读。</div>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  let rows = [];
  let selected = 0;
  let pickDate = today();

  function renderTable() {
    $('entry-body').innerHTML = rows.map((r, i) => `
      <tr data-i="${i}" class="${i === selected ? 'sel' : ''}">
        <td class="num">${escapeHtml(formatCode(r.code))}</td>
        <td>${escapeHtml(r.name || '')}</td>
        <td class="num">${formatPrice(r.pick_price)}</td>
        <td class="num">${formatPrice(r.close_price)}</td>
        <td class="num ${signClass(r.change_pct)}">${formatPct(r.change_pct)}</td>
        <td class="num ${signClass(r.entry_change_pct)}">${formatPct(r.entry_change_pct)}</td>
        <td class="num ${signClass(r.drift_pct)}">${formatPct(r.drift_pct)}</td>
        <td class="num ${signClass(r.main_net_wan)}">${formatFlowWan(r.main_net_wan)}</td>
        <td>${(r.signal_tags || []).map((t) => `<span class="tag-mini">${escapeHtml(t)}</span>`).join('') || '<span class="dim">待补充</span>'}</td>
        <td class="${r.plan_sell ? 'num' : 'dim'}">${r.plan_sell ? escapeHtml(r.plan_sell) : '待补充'}</td>
      </tr>`).join('');
    $('entry-save-n').textContent = String(rows.length);
    $('entry-geninfo').textContent = rows.length ? `当前表格 ${rows.length} 行` : '未生成表格';
  }

  function renderPanel() {
    const r = rows[selected];
    if (!r) {
      $('entry-editing').textContent = '暂无记录，请先生成表格';
      $('entry-chips').innerHTML = '';
      $('entry-cred').innerHTML = '';
      $('entry-sell').value = '';
      return;
    }
    $('entry-editing').textContent = `${formatCode(r.code)} · ${r.name || '未命名'}`;
    const tags = Array.isArray(r.signal_tags) ? r.signal_tags : [];
    $('entry-chips').innerHTML = SIGNALS.map((s) =>
      `<span class="chip ${tags.includes(s) ? 'on' : ''}" data-s="${s}">${s}</span>`).join('');
    $('entry-sector').innerHTML = ['', ...SECTORS].map((s) =>
      `<option value="${s}" ${s === (r.sector || '') ? 'selected' : ''}>${s || '请选择板块…'}</option>`).join('');
    $('entry-cred').innerHTML = CREDIBLES.map((c) =>
      `<span class="radio ${r.confidence === c ? 'on' : ''}" data-c="${c}">${c}</span>`).join('');
    $('entry-sell').value = r.plan_sell || '';
  }

  async function refresh() {
    rows = await repo.listTracks();
    pickDate = rows[0]?.pick_date || today();
    selected = Math.min(selected, Math.max(0, rows.length - 1));
    $('entry-codes').value = rows.map((r) => r.code).join('\n');
    renderTable();
    renderPanel();
  }

  // ---- 事件（委托绑定到 root，innerHTML 重建子元素后仍有效） ----
  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'gen') {
      const codes = $('entry-codes').value
        .split(/[\n,，\s]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{6}$/.test(s));
      if (!codes.length) { toast('未识别到有效的 6 位代码', true); return; }
      const byCode = new Map(rows.map((r) => [r.code, r]));
      rows = codes.map((code) => byCode.get(code) || {
        code, pick_date: pickDate, name: '', pick_price: null, close_price: null,
        change_pct: null, entry_change_pct: null, drift_pct: null,
        main_net_wan: null, turnover_pct: null, volume_ratio: null,
        signal_tags: [], sector: null, confidence: null, reason: null,
        plan_buy: null, plan_sell: null, actual_execution: null,
      });
      selected = 0;
      renderTable(); renderPanel();
      toast(`已生成 ${rows.length} 行（代码保留前导零）`);
      return;
    }
    if (act === 'clear') {
      $('entry-codes').value = '';
      toast('已清空粘贴区');
      return;
    }
    if (act === 'pull') {
      syncPicks(repo, { fetchData: fetchSnapshot }).then((result) => {
        const info = $('entry-syninfo');
        if (info) info.textContent = result.fetched
          ? `推送文件 ${result.updated_at || '未知时间'}：${result.message}`
          : result.message;
        toast(result.message, !result.fetched);
        return refresh().then(() => { if (notifyAll) notifyAll('entry'); });
      }).catch((err) => toast(`拉取失败：${err.message}`, true));
      return;
    }
    if (act === 'save') { save(); return; }

    const chip = e.target.closest('#entry-chips .chip');
    if (chip && rows[selected]) {
      const s = chip.dataset.s;
      const tags = Array.isArray(rows[selected].signal_tags) ? [...rows[selected].signal_tags] : [];
      rows[selected].signal_tags = tags.includes(s) ? tags.filter((x) => x !== s) : [...tags, s];
      renderPanel(); renderTable();
      return;
    }
    const radio = e.target.closest('#entry-cred .radio');
    if (radio && rows[selected]) {
      rows[selected].confidence = radio.dataset.c;
      renderPanel();
      return;
    }
    const tr = e.target.closest('#entry-body tr');
    if (tr && !e.target.closest('input')) {
      selected = Number(tr.dataset.i);
      renderTable(); renderPanel();
    }
  });

  root.addEventListener('input', (e) => {
    if (e.target.id === 'entry-sell' && rows[selected]) rows[selected].plan_sell = e.target.value;
  });
  root.addEventListener('change', (e) => {
    if (e.target.id === 'entry-sector' && rows[selected]) rows[selected].sector = e.target.value;
  });

  async function save() {
    if (!rows.length) { toast('表格为空，请先生成记录', true); return; }
    const bad = rows.findIndex((r) =>
      !String(r.plan_sell || '').trim()
      || !Array.isArray(r.signal_tags)
      || r.signal_tags.length === 0
      || !r.sector);
    if (bad >= 0) {
      selected = bad; renderTable(); renderPanel();
      toast(`${formatCode(rows[bad].code)} 缺少信号标签 / 板块 / 纪律价，无法保存`, true);
      return;
    }
    try {
      for (const r of rows) {
        await repo.createPick({
          code: r.code, pick_date: r.pick_date, name: r.name,
          pick_price: r.pick_price, close_price: r.close_price,
          change_pct: r.change_pct, entry_change_pct: r.entry_change_pct,
          main_net_wan: r.main_net_wan, turnover_pct: r.turnover_pct, volume_ratio: r.volume_ratio,
          signal_tags: r.signal_tags, sector: r.sector, confidence: r.confidence,
          reason: r.reason, plan_buy: r.plan_buy, plan_sell: r.plan_sell,
          actual_execution: r.actual_execution,
        });
      }
      toast(`已保存 ${rows.length} 条选股记录`);
      await refresh();
      if (typeof notifyAll === 'function') notifyAll('entry');
    } catch (err) {
      toast(`保存失败：${err.message}`, true);
    }
  }

  return { refresh };
}

export default initEntry;
