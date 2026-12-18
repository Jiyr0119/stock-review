# 阶段B 设计：云数据库 + 登录 + 管理员/普通用户权限

> 状态：**第一轮已上线**（2026-12-18 09:20 云服务激活、云表/RLS/10 条数据已建好、前端登录与读写链路已发布；云库 `user_roles` 已存在 admin 角色记录，管理员已就位）
> 背景：用户 12-17 晚确定方案 2 —— 前端 + 后端逻辑 + 云数据库；数据录入先由 Agent 在对话中直接落库；线上他人只读。
> 同日进一步升级为：**管理系统形态**，需要登录，区分「管理员（读写）」与「普通用户（只读）」。

---

## 1. 产品形态（用户原话拆解）

| 角色 | 是否需要登录 | 能做什么 |
|---|---|---|
| 访客（未登录） | 否 | 打开即看系统默认数据（只读） |
| 普通用户（已登录，默认角色） | 是 | 只读；看不到任何写入口 |
| 管理员 | 是 | 读 + 写（录入/修改选股、补行情、回填 T+N、维护数据版本） |
| Agent（对话内） | — | 用云端管理凭据直接写库（等价管理员），每次写入 revision +1 |

要点：
- 「进来就可以看」：读不拦；「要读写就得登录，且只有管理员能写」。
- 若后续要求「看也必须登录」，只需把读策略从 `anon` 收紧到 `authenticated`，前端加登录墙即可，数据结构不变。
- 普通用户在本机的复盘笔记/自制标签仍只存本地，不入库（与阶段A 口径一致）。

---

## 2. 架构（三层，职责写清）

```
┌────────────────────────────── 前端（app/，纯静态 ESM，无构建）──────────────────────────────┐
│ 读：Cloud SDK（CDN 全局 WorkBuddyCloud）→ cloud.database.from('picks')...select()             │
│ 登录：cloud.auth（登录方式待定，见 §6）→ 会话自动携带，不手写 token                             │
│ 角色：读 user_roles → 决定是否显示「管理」入口（仅 UI，安全边界在数据库 RLS）                   │
│ 回退：云端不可达时用随站发布的 data/picks.json（只读兜底），徽章显示「离线副本」               │
└───────────────────────────────────────────────────────────────────────────────────────────┘
                     │ HTTPS（SDK 自动带 publishableKey / 会话）           ▲
                     ▼                                                    │ 管理凭据（仅 Agent 工具，不进前端）
┌────────────────────────────── 后端逻辑（数据库内聚，不自建服务器）───────────────────────────┐
│ RLS 策略：读=公开；写=仅 is_admin()                                                           │
│ RPC：publish_revision(note) —— 原子 revision+1、写 updated_at（管理员与 Agent 共用）          │
│ 触发器：新用户注册自动建 user_roles(role='user')；唯一约束 (code,pick_date) / (code,pick_date,tn) │
└───────────────────────────────────────────────────────────────────────────────────────────┘
                     │
                     ▼
┌────────────────────────────── 云数据库（PostgreSQL，WorkBuddy cloud-service）───────────────┐
│ user_roles / dataset_meta / picks / forward_performance （+ 可选 daily_reviews）              │
└───────────────────────────────────────────────────────────────────────────────────────────┘
```

选型结论：
- **不自建 Node 后端**：权限与业务一致性由 PostgreSQL RLS + 约束 + RPC 承担，符合 `cloud-service` 技能要求（客户端只走官方 SDK，不手写 `/.cloud/**` fetch）。
- 前端仍为原生 ESM 静态站，但改为 **CDN 引入** `@tencent-ai/workbuddy-cloud-sdk@dev/lib/index.global.js`（`index.html` 加 script，CSP 放行该域），不引构建链。
- 发布必须带 `appId = wbapp_vDpy2SN8sRc5N32M6FYsEy`，保持预留域名与 cloud Origin 一致。

---

## 3. 数据模型（public schema）

| 表 | 关键列 | 约束/说明 |
|---|---|---|
| `user_roles` | `user_id text pk`, `role text check in ('admin','user')`, `display_name`, `created_at` | 无行 = 普通用户；`is_admin()` 查此表 |
| `dataset_meta` | `id int pk default 1`, `revision int not null`, `updated_at timestamptz`, `source text`, `note text` | 单行表；所有写操作后调用 `publish_revision()` |
| `picks` | `code text`（6位含前导零）, `pick_date date`, `pick_time text`, `pick_price numeric`, `name text`, `signal_tags jsonb`, `sector`, `credibility`, `reason`, `plan_buy`, `plan_sell`, 各 `*_status`, `created_at`, `updated_at` | 唯一 `(code, pick_date)`；check `code ~ '^\d{6}$'`、`pick_price > 0` |
| `forward_performance` | `code`, `pick_date`, `tn int check in (1,3,5)`, `target_date date`, `quote_date date`, `tn_close numeric`, `status text check in ('filled','pending','not_due','missing')` | 唯一 `(code, pick_date, tn)`；check：status='filled' 必须有 tn_close 与 quote_date（反编造，落库层兜底） |
| `daily_reviews`（可选，阶段后做） | `code`, `pick_date`, `body`, `author`, `updated_at` | 仅管理员可写；普通用户本地笔记不入库 |

