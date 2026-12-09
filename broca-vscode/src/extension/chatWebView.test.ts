/**
 * 聊天 webview 管理器（`chatWebView.ts`）。
 *
 * 这里锁定的是**跨端产品契约**，不是实现细节：
 *  - 面板 ↔ 会话 1:1：同一会话重复打开只能 reveal；在面板里切会话必须「新开目标面板 →
 *    关掉旧面板」，否则旧会话的 socket / 轮询 / 历史都会残留；
 *  - 离开页面超过 1 分钟再回来才自动刷新（切 VS Code 标签页、Alt+Tab 都算离开），
 *    没离开过或者离开未超时都不许刷；
 *  - 主题的唯一持久副本是 `broca.theme`，配置一变所有存活面板一起切；
 *  - 注入 webview 的 HTML 必须带 CSP，初始数据（sessionId 等）走不可执行的 JSON 脚本块，
 *    且**不得**携带 auth token（webview 只发信封，出网一律由宿主代执行）。
 *
 * `vscode` 由 vitest.config.ts 里的虚拟模块提供（面板是行为化的假对象：
 * `dispose()` 真的会触发 `onDidDispose`、`__setVisible()` 真的会触发
 * `onDidChangeViewState`），所以下面断言的都是宿主侧可观察行为。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as vscode from 'vscode'

const { ChatWebViewManager } = await import('./chatWebView.ts')
const { ApiClient } = await import('./api.ts')
const { SocketClient } = await import('./socket.ts')

type DownlinkMessage = { id: string; kind: string; name: string; payload?: Record<string, unknown> }

interface FakePanel {
  viewType: string
  title: string
  viewColumn: unknown
  visible: boolean
  disposed: boolean
  webview: { html: string; posted: DownlinkMessage[] }
  dispose(): void
  __emitMessage(message: unknown): Promise<void>
  __setVisible(visible: boolean): void
}

interface FakeHost {
  __reset(): void
  __calls: Array<[string, ...unknown[]]>
  __state: { webviewPanels: FakePanel[] }
  window: { __setWindowFocused(focused: boolean): void }
  workspace: { __fireConfigChange(section: string): void }
}

const host = vscode as unknown as FakeHost

/**
 * 一份最小的「构建产物」：`getWebviewContent` 会替换 `./assets/*` 并注入 CSP/init-data。
 * 每个入口用自己的 asset 名，测试才能断言「面板加载的是哪个 webview 入口」。
 */
const builtHtml = (asset: string) => `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>broca</title></head>
<body><div id="app"></div><script type="module" src="./assets/${asset}.js"></script></body>
</html>`

let extensionRoot = ''
let extensionUri: vscode.Uri

beforeAll(() => {
  extensionRoot = mkdtempSync(join(tmpdir(), 'broca-chatwebview-'))
  mkdirSync(join(extensionRoot, 'dist', 'webview'), { recursive: true })
  const entries: Record<string, string> = {
    'index.html': builtHtml('index'),
    'config.html': builtHtml('config'),
    'crew.html': builtHtml('crew'),
    'create.html': builtHtml('create'),
  }
  for (const [file, html] of Object.entries(entries)) {
    writeFileSync(join(extensionRoot, 'dist', 'webview', file), html)
  }
  extensionUri = vscode.Uri.file(extensionRoot)

  // `getWebviewContent()` 用 `require('fs')` 读构建产物 —— 扩展宿主里有 `require`，
  // 纯 ESM 的测试进程里没有，所以补一个等价的只读实现（读上面的临时 fixture）。
  ;(globalThis as unknown as { require: (id: string) => unknown }).require = (id: string) =>
    id === 'fs' ? nodeFs : undefined
})

afterAll(() => {
  if (extensionRoot) rmSync(extensionRoot, { recursive: true, force: true })
})

const makeConfig = (overrides: Record<string, unknown> = {}) =>
  ({
    theme: 'dark',
    // 故意用不可解析的假后端：本文件只测宿主侧行为，任何真实 HTTP 都说明测试写错了。
    serverUrl: 'http://backend.test',
    get: (key: string) => (key === 'wsUrl' ? 'ws://backend.test' : 'http://backend.test'),
    getAll: () => ({ serverUrl: 'http://backend.test' }),
    setAll: async () => {},
    ...overrides,
  }) as never

