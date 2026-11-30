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
  installExternalExtension,
  uninstallExternalExtension,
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
