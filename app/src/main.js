/**
 * main.js — 应用入口
 *
 * 1) 初始化 repository（createRepository({mode:'local'})）
 * 2) 首次启动导入 seed（10 条真实首日数据，5涨5跌，漂移 -1.665→-1.67）
 * 3) 注入深色主题样式（扁平 / 无渐变 / 无阴影 / 字号≥11px）
 * 4) 绑定 Tab 路由 + 初始化全部视图 + 接图表
 * 5) 启动时合并中央数据文件并渲染 header 同步徽章；切回前台 / 网络恢复时自动检查新版本
 */
import { createRepository } from './repository/index.js';
import { SEED_SELECTIONS } from './model/seed.js';
import { createRouter } from './router.js';
import { initViews, refreshAll, onShow } from './views/index.js';
import { syncPicks } from './sync.js';
import {
  restoreAuthFromUrl, ensureRole, loginWithWorkBuddy, logoutCloud,
  fetchSnapshot, currentRole,
} from './cloud.js';

const BOOT_KEY = 'stockreview:bootstrapped';

/** 注入浅色主题样式：中性灰底、白卡片、蓝色主色（Ant Design 配色节奏），无渐变无重阴影 */
function injectStyles() {
  const css = `
  /* Ant Design 风格 · 浅色中性底 + 蓝色主色；涨跌仍遵循中国习惯（涨红跌绿） */
  :root,[data-theme="light"]{
    color-scheme:light;
    /* 中性色阶 */
    --bg:#f5f5f5;--bg-raised:#ffffff;--line:#f0f0f0;
    --ink:#1f1f1f;--ink-2:#595959;--ink-3:#8c8c8c;
    /* 主色：沿用 antd blue-6，浅底为其淡色 */
    --brass:#1677ff;--brass-dim:rgba(22,119,255,.08);
    --up:#ff4d4f;--down:#52c41a;--flat:#8c8c8c;
    --paper:#ffffff;
    --up-text:#cf1322;--up-bg:#fff1f0;
    --down-text:#389e0d;--down-bg:#f6ffed;
    --warn:#fa8c16;--warn-bg:#fff7e6;--warn-border:#ffd591;
    --purple:#722ed1;--purple-bg:#f9f0ff;--purple-border:#d3adf7;
    /* 旧变量映射：兼容视图内联 style 与旧组件 */
    --panel:var(--bg-raised);--panel-2:#fafafa;--panel-3:#f5f5f5;
    --border:var(--line);--text:var(--ink);--muted:var(--ink-2);--dim:var(--ink-3);
    --accent:var(--brass);--accent-soft:var(--brass-dim);
    --color-bg:var(--bg);--color-surface:var(--bg-raised);--color-surface-raised:var(--bg-raised);
    --color-border:var(--line);--color-text:var(--ink);--color-text-secondary:var(--ink-2);--color-text-muted:var(--ink-3);
    --color-up:var(--up);--color-down:var(--down);--color-flat:var(--flat);--color-accent:var(--brass);
    --badge-due-text:var(--ink-3);--badge-due-bg:#f5f5f5;--badge-due-border:var(--line);
    --badge-pending-text:#d46b08;--badge-pending-bg:var(--warn-bg);--badge-pending-border:var(--warn-border);
    --badge-filled-text:var(--down-text);--badge-filled-bg:var(--down-bg);--badge-filled-border:#b7eb8f;
    --badge-missing-text:var(--purple);--badge-missing-bg:var(--purple-bg);--badge-missing-border:var(--purple-border);
    /* 字体栈（系统字体，离线可用） */
    --font-sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    --font-serif:var(--font-sans);
    --mono:"SF Mono","JetBrains Mono","Menlo","Consolas",monospace;
    --radius:6px;
  }
  *{box-sizing:border-box}
  html,body{min-height:100%}
  body{margin:0;background:var(--bg);color:var(--ink);font-size:14px;line-height:1.65;
    font-family:var(--font-sans);-webkit-font-smoothing:antialiased}
  ::selection{background:var(--brass-dim);color:var(--ink)}
  :focus-visible{outline:1px solid var(--brass);outline-offset:2px}
  a{color:var(--brass)}

  /* 报头 */
  .app-header{background:var(--bg);border-bottom:1px solid var(--line);padding:20px 32px 18px}
  .app-header .brand{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;max-width:1440px;margin:0 auto}
  .brand-mark{font-family:var(--font-serif);font-size:15px;letter-spacing:1px;color:var(--brass);
    border:1px solid var(--brass);padding:4px 7px;line-height:1;align-self:center}
  .brand-name{font-family:var(--font-sans);font-size:18px;font-weight:500;color:var(--ink);letter-spacing:0}
  .brand-en{font-family:var(--mono);font-size:11px;letter-spacing:2.4px;color:var(--ink-3);text-transform:uppercase}
  .brand-date{margin-left:auto;font-family:var(--mono);font-size:11px;letter-spacing:.6px;color:var(--ink-2);
    display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
  .brand-date::before{content:"";width:6px;height:6px;background:var(--brass);display:inline-block}

  /* 账号区：细边框 + 等宽小字，与同步徽章同处报头 */
  #auth-area{display:flex;align-items:center;justify-content:flex-end;gap:12px;
    max-width:1440px;margin:10px auto 0;flex-wrap:wrap}
  .auth-user{font-family:var(--mono);font-size:11px;letter-spacing:.4px;color:var(--ink-2)}
  .auth-btn{font-size:11px;padding:5px 12px;letter-spacing:.3px}

  /* 主 Tab：文字 + 下划线 */
  .app-nav{background:var(--bg);border-bottom:1px solid var(--line);display:flex;gap:4px;
    overflow-x:auto;padding:0 32px;position:sticky;top:0;z-index:40}
  .tab-btn{flex:0 0 auto;background:none;border:none;border-bottom:2px solid transparent;
    color:var(--ink-2);font-family:var(--font-sans);font-size:13px;letter-spacing:.5px;
    padding:15px 18px;cursor:pointer;transition:color .2s ease,border-color .2s ease}
  .tab-btn:hover{color:var(--brass)}
  .tab-btn[aria-selected="true"]{color:var(--brass);border-bottom-color:var(--brass)}

  main{padding:32px 32px 64px;max-width:1440px;margin:0 auto}
  .view{display:none}.view.is-active{display:block}
  .app-footer{color:var(--ink-3);border-top:1px solid var(--line);font-size:11px;letter-spacing:.6px;
    padding:18px 32px;text-align:center}

  /* 语义色 / 数字 */
  .up{color:var(--up)}.down{color:var(--down)}.flat{color:var(--flat)}
  .muted{color:var(--ink-2)}.dim{color:var(--ink-3)}
  .num{font-family:var(--mono);font-variant-numeric:tabular-nums;text-align:right}
  .unit{font-size:12px;color:var(--ink-3)}

  /* 入场动效：ease-out-quart，错开 40ms */
  @keyframes fadeSlideIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
  .view.is-active>*{animation:fadeSlideIn .5s cubic-bezier(.165,.84,.44,1) both}
  .view.is-active>*:nth-child(2){animation-delay:.04s}
  .view.is-active>*:nth-child(3){animation-delay:.08s}
  .view.is-active>*:nth-child(4){animation-delay:.12s}
  .view.is-active>*:nth-child(5){animation-delay:.16s}
  .view.is-active>*:nth-child(6){animation-delay:.2s}

  /* 提示条 */
  .hint{font-size:12px;color:var(--ink-2);background:var(--brass-dim);border:none;
    border-left:2px solid var(--brass);padding:12px 15px;margin-bottom:28px;line-height:1.7}
  .hint b{color:var(--ink)}

  /* 布局 */
  .grid-2{display:grid;grid-template-columns:1.05fr .95fr;gap:24px}
  .grid-charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}

  /* 区块：方正细线框，无圆角无阴影 */
  .card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);
    padding:24px 26px;margin-bottom:28px}
  .card.tight{padding:18px 20px}
  .card-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;
    margin-bottom:20px;flex-wrap:wrap;padding-bottom:14px;border-bottom:1px solid var(--line)}
  .card-title{font-family:var(--font-sans);font-size:17px;font-weight:500;color:var(--ink);
    display:flex;align-items:center;gap:10px}
  .card-title::before{content:"";width:3px;height:16px;background:var(--brass);flex:0 0 auto}
  .card-sub{font-size:11px;color:var(--ink-3);font-weight:400;font-family:var(--mono)}
  .spacer{height:14px}

  /* 表单 */
  label.field{display:block;font-size:12px;color:var(--ink-2);margin-bottom:8px;font-weight:500;letter-spacing:.3px}
  textarea,input[type=text],input[type=number],input[type=date],select{
    width:100%;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:var(--radius);
    padding:10px 12px;font-size:13px;font-family:inherit;outline:none;transition:border-color .2s ease}
  textarea:focus,input:focus,select:focus{border-color:var(--brass)}
  textarea{resize:vertical;line-height:1.7}
  textarea.code-input{min-height:108px;font-family:var(--mono);font-size:13px;letter-spacing:.4px}

  /* 按钮 */
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;font-size:13px;
    border:1px solid var(--line);background:transparent;color:var(--ink);
    border-radius:var(--radius);padding:9px 17px;cursor:pointer;font-family:inherit;white-space:nowrap;
    transition:background .2s ease,border-color .2s ease,color .2s ease}
  .btn:hover{background:var(--bg-raised);border-color:var(--brass);color:var(--brass)}
  .btn.primary{background:var(--brass);border-color:var(--brass);color:#fff;font-weight:500}
  .btn.primary:hover{background:#4096ff;color:#fff}
  .btn.warn{background:transparent;border-color:var(--warn);color:var(--warn);font-weight:600}
  .btn.warn:hover{background:var(--warn-bg);color:var(--warn)}
  .btn:disabled{opacity:.4;cursor:not-allowed}
  .btn-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:16px}

  /* 标签 / 单选 / chip */
  .chips{display:flex;flex-wrap:wrap;gap:8px}
  .chip{padding:6px 12px;border-radius:var(--radius);cursor:pointer;font-size:12px;
    border:1px solid var(--line);background:transparent;color:var(--ink-2);user-select:none;transition:all .2s ease}
  .chip:hover{border-color:var(--brass);color:var(--brass)}
  .chip.on{background:var(--brass-dim);border-color:var(--brass);color:var(--brass);font-weight:600}
  .radios{display:flex;gap:8px;flex-wrap:wrap}
  .radio{padding:7px 15px;border-radius:var(--radius);cursor:pointer;font-size:12px;
    border:1px solid var(--line);background:transparent;color:var(--ink-2);user-select:none;transition:all .2s ease}
  .radio:hover{border-color:var(--brass);color:var(--brass)}
  .radio.on{background:var(--brass-dim);border-color:var(--brass);color:var(--brass);font-weight:600}

  /* 徽章 */
  .badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:2px;
    font-size:11px;font-weight:500;line-height:1.5;white-space:nowrap;border:1px solid transparent}
  .badge .badge-dot{width:5px;height:5px;border-radius:50%;background:currentColor}
  .badge--due{color:var(--badge-due-text);background:var(--badge-due-bg);border-color:var(--badge-due-border)}
  .badge--pending{color:var(--badge-pending-text);background:var(--badge-pending-bg);border-color:var(--badge-pending-border)}
  .badge--filled{color:var(--badge-filled-text);background:var(--badge-filled-bg);border-color:var(--badge-filled-border)}
  .badge--missing{color:var(--badge-missing-text);background:var(--badge-missing-bg);border-color:var(--badge-missing-border)}

  /* 表格：主角 */
  .table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:var(--radius)}
  table{width:100%;border-collapse:collapse;font-size:13px;min-width:720px}
  thead th{background:#fafafa;color:var(--ink-2);font-weight:500;text-align:right;
    padding:12px 14px;white-space:nowrap;border-bottom:1px solid var(--brass);font-size:11px;letter-spacing:.6px}
  thead th:first-child,thead th:nth-child(2){text-align:left}
  tbody td{padding:11px 14px;border-bottom:1px solid var(--line);white-space:nowrap}
  tbody td:first-child,tbody td:nth-child(2){text-align:left}
  tbody tr:last-child td{border-bottom:none}
  tbody tr{transition:background .2s ease}
  tbody tr:hover{background:var(--brass-dim)}
  tbody tr.sel{background:var(--brass-dim)}
  tbody tr.sel td:first-child{background:var(--brass-dim)}
  .cell-input{width:88px;background:transparent;border:1px solid transparent;border-radius:var(--radius);
    padding:5px 7px;text-align:right;font-family:var(--mono);font-size:12px;color:var(--ink)}
  .cell-input:hover{border-color:var(--line)}
  .cell-input:focus{background:var(--bg);border-color:var(--brass);outline:none}
  .tag-mini{display:inline-block;padding:1px 6px;border-radius:2px;font-size:11px;
    background:var(--brass-dim);color:var(--brass);margin:1px 2px}
  .tfoot-note{font-size:11px;color:var(--ink-3);margin-top:14px;line-height:1.7}
  code.inline{background:var(--bg-raised);padding:2px 6px;border-radius:2px;font-family:var(--mono);font-size:11px;color:var(--brass)}

  /* 30 秒结论 / 大数字 */
  .conclusion{background:var(--panel);border:1px solid var(--line);border-top:2px solid var(--brass);
    border-radius:var(--radius);padding:24px 26px;margin-bottom:28px}
  .concl-label{font-size:11px;letter-spacing:2px;color:var(--brass);font-family:var(--mono);font-weight:600;margin-bottom:22px}
  .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:0}
  .stat{background:transparent;border:none;border-left:1px solid var(--line);padding:4px 22px}
  .stat:first-child{border-left:none;padding-left:0}
  .stat .k{font-size:12px;color:var(--ink-2);margin-bottom:8px}
  .stat .v{font-size:32px;font-weight:500;line-height:1.15;font-family:var(--font-sans);
    font-variant-numeric:tabular-nums;color:var(--ink)}
  .stat .s{font-size:11px;color:var(--ink-3);margin-top:8px}
  .lesson{margin-top:22px;padding:14px 16px;border-radius:var(--radius);background:var(--warn-bg);
    border-left:2px solid var(--warn);font-size:13px;color:var(--warn);line-height:1.7}
  .lesson b{color:var(--warn)}

  /* 子标签 */
  .subtabs{display:flex;gap:0;flex-wrap:wrap;margin-bottom:20px;border-bottom:1px solid var(--line)}
  .subtab{padding:10px 16px;border-radius:var(--radius);cursor:pointer;font-size:12px;
    background:transparent;border:none;border-bottom:2px solid transparent;color:var(--ink-2);transition:all .2s ease}
  .subtab:hover{color:var(--brass)}
  .subtab.on{background:transparent;border-bottom-color:var(--brass);color:var(--brass);font-weight:600}
  .subview{display:none}.subview.on{display:block}

  /* 笔记 */
  .note-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
  .note-box label{display:block;font-size:13px;font-weight:600;font-family:var(--font-serif);margin-bottom:10px;color:var(--ink)}
  .note-box textarea{min-height:132px}
  .note-box .n1 label{color:var(--down-text)}
  .note-box .n2 label{color:var(--up-text)}
  .note-box .n3 label{color:var(--brass)}

  /* 回填汇总 */
  .backfill-summary{display:flex;gap:0;flex-wrap:wrap;align-items:stretch}
  .sum-card{background:transparent;border:none;border-left:1px solid var(--line);border-radius:var(--radius);
    padding:6px 22px;min-width:132px}
  .sum-card:first-child{border-left:none;padding-left:0}
  .sum-card .n{font-size:30px;font-weight:500;font-family:var(--font-sans);line-height:1.2;font-variant-numeric:tabular-nums}
  .sum-card .l{font-size:11px;color:var(--ink-3);margin-top:6px}
  .legend{display:flex;gap:16px;flex-wrap:wrap;font-size:11px;color:var(--ink-2);margin-top:20px}

  /* 筛选 / 图表 */
  .filters{display:grid;grid-template-columns:repeat(5,1fr);gap:16px;align-items:end}
  .filters .f{min-width:0}
  .chart-card{margin-bottom:0}
  .chart-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px}
  .chart-title{font-family:var(--font-sans);font-size:15px;font-weight:500;color:var(--ink)}
  .chart-title span{color:var(--brass);font-family:var(--mono);font-size:12px;letter-spacing:1px;margin-right:9px}
  .chart-tag{font-size:11px;padding:2px 8px;border-radius:2px;background:var(--brass-dim);
    color:var(--brass);border:1px solid var(--line);white-space:nowrap;font-family:var(--mono)}
  .chart-body{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:6px;height:230px;overflow:hidden}
  .chart-q{font-size:11px;color:var(--ink-3);margin-top:12px;line-height:1.7}
  .chart-q b{color:var(--ink-2);font-weight:600}
  .chart-empty{height:100%;display:flex;align-items:center;justify-content:center;
    text-align:center;color:var(--ink-3);font-size:12px;padding:16px}

  /* Toast */
  #toast{position:fixed;left:50%;bottom:34px;z-index:100;transform:translate(-50%,18px);
    opacity:0;pointer-events:none;background:var(--bg-raised);border:1px solid var(--brass);
    color:var(--ink);border-radius:var(--radius);padding:12px 20px;font-size:13px;transition:.25s;max-width:88vw}
  #toast.show{opacity:1;transform:translate(-50%,0)}
  #toast.err{border-color:var(--up);color:var(--up-text)}

  /* 滚动条 */
  ::-webkit-scrollbar{width:10px;height:10px}
  ::-webkit-scrollbar-track{background:var(--bg)}
  ::-webkit-scrollbar-thumb{background:#d9d9d9;border:2px solid var(--bg)}
  ::-webkit-scrollbar-thumb:hover{background:#bfbfbf}

  @media(max-width:1100px){.grid-charts{grid-template-columns:1fr}.note-grid{grid-template-columns:1fr}.filters{grid-template-columns:repeat(3,1fr)}}
  @media(max-width:768px){.app-header,.app-nav{padding-left:16px;padding-right:16px}
    .grid-2{grid-template-columns:1fr}.stats{grid-template-columns:1fr}
    .filters{grid-template-columns:repeat(2,1fr)}main{padding:20px 16px 48px}
    .brand-date{margin-left:0}}
  `;
  const style = document.createElement('style');
  style.id = 'app-theme';
  style.textContent = css;
  document.head.appendChild(style);
}

