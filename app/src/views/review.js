/**
 * views/review.js — 当日复盘
 *
 * 30 秒结论卡（涨跌家数 / 平均漂移 / 资金合计，全部来自 repo 数据，不在 UI 编造）；
 * 四维度表格（T+5 单列，超短线只跟踪 T+5）；做对 / 做错 / 下次规则三文本框 → repo.saveReview(date, review)。
 * 复盘顺序红线：先写客观事实，再写判断（做对 / 做错），最后定规则；不用结论代替事实。
 */
import {
  formatPrice, formatPct, formatFlowWan, formatCode, signClass, escapeHtml,
} from '../utils/format.js';

export function initReview(ctx) {
  const { repo, toast } = ctx;
  const root = document.querySelector('[data-view="review"]');
  if (!root) return { refresh() {} };

  root.innerHTML = `
    <div class="hint">本工具仅记录您自己的判断，不提供任何证券买卖建议。</div>
    <div class="conclusion">
      <div class="concl-label">30 秒结论 · <span id="rv-date"></span></div>
      <div class="stats">
        <div class="stat"><div class="k">收盘涨跌家数</div><div class="v" id="rv-updown"></div><div class="s" id="rv-updown-s"></div></div>
        <div class="stat"><div class="k">平均盘中 → 收盘漂移</div><div class="v" id="rv-drift"></div><div class="s" id="rv-drift-s"></div></div>
        <div class="stat"><div class="k">主力资金合计</div><div class="v" id="rv-flow"></div><div class="s" id="rv-flow-s"></div></div>
      </div>
      <div class="lesson" id="rv-lesson"></div>
    </div>

    <div class="card">
      <div class="card-head"><div class="card-title">四维度明细</div><span class="card-sub">点击切换维度</span></div>
      <div class="subtabs" id="rv-subtabs">
        <div class="subtab on" data-sub="s1">① 当日表现</div>
        <div class="subtab" data-sub="s2">② T+5 表现</div>
        <div class="subtab" data-sub="s3">③ 理由与信号</div>
        <div class="subtab" data-sub="s4">④ 资金与执行纪律价</div>
      </div>
      <div class="subview on" id="s1"><div class="table-wrap"><table>
        <thead><tr><th>代码</th><th>名称</th><th>入选价</th><th>收盘价</th><th>当日涨跌%</th><th>漂移pct</th><th>量比</th><th>换手%</th></tr></thead>
        <tbody id="rv-body1"></tbody></table></div></div>
      <div class="subview" id="s2"><div class="table-wrap"><table>
        <thead><tr><th>代码</th><th>名称</th><th>入选价</th><th>T+5 收益%</th></tr></thead>
        <tbody id="rv-body2"></tbody></table></div></div>
      <div class="subview" id="s3"><div class="table-wrap"><table>
        <thead><tr><th>代码</th><th>名称</th><th>选股理由</th><th>板块归属</th><th>触发信号</th><th>可信度</th></tr></thead>
        <tbody id="rv-body3"></tbody></table></div></div>
      <div class="subview" id="s4"><div class="table-wrap"><table>
        <thead><tr><th>代码</th><th>名称</th><th>主力净流入(万)</th><th>本人执行纪律价</th><th>本人纪律价</th><th>实际执行</th></tr></thead>
        <tbody id="rv-body4"></tbody></table></div></div>
    </div>

    <div class="card">
      <div class="card-head"><div class="card-title">今日复盘笔记</div><span class="card-sub">先写事实，再写判断 · 人写三句，不可自动化 · 可编辑</span></div>
      <div class="hint" style="margin:0 0 12px">复盘顺序：<b>先写客观事实</b>（发生了什么、价位 / 量能 / 信号是多少），<b>再写判断</b>（做对 / 做错），最后定下次规则。事实与判断分开写，不用结论代替记录。</div>
      <div class="note-grid">
        <div class="note-box n1"><label>✓ 做对了什么 <span class="dim">（先陈述事实，再说明为何做对）</span></label><textarea id="rv-good" placeholder="先写事实：如「入选价 X、开盘量比 Y、触发 Z 信号」；再写判断：为何做对"></textarea></div>
        <div class="note-box n2"><label>✕ 做错了什么 <span class="dim">（先陈述事实，再说明为何做错）</span></label><textarea id="rv-bad" placeholder="先写事实：如「追高买入价 X、当日回落 Y%」；再写判断：为何做错"></textarea></div>
        <div class="note-box n3"><label>→ 下次要改的一条规则</label><textarea id="rv-rule" placeholder="基于上面的事实与判断，定一条可执行规则"></textarea></div>
      </div>
      <div class="btn-row"><button class="btn primary" data-act="save-review">保存复盘</button></div>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  let day = '';

  function fpReturn(r, n) {
    const fp = r.forward_performance || {};
    const t = fp[n] || fp[String(n)] || fp[`T+${n}`] || {};
    const v = t.tn_return !== null && t.tn_return !== undefined ? t.tn_return : t.return_pct;
    return v === null || v === undefined ? null : v;
  }

  function renderConclusion(rows) {
    const ups = rows.filter((r) => Number(r.change_pct) > 0).length;
    const downs = rows.filter((r) => Number(r.change_pct) < 0).length;
    const withDrift = rows.filter((r) => typeof r.drift_pct === 'number');
    const avgDrift = withDrift.length
      ? withDrift.reduce((s, r) => s + Number(r.drift_pct), 0) / withDrift.length
      : null;
    const withFlow = rows.filter((r) => typeof r.main_net_wan === 'number');
    const flowSum = withFlow.reduce((s, r) => s + Number(r.main_net_wan), 0);

    $('rv-date').textContent = day || '—';
    $('rv-updown').innerHTML = `<span class="up">${ups} 涨</span> <span class="dim">/</span> <span class="down">${downs} 跌</span>`;
    $('rv-updown-s').textContent = `共 ${rows.length} 只有效记录`;
    $('rv-drift').innerHTML = `<span class="${signClass(avgDrift)}">${formatPct(avgDrift)}</span> <span class="unit">pct</span>`;
    $('rv-drift-s').textContent = avgDrift === null ? '无有效样本' : '漂移 = 收盘涨幅 − 入选时点涨幅（只读派生）';
    $('rv-flow').innerHTML = `<span class="${signClass(flowSum)}">${formatPct(flowSum / 10000)}</span> <span class="unit">亿</span>`;
    $('rv-flow-s').textContent = `合计 ${formatFlowWan(flowSum)} 万 · ${withFlow.length} 只有数据`;
    $('rv-lesson').innerHTML = avgDrift !== null && avgDrift < 0
      ? '<b>最大教训：</b>盘中普遍回落，早盘追高在本组样本中表现较弱——仅为已发生记录的客观统计，不构成操作建议。'
      : '<b>提示：</b>可结合样本量查看漂移方向——仅为已发生记录的客观统计，不构成操作建议。';
  }

  function renderTables(rows) {
    $('rv-body1').innerHTML = rows.map((r) => `<tr>
      <td class="num">${escapeHtml(formatCode(r.code))}</td><td>${escapeHtml(r.name || '')}</td>
      <td class="num">${formatPrice(r.pick_price)}</td><td class="num">${formatPrice(r.close_price)}</td>
      <td class="num ${signClass(r.change_pct)}">${formatPct(r.change_pct)}</td>
      <td class="num ${signClass(r.drift_pct)}">${formatPct(r.drift_pct)}</td>
      <td class="num">${formatPrice(r.volume_ratio)}</td><td class="num">${formatPrice(r.turnover_pct)}</td></tr>`).join('');

    $('rv-body2').innerHTML = rows.map((r) => {
      const c = (n) => {
        const v = fpReturn(r, n);
        return `<td class="num ${signClass(v)}">${formatPct(v)}</td>`;
      };
      return `<tr><td class="num">${escapeHtml(formatCode(r.code))}</td><td>${escapeHtml(r.name || '')}</td>
        <td class="num">${formatPrice(r.pick_price)}</td>${c(5)}</tr>`;
    }).join('');

    $('rv-body3').innerHTML = rows.map((r) => `<tr>
      <td class="num">${escapeHtml(formatCode(r.code))}</td><td>${escapeHtml(r.name || '')}</td>
      <td>${escapeHtml(r.reason || '待补充')}</td>
      <td>${escapeHtml(r.sector || '待补充')}</td>
      <td>${(r.signal_tags || []).map((t) => escapeHtml(t)).join(' / ') || '<span class="dim">待补充</span>'}</td>
      <td>${escapeHtml(r.confidence || '待评估')}</td></tr>`).join('');

    $('rv-body4').innerHTML = rows.map((r) => `<tr>
      <td class="num">${escapeHtml(formatCode(r.code))}</td><td>${escapeHtml(r.name || '')}</td>
      <td class="num ${signClass(r.main_net_wan)}">${formatFlowWan(r.main_net_wan)}</td>
      <td>${escapeHtml(r.plan_buy || '未设')}</td>
      <td>${escapeHtml(r.plan_sell || '未设')}</td>
      <td>${escapeHtml(r.actual_execution || '待补充')}</td></tr>`).join('');
  }

  /**
   * 从 repo.listReviews(date) 回填已保存复盘（ROB-01）。
   * 数据层 listReviews 可能尚未落盘（并行开发中）或抛「未实现」——用可选调用 +
   * try/catch 静默降级，命中则写文本框并返回 true，绝不写死成恒为 null。
   * 字段契约与 saveReview 落库一致：did_right / did_wrong / next_rule。
   */
  async function fillNotes(date) {
    if (!date || typeof repo.listReviews !== 'function') return false;
    try {
      const list = await repo.listReviews(date);
      const rec = Array.isArray(list) ? list[0] : null;
      if (!rec) return false;
      $('rv-good').value = rec.did_right ?? '';
      $('rv-bad').value = rec.did_wrong ?? '';
      $('rv-rule').value = rec.next_rule ?? '';
      return true;
    } catch (_) {
      return false; // 未实现 / 读取失败：保持降级，不影响其余视图渲染
    }
  }

  async function refresh() {
    const all = await repo.listTracks();
    day = all[0]?.pick_date || '';
    const rows = all.filter((r) => r.pick_date === day);
    renderConclusion(rows);
    renderTables(rows);

    // 回填已保存的复盘笔记：先清空避免串日残留，再按日期读回（ROB-01）
    $('rv-good').value = '';
    $('rv-bad').value = '';
    $('rv-rule').value = '';
    await fillNotes(day);
  }

  root.addEventListener('click', (e) => {
    const t = e.target.closest('#rv-subtabs .subtab');
    if (t) {
      root.querySelectorAll('#rv-subtabs .subtab').forEach((x) => x.classList.remove('on'));
      root.querySelectorAll('.subview').forEach((x) => x.classList.remove('on'));
      t.classList.add('on');
      $(t.dataset.sub).classList.add('on');
      return;
    }
    if (e.target.closest('[data-act="save-review"]')) {
      if (!$('rv-good').value.trim() || !$('rv-bad').value.trim() || !$('rv-rule').value.trim()) {
        toast('复盘笔记未填满：请先写事实，再补做对 / 做错 / 下次规则', true);
        return;
      }
      repo.saveReview(day, {
        conclusion: $('rv-lesson').textContent.replace(/^最大教训：|^提示：/, '').trim(),
        did_right: $('rv-good').value,
        did_wrong: $('rv-bad').value,
        next_rule: $('rv-rule').value,
      }).then(async () => {
        // 保存后立即回填，不依赖下次刷新（ROB-01）
        await fillNotes(day);
        toast('复盘已保存（先事实 → 后判断 → 再规则）');
      }).catch((err) => toast(`保存失败：${err.message}`, true));
    }
  });

  return { refresh };
}

export default initReview;
