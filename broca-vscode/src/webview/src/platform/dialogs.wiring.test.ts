/**
 * VS Code 端「权限请求 / Agent 提问」弹窗的端到端接线守卫。
 *
 * 回归背景：统一到共享 `@broca/features` store 后，VS Code 的 Realtime 适配器只按
 * downlink 名 `'message'` 派发宿主消息，而共享 store 是按协议事件名（`permission_request`
 * / `agent_query` / `request_resolved`）订阅的 —— 弹窗于是永远不出现，也不报错，
 * 而 Web 端（socket.io 直连，适配器会额外 `dispatch(message.message_type)`）一切正常。
 *
 * 重构前的 VS Code 自带 store 是按 `message_type` 手写 switch 的，所以这是「共享实现
 * 但只有一端正确」的典型形态：只看共享组件代码是看不出来的。这里用**真实适配器 +
 * 真实共享 store**（只替换宿主信使）断言两端行为一致。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests, type Message } from '@broca/protocol'
import { useChatStore } from '@broca/features'

import { createRealtime } from './realtime'
import { createFakeHost, createPlatform } from './testHost'

function message(message_type: string, data: Record<string, unknown>): Message {
  return {
    message_id: `${message_type}-1`,
    message_type,
    timestamp: '2026-11-26T00:00:00Z',
    role: 'system',
    sender_id: 'agent-1',
    data,
  } as Message
}

async function setup() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const host = createFakeHost()
  providePlatform(createPlatform({ realtime: createRealtime(host.messenger) }))
  const chat = useChatStore()
  await chat.doConnect()
  return { host, chat }
}

describe('VS Code 宿主消息 → 共享 store → 弹窗', () => {
  beforeEach(() => {
    vi.useRealTimers()
  })

  it('opens the permission dialog on a `permission_request` message', async () => {
    const { host, chat } = await setup()

    host.legacy(
      'message',
      message('permission_request', {
        request_id: 'req-1',
        message: '是否允许执行 bash？',
        request_type: 'tool',
        timeout: 300,
      }),
    )

    expect(chat.permissionDialog.visible).toBe(true)
    expect(chat.permissionDialog.requestId).toBe('req-1')
    expect(chat.permissionDialog.message).toBe('是否允许执行 bash？')
    expect(chat.permissionDialog.requestType).toBe('tool')
    expect(chat.permissionDialog.senderId).toBe('agent-1')
  })

  it('opens the agent query dialog on an `agent_query` message', async () => {
    const { host, chat } = await setup()

    host.legacy(
      'message',
      message('agent_query', {
        request_id: 'q-1',
        question: '选哪个方案？',
        options: [{ name: 'A', description: '方案 A' }],
      }),
    )

    expect(chat.agentQueryDialog.visible).toBe(true)
    expect(chat.agentQueryDialog.requestId).toBe('q-1')
    expect(chat.agentQueryDialog.question).toBe('选哪个方案？')
    expect(chat.agentQueryDialog.options).toEqual([{ name: 'A', description: '方案 A' }])
  })

  it('closes the dialog when another client answers (`request_resolved` broadcast)', async () => {
    const { host, chat } = await setup()

    host.legacy('message', message('permission_request', { request_id: 'req-1', message: 'allow?', timeout: 300 }))
    expect(chat.permissionDialog.visible).toBe(true)

    host.legacy('message', message('request_resolved', { request_id: 'req-1', resolved_type: 'permission' }))

    expect(chat.permissionDialog.visible).toBe(false)
  })

  it('answers with the ids the host needs (requestId + senderId)', async () => {
    const { host, chat } = await setup()

    host.legacy('message', message('agent_query', { request_id: 'q-1', question: 'Q?', options: [] }))
    await chat.respondUserAnswer('A')

    // 上行必须带 requestId + senderId，否则服务端无法把答案配给等待中的 ask_user。
    expect(host.calls).toEqual([
      {
        name: 'respondAgentQuery',
        params: { answer: 'A', requestId: 'q-1', receiverId: 'agent-1', subscription: undefined },
      },
    ])
    expect(chat.agentQueryDialog.visible).toBe(false)
  })

  it('answers the permission dialog with granted + requestId', async () => {
    const { host, chat } = await setup()

    host.legacy('message', message('permission_request', { request_id: 'req-1', message: 'allow?', timeout: 300 }))
    await chat.respondPermission(true, 'allow')

    expect(host.calls).toEqual([
      {
        name: 'respondPermission',
        params: {
          granted: true,
          session_action: 'allow',
          requestId: 'req-1',
          receiverId: 'agent-1',
          subscription: undefined,
        },
      },
    ])
    expect(chat.permissionDialog.visible).toBe(false)
  })
})