/** 全局 Toast（各视图 ctx.toast 指向这里） */
function toast(msg, err = false) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.toggle('err', Boolean(err));
  t.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.remove('show'), 2600);
}

/** 同步徽章：把「数据版本 / 更新时间 / 是否连上中央源」直接摆在报头，用户无需打开控制台判断数据新旧 */
const SYNC_BADGE_ID = 'sync-badge';

/** 自动检查节流窗口（ms）：切标签页可能非常频繁，60 秒内不重复请求中央数据 */
const AUTO_CHECK_INTERVAL_MS = 60_000;
let autoSyncBusy = false; // 同一时间只允许一个自动检查在跑，避免并发合并写库
let lastAutoCheckAt = 0;  // 上次向中央源发起检查的时间戳；启动时的 bootstrap 同步也计入

/** 把 updated_at 格式化为本地时区的 MM-DD HH:mm；缺失或非法时间返回 null（由调用方显示「时间未知」） */
function formatSyncTime(value) {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 规整 revision：只有正数版本号才值得展示。
 * sync.js 对 v1 旧文件（无 revision 字段）按 revision=0 兼容，直接显示「rev 0」会让用户误以为版本号异常，
 * 因此 0 / 缺失 / 非法值一律视为「无版本号」，徽章只显示同步时间。
 */
function normalizeRevision(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/**
 * 渲染 header 同步徽章（状态机：loading → ok / warn）。
 * - fetched 且 revision > 0：ok，展示版本号与推送文件更新时间
 * - fetched 但无有效版本号（v1 旧文件 revision=0 / 字段缺失）：仍按已连接处理（ok），只展示时间，不伪造版本号
 * - !fetched：warn，「本地数据 · 未连上中央源」，失败原因只放 title —— 拉取失败不代表本机数据不可用，
 *   不应弹 toast 打断正在录入的用户
 * 徽章元素不存在（骨架被替换）或 result 为空时静默兜底，绝不影响主流程。
 */
function renderSyncBadge(result) {
  const el = document.getElementById(SYNC_BADGE_ID);
  if (!el) return;

  if (!result || typeof result !== 'object') {
    el.dataset.state = 'loading';
    el.textContent = '数据同步中…';
    el.removeAttribute('title');
    return;
  }

  if (result.fetched) {
    const time = formatSyncTime(result.updated_at) || '时间未知';
    const rev = normalizeRevision(result.revision);
    el.dataset.state = 'ok';
    el.textContent = rev !== null ? `已同步 · rev ${rev} · ${time}` : `已同步 · ${time}`;
    el.title = `中央数据文件${result.message ? `：${result.message}` : '已连接'}`;
    return;
  }

  el.dataset.state = 'warn';
  el.textContent = '本地数据 · 未连上中央源';
  el.title = `中央数据拉取失败（${result.message || '未知原因'}），当前展示本机数据`;
}

/** 仅管理员可见「管理」Tab；非管理员隐藏且不再处于激活态 */
function setAdminTabVisible(visible) {
  const tab = document.querySelector('[data-tab="admin"]');
  if (tab) tab.hidden = !visible;
  if (!visible) {
    const section = document.querySelector('[data-view="admin"]');
    if (section) section.classList.remove('is-active');
  }
}

/** 渲染 header 账号区：未登录=登录按钮；已登录=昵称/角色 + 退出；admin 才显示管理入口 */
function renderAuthHeader(session) {
  const area = document.getElementById('auth-area');
  if (!area) return;
  area.textContent = '';

  if (!session) {
    setAdminTabVisible(false);
    const login = document.createElement('button');
    login.type = 'button';
    login.className = 'btn auth-btn';
    login.textContent = '使用 WorkBuddy 登录';
    login.addEventListener('click', () => {
      loginWithWorkBuddy().catch((err) => toast(`登录失败：${err?.message || '未知错误'}`, true));
    });
    area.appendChild(login);
    return;
  }

  const role = currentRole();
  const label = document.createElement('span');
  label.className = 'auth-user';
  const displayName = session.user?.name || 'WorkBuddy 用户';
  label.textContent = `已登录 · ${displayName} · ${role === 'admin' ? '管理员' : '只读用户'}`;
  const logout = document.createElement('button');
  logout.type = 'button';
  logout.className = 'btn auth-btn';
  logout.textContent = '退出';
  logout.addEventListener('click', () => {
    logoutCloud().finally(() => location.reload());
  });
  area.append(label, logout);
  setAdminTabVisible(role === 'admin');
}

/** 首次启动导入 seed：localStorage 标记 + 幂等 createPick（唯一键 code+pick_date） */
async function bootstrap(repo) {
  let booted = false;
  try { booted = localStorage.getItem(BOOT_KEY) === '1'; } catch (_) { /* 隐私模式忽略 */ }
  const existing = await repo.listTracks();
  if (!booted && existing.length === 0) {
    for (const pick of SEED_SELECTIONS) {
      await repo.createPick(pick);
    }
    try { localStorage.setItem(BOOT_KEY, '1'); } catch (_) { /* ignore */ }
    console.info(`[bootstrap] 已导入 ${SEED_SELECTIONS.length} 条首日 seed 数据`);
  }

  // 每次启动都尝试合并 Agent 推送的选股数据（data/picks.json）：
  // 新记录直接加入，已有记录只补空字段，绝不覆盖用户手填内容。
  // syncPicks 契约上不抛异常；这里仍兜一层 try，保证任何同步意外都不会阻断后面的视图初始化。
  let result = null;
  try {
    // 云数据优先（SDK 未加载 / 查询失败时由 fetchSnapshot 回退 picks.json）
    result = await syncPicks(repo, { fetchData: fetchSnapshot });
    if (result?.fetched && (result.added || result.filled)) {
      console.info(`[sync] ${result.message}（推送文件时间 ${result.updated_at || '未知'}）`);
    }
    if (result?.fetched) {
      console.info(`[sync] 中央数据版本 rev ${result.revision ?? '未知'}，更新于 ${result.updated_at || '未知'}`);
    } else {
      console.warn('[sync] 未能拉取中央数据，回退本地数据：', result?.message || '未知原因');
    }
  } catch (err) {
    // 同步失败不影响本地数据可用
    console.warn('[sync] 推送数据合并失败，继续使用本地数据', err?.message);
    result = { fetched: false, message: err?.message || '同步异常' };
  }
  // bootstrap 的同步就是本页第一次「检查中央源」，计入节流起点，避免刚加载完切一次标签页就立刻重复拉取
  lastAutoCheckAt = Date.now();
  renderSyncBadge(result);
  return result;
}

/**
 * 切回前台 / 网络恢复时的自动检查：有变更才合并刷新并 toast，无事发生则保持安静。
 * 三重护栏：页面不可见不跑、同一时间只跑一个、60 秒节流。
 * 任何异常都在此吞掉并告警——自动检查只是「顺手更新」，绝不能让页面白屏或打断用户。
 */
async function checkForUpdate(repo, handlers) {
  if (autoSyncBusy) return;
  if (document.visibilityState !== 'visible') return;
  const now = Date.now();
  if (now - lastAutoCheckAt < AUTO_CHECK_INTERVAL_MS) return;
  autoSyncBusy = true;
  lastAutoCheckAt = now;
  try {
    const r = await syncPicks(repo, { fetchData: fetchSnapshot });
    if (!r || typeof r !== 'object') return;
    renderSyncBadge(r);
    if (!r.fetched) return; // 拉取失败：徽章已切到 warn，不弹 toast、不刷新视图
    if (r.changed === true) {
      await refreshAll(handlers);
      // v1 旧文件 revision=0 时省略版本号，避免 toast 里出现「rev 0」
      const rev = normalizeRevision(r.revision);
      toast(rev !== null ? `已同步最新数据 · rev ${rev}` : '已同步最新数据');
    }
  } catch (err) {
    console.warn('[sync] 自动检查失败，保留当前视图数据', err?.message);
  } finally {
    autoSyncBusy = false;
  }
}

/** 注册自动检查触发点：标签页重新可见（visibilitychange→visible）与网络恢复（online） */
function setupAutoSync(repo, handlers) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate(repo, handlers);
  });
  window.addEventListener('online', () => {
    checkForUpdate(repo, handlers);
  });
  // 录入页等手动触发的同步（sync.js 派发 sr:sync）也要让 header 徽章即时对齐，
  // 否则用户点了「拉取今日推送」后徽章要等到下一次自动检查才更新。
  window.addEventListener('sr:sync', (e) => renderSyncBadge(e?.detail));
}

