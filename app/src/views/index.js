/**
 * views/index.js — 视图注册表，供 main.js 统一初始化
 */
import { initEntry } from './entry.js';
import { initReview } from './review.js';
import { initBackfill } from './backfill.js';
import { initHistory } from './history.js';
import { initDashboard } from './dashboard.js';
import { initHeatmap } from './heatmap.js';
import { initMatrix } from './matrix.js';
import { initAdmin } from './admin.js';

export const VIEW_REGISTRY = Object.freeze({
  entry: initEntry,
  review: initReview,
  backfill: initBackfill,
  history: initHistory,
  heatmap: initHeatmap,
  matrix: initMatrix,
  dashboard: initDashboard,
  admin: initAdmin,
});

/** 初始化所有视图，返回句柄 map（含可选 show 钩子） */
export function initViews(ctx) {
  const handlers = {};
  for (const [name, init] of Object.entries(VIEW_REGISTRY)) {
    handlers[name] = init(ctx) || {};
  }
  return handlers;
}

/** 刷新失败横幅的 DOM id（页面顶部持久展示） */
const ERROR_BANNER_ID = 'stockreview-refresh-error';

/**
 * 持久展示「部分数据加载失败 + 重试按钮」横幅（ROB-05）。
 * - failures 为空时移除横幅，避免历史错误残留。
 * - 使用内联样式，不改动由其它模块负责的 Ledger 主题注入（injectStyles）。
 * - 重试即再调一次 refreshAll，成败由 refreshAll 再次调用本函数更新。
 */
function renderRefreshError(failures, retry) {
  if (typeof document === 'undefined') return;

  let banner = document.getElementById(ERROR_BANNER_ID);

  if (!failures.length) {
    if (banner) banner.remove();
    return;
  }

  if (!banner) {
    banner = document.createElement('div');
    banner.id = ERROR_BANNER_ID;
    banner.setAttribute('role', 'alert');
    Object.assign(banner.style, {
      position: 'fixed', top: '0', left: '0', right: '0', zIndex: '9999',
      boxSizing: 'border-box', display: 'flex', alignItems: 'center',
      gap: '12px', flexWrap: 'wrap', padding: '10px 32px',
      background: '#fff1f0', color: '#cf1322',
      borderBottom: '1px solid #ffa39e',
      font: '13px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
    });
    const anchor = document.body.firstChild;
    if (anchor) document.body.insertBefore(banner, anchor);
    else document.body.appendChild(banner);
  }

  const names = failures.map((f) => f.name).join('、');
  banner.textContent = '';

  const msg = document.createElement('span');
  msg.textContent = `部分数据加载失败（${names}），当前显示的可能不是最新数据。`;
  banner.appendChild(msg);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '重试';
  Object.assign(btn.style, {
    background: 'transparent', color: '#cf1322', border: '1px solid #ffa39e',
    borderRadius: '6px', padding: '4px 12px', cursor: 'pointer', font: 'inherit',
  });
  btn.addEventListener('click', () => {
    btn.disabled = true;
    btn.textContent = '重试中…';
    // refreshAll 结束时会依据最新结果重绘或移除本横幅
    retry();
  });
  banner.appendChild(btn);
}

/**
 * 刷新所有视图（首启加载 seed 后调用；cause 为触发刷新的视图名，可跳过避免重复刷新）。
 * 汇总各视图刷新失败项：仅 console.error 会让用户看到「一切正常的空界面」（ROB-05），
 * 因此在页面顶部持久展示失败横幅并提供重试按钮。
 */
export async function refreshAll(handlers, cause) {
  const failures = [];
  for (const [name, h] of Object.entries(handlers)) {
    if (name === cause) continue;
    if (typeof h.refresh === 'function') {
      try {
        await h.refresh();
      } catch (err) {
        console.error(`[view:${name}] refresh 失败`, err?.name, err?.message, err?.stack);
        failures.push({ name, err });
      }
    }
  }
  renderRefreshError(failures, () => refreshAll(handlers));
}

/** 视图切到一起时调用（如看板 resize） */
export function onShow(handlers, view) {
  const h = handlers[view];
  if (h && typeof h.show === 'function') h.show();
}

export default initViews;
