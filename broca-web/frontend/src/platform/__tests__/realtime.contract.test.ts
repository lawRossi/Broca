/**
 * Web `Realtime` 适配器跑**共享契约**（`@broca/protocol/testing`）。
 *
 * 同一套用例也会在 `broca-vscode/src/webview/src/platform/realtime.contract.test.ts`
 * 里对 VS Code 适配器再跑一遍。两端签名相同、行为必须相同 —— 这正是过去两次线上
 * 回归（弹窗不弹、编排面板不跳动）漏掉的那条缝：两端各自单测都绿。
 *
 * 这里只替换 socket 客户端（不连真实端口），适配器与派发规则都是真的。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '@broca/protocol'
import { generateRealtimeContractCases, type RealtimeContractHarness } from '@broca/protocol/testing'

type Handler = (payload: unknown) => void

class FakeSocketClient {
  static instances: FakeSocketClient[] = []
  handlers = new Map<string, Set<Handler>>()
  connect = vi.fn(async () => {})
  disconnect = vi.fn(async () => {})
  subscribe = vi.fn(async () => {})
  unsubscribe = vi.fn(async () => {})
  sendUserMessage = vi.fn(async () => {})
  sendCommand = vi.fn(async () => {})
  sendPermissionResponse = vi.fn(async () => {})
  sendUserAnswer = vi.fn(async () => {})
  options: Record<string, unknown>

  constructor(options: Record<string, unknown>) {
    this.options = options
    FakeSocketClient.instances.push(this)
  }

  on(event: string, handler: Handler): () => void {
    const set = this.handlers.get(event) ?? new Set<Handler>()
    set.add(handler)
    this.handlers.set(event, set)
    return () => {
      set.delete(handler)
    }
  }

  emitTo(event: string, payload: unknown): void {
    for (const handler of [...(this.handlers.get(event) ?? [])]) handler(payload)
  }
}

vi.mock('@/platform/realtime', () => ({
  BrocaSocketClient: class extends FakeSocketClient {},
}))

const { createWebRealtime } = await import('@/platform/realtimeAdapter')

/** 传输层把一条 Message 送到适配器：socket.io 的 `message` 事件。 */
async function createWebHarness(): Promise<RealtimeContractHarness> {
  const realtime = createWebRealtime()
  await realtime.connect()
  const socket = FakeSocketClient.instances[FakeSocketClient.instances.length - 1]
  if (!socket) throw new Error('socket client was not materialised')
  return {
    realtime,
    deliver: (message: Message) => socket.emitTo('message', message),
  }
}

describe('Realtime 端口契约 — Web 适配器', () => {
  beforeEach(() => {
    FakeSocketClient.instances = []
    localStorage.clear()
    vi.clearAllMocks()
  })

  const cases = generateRealtimeContractCases(createWebHarness)

  it('generates the shared contract cases for this adapter', () => {
    expect(cases.length).toBeGreaterThanOrEqual(11)
    const names = cases.map((testCase) => testCase.name)
    expect(new Set(names).size).toBe(names.length)
  })

  for (const testCase of cases) {
    it(testCase.name, async () => {
      await testCase.run()
    })
  }
})
