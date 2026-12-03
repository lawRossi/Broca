/**
 * 真实往返（Task 1.4）：webview 适配器 → 宿主 `handleHttpRequest` → 宿主 axios。
 *
 * 两层 fake 之外**全是生产代码**：
 *   · webview 侧：`./http.ts::createHttpPort`
 *   · 信封链路：真实 `ChannelBridge`（解析 channel + 序列化错误）
 *   · 宿主侧：真实 `createHostCallHandler`（Task 1.3 的 `httpRequest` 拦截）
 *              + 真实 `ApiClient`（Bearer 拦截器、`rawEnvelope` 开关、baseURL `${serverUrl}/api`）
 * 只有最外层的 axios adapter 是假的 —— 它记录宿主**实际会发出去**的那条请求。
 *
 * 这一层的价值：`http.contract.test.ts` 证明"wire 语义两端一致"，但它把 host 的组装
 * 折叠成了一个纯函数。这里补上被折叠的那半段：`method/url/params/data` 到底有没有被
 * 拼对，以及宿主信封能不能原样回到 webview 并被 `readHttpWireResult` 解出来。
 */
import { describe, expect, it } from 'vitest'
import type { AxiosInstance, InternalAxiosRequestConfig } from 'axios'
import type { Envelope, ResponseEnvelope } from '@broca/protocol'

import { ChannelBridge, createHostCallHandler, HTTP_REQUEST_CHANNEL } from '../../../extension/bridge.ts'
import { ApiClient } from '../../../extension/api.ts'
import type { ConfigManager } from '../../../extension/config.ts'
import { createHttpPort } from './http'
import type { Messenger } from './messenger'

interface HostStack {
  /** webview 侧的端口（被测对象）。 */
  readonly http: ReturnType<typeof createHttpPort>
  /** 宿主 axios 真正收到的配置（每次调用前清空）。 */
  readonly requests: InternalAxiosRequestConfig[]
  readonly getUri: (index: number) => string
}

/**
 * 把两端接起来：messenger.call → 真实 ChannelBridge → 真实 host handler → 真实 ApiClient。
 *
 * `envelopeBody` 决定宿主 axios 怎么回答（模拟后端），所以这里既能测成功路径也能测
 * "HTTP 200 + code 500" 这类信封语义。
 */
function createRoundtripHost(envelopeBody: unknown, status = 200): HostStack {
  const requests: InternalAxiosRequestConfig[] = []
  const api = new ApiClient(
    // config.ts 只用到 `serverUrl`；baseURL 就是 `${serverUrl}/api`（往返里也要断言它）。
    { serverUrl: 'http://broca.test' } as unknown as ConfigManager,
    () => 'round-trip-token',
  )
  api.client.defaults.adapter = (async (config: InternalAxiosRequestConfig) => {
    requests.push(config)
    return { data: envelopeBody, status, statusText: 'OK', headers: {}, config }
  }) as NonNullable<AxiosInstance['defaults']['adapter']>

  const callHandler = createHostCallHandler({ api })
  const messenger: Messenger = {
    async call(name, params): Promise<ResponseEnvelope> {
      const posted: Envelope[] = []
      const bridge = new ChannelBridge({ post: (envelope) => posted.push(envelope), callHandler })
      await bridge.handleIncoming({ id: 'req-roundtrip', kind: 'call', name, params })
      const response = posted[0] as ResponseEnvelope | undefined
      if (!response) throw new Error(`${name}: host produced no response envelope`)
      return response
    },
    notify() {},
    onDownlink: () => () => {},
    onPush: () => () => {},
  }

  return {
    http: createHttpPort(messenger),
    requests,
    // `getUri` 就是 axios 自己的"最终 URL"计算（baseURL + params 序列化），
    // 比手写字符串拼接更可信：它和真实请求走同一段代码。
    getUri: (index) => {
      const config = requests[index]
      if (!config) throw new Error(`no recorded request at ${index}`)
      return api.client.getUri(config)
    },
  }
}

