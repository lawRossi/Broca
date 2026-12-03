import { describe, expect, it } from 'vitest'
import {
  CREW_SUBSCRIPTION_PREFIX,
  MESSAGE_EVENT_NAMES,
  crewEvent,
  crewSubscription,
  defineEvent,
  extensionToWebViewChannels,
  messageEvent,
  permissionRequestEvent,
  requestResolvedEvent,
  socketLifecycleEvents,
  socketMessageEvents,
  toolCallEvent,
  untypedLiteralChannels,
  webViewToExtensionChannels,
} from './events.ts'
import { allSignalDefinitions, crewEventSignal, webviewSignals } from './signals.ts'

const untypedNames = [
  'openChat',
  'openCrewPanel',
  'refreshChat',
  'confirmAction',
  'viewDiff',
  'saveConfig',
  'getProviders',
  'getModels',
  'createSession',
  'cancel',
  'browseWorkspace',
] as const

function assertBindingRequired(): void {
  // @ts-expect-error a definition without socket/channel binding must not typecheck
  defineEvent('missing-binding', 'extension→webview', {})
  // @ts-expect-error a signal without socket/channel binding must not typecheck
  defineEvent('missing-binding-too', 'socket→app', { via: 'message_type' })
}
void assertBindingRequired

describe('Task 1.2c registry shape', () => {
  // Phase 3 / Task 3.4：extension→webview 60 → 58（删掉消息统计推送 + 消息搜索结果两条下行）。
  // Phase 3 / Task 3.5：58 → 57（再删掉无人消费的 `searchFilters` 下行，见同任务报告）。
  it('registers 57 extension→webview and 57+11 webview→extension channels', () => {
    expect(Object.keys(extensionToWebViewChannels)).toHaveLength(57)
    // 59 = 58 个 WebViewToExtension legacy 名 + `httpRequest`（扩展出网唯一通道，
    // 宿主代为执行；不是 REST op，所以只在这张 channel 表里）。Phase 3 / Task 3.4 删掉
    // 3 条扩展私有上行（消息统计拉取、消息搜索、搜索筛选器）→ 62 → 59。
    expect(Object.keys(webViewToExtensionChannels)).toHaveLength(59)
    expect(Object.keys(untypedLiteralChannels)).toHaveLength(11)
  })

  it('registers all previously untyped literals with direction and binding', () => {
    for (const name of untypedNames) {
      const definition = untypedLiteralChannels[name]
      expect(definition.name).toBe(name)
      expect(definition.direction).toBe('webview→extension')
      expect(definition.bindings.channel).toBe(name)
    }
  })

  it('gives every channel definition a platform binding and a unique name', () => {
    const definitions = [
      ...Object.values(extensionToWebViewChannels),
      ...Object.values(webViewToExtensionChannels),
      ...Object.values(untypedLiteralChannels),
    ]
    // Phase 3 / Task 3.4：删掉 5 条扩展私有通道（消息统计的拉取/推送、消息搜索的结果与
    // 筛选器，见 `plans/reports/execution/extension-http-capability-phase-3.md`）后，通道名
    // **不再有任何刻意的重名** —— 此前唯一的合法同名是「消息搜索」的上行请求 + 下行结果。
    // 这条断言因此从「重名集合恰好是一个」收紧成「一个都不能有」：重名一旦回来，就说明
    // 有人在两个方向重复登记了同一个通道。
    // Phase 3 / Task 3.5：128 → 127（`searchFilters` 下行随宿主 `handleGetSearchFilters` 一起删）。
    expect(definitions).toHaveLength(127)
    expect(new Set(definitions.map((definition) => definition.name)).size).toBe(127)
    const duplicatedNames = definitions
      .map((definition) => definition.name)
      .filter((name, index, names) => names.indexOf(name) !== index)
    expect(new Set(duplicatedNames)).toEqual(new Set())
    for (const definition of definitions) {
      expect(definition.bindings.channel ?? definition.bindings.socket).toBeTruthy()
    }
  })

  it('covers all 33 MessageType socket events plus lifecycle events', () => {
    expect(MESSAGE_EVENT_NAMES).toHaveLength(33)
    expect(Object.keys(socketMessageEvents)).toHaveLength(33)
    for (const name of MESSAGE_EVENT_NAMES) {
      expect(socketMessageEvents[name].bindings.socket).toBe(name)
    }
    for (const name of ['connect', 'disconnect', 'connect_error', 'error', 'subscribe', 'unsubscribe']) {
      expect(Object.keys(socketLifecycleEvents)).toContain(name)
    }
  })

  it('documents request_resolved as a broadcast matched by request_id', () => {
    expect(requestResolvedEvent.name).toBe('request_resolved')
    expect(requestResolvedEvent.direction).toBe('socket→extension→webview')
    expect(requestResolvedEvent.bindings).toMatchObject({
      socket: 'request_resolved',
      channel: 'message',
      via: 'message_type',
    })
    expect(requestResolvedEvent.semantics).toContain('request_id')
    expect(requestResolvedEvent.semantics).toContain('idempotent')
    expect(toolCallEvent.bindings.socket).toBe('tool_call')
    expect(permissionRequestEvent.bindings.socket).toBe('permission_request')
    expect(messageEvent.bindings.via).toBe('channel')
  })

  it('isolates the crew subscription from the chat session channel', () => {
    expect(CREW_SUBSCRIPTION_PREFIX).toBe('crew:')
    expect(crewSubscription('session-1')).toBe('crew:session-1')
    expect(crewSubscription('session-1')).not.toBe('session-1')
    expect(crewEvent.bindings).toMatchObject({
      socket: 'system_message',
      channel: 'crewEvent',
      subscription: 'crew:<session_id>',
    })
    expect(crewEvent.semantics).toContain('isolated')
    expect(crewEventSignal.bindings.subscription).toBe(crewSubscription('<session_id>'))
  })

  it('registers one-way signals with bindings', () => {
    expect(Object.keys(allSignalDefinitions).length).toBeGreaterThan(20)
    expect(Object.keys(webviewSignals)).toContain('runnerStatus')
    for (const signal of Object.values(allSignalDefinitions)) {
      expect(signal.kind).toBe('signal')
      expect(signal.bindings.channel ?? signal.bindings.socket).toBeTruthy()
    }
  })
})
