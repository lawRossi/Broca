---
name: plan
description: 使用create-plan skill生成粗粒度、可验收的实施计划文档（目标契约 + 风险与失效模式 + 阶段 + 粗任务）
short_description: 生成计划文档
type: prompt
use_sub_agent: false
argument_hint: "<目标或想法描述>"
---
# 制定计划

使用 **create-plan** skill 完成计划制定。

用户输入：`{{ args }}`

> create-plan 负责**目标 / 方案层**：探索上下文、收集材料、分析权衡，产出一份计划文档到 `plans/`，
> 内容包括目标契约（`G#`）、风险与失效模式、阶段与可演示状态、以及**粗粒度任务 + 可观测验收标准**。
>
> 详细步骤和规范见 skill 文档。
