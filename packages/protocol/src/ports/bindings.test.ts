import { describe, expect, it } from 'vitest'
import { restOperations } from '../operations/rest.ts'
import {
  BindingError,
  resolveEventBinding,
  resolveOperationBinding,
  resolveRestBinding,
  resolveSignalBinding,
} from './bindings.ts'
import { messageEvent, webViewToExtensionChannels } from '../operations/events.ts'
import { crewEventSignal, webviewSignals } from '../operations/signals.ts'

describe('binding resolution', () => {
  it('web prefers http, vscode prefers channel', () => {
    const web = resolveRestBinding('web', 'getTasks', restOperations.getTasks)
    expect(web).toMatchObject({ kind: 'call', transport: 'http', target: '/task/tasks' })
    const vscode = resolveOperationBinding('vscode', 'fetchTasks', {
      channel: webViewToExtensionChannels.fetchTasks.bindings.channel,
    })
    expect(vscode).toMatchObject({ kind: 'call', transport: 'channel', target: 'fetchTasks' })
  })

  it('falls back to socket when the preferred binding is absent', () => {
    const binding = resolveOperationBinding('vscode', 'send_user_message', { socket: 'send_user_message' })
    expect(binding).toMatchObject({ transport: 'socket', target: 'send_user_message' })
  })

  it('throws UNKNOWN_OP instead of guessing a transport', () => {
    expect(() => resolveOperationBinding('web', 'nope', {})).toThrow(BindingError)
    expect(() => resolveOperationBinding('vscode', 'nope', { http: '/nope' })).toThrow(BindingError)
  })

  it('events and signals use their platform binding', () => {
    expect(resolveEventBinding('web', messageEvent).transport).toBe('socket')
    expect(resolveEventBinding('vscode', messageEvent).transport).toBe('channel')
    expect(resolveSignalBinding('vscode', webviewSignals.ready).transport).toBe('channel')
    expect(resolveSignalBinding('web', crewEventSignal)).toMatchObject({
      transport: 'socket',
      target: 'system_message',
    })
  })

  it('never resolves a channel-only signal for web', () => {
    expect(() => resolveSignalBinding('web', webviewSignals.ready)).toThrow(BindingError)
    expect(() => resolveSignalBinding('web', webviewSignals.ready)).toThrow('no binding for platform web')
  })

  it('keeps REST channel bindings in the channel slot', () => {
    const descriptor = {
      method: 'GET' as const,
      path: '/task/tasks',
      silent: false,
      bindings: { http: true as const, channel: webViewToExtensionChannels.fetchTasks.bindings.channel },
    }
    expect(resolveRestBinding('vscode', 'getTasks', descriptor)).toMatchObject({
      kind: 'call',
      transport: 'channel',
      target: 'fetchTasks',
    })
    expect(resolveRestBinding('web', 'getTasks', descriptor)).toMatchObject({
      kind: 'call',
      transport: 'http',
      target: '/task/tasks',
    })
  })

  it('resolves every declared REST channel to a registered webview channel', () => {
    for (const [name, descriptor] of Object.entries(restOperations)) {
      const channel = (descriptor.bindings as { channel?: string }).channel
      if (!channel) continue
      expect(
        webViewToExtensionChannels[channel as keyof typeof webViewToExtensionChannels],
        `${name} -> ${channel}`,
      ).toBeDefined()
      expect(resolveRestBinding('vscode', name, descriptor).transport).toBe('channel')
    }
  })
})
