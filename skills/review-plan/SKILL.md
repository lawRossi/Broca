---
name: review-plan
version: "1.3.0"
description: "Reviews a plan document for goal attainment, completeness, clarity, feasibility, AC quality, cohesion & coupling, risk identification, and overall soundness before execution. Most importantly it verifies that an all-green AC board would actually prove the user's goal was met — catching plans where every acceptance criterion passes but the goal is still unmet. Use this skill after create-plan and before executing tasks."
---

# Review Plan

Reviews a plan document **before execution begins** — is it complete, clear, feasible, well-structured, and would executing it actually deliver the user's goal?

## ⚠️ Core Constraint

**You only review the plan. You must NOT execute any plan step or modify any implementation file.**
- Do not create tests, run code, or edit project files
- Do not change system state
- Your sole output is a review report

## Core Principles

### 1. Pre-Execution Review

```
User Input → create-plan → plans/*.md → review-plan (you are here) → create-tasks → execute-tasks
```

Catching issues here saves an entire execution cycle, so look hard rather than fast.

### 2. 9-Dimension Framework (0–8)

**Dimension 0 is numbered zero on purpose: it is checked first, and it is the only dimension that can veto an otherwise perfect plan.**

| # | Dimension | Core Question |
|:-:|-----------|---------------|
| 0 | 🏁 **Goal Attainment** | If every AC turns green, will the user's problem actually be solved? Or can they all pass while the goal stays unmet? |
| 1 | 📋 **Completeness** | All required sections present, including dependencies and parallelism annotations? |
| 2 | 🔍 **Clarity** | Unambiguous to whoever executes it? |
| 3 | 🎯 **AC Quality** | Is each AC specific, measurable and verifiable — is the ruler itself accurate? |
| 4 | 🏗️ **Feasibility** | Technically achievable with the stated constraints and resources? |
| 5 | 🔗 **Cohesion & Coupling** | One concern per phase, tasks self-contained, graph optimized for parallelism? |
| 6 | ⚠️ **Risk Identification** | Risks named with actionable mitigations? |
| 7 | ⚖️ **Proportionality** | Detail level matches complexity (not over- nor under-engineered)? |
| 8 | ✅ **Internal Consistency** | No contradictions; dependencies match the parallelism diagram? |

### 3. Constructive, Actionable Feedback

Every issue needs **Location** (phase/task/section), **Severity** (Critical / Major / Minor), **Description**, and **Suggestion** (how to fix it). A finding the user can't act on is noise.

## Input

The plan file path (e.g. `plans/my-plan.md`); if absent, search `plans/`.

## Workflow

### Step 1: Read and Parse

```markdown
# {Plan Title}
## 概述               → goal, context, constraints, non-goals
## 目标契约           → G1..Gn observable behaviors + end-to-end acceptance script
## 目标覆盖矩阵       → G# → guarding AC (bidirectional)
## 相关材料 / 总体方案
## 执行计划
  ### Phase N        → phase goal + phase ACs + 并行执行图
    #### Task N.M    → 目标, 依赖, 步骤, 预期产出, 验收标准
  ### Task {末尾}    → end-to-end goal acceptance (ACs = G#)
## 风险与应对 / 未解决的问题
```

- `并行执行图` is optional when a phase has ≤2 tasks.
- `目标契约` / `覆盖矩阵` come from `create-plan` v1.2+. If absent, don't fail immediately — reconstruct the goal contract yourself from 概述 plus the user's original ask, run Dimension 0 against that reconstruction, and report the missing section as a finding.

### Step 2: Evaluate Each Dimension

#### Dimension 0: 🏁 Goal Attainment (目标达成度)

**This is the gate.** Every other dimension asks "is this plan well made?" This one asks what the user cares about: **"执行完之后，用户的问题消失了吗？"**

A plan can score 5 stars on all of Dimensions 1–8 and still fail here — that's exactly what happens when ACs are precise, measurable, well-organized, and measure the wrong thing. Do not let a well-formatted plan talk you out of this check.

##### 0a. 目标契约是否可观测

Does the goal appear as numbered `G#` behaviors, each with trigger condition + observable result + judgement method?

