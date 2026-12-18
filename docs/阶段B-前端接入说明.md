# 阶段B 前端接入说明（登录 / 云数据 / 管理员）

> 2026-12-18。原生 ESM 静态站，`app/index.html` 在入口模块前以 CDN IIFE 引入 `@tencent-ai/workbuddy-cloud-sdk`，全局 `WorkBuddyCloud`。所有配置来自 `publicConfig`，未改域名。

## 登录与角色

- 报头账号区：未登录显示「使用 WorkBuddy 登录」；点击后 `cloud.auth.signInWithOAuth({provider:'workbuddy', redirectTo: 站点根路径 + 业务参数})`，同标签页 `location.assign(data.url)`。
- 回调在 `main()` 最开头、任何路由/初始化之前处理：`restoreAuthFromUrl()` 仅按 `provider=workbuddy` 调 `handleWorkBuddyCallback`，成功后用 `history.replaceState` 只删 `code/state/provider`，保留 `sharecode` 等业务参数；无回调参数则用 `getSession()` 恢复会话。
- 有会话时 `ensureRole()` 查 `user_roles`，无行则 `insert({role:'user'})`（`user_id` 由 DB 默认 `auth.uid()` 填），角色只缓存内存。header 显示「已登录 · 昵称 · 管理员/只读用户」，退出调用 `signOut()` 后重建页面。
- 仅 `role==='admin'` 显示「管理」Tab；角色仅控制 UI，**安全边界在数据库 RLS**。

## 云数据源

- `fetchSnapshot()` 并行查 `dataset_meta(id=1)` / `picks` / `forward_performance`，numeric 字符串 `Number()` 归一，T+N 按 `code|pick_date` 分组，组装成与 `app/data/picks.json` v2 完全相同的结构，交给 `syncPicks(repo,{fetchData:fetchSnapshot})` 复用原有合并口径（主观只补空、客观权威覆盖、幂等、meta、`sr:sync` 事件均不变）。
- 启动 bootstrap、60 秒节流自动检查、录入页「拉取今日推送」三处都注入了 `fetchData`。
- 任一云端查询失败 → `console.warn` → 回退 `fetch('./data/picks.json',{cache:'no-store'})`；两者都失败返回 `null`，`syncPicks` 返回既有 `failResult`，徽章显示「本地数据 · 未连上中央源」，不白屏。

## 管理员操作

- 「管理」视图：未登录给出登录按钮；已登录非管理员明确显示「只读用户，无写入权限」且不渲染任何保存按钮；管理员看到两个表单：
  1. 新增/更新选股（代码、日期、时间、价格、名称、信号标签逗号分隔、理由、可信度）→ `savePickCloud`，`onConflict 'code,pick_date'`；
  2. T+N 回填（代码、日期、tn、收盘价、行情日期、状态）→ `saveTNCloud`，`onConflict 'code,pick_date,tn'`。
- 任一保存成功后 `bumpRevision('管理员录入/回填')`（dataset_meta revision+1，`.select()` 校验 affected>0），再 toast + `notifyAll('admin')` 刷新其它视图。
- 错误按 `error.code`：`23505` 重复、`42501`/空数组无权限、其他显示 message；绝不谎报成功。

## 排错

- 看不到「管理」Tab：确认已登录且 `user_roles` 中本人 `role='admin'`；角色只由服务端数据决定。
- 徽章显示「未连上中央源」：云端不可达或 CSP/`connect-src` 拦截，已自动用 `picks.json` 只读兜底；查看控制台 `[cloud]` warn。
- 写入提示无权限：该账号非管理员，或 RLS 拒绝（会返回空数组，前端按 42501 处理）。
- OAuth 在 localhost / 预览域名不可用（平台限制），需在已发布 HTTPS 域名验证；SDK 未加载时登录入口会提示「云服务未加载」。
- 验证：`node --check` 覆盖全部改动 JS；`npm test` 52/52；浏览器首屏需确认登录按钮、同步徽章与 7+1 个 Tab 正常。
