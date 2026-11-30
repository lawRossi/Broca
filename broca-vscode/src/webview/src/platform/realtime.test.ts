/**
 * 回归：宿主 `connected` 状态必须翻译成共享 store 认的生命周期事件。
 *
 * 背景：共享 `realtimeSlice` 只监听协议里的 `connect` / `disconnect`
 * （Web 端由 socket.io 直接给出）。VS Code 的 Realtime 适配器此前只把宿主的
 * downlink `connected` 当普通消息转发给按 `type` 命名的频道，于是
 * `realtime.connecting` 永远停在 `true`：
 *   - `ChatInput` 按 `busy` 渲染 → 按钮永远是「停止」而不是「发送」；
 *   - `submit()` 里 `if (props.busy) { emit('stop'); return }` → Enter 变成 abort；
 *   - 一条消息都发不出去，但两端 UI/store 完全共享，所以看代码看不出差异。
 */
import { describe, expect, it, vi } from 'vitest'
import type { PushEnvelope } from '@broca/protocol'

import { createRealtime } from './realtime'
import type { Messenger } from './messenger'

interface FakeHost {
  messenger: Messenger
  /** 模拟宿主下发 envelope push（`kind: 'event'`）。 */
  push(name: string, payload: unknown): void
  /** 模拟宿主下发 downlink（历史测试名沿用 legacy，实际走 envelope push）。 */
  legacy(type: string, payload?: unknown): void
}

function createFakeHost(): FakeHost {
  const pushHandlers = new Set<(envelope: PushEnvelope) => void>()
  const downlinkHandlers = new Map<string, Set<(payload: unknown) => void>>()
  const messenger: Messenger = {
    call: async () => {
      throw new Error('call is not used in these tests')
    },
    notify() {},
    onPush(handler) {
      pushHandlers.add(handler)
      return () => pushHandlers.delete(handler)
    },
    onDownlink(name, handler) {
      let handlers = downlinkHandlers.get(name)
      if (!handlers) {
        handlers = new Set()
        downlinkHandlers.set(name, handlers)
      }
      handlers.add(handler)
      return () => {
        handlers!.delete(handler)
        if (handlers!.size === 0) downlinkHandlers.delete(name)
      }
    },
  }
  return {
    messenger,
    push(name, payload) {
      for (const handler of [...pushHandlers]) {
        handler({ id: `push_${name}`, kind: 'event', name, payload })
      }
    },
    legacy(type, payload) {
      for (const handler of [...pushHandlers]) {
        handler({ id: `push_${type}`, kind: 'event', name: type, payload })
      }
      for (const handler of [...(downlinkHandlers.get(type) ?? [])]) handler(payload)
    },
  }
}

describe('vscode webview Realtime — connection lifecycle bridge', () => {
  it('turns a legacy `connected: true` message into the shared `connect` event', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onConnect = vi.fn()
    const onDisconnect = vi.fn()
    realtime.on('connect', onConnect)
    realtime.on('disconnect', onDisconnect)

    host.legacy('connected', { connected: true })

    expect(onConnect).toHaveBeenCalledTimes(1)
    expect(onDisconnect).not.toHaveBeenCalled()
  })

  it('turns `connected: false` into the shared `disconnect` event', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onDisconnect = vi.fn()
    realtime.on('disconnect', onDisconnect)

    host.legacy('connected', { connected: true })
    host.legacy('connected', { connected: false })

    expect(onDisconnect).toHaveBeenCalledTimes(1)
  })

  it('also handles the envelope push form of the `connected` downlink', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onConnect = vi.fn()
    realtime.on('connect', onConnect)

    host.push('connected', { connected: true })

    expect(onConnect).toHaveBeenCalledTimes(1)
  })

  it('keeps `connected` out of the message stream (it is not a Message)', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onMessage = vi.fn()
    realtime.onMessage(onMessage)

    host.legacy('connected', { connected: true })

    expect(onMessage).not.toHaveBeenCalled()
  })

  it('replays the last known state to a late subscriber (panel reload / reused socket)', () => {
    // 宿主可能在 store 注册监听前就上报过状态（`SocketClient.on()` 不重放事件，
    // 复用已有 socket 时 `onConnect` 早已触发）。不重放就永远停在「连接中」。
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    host.legacy('connected', { connected: true })

    const onConnect = vi.fn()
    realtime.on('connect', onConnect)

    expect(onConnect).toHaveBeenCalledTimes(1)
  })

  it('does not replay after the adapter is torn down', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    host.legacy('connected', { connected: true })
    realtime.disconnect()

    const onConnect = vi.fn()
    realtime.on('connect', onConnect)

    expect(onConnect).not.toHaveBeenCalled()
  })
})

/**
 * 回归：宿主把 socket 消息统一包成 downlink `message`（`{ type: 'message', payload: Message }`），
 * 共享 store 却按**协议事件名**订阅（`permission_request` / `agent_query` / `request_resolved` …）。
 *
 * Web 适配器对每条消息额外 `dispatch(message.message_type, message)`，而 VS Code 适配器
 * 只按 downlink 名 `'message'` 派发 —— 于是 `chat.permissionDialog` / `chat.agentQueryDialog`
 * 在 VS Code 里永远拿不到 `visible: true`：弹窗不出现，也没有任何报错。
 * 重构前 VS Code 自带的 `chat.ts` 是按 `message_type` 手写 switch 的，所以这是统一到
 * 共享 store 之后引入的行为差异。
 */
