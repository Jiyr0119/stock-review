# 数据发布 SOP（截图录入 → 校验 → 发布 → 到期统计）

> 适用项目：`/Users/jonathan/Documents/stock-review/`（每日选股复盘 · 阶段B 第一轮已上线，云库为事实源）
> 事实源：`app/data/picks.json`（`schema_version: 2`）　｜　校验器：`scripts/validate-picks.mjs`（零依赖，Node >= 18）
> 配套口径：`数据字段规范.md`、`app/src/model/derive.js`（公式唯一事实源）、`docs/合规文案包.md`、`docs/每日使用流程-截图推送版.md`
> 当前基线：`revision 1` · `updated_at 2026-12-17T21:55:00+08:00` · 10 条记录（pick_date 均为 2026-12-17）

> **2026-12-18 起为阶段B 云库模式**：云库 `public.picks` / `public.forward_performance` / `public.dataset_meta` 是唯一事实源，`app/data/picks.json` 降级为离线兜底副本。所有 S1–S5 步骤中「写 `picks.json`」一律理解为「写云库（Agent 用数据库管理工具 / 管理员在页面表单写入），随后同步更新本地 `picks.json` 作为兜底副本」；发布时必须带 `appId=wbapp_vDpy2SN8sRc5N32M6FYsEy`，否则 Origin 变化会导致登录失效。角色：未登录与登录普通用户只读，管理员可写（详见 `docs/阶段B-云数据库与权限设计.md`）。验证revision 时以云库 `dataset_meta.revision` 为准，页面徽章须与之一致。

---

## 1. 目的与适用范围

把「用户发选股截图 → Agent 识别录入 → 校验 → 发布上线 → 所有人可见 → T+5 到期统计回填与归档」固化成一套可照着执行、可复核的步骤与红线。**超短线只跟踪 T+5**（入选后第 5 个交易日）；满 5 个交易日回填后该批次归档、停止跟踪，历史查询仍可查已归档批次。

| 适用 | 不适用 |
|---|---|
| Agent 对 `app/data/picks.json` 的任何改动：新增选股、补收盘行情、T+5 回填、更正、回滚 | 访客在自己浏览器里的手动录入、复盘笔记（见 §2、§3） |
| 把 `app/` 目录发布为线上静态站点并核对 | 改界面/改代码（走开发与测试流程） |

**总原则**：先校验、后发布；先事实、后判断；拿不到就写 `null` + 状态，绝不编造。

---

## 2. 角色与发布模型（重要）

| 角色 | 是什么 | 谁能改 |
|---|---|---|
| 云库 `public.picks` / `public.forward_performance` / `public.dataset_meta` | **唯一事实源**（阶段B 第一轮起） | Agent（按本 SOP）与管理员（页面表单） |
| 离线副本 `app/data/picks.json` | 云端不可达时的只读兜底副本 | 仅 Agent（按本 SOP）同步更新 |
| 线上站点 | `app/` 目录的**静态只读副本**（WorkBuddy 静态托管） | 仅通过发布动作更新 |
| 访客浏览器 | 本地库（localStorage / IndexedDB）；启动、刷新、切回标签页时拉取 `data/picks.json` 合并 | 访客本人 |

单向发布链路（**不是**双向同步）：

```
用户截图 → Agent 识别 → 改写 app/data/picks.json（revision +1）
        → npm run validate:picks + npm test → 发布 app/ 目录
        → 访客刷新 / 切回标签页自动拉取合并（无需访客操作）
```

- **成立的说法**：「Agent 更新并发布后，访客刷新页面或切回标签页就能看到最新数据。」
- **不成立 / 不夸大**：访客在自己浏览器里的手动录入、复盘笔记、执行纪律价**只存在其本地，不会回传**，不会进入 `picks.json`，其他人看不到。阶段B 云数据库已启用，但角色分层：**管理员可写入云库，普通用户/访客只读**；普通用户的个人笔记仍不入库。

---

## 3. 字段所有权（合并口径）

