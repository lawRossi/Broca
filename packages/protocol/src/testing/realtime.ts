/**
 * `Realtime` 端口的行为契约用例生成器。
 *
 * 为什么需要它：`Realtime` 接口只约定了签名（`on(name, handler)`），没约定语义。
 * Web 适配器（socket.io 直连）和 VS Code 适配器（宿主 downlink 隧道）各写一份实现，
 * 签名一样、各自的单测都绿，但**派发出去的频道集合曾经不一致** —— 于是同一份共享
 * store 在两端表现不同：
 *   - 少了 `message_type` 子频道 → 权限弹窗 / Agent 提问弹窗永不显示；
 *   - `subscribe()` 把订阅串当频道名 → 编排面板收不到任何实时事件。
 * 两类 bug 都不报错，单侧测试天然发现不了（它只能证明「这一端和自己一致」）。
 *
 * 所以把「两端必须一致的行为」写成一份用例，两端各自注入 harness 跑同一套断言。
 * 新增一端时必须满足同一份契约；任何一端退回旧语义都会在这里变红。
 *
 * 设计约束（与 `./index.ts` 的 `generateContractTests` 一致）：不 import vitest，
 * 返回 `{ name, run }` 列表，`run()` 抛错即失败，由调用方在自己 project 里执行。
 *
 * 刻意覆盖不到的部分：重复投递去重（`createDeliveryGate`）。那是迁移期双路投递的
 * 历史需求，两端现在都走单条 envelope/socket 事件，不作为跨端契约。
 */
import type { Message, MessageData, MessageType } from '../types/index.ts'
import type { Realtime } from '../ports/realtime.ts'
import { MESSAGE_CHANNEL, CREW_CHANNEL } from '../operations/dispatch.ts'

/** 两端各自提供的最小测试台：一个被测 `Realtime` + 一个「投递一条 Message」的入口。 */
export interface RealtimeContractHarness {
  /** 被测适配器（真实实现，不是 mock）。 */
  readonly realtime: Realtime
  /**
   * 模拟传输层把一条 Message 送到适配器：
   *   - Web：`socket.emit('message', msg)`
   *   - VS Code：`host.push('message', msg)`（envelope 下联）
   */
  deliver(message: Message): void
}

