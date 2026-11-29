/**
 * Crew（编排）事件的 downlink 契约。
 *
 * 服务端在 `crew:<session_id>` 频道广播的是标准 `Message`：
 *   `{ message_type: 'system_message', data: { crew_event: <事件名>, payload: <execution 字典> } }`
 *
 * Web 端把**整条 Message** 派发到 `crewEvent` 频道（`realtimeAdapter.ts`），共享
 * `crewSlice` 也按这个形状解析：`message.data` → `isCrewEventData` →
 * `data.payload.execution ?? data.payload`。宿主的职责只是把同一条 Message 原样塞进
 * `crewEvent` downlink。
 *
 * 回归背景：VS Code 宿主此前只下发 `msg.data.payload`（重构前 webview 自带 crew store
 * 的私有形状）。统一到共享 store 后，`message.data` 不存在 → 事件被整条丢弃，
 * 编排面板只剩首次 `fetchExecutions()` 的快照，进度/状态/结果再也不会实时更新，
 * 而 Web 端一切正常。
 */
import { CREW_CHANNEL } from '@broca/protocol'
import type { Message } from '@broca/protocol'
import type { ExtensionToWebView } from './types'

/** 协议表里已注册的 downlink 名（`extensionToWebViewChannels.crewEvent`）。 */
export const CREW_EVENT_DOWNLINK: string = CREW_CHANNEL

/**
 * 一条 socket 消息是否是编排事件（crew 事件只走 `crew:<session_id>` 频道）。
 *
 * 判断逻辑与两个 Realtime 适配器的派发规则同源，定义在 `@broca/protocol`
 * （`operations/dispatch.ts`）；这里只做 re-export，不留第三份实现。
 */
export { isCrewEventMessage } from '@broca/protocol'

/**
 * 编排事件的 downlink：**整条 Message**，与 Web 端派发的载荷完全一致。
 *
 * 不要图省事只发 `msg.data.payload`：共享 `crewSlice` 要求 `Message.data` 是
 * `CrewEventData`，形状不对会被静默丢弃（`isCrewEventData` 返回 false）。
 */
export function crewEventDownlink(msg: Message): ExtensionToWebView {
  return { type: CREW_EVENT_DOWNLINK, payload: msg } as ExtensionToWebView
}
