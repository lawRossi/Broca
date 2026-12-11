/**
 * 设置页绑定层（`useSettingsWorkspace`）回归测试。
 *
 * 回归背景：设置页的「4 份配置 computed + 进屏拉取 + save 的 5 分支 switch」原本由
 * 三处宿主各写一份（Web `views/Settings.vue`、VS Code `App.vue` 面板内设置屏、
 * VS Code `ConfigApp.vue` 独立设置面板），于是出现：
 *   - 面板内设置屏只在面板启动时拉过一次配置，切进去看到旧值；
 *   - 「客户端」保存三条不同路径（双写 settings+chat / 只写 chat / 只写全局偏好）；
 *   - handler 签名是 `(panel: string, …)`，新增面板少接一个分支编译器不报错。
 * 收口后这些约束由本文件钉住。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TestPlatform } from '../stores/testPlatform.ts'
import { DISPLAY_MODE_KEY, displayModeLegacyKey } from '../stores/preferences.ts'
import type { ExtensionSettingsRow } from '../extensions/state'
import { useSettingsWorkspace } from './useSettingsWorkspace.ts'
import type { SettingsWorkspaceBinding, UseSettingsWorkspaceOptions } from './useSettingsWorkspace.ts'

const EXT_CONFIG_CONTENT = '{\n  "app_id": "old"\n}'
const EXT_CONFIG_PATH = '/tmp/ext/feishu-bridge/configs.json'

const TABLE: Record<string, unknown> = {
  getGeneralConfig: { language: 'zh-CN' },
  getLLMConfig: { provider: 'openai' },
  getToolPermissionConfig: { mode: 'auto' },
  getMcpConfig: { servers: [] },
  saveGeneralConfig: { ok: true },
  saveLLMConfig: { ok: true },
  saveToolPermissionConfig: { ok: true },
  saveMcpConfig: { ok: true },
  // Task 2.3 — 扩展配置文件原文（`content` 是文件逐字节内容，不是解析后的对象）。
  getExtensionConfig: {
    id: 'feishu-bridge',
    name: '飞书桥接',
    path: EXT_CONFIG_PATH,
    content: EXT_CONFIG_CONTENT,
  },
  saveExtensionConfig: { ok: true },
}

/** 一条有配置文件的扩展行：`name` 用来验证弹窗标题取自行数据而不是 id。 */
const EXT_ROWS: readonly ExtensionSettingsRow[] = [
  {
    id: 'feishu-bridge',
    name: '飞书桥接',
    version: '0.1.0',
    loading: 'external',
    hosts: ['web', 'vscode'],
    description: '飞书消息桥接',
    enabled: true,
    error: null,
    has_backend: true,
    has_config: true,
    status: 'active',
  },
]

const READS = ['getGeneralConfig', 'getLLMConfig', 'getToolPermissionConfig', 'getMcpConfig']

function api(ctx: TestPlatform) {
  return vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
    if (!(op in TABLE)) throw new Error(`unexpected op: ${op}`)
    return TABLE[op]
  }) as never)
}

function ops(call: ReturnType<typeof api>): string[] {
  return call.mock.calls.map(([op]) => String(op))
}

let binding: SettingsWorkspaceBinding | undefined

/** 在组件上下文中运行 composable（`onMounted` / `watch` 需要实例）。 */
function mountBinding(options: UseSettingsWorkspaceOptions) {
  binding = undefined
  return mount(
    defineComponent({
      setup() {
        binding = useSettingsWorkspace(options)
        return () => h('div')
      },
    }),
  )
}

function current(): SettingsWorkspaceBinding {
  if (!binding) throw new Error('composable was not mounted')
  return binding
}

function setup() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const ctx = createTestPlatform()
  providePlatform(ctx)
  return { ctx, info: vi.spyOn(ctx.feedback, 'info'), error: vi.spyOn(ctx.feedback, 'error') }
}