const makeContext = () =>
  ({
    extensionUri,
    globalState: { get: () => undefined, update: async () => {} },
    subscriptions: [],
  }) as unknown as vscode.ExtensionContext

const createManager = (config = makeConfig()) => {
  const auth = { token: 'token-123', reconfigure: vi.fn() }
  return new ChatWebViewManager(makeContext(), auth as never, config, undefined)
}

/** 会话标题由 `description` 决定：断言面板标题时用它区分不同会话。 */
const sessionFor = (sessionId: string, category = 'normal') => ({
  session_id: sessionId,
  description: `S ${sessionId}`,
  category,
})

const panels = () => host.__state.webviewPanels
const refreshed = (panel: FakePanel) =>
  panel.webview.posted.filter((message) => message.name === 'refreshSession').length

/** webview → host 的唯一报文格式：protocol call envelope。 */
let requestSeq = 0
const call = (name: string, params: unknown = {}) => ({
  id: `req-${++requestSeq}`,
  kind: 'call',
  name,
  params,
})

beforeEach(() => {
  host.__reset()
  vi.spyOn(ApiClient.prototype, 'getSession').mockImplementation(
    async (sessionId: string) => sessionFor(sessionId) as never,
  )
  vi.spyOn(ApiClient.prototype, 'getRunnerStatus').mockResolvedValue({ status: 'alive' } as never)
  vi.spyOn(SocketClient.prototype, 'connect').mockResolvedValue(undefined as never)
  vi.spyOn(SocketClient.prototype, 'subscribe').mockResolvedValue((async () => {}) as never)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  host.__reset()
})

describe('ChatWebViewManager — panel lifecycle', () => {
  it('opens one panel per session with CSP and non-executable init data', async () => {
    const manager = createManager()
    await manager.openChat('sess-1', 'exec-9')

    expect(panels()).toHaveLength(1)
    const panel = panels()[0]
    expect(panel.viewType).toBe('broca.chat')
    expect(panel.title).toBe('Broca: S sess-1')

    const html = panel.webview.html
    // CSP 必须存在，且相对资源路径已换成 webview URI（否则 webview 里加载不到脚本）
    expect(html).toContain("default-src 'none'")
    // KaTeX 的排版字体是 bundle 内的 woff2 资源；`default-src 'none'` 不放开 `font-src`
    // 就会把字体拦掉，公式退化成有衬线乱码。
    expect(html).toContain('font-src vscode-webview:')
    expect(html).toContain('vscode-webview://stub/')
    expect(html).not.toContain('src="./assets/')

    // sessionId 等初始数据走 application/json 脚本块，不能是可执行 JS；
    // 且**不得**携带 auth token（webview 只发信封，出网由宿主代执行）。
    const initJson = /<script type="application\/json" id="init-data">(.*?)<\/script>/.exec(html)
    expect(initJson).not.toBeNull()
    expect(JSON.parse(initJson![1])).toMatchObject({
      sessionId: 'sess-1',
      category: 'normal',
      executionId: 'exec-9',
    })
    expect(JSON.parse(initJson![1])).not.toHaveProperty('token')

    // 创建会话弹窗要用「VS Code 打开的项目路径」当工作目录默认值：webview 里拿不到
    // `vscode.workspace`，只能由宿主随 init-data 注入（假宿主的工作区是 `/ws`）。
    expect(JSON.parse(initJson![1])).toMatchObject({ workspacePath: '/ws' })

    expect(manager.hasOpenPanels()).toBe(true)
  })

  it('reveals the existing panel instead of opening a second one for the same session', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    await manager.openChat('sess-1')

    expect(panels()).toHaveLength(1)
    expect(host.__calls.some(([name]) => name === 'webview.reveal')).toBe(true)
  })

  it('reports a notification and opens nothing when the session cannot be loaded', async () => {
    vi.spyOn(ApiClient.prototype, 'getSession').mockRejectedValue(new Error('session 404'))
    const manager = createManager()

    await manager.openChat('ghost-session')

    expect(panels()).toHaveLength(0)
    expect(manager.hasOpenPanels()).toBe(false)
    const notified = host.__calls.find(([name]) => name === 'showErrorMessage')
    expect(notified?.[1]).toContain('打开聊天失败')
  })

  it('closing a session disposes its chat and crew panels but leaves others open', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    await manager.openCrewPanel('sess-1')
    await manager.openChat('sess-2')

    manager.closeSessionPanel('sess-1')

    const disposed = panels()
      .filter((panel) => panel.disposed)
      .map((panel) => panel.title)
    expect(disposed).toEqual(['Broca: S sess-1', 'Broca: 编排管理 - S sess-1'])
    expect(manager.hasOpenPanels()).toBe(true)
  })

  it('crew 面板与 chat 面板一样不注入 auth token（webview 只发信封，出网由宿主代执行）', async () => {
    const manager = createManager()
    await manager.openCrewPanel('sess-1')

    const matched = /<script type="application\/json" id="init-data">(.*?)<\/script>/.exec(panels()[0].webview.html)
    expect(matched).not.toBeNull()
    const initData = JSON.parse(matched![1]) as Record<string, unknown>
    expect(initData).toMatchObject({ sessionId: 'sess-1' })
    expect(initData).not.toHaveProperty('token')
  })

  it('drops the panel from the open-panel bookkeeping when the user closes it', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')

    panels()[0].dispose()

    expect(manager.hasOpenPanels()).toBe(false)
    expect(manager.focusMostRecentChatPanel()).toBe(false)
  })
})

