/**
 * 回归：编排（crew）事件下发形状必须是**整条 Message**。
 *
 * 服务端在 `crew:<session_id>` 广播 `{ message_type: 'system_message',
 * data: { crew_event, payload: <execution> } }`，Web 端把整条 Message 派发到
 * `crewEvent` 频道，共享 `crewSlice` 也按 `message.data` 解析。
 *
 * VS Code 宿主此前只下发 `msg.data.payload`（重构前 webview 自带 crew store 的私有
 * 形状），统一到共享 store 后事件被 `isCrewEventData` 静默丢弃 —— 编排面板只剩首次
 * `fetchExecutions()` 的快照，进度/状态不再实时更新，而 Web 端正常。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Message } from '@broca/protocol'

import { CREW_EVENT_DOWNLINK, crewEventDownlink, isCrewEventMessage } from './crewEvent'

function crewEventMessage(executionId = 'exec-1'): Message {
  return {
    message_id: 'msg-1',
    message_type: 'system_message',
    timestamp: '2026-11-26T00:00:00Z',
    role: 'system',
    sender_id: 'system',
    subscription: 'crew:session-1',
    data: {
      crew_event: 'progress',
      payload: { execution_id: executionId, status: 'running', progress: 0.5, name: 'demo-crew' },
    },
  } as Message
}

describe('crew channel 的 downlink 契约', () => {
  it('downlink 名与协议表一致', () => {
    expect(CREW_EVENT_DOWNLINK).toBe('crewEvent')
  })

  it('payload 是整条 Message（共享 crewSlice 读 data.crew_event / data.payload）', () => {
    const message = crewEventMessage()
    const downlink = crewEventDownlink(message)

    expect(downlink.type).toBe('crewEvent')
    // 不能是 `message.data.payload`：那样 `data` 就不存在了，事件会被丢弃。
    expect(downlink.payload).toBe(message)
    expect((downlink.payload as Message).data?.crew_event).toBe('progress')
    expect((downlink.payload as Message).data?.payload).toMatchObject({ execution_id: 'exec-1' })
  })

  it('识别 crew 事件：system_message + data.crew_event', () => {
    expect(isCrewEventMessage(crewEventMessage())).toBe(true)
    expect(isCrewEventMessage({ message_type: 'system_message', data: {} } as Message)).toBe(false)
    expect(isCrewEventMessage({ message_type: 'agent_response', data: { crew_event: 'x' } } as Message)).toBe(false)
    expect(isCrewEventMessage(null)).toBe(false)
    expect(isCrewEventMessage(undefined)).toBe(false)
  })
})

/**
 * 源码契约：宿主的两处 crew 事件转发必须都走 `crewEventDownlink()`（整条 Message）。
 * 直接写 `payload: msg.data.payload` 会让共享 `crewSlice` 静默丢弃事件 —— 这里用
 * 源码断言兜住，避免下一次重构又退回私有形状。
 */
describe('chatWebView 的 crew 事件转发', () => {
  const source = readFileSync(
    resolve(
      process.cwd().endsWith('broca-vscode') ? process.cwd() : resolve(process.cwd(), 'broca-vscode'),
      'src/extension/chatWebView.ts',
    ),
    'utf8',
  )

  it('forwards the whole Message everywhere (crew panel + chat panel socket)', () => {
    const forwards = source.match(/postToPanel\(\w+, crewEventDownlink\(msg\)\)/g) ?? []
    expect(forwards).toHaveLength(2)
    expect(source).not.toMatch(/payload:\s*msg\.data\.payload/)
  })

  it('does not synthesise partial crew executions for abort/delete', () => {
    // 局部合成的事件会把列表行整行替换成残缺对象（`crewSlice` 是整行 splice）。
    expect(source).not.toMatch(/type:\s*'crewEvent',\s*payload:\s*\{\s*event:/)
  })
})
