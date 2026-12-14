> [← 返回 README](../README.md)

# 规划工作流 Skill 的职责边界（唯一真相）

本文是 `create-plan` / `review-plan` / `create-tasks` / `execute-tasks` 四个 skill 的**唯一真相**：
哪条规则归哪一层、交接物长什么样、回写走哪条路、改完之后怎么静态自查。

四份 `SKILL.md` 只**引用**本文的结论并各带一个「边界一页纸」块，**不复述**本文的标准定义。
出现"同一件事两处规定"时，以本文为准，并删掉另一处。

## 0. 适用声明

- 本文与四份 skill 自 v3 起**只服务新计划**：计划必须是 `create-plan` v3.0.0 产出的格式。
- 39 份历史 `plans/*.md`、51 份 `reports/review/*`、117 份执行报告保持原样，**不做兼容、不写兼容分支**。
- 历史计划要复跑，重新走一次 `create-plan`。

## 1. 四层边界表

| 层 | Skill | 唯一负责回答的问题 | 输入 | 输出（交接物） | **明确不做** |
|---|---|---|---|---|---|
| **目标 / 方案层** | `create-plan` | 做什么、为什么值得做、能不能做到、**在哪最可能坏**、分几个阶段 | 用户目标、材料、仓库探索 | 计划文档：`G#` 目标契约（含判定口）、风险与失效模式（粗）、阶段（含可演示状态）、**粗粒度任务 + 可观测 AC** | ❌ 不写验证方法 / 命令 / 用例名 ❌ 不做文件级实现步骤 ❌ 不排并行图 ❌ 不建任务 ❌ 不实跑任何验证 |
| **验收层** | `review-plan` | 执行完这份计划，用户的问题会消失吗？有没有"提到了却没人负责"的实体？ | 计划文档 + 只读仓库探查 | 评审报告 + **三块交接清单**（漏项 / 缺守卫的失效模式 / 待补验证方法）+ 结论与否决 | ❌ 不改计划、不给实现方案 ❌ 不要求计划提供验证命令 ❌ 不建任务 ❌ 不评估 DAG 质量（那是落地层的事） |
| **落地层** | `create-tasks` | 怎么切成可执行单元、每条 AC 怎么验、谁先谁后可并行 | 计划文档（v3 格式）+ 评审报告清单 | 任务树：子任务、每条 AC 的**验证方法 + 基线三元组**、DAG / 并行组 / 关键路径、回归清单 | ❌ 不重写目标与方案 ❌ 不新增实体 ❌ 不放宽 AC ❌ 不做实现 ❌ 不为历史计划做兼容 |
| **执行层** | `execute-tasks` | 按任务实现，并把证据交出来 | 任务树 + 计划 | 阶段报告（AC 逐条证据 + 测试证据 + 验证方法来源） | ❌ 不改方案与 AC ❌ 不自行补需求 ❌ 不跑全量套件 ❌ 不设计验证方法（只用落地层给的） |

**一条硬规矩**：同一件事只允许一个 owner 写"标准定义"，其余三处只能**引用 + 一句话摘要**
（例：`按 AC 两段式标准（计划给可观测结果、任务给验证方法）`），不允许整段复制或换措辞重写。

## 2. 三张交接契约（接口卡）

### IC-1 `create-plan` → `review-plan`（计划文档必填块）

| 块 | 必填内容 |
|---|---|
| 概述 | 目标（保留用户原话）、背景、约束条件、**非目标** |
| 目标契约 | `G1..Gn`：触发条件 / 可观测结果 / **判定口**（谁做哪个操作看到什么）/ 可达性；端到端验收脚本（操作序列，非命令） |
| 风险与失效模式 | 每个 `G#` 2–3 条破法 + 拦截点（阶段或 `Task N.M`，**不写 AC 编号**）+ 去向（AC / 非目标 / 补任务） |
| 执行计划 | 阶段：目标 + **可演示状态**（阶段 AC）；粗任务：目标 / 关键决策 / 产出物 / 依赖（一行）/ 2–5 条可观测 AC + `→ G#` |
| 其他 | 相关材料、总体方案、未解决的问题 |
| **禁止出现** | 验证命令、用例名、目标覆盖矩阵、交付闭环表、并行执行图、文件级 diff 步骤（"改哪些模块"允许） |

### IC-2 `review-plan` → (`create-plan` \| `create-tasks`)（报告必含块）