describe('webview platform.http → 真实宿主 httpRequest 通道（往返）', () => {
  it('edit_file_query_is_encoded: PUT /files/edit + query{path} + 原样 body 一路对齐', async () => {
    const body = { workspace: '/ws', filename: 'a b.txt', content: 'name: y' }
    const host = createRoundtripHost({ code: 200, msg: '', data: { path: '/a b.txt', size: 3 } })

    // 扩展作者写的一行（`?path=` 曾内嵌在 REST op 的 path 里，现在走 query 字段）
    await expect(host.http.put('/files/edit', body, { query: { path: '/a b.txt' } })).resolves.toEqual({
      path: '/a b.txt',
      size: 3,
    })

    expect(host.requests).toHaveLength(1)
    const config = host.requests[0]!
    // ① 动词：宿主拿到的就是 PUT（不是被通道名或默认 GET 覆盖）
    expect(String(config.method).toUpperCase()).toBe('PUT')
    // ② 路径：相对宿主 `/api`，扩展写什么就是什么（没有前缀重写）
    expect(config.url).toBe('/files/edit')
    // ③ query 由**宿主**拼进 URL（webview 只上行结构化 query，不拼字符串）
    expect(config.params).toEqual({ path: '/a b.txt' })
    // axios 默认的 params 序列化沿用 form-urlencoded（空格 → `+`，即
    // `?path=%2Fa+b.txt`），与 `?path=%2Fa%20b.txt` 等价：`application/x-www-form-urlencoded`
    // 语义下 `+` 就是空格，服务端（Starlette/`parse_qsl`）解回同一个值。所以这里断言的
    // 是**可还原**（query 值没有被任何一端改写），而不是把这处序列化细节当契约。
    expect(host.getUri(0)).toBe('http://broca.test/api/files/edit?path=%2Fa+b.txt')
    expect(new URL(host.getUri(0)).searchParams.get('path')).toBe('/a b.txt')
    // ④ body 原样（axios 的 JSON 序列化之外没有任何改写）
    expect(JSON.parse(String(config.data))).toEqual(body)
    // ⑤ 宿主必须要求"原样信封"，否则 axios 拦截器会把 code/msg 吞掉
    expect((config as { rawEnvelope?: boolean }).rawEnvelope).toBe(true)
    // ⑥ Bearer 只在宿主侧注入，webview 从头到尾没有 token
    expect(String(config.headers?.Authorization)).toBe('Bearer round-trip-token')
  })

  it('get 走同一通道：GET /session/s1/stats 带上 query', async () => {
    const host = createRoundtripHost({ code: 200, msg: 'ok', data: { tool_call_errors: 4 } })

    await expect(host.http.get('/session/s1/stats', { query: { since: 1700000000 } })).resolves.toEqual({
      tool_call_errors: 4,
    })
    expect(String(host.requests[0]!.method).toUpperCase()).toBe('GET')
    expect(host.getUri(0)).toBe('http://broca.test/api/session/s1/stats?since=1700000000')
  })

  it('宿主信封的业务码穿过整条链路回到 webview（HTTP 200 + code 500 仍是失败）', async () => {
    const host = createRoundtripHost({ code: 500, msg: 'boom', data: null })

    await expect(host.http.get('/session/s1/stats')).rejects.toMatchObject({
      name: 'HttpError',
      code: 500,
      status: 200,
      message: 'boom',
    })
    // 请求确实发出去了（失败发生在信封语义层，不是被本地拦截）
    expect(host.requests).toHaveLength(1)
  })

  it('宿主传输层失败（无 response）→ webview 拿到 HttpError(0, 0)', async () => {
    const api = new ApiClient({ serverUrl: 'http://broca.test' } as unknown as ConfigManager, () => null)
    api.client.defaults.adapter = (async () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    }) as NonNullable<AxiosInstance['defaults']['adapter']>
    const callHandler = createHostCallHandler({ api })
    const messenger: Messenger = {
      async call(name, params) {
        const posted: Envelope[] = []
        const bridge = new ChannelBridge({ post: (envelope) => posted.push(envelope), callHandler })
        await bridge.handleIncoming({ id: 'req-net', kind: 'call', name, params })
        return posted[0] as ResponseEnvelope
      },
      notify() {},
      onDownlink: () => () => {},
      onPush: () => () => {},
    }

    await expect(createHttpPort(messenger).get('/session/s1/stats')).rejects.toMatchObject({
      name: 'HttpError',
      code: 0,
      status: 0,
      message: 'connect ECONNREFUSED',
    })
  })

  it('非法 path 在两端都不落地：宿主 axios 一次都没被调用', async () => {
    const host = createRoundtripHost({ code: 200, msg: '', data: null })
    await expect(host.http.get('https://evil.example/x')).rejects.toMatchObject({ code: 400, status: 0 })
    expect(host.requests).toHaveLength(0)
  })

  it('通道名与宿主常量一致（协议表是唯一来源）', () => {
    expect(HTTP_REQUEST_CHANNEL).toBe('httpRequest')
  })
})
