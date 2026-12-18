/**
 * views/dashboard.js — 统计看板（ECharts 六图，统一 T+5 口径）
 *
 * 数据源：repo.getStats()。空值 / 未到期 / retroactive 一律由 model 层聚合时排除；
 *         视图只读取已聚合结果，不在视图侧再做过滤或反推，确保口径一致。
 * 每图必标样本量 n；n<5 提示样本有限；每图均注明不构成投资建议。
 * 配色：中国股市习惯，涨=红(--color-up)，跌=绿(--color-down)。深色主题默认。
 * ECharts 从本地 vendor 加载（SEC-01：不依赖远程 CDN，配合 CSP script-src 'self'）；
 * 加载失败给出降级提示（不抛错、不阻断其它视图）。
 *
 * 合规：所有图形均为「本人历史记录的客观回顾」，只使用「上涨次数占比」，
 *      不写暗示收益承诺或操作建议的倾向性表述；不基于统计给出任何操作建议。
 */
import { formatPct, escapeHtml } from '../utils/format.js';

/** 本地 ECharts（相对文档根；index.html 位于 app/）；sha384 与 vendor 文件一致，防篡改 */
const ECHARTS_LOCAL = './vendor/echarts.min.js';
const ECHARTS_SRI = 'sha384-Mx5lkUEQPM1pOJCwFtUICyX45KNojXbkWdYhkKUKsbv391mavbfoAmONbzkgYPzR';
const SMALL_N = 5;
const SMALL_N_TIP = '样本不足，不下结论';
const COMPLIANCE_NOTE = '样本有限，仅反映本人历史记录，不构成投资建议';

const CHART_DEFS = [
  { id: 'chart-winrate', num: '①', title: 'T+5 上涨次数占比', q: '持有到第 5 个交易日，历史记录中上涨次数所占比例（仅回顾过往）', note: '仅为上涨次数占比的历史回顾，不代表未来表现' },
  { id: 'chart-avg-return', num: '②', title: '按选股日期的 T+5 平均收益趋势', q: '各选股日期对应的 T+5 平均收益（单系列，仅回顾过往）' },
  { id: 'chart-flow-return', num: '③', title: '资金流向分组 vs T+5 收益', q: '按资金流向分组的 T+5 历史平均收益（仅回顾过往）' },
  { id: 'chart-drift', num: '④', title: '盘中→收盘漂移分布', q: '早盘选中的股票到收盘的历史漂移分布' },
  { id: 'chart-tag-winrate', num: '⑤', title: '信号标签的 T+5 上涨次数分布', q: '各信号标签的 T+5 上涨次数（按标签名排列，不排序）', note: '仅按标签名平铺展示，不代表任何标签更有效' },
  { id: 'chart-sector', num: '⑥', title: '板块 T+5 收益对比', q: '各板块 T+5 历史平均收益的客观分布（仅回顾过往）' },
];

/** 动态加载本地 ECharts（SEC-01：仅同源，无远程兜底），返回 Promise<boolean>（成功/失败），不抛错 */
function loadECharts() {
  if (window.echarts) return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement('script');
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    s.src = ECHARTS_LOCAL;
    s.integrity = ECHARTS_SRI;
    s.onload = () => done(Boolean(window.echarts));
    s.onerror = () => done(false);
    setTimeout(() => done(Boolean(window.echarts)), 5000);
    document.head.appendChild(s);
  });
}

/** 从 CSS 变量取色；取不到时给深色兜底（避免写死 hex 依赖白底） */
function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name);
  return (v && v.trim()) || fallback;
}

/** 取第一个数组型字段：兼容 model 层字段别名，不改变任何数据计算 */
function firstArray(...vals) {
  for (const v of vals) if (Array.isArray(v)) return v;
  return [];
}

/** 读取 model 层已过滤 retroactive / 空值的 T+5 聚合；视图不做任何二次过滤 */
function readT5(stats) {
  if (!stats) return null;
  return stats.t5 ?? stats.win_rate?.[5] ?? stats.win_rate?.['5'] ?? stats.win_rate?.['T+5'] ?? stats.win_rate?.t5 ?? null;
}