| 块 | 消费者 | 用途 |
|---|---|---|
| ① 漏项清单（实体 / 出处 / 建议归属 / 严重级） | `create-plan` | 补任务或转非目标 |
| ② 缺守卫的失效模式（`G#`/`F#` + 建议 AC 的**可观测结果表述**，不写命令） | `create-plan` | 补 AC |
| ③ 待补验证方法清单（AC 定位 + 建议验证点类型 + 建议 L 级范围） | `create-tasks` | 建任务时逐条落实为 `验证 + 基线` |
| ④ 结论（Pass / Conditional / Needs Revision + 否决项） | 用户 | 是否放行 |

### IC-3 `create-tasks` → `execute-tasks`（任务树字段）

`目标 / 步骤 / 产出物 / 依赖 task_id / 并行组 / AC（可观测结果 + 验证 + 基线三元组 + → G# / F#）/ L 级范围 / 回归标记`

## 3. AC 契约（字段名固定，两个 owner，各写一半）

| 字段 | owner | 写法 | 禁止 |
|---|---|---|---|
| `可观测结果` | `create-plan` | 谁做哪个操作、看到什么 | 主观动词（正常 / 完善 / 合理 / 完整） |
| `→ G#`（可带 `/ F#`） | `create-plan` | 每条 AC 必须能追到某个 `G#` 的某个分句 | 无归属的孤儿 AC |
| `验证` | `create-tasks` | 三选一：可直接粘贴的命令 / 具名用例（细到 `::test_name`）/ 编号手工步骤 | 全量通过、lint 通过、覆盖率 X%、正常工作 |
| `基线（today → after → 不做的后果）` | `create-tasks` | 今天什么状态 → 改后必须什么状态 → 不做会怎样 | 空着不写、today 与 after 相同（永远绿） |
| `L 级范围` | `create-tasks` | `L0`–`L4`（含义见 `execute-tasks` 的 Test Strategy） | 默认给 `L4` |

编号规则：`Task N.M` 是计划里的粗任务；`Task N.M.k` 是 `create-tasks` 细化出的子任务。
子任务**只能分解、不能新增实体**——每条计划 AC 至少被一个子任务承接。

## 4. 冗余收敛对照表（谁删谁留）

| 内容 | 原出现次数 | 归属（唯一 owner） | 其他三处怎么写 |
|---|:-:|---|---|
| `G#` 目标契约（数量上限、拆分信号） | 2 | `create-plan` | review：引用标准名 + 一句话摘要，只做独立判定 |
| AC 目标形状 / 可实现形状反例 | 2 | `create-plan` | review：一句判定问句 |
| AC 可判定性（禁用主观词） | 2 | `create-plan` | review：引用禁用词表 |
| AC 验证方法（命令 / 用例 / 步骤） | 2 | **`create-tasks`** | plan：禁止；review：不要求、只给建议类型；execute：只执行 |
| 失效模式枚举与拦截 | 3 | `create-plan` 出粗版；**review 做独立复算** | 形态不同（粗表 vs 对抗复算），不算重复 |
| 闭环 / 漏项枚举 | 3 | **`review-plan` 独占（M2）** | plan：只留一条自检（每个 `G#` 分句有任务） |
| `G#`↔AC 双射与反演 | 3 | plan 只留 `→ G#` 注解；**反演归 review（D2）** | 矩阵表整张删除 |
| 内聚 / 耦合 / 并行 | 4 | **`create-tasks` 独占设计** | plan：阶段顺序 + 一行依赖；review：只判"阶段可演示"；execute：只调度 |
| 比例适当性 / 单文件 vs 拆分 | 2 | `create-plan` | review：引用判定 |
| 风险与应对 | 2 | `create-plan`（与失效模式合并为一张表） | review：判"每条风险是否有主" |
| 自检 | 2 | `create-plan` 留 4 项文本自检；**实跑归 review / create-tasks / execute** | — |
| 测试预算（L0–L4、何时跑、一次基线、禁全量） | 2 | **`execute-tasks` 独占** | create-tasks 只写 `L 级范围` 字段 |

## 5. 回写路径（只有两个方向）

| 触发条件 | 退回目标 | 落点 |
|---|---|---|
| review 发现漏项 / 缺守卫失效模式 | `create-plan` | IC-2 ① / ② → 计划的「风险与失效模式」表或「执行计划」 |
| review 给出待补验证方法清单 | `create-tasks` | IC-2 ③ → 任务 AC 的 `验证 + 基线` |
| 任务层发现 AC 不可判定 / 实体漏项 / 方案不可行 | 退回 review 清单或 `create-plan` | 说明退回到 IC-2 的哪一块、或计划哪一节；**不建任务** |
| 执行层发现验证方法"永远绿 / 不可执行 / 引用不存在" | `create-tasks`（补验证）或用户（调 AC） | `execute-tasks` Step 0.5 阻塞并上报 |

