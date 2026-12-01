// Minimal in-memory PlatformContext for colocated store tests. No network, no
// DOM, no ports; avoids pulling the @broca/protocol/testing subpath into
// @broca/features (the arch guard allows only the package root there).
import { messageEvent, successEnvelope } from '@broca/protocol'
import type { Message, PlatformContext, ResponseEnvelope, Unsubscribe } from '@broca/protocol'

export type TestHandler = (payload: unknown) => void

export interface TestPlatform extends PlatformContext {
  /** Emit a transport event to every handler registered for `name`. */
  emitEvent(name: string, payload: unknown): void
  handlers(name: string): Set<TestHandler>
}

export function createTestPlatform(): TestPlatform {
  const events = new Map<string, Set<TestHandler>>()
  const memory = new Map<string, unknown>()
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
    },
    emitEvent(name, payload) {
      for (const handler of [...(events.get(name) ?? [])]) handler(payload)
    },
    handlers(name) {
      return events.get(name) ?? new Set()
    },
  }
}