| 字段组 | 字段 | 同步行为 | 说明 |
|---|---|---|---|
| 客观字段 · 当日行情 | `daily_quotes`（`quote_date`、`close_price`、`change_pct`、`entry_change_pct`、`drift_pct`、`main_net_wan`、`turnover_pct`、`volume_ratio`） | **以中央文件为准，覆盖本地旧值** | 盘后取数一次写全；`drift_pct` 由公式派生 |
| 客观字段 · 后续表现 | `forward_performance`（`tn`、`target_date`、`quote_date`、`tn_close`、`tn_return`、`status`；**仅 `tn=5` 一条**） | **以中央文件为准，覆盖本地** | 收益由应用派生，不手写 |
| 主观字段 | `signal_tags`、`sector`、`credibility`、`reason`、`plan_buy`、`plan_sell` | **只补空**：本地为空才写入，已有值不覆盖 | 访客手填过的永远以本地为准（含本人预设的执行纪律价） |
| 本地专属 | 复盘笔记（`daily_review`）、访客自行录入的选股与手填值 | 永远只在访客本地 | 不写入中央文件，不发布 |

**红线**：
- 不要企图用 `picks.json` 改访客已有的主观判断或复盘笔记。
- 要让某条主观信息对所有人可见，写进中央文件即可，但仅在访客本地为空时才会被采用。
- 主观字段「只补空、不覆盖」意味着：访客本地已有值（含自己手填的理由、板块、纪律价）不会被中央文件改写；这是保护访客录入的设计行为，不是故障。访客如需看到中央文件里的内容，需在本地无该字段值的环境（如新浏览器/新设备）打开。

---

## 4. 标准流程五步（S1–S5）

| 步骤 | 输入 | 关键动作 | 校验 | 输出 |
|---|---|---|---|---|
| S1 受理截图 | 用户截图 + 文字 | 存档、记录时点与来源、读码 | 代码/名称/时点/现价读得出且经确认 | 待录入清单 |
| S2 录入 | 清单 + 现有 `picks.json` | 写 `records`、`revision+1`、`updated_at`、`source` | 无占位串、无编造、键唯一 | 更新后的 `picks.json` |
| S3 校验 | `picks.json` | `npm run validate:picks` + `npm test` | 必须 0 错误、测试全绿 | 校验通过的文件 |
| S4 发布 | `app/` 目录 | 发布静态站点（仅 `app/`） | `curl` 线上 `data/picks.json` 的 revision 一致 | 线上新版 |
| S5 验证与记录 | 线上地址 | 看徽章、抽查 1 条、记工作日志、回复用户 | 见 §8 验收清单 | 发布闭环 |

### S1 受理截图
- 动作：
  1. 原图存档到项目本地 `screenshots/`（已被 `.gitignore` 忽略；**禁止进入 `app/` 发布目录**），建议命名 `YYYY-MM-DD_HHmm_来源.png`。
  2. 记录：截图时点（如 `10:06`）、推送时间、来源（截图：用户自选列表；收盘：腾讯自选股 / westock-mcp）。
- 校验：逐只能读出 6 位代码（**保留前导零**，如 `000823`）、名称、入选时点、入选价；读不清的当场向用户确认，不猜。

### S2 录入 `app/data/picks.json`
- 动作：
  1. 顶层：`revision` = 当前值 + 1；`updated_at` = 当前北京时间（`+08:00`）；`source` 写清本轮来源与时间。
  2. `records` 按 `数据字段规范.md` 写；拿不到就 `null`（或省略）+ 对应状态；**禁止占位串**。

> 下方 JSON 仅为**格式示意**，其中价格/涨跌数值是虚构占位，不得当作真实行情抄入。

```json
{
  "schema_version": 2,
  "revision": 2,
  "updated_at": "2026-12-17T22:10:00+08:00",
  "source": "用户截图 2026-12-17 10:06 + 腾讯自选股 2026-12-17 收盘（westock-mcp，22:08 取数）",
  "records": [
    {
      "code": "603119", "pick_date": "2026-12-17", "pick_time": "10:06",
      "pick_price": 69.29, "name": "浙江荣泰",
      "signal_tags": [], "signal_status": "待补充",
      "sector": null, "sector_status": "待补充",
      "credibility": null, "credibility_status": "待评估",
      "reason": null, "reason_status": "待补充",
      "daily_quotes": {
        "quote_date": "2026-12-17", "close_price": 67.55,
        "change_pct": 1.24, "entry_change_pct": 3.85, "drift_pct": -2.61,
        "main_net_wan": 2520, "turnover_pct": 7.04, "volume_ratio": 1.09
      }
    }
  ]
}
```

- 字段规则速查：

