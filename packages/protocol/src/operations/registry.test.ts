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
  it('registers 60 extension→webview and 61+11 webview→extension channels', () => {
    expect(Object.keys(extensionToWebViewChannels)).toHaveLength(60)
    expect(Object.keys(webViewToExtensionChannels)).toHaveLength(61)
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
    expect(definitions).toHaveLength(132)
    expect(new Set(definitions.map((definition) => definition.name)).size).toBe(131)
    // 132 个定义只有 131 个唯一名是**刻意**的：`searchMessages` 同时作为
    // webview→extension 上行请求（searchMessages 查询）与 extension→webview 下行
    // 结果（searchMessages 推送）的通道名，两者方向不同、语义成对，属合法同名。
    const duplicatedNames = definitions
      .map((definition) => definition.name)
      .filter((name, index, names) => names.indexOf(name) !== index)
    expect(new Set(duplicatedNames)).toEqual(new Set(['searchMessages']))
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
