/**
 * 「创建会话」表单的纯逻辑（渲染层与单测共用）。
 *
 * 字段与语义对齐 web / VS Code 的 CreateSessionDialog：
 * 会话类型（normal / agent-orchestration）、描述、LLM 提供商、LLM 模型、工作目录。
 * 该模块不做任何 DOM / 网络访问，便于对「参数归一化」做单元测试。
 */

export type SessionCategory = 'normal' | 'agent-orchestration'

export interface CategoryOption {
  value: SessionCategory
  label: string
  hint: string
}

/** 会话类型选项（文案与 web 版一致）。 */
export const SESSION_CATEGORY_OPTIONS: readonly CategoryOption[] = [
  { value: 'normal', label: '普通会话', hint: '创建内置 Agent，适合日常对话和任务' },
  {
    value: 'agent-orchestration',
    label: 'Agent 编排会话',
    hint: '从工作空间加载自定义 Agent，适合多 Agent 编排工作流',
  },
]

export interface CreateSessionFormState {
  category: SessionCategory
  description: string
  provider: string
  model: string
  workspace: string
}

/** 提交给后端的参数（对齐协议 CreateSessionParams；空字段一律省略）。 */
export interface CreateSessionParams {
  category: SessionCategory
  description?: string
  provider?: string
  model?: string
  workspace?: string
}

/** 表单初始态：默认「普通会话」，其余留空。 */
export function emptyCreateSessionForm(): CreateSessionFormState {
  return { category: 'normal', description: '', provider: '', model: '', workspace: '' }
}

/**
 * 把表单态归一化成后端参数。
 * - 描述 / 工作目录 / 提供商：trim 后为空则省略；
 * - 模型：只有在选了提供商时才有意义（模型下拉在无提供商时是禁用态），
 *   因此无提供商时即便表单残留 model 也不提交，避免后端拿到无主模型。
 */
export function buildCreateSessionParams(form: CreateSessionFormState): CreateSessionParams {
  const provider = form.provider.trim()
  const model = form.model.trim()
  const description = form.description.trim()
  const workspace = form.workspace.trim()
  return {
    category: form.category || 'normal',
    ...(description ? { description } : {}),
    ...(workspace ? { workspace } : {}),
    ...(provider ? { provider } : {}),
    ...(provider && model ? { model } : {}),
  }
}
