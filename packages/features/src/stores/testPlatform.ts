// Minimal in-memory PlatformContext for colocated store tests. No network, no
// DOM, no ports; avoids pulling the @broca/protocol/testing subpath into
// @broca/features (the arch guard allows only the package root there).
import { messageEvent, subscriptionChannel, successEnvelope } from '@broca/protocol'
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
  /**
   * 当前存活的订阅串 → 引用计数（传输层 join 的可观测面）。
   *
   * 会话订阅现在通常**不带** handler（只 join），所以「订阅有没有真的退订」
   * 不能再靠 `handlers(channel).size` 观察，得看这里。
   */
  readonly joins: Map<string, number>
  /** Calls made through the in-memory `platform.http` port. */
  readonly httpCalls: readonly TestHttpCall[]
}

export function createTestPlatform(): TestPlatform {
  const events = new Map<string, Set<TestHandler>>()
  const joins = new Map<string, number>()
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
    subscribe(name: string, handler?: TestHandler): Unsubscribe {
      // 与两端适配器（Web `realtimeAdapter.ts` / VS Code webview `realtime.ts`）一致：
      // 订阅串先经 `subscriptionChannel()` 映射成频道名 —— `crew:<sid>` → `crewEvent`，
      // 其余 → 通用 `message`。必须照抄这一步，否则 store 测试永远看不到
      // 「会话订阅频道与通用总线同名」这一事实，重复投递类 bug 只能在浏览器里发现。
      //
      // 省略 handler = 只 join，不注册投递回调（会话频道的正确用法）。
      joins.set(name, (joins.get(name) ?? 0) + 1)
      const off = handler ? realtime.on(subscriptionChannel(name), handler) : undefined
      return () => {
        off?.()
        const count = joins.get(name) ?? 0
        if (count <= 1) joins.delete(name)
        else joins.set(name, count - 1)
      }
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
    joins,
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
