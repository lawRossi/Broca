import { describe, expect, it } from 'vitest'
import {
  buildCreateSessionParams,
  emptyCreateSessionForm,
  SESSION_CATEGORY_OPTIONS,
} from './createSessionForm'

describe('createSessionForm（创建会话表单纯逻辑）', () => {
  it('默认表单：普通会话 + 各可选字段留空', () => {
    const form = emptyCreateSessionForm()
    expect(form).toEqual({
      category: 'normal',
      description: '',
      provider: '',
      model: '',
      workspace: '',
    })
    expect(buildCreateSessionParams(form)).toEqual({ category: 'normal' })
  })

  it('trim 后为空的可选字段一律省略', () => {
    const params = buildCreateSessionParams({
      category: 'normal',
      description: '   ',
      provider: '  ',
      model: '  ',
      workspace: '  ',
    })
    expect(params).toEqual({ category: 'normal' })
  })

  it('保留描述 / 工作目录 / 提供商 / 模型（去首尾空白）', () => {
    const params = buildCreateSessionParams({
      category: 'agent-orchestration',
      description: '  新会话  ',
      provider: ' deepseek ',
      model: ' deepseek-chat ',
      workspace: ' /tmp/ws ',
    })
    expect(params).toEqual({
      category: 'agent-orchestration',
      description: '新会话',
      provider: 'deepseek',
      model: 'deepseek-chat',
      workspace: '/tmp/ws',
    })
  })

  it('没有提供商时忽略残留的模型（模型下拉此时为禁用态）', () => {
    const params = buildCreateSessionParams({
      category: 'normal',
      description: '',
      provider: '',
      model: 'orphan-model',
      workspace: '',
    })
    expect(params).toEqual({ category: 'normal' })
    expect(params.model).toBeUndefined()
  })

  it('会话类型选项与 web 版文案一致', () => {
    expect(SESSION_CATEGORY_OPTIONS.map((o) => o.value)).toEqual(['normal', 'agent-orchestration'])
    expect(SESSION_CATEGORY_OPTIONS[0].label).toBe('普通会话')
    expect(SESSION_CATEGORY_OPTIONS[1].label).toBe('Agent 编排会话')
  })
})
