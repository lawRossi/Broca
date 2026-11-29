/**
 * 应用内事件派发语义 —— Web 与 VS Code 两个 `Realtime` 适配器共用的唯一真源。
 *
 * 共享层（`@broca/features` 的 store）按**协议事件名**订阅：`message`、每个
 * `message_type`、以及 `crewEvent`。两端的差异只在「字节怎么进来」：
 *
 *   - Web：socket.io 的事件名直接就是协议事件名，`message_type` 天然存在于帧里。
 *   - VS Code：宿主把所有 socket 消息塞进同一个 `message` downlink，语义退到
 *     `payload.message_type` 里，必须再解一次。
 *
 * 但**派发出去的频道集合必须完全一致**。一旦不一致，同一份 store 在两端表现不同，
 * 而且不报错 —— 已经发生过两次：
 *   1. VS Code 适配器只派发 `message`，没派发 `message_type` 子频道 →
 *      权限弹窗 / Agent 提问弹窗永不显示（store 订阅的是 `permission_request`）。
 *   2. crew 事件没派发到 `crewEvent`、订阅串被当成频道名 →
 *      编排面板只剩首次快照，进度不再跳动。
 *
 * 所以「一条 Message 该摊到哪些频道」在这里用纯函数定义一次，适配器只剩：
 *   `for (const [channel, payload] of messageDispatchPlan(message)) dispatch(channel, payload)`
 *
 * 两个适配器跑同一套契约用例（`../testing/realtime.ts`），规则只有一份。
 */
import type { Message, MessageData } from '../types/index.ts'
import { CREW_SUBSCRIPTION_PREFIX, crewEvent, messageEvent } from './events.ts'

/** 一次派发：频道名 + 要喂给该频道的载荷。 */
export type DispatchStep = readonly [channel: string, payload: unknown]

/** 通用消息频道（`messageEvent.name` === `'message'`）。 */
export const MESSAGE_CHANNEL: string = messageEvent.name

/**
 * 编排事件的应用内频道名，取自协议表 `crewEvent.bindings.channel`（`'crewEvent'`）。
 *
 * 注意它 **不是** 协议事件名 `crew_event`：
 *   - `crew_event` = socket 事件名（`crewEvent.name`），也是 `crewSlice` 订阅的名字；
 *   - `crewEvent`  = 适配器暴露给 `realtime.subscribe()` 回调的频道名。
 * 两者靠 `realtimeSlice.subscribeCrew()` 的 handler 桥接。混用会导致订阅永久静默。
 */
export const CREW_CHANNEL: string = crewEvent.bindings.channel ?? 'crewEvent'

/** 一条消息是否是编排事件（crew 事件只走 `crew:<session_id>` 频道）。 */
export function isCrewEventMessage(
  message: { readonly message_type?: string; readonly data?: MessageData } | null | undefined,
): boolean {
  return message?.message_type === 'system_message' && isCrewEventPayload(message.data)
}

function isCrewEventPayload(data: MessageData | undefined): boolean {
  return typeof data?.crew_event === 'string'
}

/**
 * 一条 `Message` 到达后应该派发到哪些频道（按顺序）。
 *
 * 顺序刻意固定为 `message` → `message_type` → `crewEvent`，与 Web 适配器一直以来的
 * 行为一致：store 里 `message` 的处理会先落地消息行，`message_type` 的子频道再驱动
 * 弹窗/运行状态，编排事件最后。
 *
 * `crewEvent` 的载荷是**整条 Message**，不是 `data.payload`：共享 `crewSlice` 要求
 * `message.data` 是 `CrewEventData`（见 `crewSlice` 的 `isCrewEventData` 分支）。
 */
export function messageDispatchPlan(message: Message): DispatchStep[] {
  const steps: DispatchStep[] = [[MESSAGE_CHANNEL, message]]
  const type = message.message_type
  // `message_type: 'message'` 会和通用频道重名，跳过以免同一频道被喂两遍。
  if (typeof type === 'string' && type !== MESSAGE_CHANNEL) steps.push([type, message])
  if (isCrewEventMessage(message)) steps.push([CREW_CHANNEL, message])
  return steps
}

/**
 * 订阅串 → 实际要监听的频道名。
 *
 * `crew:<session_id>` 只收编排事件，普通会话频道只收消息流（Web 适配器自 2024 起
 * 就是这个映射）；服务端的 `subscribe` / 引用计数由传输层自己持有。
 */
export function subscriptionChannel(subscription: string): string {
  return subscription.startsWith(CREW_SUBSCRIPTION_PREFIX) ? CREW_CHANNEL : MESSAGE_CHANNEL
}

/**
 * 按**载荷对象引用**去重的投递闸门：返回 `true` 表示「可以投递」，`false` 表示
 * 「这个引用已经投递过」。
 *
 * 用途：VS Code 的 `messenger` 对 downlink 名单里的名字会同时走 legacy
 * `{ type, payload }` 与 event envelope 两条路（Phase 3 迁移期的兼容策略），两条路
 * 携带同一个载荷引用。没有这道闸门，每个 `agent_response` chunk / 每次
 * `permission_request` 都会被处理两遍。
 *
 * 非对象载荷无法按引用比较，一律放行（生命周期事件就是字符串 / 数字）。
 */
export function createDeliveryGate(): (payload: unknown) => boolean {
  const delivered = new WeakSet<object>()
  return (payload: unknown): boolean => {
    if (payload === null || typeof payload !== 'object') return true
    const ref = payload as object
    if (delivered.has(ref)) return false
    delivered.add(ref)
    return true
  }
}