**明确禁止**：`create-tasks` 自行改方案、补 AC、放宽验收标准；`execute-tasks` 自行改写 AC。
需要改，一律沿上表退回。

## 6. 「边界一页纸」块模板

每份 `SKILL.md` 在 frontmatter 之后、正文第一节放这个块，**≤12 行**，四项固定：

```markdown
## Boundary (read this first)

- **I own the only decision of**: {一句话}
- **My input**: {交接物名称 + 来源层}
- **My output**: {交接物名称 + 接口卡编号}
- **I do NOT**: {3–4 条，逐条对齐本文第 1 节的禁止列}
- **Standards I reference (not redefine)**: {标准名 + 一句话摘要}
```

## 7. 静态自检清单（改完照单跑 `grep` / `wc` 即可，不需要跑代码或 agent）

| # | 检索目标 | 期望结果 |
|:-:|---|---|
| 1 | `grep -l "## Boundary" skills/*/SKILL.md \| wc -l` | `4` |
| 2 | `grep -n "验证:\|并行执行图\|交付闭环表" skills/create-plan/SKILL.md` | 只允许出现在反例说明段；模板区 0 命中 |
| 3 | `grep -n "验证方法门\|基线三元组\|禁用词" skills/create-tasks/SKILL.md` | 各 ≥1 命中 |
| 4 | `grep -n "M1\|M2\|漏项清单\|待补验证方法清单" skills/review-plan/SKILL.md` | 均有命中 |
| 5 | `grep -n "Step 0.5" skills/execute-tasks/SKILL.md` | ≥1 命中 |
| 6 | `grep -rn "维度" broca/commands/prompt/review_plan/command.md` | 0 命中（命令文档只指向 skill，不硬编码维度数） |
| 7 | `wc -c skills/{create-plan,create-tasks,review-plan,execute-tasks}/SKILL.md` | 单份 ≤ 26,000；四份合计 ≤ 91,000 |
| 8 | `grep -c "Only consumes \`create-plan\` v3\|Only reviews \`create-plan\` v3" skills/create-tasks/SKILL.md skills/review-plan/SKILL.md` | 各 ≥1 命中（"只服务 v3 计划"的适用声明） |

## 8. 首次使用观察点（首次真实使用即第一次行为验证）

单任务尺度就能暴露问题，看到下列现象就说明**边界失效**，按"回改哪一节"处理。

| # | 观察到的现象 | 失效的边界 | 回改位置 |
|:-:|---|---|---|
| 1 | 计划里又出现命令 / 用例名当验收标准 | 目标层越界到落地层 | `create-plan` Step 5 |
| 2 | `create-tasks` 建完任务，`验证` 字段仍是"全量通过 / 正常工作" | 验证方法门没拦住 | `create-tasks` 验证方法门 + 禁用词表 |
| 3 | `create-tasks` 开始选方案、加计划里没有的实体 | 落地层越权 | `create-tasks` 回写路径一节 |
| 4 | `review-plan` 报告里没有 M2 的实体枚举表 | 验收层退回"凭灵感评审" | `review-plan` M2 |
| 5 | `review-plan` 要求计划补验证命令 | 验收层越界到落地层 | `review-plan` 适用声明 + D1 |
| 6 | `execute-tasks` Step 0.5 跑出一条"改前也绿"的验证却没阻塞 | 执行层闸门失效 | `execute-tasks` Step 0.5 阻塞动作 |
| 7 | 阶段报告缺 `验证方法来源 / 覆盖的 G#` | 证据链断裂 | `execute-tasks` 报告模板 |
| 8 | 子任务被合并 / 拆分 / 放弃却没上报 | 落地层偏离未受控 | `execute-tasks` 偏差处理新分支 |
| 9 | 计划的「风险与失效模式」表里出现 AC 编号 | 目标层写了下游标识 | `create-plan` Step 3 拦截点列 |
| 10 | 拿历史计划直接进 `create-tasks` 撞墙 | 适用声明没被读到 | 各 skill 首屏的适用声明 |

## 9. 相关材料

- `plans/skill-workflow-boundary-refactor-plan.md` — 本方案的设计与证据。
- `plans/reports/skill-workflow-boundary-acceptance.md` — 本次改写的规模核算与残余风险声明。
- 四份 skill：`skills/{create-plan,create-tasks,review-plan,execute-tasks}/SKILL.md`。
