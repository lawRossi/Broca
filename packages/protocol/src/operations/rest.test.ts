import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { TaskQueryParams, TasksResponse } from '../types/index.ts'
import { webViewToExtensionChannels } from './events.ts'
import { ProtocolError } from '../ports/envelope.ts'
import { restOpBindings, restOperations, restUplinkName, restUplinkNames } from './rest.ts'
import type { RestOpName, RestParams, RestResponse } from './rest.ts'

/** 仓库根由 import.meta.url 推算（评审 m-4：不再依赖 process.cwd()，任意目录可运行）。 */
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
// Phase 4.1: the Web `src/api/**` modules were removed — callers now go through
// the protocol table from the Web platform layer and the shared feature stores.
const CALL_SITE_DIRS = ['broca-web/frontend/src', 'packages/features/src/stores']

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|vue)$/.test(entry.name)) out.push(full)
    }
  }
  for (const rel of CALL_SITE_DIRS) walk(path.join(REPO_ROOT, rel))
  return out
}

describe('REST operation registry', () => {
  it('every apiClient.call op is declared in the protocol table (评审 M-3)', () => {
    // Phase 4.1: all REST endpoints are declared in the protocol table; call sites
    // may live in the Web platform layer or shared stores. Every op used must be a
    // declared RestOpName (bare request URLs are rejected by the next test).
    const usedOps = new Set<string>()
    for (const file of sourceFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/apiClient\.call\(\s*['"]([A-Za-z]\w*)['"]/g)) {
        usedOps.add(match[1])
      }
    }
    expect(usedOps.size).toBeGreaterThan(0)
    const declared = new Set(Object.keys(restOperations))
    expect([...usedOps].filter((op) => !declared.has(op))).toEqual([])
  })

  it('has typed params and inferred responses for representative ops', () => {
    expectTypeOf<RestParams<'getTasks'>>().toEqualTypeOf<TaskQueryParams>()
    expectTypeOf<RestResponse<'getTasks'>>().toEqualTypeOf<TasksResponse>()
    expectTypeOf<RestOpName>().toMatchTypeOf<string>()
    expect(restOperations.getTasks.path).toBe('/task/tasks')
    expect(restOperations.getTasks.method).toBe('GET')
  })

  it('declares webview channels only from webViewToExtensionChannels (M-1)', () => {
    // `restOperations` 用 `as const` 收窄，未声明 channel 的描述符没有该属性，故统一经 RestDescriptor 视角读取
    const channelOf = (name: RestOpName): string | undefined =>
      (restOperations[name].bindings as { readonly channel?: string }).channel
    const channelNames = new Set(
      Object.values(webViewToExtensionChannels).map((definition) => definition.bindings.channel),
    )

    // VS Code 扩展宿主不走 HTTP 的 op：由 webview 以上行 channel 请求
    const withChannel = (Object.keys(restOperations) as RestOpName[]).filter((name) => channelOf(name))
    // Phase 3 / Task 3.4：42 → 39 = 删掉 3 条 channel 绑定的扩展私有 op。
    expect(withChannel).toHaveLength(39)
    for (const name of withChannel) {
      const channel = channelOf(name)
      expect(channelNames.has(channel), `${name} 声明的 channel 不在 webViewToExtensionChannels 中: ${channel}`).toBe(
        true,
      )
    }

    // 关键映射抽查（与 chatWebView.ts 的 handler 对齐）
    expect(channelOf('getTasks')).toBe('fetchTasks')
    expect(channelOf('getSessionAgents')).toBe('fetchAgents')
    expect(channelOf('getSessionTurns')).toBe('fetchTurns')
    expect(channelOf('submit')).toBe('submitCrew')
    expect(channelOf('listConfigs')).toBe('fetchCrewConfigs')
    expect(channelOf('getLLMModels')).toBe('fetchLLMModels')

    // 纯 HTTP op 不得凭空声明 channel
    expect(channelOf('getSessions')).toBeUndefined()
    // Phase 4 / Task 4.1：`getRunnerStats` 已随 7 条零消费者 op 一起删除，抽查换成仍在用的
    // 纯 HTTP op（`getHomeDirectory`：无 channel 绑定，只有 http + passthrough）。
    expect(channelOf('getHomeDirectory')).toBeUndefined()
  })

  it('declares exactly one webview uplink mode for every REST op (R1.1)', () => {
    const modes = (Object.keys(restOperations) as RestOpName[]).map((name) => {
      const bindings = restOperations[name].bindings as {
        readonly channel?: string
        readonly passthrough?: true
        readonly httpOnly?: true
      }
      const selected = [bindings.channel, bindings.passthrough, bindings.httpOnly].filter(Boolean)
      expect(selected.length, `${name} must declare exactly one uplink mode`).toBe(1)
      return bindings.channel ? 'channel' : bindings.passthrough ? 'passthrough' : 'httpOnly'
    })
    expect(modes.filter((mode) => mode === 'channel')).toHaveLength(39)
    // Phase 4 / Task 4.1：29 → 22 = 删掉 7 条全是 passthrough 的零消费者 op。
    // 死代码清理：22 → 20 = 再删 `updateAgentStatus` / `getAgentConfigs`（后端与扩展均无
    // 对应路由，`getAgentConfigs` 的调用方 `fetchAgentConfigs` 亦无生产调用方）。
    expect(modes.filter((mode) => mode === 'passthrough')).toHaveLength(20)
    expect(modes.filter((mode) => mode === 'httpOnly')).toHaveLength(4)
    for (const name of ['login', 'getUserInfo', 'addUserInfo', 'localLogin'] as RestOpName[]) {
      expect(restUplinkName(name), `${name} is web-only`).toBeUndefined()
    }
    const uplinkOps = (Object.keys(restOperations) as RestOpName[]).filter((op) => restUplinkName(op) !== undefined)
    // 59 = 39 channel 绑定 + 20 passthrough（Phase 4 / Task 4.1 前是 68）。
    expect(uplinkOps).toHaveLength(59)
    expect([...restUplinkNames].sort()).toEqual(uplinkOps.map((op) => restUplinkName(op) as string).sort())
    // 扩展配置编辑器：VS Code webview 只有 op 名这条通道（宿主用 buildRestRequest
    // 从协议表转 HTTP）。漏登记 = 运行时 UNKNOWN_OP，而 Web 端一切正常 —— 所以单独钉死。
    for (const op of ['getExtensionConfig', 'saveExtensionConfig'] as RestOpName[]) {
      expect(restUplinkNames).toContain(op)
      expect(restOpBindings(op)).toEqual({ http: true, passthrough: true })
    }
    const channelKeys = Object.keys(webViewToExtensionChannels)
    for (const op of uplinkOps) {
      const bindings = restOpBindings(op)
      if (bindings.channel) expect(channelKeys).toContain(bindings.channel)
      else expect(restUplinkName(op)).toBe(op)
    }
  })

  it('Web / shared stores 中不存在裸请求 URL 字面量（评审 M-3：端点只在协议表声明）', () => {
    // All REST paths come from the protocol table; no `request.<method>('<literal>')`
    // or `axios.<method>('<literal>')` may appear in Web src or shared stores.
    const literals: string[] = []
    for (const file of sourceFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(
        /(?:request|axios|http)\.(get|post|put|delete|patch)(?:<[^>]*>)?\(\s*[`'"]([^`'"]+)[`'"]/g,
      )) {
        literals.push(`${path.basename(file)}: ${match[1].toUpperCase()} ${match[2]}`)
      }
    }
    expect(literals).toEqual([])
  })

  it('every descriptor has an HTTP binding and an absolute path', () => {
    for (const descriptor of Object.values(restOperations)) {
      expect(descriptor.bindings.http).toBe(true)
      expect(descriptor.path.startsWith('/')).toBe(true)
    }
  })

  it('unknown op names throw ProtocolError(UNKNOWN_OP), not TypeError (R3 整改 O-2)', async () => {
    // 运行时可能收到协议表外的 op 名（外部构造的 envelope）。此前 restOpBindings
    // 直接访问 `restOperations[op].bindings`，undefined.bindings 抛 TypeError；
    // 现在统一抛 ProtocolError('UNKNOWN_OP')，上层 catch 可按 code 归类。
    const bogus = 'definitelyNotARealOp' as RestOpName

    for (const lookup of [() => restOpBindings(bogus), () => restUplinkName(bogus)]) {
      expect(lookup).toThrow(ProtocolError)
      try {
        lookup()
      } catch (err) {
        expect((err as ProtocolError).code).toBe('UNKNOWN_OP')
        expect((err as Error).message).toContain('definitelyNotARealOp')
      }
    }
  })
})
