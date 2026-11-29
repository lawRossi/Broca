/**
 * 预置编排模板（内容与 `main` 分支 web 版 `components/CrewYamlEditor.vue`
 * 的 `templates` 常量逐字一致，便于两端产出的 YAML 完全相同）。
 */
export interface CrewTemplate {
  readonly id: string
  readonly label: string
  readonly yaml: string
}

const DEBATE_YAML = `# 圆桌辩论模板
name: "圆桌辩论"
description: "多 Agent 圆桌讨论"

orchestrator:
  type: round-table
  max_rounds: 5

agents:
  - role: moderator
    name: "主持人"
    config: moderator_agent.md
  - role: participant
    name: "支持方"
    config: debater_agent.md
    extras:
      stance: pro
  - role: participant
    name: "反对方"
    config: debater_agent.md
    extras:
      stance: con

blackboard:
  initial_entries:
    - key: topic
      value: "请替换为讨论主题"`

const DEEP_RESEARCH_YAML = `# 深度研究模板
name: "深度研究"
description: "AI Agent 深度研究"

orchestrator:
  type: supervisor-worker
  max_rounds: 3

agents:
  - role: supervisor
    name: "研究主管"
    config: coordinator_agent.md
  - role: worker
    name: "文献研究员"
    config: researcher_agent.md
  - role: worker
    name: "数据分析师"
    config: analyst_agent.md
  - role: worker
    name: "报告撰写人"
    config: writer_agent.md
  - role: worker
    name: "质量审查员"
    config: reviewer_agent.md

blackboard:
  initial_entries:
    - key: objective
      value: "请替换为研究目标"`

const CODE_REVIEW_YAML = `# 代码审查模板
name: "代码审查"
description: "多维度代码审查与质量评估"

orchestrator:
  type: consensus
  strategy: weighted
  threshold: 0.7
  weights:
    高级架构师: 1.5
    安全工程师: 1.2
    初级开发: 0.8

agents:
  - role: reviewer
    name: "高级架构师"
    config: senior_dev_agent.md
  - role: reviewer
    name: "安全工程师"
    config: security_agent.md
  - role: reviewer
    name: "初级开发"
    config: junior_dev_agent.md

blackboard:
  initial_entries:
    - key: review_target
      value: "请替换为待审查的代码"`

export const CREW_TEMPLATES: readonly CrewTemplate[] = [
  { id: 'debate', label: '圆桌辩论', yaml: DEBATE_YAML },
  { id: 'deep-research', label: '深度研究', yaml: DEEP_RESEARCH_YAML },
  { id: 'code-review', label: '代码审查', yaml: CODE_REVIEW_YAML },
]

export const DEFAULT_CREW_FILENAME = 'crew.yaml'

/** 合法配置文件名：`/^[\w-]+\.(yaml|yml)$/`（与 main 分支的 `inputPattern` 一致）。 */
export const CREW_FILENAME_PATTERN = /^[\w-]+\.(yaml|yml)$/

export function isValidCrewFilename(name: string): boolean {
  return CREW_FILENAME_PATTERN.test(name)
}