async function main() {
  injectStyles();

  // OAuth 回调必须在任何路由守卫 / 页面初始化之前处理；成功后再查角色。
  // 任何异常都吞掉并告警，保证未登录用户也能正常看到只读页面。
  let session = null;
  try {
    session = await restoreAuthFromUrl();
    if (session) await ensureRole();
  } catch (err) {
    console.warn('[auth] 会话/角色恢复失败，按未登录继续：', err?.message);
    session = null;
  }
  renderAuthHeader(session);

  const repo = createRepository({ mode: 'local' });
  // SEC-02（已移除）：此前 `window.__repo = repo` 把整个数据 API（含
  // exportCSV()/reset()）挂到全局，任意同页脚本 / 浏览器扩展 / XSS 均可一键
  // 导出或清空用户全部交易数据。此处彻底移除，不保留全局调试后门。

  try {
    await bootstrap(repo);
  } catch (err) {
    console.error('[bootstrap] 导入 seed 失败', err);
    toast(`数据初始化失败：${err.message}`, true);
  }

  // ROB-02：注入 notifyAll，打通跨视图刷新链路。
  // entry/backfill/matrix 保存后调用 notifyAll(cause) → refreshAll(handlers, cause)，
  // 让其它视图重新取数，无需用户手动刷新浏览器。
  // 注意：handlers 在 initViews 返回时才赋值完成；这里用箭头函数闭包延迟引用，
  // 函数体在真正触发（用户保存/回填）时才求值，届时 handlers 已就绪。
  const handlers = initViews({
    repo,
    toast,
    notifyAll: (cause) => refreshAll(handlers, cause),
  });

  const router = createRouter({
    onChange(view) {
      onShow(handlers, view);
    },
  });

  // 刷新所有视图（并行加载数据）
  await refreshAll(handlers);
  // 若首个 Tab 是看板，补一次 show
  onShow(handlers, router.initial);

  // 自动检查必须在 refreshAll / handlers 就绪之后注册：触发的回调依赖二者完成首屏初始化，
  // 否则切回标签页时可能对尚未初始化的视图调用 refresh。
  setupAutoSync(repo, handlers);

  console.info('[main] 应用就绪，当前视图：', router.initial);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', main);
} else {
  main();
}