describe('vscode webview Realtime — message_type 子通道（弹窗类消息）', () => {
  function readMessage(message_type: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
      message_id: `${message_type}-1`,
      message_type,
      timestamp: '2026-11-26T00:00:00Z',
      role: 'system',
      sender_id: 'agent-1',
      data,
      ...extra,
    }
  }

  it('fires the `permission_request` channel so the permission dialog can open', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onRequest = vi.fn()
    const onMessage = vi.fn()
    realtime.on('permission_request', onRequest)
    realtime.on('message', onMessage)

    const request = readMessage('permission_request', { request_id: 'r-1', message: '允许写文件?' })
    host.legacy('message', request)

    expect(onRequest).toHaveBeenCalledTimes(1)
    expect(onRequest).toHaveBeenCalledWith(request)
    // 原始消息流照旧（消息列表 / turn 卡片依赖它）。
    expect(onMessage).toHaveBeenCalledTimes(1)
  })

  it('fires the `agent_query` channel so the ask_user dialog can open', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onQuery = vi.fn()
    realtime.on('agent_query', onQuery)

    const query = readMessage('agent_query', { request_id: 'q-1', question: '选哪个方案?', options: [] })
    host.legacy('message', query)

    expect(onQuery).toHaveBeenCalledTimes(1)
    expect(onQuery).toHaveBeenCalledWith(query)
  })

  it('fires `request_resolved` so a dialog answered elsewhere closes itself', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onResolved = vi.fn()
    realtime.on('request_resolved', onResolved)

    const resolved = readMessage('request_resolved', { request_id: 'r-1', resolved_type: 'permission' })
    host.legacy('message', resolved)

    expect(onResolved).toHaveBeenCalledTimes(1)
  })

  it('fires per-type channels for `tool_call` / `agent_response` (agent running status)', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onToolCall = vi.fn()
    const onAgentResponse = vi.fn()
    realtime.on('tool_call', onToolCall)
    realtime.on('agent_response', onAgentResponse)

    host.legacy('message', readMessage('tool_call', { tool_name: 'bash' }))
    host.legacy('message', readMessage('agent_response', { content: 'hi' }))

    expect(onToolCall).toHaveBeenCalledTimes(1)
    expect(onAgentResponse).toHaveBeenCalledTimes(1)
  })

  it('delivers one message exactly once from the envelope downlink', () => {
    // 统一报文后宿主只发一条 event envelope；没有第二套 legacy 投递需要去重。
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onRequest = vi.fn()
    const onMessage = vi.fn()
    realtime.on('permission_request', onRequest)
    realtime.on('message', onMessage)

    const request = readMessage('permission_request', { request_id: 'r-1', message: '允许写文件?' })
    host.push('message', request)

    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onRequest).toHaveBeenCalledTimes(1)
  })
})

/**
 * 回归：`subscribe()` 的频道映射必须和 Web 适配器一致。
 *
 * 共享 `realtimeSlice.subscribe()` / `subscribeCrew()` 的语义是「订阅串 → 回调」：
 *   - 会话频道（`session_xxx`）→ 收消息流（`message`）；
 *   - `crew:<session_id>` → 收编排事件（宿主 downlink 名 `crewEvent`）。
 *
 * VS Code 适配器此前把订阅串本身当频道名注册，而宿主永远不会下发名为
 * `crew:<sid>` 的 downlink —— `crewSlice` 一个事件也收不到（不报错、不刷新）。
 */
describe('vscode webview Realtime — 订阅串到频道映射（Web 对齐）', () => {
  it('a `crew:<sid>` subscription hears the `crewEvent` downlink', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onCrew = vi.fn()
    realtime.subscribe('crew:session-1', onCrew)

    const message = {
      message_id: 'msg-1',
      message_type: 'system_message',
      timestamp: '2026-11-26T00:00:00Z',
      role: 'system',
      subscription: 'crew:session-1',
      data: { crew_event: 'progress', payload: { execution_id: 'e-1', status: 'running' } },
    }
    host.legacy('crewEvent', message)

    expect(onCrew).toHaveBeenCalledTimes(1)
    expect(onCrew).toHaveBeenCalledWith(message)
  })

  it('a session subscription hears the message stream', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onSession = vi.fn()
    realtime.subscribe('session-1', onSession)

    const message = { message_id: 'm-1', message_type: 'agent_response', data: { content: '{}' } }
    host.legacy('message', message)

    expect(onSession).toHaveBeenCalledTimes(1)
    expect(onSession).toHaveBeenCalledWith(message)
  })

  it('delivers a crew event exactly once from the envelope downlink', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onCrew = vi.fn()
    realtime.subscribe('crew:session-1', onCrew)

    const message = {
      message_id: 'msg-1',
      message_type: 'system_message',
      role: 'system',
      data: { crew_event: 'progress', payload: { execution_id: 'e-1' } },
    }
    host.push('crewEvent', message)

    expect(onCrew).toHaveBeenCalledTimes(1)
  })

  it('released subscriptions stop dispatching (no leak across sessions)', () => {
    const host = createFakeHost()
    const realtime = createRealtime(host.messenger)
    const onCrew = vi.fn()
    const off = realtime.subscribe('crew:session-1', onCrew)
    off()

    host.legacy('crewEvent', { message_id: 'm', message_type: 'system_message', data: { crew_event: 'x' } })

    expect(onCrew).not.toHaveBeenCalled()
  })
})
