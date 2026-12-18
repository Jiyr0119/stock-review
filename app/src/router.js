/**
 * router.js — 基于 data-tab / data-view 的轻量视图路由
 *
 * 骨架 index.html 中：
 *   <button class="tab-btn" data-tab="dashboard" aria-selected="true" ...>
 *   <section id="view-dashboard" class="view is-active" data-view="dashboard" ...>
 * 路由只负责同步 aria-selected 与 .is-active，不碰内容渲染。
 */

export function createRouter({ onChange } = {}) {
  const tabs = Array.from(document.querySelectorAll('[data-tab]'));
  const views = Array.from(document.querySelectorAll('[data-view]'));
  const known = new Set(views.map((v) => v.dataset.view));

  const initial = tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.dataset.tab
    || views.find((v) => v.classList.contains('is-active'))?.dataset.view
    || views[0]?.dataset.view
    || 'dashboard';

  let current = null;

  function show(view) {
    if (!known.has(view) || view === current) return;
    current = view;
    for (const tab of tabs) {
      tab.setAttribute('aria-selected', tab.dataset.tab === view ? 'true' : 'false');
    }
    for (const section of views) {
      section.classList.toggle('is-active', section.dataset.view === view);
    }
    if (typeof onChange === 'function') onChange(view);
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => show(tab.dataset.tab));
  }

  function getCurrent() {
    return current;
  }

  // 初始态：不触发 onChange，避免重复初始化；由 main.js 显式调用首个 show。
  return { show, getCurrent, tabs, views, initial };
}

export default createRouter;