派生值（`tn_return`、`drift_pct`、涨跌家数等）**不落库或只作展示**，仍由前端 `derive.js` 按同一公式计算，保持口径唯一。
`app/data/picks.json` 保留为「离线兜底副本 + 历史归档」，每次发布同时更新。

---

## 4. RLS 策略草图

```sql
alter table picks enable row level security;
create policy picks_read  on picks for select to anon, authenticated using (true);
create policy picks_write on picks for all    to authenticated
  using (is_admin()) with check (is_admin());
-- forward_performance / dataset_meta / user_roles 同理；user_roles 读：authenticated 仅能读自己那行
create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from user_roles where user_id = auth.uid() and role = 'admin');
$$;
```
- 管理员开通：Agent 用管理工具执行 SQL，把指定 `user_id` 写为 admin（首个管理员 = 用户本人的登录账号）。
- 注册触发器：`auth.users` 新增 → `user_roles` 插入 `role='user'`（若该机制不暴露触发器，则前端首次登录时 upsert 自己为 'user'，并限制只能插入 role='user'）。

---

## 5. 前端改造点

1. `app/src/cloud.js`（新增）：读取 `publicConfig`（endpoint / publishableKey / oauthRelayBaseUrl），初始化单例；失败返回 null，调用方走离线兜底。
2. `app/src/sync.js`：`syncPicks` 增加云数据源分支——拉 `dataset_meta` + `picks` + `forward_performance`，组装成与 picks.json v2 相同的对象后复用现有合并逻辑（合并规则不变：客观覆盖、主观只补空）。
3. `app/index.html` header：同步徽章右侧加「登录 / 管理员」入口；登录后显示角色；管理员显示「管理」Tab（新增/编辑/T+N 回填/发布 revision）。
4. 新增「管理」视图（仅 `is_admin()` 为真时渲染）：表单写 `picks` / `forward_performance`，保存后 `rpc('publish_revision')`，前端本地 refreshAll，徽章 revision 更新。
5. 普通用户/访客：不渲染写入口；即便绕过 UI，数据库 RLS 也会拒绝（写入返回空数组或 42501）。
6. 错误处理：未登录点写 → 引导登录；RLS 拒绝 → 明确提示无权限；云端不可达 → 用 picks.json 兜底并在徽章标注。

---

## 6. 待用户确认（次日开工前问一句即可）

1. **登录方式**：WorkBuddy 账号登录 / 邮箱验证码 / 手机号短信 / 微信扫码（cloud-service 支持的方式里选一，推荐 WorkBuddy 账号或邮箱）。
2. **管理员账号**：用你登录后的账号作为首个管理员（默认）。
3. 普通用户角色是否默认「注册即普通用户」（默认是）。

---

## 7. 实施步骤（次日按序执行）

1. `workbuddy_cloud_service inspect` → 确认环境状态（12-17 22:10 的 activate 被中断，状态未知；未激活则重新 `activate`，reuse + `wbapp_vDpy2SN8sRc5N32M6FYsEy`）。
2. 读 `references/database/management.md`、`references/auth/code-generation.md`、`references/auth/management.md`，按文档建表/策略/函数/触发器（管理工具 SQL，不手写 HTTP）。
3. 迁移现有 10 条 picks + dataset_meta(revision=1) 入库；核对条数与字段。
4. 前端接入 SDK + 登录 + 角色 + 只读展示；线上验证：未登录可见、未登录写被拒、普通用户写被拒、管理员可写并 revision+1。
5. 发布：`workbuddy_sites_deploy` 带 `appId`，CSP 放行 SDK CDN 域；线上核对徽章与数据。
6. 更新 `docs/数据发布SOP.md`（发布改为云库 + revision）、README、工作日志。

---

## 8. 明确不做 / 红线

- 不在前端放任何管理密钥；`publishableKey` 仅作应用标识（服务端强制 Origin 校验）。
- 不自建服务器、不手写 `/.cloud/**` 请求、不引入 CloudBase 旧 SDK。
- 不把 `tracking/`、截图、`daily/` 上传云端或发布目录。
- 合规口径不变：禁「胜率/荐股/牛股/稳赚」等，n<5 不下结论，行情标注来源时间，不构成投资建议。