describe('ChatWebViewManager — session switching', () => {
  it('opens the target session in a fresh panel and disposes the old one', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    const oldPanel = panels()[0]

    await oldPanel.__emitMessage(call('sessionChanged', { sessionId: 'sess-2' }))

    const target = panels().find((panel) => panel.title === 'Broca: S sess-2')
    expect(target).toBeDefined()
    expect(oldPanel.disposed).toBe(true)
    expect(manager.hasOpenPanels()).toBe(true)
  })

  it('删掉当前工作区最后一个会话 → 同列换成空状态面板并销毁旧面板', async () => {
    // 回归：抽屉里删掉当前会话后，以前只清 webview 本地状态，面板仍挂在已删会话的键上
    // ——「当前工作区还没有会话」的空状态页永远不出现（输入框/侧栏照旧），
    // 顶栏 🔄 还会拿着已删 id 去 openChat()。
    const manager = createManager()
    const opened: string[] = []
    manager.onSessionOpened = (sessionId: string) => opened.push(sessionId)
    await manager.openChat('sess-1', undefined, vscode.ViewColumn.Two)
    const oldPanel = panels()[0]

    await oldPanel.__emitMessage(call('sessionChanged', { sessionId: '' }))

    expect(oldPanel.disposed).toBe(true)
    const live = panels().filter((panel) => !panel.disposed && panel.viewType === 'broca.chat')
    expect(live).toHaveLength(1) // 只剩一个 tab：空面板是替换，不是并列
    const empty = live[0]
    expect(empty.title).toBe('Broca')
    expect(empty.viewColumn).toBe(vscode.ViewColumn.Two) // 同一列，不甩到别的 tab / 分屏
    // init-data.sessionId 为空 → webview 渲染空状态正文（顶栏 + 中部提示，不连 socket）
    const initJson = /<script type="application\/json" id="init-data">(.*?)<\/script>/.exec(empty.webview.html)
    expect(JSON.parse(initJson![1])).toMatchObject({ sessionId: '' })
    // 空 id 不是会话：不写进 globalState 的「上次会话」，也不去探测会话
    expect(opened).toEqual(['sess-1'])
    expect(vi.mocked(ApiClient.prototype.getSession)).toHaveBeenCalledTimes(1)
  })

  it('空串上报但面板归属未知 → 不动面板（无法安全关掉旧面板）', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    const panel = panels()[0]
    // 让宿主「不认识」这个面板：模拟归属丢失（例如 panels 已被清理）
    ;(manager as unknown as { panels: Map<string, unknown> }).panels.clear()

    await panel.__emitMessage(call('sessionChanged', { sessionId: '' }))

    expect(panel.disposed).toBe(false)
    expect(panels().filter((candidate) => !candidate.disposed)).toHaveLength(1)
  })

  it('focusMostRecentChatPanel reveals the most recently opened chat session', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    await manager.openChat('sess-2')
    await manager.openConfigPage() // 设置页不算「聊天页面」

    expect(manager.focusMostRecentChatPanel()).toBe(true)
    const reveal = host.__calls.filter(([name]) => name === 'webview.reveal').at(-1)
    expect(reveal?.[2]).toBe('Broca: S sess-2')
  })
})