export interface RealtimeContractCase {
  readonly name: string
  readonly run: () => Promise<void>
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function sampleMessage(message_type: MessageType, data: MessageData = {}): Message {
  return {
    message_id: `m-${message_type}`,
    message_type,
    timestamp: '2026-01-01T00:00:00.000Z',
    role: 'assistant',
    data,
  }
}

function crewMessage(): Message {
  return sampleMessage('system_message', { crew_event: 'crew_execution_update', payload: { id: 'e-1' } })
}

export function generateRealtimeContractCases(
  createHarness: () => RealtimeContractHarness | Promise<RealtimeContractHarness>,
): RealtimeContractCase[] {
  const cases: RealtimeContractCase[] = []
  const add = (name: string, run: () => Promise<void>): void => {
    cases.push({ name, run })
  }

  add('delivers a Message on the generic `message` channel', async () => {
    const harness = await createHarness()
    const seen: Message[] = []
    harness.realtime.on(MESSAGE_CHANNEL, (payload) => seen.push(payload as Message))
    const msg = sampleMessage('agent_response', { content: 'hi' })
    harness.deliver(msg)
    assert(seen.length === 1, `message channel fired ${seen.length} times, expected 1`)
    assert(seen[0] === msg, 'message channel must receive the original Message reference')
  })

  add('re-dispatches `message_type` as its own channel (permission dialog)', async () => {
    const harness = await createHarness()
    const seen: Message[] = []
    harness.realtime.on('permission_request', (payload) => seen.push(payload as Message))
    const msg = sampleMessage('permission_request', { request_id: 'r-1' })
    harness.deliver(msg)
    assert(seen.length === 1, `permission_request channel fired ${seen.length} times — 权限弹窗将永远不显示`)
    assert(seen[0] === msg, 'permission_request channel must receive the original Message')
  })

  add('re-dispatches `message_type` as its own channel (agent_query)', async () => {
    const harness = await createHarness()
    let fired = 0
    harness.realtime.on('agent_query', () => {
      fired += 1
    })
    harness.deliver(sampleMessage('agent_query', { question: 'which one?' }))
    assert(fired === 1, `agent_query channel fired ${fired} times — Agent 提问弹窗将永远不显示`)
  })

  add('re-dispatches `message_type` as its own channel (request_resolved closes dialogs)', async () => {
    const harness = await createHarness()
    let fired = 0
    harness.realtime.on('request_resolved', () => {
      fired += 1
    })
    harness.deliver(sampleMessage('request_resolved', { request_id: 'r-1', resolved_type: 'permission' }))
    assert(fired === 1, `request_resolved channel fired ${fired} times — 另一端应答后弹窗不会自动关闭`)
  })

  add('feeds `onMessage()` subscribers with the same Message', async () => {
    const harness = await createHarness()
    const seen: Message[] = []
    harness.realtime.onMessage((message) => seen.push(message))
    const msg = sampleMessage('agent_response', { content: 'chunk' })
    harness.deliver(msg)
    assert(seen.length === 1, `onMessage fired ${seen.length} times, expected 1`)
    assert(seen[0] === msg, 'onMessage must receive the original Message reference')
  })

  add('dispatches crew events on the `crewEvent` channel with the WHOLE Message', async () => {
    const harness = await createHarness()
    const seen: unknown[] = []
    harness.realtime.on(CREW_CHANNEL, (payload) => seen.push(payload))
    const msg = crewMessage()
    harness.deliver(msg)
    assert(seen.length === 1, `crewEvent channel fired ${seen.length} times, expected 1`)
    assert(
      seen[0] === msg,
      'crewEvent must carry the whole Message (shared crewSlice reads message.data), not data.payload',
    )
  })

  add('maps a `crew:<sid>` subscription onto the crew channel', async () => {
    const harness = await createHarness()
    const seen: unknown[] = []
    const off = harness.realtime.subscribe('crew:s-1', (payload) => seen.push(payload))
    const msg = crewMessage()
    harness.deliver(msg)
    assert(seen.length === 1, `crew subscription fired ${seen.length} times — 编排面板收不到实时事件，只剩首次快照`)
    off()
  })

  add('keeps a crew subscription off the plain message stream (isolation)', async () => {
    const harness = await createHarness()
    const seen: unknown[] = []
    const off = harness.realtime.subscribe('crew:s-1', (payload) => seen.push(payload))
    harness.deliver(sampleMessage('agent_response', { content: 'chat only' }))
    assert(seen.length === 0, 'a crew subscription must stay isolated from the chat message stream')
    off()
  })

  add('delivers the chat message stream to a session subscription', async () => {
    const harness = await createHarness()
    let fired = 0
    const off = harness.realtime.subscribe('s-1', () => {
      fired += 1
    })
    harness.deliver(sampleMessage('agent_response', { content: 'x' }))
    assert(fired === 1, `session subscription fired ${fired} times, expected 1`)
    off()
  })

  // 会话频道的订阅串经 `subscriptionChannel()` 映射后**就是**通用 `message` 频道，
  // 所以共享 store 对会话频道**只 join、不传 handler**（投递归通用总线独占；
  // 多挂一条回调会让每条消息处理两遍，turn 卡片的步骤计数器直接翻倍）。
  //
  // 这条用例守的是「省略 handler」在两端都是合法路径：不抛错、不影响通用投递、
  // 释放后频道状态干净。至于「有没有多投递一次」，端口外部观察不到，
  // 由 `@broca/features` 的 store 级回归用例兜底。
  add('a handler-less session subscription is a valid join-only path on both ends', async () => {
    const harness = await createHarness()
    const seen: Message[] = []
    harness.realtime.on(MESSAGE_CHANNEL, (payload) => seen.push(payload as Message))

    const off = harness.realtime.subscribe('s-1')
    const msg = sampleMessage('agent_response', { content: 'x' })
    harness.deliver(msg)
    assert(seen.length === 1, `join-only subscription disturbed delivery: message channel fired ${seen.length} times`)
    assert(seen[0] === msg, 'join-only subscription must not alter the delivered Message')

    off()
    harness.deliver(sampleMessage('agent_response', { content: 'y' }))
    assert(seen.length === 2, 'releasing a join-only subscription must not break later delivery')
  })

  add('stops dispatching after a subscription is released', async () => {
    const harness = await createHarness()
    let fired = 0
    const off = harness.realtime.subscribe('crew:s-1', () => {
      fired += 1
    })
    harness.deliver(crewMessage())
    off()
    harness.deliver(crewMessage())
    assert(fired === 1, `released subscription fired ${fired} times — 事件泄漏到已关闭的面板`)
  })

  add('still works after release + re-subscribe (no stale channel entry)', async () => {
    const harness = await createHarness()
    let fired = 0
    const first = harness.realtime.subscribe('crew:s-1', () => {
      fired += 1
    })
    first()
    const second = harness.realtime.subscribe('crew:s-1', () => {
      fired += 1
    })
    harness.deliver(crewMessage())
    assert(fired === 1, `re-subscribed channel fired ${fired} times, expected 1`)
    second()
  })

  return cases
}
