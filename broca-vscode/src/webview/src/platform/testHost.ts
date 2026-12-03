/**
 * 测试用宿主桩：伪造 extension host 的 downlink / uplink 通道。
 *
 * 供 `dialogs.wiring.test.ts` / `crew.wiring.test.ts` 复用 —— 这两个用例的价值在于
 * 「真实适配器 + 真实共享 store」，因此只替换宿主信使（`Messenger`）与平台端口，
 * 不 mock 任何共享层实现。
 */
import { successEnvelope, type PlatformContext, type PushEnvelope, type Realtime } from '@broca/protocol'

import type { Messenger } from './messenger'

export interface FakeHost {
  messenger: Messenger
  /** 模拟宿主下发 envelope push（`kind: 'event'`）。 */
  push(name: string, payload: unknown): void
  /** 模拟宿主下发 downlink（历史测试名沿用 legacy，实际走 envelope push）。 */
  legacy(type: string, payload?: unknown): void
  /** webview → 宿主的上行调用（`call(name, params)`）。 */
  calls: Array<{ name: string; params: unknown }>
}

export function createFakeHost(): FakeHost {
  const pushHandlers = new Set<(envelope: PushEnvelope) => void>()
  const downlinkHandlers = new Map<string, Set<(payload: unknown) => void>>()
  const calls: Array<{ name: string; params: unknown }> = []
  const messenger: Messenger = {
    call: async (name, params) => {
      calls.push({ name, params })
      return successEnvelope(`res_${name}`, null)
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
    notify() {},
    onPush(handler) {
      pushHandlers.add(handler)
      return () => pushHandlers.delete(handler)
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
    calls,
  }
}

export interface PlatformOptions {
  /** Per-op REST stub; the default answers `null` for every op. */
  api?: Record<string, (params?: unknown) => unknown>
  /** Inert defaults for everything except `realtime`. */
  realtime: Realtime
  /** Override the default recording `platform.http` stub (used by the port contract tests). */
  http?: PlatformContext['http']
}

/** One recorded `platform.http` call on the default stub. */
export interface HostHttpCall {
  readonly method: string
  readonly path: string
  readonly query: Readonly<Record<string, string>> | undefined
  readonly body: unknown
}

export interface PlatformContextStub extends PlatformContext {
  /** Calls made through the default `platform.http` stub (empty when `options.http` is set). */
  readonly httpCalls: readonly HostHttpCall[]
}

/** Minimal PlatformContext: only `realtime` + `apiClient` shape matter. */
export function createPlatform(options: PlatformOptions): PlatformContextStub {
  const { realtime, api = {}, http: httpOverride } = options
  const httpCalls: HostHttpCall[] = []
  const record = (method: string, path: string, body: unknown, query?: Readonly<Record<string, string>>): never => {
    httpCalls.push({ method, path, query, body })
    return null as never
  }
  const httpStub: PlatformContext['http'] = {
    async request(request) {
      return record(request.method, request.path, request.body, request.query as Readonly<Record<string, string>>)
    },
    async get(path, options) {
      return record('GET', path, undefined, options?.query as Readonly<Record<string, string>>)
    },
    async post(path, body, options) {
      return record('POST', path, body, options?.query as Readonly<Record<string, string>>)
    },
    async put(path, body, options) {
      return record('PUT', path, body, options?.query as Readonly<Record<string, string>>)
    },
    async patch(path, body, options) {
      return record('PATCH', path, body, options?.query as Readonly<Record<string, string>>)
    },
    async delete(path, options) {
      return record('DELETE', path, undefined, options?.query as Readonly<Record<string, string>>)
    },
  }
  return {
    platform: 'vscode',
    apiClient: {
      call: async (name: string, params?: unknown) => {
        const handler = api[name]
        if (!handler) return null as never
        return (await handler(params)) as never
      },
    } as PlatformContext['apiClient'],
    realtime,
    http: httpOverride ?? httpStub,
    httpCalls,
    hostBridge: {
      async openFile() {},
      async viewDiff() {},
      async selectWorkspace() {
        return null
      },
      async uploadFile() {
        return { path: '' }
      },
      asr: { supported: false, async start() {}, async stop() {}, onEvent: () => () => {} },
      theme: {
        async get() {
          return null
        },
        subscribe: () => () => {},
      },
    },
    storage: {
      get: () => null,
      set: () => {},
      remove: () => {},
    },
    feedback: {
      success: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      confirm: async () => true,
    },
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: true,
      screenCapture: false,
    },
  }
}