| 字段 | 要求 | 常见错误 |
|---|---|---|
| `code` | 6 位数字**字符串**，保留前导零 | 写成数字 `603119` / `823`，或 `"000823.0"` |
| `pick_date`、`quote_date` | 真实存在的 `YYYY-MM-DD`；`quote_date >= pick_date` | `2026-02-30`、`2026/12/17`、`quote_date` 早于入选日 |
| `pick_price`、`daily_quotes` 各数值 | 有限数字（正数/可负）；无数据写 `null` 或省略 | `"69.29"`、`"-"`、`"待补充"` |
| `name` | 非空字符串 | 空串、纯空格 |
| `signal_tags` | 字符串数组（无标签写 `[]`） | 字符串 `"截图"`、元素为空串 |
| `*_status` | 只能取枚举或 `null`：`signal_status` 已记录/已补充/待补充；`sector_status` 已补充/已记录/待补充；`credibility_status` 已评估/待评估；`reason_status` 已记录/已补充/待评估/待补充/回溯补充（英文枚举 `filled/pending/missing/not_due/retroactive` 亦接受） | 写 `"待填"`、`"OK"` 等自造值 |
| `(code, pick_date)` | 文件内唯一 | 同一只股票同日重复新增 |
| `drift_pct` | `roundHalfUp(change_pct − entry_change_pct, 2)`，容差 0.005；建议省略由应用派生 | 手抄错值（如 −0.5 实为 −0.84） |

- 红线：理由不编造（截图没写就 `reason: null, reason_status: "待补充"`）；`*_status` 里写「待补充/待评估」可以，数据字段里出现「待补充/待填/-/空串」一律判错。

### S3 校验（必须 0 错误）

```bash
cd /Users/jonathan/Documents/stock-review
npm run validate:picks      # = node scripts/validate-picks.mjs [文件] [--json]，默认 app/data/picks.json
npm test                    # node --test，单测全绿
npm run check               # 一步完成：校验 + 全部单测
```

- 通过标准：打印 `✓ 校验通过` + 摘要（`schema_version / revision / updated_at`、记录数、`daily_quotes` 数、T+5 已填/未填数、错误 0），退出码 `0`。
- 失败时逐条修复 `✗ [记录序号 code] 原因` 后重跑，**不得跳过、不得放宽校验器**。
- 校验器不做关键词/合规审查（避免误伤正常文案），合规由 §9 约束。

### S4 发布
- 发布目录**只含 `app/`**：`index.html`、`data/picks.json`、`src/`、`vendor/`。
- **不发布**：`tracking/`（含 `选股跟踪.csv`）、`daily/`、`docs/`、`templates/`、`screenshots/`、`scripts/`。
- 动作：在 WorkBuddy 会话内用静态托管发布能力（「发布为应用」/ `workbuddy_sites_deploy`）发布 `app/` 目录，沿用现有线上地址。
- 校验（`BASE` 为线上地址；站点按分享码发放访问 cookie，**直接 curl 数据文件会返回 403**，须先取 cookie）：

```bash
BASE="https://stock-review-ledger.app.workbuddy.host"; SHARE="?sharecode=P7KHIWTB5D"; UA="Mozilla/5.0 Chrome/126"
# ① 先访问分享页，cookie 落到 /tmp/srjar
curl -sS -c /tmp/srjar -A "$UA" -o /dev/null "$BASE/$SHARE"
# ② 带 cookie 取线上数据文件并打印版本
curl -fsS -b /tmp/srjar -A "$UA" "$BASE/data/picks.json?t=$(date +%s)" | node -e '
let s="";process.stdin.on("data",d=>{s+=d}).on("end",()=>{const j=JSON.parse(s);
console.log("revision="+j.revision,"updated_at="+j.updated_at,"records="+j.records.length)})'
```

  输出的 `revision`、`updated_at` 必须与本机 `app/data/picks.json` **完全一致**；不一致不得宣告已发布（见 §10）。页面侧核对以浏览器打开分享链接看页头徽章为准。

### S5 验证与记录
1. 线上打开应用：页头同步徽章显示 `已同步 · rev N · 时间`（N = 本次 `revision`，时间 = `updated_at`）；刷新一次仍一致。
2. 抽查：切到「历史查询 / T+5 矩阵」核对本轮 1 条记录的代码（含前导零）、名称、入选价、收盘价。
3. 发布记录：把本次 `revision`、`updated_at`、变更摘要（新增/补录/回填条数、校验结果、线上地址）写入 **WorkBuddy 工作日志**；不在仓库新建发布记录文件。
4. 回复用户：本轮更新几条、当前 `revision`、请其刷新页面或切回标签页。

---

## 5. T+5 到期统计流程（含归档）

### 5.1 到期日（以 2026-12-17 批次为例）

