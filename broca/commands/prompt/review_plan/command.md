---
name: review-plan
description: 在执⾏前评审计划文档——用失效模式复算与交付闭环枚举两项方法，判定执行完计划能否真正解决问题
short_description: 预执行计划评审
type: prompt
use_sub_agent: true
sub_agent_name: assistant
argument_hint: "<计划文件路径> [--phases=1,2]"
---
# 评审计划质量

使用 **review-plan** skill 来评审计划文档。用户输入：`{{ args }}`。

## 任务

你的任务是对一份计划文档进行全面的**预执行质量评审**。用户输入指定了要评审的计划文件路径（和可选的阶段范围）。

## 执行方法

直接使用 **`review-plan` skill** 来完成评审工作：

1. **加载 skill**: `load_skill("review-plan")`
2. **读取计划文件**: 完整解析计划文档
3. **严格按 skill 正文规定的评审方法与判定项执行** —— 本命令不复述清单、不硬编码任何数量：
   - 先跑两项机械方法：**M1 失效模式复算**、**M2 交付闭环枚举**
   - 再按 skill 列出的判定项逐项判定计划工艺，并在报告中给出各项评分
4. **生成评审报告**到 `reports/review/{plan-name}-review.md`
5. **向用户报告评审结果**

> ⚠️ 如果用户没有指定计划文件路径，需要先搜索 `plans/` 目录找到可用的计划文件，并询问用户要评审哪一个。
> 如果用户指定了 `--phases=1,2` 只评审特定阶段，则在报告中注明 "部分评审"。