| 情况 | 严重度 |
|------|:------:|
| 目标只是用户原话的复述（如"实现文件存储迁移"）→ 下游无法验证 | **Critical** |
| 有 `G#` 但用形容词而非可观测结果描述 | **Major** |
| 范围含糊却没有非目标 (non-goals) | **Minor** |

**目标数量**：默认应 **≤5 条 `G#`**，只有确实庞大的计划（多子系统、多端、跨服务）才可超出并说明理由。

- `G#` 数量接近任务数量 → **Major**：目标是任务清单的转述，覆盖矩阵退化成"一任务一目标"，既看不出交付物也看不出洞
- 多条 `G#` 明显可合并（同一用户流程的不同侧面）→ **Minor**，建议合并后重查覆盖
- 巨型计划（5 个服务、3 个端）出现 6–8 条各有独立验收场景的 `G#` → 合理，不要为凑数硬合并

##### 0b. AC 形状审计（实现形状 vs 目标形状）

Every AC gets one question: **could this AC pass while the goal stays broken?** If yes, it is implementation-shaped no matter how precise it reads.

> 信号词：已删除 / 已新增 / 已创建 / 已实现 / 存在 / 返回空 / 无 import / 无引用 / 已注册 / 全量通过 / lint 通过 / 覆盖率 X%

Implementation-shaped ACs are fine as **enablers** if labeled and if goal-shaped ACs exist elsewhere. They are not acceptable as the *only* evidence of goal attainment: a plan whose entire AC set is implementation-shaped → **Critical**, even if all 40 are precise.

Worked example (migrating file uploads from local disk to object storage):

| AC | Verdict |
|---|---|
| `app/storage/local.py` 已删除 | implementation-shaped — passes the moment `rm -rf` runs |
| `grep -r "local_storage" src/` 返回空 | implementation-shaped — verifies cleanup, not capability |
| 全量测试通过 | implementation-shaped — was green before the change too, so no discriminating power |
| *(missing)* 20MB 文件上传后能取回逐字节一致的内容 | goal-shaped — the only AC that could catch the failure |

Report it as: **"全部 N 条 AC 均为实现形状，把整层实现删干净也能全绿通过，而目标（大文件上传仍可用）无人守护。"**

##### 0c. 双向覆盖：G# ↔ AC

- **每个 `G#` 至少被一条 AC 守护**，否则是"需求静默丢失"（没做，或做了没人验）
- **每条 AC 能追溯到某个 `G#`**，否则是"孤儿 AC"（验了跟目标无关的东西）

No 覆盖矩阵? Build it yourself. Then run the **反演**: for each `G#`, name the AC that would go red if that behavior broke. Can't name one → **Critical**.

##### 0d. 端到端验收是否存在

Is there a final task whose ACs *are* the goal behaviors and which depends on all implementation tasks?

| 情况 | 严重度 |
|------|:------:|
| 完全没有端到端验收 → "done" 只等于"任务清单空了" | **Major**（多阶段 / 跨组件计划为 **Critical**） |
| 有，但 AC 只是任务 AC 的复述 → 没有新增鉴别力 | **Major** |
| AC 就是 `G#`，且真的走了用户场景 | ✅ |

##### 0e. 绿而不达反演（Red-team — the core check）

Actively construct failure paths: **"列出所有 AC 全绿、但目标仍失败的具体路径。"** Then ask whether any AC catches each one. The seams ACs habitually miss:

| 缝隙 | 典型漏法 |
|---|---|
| 集成 | 各部分 AC 都绿，但 A 的产出从未被 B 真正消费 |
| 平台差异 | 只在 Web 端验过，桌面 / 移动 / CLI 的接线没验 |
| 边界 / 空数据 | 只验 happy path，首次使用、空列表、超长输入没验 |
| 行为等价 | 重构后"符号都在"，但行为变了 |
| 迁移 / 存量数据 | 新逻辑对了，旧数据没迁或迁完读不出 |
| 并发 / 时序 | 单条路径对，交叉时错 |
| 回滚 | 成功路径验了，失败回滚的中间态没验 |
| 用户可见交互 | 数据对了，但按钮点了没反应 / 文案错误 |

**构造出一条无 AC 拦截的具体路径，就是一条 Critical** —— 而且必须点明缺的是哪条 AC，不能只描述缺口。做这件事等于在花一个执行周期之前先把用户的痛复现一遍。

##### 0f. 阶段 AC 的独立性

