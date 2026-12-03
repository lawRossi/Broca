/**
 * Task 5.3 —— 外部扩展的端到端证明（G3）。
 *
 * 与 `smoke.spec.ts` 同一套手段：构建**真实生产包**（`.smoke-dist`）、`vite preview`
 * 起在自己的端口（4179）、`/api/**` 与 socket 全部由 Playwright 拦截 —— 无真实后端、
 * 无真实 `~/.broca/`。区别只有一处：这里往构建产物的 `extensions/` 目录里丢一个
 * **手写的、零构建的**外部扩展（`fixtures/hello-external`），然后观察宿主有没有把它跑起来。
 *
 * 四个用例对应 5.3 的四条验收：
 * 1. `external_extension_contributes_ui_without_rebuilding_host` —— 不重编宿主即出现 UI 且可交互；
 * 2. `removing_from_index_json_hides_ui` —— 从 `index.json` 移除即消失（且宿主自己的入口仍在）；
 * 3. `api_version_mismatch_marks_failed` —— `apiVersion: 999` 只让该扩展失败，页面其余部分不受影响；
 * 4. `activate_throw_is_isolated` —— `activate` 抛错同样只影响该扩展。
 *
 * 用例 2/3/4 会在运行中改写被服务的文件再刷新页面：`vite preview` 每次请求都读盘，
 * 文件变了 etag 就变，浏览器拿到的是新内容（不存在「缓存住旧 bundle」的假绿）。
 */
import { expect, test } from 'playwright/test'
import type { Page } from 'playwright/test'
import {
  buildSmokeBundle,
  installSmokeRoutes,
  ORIGIN,
  startSmokeServer,
  watchConsole,
  type SmokeServer,
} from '../visual/smoke.fixtures'
import {
  EXTERNAL_ID,
  installExternalExtension,
  installPanelExtension,
  uninstallExternalExtension,
  uninstallPanelExtension,
  writeIndex,
} from './external.fixtures'

const CHAT = `${ORIGIN}/chat/s-1`
const ENTRY = '[data-testid="hello-ext"]'
const SEARCH = '[data-testid="open-search"]'
const FILES = '[data-testid="open-files"]'

let server: SmokeServer | null = null

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  // 顺序不能变：构建会清空 `.smoke-dist`，fixture 必须在构建之后再装进去。
  buildSmokeBundle()
  installExternalExtension()
  server = await startSmokeServer()
})

test.afterAll(() => {
  uninstallPanelExtension()
  uninstallExternalExtension()
  server?.stop()
})

