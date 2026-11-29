// R3.4 coverage backfill — crew execution + config editor slice (`crewSlice.ts`, 0%).
// The slice is driven by an isolated `crew:<sid>` subscription and one confirm-guarded
// pair of destructive actions; crew live updates arrive as `crew_event` messages.
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import type { CrewExecution, Message } from '@broca/protocol'
import { createCrewSlice } from './crewSlice.ts'
import type { RealtimePort } from './realtimeSlice.ts'
import { createTestPlatform } from './testPlatform.ts'
import type { TestPlatform } from './testPlatform.ts'

const EXECUTION = {
  execution_id: 'e-1',
  session_id: 's-1',
  status: 'running',
  created_at: '2025-01-01',
  yaml_content: 'name: demo',
  crew_name: 'demo',
  description: 'demo crew',
  orchestrator_type: 'pipeline',
  agent_count: 1,
} as unknown as CrewExecution
const DETAIL = { ...EXECUTION, steps: [] }

function fakeRealtime() {
  const handlers = new Map<string, (payload: unknown) => void>()
  const crewSubscriptions: string[] = []
  const port = {
    on(name: string, handler: (payload: unknown) => void) {
      handlers.set(name, handler)
      return () => {
        handlers.delete(name)
      }
    },
    async subscribeCrew(sessionId: string) {
      crewSubscriptions.push(sessionId)
      const subscription = (async () => undefined) as unknown as { unsubscribe: () => Promise<void> }
      subscription.unsubscribe = async () => undefined
      return subscription
    },
    emit(name: string, payload: unknown) {
      handlers.get(name)?.(payload)
    },
    crewSubscriptions,
  }
  return port
}

function api(ctx: TestPlatform, table: Record<string, (payload?: never) => unknown>) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string, payload?: never) => {
    const handler = table[op]
    if (!handler) throw new Error(`unexpected op: ${op}`)
    return handler(payload)
  }) as never)
}

function crewEventMessage(execution: Record<string, unknown>): Message {
  return {
    message_id: 'msg-1',
    message_type: 'system_message',
    timestamp: '2025-01-01T00:00:00Z',
    role: 'system',
    data: { crew_event: 'execution_updated', payload: { execution } },
  }
}

/**
 * 后端 `delete_execution()` 广播的形状。
 *
 * 注意 `data.payload` 就是 execution 字典**本身**（`_emit_crew_event("deleted",
 * _execution_to_dict(record), ...)`），不是 `{ execution: {...} }` 包装。这里刻意
 * 用字面量 `'deleted'` 而不是引用常量：这条用例要验证的是「后端真的会发这个字符串」。
 */
function deletedMessage(executionId: string): Message {
  return {
    message_id: 'msg-deleted',
    message_type: 'system_message',
    timestamp: '2025-01-01T00:00:00Z',
    role: 'system',
    data: { crew_event: 'deleted', payload: { ...EXECUTION, execution_id: executionId } },
  }
}