describe('ChatWebViewManager — leave / return refresh', () => {
  it('refreshes only when the user comes back after more than a minute away', async () => {
    vi.useFakeTimers()
    const manager = createManager()
    await manager.openChat('sess-1')
    const panel = panels()[0]

    // 离开 30s 就回来：不刷新
    panel.__setVisible(false)
    await vi.advanceTimersByTimeAsync(30_000)
    panel.__setVisible(true)
    expect(refreshed(panel)).toBe(0)

    // 离开 61s 才回来：刷新一次
    panel.__setVisible(false)
    await vi.advanceTimersByTimeAsync(61_000)
    panel.__setVisible(true)
    expect(refreshed(panel)).toBe(1)
  })

  it('refreshes on window focus only when the user is looking at the panel', async () => {
    vi.useFakeTimers()
    const manager = createManager()
    await manager.openChat('sess-1')
    const panel = panels()[0]

    // 面板被切到后台：Alt+Tab 回 VS Code 不算「回到页面」，不刷新但保留离开记录
    panel.__setVisible(false)
    host.window.__setWindowFocused(false)
    await vi.advanceTimersByTimeAsync(120_000)
    host.window.__setWindowFocused(true)
    expect(refreshed(panel)).toBe(0)

    // 再回到该标签页时，因为离开已超时，刷新一次
    panel.__setVisible(true)
    expect(refreshed(panel)).toBe(1)
  })

  it('does not refresh when the window was never really away', async () => {
    vi.useFakeTimers()
    const manager = createManager()
    await manager.openChat('sess-1')
    const panel = panels()[0]

    host.window.__setWindowFocused(true)

    expect(refreshed(panel)).toBe(0)
  })
})

/**
 * 没有会话时的 chat 面板（`openEmptyChat()`）。
 *
 * 产品契约：点 activity bar 图标时，就算当前 workspace 一个 Broca 会话都没有，也得拿到
 * 一个**真实可用**的 chat 页面（顶栏 + 空状态正文），而不是只弹一条右下角通知。
 * 空面板用 `panels` 映射的空串键承载（`sessionId === ''`），所以既有的「主题广播 /
 * onDidDispose 清理 / 反查 / deactivate 遍历」都照常生效 —— 下面逐条锁住这些路径，
 * 任何一条漏改都会在这里变红。
 */