export function initDashboard(ctx) {
  const { repo } = ctx;
  const root = document.querySelector('[data-view="dashboard"]');
  if (!root) return { refresh() {}, show() {} };

  root.innerHTML = `
    <div class="hint">
      看板 6 图数据来自 <code class="inline">getStats()</code>，<b>空值不计入</b>，每图标注样本量 <b>n</b>。
      涨=红、跌=绿。超短线仅回顾 <b>T+5</b>：T+5 回填后相关图自动更新；未到期时上涨次数占比/平均收益 n=0。
      <b>本看板仅为本人历史记录的客观回顾，样本有限，n&lt;5 不下结论，不构成投资建议。</b>
    </div>
    <div id="echarts-status"></div>
    <div class="card" id="review-insights" style="margin-bottom:12px">
      <div class="chart-head"><div class="chart-title"><span>◎</span>我的复盘洞察（仅本人记录回顾）</div></div>
      <div id="insight-body" style="padding:10px 12px;font-size:12px;line-height:1.8;color:var(--color-text-muted,#8c8c8c)">样本不足，暂不归纳。</div>
    </div>
    <div class="grid-charts" id="charts-grid">
      ${CHART_DEFS.map((c) => `
        <div class="card chart-card">
          <div class="chart-head">
            <div class="chart-title"><span>${c.num}</span>${c.title}</div>
            <span class="chart-tag" id="tag-${c.id}">n=0</span>
          </div>
          <div class="chart-body" id="chart-${c.id}"></div>
          <div class="chart-q"><b>回答什么问题：</b>${c.q} <span id="n-${c.id}"></span>${c.note ? `<div class="chart-note" style="margin-top:6px;padding-left:8px;border-left:2px solid var(--brass, #1677ff);color:var(--warn, #fa8c16);font-size:11px;line-height:1.6">${escapeHtml(c.note)}</div>` : ''}<div style="margin-top:6px;font-size:11px;color:var(--color-text-muted,#8c8c8c)">${COMPLIANCE_NOTE}</div></div>
        </div>`).join('')}
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  /** 容器 id = chart- + CHART_DEFS[].id（如 chart-chart-drift），统一在此拼接，避免漏前缀拿到 null */
  function initChart(id) {
    const el = $(`chart-${id}`);
    if (!el) throw new Error(`图表容器不存在：chart-${id}`);
    return window.echarts.init(el);
  }
  let stats = null;
  let echartsReady = false;

  /** 标注样本量；n<5 时明确提示"样本不足，不下结论" */
  function setSample(id, text, nList) {
    const el = $(`tag-${id}`);
    if (el) el.textContent = text;
    const n = $(`n-${id}`);
    if (n) {
      n.textContent = text ? `（${text}）` : '';
      if (Array.isArray(nList) && nList.some((v) => Number(v) < SMALL_N)) {
        n.textContent += ` · ${SMALL_N_TIP}`;
      }
    }
  }

  function emptyChart(id, msg) {
    const el = $(`chart-${id}`);
    if (el) el.innerHTML = `<div class="chart-empty">${escapeHtml(msg)}</div>`;
  }

  function baseOption() {
    const axis = cssVar('--color-text-muted', '#8c8c8c');
    const grid = cssVar('--color-border', '#f0f0f0');
    return {
      backgroundColor: 'transparent',
      textStyle: { color: axis, fontSize: 11 },
      tooltip: { trigger: 'axis', backgroundColor: cssVar('--color-surface', '#ffffff'), borderColor: grid, textStyle: { color: cssVar('--color-text', '#1f1f1f'), fontSize: 12 } },
      grid: { left: 44, right: 18, top: 24, bottom: 46 },
    };
  }

  /** 洞察卡固定尾注（合规：仅回顾本人记录，样本有限，n<5 不下结论，不构成投资建议） */
  const INSIGHT_FOOT = '仅回顾本人记录，样本有限，n<5 不下结论，不构成投资建议';
  function setInsight(html) {
    const el = $('insight-body');
    if (el) el.innerHTML = `<div>${html}</div><div style="margin-top:8px;font-size:11px">${INSIGHT_FOOT}</div>`;
  }

  /**
   * 复盘洞察：只读 model 已聚合的 T+5 数据，列客观陈述供回顾 / 自查。
   * 措辞只用「回顾 / 自查 / 样本有限」，不荐股、不承诺收益、不按数值排序。
   * n<5 只显示「样本不足，暂不归纳」，不生成任何文字结论。
   */
  function renderInsights() {
    if (!$('insight-body')) return;
    if (!stats) { setInsight('样本不足，暂不归纳。'); return; }

    const dist = stats.drift_distribution || {};
    const t5 = readT5(stats) || {};
    const t5n = Number(t5.n) || 0;
    const distN = Number(dist.n) || 0;
    const tags = firstArray(stats.tag_win_rate, stats.tag_win_rate_t5);
    const sectors = firstArray(stats.sector_compare, stats.sector_compare_t5);

    // 总体样本不足：不归纳、不下结论
    if (t5n < SMALL_N && distN < SMALL_N) { setInsight('样本不足，暂不归纳。'); return; }

    const items = [];
    const buckets = Array.isArray(dist.buckets) ? dist.buckets : [];
    const negCount = buckets
      .filter((b) => Number(b?.max) <= 0)
      .reduce((sum, b) => sum + (Number(b?.count) || 0), 0);
    const driftNegative = typeof dist.avg_drift === 'number' && dist.avg_drift < 0;
    const mostlyNegative = distN > 0 && negCount > distN / 2;

    // 漂移方向：普遍为负时作客观回顾，不点名个股
    if (distN >= SMALL_N && (driftNegative || mostlyNegative)) {
      const desc = driftNegative ? `平均漂移 ${formatPct(dist.avg_drift)} 个百分点` : '负向漂移占多数';
      items.push(`回顾：盘中→收盘${desc}（n=${distN}），可自查选股时点与收盘确认之间的差异。`);
    }

    // 计划卖点缺失：只读 model 汇总计数，不自扫原始记录
    const missingSell = Number(stats.plan_sell_missing ?? stats.missing_counts?.plan_sell ?? 0);
    if (missingSell > 0) {
      items.push(`自查：本批记录中计划卖点缺失 ${missingSell} 条，可回顾当时是否留下可核查的卖出计划。`);
    }

    // T+5 有效样本：仅陈述数量，不评论表现
    if (t5n >= SMALL_N) items.push(`回顾：T+5 有效样本 n=${t5n}，上涨 ${t5.wins ?? 0} 条，可核对本人记录。`);

    // 标签 / 板块：只统计样本不足的维度，按名称平铺、按名称排序，不按数值排序
    const smallTags = tags.filter((t) => Number(t?.n) > 0 && Number(t.n) < SMALL_N);
    const smallSectors = sectors.filter((s) => Number(s?.n) > 0 && Number(s.n) < SMALL_N);
    if (smallTags.length) {
      items.push(`样本有限：${smallTags.length} 个信号标签的 T+5 样本不足 n<${SMALL_N}，暂不归纳。`);
    }
    if (smallSectors.length) {
      items.push(`样本有限：${smallSectors.length} 个板块的 T+5 样本不足 n<${SMALL_N}，暂不归纳。`);
    }

    if (!items.length) items.push('样本有限，仅回顾本人记录，暂无可归纳项。');
    setInsight(`<ul style="margin:0;padding-left:18px">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`);
  }

  function render() {
    if (!stats) return;
    renderInsights();
    if (!echartsReady) { renderFallback(); return; }
    const UP = cssVar('--color-up', '#ff4d4f');
    const DOWN = cssVar('--color-down', '#52c41a');
    const ACCENT = cssVar('--color-accent', '#1677ff');
    const axisColor = cssVar('--color-text-muted', '#8c8c8c');
    const splitColor = cssVar('--color-border', '#f0f0f0');
    const mk = (extra) => {
      const o = baseOption();
      o.xAxis = { type: 'category', axisLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor, fontSize: 11 }, ...(extra.xAxis || {}) };
      o.yAxis = { type: 'value', splitLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor, fontSize: 11 }, ...(extra.yAxis || {}) };
      return { ...o, ...extra };
    };

    // ① T+5 上涨次数占比（只读 model 已过滤 retroactive 的聚合，不用 n×占比反推）
    const t5 = readT5(stats) || {};
    const t5n = Number(t5.n) || 0;
    setSample('chart-winrate', `n=${t5n}`, [t5n]);
    if (t5n > 0) {
      initChart('chart-winrate').setOption(mk({
        tooltip: { ...baseOption().tooltip, valueFormatter: (v) => (v == null ? '—' : `${v}%`) },
        series: [{
          type: 'bar', barWidth: '40%',
          data: [{ value: t5.win_rate ?? null, itemStyle: { color: ACCENT } }],
          label: {
            show: true, position: 'top', color: axisColor, fontSize: 11,
            formatter: () => t5.win_rate == null ? '—' : `${t5.win_rate}%（${t5.wins ?? 0}/${t5n} 次）`,
          },
        }],
        xAxis: { type: 'category', data: ['T+5'], axisLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor } },
      }));
    } else emptyChart('chart-winrate', 'T+5 尚未到期或暂无有效样本（n=0）');

    // ② 按选股日期的 T+5 平均收益趋势（单系列；数据由 model 聚合，视图不重算）
    const byDate = firstArray(stats.avg_return_by_date, stats.t5_by_date, stats.avg_return_by_pick_date);
    const dateNs = byDate.map((d) => Number(d?.n) || 0);
    setSample('chart-avg-return', `n=${dateNs.length ? dateNs.join('/') : '0'}`, dateNs);
    if (dateNs.some((n) => n > 0)) {
      initChart('chart-avg-return').setOption(mk({
        tooltip: {
          ...baseOption().tooltip,
          formatter: (ps) => {
            const p = Array.isArray(ps) ? ps[0] : ps;
            const d = byDate[p?.dataIndex] || {};
            return `${escapeHtml(String(d.pick_date ?? ''))}<br/>T+5 平均收益：${formatPct(d.avg_return)}<br/>n=${Number(d.n) || 0}`;
          },
        },
        series: [{
          type: 'line', smooth: true,
          data: byDate.map((d) => ({ value: d?.avg_return ?? null })),
          itemStyle: { color: ACCENT }, lineStyle: { color: ACCENT },
          label: { show: true, formatter: (p) => (p.value == null ? '—' : formatPct(p.value)), color: axisColor, fontSize: 10 },
        }],
        xAxis: {
          type: 'category', data: byDate.map((d) => String(d?.pick_date ?? '')),
          axisLine: { lineStyle: { color: splitColor } },
          axisLabel: { color: axisColor, fontSize: 10, interval: 0, rotate: byDate.length > 5 ? 24 : 0 },
        },
      }));
    } else emptyChart('chart-avg-return', 'T+5 按选股日期暂无有效样本（n=0）');

    // ③ 资金流向分组 vs T+5 收益（分组：净流入 / 净流出 / 持平；N=5 由 model 固定）
    const fg = stats.flow_group || {};
    const groups = [
      { label: '净流入', key: 'inflow' }, { label: '净流出', key: 'outflow' }, { label: '持平', key: 'flat' },
    ];
    const fgN = groups.map((g) => Number(fg[g.key]?.n) || 0);
    setSample('chart-flow-return', `n=${fgN.join('/')}`, fgN);
    if (fgN.some((n) => n > 0)) {
      initChart('chart-flow-return').setOption(mk({
        series: [{
          type: 'bar', barWidth: '46%',
          data: groups.map((g, i) => ({
            value: fg[g.key]?.avg_return ?? null,
            itemStyle: { color: i === 0 ? UP : i === 1 ? DOWN : axisColor },
          })),
          label: { show: true, position: 'top', formatter: (p) => (p.value == null ? '—' : formatPct(p.value)), color: axisColor, fontSize: 11 },
        }],
        xAxis: { type: 'category', data: groups.map((g) => g.label), axisLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor } },
      }));
    } else emptyChart('chart-flow-return', '资金分组暂无已回填样本（n=0）');

    // ④ 漂移分布（首日真实数据，保留）
    const dist = stats.drift_distribution || {};
    setSample('chart-drift', `n=${dist.n || 0}`, [dist.n || 0]);
    if ((dist.n || 0) > 0) {
      const buckets = dist.buckets || [];
      initChart('chart-drift').setOption(mk({
        series: [{
          type: 'bar', barWidth: '52%',
          data: buckets.map((b) => ({ value: b.count, itemStyle: { color: ACCENT } })),
          label: { show: true, position: 'top', color: axisColor, fontSize: 11 },
        }],
        xAxis: { type: 'category', data: buckets.map((b) => b.label), axisLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor, fontSize: 10 } },
        yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor } },
      }));
    } else emptyChart('chart-drift', '暂无漂移样本（n=0）');

    // ⑤ 各信号标签 T+5 上涨次数：按标签名平铺，不按数值排序（避免暗示哪个信号更有效）
    const tags = firstArray(stats.tag_win_rate, stats.tag_win_rate_t5);
    // 仅调整视图展示顺序，不改动 getStats 返回值与任何数据计算逻辑
    const tagRows = tags.slice().sort((a, b) => String(a?.tag ?? '').localeCompare(String(b?.tag ?? ''), 'zh-CN'));
    const tagNs = tagRows.map((t) => Number(t?.n) || 0);
    setSample('chart-tag-winrate', tagNs.length ? `n=${tagNs.join('/')}` : 'n=0', tagNs);
    if (tagRows.length && tagNs.some((n) => n > 0)) {
      // 上涨次数直接取 model 返回的 wins 真实字段（data-model-eng 已确认提供）；?? 0 仅作空数据兜底，绝不反推
      initChart('chart-tag-winrate').setOption(mk({
        grid: { left: 92, right: 26, top: 14, bottom: 30 },
        tooltip: {
          ...baseOption().tooltip,
          formatter: (ps) => {
            const p = Array.isArray(ps) ? ps[0] : ps;
            const t = tagRows[p?.dataIndex] || {};
            return `${escapeHtml(String(t.tag ?? ''))}<br/>上涨次数：${Number(t.wins ?? 0)}<br/>n=${Number(t.n) || 0}<br/>上涨次数占比：${t.win_rate == null ? '—' : `${t.win_rate}%`}`;
          },
        },
        series: [{
          type: 'bar', barWidth: '58%',
          data: tagRows.map((t) => ({ value: Number(t.wins ?? 0), itemStyle: { color: ACCENT } })),
          label: { show: true, position: 'right', formatter: (p) => `${p.value} 次`, color: axisColor, fontSize: 11 },
        }],
        xAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor } },
        yAxis: { type: 'category', data: tagRows.map((t) => String(t?.tag ?? '')), axisLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor, fontSize: 11 } },
      }));
    } else emptyChart('chart-tag-winrate', '暂无信号标签样本（n=0）');

    // ⑥ 板块 T+5 收益对比（客观分布）
    const sectors = firstArray(stats.sector_compare, stats.sector_compare_t5);
    const sectorNs = sectors.map((s) => Number(s?.n) || 0);
    setSample('chart-sector', sectorNs.length ? `n=${sectorNs.join('/')}` : 'n=0', sectorNs);
    if (sectors.length && sectorNs.some((n) => n > 0)) {
      initChart('chart-sector').setOption(mk({
        series: [{
          type: 'bar', barWidth: '46%',
          data: sectors.map((s) => {
            const v = s?.avg_return ?? 0;
            return { value: v, itemStyle: { color: v >= 0 ? UP : DOWN } };
          }),
          label: { show: true, position: 'top', formatter: (p) => formatPct(p.value), color: axisColor, fontSize: 11 },
        }],
        xAxis: { type: 'category', data: sectors.map((s) => String(s?.sector ?? '')), axisLine: { lineStyle: { color: splitColor } }, axisLabel: { color: axisColor, fontSize: 10, interval: 0, rotate: sectors.length > 5 ? 24 : 0 } },
      }));
    } else emptyChart('chart-sector', '暂无板块收益样本（n=0）');
  }

  /** 降级：本地图表库不可用时用纯文本 + 数字展示，不报错 */
  function renderFallback() {
    $('echarts-status').innerHTML = '<div class="hint" style="border-left-color:var(--warn);color:var(--warn)">图表库（本地 ECharts）未能加载，当前显示数据降级视图；数据本身不受影响。</div>';
    const t5 = readT5(stats) || {};
    const dist = stats.drift_distribution || {};
    const t5n = Number(t5.n) || 0;
    const lines = [
      `总样本 n=${stats.n ?? 0}`,
      `T+5 上涨次数占比 ${t5.win_rate ?? '—'}%（n=${t5n}，上涨 ${t5.wins ?? 0} 次）`,
      `T+5 平均收益 ${formatPct(t5.avg_return)}（n=${t5n}）`,
      `平均漂移 ${formatPct(dist.avg_drift)} 个百分点（n=${dist.n || 0}）`,
      COMPLIANCE_NOTE,
      SMALL_N_TIP,
    ];
    for (const c of CHART_DEFS) {
      emptyChart(c.id, lines.join(' · '));
      setSample(c.id, `n=${stats.n ?? 0}`, [stats.n ?? 0]);
    }
  }

  async function refresh() {
    try {
      stats = await repo.getStats();
    } catch (err) {
      $('echarts-status').innerHTML = `<div class="hint" style="color:var(--warn)">统计加载失败：${escapeHtml(err.message)}</div>`;
      return;
    }
    renderInsights();
    if (!echartsReady) {
      const ok = await loadECharts();
      echartsReady = ok;
    }
    try {
      render();
    } catch (err) {
      // ECharts 在离线 / 受限环境可能部分加载后初始化失败：自动降级为纯文本，不让整个视图报错
      console.warn('[dashboard] 图表渲染失败，降级为文本模式', err?.message);
      echartsReady = false;
      renderFallback();
    }
  }

  function show() {
    // 视图切到看板时 resize，避免隐藏容器导致尺寸为 0
    if (echartsReady && window.echarts) {
      for (const c of CHART_DEFS) {
        const inst = window.echarts.getInstanceByDom($(`chart-${c.id}`));
        if (inst) inst.resize();
      }
    }
  }

  return { refresh, show };
}

export default initDashboard;