| 项 | 到期日 | 说明 |
|---|---|---|
| T+5 | 2026-12-24（周四） | 入选后第 5 个交易日收盘；12-18=T+1、12-21=T+2、12-22=T+3、12-23=T+4、12-24=T+5，跳过周末 12-19/20 |

> 只跟踪 T+5 一个到期日。按交易日递推、跳过周末；法定节假日休市顺延，以交易日历（`app/src/model/trading-calendar.js`）为准；后续批次同理现算，不套用上表。

### 5.2 步骤
1. **确认到期**：到期日（入选后第 5 个交易日）已收盘（15:00 后）且该股当日正常交易。**未到期绝不写入**。
2. **取数**：用 westock-mcp 取当日收盘价，记录取数时间与来源（如「腾讯自选股 westock-mcp 2026-12-24 15:35」）；停牌/未取到 → 不估算。
3. **写入**：在对应记录写 `forward_performance`（每 `(code, pick_date)` 只有单条 `tn: 5`）：

```json
"forward_performance": [
  { "tn": 5, "target_date": "2026-12-24", "quote_date": "2026-12-24", "tn_close": 68.10, "status": "filled" }
]
```

   - 停牌/未取到（**pending 写法**）：`{ "tn": 5, "target_date": "2026-12-24", "quote_date": null, "tn_close": null, "status": "pending" }`，等复牌取到收盘价后再改为 `filled`。
   - 未到期可省略该项，或写 `status: "not_due"`、`tn_close: null`。
   - 不再跟踪 T+1/T+3：旧库里的 `tn=1` / `tn=3` 记录仍可读、不参与统计，也不写新值。
   - `tn_return` **不手写**，由应用按公式派生；如写入必须与公式一致（容差 0.011，校验器会核对）。
4. 顶层 `revision` +1、`updated_at` 改为当前时间、`source` 追记取数来源与时间。
5. 走 S3 校验 → S4 发布 → S5 核对（徽章 revision 一致；T+5 矩阵该格已出现收益）。

**红线**：未到期不写收盘价与收益；停牌/缺数写 `pending` + `tn_close: null`，不估算不编造；`status: "filled"` 必须有 `tn_close` 与合法 `quote_date`；`tn_close` 为空时 `status` 只能是 `pending` / `not_due`（或 `missing`）。

**归档**：**满 5 个交易日回填后该批次归档、停止跟踪**。归档是只读派生、不落库（判定条件 `tn=5` 且 `status='filled'`；`getStats` 暴露 `archived_count` / `archived`），不新增 `status`/`archived` 落库字段；历史查询仍可查已归档批次。

### 5.3 统计口径

| 项 | 口径 |
|---|---|
| 单笔收益 | `tn_return = (tn_close − pick_price) / pick_price × 100`，四舍五入（roundHalfUp）保留两位；**基准是入选价，不是收盘价** |
| 占比分母 | 已到期且 `status: "filled"` 的项数；`pending` / `not_due` 不计入分子分母 |
| 样本门槛 | n < 5 不下结论、不对外展示百分比结论 |
| 对外表述 | 「历史上涨次数占比」；**禁用「胜率」** |
| 归档 | 满 5 个交易日且 T+5 `status: "filled"` 后该批次归档、停止跟踪（只读派生）；历史查询仍可查已归档批次 |

---

## 6. 触发机制（如实说明）

- **没有**后台常驻定时任务，到期不会自动写入。
- 到期统计由用户在会话中触发（示例：「回填 12-17 批次 T+5」「统计 12-17 这批 T+5」）；每次触发都按 §5 执行（写文件 → S3 校验 → S4 发布 → S5 核对）。满 5 个交易日回填后该批次归档、停止跟踪，历史查询仍可查已归档批次。
- 可选加量：用户可自行在 WorkBuddy 创建定时自动化（如交易日 15:40 触发）；**需应用或客户端在线**，未触发则不发生，不承诺「到点必达」。

---

## 7. 版本与回滚

- `revision` 每次修改 **+1、单调递增**；`updated_at` 同步更新；不改动无关字段。
- 回滚 = 恢复上一版文件内容，并把 `revision` 设为「当前线上（或历史最大）revision + 1」；**不得倒退 revision**（已同步到更高 revision 的访客不会因数字变小而重新拉取）。
- 回滚同样走 S3 → S4 → S5，并在工作日志写明回滚原因与前后 `revision`。
- 小步提交：一次只做一类改动（录入 / 补行情 / T+5 回填 / 更正），便于定位与回滚。

