// Minimal in-memory PlatformContext for colocated store tests. No network, no
// DOM, no ports; avoids pulling the @broca/protocol/testing subpath into
// @broca/features (the arch guard allows only the package root there).
import { messageEvent, successEnvelope } from '@broca/protocol'
import type { Message, PlatformContext, ResponseEnvelope, Unsubscribe } from '@broca/protocol'

export type TestHandler = (payload: unknown) => void

/** One recorded `platform.http` call. */
export interface TestHttpCall {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

export interface TestPlatform extends PlatformContext {
  /** Emit a transport event to every handler registered for `name`. */
  emitEvent(name: string, payload: unknown): void
  handlers(name: string): Set<TestHandler>
  /** Calls made through the in-memory `platform.http` port. */
  readonly httpCalls: readonly TestHttpCall[]
}

export function createTestPlatform(): TestPlatform {
  const events = new Map<string, Set<TestHandler>>()
  const memory = new Map<string, unknown>()
  const httpCalls: TestHttpCall[] = []
  const recordHttpCall = (method: string, path: string, body: unknown): never => {
    httpCalls.push({ method, path, body })
    return null as never
  }
  const storage: PlatformContext['storage'] = {
    get<T>(key: string): T | null {
      return (memory.get(key) as T | undefined) ?? null
    },
    set<T>(key: string, value: T, options?: { readonly legacyKeys?: readonly string[] }): void {
      memory.set(key, value)
      for (const legacy of options?.legacyKeys ?? []) memory.set(legacy, value)
    },
    remove(key: string) {
      memory.delete(key)
    },
  }
  const realtime: PlatformContext['realtime'] = {
    async connect() {},
    on(name: string, handler: TestHandler): Unsubscribe {
      const set = events.get(name) ?? new Set<TestHandler>()
      set.add(handler)
      events.set(name, set)
      return () => {
        set.delete(handler)
      }
    },
    onMessage(handler: (message: Message) => void): Unsubscribe {
      return realtime.on(messageEvent.name, (payload) => handler(payload as Message))
    },
    async emit(): Promise<ResponseEnvelope> {
      return successEnvelope('test-emit', null)
    },
    subscribe(name: string, handler: TestHandler): Unsubscribe {
      return realtime.on(`subscription:${name}`, handler)
    },
    disconnect() {},
  }
  return {
    platform: 'web',
    apiClient: {
      async call() {
        return { ok: true, data: {} } as never
      },
    },
    realtime,
    // `platform.http` 的内存实现：不联网，记录每次调用，供 store 用例断言"扩展真的走了端口"。
    // 这里不 import `@broca/protocol/testing`（arch guard：features 只允许包根 import），
    // 所以端口桩在本文件里自带一份。
    http: {
      async request(request) {
        return recordHttpCall(request.method, request.path, request.body)
      },
      async get(path) {
        return recordHttpCall('GET', path, undefined)
      },
      async post(path, body) {
        return recordHttpCall('POST', path, body)
      },
      async put(path, body) {
        return recordHttpCall('PUT', path, body)
      },
      async patch(path, body) {
        return recordHttpCall('PATCH', path, body)
      },
      async delete(path) {
        return recordHttpCall('DELETE', path, undefined)
      },
    },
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
      // VS Code 形态：宿主自带音频采集。`HostBridge.asr` 自 Phase 3 起可选，
      // 这里保留它，好让共享测试覆盖「有桥」这条分支（Web 形态见 hostBridge 测试）。
      asr: {
        supported: false,
        async start() {},
        async stop() {},
        onEvent: () => () => {},
      },
      theme: {
        async get() {
          return null
        },
        subscribe: () => () => {},
      },
    },
    storage,
    feedback: {
      success() {},
      info() {},
      warn() {},
      error() {},
      async confirm() {
        return true
      },
    },
    capabilities: {
      nativeAudio: false,
      nativeFilePicker: false,
      treeView: false,
      diffEditor: false,
      clipboard: true,
      screenCapture: false,
    },
    emitEvent(name, payload) {
      for (const handler of [...(events.get(name) ?? [])]) handler(payload)
    },
    handlers(name) {
      return events.get(name) ?? new Set()
    },
  }
}
