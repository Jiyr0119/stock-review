/**
 * views/heatmap.js — 月历热力图（Ledger 账册美学）
 *
 * 每一格 = 一个交易日的「平均漂移」：
 *   漂移越负（机会缩水越严重）→ 越偏朱红 --up；
 *   漂移越正（收盘越稳）     → 越偏青绿 --down；
 *   无数据                   → 墨灰 --bg-raised。
 *
 * 数据口径：全部来自 repo.listTracks({date_from,date_to})。
 * UI 不重算涨跌/漂移公式，只对已有 drift_pct 求平均（roundHalfUp 两位小数）。
 * 注意：热力图的「漂移红绿」是风险语义（负=警示=朱红），与涨跌家数的
 * 涨跌语义（涨=红 / 跌=绿）相反，故漂移数字用 hm-tone--* 而非 signClass。
 */
import {
  formatPct, formatFlowWan, roundHalfUp, escapeHtml, today, signClass,
} from '../utils/format.js';

const STYLE_ID = 'heatmap-view-style';
const DOW = ['一', '二', '三', '四', '五', '六', '日'];
const SCALE_MAX = 3; // |漂移| 达 3pct 时着色强度封顶

/** 视图专属样式：变量走 Ledger 配色，缺失时回退到当前 app 已注入的变量，不写死 hex */
function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
  .hm-root{
    --hm-up:var(--up); --hm-down:var(--down);
    --hm-bg:var(--bg-raised,var(--panel-2)); --hm-bg2:var(--bg,var(--panel));
    --hm-ink:var(--ink,var(--text)); --hm-ink2:var(--ink-2,var(--muted));
    --hm-ink3:var(--ink-3,var(--dim)); --hm-brass:var(--brass,var(--accent));
    --hm-line:var(--line,var(--border));
    --hm-serif:"Songti SC","STSong","Noto Serif SC",Georgia,"Times New Roman",serif;
    --hm-mono:"SF Mono","JetBrains Mono",Menlo,Consolas,monospace;
    color:var(--hm-ink); padding:4px 2px 8px;
  }
  @keyframes hm-enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
  .hm-root>*{animation:hm-enter .42s cubic-bezier(.25,.46,.45,.94) both}
  .hm-root>*:nth-child(2){animation-delay:.04s}
  .hm-root>*:nth-child(3){animation-delay:.08s}
  .hm-root>*:nth-child(4){animation-delay:.12s}
  @media(prefers-reduced-motion:reduce){.hm-root>*{animation:none}}
  .hm-eyebrow{font-family:var(--hm-mono);font-size:11px;letter-spacing:.16em;color:var(--hm-brass)}
  .hm-title{font-family:var(--hm-serif);font-size:26px;font-weight:600;line-height:1.2;margin:8px 0 6px}
  .hm-deck{font-size:13px;color:var(--hm-ink2);margin:0;max-width:660px;line-height:1.7}
  .hm-toolbar{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap;
    margin:30px 0 14px;padding-bottom:12px;border-bottom:1px solid var(--hm-line)}
  .hm-nav-btn{font-family:var(--hm-mono);font-size:12px;letter-spacing:.04em;
    background:none;border:1px solid var(--hm-line);color:var(--hm-ink2);
    padding:5px 11px;border-radius:2px;cursor:pointer;transition:border-color .2s ease-out,color .2s ease-out}
  .hm-nav-btn:hover{border-color:var(--hm-brass);color:var(--hm-brass)}
  .hm-month{font-family:var(--hm-serif);font-size:20px;font-weight:600;min-width:8em}
  .hm-count{font-family:var(--hm-mono);font-size:11px;color:var(--hm-ink3);margin-left:auto}
  .hm-legend{display:flex;align-items:center;gap:14px;flex-wrap:wrap;
    font-size:11px;color:var(--hm-ink2);margin-bottom:14px}
  .hm-legend b{color:var(--hm-ink);font-weight:600}
  .hm-scale{width:170px;height:8px;border:1px solid var(--hm-line);border-radius:1px;
    background:linear-gradient(to right,
      color-mix(in oklab,var(--hm-up) 68%,var(--hm-bg)),
      color-mix(in oklab,var(--hm-up) 14%,var(--hm-bg)),
      var(--hm-bg),
      color-mix(in oklab,var(--hm-down) 14%,var(--hm-bg)),
      color-mix(in oklab,var(--hm-down) 68%,var(--hm-bg)))}
  .hm-legend-none{display:inline-block;width:11px;height:11px;vertical-align:-1px;
    border:1px solid var(--hm-line);background:var(--hm-bg)}
  .hm-dow{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;margin-bottom:6px}
  .hm-dow span{text-align:center;font-size:11px;color:var(--hm-ink3);letter-spacing:.12em}
  .hm-dow span:nth-child(6),.hm-dow span:nth-child(7){color:var(--hm-ink2)}
  .hm-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}
  .hm-cell{position:relative;aspect-ratio:1/1;min-height:58px;overflow:hidden;
    border:1px solid var(--hm-line);border-radius:2px;padding:6px 7px;
    display:flex;flex-direction:column;align-items:stretch;justify-content:space-between;
    transition:border-color .2s ease-out,transform .2s ease-out}
  .hm-cell--none{background:var(--hm-bg)}
  .hm-cell--up{background:color-mix(in oklab,var(--hm-up) var(--hm-strength),var(--hm-bg))}
  .hm-cell--down{background:color-mix(in oklab,var(--hm-down) var(--hm-strength),var(--hm-bg))}
  .hm-cell--adj{background:transparent;border-color:transparent;opacity:.38}
  .hm-cell--data{cursor:pointer}
  .hm-cell--data::before{content:"";position:absolute;left:0;top:0;bottom:0;width:2px;
    background:var(--hm-brass);opacity:0;transition:opacity .2s ease-out}
  .hm-cell--data:hover,.hm-cell--data:focus-visible{border-color:var(--hm-brass);
    transform:translateY(-1px);outline:none}
  .hm-cell--data:hover::before,.hm-cell--data:focus-visible::before,
  .hm-cell--selected::before{opacity:1}
  .hm-cell--selected{border-color:var(--hm-brass)}
  .hm-day{font-family:var(--hm-mono);font-size:12px;font-variant-numeric:tabular-nums;
    color:var(--hm-ink2)}
  .hm-cell--data .hm-day{color:var(--hm-ink)}
  .hm-cell--today .hm-day{color:var(--hm-brass);font-weight:700}
  .hm-drift{align-self:flex-end;font-family:var(--hm-mono);font-size:11px;
    font-variant-numeric:tabular-nums;color:var(--hm-ink2)}
  .hm-tone--risk{color:var(--hm-up)} .hm-tone--calm{color:var(--hm-down)}
  .hm-empty{margin-top:18px;padding:16px 18px;border:1px solid var(--hm-line);
    border-left:2px solid var(--hm-brass);background:var(--hm-bg2);
    font-size:13px;color:var(--hm-ink2);line-height:1.7}
  .hm-empty b{font-family:var(--hm-serif);font-size:15px;color:var(--hm-ink);font-weight:600}
  .hm-detail{margin-top:26px}
  .hm-detail-card{border-top:1px solid var(--hm-line);padding-top:18px}
  .hm-detail-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
  .hm-detail-kicker{font-family:var(--hm-mono);font-size:11px;letter-spacing:.14em;
    color:var(--hm-brass)}
  .hm-close{background:none;border:1px solid var(--hm-line);color:var(--hm-ink2);
    font-size:16px;line-height:1;width:26px;height:26px;cursor:pointer;border-radius:2px}
  .hm-close:hover{border-color:var(--hm-brass);color:var(--hm-brass)}
  .hm-detail-title{font-family:var(--hm-serif);font-size:19px;margin:8px 0 16px}
  .hm-detail-title small{font-family:var(--hm-mono);font-size:11px;color:var(--hm-ink3);
    margin-left:8px;letter-spacing:.04em}
  .hm-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));
    border-top:1px solid var(--hm-line);border-bottom:1px solid var(--hm-line)}
  .hm-metric{padding:14px 16px;border-right:1px solid var(--hm-line)}
  .hm-metric:first-child{padding-left:0}
  .hm-metric:last-child{border-right:none}
  .hm-metric-k{display:block;font-size:11px;color:var(--hm-ink3);letter-spacing:.06em;
    margin-bottom:7px}
  .hm-metric-v{font-family:var(--hm-mono);font-size:19px;font-variant-numeric:tabular-nums}
  .hm-metric-v .up{color:var(--hm-up)} .hm-metric-v .down{color:var(--hm-down)}
  .hm-tags{margin-top:16px}
  .hm-tag{display:inline-block;margin:4px 6px 0 0;padding:3px 9px;font-size:11px;
    border:1px solid var(--hm-line);border-radius:2px;color:var(--hm-ink2);
    background:var(--hm-bg)}
  .hm-note{font-size:12px;color:var(--hm-ink3)}
  @media(max-width:768px){
    .hm-count{margin-left:0;width:100%}
    .hm-metrics{grid-template-columns:1fr}
    .hm-metric{border-right:none;border-bottom:1px solid var(--hm-line)}
    .hm-metric:last-child{border-bottom:none}
    .hm-cell{min-height:48px;padding:4px 5px}
  }`;
  document.head.appendChild(style);
}

function pad2(n) { return String(n).padStart(2, '0'); }
function lastDay(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }
function ymd(y, m, d) { return `${y}-${pad2(m + 1)}-${pad2(d)}`; }

/** repo.listTracks 行 → Map<YYYY-MM-DD, Daily>；只读聚合，不推导公式 */
function aggregateByDate(rows) {
  const byDate = new Map();
  for (const r of rows || []) {
    const date = String(r?.pick_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(r);
  }
  const out = new Map();
  for (const [date, list] of byDate) {
    const drifts = list.map((r) => Number(r.drift_pct)).filter(Number.isFinite);
    const avgDrift = drifts.length
      ? roundHalfUp(drifts.reduce((a, b) => a + b, 0) / drifts.length, 2)
      : null;
    const flowRaw = list.map((r) => Number(r.main_net_wan))
      .filter(Number.isFinite).reduce((a, b) => a + b, 0);
    const tagCount = new Map();
    for (const r of list) {
      const tags = Array.isArray(r.signal_tags) ? r.signal_tags : [];
      for (const t of tags) {
        const key = String(t ?? '').trim();
        if (key) tagCount.set(key, (tagCount.get(key) || 0) + 1);
      }
    }
    out.set(date, {
      n: list.length,
      avgDrift,
      flowWan: roundHalfUp(flowRaw, 2),
      upCount: list.filter((r) => Number(r.change_pct) > 0).length,
      downCount: list.filter((r) => Number(r.change_pct) < 0).length,
      tags: [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    });
  }
  return out;
}

/** 漂移 → 着色强度百分比（线性映射，封顶 SCALE_MAX） */
function mixPercent(avgDrift) {
  const mag = Math.min(Math.abs(avgDrift) / SCALE_MAX, 1);
  return Math.round((10 + mag * 58) * 10) / 10;
}

export function initHeatmap(ctx) {
  const { repo, toast } = ctx;
  const root = document.querySelector('[data-view="heatmap"]')
    || document.querySelector('#heatmap-mount');
  if (!root) return { refresh() {}, show() {} };
  injectStyle();

  let viewY = 2026;
  let viewM = 11; // 默认 2026-12
  let daily = new Map();
  let selected = null;
  let reqSeq = 0;
  const todayStr = today();

  root.innerHTML = `
    <div class="hm-root">
      <div>
        <div class="hm-eyebrow">HISTORY / 01 — MONTHLY DRIFT</div>
        <h2 class="hm-title">月历热力图</h2>
        <p class="hm-deck">每一格是一天的平均漂移。越红＝机会缩水越严重，越绿＝入选后收盘越稳；
          墨灰表示当天没有选股记录。点开有数据的日子，可看当天的复盘摘要。</p>
      </div>
      <div class="hm-toolbar">
        <button class="hm-nav-btn" data-act="hm-prev" aria-label="上一月">‹ 上一月</button>
        <div class="hm-month" id="hm-month"></div>
        <button class="hm-nav-btn" data-act="hm-next" aria-label="下一月">下一月 ›</button>
        <span class="hm-count" id="hm-count"></span>
      </div>
      <div class="hm-legend" aria-label="颜色图例">
        <span><b>漂移风险</b></span>
        <span class="hm-scale" aria-hidden="true"></span>
        <span>负向 −2 及更深（朱红警示）</span>
        <span>·</span>
        <span>正向 +2 及更深（青绿走稳）</span>
        <span>·</span>
        <span><i class="hm-legend-none"></i> 无数据</span>
      </div>
      <div>
        <div class="hm-dow">${DOW.map((d) => `<span>${d}</span>`).join('')}</div>
        <div class="hm-grid" id="hm-grid" role="grid" aria-label="月历热力图"></div>
      </div>
      <div id="hm-empty"></div>
      <div class="hm-detail" id="hm-detail"></div>
    </div>`;

  const $ = (id) => root.querySelector('#' + id);

  function adjCell(n) {
    return `<div class="hm-cell hm-cell--adj" aria-hidden="true"><span class="hm-day">${n}</span></div>`;
  }

  function dataCell(dayNum) {
    const date = ymd(viewY, viewM, dayNum);
    const d = daily.get(date);
    const has = Boolean(d);
    const drift = has && d.avgDrift !== null ? d.avgDrift : null;
    const toneCls = drift === null ? '' : drift < 0 ? ' hm-cell--up' : drift > 0 ? ' hm-cell--down' : '';
    const strength = drift === null ? '' : ` style="--hm-strength:${mixPercent(drift)}%"`;
    const text = drift === null ? '—' : formatPct(drift);
    const textCls = drift === null ? '' : drift < 0 ? ' hm-tone--risk' : drift > 0 ? ' hm-tone--calm' : '';
    const cls = ['hm-cell', drift === null ? 'hm-cell--none' : '', has ? 'hm-cell--data' : '',
      selected === date ? 'hm-cell--selected' : '', date === todayStr ? 'hm-cell--today' : '']
      .filter(Boolean).join(' ') + toneCls;
    const attrs = has
      ? ` data-date="${date}" tabindex="0" role="button" aria-label="${date}，平均漂移 ${escapeHtml(text)}"`
      : '';
    return `<div class="${cls}"${attrs}${strength}>
      <span class="hm-day">${dayNum}</span>
      <span class="hm-drift${textCls}">${escapeHtml(text)}</span>
    </div>`;
  }

  function renderGrid() {
    const firstDow = (new Date(Date.UTC(viewY, viewM, 1)).getUTCDay() + 6) % 7; // 周一=0
    const dim = lastDay(viewY, viewM);
    const prevDim = lastDay(viewY, viewM - 1); // viewM=0 时自动取上一年 12 月
    let html = '';
    for (let i = 0; i < 42; i += 1) {
      const n = i - firstDow + 1;
      if (n < 1) html += adjCell(prevDim + n);
      else if (n > dim) html += adjCell(n - dim);
      else html += dataCell(n);
    }
    $('hm-grid').innerHTML = html;
  }

  function renderMeta() {
    const total = [...daily.values()].reduce((s, d) => s + d.n, 0);
    $('hm-month').textContent = `${viewY} 年 ${viewM + 1} 月`;
    $('hm-count').textContent = total
      ? `本月 ${total} 条记录 · ${daily.size} 个复盘日`
      : '本月暂无选股记录';
    $('hm-empty').innerHTML = total ? '' : `
      <div class="hm-empty">
        <b>本月还没有选股记录。</b><br>
        热力图按「当日平均漂移」着色，需要先有入选数据才能落色。
        去录入页开始第一天，收盘后回填行情，回到这里就能看到属于你的第一格颜色。
      </div>`;
  }

  function renderDetail() {
    const el = $('hm-detail');
    const d = selected ? daily.get(selected) : null;
    if (!d) { el.innerHTML = ''; return; }
    const driftText = d.avgDrift === null ? '—' : formatPct(d.avgDrift);
    const driftCls = d.avgDrift === null ? '' : d.avgDrift < 0 ? ' hm-tone--risk' : d.avgDrift > 0 ? ' hm-tone--calm' : '';
    const flowText = formatFlowWan(d.flowWan);
    const flowCls = signClass(d.flowWan);
    const tags = d.tags.length
      ? d.tags.map(([t, c]) => `<span class="hm-tag">${escapeHtml(t)} <span class="num">× ${c}</span></span>`).join('')
      : '<span class="hm-note">当日无信号标签</span>';
    el.innerHTML = `
      <div class="hm-detail-card">
        <div class="hm-detail-head">
          <span class="hm-detail-kicker">DAY REVIEW / ${escapeHtml(selected)}</span>
          <button class="hm-close" data-act="hm-close" aria-label="关闭当日摘要">×</button>
        </div>
        <div class="hm-detail-title">${escapeHtml(selected)} 复盘摘要<small>n = ${d.n}</small></div>
        <div class="hm-metrics">
          <div class="hm-metric">
            <span class="hm-metric-k">涨跌家数</span>
            <span class="hm-metric-v"><span class="up">涨 ${d.upCount}</span> <span class="dim">/</span> <span class="down">跌 ${d.downCount}</span></span>
          </div>
          <div class="hm-metric">
            <span class="hm-metric-k">平均漂移（pct）</span>
            <span class="hm-metric-v${driftCls}">${escapeHtml(driftText)}</span>
          </div>
          <div class="hm-metric">
            <span class="hm-metric-k">资金净额（万）</span>
            <span class="hm-metric-v ${flowCls}">${escapeHtml(flowText)}</span>
          </div>
        </div>
        <div class="hm-tags"><span class="hm-metric-k">信号标签分布</span>${tags}</div>
      </div>`;
  }

  async function loadMonth() {
    const seq = ++reqSeq;
    const from = ymd(viewY, viewM, 1);
    const to = ymd(viewY, viewM, lastDay(viewY, viewM));
    $('hm-month').textContent = `${viewY} 年 ${viewM + 1} 月`;
    try {
      const rows = await repo.listTracks({ date_from: from, date_to: to });
      if (seq !== reqSeq) return;
      daily = aggregateByDate(rows);
    } catch (err) {
      if (seq !== reqSeq) return;
      daily = new Map();
      if (typeof toast === 'function') toast(`月历加载失败：${err?.message || err}`, true);
    }
    if (selected && !daily.has(selected)) selected = null;
    renderGrid();
    renderMeta();
    renderDetail();
  }

  function shiftMonth(delta) {
    const dt = new Date(viewY, viewM + delta, 1);
    viewY = dt.getFullYear();
    viewM = dt.getMonth();
    selected = null;
    loadMonth();
  }

  function toggleDay(date) {
    if (!daily.has(date)) return;
    selected = selected === date ? null : date;
    renderGrid();
    renderDetail();
  }

  root.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'hm-prev') { shiftMonth(-1); return; }
    if (act === 'hm-next') { shiftMonth(1); return; }
    if (act === 'hm-close') { selected = null; renderGrid(); renderDetail(); return; }
    const cell = e.target.closest('.hm-cell[data-date]');
    if (cell) toggleDay(cell.dataset.date);
  });

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const cell = e.target.closest('.hm-cell[data-date]');
    if (!cell) return;
    e.preventDefault();
    toggleDay(cell.dataset.date);
  });

  async function refresh() { await loadMonth(); }
  function show() { /* 纯 DOM 视图，无需 resize */ }

  return { refresh, show };
}

export default initHeatmap;