describe('useSettingsWorkspace', () => {
  let ctx: TestPlatform
  let info: MockInstance
  let error: MockInstance

  beforeEach(() => {
    const env = setup()
    ctx = env.ctx
    info = env.info
    error = env.error
  })

  it('进屏拉 4 份服务端配置，并按会话重读显示模式', async () => {
    ctx.storage.set(displayModeLegacyKey('s-1'), 'detail')
    const call = api(ctx)

    mountBinding({ sessionId: () => 's-1' })
    await flushPromises()

    expect(ops(call)).toEqual(READS)
    expect(current().workspaceProps.displayMode).toBe('detail')
  })

  it('把 store 的值摊平进屏幕 props（配置缺失时给空对象兜底）', async () => {
    api(ctx)
    mountBinding({ serverUrl: () => 'http://127.0.0.1:7000', wsUrl: () => 'ws://127.0.0.1:7000' })
    await flushPromises()

    const props = current().workspaceProps
    expect(props.general).toEqual({ language: 'zh-CN' })
    expect(props.llm).toEqual({ provider: 'openai' })
    expect(props.toolPermission).toEqual({ mode: 'auto' })
    expect(props.mcp).toEqual({ servers: [] })
    expect(props.saving).toBe(false)
    expect(props.serverUrl).toBe('http://127.0.0.1:7000')
    expect(props.wsUrl).toBe('ws://127.0.0.1:7000')
  })

  it('没配连接地址时给空串（Web 不展示该字段）', async () => {
    api(ctx)
    mountBinding({})
    await flushPromises()

    expect(current().workspaceProps.serverUrl).toBe('')
    expect(current().workspaceProps.wsUrl).toBe('')
  })

  // 回归：VS Code 面板长驻，屏幕切换不重挂组件 —— 此前只在面板启动时拉过一次，
  // 在别处改过配置后切回设置屏看到的还是旧值。
  it('active 由 false 变 true 时补拉一次（长驻面板进屏刷新）', async () => {
    const call = api(ctx)
    const active = ref(false)

    mountBinding({ active: () => active.value })
    await flushPromises()
    expect(ops(call)).toEqual([])

    active.value = true
    await nextTick()
    await flushPromises()
    expect(ops(call)).toEqual(READS)

    call.mockClear()
    active.value = false
    await nextTick()
    await flushPromises()
    expect(ops(call)).toEqual([])
  })

  // Web 的登录守卫：没登录就别去拉需要鉴权的配置。
  it('canEnter 返回 false 时完全不拉取', async () => {
    const call = api(ctx)
    const canEnter = vi.fn(() => false)

    mountBinding({ canEnter })
    await flushPromises()

    expect(canEnter).toHaveBeenCalledTimes(1)
    expect(ops(call)).toEqual([])
  })

  it('refresh() 可以显式强制重拉（active 常为 false 时也能用）', async () => {
    const call = api(ctx)
    mountBinding({ active: () => false })
    await flushPromises()
    expect(ops(call)).toEqual([])

    await current().refresh()
    expect(ops(call)).toEqual(READS)
  })

  it('4 个服务端面板分别落到各自的 save op（联合类型穷尽）', async () => {
    const call = api(ctx)
    mountBinding({})
    await flushPromises()
    call.mockClear()

    current().savePanel('general', { language: 'en' })
    current().savePanel('llm', { provider: 'x' })
    current().savePanel('toolPermission', { tools: {} })
    current().savePanel('mcp', { servers: [] })
    await flushPromises()

    expect(call.mock.calls).toEqual([
      ['saveGeneralConfig', { config: { language: 'en' } }],
      ['saveLLMConfig', { config: { provider: 'x' } }],
      ['saveToolPermissionConfig', { config: { tools: {} } }],
      ['saveMcpConfig', { config: { servers: [] } }],
    ])
  })

  it('「扩展」面板不落任何 save op（它写 extensions.json，不写 configs.json）', async () => {
    const call = api(ctx)
    mountBinding({})
    await flushPromises()
    call.mockClear()

    current().savePanel('extensions', undefined)
    await flushPromises()

    // 少接这个分支时 `savers[panel]` 会直接编译失败（穷尽性检查），运行期则必须静默。
    expect(call.mock.calls).toEqual([])
  })

  it('workspaceHandlers.save 与 savePanel 等价（宿主只摊 handler 对象）', async () => {
    const call = api(ctx)
    mountBinding({})
    await flushPromises()
    call.mockClear()

    current().workspaceHandlers.save('llm', { provider: 'y' })
    await flushPromises()

    expect(call.mock.calls).toEqual([['saveLLMConfig', { config: { provider: 'y' } }]])
  })

  it('客户端面板默认路径：偏好落盘（canonical + session legacy 键）并提示成功', async () => {
    api(ctx)
    mountBinding({ sessionId: () => 's-1' })
    await flushPromises()

    current().savePanel('client', { displayMode: 'detail' })
    await flushPromises()

    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBe('detail')
    expect(ctx.storage.get(displayModeLegacyKey('s-1'))).toBe('detail')
    expect(current().workspaceProps.displayMode).toBe('detail')
    expect(info).toHaveBeenCalledWith('客户端设置已保存')
  })

  // 回归：此前 Web 双写 settings + chat 两个 store、App.vue 只写 chat、
  // ConfigApp 只写全局偏好 —— 谁来持久化、谁来重载数据三处各不相同。
  it('有 onDisplayModeChange 的宿主由它接管显示模式（本层不再重复写偏好）', async () => {
    api(ctx)
    const onDisplayModeChange = vi.fn(async () => {})

    mountBinding({ sessionId: () => 's-1', onDisplayModeChange })
    await flushPromises()
    current().savePanel('client', { displayMode: 'detail' })
    await flushPromises()

    expect(onDisplayModeChange).toHaveBeenCalledWith('detail')
    // 单一写入方：宿主（chat store）负责持久化 + 重载数据，这里不能再写一遍。
    expect(ctx.storage.get(DISPLAY_MODE_KEY)).toBeNull()
    expect(info).toHaveBeenCalledWith('客户端设置已保存')
  })

  it('平台侧偏好保存失败时用宿主文案报错，且不顺带报成功', async () => {
    api(ctx)
    const onClientPreferences = vi.fn(async () => {
      throw new Error('连接地址保存失败：EACCES')
    })

    mountBinding({ onClientPreferences })
    await flushPromises()
    // 失败必须 reject（面板的自动保存靠这个判定，见 `saveClientPreferences` 的注释）。
    // 用 `rejects` 断言而不是「调用完就不管」：后者会让测试自己制造一个
    // unhandled rejection，vitest 会把它报成整轮红灯。
    await expect(
      current().savePanel('client', { displayMode: 'concise', serverUrl: 'http://x', wsUrl: 'ws://x' }),
    ).rejects.toThrow('连接地址保存失败：EACCES')

    expect(onClientPreferences).toHaveBeenCalledWith({
      displayMode: 'concise',
      serverUrl: 'http://x',
      wsUrl: 'ws://x',
    })
    expect(error).toHaveBeenCalledWith('连接地址保存失败：EACCES')
    expect(info).not.toHaveBeenCalled()
  })

  it('非 Error 抛出时给通用文案（不让宿主留一个空提示）', async () => {
    api(ctx)
    mountBinding({
      onClientPreferences: async () => {
        throw 'nope'
      },
    })
    await flushPromises()
    // 非 Error 抛出会被包成通用文案的 Error 再向上抛（面板据此展示失败状态）。
    await expect(current().savePanel('client', { displayMode: 'concise' })).rejects.toThrow('客户端设置保存失败')

    expect(error).toHaveBeenCalledWith('客户端设置保存失败')
    expect(info).not.toHaveBeenCalled()
  })

  it('navigate 意图原样转给宿主（路由 vs 面板屏幕）', async () => {
    api(ctx)
    const onNavigate = vi.fn()
    mountBinding({ onNavigate })
    await flushPromises()

    current().workspaceHandlers.navigate({ screen: 'chat' })
    expect(onNavigate).toHaveBeenCalledWith({ screen: 'chat' })
  })

  // ── Task 2.3 扩展配置文件编辑器 ──────────────────────────────────────────────
  // 打开/读取/校验/保存全在绑定层，宿主两个文件一行都不用改（G3 / G4 的唯一接线点）。

  it('打开编辑器时拉取该扩展的配置文件', async () => {
    const call = api(ctx)
    mountBinding({ extensions: () => EXT_ROWS })
    await flushPromises()
    call.mockClear()

    current().workspaceHandlers.openExtensionConfig('feishu-bridge')
    await flushPromises()

    expect(call.mock.calls).toContainEqual(['getExtensionConfig', { extensionId: 'feishu-bridge' }])
    const editor = current().workspaceProps.extensionConfig
    expect(editor).not.toBeNull()
    expect(editor?.content).toBe(EXT_CONFIG_CONTENT)
    // 标题用列表里的 name（不是 id），路径来自响应 —— 用户要知道自己改的是哪个文件。
    expect(editor?.name).toBe('飞书桥接')
    expect(editor?.path).toBe(EXT_CONFIG_PATH)
    expect(editor?.saving).toBe(false)
    expect(editor?.error).toBeNull()
  })

  it('本地校验失败时不发请求并给出原因', async () => {
    const call = api(ctx)
    mountBinding({ extensions: () => EXT_ROWS })
    await flushPromises()
    current().workspaceHandlers.openExtensionConfig('feishu-bridge')
    await flushPromises()
    call.mockClear()

    current().workspaceHandlers.updateExtensionConfig('{"a":')
    current().workspaceHandlers.saveExtensionConfig()
    await flushPromises()

    // 关键不是「报错了」，而是「请求根本没发出去」：服务端 400 只能给一句通用话术。
    expect(ops(call)).not.toContain('saveExtensionConfig')
    const editor = current().workspaceProps.extensionConfig
    expect(editor).not.toBeNull()
    expect(editor?.error).toContain('JSON 解析失败')
  })

  it('保存成功后关闭编辑器', async () => {
    const call = api(ctx)
    mountBinding({ extensions: () => EXT_ROWS })
    await flushPromises()
    current().workspaceHandlers.openExtensionConfig('feishu-bridge')
    await flushPromises()
    call.mockClear()

    current().workspaceHandlers.saveExtensionConfig()
    await flushPromises()

    // 第三个参数 `silent: true`：失败要内联显示，不要传输层再弹一次全局 toast。
    expect(call.mock.calls).toEqual([
      ['saveExtensionConfig', { extensionId: 'feishu-bridge', content: EXT_CONFIG_CONTENT }, { silent: true }],
    ])
    expect(current().workspaceProps.extensionConfig).toBeNull()
    expect(info).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith('配置已保存')
  })

  it('保存失败不关闭编辑器也不报成功', async () => {
    const call = vi.spyOn(ctx.apiClient, 'call').mockImplementation((async (op: string) => {
      if (op === 'saveExtensionConfig') throw new Error('500 internal')
      if (!(op in TABLE)) throw new Error(`unexpected op: ${op}`)
      return TABLE[op]
    }) as never)

    mountBinding({ extensions: () => EXT_ROWS })
    await flushPromises()
    current().workspaceHandlers.openExtensionConfig('feishu-bridge')
    await flushPromises()

    current().workspaceHandlers.saveExtensionConfig()
    await flushPromises()

    expect(ops(call)).toContain('saveExtensionConfig')
    const editor = current().workspaceProps.extensionConfig
    // 弹窗不关：用户的内容还在编辑器里，改完可以直接重存。
    expect(editor).not.toBeNull()
    expect(editor?.error).toBeTruthy()
    expect(editor?.saving).toBe(false)
    expect(info).not.toHaveBeenCalled()
  })
})