Phase AC 是否等于其下任务 AC 的并集？如果是，它必然随任务变绿，等于没验 → **Major**。阶段 AC 应描述一个*可演示状态*（"Phase 2 结束时 `POST /api/orders` 能创建订单并返回 201，这条 curl 可复现"）。

##### 与 Dimension 3 的分界

Dimension 0 问 **"这把尺子量的是不是对的东西"**；Dimension 3 问 **"这把尺子本身准不准"**。同一问题只在其中一处报告，避免重复计数。

#### Dimension 1: 📋 Completeness

| 章节 / 元素 | 必须包含 | 缺失时 |
|-------------|----------|:------:|
| 概述 | 目标、背景、约束、非目标 | Major |
| 目标契约 | `G#`（触发 + 可观测结果 + 判定方式）、端到端验收脚本 | Major（转用 Dimension 0 重建） |
| 目标覆盖矩阵 | 每个 `G#` 对应的 AC，无悬空 G、无孤儿 AC | Major |
| 端到端验收任务 | 依赖全部实现任务，AC 来自 `G#` | Major |
| 相关材料 | 可定位的参考（文件路径/链接/设计稿） | Minor–Major（视复杂度） |
| 总体方案 | 技术选型、关键决策、为什么能达成目标 | Major |
| 执行计划 | 至少一个阶段及任务，阶段有 AC | Critical |
| 任务字段 | 目标、步骤、预期产出、**依赖**、AC | Major |
| 并行执行图 | 每阶段 3+ 任务时必须给出 | Minor–Major |
| 风险与应对 / 未解决的问题 | 表格存在（后者理想为空） | Minor |

#### Dimension 2: 🔍 Clarity

| 检查 | 不合格信号 |
|------|-----------|
| 阶段目标可命名 | 名字需要"和"（"数据层和 API"） |
| 步骤可照做 | 执行者需要猜"用哪个文件 / 哪个接口" |
| 无模糊措辞 | 出现 "适当 / 合理 / 按需 / 完善" 而无定义 |
| 引用具体 | 只写"相关模块"而不给路径、函数名、端点 |
| 依赖无歧义 | 写"上一个任务"而不是精确任务 ID |
| 两人可复现同一结果 | 两处描述互相矛盾 |

#### Dimension 3: 🎯 AC Quality

> 是否测量了*正确的目标*由 Dimension 0 判定；这里只判断 AC 本身写得好不好。**不要在此重复 Dimension 0 的问题。**

| 检查 | 判据 | 不合格 |
|------|------|--------|
| **S**pecific | 定义了要验的具体行为与边界 | "注册能用" |
| **M**easurable | 客观可测（数值、状态码、字段） | "性能良好" |
| **A**chievable | 与资源/时间匹配 | 两周项目要求"支持十亿用户" |
| **R**elevant | 直指该任务要交付的行为 | Python 后端任务里要求"代码都是 TS" |
| **T**estable | 可执行/可观察，无需主观判断 | "体验流畅" |

**逐条追加检查：**

- **写明验证方式**：`— 验证: …` 必须是可复制命令、*具名*测试用例（到 `::test_name`，不接受目录级"全量通过"）或编号人工步骤。"检查页面是否正常"不算验证方式。
- **撤销测试**：撤销本次改动后它会变红吗？改动前就是绿的 AC 没有鉴别力。
- **门禁 ≠ 证据**："全量测试通过 / lint 通过 / 覆盖率 ≥N%" 只有当计划说明它覆盖了哪条 `G#` 时才算证据；若它是唯一的收尾判据 → **Major**。

#### Dimension 4: 🏗️ Feasibility

| 维度 | 检查 | 不合格信号 |
|------|------|-----------|
| 技术 | 依赖可用、版本兼容、步骤无循环前置 | 引用了不存在的 API / 缺失前置 |
| 顺序 | 步骤无遗漏前置条件 | "先迁移再建表" |
| 环境 | 装依赖、初始化、权限是否在步骤里 | 默认环境已就绪却没人搭 |
| 范围 | 阶段数/任务数与隐含工期匹配 | 每阶段边界都没有可停下的状态 |
| 资源 | 是否需要未提供的 key、付费服务、外部协调 | 假设有生产数据访问权 |
| 假设 | 最脆弱的假设是否有前置验证任务 | 关键未知留到最后才发现 |

