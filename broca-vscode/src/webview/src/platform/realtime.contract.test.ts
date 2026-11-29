/**
 * VS Code `Realtime` 适配器跑**共享契约**（`@broca/protocol/testing`）。
 *
 * 与 `broca-web/frontend/src/platform/__tests__/realtime.contract.test.ts` 是同一套
 * 用例，只是喂帧方式不同：
 *   - Web：`socket.emit('message', msg)`（事件名天然就是协议事件名）
 *   - 这里：`host.push('message', msg)`（宿主把所有 socket 消息塞进一个 downlink，
 *     语义退到 `payload.message_type` 里）
 *
 * 差异只在「字节怎么进来」，派发出去的频道集合必须一致。历史上这两端就是在这里漂移的。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '@broca/protocol'
import { generateRealtimeContractCases, type RealtimeContractHarness } from '@broca/protocol/testing'

import { createRealtime } from './realtime'
import { createFakeHost, type FakeHost } from './testHost'

/** 传输层把一条 Message 送到适配器：宿主的 `message` downlink。 */
function createVscodeHarness(): RealtimeContractHarness {
  const host: FakeHost = createFakeHost()
  const realtime = createRealtime(host.messenger)
  return {
    realtime,
    deliver: (message: Message) => host.push('message', message),
  }
}

describe('Realtime 端口契约 — VS Code 适配器', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const cases = generateRealtimeContractCases(createVscodeHarness)

  it('generates the same shared contract cases as the Web adapter', () => {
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
