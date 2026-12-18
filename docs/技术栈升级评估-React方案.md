# 技术栈升级评估：React + antd + WorkBuddy 云端

评估日期：2026-12-17
触发：用户提出「前端是否可用 React + antd，后端和数据库用 WorkBuddy 体系」

## 直接结论

**可以做，但不建议在现阶段做；建议把 React+antd 作为阶段B（上云时）的选型，而不是现在推倒重来。**

- **前端**：React + antd 技术上完全可行，且 WorkBuddy 环境支持（可用 Vite 构建静态产物 → sites 发布）。
- **后端/数据库**：WorkBuddy 体系下用 **cloud-service**（云数据库 + Cloud Auth + RLS + 文件存储 + 免密钥 LLM），这是对的；它属于 BaaS，**不需要自建后端服务器**。
- **但**：现在这版刚跑通的原生实现已经覆盖 P0 全部功能、17 项测试通过、零依赖零构建。此刻换 React 是**纯成本投入，没有功能收益**。

## 为什么现在不建议换

| 维度 | 现状（原生 ES Module） | 换 React + antd |
|---|---|---|
| 开发成本 | 已完成，可直接用 | 全部重写五个视图，1–2 周 |
| 依赖/构建 | 零依赖，`python3 -m http.server` 即跑 | 需 Vite + node_modules + 构建步骤 |
| 数据量匹配 | 年约 2500 行，状态简单 | antd 的表格/表单能力对这点数据属于杀鸡用牛刀 |
| 维护 | 单文件模块，改一处即可 | 组件树 + 状态管理，心智负担上升 |
| 离线可用 | 原生保证 | 需额外处理（构建产物可离线，但 antd 包体积大） |
| 收益 | — | 组件复用、UI 一致性、生态丰富——但本项目视图少，收益有限 |

**核心判断**：你的痛点是"打字多、事后想不起选股理由"，这是**交互设计问题**，不是框架问题。换 React 不会自动解决它；而本项目已经用"批量粘贴 + 标签点选 + 卖点必填"解决了。

## 什么时候值得换（触发条件）

满足以下**任两条**时，升级 React + antd 才划算：
1. 视图数量从 5 个涨到 10 个以上，组件复用需求明显；
2. 需要复杂的表单联动 / 表格编辑 / 弹窗流程，原生 JS 维护吃力；
3. 多人协作开发，需要组件规范与类型约束（可加 TypeScript）；
4. 上云后要做多用户 / 权限 / 复杂看板，antd 的 Pro 组件能省大量工时；
5. 你或团队更熟悉 React 生态，长期维护效率高于重写成本。

## 如果决定升级：推荐架构（阶段B 一步到位）

```
┌─────────────────────────────────────────┐
│  前端：React 18 + antd 5 + Vite + TS     │
│  - 五个视图 → React 组件                 │
│  - 状态：Zustand（轻量）或 React Context  │
│  - 图表：ECharts (echarts-for-react)     │
│  - 构建产物静态托管 → workbuddy_sites_deploy │
└──────────────────┬──────────────────────┘
                   │ DataRepository 接口（不变！）
┌──────────────────▼──────────────────────┐
│  后端能力：WorkBuddy cloud-service (BaaS) │
│  - 云数据库：8 张表，user_id + RLS 隔离   │
│  - Cloud Auth：邮箱/微信/WorkBuddy 登录   │
│  - 文件存储：截图 Blob                   │
│  - 免密钥 LLM：可选做复盘摘要            │
│  - 自动取数：WorkBuddy 定时任务 + westock-mcp 写库 │
└─────────────────────────────────────────┘
```

**关键红利**：现在这版已经把 `DataRepository` 做成了接口抽象（`createRepository({mode})`）。升级 React 时，**数据层 22 个模块可以原样保留**——React 组件只是换一种方式调用同样的 `repo.createPick / getStats / listTracks`。这是当初坚持 adapter 抽象的价值兑现。

## 迁移路径（若决定做）

1. **保留**：`app/src/model/`、`app/src/repository/`、`app/src/storage/`（数据层不动）
2. **新建**：`app-react/` 目录，Vite + React + antd + TS 脚手架
3. **逐个迁移视图**：entry → review → backfill → history → dashboard，每个视图用 antd 组件重写，但调用同一套 repo API
4. **接入 cloud-service**：`createRepository({mode:'cloud'})` + 云数据库适配器 + Auth/RLS
5. **双跑验证**：React 版与原生版对同一份 seed 数据，确认 17 项测试口径一致（5涨5跌、−1.67、−48670万）
6. **切换**：验证通过后，sites 发布 React 构建产物，原生版归档

## 关于 WorkBuddy 云端能力的边界（必须知道）

- cloud-service 是 **BaaS**，提供数据库/认证/存储/免密钥 LLM，但**不是通用后端**——不能跑你自己的 Node API 逻辑。
- 行情自动取数靠 **WorkBuddy 定时任务 + westock-mcp** 写云数据库，不是网页自己调接口；网页只读云库。
- 上云**必须同时启用 Cloud Auth + RLS**，禁止先上无登录的公开云库（隐私红线：选股/买卖点是敏感数据）。
- 部署：Vite 构建产物用 `workbuddy_sites_deploy` 发布，链接稳定；换域名会破坏登录的 Origin 精确匹配。

## 建议的下一步

- **现在**：继续用已跑通的原生版本，把 P0 流程用一周真实数据验证（这才是当前最高价值）。
- **触发条件满足时**：按上面路径升级，数据层零改动，只重写视图层。

## 免责声明

本文档为技术方案评估，不构成投资建议。市场有风险，投资需谨慎。