#### Dimension 5: 🔗 Cohesion & Coupling

| 子维度 | 检查 | 不合格信号 |
|--------|------|-----------|
| 阶段内聚 | 阶段能用单个名词命名 | 名字含 "and" |
| 阶段边界 | 阶段结束时系统处于可演示、可测状态 | 阶段 AC 依赖下一阶段的内部状态 |
| 阶段顺序 | 阶段构成自然递进 | Phase N 缺 Phase N+1 就无意义（反向依赖） |
| 跨阶段契约 | 依赖 API / schema / 共享类型等**明确定义的接口** | 直接引用上一阶段内部函数或文件 |
| 实现泄漏 | 上一阶段内部改动不会破坏下一阶段 | 下一阶段 AC 绑定实现细节而非行为 |
| 任务自足 | 任务无需读兄弟任务的内部实现 | 步骤写"用 Task B 里那个 helper" |
| 依赖正当性 | 每条声明的依赖都真的被用到 | 声明依赖却从不消费其产出 |
| 可移交 | 单个执行者凭 任务步骤 + 阶段契约 + 材料 即可完成 | 需要"Task X 的上下文"而没写在共享产物里 |
| 宽优于深 | 依赖图有合理宽度而非长链 | 5 个任务是纯链 1→2→3→4→5 |
| 关键路径 | 最长时序链相对任务总数足够短 | 关键路径覆盖 >70% 任务 |
| 图与依赖一致 | 并行执行图与依赖声明一致 | 图画并行、依赖写串行（或反之） |
| 未用上的并行 | 真正可并行的任务没被串起来 | 两个任务改不同文件却排成先后 |

规模小的时候按比例检查：单阶段计划跳过跨阶段项，≤2 任务时跳过并行图相关项。

#### Dimension 6: ⚠️ Risk Identification

| 检查 | 不合格信号 |
|------|-----------|
| 风险具体相关 | 放之四海皆准的空话（"可能有 bug"） |
| 应对可执行 | "注意测试" 这类不可操作的建议 |
| 高影响风险已进任务拆解 | 风险表里写了，任务里没人负责 |
| 明显风险缺失 | 迁移/兼容/回滚/权限等本行业常识性风险缺席 |
| 并行风险 | 两并行任务写同一文件、争用同一资源未提及 |

风险表整体缺失时：简单计划记 **Minor**，多阶段复杂计划记 **Major**，并代为列出 2–3 条应当记录的风险。

#### Dimension 7: ⚖️ Proportionality

| 任务复杂度 | 合理 | 不合理 |
|-----------|------|--------|
| 简单（单文件 bug/小功能） | 单阶段 1–5 任务；AC 直白；并行图可省 | 三阶段 15 任务 → 过度设计 |
| 复杂（新系统/大重构） | 多阶段；每任务详细 AC；完整风险表；3+ 任务阶段给并行图 | 单阶段 2 条含糊任务 → 严重不足 |

也要反向检查：复杂计划若全串行且无并行标注，属于漏掉优化机会。

#### Dimension 8: ✅ Internal Consistency

| 一致性 | 检查 |
|--------|------|
| 垂直 | 任务 AC 合成后满足阶段 AC；每任务产出指向阶段目标（阶段 AC 是否达成用户目标由 Dimension 0 负责） |
| 水平 | 各阶段技术方案统一（不无故换技术栈）；命名一致；任务间无矛盾 |
| 并行 | 任务依赖声明与并行执行图一致（"依赖: 无"却画了箭头 → 不一致） |
| 材料 | 引用的文件/链接真实存在且支持该方案 |

### Step 3: Calculate Scores

| Score | Meaning |
|:-----:|---------|
| ⭐⭐⭐⭐⭐ | Excellent — no issues |
| ⭐⭐⭐⭐ | Good — minor issues |
| ⭐⭐⭐ | Fair — moderate issues, should improve |
| ⭐⭐ | Poor — significant issues, needs revision |
| ⭐ | Critical — not usable as-is |

Start at 5; Critical −2, Major −1, Minor −0.5; floor at 1.

