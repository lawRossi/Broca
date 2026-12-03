/**
 * `platform.http` 跨端契约 — **VS Code webview 侧**（Task 1.4）。
 *
 * 用例表来自 `@broca/protocol/testing::generateHttpContractCases()`，与
 * `broca-web/frontend/src/platform/__tests__/http.contract.test.ts` 是**同一张表**。
 * 两端都绿才等于"同一组响应 → 同一份数据 / 同一个 `HttpError` 三元组"（G2）。
 *
 * 传输层用假 messenger，但它**模仿真实宿主的语义**而不是另立一套：
 * `extension/bridge.ts::handleHttpRequest` 永远以成功信封回答，载荷是
 * `HttpWireResult = {code,status,message,data}` —— 所以这里的 wire 也要先经过
 * 宿主端的同一对纯函数（`httpWireFromEnvelope` / `httpWireFromTransportFailure`），
 * 再包进 `successEnvelope`。这样变红的原因只可能是**两侧共用逻辑**出了问题。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  httpWireFromEnvelope,
  httpWireFromTransportFailure,
  type HttpWireResult,
  type ResponseEnvelope,
} from '@broca/protocol'
import { generateHttpContractCases, type HttpContractHarness, type HttpWire } from '@broca/protocol/testing'

import { createHttpPort } from './http'
import type { Messenger } from './messenger'

/** 宿主侧 `handleHttpRequest` 的 wire 组装（同一对纯函数，逐字照抄它的语义）。 */
function wireResult(wire: HttpWire): HttpWireResult {
  if (wire.kind === 'envelope') return httpWireFromEnvelope(wire.status, wire.body)
  return httpWireFromTransportFailure(wire.message)
}

/** 已经上行过多少次 `httpRequest`（非法 path 必须是 0）。 */
let transportCalls = 0

function createHarness(wire: HttpWire): HttpContractHarness {
  transportCalls = 0
  const messenger: Messenger = {
    async call(): Promise<ResponseEnvelope> {
      transportCalls += 1
      // 真宿主不会为传输层失败 reject（HTTP 语义都在 wire 里），这里保持一致。
      return { id: `res-${transportCalls}`, kind: 'call', ok: true, data: wireResult(wire) }
    },
    notify() {},
    onDownlink: () => () => {},
    onPush: () => () => {},
  }
  return {
    http: createHttpPort(messenger),
    // webview 里没有"全局错误 toast"（失败由调用方/共享层决定怎么提示）。
    hasToast: false,
    transportCalls: () => transportCalls,
    toastErrors: () => 0,
  }
}

describe('HttpPort contract → VS Code webview adapter (fake host messenger)', () => {
  beforeEach(() => {
    transportCalls = 0
  })

  const cases = generateHttpContractCases(createHarness)

  it('runs the SAME shared case table as the Web adapter (no per-end shortcuts)', () => {
    // 这张表是两端唯一的"语义一致性"证据；数量掉了说明有人在本端跳过了用例。
    expect(cases.length).toBeGreaterThanOrEqual(14)
    const names = cases.map((testCase) => testCase.name)
    expect(new Set(names).size).toBe(names.length)
    // 最脆的一环必须在表里（HTTP 200 + code 500 是后端合法响应）
    expect(names.some((name) => name.includes('HTTP 200 + code 500'))).toBe(true)
  })

  for (const testCase of cases) {
    it(testCase.name, async () => {
      await testCase.run()
    })
  }
})