describe('ChatWebViewManager — no-session panel', () => {
  /** 面板 HTML 里注入的 `init-data`。 */
  const initDataOf = (panel: FakePanel) => {
    const matched = /<script type="application\/json" id="init-data">(.*?)<\/script>/.exec(panel.webview.html)
    return matched ? (JSON.parse(matched[1]) as Record<string, unknown>) : {}
  }

  /** 仍活着的 Broca chat 面板（假宿主会保留已销毁的面板，故要过滤）。 */
  const liveChatPanels = () => panels().filter((panel) => !panel.disposed && panel.viewType === 'broca.chat')

  const getSessionSpy = () => vi.mocked(ApiClient.prototype.getSession)

  it('打开一个「Broca」标题的空会话面板，init-data.sessionId 为空且不带 token', async () => {
    const manager = createManager()

    await manager.openEmptyChat()

    expect(panels()).toHaveLength(1)
    const panel = panels()[0]
    expect(panel.viewType).toBe('broca.chat')
    expect(panel.title).toBe('Broca')
    // 空页面 = 空 sessionId，且 webview 里不得有凭据副本
    expect(initDataOf(panel)).toMatchObject({ sessionId: '' })
    expect(initDataOf(panel)).not.toHaveProperty('token')
    expect(manager.hasOpenPanels()).toBe(true)
  })

  it('不去探测会话：ApiClient.getSession 一次都没被调用', async () => {
    const manager = createManager()

    await manager.openEmptyChat()

    expect(getSessionSpy()).not.toHaveBeenCalled()
  })

  it('连续两次打开只 reveal，不会多开一个面板', async () => {
    const manager = createManager()

    await manager.openEmptyChat()
    await manager.openEmptyChat()

    expect(panels()).toHaveLength(1)
    const reveals = host.__calls.filter(([name]) => name === 'webview.reveal')
    expect(reveals).toHaveLength(1)
    expect(reveals[0]?.[2]).toBe('Broca')
  })

  it('空面板上发 refreshChat：旧面板销毁、同一列重建空面板、仍不探测会话', async () => {
    const manager = createManager()
    await manager.openEmptyChat(vscode.ViewColumn.Two)
    const oldPanel = panels()[0]

    await oldPanel.__emitMessage(call('refreshChat', { draft: '不该被记住的草稿' }))

    expect(oldPanel.disposed).toBe(true)
    const fresh = panels().at(-1)!
    expect(fresh).not.toBe(oldPanel)
    // 同一列：刷新不能把用户甩到别的 tab / 分屏
    expect(fresh.viewColumn).toBe(vscode.ViewColumn.Two)
    expect(initDataOf(fresh)).toMatchObject({ sessionId: '' })
    expect(getSessionSpy()).not.toHaveBeenCalled()
  })

  it('空面板收到 sessionChanged 后在原列换成目标会话面板，且只剩一个 tab', async () => {
    const manager = createManager()
    await manager.openEmptyChat(vscode.ViewColumn.Two)
    const emptyPanel = panels()[0]

    await emptyPanel.__emitMessage(call('sessionChanged', { sessionId: 'sess-1' }))

    const target = panels().find((panel) => panel.title === 'Broca: S sess-1')
    expect(target).toBeDefined()
    // 同一列新开 + 旧（空）面板销毁：空状态页被替换，不是多开一个 tab
    expect(target!.viewColumn).toBe(vscode.ViewColumn.Two)
    expect(emptyPanel.disposed).toBe(true)
    expect(liveChatPanels()).toHaveLength(1)
  })

  it('空面板关掉后既不算「有面板开着」，也不会被聚焦', async () => {
    const manager = createManager()
    await manager.openEmptyChat()

    panels()[0].dispose()

    expect(manager.hasOpenPanels()).toBe(false)
    expect(manager.focusMostRecentChatPanel()).toBe(false)
  })

  it('空面板存在时 focusMostRecentChatPanel 会 reveal 它（再点一次图标不该毫无反应）', async () => {
    const manager = createManager()
    await manager.openEmptyChat()
    host.__calls.length = 0

    expect(manager.focusMostRecentChatPanel()).toBe(true)
    const reveal = host.__calls.filter(([name]) => name === 'webview.reveal').at(-1)
    expect(reveal?.[2]).toBe('Broca')
  })

  it('deactivate() / dispose() 遇到空会话键不抛错', async () => {
    const manager = createManager()
    await manager.openEmptyChat()

    expect(() => manager.dispose()).not.toThrow()
    // `deactivate()` 是扩展卸载时的真实入口（内部就是 manager.dispose()）
    const { deactivate } = await import('./activation.ts')
    expect(() => deactivate()).not.toThrow()
  })
})