**Dimension 0 否决规则**：只要 Dimension 0 出现任一 Critical，总判定即为 **❌ Needs Revision，与其它维度得分无关**。一个能全绿通过却没交付目标的计划不是"基本没问题"——执行它既浪费整个周期又制造虚假信心，比不执行更糟。要明说，例如：

> 其余 8 个维度均 ≥4 星，但任务 AC 全部为实现形状：把旧实现删干净即可全绿，而"大文件上传仍然可用"无人守护。综合判定 ❌ Needs Revision。

### Step 4: Write the Report

Write to `reports/review/{plan-name}-review.md`:

````markdown
# {Plan Title} — Plan Review Report

## Overview
| Item | Content |
|------|---------|
| Plan File | {path} |
| Reviewed At | {timestamp} |
| Overall Score | ⭐/5 |
| Verdict | ✅ Pass / ⚠️ Conditional Pass / ❌ Needs Revision |

### Dimension Scores
| # | Dimension | Score | Key Finding |
|:-:|-----------|:-----:|-------------|
| 0 | 🏁 Goal Attainment | ⭐/5 | {一句话} |
| 1 | 📋 Completeness | ⭐/5 | {一句话} |
| 2 | 🔍 Clarity | ⭐/5 | {一句话} |
| 3 | 🎯 AC Quality | ⭐/5 | {一句话} |
| 4 | 🏗️ Feasibility | ⭐/5 | {一句话} |
| 5 | 🔗 Cohesion & Coupling | ⭐/5 | {一句话} |
| 6 | ⚠️ Risk Identification | ⭐/5 | {一句话} |
| 7 | ⚖️ Proportionality | ⭐/5 | {一句话} |
| 8 | ✅ Internal Consistency | ⭐/5 | {一句话} |
| | **Overall** | **⭐/5** | **{总评}** |

## Detailed Findings

### 0. 🏁 Goal Attainment — {score}

**Summary**: {能否出现"AC 全绿但目标未达成"？一句话结论}

**目标契约**：目标是否写成可观测 `G#`？有非目标？有端到端脚本？{✅/❌ + 说明}

**G# 覆盖情况**：
| G# | 目标行为 | 守护它的 AC | 若 G 坏了哪条 AC 会红 | 状态 |
|:-:|---|---|---|---|
| G1 | {行为} | Task {N.M} AC#{k} | {AC 或 —} | ✅ 已守护 / ❌ 无守护 / ⚠️ 仅 enabling |

**AC 形状审计**（只列实现形状的 AC，无则写"无"）：
| # | 位置 | AC 原文 | 可否在目标已坏时仍通过 |
|:-:|------|---------|----------------------|
| 1 | Task {N.M} | "{AC text}" | 是 → Critical / 否 |

**绿而不达路径**（本维度最重要产出；一条都构造不出要说明原因）：
| # | 路径（所有 AC 绿但目标失败的场景） | 有无 AC 拦截 | 建议补的 AC |
|:-:|-----------------------------------|:------------:|-------------|
| 1 | {例如：各部分 AC 均绿，但前端从未真正调用新接口} | ❌ 无 | "{AC 文本 + 验证方式 + → G#}" |