/** 打开聊天页并等到扩展加载流程跑完（`index.json` 的 fetch 已完成）。 */
async function openChat(page: Page): Promise<string[]> {
  const errors = watchConsole(page)
  // 这条用例关心的是扩展加载，不是 socket：把 websocket 通道直接拦掉（与
  // `smoke.spec.ts` 第一条用例同一手法），否则 socket.io-client 会先试 ws 再回落，
  // Chromium 把那几次失败握手记成 `console.error`，把「扩展没问题」的判断淹掉。
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await installSmokeRoutes(page)
  await page.goto(CHAT, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  return errors
}

test('external_extension_contributes_ui_without_rebuilding_host', async ({ page }) => {
  const errors = await openChat(page)

  // 宿主构建里从来没有这个名字：它只可能来自运行时注入的 `index.js`。
  const entry = page.locator(ENTRY)
  await entry.waitFor()
  await expect(entry).toHaveText('Hello')

  // 真的可交互：点一下走 `ctx.notify('info')` → 宿主的 toast。
  await entry.click()
  await expect(page.locator('.ui-toast__message')).toHaveText('hello from extension')

  // 外部扩展不该在控制台留下任何错误。
  expect(errors).toEqual([])
})

test('removing_from_index_json_hides_ui', async ({ page }) => {
  const errors = await openChat(page)
  await page.locator(ENTRY).waitFor()

  // 只改 `index.json`（bundle 与 manifest 都还在磁盘上）：发现权在宿主手里。
  writeIndex([])
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  await expect(page.locator(ENTRY)).toHaveCount(0)
  // 内置扩展不受影响：撤掉一个外部扩展不等于撤掉聊天页的入口。
  await expect(page.locator(SEARCH)).toBeVisible()
  await expect(page.locator(FILES)).toBeVisible()

  // 下一轮用例要重新看到按钮，恢复索引。
  writeIndex(['hello-external'])
  expect(errors).toEqual([])
})

test('api_version_mismatch_marks_failed', async ({ page }) => {
  // 宿主只认 `EXTENSION_API_VERSION`：注入别人契约下的 bundle 只会炸页面。
  installExternalExtension({ apiVersion: 999 })
  const errors = await openChat(page)

  await expect(page.locator(ENTRY)).toHaveCount(0)
  // 失败是**每扩展**的：核心聊天页与内置扩展照常。
  await expect(page.locator(SEARCH)).toBeVisible()
  await expect(page.locator(FILES)).toBeVisible()

  // 版本错配走 `console.warn`（一条 `[broca-extension] … host api mismatch`），
  // 绝不 `console.error`：装错了扩展不该看起来像宿主崩了。
  expect(errors).toEqual([])

  installExternalExtension()
})

test('activate_throw_is_isolated', async ({ page }) => {
  installExternalExtension({
    entry: [
      '(function () {',
      "  window.__brocaExtensionHost.register('hello-external', {",
      "    activate: function () { throw new Error('boom from hello-external') },",
      '  })',
      '})()',
      '',
    ].join('\n'),
  })
  const errors = await openChat(page)

  await expect(page.locator(ENTRY)).toHaveCount(0)
  await expect(page.locator('[data-testid="chat-workspace"]')).toBeVisible()
  await expect(page.locator(SEARCH)).toBeVisible()
  await expect(page.locator(FILES)).toBeVisible()

  // `ExtensionHost.activate()` 把异常收进该扩展的 `failed` 状态并 `console.warn` 一条，
  // 而不是冒泡成未捕获异常 —— 页面里不该出现 `pageerror`。
  expect(errors.every((line) => !line.startsWith('pageerror:'))).toBe(true)

  installExternalExtension()
})

/**
 * Phase 4 / Task 4.5 —— **G5：扩展只写差异化，形态从核心原语来**。
 *
 * 与 `smoke: extension can override panel tokens without forking core` 的分工：
 * 那条用例用 `page.addStyleTag` 注入一段等价 CSS，证明的是**浏览器继承机制**
 * （自定义属性从容器继承进 `UiPanel`）。这条用例走的是**真实加载路径**：
 * `extension.json` 声明 `style` → loader 以 `<link>` 注入 → 注入顺序（样式先于入口脚本）
 * → `activate` 里 `ctx.ui.UiPanel`（宿主交出来的同一份 `@broca/ui`）→ 宿主 `vite build`
 * 从未见过这个扩展。两者缺一，G5 都可能是"看起来对了"。
 *
 * 三条断言（缺一不可）：
 *   1. 覆盖**生效**：扩展面板 `rgb(255, 0, 0)` / `2px`，标题栏仍是默认值（只覆盖了两个 token）；
 *   2. 邻居**不受影响**：内置侧栏面板仍是 `rgb(255, 255, 255)` / `8px`；
 *   3. 覆盖**删除后恢复**：把 `style.css` 清空再刷新，回到默认值 —— 证明红底来自覆盖本身。
 */
const PANEL = '[data-testid="panel-ext"]'
const PANEL_BODY = '[data-testid="panel-ext-body"]'
const PANEL_TITLE = '[data-testid="panel-ext"] .ui-panel__title'
// 核心面板根节点用 `:has()` 从标题 testid 反推（不给核心 DOM 添新 testid）。
const CORE_SESSION_INFO = 'section.ui-panel:has([data-testid="panel-title-session-info"])'
const CORE_RUNNER_STATUS = 'section.ui-panel:has([data-testid="panel-title-runner-status"])'

async function styleOf(page: Page, selector: string, props: readonly string[]): Promise<Record<string, string>> {
  return page
    .locator(selector)
    .first()
    .evaluate((node, names) => {
      const computed = getComputedStyle(node)
      return Object.fromEntries(names.map((name) => [name, computed.getPropertyValue(name)]))
    }, props as string[])
}

test('external_extension_renders_core_UiPanel_and_overrides_panel_tokens', async ({ page }) => {
  // 装第二个 fixture（索引指向它）。它自带 `style.css`，由 loader 负责注入。
  installPanelExtension()
  const errors = await openChat(page)

  // 1. 扩展侧确实拿到了核心原语：DOM 结构就是 `UiPanel` 的，不是自己复刻的一份。
  await page.locator(PANEL_BODY).waitFor()
  await expect(page.locator(PANEL)).toHaveClass(/ui-panel/u)
  await expect(page.locator(PANEL_TITLE)).toHaveText('External Panel')
  await expect(page.locator(PANEL_BODY)).toHaveText('rendered by an external extension')

  // 覆盖前先量一次"默认值"，避免把"本来就是红的"当成覆盖成功。
  expect(await styleOf(page, CORE_SESSION_INFO, ['background-color', 'border-radius'])).toEqual({
    'background-color': 'rgb(255, 255, 255)',
    'border-radius': '8px',
  })
  // 2. 覆盖生效（值来自 loader 注入的 `style.css`，不是用例手写的样式）。
  expect(await styleOf(page, PANEL, ['background-color', 'border-radius'])).toEqual({
    'background-color': 'rgb(255, 0, 0)',
    'border-radius': '2px',
  })
  // 只覆盖了两个 token：标题栏底色/文字色仍是面板默认形态（差异化，不是换了一套皮）。
  expect(await styleOf(page, PANEL_TITLE, ['background-color', 'color'])).toEqual({
    'background-color': 'rgb(245, 247, 250)',
    color: 'rgb(48, 49, 51)',
  })
  // 3. 邻居不受影响：内置面板仍是默认值（覆盖没有泄漏成全局）。
  expect(await styleOf(page, CORE_RUNNER_STATUS, ['background-color', 'border-radius'])).toEqual({
    'background-color': 'rgb(255, 255, 255)',
    'border-radius': '8px',
  })

  // 4. 删除覆盖（`style.css` 清空）→ 刷新 → 恢复默认：证明红底就是那段覆盖带来的。
  installPanelExtension({ style: '' })
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator(PANEL_BODY).waitFor()
  expect(await styleOf(page, PANEL, ['background-color', 'border-radius'])).toEqual({
    'background-color': 'rgb(255, 255, 255)',
    'border-radius': '8px',
  })

  // 面板是核心原语渲染的，所以它天然遵守契约：与内置面板逐字段相等（形态只有一份）。
  const contract = ['background-color', 'border-radius', 'overflow']
  expect(await styleOf(page, PANEL, contract)).toEqual(await styleOf(page, CORE_SESSION_INFO, contract))

  expect(errors, 'external panel flow: console errors').toEqual([])

  // 磁盘状态还原：删掉 panel 目录，索引回到只剩 `hello-external`（afterAll 再统一清空）。
  uninstallPanelExtension()
  writeIndex([EXTERNAL_ID])
})
