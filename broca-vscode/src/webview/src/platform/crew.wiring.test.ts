/**
 * VS Code 端编排（crew）面板实时更新的端到端接线守卫。
 *
 * 服务端在 `crew:<session_id>` 广播标准 `Message`：
 * `{ message_type: 'system_message', data: { crew_event, payload: <execution> } }`。
 * Web 端把整条 Message 派发到 `crewEvent` 频道，再由 `realtimeSlice.subscribeCrew()`
 * 转成 store 级 `crew_event`；共享 `crewSlice` 因此能实时 patch 列表与详情。
 *
 * VS Code 端曾有两处偏差，两处都会让编排面板「静默失联」（不报错、不刷新）：
 *   1. 宿主只下发 `msg.data.payload`（重构前 webview 自带 store 的私有形状）；
 *   2. 适配器把订阅串 `crew:<sid>` 直接当频道名，而宿主下发的是 `crewEvent`。
 * 这里用真实适配器 + 真实共享 store 断言两端行为一致。
 */
import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests, type CrewExecution, type Message } from '@broca/protocol'
import { useCrewStore } from '@broca/features'

import { createRealtime } from './realtime'
import { createFakeHost, createPlatform } from './testHost'

const EXECUTION = {
  execution_id: 'exec-1',
  session_id: 'session-1',
  status: 'running',
  crew_name: 'demo-crew',
  agent_count: 2,
  created_at: '2026-11-26T00:00:00Z',
} as unknown as CrewExecution

/**
 * The exact shape the backend broadcasts (`crew_service._emit_crew_event`): the
 * payload is a **full** `_execution_to_dict(record)` — `crewSlice` replaces the row
 * with it, so a partial object would blank out the untouched columns.
 */
function crewEventMessage(payload: Record<string, unknown>): Message {
  return {
    message_id: 'crew-msg-1',
    message_type: 'system_message',
    timestamp: '2026-11-26T00:00:01Z',
    role: 'system',
    sender_id: 'system',
    subscription: 'crew:session-1',
    data: { crew_event: 'progress', payload },
  } as Message
}

async function setup() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const host = createFakeHost()
  providePlatform(
    createPlatform({
      realtime: createRealtime(host.messenger),
      api: {
        list: () => ({ executions: [{ ...EXECUTION }], total: 1 }),
        getDetail: () => ({ ...EXECUTION }),
      },
    }),
  )
  const crew = useCrewStore()
  await crew.fetchExecutions()
  await crew.bindSession('session-1')
  return { host, crew }
}

describe('VS Code 编排事件 → 共享 crew store', () => {
  it('patches the execution row from a whole-Message crew event', async () => {
    const { host, crew } = await setup()
    expect(crew.executions).toHaveLength(1)

    host.legacy('crewEvent', crewEventMessage({ ...EXECUTION, status: 'completed', progress: 1 }))

    expect(crew.executions[0]?.status).toBe('completed')
    expect(crew.executions[0]?.crew_name).toBe('demo-crew')
  })

  it('ignores the legacy raw-payload shape instead of crashing', async () => {
    const { host, crew } = await setup()

    // 旧宿主下发的是 `msg.data.payload`：没有 `data.crew_event`，共享 store 必须
    // 安全丢弃（这正是修复前 VS Code 面板收不到更新的原因）。
    host.legacy('crewEvent', { execution_id: 'exec-1', status: 'failed' } as unknown as Message)

    expect(crew.executions[0]?.status).toBe('running')
  })

  it('delivers one event once even when the host emits both downlink forms', async () => {
    const { host, crew } = await setup()
    const message = crewEventMessage({ execution_id: 'exec-1', status: 'aborted' })

    host.legacy('crewEvent', message)
    host.push('crewEvent', message)

    expect(crew.executions[0]?.status).toBe('aborted')
  })

  it('keeps the open detail in sync with the list', async () => {
    const { host, crew } = await setup()
    await crew.openDetail('exec-1')

    host.legacy('crewEvent', crewEventMessage({ ...EXECUTION, status: 'completed' }))

    expect(crew.executionDetail?.status).toBe('completed')
  })
})