**端到端验收任务**：{✅ 存在且 AC 来自 G# / Major：缺失或只是任务 AC 复述}
**阶段 AC 独立性**：{是否等于任务 AC 并集}
**结论**：{用户要的是 {X}，而 {Y} 无人验证。}

### 1–8. 其余维度

每个维度统一用这张表；**≥4 星且无问题时直接写 "No issues found"，不必填表**：

| # | Severity | Location | Issue | Suggestion |
|:-:|:--------:|----------|-------|------------|
| 1 | {Critical/Major/Minor} | {Phase/Task} | {issue} | {fix} |

- **Dim 3** 额外加一列 `AC`（原文），并在表格后列 2–3 条"写得好的 AC"及理由。
- **Dim 5** 额外加一列 `子维度`（阶段内聚 / 跨阶段契约 / 依赖正当性 / 并行设计 …）。

## Issue Summary

| Severity | Count | Description |
|:--------:|:-----:|-------------|
| 🔴 Critical | {N} | 必须在执行前修复 |
| 🟡 Major | {N} | 应修复以保证质量 |
| 🟢 Minor | {N} | 可选优化 |

> 只给计数；问题明细已在上面按维度列出，不要重复罗列。

## Verdict

**Overall Score**: {X}/5 ⭐ — ✅ Pass / ⚠️ Conditional Pass / ❌ Needs Revision

| Verdict | Condition |
|---------|-----------|
| ✅ **Pass** | 无 Critical、所有维度 ≥3 星、**且 Dimension 0 无 Critical** |
| ⚠️ **Conditional Pass** | 仅有轻微 Critical，或部分维度 <3 星（Dimension 0 至少 3 星） |
| ❌ **Needs Revision** | 存在 Critical，或总分 <3 星，**或 Dimension 0 有任一 Critical（否决项）** |

**Recommendation**：{按优先级说明改什么、改完是否需要复评}
**Summary**：{2–3 句总体评价}
````

### Step 5: Report to User

1. **Verdict**
2. **Goal-attainment finding**（最重要，先说）：一句话答"全绿是否等于目标达成"。若否，给出你找到的**最致命的一条绿而不达路径** + 应当补上的那条 AC。用户就是为这个来的，不要埋在格式问题后面。例如：*"3 条 AC 全为实现形状，整层删干净也能全绿；而'10MB 以上文件取回内容被截断'没有任何 AC 会变红。建议补：{AC 原文} — 验证: {命令/用例} — → G1。"*
3. **Key strengths**
4. **Critical issues**（若有）
5. **Parallelism insight**：例如"Phase 2 有 4 个任务，其中 2 个可并行"或"全串行，建议重画"
6. **Recommendation** + **报告路径**

## Handle Special Cases

| 情况 | 处理 |
|------|------|
| 计划文件不存在 | 搜 `plans/*.md`，列出让用户选；没有则提示先跑 `create-plan` |
| 单阶段、少量任务 | 正常情况：跳过跨阶段耦合检查；≤2 任务时并行图非必需；重点看 Dimension 0 与 AC 质量；Cohesion 只评任务级 |
| 无目标契约 / 覆盖矩阵（早于 create-plan v1.2） | 自己从 概述 + 用户原话 重建目标契约再跑 Dimension 0；缺章节记 Completeness **Major**；发现的绿而不达路径记 Dimension 0 **Critical**；建议补章节 |
| 目标在约束下根本不可达 | Dimension 0 **Critical**，指出具体阻塞点，建议用 `ask_user` 重新协商范围。把目标悄悄缩小到 AC 能覆盖的程度，是最糟的结果——看着完美，交付为零 |
| 风险表整体缺失 | 简单计划 **Minor**；多阶段复杂计划 **Major** |
| 缺并行执行图 | ≤2 任务：非问题。3+ 任务：依赖已清晰则 **Minor**，否则 **Major** |
| 计划用其它语言书写 | 9 个维度照评，按内容而非语言判断 |
| 用户只要求评某几个阶段 | 只评指定范围；跨阶段项注明"Partial review" |

## Anti-Patterns

| Don't | Do Instead |
|-------|------------|
| 不读完就开评 | 通读全文建立上下文后再打分 |
| 只查 AC 写得准不准，不查它测的是不是目标 | 先跑 Dimension 0；精确地测错东西最危险 |
| 看到 40 条精确 AC 就觉得严谨 | 数"目标坏了会变红"的 AC 有几条，而不是数总数 |
| 把"全量测试通过"当收尾证据 | 具名用例 + 撤销测试 |
| 只指出"缺目标验证"，不给具体 AC | 直接写出建议补的 AC 原文 + 验证方式 + `→ G#` |
| 用"格式完整 / 结构清晰"反驳目标达成度问题 | Dimension 0 的 Critical 是否决项，满分也救不回来 |
| 说"AC 可以更好"这类模糊反馈 | 指明位置与改法："Task 1.1 AC#2 应给出状态码与错误体格式" |
| 直接改计划 | 只报告问题，改动由计划作者完成 |
| 因为费劲就跳过某个维度 | 9 个维度都要评；单阶段计划按比例裁剪检查项 |
| 只检查依赖是否存在 | 还要判断依赖是否正当——多余依赖会杀掉并行 |
| 凭感觉给星 | 每颗星都要对应上面记录的具体问题 |
| 只批评不肯定 | 也说清哪些地方做得好，建议才更容易被采纳 |
| 用户面摘要写成长篇 | 摘要精简，细节留在报告文件里 |