---

## 8. 验收清单

- [ ] `npm run validate:picks` 输出 `✓ 校验通过`，错误 0
- [ ] `npm test` 全部通过（或 `npm run check` 一步通过）
- [ ] 线上 `data/picks.json` 的 `revision` / `updated_at` 与本机一致（§4 S4 `curl`）
- [ ] 线上页面页头徽章显示 `已同步 · rev N · 时间`；拉取失败时徽章变黄且本地数据仍可用
- [ ] 切到历史 / T+5 矩阵视图抽查 1 条，代码（含前导零）、名称、价格与文件一致
- [ ] 发布目录无 CSV、截图、daily 等内部文件（沿用 S4 的 cookie：`curl -s -b /tmp/srjar -A "$UA" -o /dev/null -w "%{http_code}" "$BASE/tracking/选股跟踪.csv"` 应为 `404`）
- [ ] 页脚免责声明仍在（不构成投资建议；与腾讯、沪深交易所及任何持牌证券投资咨询机构无荐股合作关系）
- [ ] 本次 `revision` 与变更摘要已写入 WorkBuddy 工作日志

---

## 9. 合规红线（沿用 `docs/合规文案包.md`）

- **禁用词**（绝对禁用，无牌有牌均禁）：胜率 / 高胜率 / 胜率 X% / 胜率排行 / 全战全胜、荐股 / 推荐股票 / 牛股 / 黑马 / 金股、稳赚 / 包赚 / 必赚 / 必涨 / 翻倍 / 零风险、目标价 / 仓位建议 / 明日可关注、跟着买 / 抄作业 / 带你买、智能选股 / AI 选股 / 量化荐股、老师带单 / 一对一诊股、暗示与腾讯/证监会/交易所/持牌机构存在荐股合作或背书（全表见合规文案包 §6.1）。
- 统计统一称「历史上涨次数占比」；样本 n < 5 不下结论；不输出倾向性结论或买卖建议。
- 行情数据标注来源与时间（腾讯自选股 / westock-mcp + 交易日 + 取数时间）；截图数据标注「用户截图 + 时点」；两者不混用。
- 一切内容为个人复盘记录与已发生事实的客观统计，不构成投资建议，不代表未来表现。
- 不把 `tracking/选股跟踪.csv`、`daily/`、截图等含个股与交易信息的文件推到公开站点。

---

## 10. 常见故障

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 页头徽章变黄 / 提示拉取失败 | 网络不可达、发布未完成、`data/picks.json` 路径不可访问 | **本地数据仍可用**，可继续录入与复盘；按 S4 `curl` 排查，恢复后刷新页面即可重新拉取 |
| 线上还是旧 `revision` | 发布未成功（目录/未点发布），或 CDN/浏览器缓存 | 重跑 S4 并核对 `curl`（带 `?t=时间戳` 绕过缓存）；浏览器硬刷新 `Cmd+Shift+R`；仍旧则重新发布 |
| 已发布但访客侧没变化 | 页面一直开着，未刷新也未切回标签页 | 请访客刷新或切回标签页；确认 `revision` 已 +1 |
| 重复同步「不生效」 | 合并幂等：同 revision 重复拉取不重复新增；`changed` 由字段差异决定 | 属正常；若真的缺字段，先看该字段是否属主观字段且访客本地已有值（设计为不覆盖） |
| 访客手填的理由/板块没出现在别人电脑上 | 主观录入只在本机，不回传 | 正常；需共享时由用户告知后写入中央文件（只补空） |
| `validate:picks` 报错 | 数据不合规 | 看 `✗ [记录序号 code · 子项] 原因`：`[顶层]` 改文件头；`[N code]` 改第 N 条；`· daily_quotes` / `· forward_performance[tn=5]` 改对应子对象；常见为 code 写成数字、日期不存在、占位串未清、`filled` 缺 `tn_close`、`drift_pct`/`tn_return` 与公式不符、`tn` 重复 |
| 校验器报「不是合法 JSON」/ 无法读取 | 尾逗号、引号缺失、文件被截断、路径写错 | `node -e 'JSON.parse(require("fs").readFileSync("app/data/picks.json","utf8"))'` 定位语法位置；路径相对当前目录或省略用默认路径 |
| `T+5 矩阵`里已填收盘价但无收益 | 应用派生逻辑或合并未完成 | 先确认 `tn_close` 为正数、`pick_price` 有效；重跑 S3/S4，线上硬刷新后重试 |