describe('ChatWebViewManager — 顶栏「刷新页面」（refreshChat）', () => {
  /** 面板 HTML 里注入的 `init-data`（与上面 CSP 用例同一套解析方式）。 */
  const initDataOf = (panel: FakePanel) => {
    const matched = /<script type="application\/json" id="init-data">(.*?)<\/script>/.exec(panel.webview.html)
    return matched ? (JSON.parse(matched[1]) as Record<string, unknown>) : {}
  }

  /**
   * 刷新 = 销毁旧面板 + 同一列新开一个，所以草稿与 executionId 都得由宿主接住再注入，
   * 否则点一下 🔄 就丢掉没发出去的话、编排会话还会退化成整段历史。
   */
  it('同一列重建面板，并保留 executionId 与草稿', async () => {
    const manager = createManager()
    await manager.openChat('sess-1', 'exec-9', vscode.ViewColumn.Two)
    const oldPanel = panels()[0]

    await oldPanel.__emitMessage(call('refreshChat', { draft: '还没发出去的话' }))

    // 旧面板必须真的销毁（socket / 轮询在 onDidDispose 里清理）
    expect(oldPanel.disposed).toBe(true)
    const fresh = panels().at(-1)!
    expect(fresh).not.toBe(oldPanel)
    // 同一列：刷新不能把用户甩到别的 tab / 分屏
    expect(fresh.viewColumn).toBe(vscode.ViewColumn.Two)
    expect(initDataOf(fresh)).toMatchObject({
      sessionId: 'sess-1',
      // dispose 会清掉 sessionExecutionIds → executionId 必须在 dispose 前取出
      executionId: 'exec-9',
      // 草稿随上行消息交给宿主，注入新面板后由 webview 首屏回填输入框
      draft: '还没发出去的话',
    })
  })

  it('草稿是一次性的：之后正常打开同一会话不再回填', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    await panels()[0].__emitMessage(call('refreshChat', { draft: 'draft-1' }))
    expect(initDataOf(panels().at(-1)!)).toMatchObject({ draft: 'draft-1' })

    // 用户关掉面板后再从抽屉打开同一个会话：不能把上次的草稿又塞回输入框
    panels().at(-1)!.dispose()
    await manager.openChat('sess-1')
    expect(initDataOf(panels().at(-1)!)).not.toHaveProperty('draft')
  })

  it('没有草稿（或缺省 payload）时照常刷新，不注入空 draft', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    const oldPanel = panels()[0]

    await oldPanel.__emitMessage(call('refreshChat'))

    expect(oldPanel.disposed).toBe(true)
    expect(initDataOf(panels().at(-1)!)).not.toHaveProperty('draft')
  })

  /**
   * 回归：详细模式下点 🔄，重建后的页面变成「简洁」。
   *
   * 显示模式只存在 webview 的 `getState()` 快照里（per-panel），刷新 = 销毁面板 +
   * 同一列新开一个 ⇒ 快照空了，`readDisplayMode()` 只能退回默认的 'concise'。
   * 所以它必须和草稿一样随上行消息交给宿主、由宿主注入新面板的 `init-data`。
   */
  it('把当前显示模式带到重建后的面板（init-data.displayMode）', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    const oldPanel = panels()[0]

    await oldPanel.__emitMessage(call('refreshChat', { draft: '', displayMode: 'detail' }))

    expect(oldPanel.disposed).toBe(true)
    expect(initDataOf(panels().at(-1)!)).toMatchObject({ sessionId: 'sess-1', displayMode: 'detail' })
  })

  it('显示模式也是一次性的：之后正常打开同一会话不再注入', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    await panels()[0].__emitMessage(call('refreshChat', { displayMode: 'detail' }))
    expect(initDataOf(panels().at(-1)!)).toMatchObject({ displayMode: 'detail' })

    panels().at(-1)!.dispose()
    await manager.openChat('sess-1')
    expect(initDataOf(panels().at(-1)!)).not.toHaveProperty('displayMode')
  })

  it('非法 / 缺省的显示模式不注入，也不污染后续面板', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')

    await panels()[0].__emitMessage(call('refreshChat', { displayMode: 'light' }))
    expect(initDataOf(panels().at(-1)!)).not.toHaveProperty('displayMode')

    panels().at(-1)!.dispose()
    await manager.openChat('sess-1')
    expect(initDataOf(panels().at(-1)!)).not.toHaveProperty('displayMode')
  })
})

describe('ChatWebViewManager — theme', () => {
  it('broadcasts the persisted theme preference to every live panel', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    await manager.openConfigPage()

    host.workspace.__fireConfigChange('broca.theme')

    for (const panel of panels()) {
      const themed = panel.webview.posted.filter((message) => message.name === 'themeChanged')
      expect(themed).toHaveLength(1)
      expect(themed[0].payload).toMatchObject({ theme: 'dark' })
    }
  })

  it('ignores configuration changes that are not the theme', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')

    host.workspace.__fireConfigChange('broca.serverUrl')

    expect(panels()[0].webview.posted.some((message) => message.name === 'themeChanged')).toBe(false)
  })
})