describe('crew slice', () => {
  let ctx: TestPlatform
  let realtime: ReturnType<typeof fakeRealtime>
  let crew: ReturnType<typeof createCrewSlice>

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
    realtime = fakeRealtime()
    crew = createCrewSlice(realtime as unknown as RealtimePort)
  })

  afterEach(() => {
    crew.dispose()
    vi.useRealTimers()
  })

  it('bindSession subscribes once per session and rebinds on change', async () => {
    await crew.bindSession('')
    expect(realtime.crewSubscriptions).toEqual([])

    await crew.bindSession('s-1')
    await crew.bindSession('s-1')
    expect(realtime.crewSubscriptions).toEqual(['s-1'])

    await crew.bindSession('s-2')
    expect(realtime.crewSubscriptions).toEqual(['s-1', 's-2'])
  })

  it('fetchExecutions forwards the filters and stores the page', async () => {
    const call = api(ctx, { list: () => ({ executions: [EXECUTION], total: 3 }) })
    crew.setSessionFilter('s-1')
    crew.setStatusFilter('running')

    await crew.fetchExecutions()

    expect(call.mock.calls[0]).toEqual(['list', { session_id: 's-1', status: 'running' }])
    expect(crew.executions.value).toHaveLength(1)
    expect(crew.total.value).toBe(3)
    expect(crew.loading.value).toBe(false)

    call.mockImplementationOnce((async () => {
      throw new Error('offline')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(crew.fetchExecutions()).rejects.toThrow('offline')
    expect(error).toHaveBeenCalledWith('加载编排列表失败')
  })

  it('fetchDetail loads and clears the drawer payload on failure', async () => {
    const call = api(ctx, { getDetail: () => DETAIL })
    await expect(crew.fetchDetail('e-1')).resolves.toEqual(DETAIL)
    expect(call.mock.calls[0]).toEqual(['getDetail', { execution_id: 'e-1' }])

    call.mockImplementationOnce((async () => {
      throw new Error('gone')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(crew.fetchDetail('e-2')).rejects.toThrow('gone')
    expect(crew.executionDetail.value).toBeNull()
    expect(error).toHaveBeenCalledWith('加载编排详情失败')
  })

  it('openDetail fetches once per execution and closeDetail delays the clear', async () => {
    const call = api(ctx, { getDetail: () => DETAIL })
    vi.useFakeTimers()
    await crew.openDetail('e-1')
    await crew.openDetail('e-1')
    expect(call).toHaveBeenCalledTimes(1)
    expect(crew.detailDrawerVisible.value).toBe(true)

    crew.closeDetail()
    expect(crew.selectedExecutionId.value).toBeUndefined()
    expect(crew.executionDetail.value).toEqual(DETAIL)
    vi.advanceTimersByTime(300)
    expect(crew.executionDetail.value).toBeNull()
  })

  it('submitCrew / submitCrewByPath reset the editor and refresh the list', async () => {
    const call = api(ctx, {
      submit: () => ({ execution_id: 'e-2' }),
      list: () => ({ executions: [EXECUTION], total: 1 }),
    })
    const info = vi.spyOn(ctx.feedback, 'info')
    crew.openYamlEditor('name: demo')
    crew.validationErrors.value = ['old']

    await expect(crew.submitCrew('name: demo', 's-1')).resolves.toEqual({ execution_id: 'e-2' })
    expect(call.mock.calls[0]).toEqual(['submit', { yaml_content: 'name: demo', session_id: 's-1' }])
    expect(info).toHaveBeenCalledWith('编排已提交')
    expect(crew.yamlEditorVisible.value).toBe(false)
    expect(crew.yamlContent.value).toBe('')
    expect(crew.validationErrors.value).toEqual([])
    expect(crew.submitting.value).toBe(false)

    call.mockClear()
    await crew.submitCrewByPath('/tmp/crew.yaml', 's-1')
    expect(call.mock.calls[0]).toEqual(['submit', { yaml_path: '/tmp/crew.yaml', session_id: 's-1' }])
  })

  it('submit failures keep the editor open and report the reason', async () => {
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValueOnce(new Error('invalid yaml') as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    crew.openYamlEditor('bad: [')

    await expect(crew.submitCrew('bad: [', 's-1')).rejects.toThrow('invalid yaml')
    expect(error).toHaveBeenCalledWith('invalid yaml')
    expect(crew.yamlEditorVisible.value).toBe(true)
    expect(crew.submitting.value).toBe(false)
  })

  it('validateYaml reports valid / invalid / transport failure', async () => {
    const call = api(ctx, {
      validate: () => ({ valid: true, errors: [], error_count: 0 }),
    })
    const info = vi.spyOn(ctx.feedback, 'info')
    const warn = vi.spyOn(ctx.feedback, 'warn')

    await expect(crew.validateYaml('ok: true')).resolves.toBe(true)
    expect(info).toHaveBeenCalledWith('配置校验通过')
    expect(crew.validationErrors.value).toEqual([])

    call.mockImplementationOnce((async () => ({ valid: false, errors: ['missing name'], error_count: 1 })) as never)
    await expect(crew.validateYaml('nope')).resolves.toBe(false)
    expect(warn).toHaveBeenCalledWith('配置有 1 个错误')
    expect(crew.validationErrors.value).toEqual(['missing name'])

    call.mockImplementationOnce((async () => {
      throw new Error('validator offline')
    }) as never)
    await expect(crew.validateYaml('x')).resolves.toBe(false)
    expect(crew.validationErrors.value).toEqual(['validator offline'])
  })

  it('abortExecution is confirm-guarded and refreshes list + open detail', async () => {
    const call = api(ctx, {
      abort: () => ({}),
      list: () => ({ executions: [EXECUTION], total: 1 }),
      getDetail: () => DETAIL,
    })
    const confirm = vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(false)

    await crew.abortExecution('e-1')
    expect(call).not.toHaveBeenCalled()

    confirm.mockResolvedValueOnce(true)
    crew.selectedExecutionId.value = 'e-1'
    crew.executionDetail.value = { ...DETAIL }
    await crew.abortExecution('e-1')
    expect(call.mock.calls.map(([op]) => op)).toEqual(['abort', 'list', 'getDetail'])

    call.mockImplementationOnce((async () => {
      throw new Error('already done')
    }) as never)
    confirm.mockResolvedValueOnce(true)
    const error = vi.spyOn(ctx.feedback, 'error')
    await crew.abortExecution('e-1')
    expect(error).toHaveBeenCalledWith('中止编排失败: already done')
  })

  it('deleteExecution removes the row and closes the drawer when it was open', async () => {
    const call = api(ctx, { delete: () => ({}) })
    const confirm = vi.spyOn(ctx.feedback, 'confirm').mockResolvedValueOnce(false)
    crew.executions.value = [{ ...EXECUTION }]

    await crew.deleteExecution('e-1')
    expect(call).not.toHaveBeenCalled()

    confirm.mockResolvedValueOnce(true)
    crew.selectedExecutionId.value = 'e-1'
    crew.executionDetail.value = { ...DETAIL }
    await crew.deleteExecution('e-1')
    expect(crew.executions.value).toEqual([])
    expect(crew.selectedExecutionId.value).toBeUndefined()

    call.mockImplementationOnce((async () => {
      throw new Error('denied')
    }) as never)
    confirm.mockResolvedValueOnce(true)
    const error = vi.spyOn(ctx.feedback, 'error')
    await crew.deleteExecution('e-1')
    expect(error).toHaveBeenCalledWith('删除编排失败: denied')
  })

  it('crew_event messages patch the row in place and the open detail', async () => {
    crew.executions.value = [{ ...EXECUTION }, { ...EXECUTION, execution_id: 'e-2' }]
    crew.selectedExecutionId.value = 'e-1'
    crew.executionDetail.value = { ...DETAIL }

    realtime.emit('crew_event', crewEventMessage({ execution_id: 'e-1', status: 'completed' }))
    expect(crew.executions.value[0]?.status).toBe('completed')
    expect(crew.executionDetail.value?.status).toBe('completed')

    // Unknown execution ids and malformed payloads are ignored, not appended.
    realtime.emit('crew_event', crewEventMessage({ execution_id: 'e-unknown' }))
    realtime.emit('crew_event', { message_id: 'm', message_type: 'text', data: {} })
    realtime.emit('crew_event', undefined)
    expect(crew.executions.value).toHaveLength(2)
  })

  it('removes the row when another client deletes it (`deleted` broadcast)', async () => {
    crew.total.value = 2
    crew.executions.value = [{ ...EXECUTION }, { ...EXECUTION, execution_id: 'e-2' }]

    realtime.emit('crew_event', deletedMessage('e-1'))

    // 与 patch 事件不同：这一条必须真的把行拿掉，否则会留下点进去就 404 的僵尸行。
    expect(crew.executions.value.map((entry) => entry.execution_id)).toEqual(['e-2'])
    expect(crew.total.value).toBe(1)
  })

  it('closes the detail drawer when the open execution is deleted elsewhere', async () => {
    crew.selectedExecutionId.value = 'e-1'
    crew.executionDetail.value = { ...DETAIL }
    crew.detailDrawerVisible.value = true
    crew.executions.value = [{ ...EXECUTION }]

    realtime.emit('crew_event', deletedMessage('e-1'))

    expect(crew.detailDrawerVisible.value).toBe(false)
    expect(crew.selectedExecutionId.value).toBeUndefined()
  })

  it('ignores a `deleted` broadcast for an execution it does not hold (no total drift)', async () => {
    crew.total.value = 1
    crew.executions.value = [{ ...EXECUTION }]

    realtime.emit('crew_event', deletedMessage('e-unknown'))

    expect(crew.executions.value).toHaveLength(1)
    // 行没被移除就不该减计数，否则分页数字会越用越少。
    expect(crew.total.value).toBe(1)
  })

  it('keeps the drawer open when a different execution is deleted', async () => {
    crew.selectedExecutionId.value = 'e-1'
    crew.executionDetail.value = { ...DETAIL }
    crew.detailDrawerVisible.value = true
    crew.executions.value = [{ ...EXECUTION }, { ...EXECUTION, execution_id: 'e-2' }]

    realtime.emit('crew_event', deletedMessage('e-2'))

    expect(crew.detailDrawerVisible.value).toBe(true)
    expect(crew.selectedExecutionId.value).toBe('e-1')
  })

  it('fetchConfigFiles / fetchConfigDetail are workspace-scoped', async () => {
    const call = api(ctx, {
      listConfigs: () => ({ configs: [{ filename: 'crew.yaml', path: '/ws/crew.yaml' }] }),
      getConfigDetail: () => ({ filename: 'crew.yaml', path: '/ws/crew.yaml', content: 'name: x' }),
    })

    await crew.fetchConfigFiles()
    expect(crew.configFiles.value).toEqual([])
    expect(call).not.toHaveBeenCalled()
    await expect(crew.fetchConfigDetail('crew.yaml')).resolves.toBeNull()

    await crew.fetchConfigFiles('/ws')
    expect(call.mock.calls[0]).toEqual(['listConfigs', { workspace: '/ws' }])
    expect(crew.activeWorkspace.value).toBe('/ws')
    expect(crew.configFiles.value).toHaveLength(1)

    await expect(crew.fetchConfigDetail('crew.yaml')).resolves.toMatchObject({ content: 'name: x' })
    expect(crew.selectedConfigFile.value).toMatchObject({ filename: 'crew.yaml' })

    call.mockImplementationOnce((async () => {
      throw new Error('no workspace')
    }) as never)
    await crew.fetchConfigFiles('/missing')
    expect(crew.configFiles.value).toEqual([])

    call.mockImplementationOnce((async () => {
      throw new Error('unreadable')
    }) as never)
    const error = vi.spyOn(ctx.feedback, 'error')
    await expect(crew.fetchConfigDetail('crew.yaml')).resolves.toBeNull()
    expect(error).toHaveBeenCalledWith('加载编排配置失败')
  })

  it('loadConfigIntoEditor fills the editor and saveConfigFile requires a target', async () => {
    const call = api(ctx, {
      getConfigDetail: () => ({ filename: 'crew.yaml', path: '/ws/crew.yaml', content: 'name: x' }),
      listConfigs: () => ({ configs: [] }),
      saveConfig: () => ({}),
    })
    const warn = vi.spyOn(ctx.feedback, 'warn')

    await expect(crew.saveConfigFile('name: y')).resolves.toBe(false)
    expect(warn).toHaveBeenCalledWith('没有可保存的目标文件')

    // `activeWorkspace` is what `saveConfigFile` targets; only the list call sets it,
    // so an editor opened by path alone still refuses to save (documented behaviour).
    crew.setActiveWorkspace('/ws')
    await crew.loadConfigIntoEditor('crew.yaml', '/ws')
    expect(crew.yamlEditorVisible.value).toBe(true)
    expect(crew.yamlContent.value).toBe('name: x')
    expect(crew.currentEditedFilename.value).toBe('crew.yaml')

    await expect(crew.saveConfigFile('name: y')).resolves.toBe(true)
    expect(call.mock.calls.map(([op]) => op)).toEqual(['getConfigDetail', 'saveConfig', 'listConfigs'])
    expect(crew.yamlContent.value).toBe('name: y')
    expect(crew.saving.value).toBe(false)

    call.mockImplementationOnce((async () => {
      throw new Error('read-only fs')
    }) as never)
    await expect(crew.saveConfigFile('name: z')).resolves.toBe(false)
    expect(crew.saving.value).toBe(false)
  })

  it('editor open/close resets the validation + target state', () => {
    crew.openYamlEditor('name: pre')
    expect(crew.yamlEditorVisible.value).toBe(true)
    expect(crew.yamlContent.value).toBe('name: pre')
    crew.currentEditedFilename.value = 'crew.yaml'
    crew.validationErrors.value = ['x']

    crew.openYamlEditor()
    expect(crew.currentEditedFilename.value).toBe('')
    expect(crew.validationErrors.value).toEqual([])

    crew.closeYamlEditor()
    expect(crew.yamlEditorVisible.value).toBe(false)
    expect(crew.yamlContent.value).toBe('')
    expect(crew.currentEditedFilePath.value).toBe('')
  })

  it('refresh reloads executions and the open detail; dispose unsubscribes', async () => {
    const call = api(ctx, { list: () => ({ executions: [EXECUTION], total: 1 }), getDetail: () => DETAIL })
    await crew.openDetail('e-1')
    call.mockClear()

    await crew.refresh()
    expect(call.mock.calls.map(([op]) => op)).toEqual(['list', 'getDetail'])

    await crew.bindSession('s-1')
    crew.dispose()
    // After dispose the crew_event handler is gone and the subscription is released.
    realtime.emit('crew_event', crewEventMessage({ execution_id: 'e-1', status: 'failed' }))
    expect(crew.executions.value[0]?.status).toBe('running')
  })

  it('setActiveWorkspace and filter setters are plain state', () => {
    crew.setActiveWorkspace('/ws')
    crew.setSessionFilter('s-9')
    crew.setStatusFilter('completed')
    expect(crew.activeWorkspace.value).toBe('/ws')
    expect(crew.sessionFilter.value).toBe('s-9')
    expect(crew.statusFilter.value).toBe('completed')
  })
})