describe('ChatWebViewManager — 单一报文格式', () => {
  it('宿主下联只有 protocol push envelope，不再发送 { type, payload }', async () => {
    const manager = createManager()
    await manager.openChat('sess-1')
    const panel = panels()[0]!
    panel.webview.posted.length = 0

    await panel.__emitMessage(call('stopVoiceInput'))

    expect(panel.webview.posted.some((message) => 'type' in message)).toBe(false)
    expect(panel.webview.posted.find((message) => message.name === 'voiceInputStopped')).toMatchObject({
      kind: 'event',
      name: 'voiceInputStopped',
      payload: null,
    })
  })
})

describe('ChatWebViewManager — create-session dialog', () => {
  /**
   * 回归：创建会话面板曾经是 `chatWebView.ts` 里内联的一整页 HTML/JS（自带一套表单）。
   * 现在必须加载共享 Vue 入口 `dist/webview/create.html`，否则「会话类型单选框偏大 /
   * 单模型不回填 / 不回填项目路径」这些修复在命令入口又会出现第二份漂移。
   */
  it('loads the shared Vue entry instead of inline HTML', async () => {
    const manager = createManager()

    await manager.openCreateSessionDialog()
    const panel = panels().at(-1)!
    const html = panel.webview.html

    // 构建产物的资源路径被换成 webview URI（内联 HTML 里根本没有 assets 引用）
    expect(html).toContain('vscode-webview://stub/')
    expect(html).toContain('create.js')
    expect(html).toContain("default-src 'none'")
    // 旧内联实现的标志（手写的分类卡片 / acquireVsCodeApi() 脚本）不应再出现
    expect(html).not.toContain('category-option')
    expect(html).not.toContain('acquireVsCodeApi')

    // 工作目录默认值随 init-data 注入（假宿主的工作区是 `/ws`）
    const initJson = /<script type="application\/json" id="init-data">(.*?)<\/script>/.exec(html)
    expect(initJson).not.toBeNull()
    expect(JSON.parse(initJson![1])).toEqual({ workspacePath: '/ws' })
  })

  it('reports the new session id together with its category', async () => {
    vi.spyOn(ApiClient.prototype, 'createSession').mockResolvedValue({ session_id: 'new-1' } as never)
    const onCreated = vi.fn()
    const manager = createManager()

    await manager.openCreateSessionDialog(onCreated)
    const panel = panels().at(-1)!
    await panel.__emitMessage(call('createSession', { category: 'agent-orchestration' }))

    expect(onCreated).toHaveBeenCalledWith({ sessionId: 'new-1', category: 'agent-orchestration' })
    expect(panel.disposed).toBe(true)
    expect(host.__calls.some(([name]) => name === 'showInformationMessage')).toBe(true)
    expect(manager.hasOpenPanels()).toBe(false)
  })

  it('falls back to the normal category when the webview omits it', async () => {
    vi.spyOn(ApiClient.prototype, 'createSession').mockResolvedValue({ session_id: 'new-2' } as never)
    const onCreated = vi.fn()
    const manager = createManager()

    await manager.openCreateSessionDialog(onCreated)
    await panels().at(-1)!.__emitMessage(call('createSession', {}))

    expect(onCreated).toHaveBeenCalledWith({ sessionId: 'new-2', category: 'normal' })
  })
})

/**
 * 云存储上传的 Cache-Control 契约（R2 自定义域缓存的前提）。
 * 宿主侧 handleUploadFile 走 S3 API，行为测试要真发网络请求，这里用源码断言锁定
 * PutObjectCommand 必须带 immutable Cache-Control —— 与 Web 端 upload.test.ts 的
 * 行为断言成对，任一端回归都会让两端图片预览速度再次不一致。
 */
describe('S3 upload Cache-Control', () => {
  it('sets immutable Cache-Control on PutObjectCommand so R2 caches message images', async () => {
    const { readFileSync } = await import('node:fs')
    const source: string = readFileSync(join(__dirname, 'chatWebView.ts'), 'utf-8')
    const putObject = source.slice(source.indexOf('new PutObjectCommand({'))
    expect(putObject.slice(0, putObject.indexOf('})'))).toContain("CacheControl: 'public, max-age=31536000, immutable'")
  })
})
