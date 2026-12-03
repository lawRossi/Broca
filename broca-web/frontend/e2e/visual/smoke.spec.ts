/**
 * R3.3 — **real-page** smoke suite (Phase 5 review Critical#1, Phase 4 Critical#7).
 *
 * Every previous "visual" number came from `harness.html`, a synthetic offline
 * fixture: it could not catch a broken session drawer, a missing search entry or
 * an unwired capability flag. This spec boots the *production bundle of
 * `broca-web/frontend`* on its own port (4179), answers `/api/**` with protocol
 * envelopes and mocks the socket handshake, then asserts what a user would see:
 *
 *   * no `console.error` / `pageerror` on any page,
 *   * no error toast (`feedback.error` surfaces as `.ui-toast--error`),
 *   * no horizontal overflow at 375 / 768 / 1440 px,
 *   * the first-frame theme attribute is on `<html>` **before** the app renders,
 *   * the interactions the matrix claims work (drawer, create/delete session,
 *     message search, capability-gated entries, Task/Job rows),
 *   * element-level computed styles (Phase 5 Minor#2) and a reproducible
 *     post-upgrade vitals sample (perf re-scoping).
 *
 * Evidence: deterministic samples go to `docs/visual-baseline/smoke/web-pages.json`
 * (in-repo, reproducible — no more `/tmp`-only logs); anything carrying wall-clock
 * timings goes to gitignored `test-results/visual-artifacts/` so the blocking gate
 * never dirties the working tree.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'playwright/test'
import type { Page } from 'playwright/test'
import {
  buildSmokeBundle, installSmokeRoutes, mockSocketConnect, ORIGIN, SMOKE_PAGES, startSmokeServer,
  SMALL_PNG, TINY_PNG, watchConsole, type SmokeServer,
} from './smoke.fixtures'

const evidenceDir = fileURLToPath(new URL('../../../../docs/visual-baseline/smoke/', import.meta.url))
/**
 * Volatile outputs (wall-clock timings, per-run vitals) go to gitignored
 * `test-results/`, never into the tracked evidence folder: a gate that rewrites
 * committed files on every run makes the working tree dirty for no signal. The
 * frozen `docs/visual-baseline/{smoke,perf}/*` files remain as the archived R3.3
 * snapshots they were.
 */
const artifactDir = fileURLToPath(new URL('../../../../test-results/visual-artifacts/smoke/', import.meta.url))
const perfArtifactDir = fileURLToPath(new URL('../../../../test-results/visual-artifacts/perf/', import.meta.url))
const WIDTHS = [
  { width: 375, height: 812, label: 'mobile' },
  { width: 768, height: 1024, label: 'tablet' },
  { width: 1440, height: 900, label: 'desktop' },
] as const

/**
 * Overflow tolerance per page. R3.3 carried `{ settings: 24 }` because the shared
 * `UiTabs` strip was `nowrap` and pushed `/settings` to scrollWidth 399 at 375px.
 * R3.5 fixed `UiTabs` (scroll container) and the real page now measures 375/375,
 * so the tolerance is gone: *any* horizontal overflow fails the gate.
 */
const OVERFLOW_TOLERANCE: Record<string, number> = {}

interface PageSample {
  readonly page: string
  readonly path: string
  readonly viewport: string
  readonly matrix: readonly string[]
  readonly finalUrl: string
  readonly theme: string | null
  readonly dataBrocaUi: boolean
  readonly scrollWidth: number
  readonly clientWidth: number
  readonly overflow: number
  readonly errors: readonly string[]
  readonly apiCalls: readonly string[]
}

const samples: PageSample[] = []
const interactions: Record<string, unknown>[] = []
let server: SmokeServer | null = null

async function openPage(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height })
}

test.describe.configure({ mode: 'serial' })

// The suite drives its own viewport matrix (375/768/1440) inside one browser context,
// so it only has to run once: the mobile/tablet projects skip it *and* the hooks bail
// out early, so the build + preview server are created exactly once.
const SMOKE_PROJECT = 'desktop'
const onlyDesktop = (testInfo: { project: { name: string } }): boolean => testInfo.project.name !== SMOKE_PROJECT

test.beforeEach(({}, testInfo) => {
  test.skip(onlyDesktop(testInfo), `real-page smoke runs in the ${SMOKE_PROJECT} project only`)
})

test.beforeAll(async ({}, testInfo) => {
  if (onlyDesktop(testInfo)) return
  // Always rebuild: the suite must test the current sources, not a stale bundle.
  buildSmokeBundle()
  server = await startSmokeServer()
})

test.afterAll(async ({}, testInfo) => {
  if (onlyDesktop(testInfo)) return
  if (testInfo.project.name !== 'desktop') return
  mkdirSync(evidenceDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  writeFileSync(
    `${evidenceDir}web-pages.json`,
    JSON.stringify({ generatedBy: 'playwright real-page smoke (production bundle, mocked backend)', samples }, null, 2),
  )
  writeFileSync(
    `${artifactDir}web-interactions.json`,
    JSON.stringify({ generatedBy: 'playwright real-page smoke (production bundle, mocked backend)', interactions }, null, 2),
  )
  const withErrors = samples.filter((sample) => sample.errors.length > 0).length
  const overflowing = samples.filter((sample) => sample.overflow > (OVERFLOW_TOLERANCE[sample.page] ?? 0))
  writeFileSync(
    `${artifactDir}web-summary.md`,
    [
      '# 真实页面 smoke 报告（自动生成，R3.3）',
      '',
      `对象：\`broca-web/frontend\` 生产构建（\`.smoke-dist\`），Chromium，后端 /api 与 socket 全部拦截（无真实后端、无真实端口）。`,
      `覆盖：${SMOKE_PAGES.length} 页面 × 3 视口 = ${samples.length} 次加载。`,
      '',
      `- console.error / pageerror：**${withErrors}** 条加载有问题（目标 0）。`,
      `- 横向溢出（scrollWidth > clientWidth）：**${overflowing.length}** 条超容差（明细见下表）。`,
      '',
      '| 页面 | 路径 | 视口 | 矩阵行 | theme | scroll/client | overflow | console errors |',
      '|---|---|---|---|---|---|---:|---:|',
      ...samples.map((sample) =>
        `| ${sample.page} | \`${sample.path}\` | ${sample.viewport} | ${sample.matrix.join(' ')} | ${sample.theme ?? '—'} | `
        + `${sample.scrollWidth}/${sample.clientWidth} | ${sample.overflow} | ${sample.errors.length} |`),
      '',
      '## 历史缺陷（R3.5 已修复，回归由本 spec 的断言守住）',
      '',
      '- **D4** `/settings` 375px 横向溢出：共享 `UiTabs` 标签条原为 `flex-wrap: nowrap` 且无滚动容器（`scrollWidth 399 / 375`）。',
      '  R3.5 把标签条改成横向滚动容器（`overflow-x: auto` + 隐藏滚动条 + 按钮 `flex: 0 0 auto`），实测 `375/375`；容差已从 24px 收紧为 **0**。',
      '- **D6** Web Task/Job 详情不可达：`views/{Tasks,Jobs}.vue` 原只挂列表屏，`openTask()` 只改 query，`task-detail-screen` 计数为 0。',
      '  R3.5 改为「query 即真相」：`?task_id=` / `?job_id=` 存在时挂载共享 `TaskDetailScreen` / `JobDetailScreen`（含深链），本 spec 断言面板数 ≥ 1 且详情请求恰好 1 次。',
      '- **D10** Web 壳层未 token 化：`styles/index.css` 原用 `--color-gray-*` 调色板，深色主题下 `body` 背景仍是 `rgb(248, 250, 252)`。',
      '  R3.5 把 `body` 与标题改用 `--broca-color-bg` / `--broca-color-fg`，本 spec 断言深色下壳层背景为 `rgb(15, 23, 42)`、前景为 `rgb(226, 232, 240)`。',
      '',
      '## 交互断言',
      '',
      ...interactions.map((entry) => `- \`${String(entry.name)}\` → ${JSON.stringify(entry.result)}`),
      '',
    ].join('\n'),
  )
  server?.stop()
})

test('smoke: every real page boots without console errors or horizontal overflow', async ({ page }) => {
  expect(server, 'smoke server must be up').not.toBeNull()
  for (const viewport of WIDTHS) {
    for (const entry of SMOKE_PAGES) {
      await openPage(page, viewport.width, viewport.height)
      const errors = watchConsole(page)
      const log = await installSmokeRoutes(page)
      await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
      await page.goto(`${ORIGIN}${entry.path}`, { waitUntil: 'networkidle' })
      await page.locator(entry.ready).first().waitFor({ state: 'visible' })
      // Let onMounted fetches settle so their rejections would surface here.
      await page.waitForTimeout(150)

      const measured = await page.evaluate(() => ({
        finalUrl: `${location.pathname}${location.search}`,
        theme: document.documentElement.getAttribute('data-broca-theme'),
        dataBrocaUi: document.documentElement.hasAttribute('data-broca-ui'),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        errorToasts: document.querySelectorAll('.ui-toast--error').length,
      }))
      const sample: PageSample = {
        page: entry.name,
        path: entry.path,
        viewport: viewport.label,
        matrix: entry.matrix,
        finalUrl: measured.finalUrl,
        theme: measured.theme,
        dataBrocaUi: measured.dataBrocaUi,
        scrollWidth: measured.scrollWidth,
        clientWidth: measured.clientWidth,
        overflow: measured.scrollWidth - measured.clientWidth,
        errors,
        apiCalls: log.calls,
      }
      samples.push(sample)

      expect(errors, `${entry.name}@${viewport.label}: console/page errors`).toEqual([])
      // feedback.error() renders as an assertive toast — treat it as a failure too.
      expect(measured.errorToasts, `${entry.name}@${viewport.label}: error toasts`).toBe(0)
      expect(measured.theme, `${entry.name}@${viewport.label}: first-frame theme attribute`).toMatch(/^(light|dark)$/u)
      expect(measured.dataBrocaUi, `${entry.name}@${viewport.label}: shared UI root attribute`).toBe(true)
      expect(
        sample.overflow,
        `${entry.name}@${viewport.label}: horizontal overflow (${sample.scrollWidth} > ${sample.clientWidth})`,
      ).toBeLessThanOrEqual(OVERFLOW_TOLERANCE[entry.name] ?? 0)
      // Isolation: the real app must not reach a backend/socket port.
      const foreign = log.calls.filter((call) => /:(?:9001|6666)\//u.test(call))
      expect(foreign, `${entry.name}@${viewport.label}: calls to a backend port`).toEqual([])
    }
  }
})

test('smoke: persisted dark theme is applied before the app renders (I14)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    try { window.localStorage.setItem('broca_theme', 'dark') } catch { /* storage unavailable */ }
    const state: { attrSetAt: string | null; firstChildAt: { theme: string | null; count: number } | null } = {
      attrSetAt: null,
      firstChildAt: null,
    }
    ;(window as unknown as { __smokeFirstFrame?: typeof state }).__smokeFirstFrame = state
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes' && state.attrSetAt === null) {
          state.attrSetAt = document.documentElement.getAttribute('data-broca-theme')
        }
        if (record.type === 'childList' && state.firstChildAt === null) {
          const app = document.getElementById('app')
          if (app && app.childElementCount > 0) {
            state.firstChildAt = { theme: document.documentElement.getAttribute('data-broca-theme'), count: app.childElementCount }
          }
        }
      }
    })
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-broca-theme'], childList: true })
  })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  const evidence = await page.evaluate(() => {
    const state = (window as unknown as {
      __smokeFirstFrame?: { attrSetAt: string | null; firstChildAt: { theme: string | null; count: number } | null }
    }).__smokeFirstFrame
    const computed = getComputedStyle(document.documentElement)
    return {
      state,
      theme: document.documentElement.getAttribute('data-broca-theme'),
      tokens: {
        bg: computed.getPropertyValue('--broca-color-bg').trim(),
        fg: computed.getPropertyValue('--broca-color-fg').trim(),
      },
    }
  })
  interactions.push({ name: 'first-frame-theme', result: evidence })

  expect(evidence.state?.attrSetAt, 'theme attribute written by main.ts').toBe('dark')
  // Ordering proof: the attribute mutation record precedes the first rendered child.
  expect(evidence.state?.firstChildAt?.theme, 'theme already applied when the app first rendered').toBe('dark')
  expect(evidence.theme).toBe('dark')
  // CSS actually switched (not just the attribute): dark tokens from packages/ui themes/dark.css.
  expect(evidence.tokens.bg).toBe('#0f172a')
  expect(evidence.tokens.fg).toBe('#e2e8f0')
  expect(errors, 'first-frame page: console errors').toEqual([])
})

test('smoke: default session landing + session drawer, create and delete work end-to-end (I02/I03)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors = watchConsole(page)
  const log = await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })

  // I02 — `/` 不再打开抽屉：没有「上次会话」记录时自动进入列表第一个会话。
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/chat/s-1')

  // 抽屉仍可从聊天页头部打开（会话管理入口没有丢）。
  await page.locator('[data-testid="open-session-drawer"]').click()
  await page.locator('[data-testid="session-drawer-panel"]').waitFor()
  const rows = page.locator('[data-testid="session-open"]')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Smoke session')

  // I03 — create opens the shared dialog (list+drawer architecture) and only the
  // submit button goes through the real API.
  await page.locator('[data-testid="session-create"]').click()
  const createDialog = page.locator('[data-testid="create-session-dialog"]')
  await expect(createDialog).toBeVisible()
  expect(log.calls.filter((call) => call.startsWith('POST /api/session/sessions'))).toHaveLength(0)
  await createDialog.locator('[data-testid="create-session-description"] input').fill('Smoke created')
  await createDialog.locator('[data-testid="create-session-submit"]').click()
  await expect.poll(() => log.calls.filter((call) => call.startsWith('POST /api/session/sessions')).length)
    .toBe(1)

  // I03 — delete goes through the real API (回到聊天页 → 打开抽屉 → 删除)。
  await page.goto(`${ORIGIN}/chat`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  await page.locator('[data-testid="open-session-drawer"]').click()
  await page.locator('[data-testid="session-remove"]').first().click()
  // 删除是不可恢复操作：Phase 1 起走共享确认框（`UiConfirmHost`），确认后才发 DELETE。
  // 这条断言曾经因为「点了就删」而漏掉了确认步骤 —— 真实页面上它会一直等不到请求。
  const confirm = page.locator('.ui-confirm')
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('Smoke session')
  await page.locator('.ui-confirm__accept').click()
  await expect.poll(() => log.calls.filter((call) => call.includes('DELETE /api/session/')).length).toBe(1)

  // I02 — 旧书签 /sessions 同样落到会话页，绝不会是空白页。
  await page.goto(`${ORIGIN}/sessions`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/chat/s-1')

  interactions.push({ name: 'sessions', result: { calls: log.calls.filter((call) => call.includes('/session')) } })
  expect(errors, 'sessions flow: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

test('smoke: message search is reachable and issues the search op (I09)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  const log = await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  // The entry lives in the shared ChatInfoSidebar #actions slot — it did not exist before R3.1.
  await page.locator('[data-testid="open-search"]').click()
  const dialog = page.locator('[data-testid="chat-search-dialog"]')
  await expect(dialog).toBeVisible()
  await page.locator('[data-testid="search-keyword"] input').fill('hello')
  // 无独立提交按钮：输入后 300ms 防抖自动检索（ChatSearchDialog.scheduleSearch）。
  await expect.poll(() => log.calls.filter((call) => call.includes('/messages/search')).length).toBeGreaterThan(0)
  await expect(page.locator('[data-testid="search-empty"]')).toBeVisible()

  interactions.push({ name: 'message-search', result: { calls: log.calls.filter((call) => call.includes('search')) } })
  expect(errors, 'search flow: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

/**
 * 回归：右侧栏三张卡片（Session Info / Runner Status / Message Statistics）的**卡片头
 * 高度必须一致**。
 *
 * 「Runner Status」标题里带一个刷新按钮，而 Web 端 `web-base.css` 的
 * `:where([data-broca-ui]) button { min-height: var(--broca-touch-min) }` 会给每个
 * button 兜底 32/44px 的触控下限 —— 于是那一行被撑到 49px，另外两张只有文字的卡片头
 * 是 35px（截图里一眼能看出高低不齐）。jsdom 不算级联，只有真实浏览器能测出来。
 *
 * 锚点是 `data-testid="panel-title-*"` 而不是类名：第三张卡片（Message Statistics）已
 * 整体迁进扩展 `@broca/ext-message-stats`，类名随之变成 `.broca-msg-stats__title` ——
 * 按类名前缀取，迁移一次这条断言就只剩两张卡片、还会「通过」（`[35, 35]` 同高），
 * 于是 `describe.serial` 之后的 30+ 条一起 skip。testid 是迁移不该动的东西。
 */
test('smoke: chat info sidebar cards keep one header height (I04)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-info-sidebar"]').waitFor()

  // 第三张卡片（Message Statistics）住在扩展 `@broca/ext-message-stats` 里：**先证明它
  // 真的渲染了**，再谈高度。只断言「标题命中 3 个」区分不出「卡片丢了」和「类名变了」，
  // 上一轮正是这样半失效的（选择器盯着 `.broca-chat-info__panel-title`，卡片换了类名）。
  await expect(page.locator('[data-testid="message-stats-card"]')).toBeVisible()
  // 数字也从 fixture 一路断到底：`SessionStats` 形状错了卡片不会崩，只会静默全 0。
  await expect(page.locator('[data-testid="stat-user-messages"]')).toHaveText('3')
  await expect(page.locator('[data-testid="stat-assistant-messages"]')).toHaveText('4')
  await expect(page.locator('[data-testid="stat-tool-calls"]')).toHaveText('5')
  await expect(page.locator('[data-testid="stat-tool-errors"]')).toHaveText('1')

  const headers = await page.evaluate(() =>
    // 按**稳定 testid** 取三张卡片头，不依赖类名前缀：`.broca-chat-info__panel-title` /
    // `.broca-msg-stats__title` 都是「下一次抽取就会改」的东西。
    [...document.querySelectorAll('[data-testid="chat-info-sidebar"] [data-testid^="panel-title-"]')].map((node) => ({
      label: (node.textContent ?? '').trim(),
      testId: node.getAttribute('data-testid') ?? '',
      height: Math.round(node.getBoundingClientRect().height),
    })),
  )
  // 三张卡片都在，否则「高度一致」是空断言。
  expect(headers.map((header) => header.height)).toHaveLength(3)
  // 逐一点名：漏掉任意一张（含扩展那张）都会在这里红，而不是静默变成「两张也同高」。
  expect(headers.map((header) => header.testId)).toEqual([
    'panel-title-session-info',
    'panel-title-runner-status',
    'panel-title-message-stats',
  ])
  expect(new Set(headers.map((header) => header.height)).size, `header heights differ: ${JSON.stringify(headers)}`).toBe(1)

  expect(errors, 'sidebar header flow: console errors').toEqual([])
})

test('smoke: capability-gated entries follow the Web declaration (I15/I16)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  // Web declares nativeFilePicker = false → the native folder picker is replaced by its
  // fallback. Attachment (chat input) is gated on the *adapter*, not on the capability:
  // Web injects an `attachmentAdapter` over `hostBridge.uploadFile`, so the paperclip
  // renders (`attach-file-button`) instead of a hidden placeholder. Voice is the other
  // documented exception: the Web ships a WebSocket ASR bridge (`hostBridge.asr`), so the
  // mic button renders exactly like main
  // (`ChatInput.voiceVisible = capabilities.nativeAudio || Boolean(asr)`) and must not be
  // replaced by `voice-hidden`.
  await expect(page.locator('[data-testid="attach-file-button"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="voice-button"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="voice-hidden"]')).toHaveCount(0)

  await page.goto(`${ORIGIN}/files`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="files-screen"]').waitFor()
  await expect(page.locator('[data-testid="file-picker-hidden"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="file-picker"]')).toHaveCount(0)

  // `voice: 'websocket-asr'` — visible via the Web ASR bridge, not via `nativeAudio`.
  interactions.push({ name: 'capabilities-web', result: { attach: 'upload-adapter', voice: 'websocket-asr', filePicker: 'hidden' } })
  expect(errors, 'capability pages: console errors').toEqual([])
})

/**
 * I15/I16 — 语音与附件在真实页面里必须真的动起来。
 *
 * 回归背景：`hostBridge.asr.start()` 曾经只连 ASR WebSocket、不启动麦克风采集，
 * 共享 `ChatInput` 又只认 `asrEvent` 这个信封名（宿主转发的是 `partial`/`final`
 * payload），于是点了麦克风毫无反应；粘贴图片则完全没有 handler。两个都是「按钮在、
 * 功能死」，只有真实页面才能证明修好了。
 */
test('smoke: 粘贴图片真的上传并渲染附件预览（I16）', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  const log = await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  await page.evaluate(() => {
    const transfer = new DataTransfer()
    // 截图粘贴的真实形态：文件名是泛化的 `image.png`，共享组件会重命名。
    transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' }))
    const target = document.querySelector('[data-testid="chat-input"]')
    target?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  })

  const preview = page.locator('[data-testid="attachment-preview"]')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText(/pasted-\d+\.png/u)
  await expect(page.locator('[data-testid="attachment-success"]')).toHaveCount(1)
  await expect.poll(() => log.calls.filter((call) => call.includes('/files/upload')).length).toBeGreaterThan(0)

  interactions.push({
    name: 'paste-attachment',
    result: { preview: await preview.innerText(), uploads: log.calls.filter((call) => call.includes('/files/upload')) },
  })
  expect(errors, 'paste flow: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

/**
 * 回归：移动端简洁模式下聊天页出现**横向滚动条**（整段会话可以左右拖）。
 *
 * 成因：markdown 代码块没有任何 `pre` 规则 —— `<pre>` 默认 `white-space: pre` +
 * `overflow: visible`，一个长行（长 URL / 压过的 JSON / 长 token）就把内容撑到 1000px+；
 * `.broca-message-list` 是 `overflow-y: auto`，按规范 `overflow-x` 会被**计算成
 * `auto`**，于是真正滚起来的是整个会话列表。jsdom 不算布局，只有真实页面能量到，
 * 所以这条断言放在 smoke：代码块自己是滚动容器（溢出留在内部），列表
 * `scrollWidth == clientWidth`。
 */
test('smoke: 移动端长代码行不会把会话列表撑成横向滚动（I01 溢出回归）', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const errors = watchConsole(page)
  const longLine =
    'const value = await fetch("https://example.com/api/v1/some/really/long/endpoint?query=' + 'a'.repeat(96) + '")'
  await installSmokeRoutes(page, {
    turns: [{
      turn_id: 'turn-1', sequence_number: 1, agent_id: 'a-1', agent_name: 'Broca',
      user_message: '看下这段代码', user_messages: ['看下这段代码'], user_messages_from_agent: [false],
      status: 'completed', started_at: '2025-01-01T00:00:00Z', ended_at: '2025-01-01T00:00:10Z',
      created_at: '2025-01-01T00:00:00Z', total_steps: 1, duration_seconds: 10,
      final_response: ['```ts', longLine, '```'].join('\n'),
    }],
  })
  // 真的要连上 socket，否则不会去拉 turn 历史（也就没有代码块可量）。
  await mockSocketConnect(page)
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  const pre = page.locator('[data-testid="turn-final"] pre').first()
  await pre.waitFor()

  const measured = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('.broca-message-list')!
    const code = document.querySelector<HTMLElement>('[data-testid="turn-final"] pre')!
    return {
      docSW: document.documentElement.scrollWidth,
      docCW: document.documentElement.clientWidth,
      listSW: list.scrollWidth,
      listCW: list.clientWidth,
      preSW: code.scrollWidth,
      preCW: code.clientWidth,
      preOverflowX: getComputedStyle(code).overflowX,
    }
  })
  interactions.push({ name: 'mobile-code-overflow', result: measured })

  // 代码块吃到溢出了：它是自己的滚动容器（不是 `visible`，也不是靠换行硬塞）。
  expect(measured.preOverflowX, 'code block is its own scroller').toBe('auto')
  expect(measured.preSW, 'long line overflows inside the code block').toBeGreaterThan(measured.preCW)
  // 会话列表不再被撑宽 —— 375px 视口下没有横向滚动条。
  expect(measured.listSW, 'message list must not scroll horizontally').toBe(measured.listCW)
  expect(measured.docSW, 'page must not scroll horizontally').toBe(measured.docCW)
  expect(errors, 'mobile code overflow: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

/**
 * 回归：历史消息里的本地附件缩略图曾经是**破图**。
 *
 * 后端本地落盘通道返回的展示地址是 API 相对路径，早期版本漏了 `/api` 前缀
 * （`/files/raw?path=…`），vite/nginx 都不会把这条路径转给后端，`<img>` 直接 404，
 * TurnCard 里只剩浏览器默认的破图图标 + 文件名。单测里 url 都是注入的替身所以发现
 * 不了，这个用例断言「真的加载出来」（`naturalWidth > 0`）。
 */
test('smoke: 历史附件缩略图真的能加载（I16b，回归：URL 漏 /api 前缀导致破图）', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  const legacyUrl = '/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fpasted-1.png'
  await installSmokeRoutes(page, {
    turns: [{
      turn_id: 'turn-1', sequence_number: 1, agent_id: 'a-1', agent_name: 'Broca',
      user_message: '看图', user_messages: ['看图'], user_messages_from_agent: [false],
      status: 'completed', started_at: '2025-01-01T00:00:00Z', ended_at: '2025-01-01T00:00:10Z',
      created_at: '2025-01-01T00:00:00Z', total_steps: 1, duration_seconds: 10,
      // 历史行：url 没有 `/api` 前缀（修复前的后端产物）。
      user_files: [{
        name: 'pasted-1.png', url: legacyUrl, path: '/home/u/uploads/20261128/pasted-1.png',
        size: 68, type: 'image/png', local_path: '/home/u/uploads/20261128/pasted-1.png', sha256: 'sha-1',
      }],
    }],
  })
  // `/api/files/raw` 真的被请求到时回一张 1x1 PNG，用于断言图片解码成功。
  await page.route('**/api/files/raw**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
  })
  // 真的要连上：`doConnect()` 不完成就不会去拉 turn 历史，缩略图也就不会渲染。
  await mockSocketConnect(page)
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  const thumb = page.locator('.broca-turn-card__file-thumb')
  await expect(thumb).toHaveCount(1)
  // 展示地址必须补齐 `/api`（否则就是 404 的破图）。
  expect(await thumb.getAttribute('src')).toMatch(/^\/api\/files\/raw\?path=/u)
  // 真的解码出来了才算「预览正确」。
  await expect.poll(async () => thumb.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)
  expect(errors, 'legacy attachment thumbnail: console errors').toEqual([])
})

/**
 * 回归：附件缩略图**点不开**（点上去毫无反应）。
 *
 * 之前 TurnCard 只把附件渲染成 `<img>`，没有任何点击交互：用户想看清截图只能自己
 * 去文件管理器里找。放大预览是共享实现（`ImageLightbox`），两端同一份 UI，
 * 这个用例断言「点了真的放大，且图片真的解码出来」，以及 Esc 能关掉。
 */
test('smoke: 点击缩略图就地放大预览（I16c，回归：点图片没反应）', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  const url = '/api/files/raw?path=%2Fhome%2Fu%2Fuploads%2F20261128%2Fpasted-2.png'
  await installSmokeRoutes(page, {
    turns: [{
      turn_id: 'turn-1', sequence_number: 1, agent_id: 'a-1', agent_name: 'Broca',
      user_message: '看图', user_messages: ['看图'], user_messages_from_agent: [false],
      status: 'completed', started_at: '2025-01-01T00:00:00Z', ended_at: '2025-01-01T00:00:10Z',
      created_at: '2025-01-01T00:00:00Z', total_steps: 1, duration_seconds: 10,
      user_files: [{
        name: 'pasted-2.png', url, path: '/home/u/uploads/20261128/pasted-2.png',
        size: 68, type: 'image/png', local_path: '/home/u/uploads/20261128/pasted-2.png', sha256: 'sha-2',
      }],
    }],
  })
  await page.route('**/api/files/raw**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: SMALL_PNG })
  })
  await mockSocketConnect(page)
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  const thumb = page.locator('.broca-turn-card__file-thumb')
  await expect(thumb).toHaveCount(1)
  await thumb.click()

  const lightbox = page.locator('[data-testid="image-lightbox"]')
  await expect(lightbox).toBeVisible()
  await expect(page.locator('[data-testid="image-lightbox-name"]')).toHaveText('pasted-2.png')
  const enlarged = page.locator('[data-testid="image-lightbox-image"]')
  expect(await enlarged.getAttribute('src')).toMatch(/^\/api\/files\/raw\?path=/u)
  // 放大后的图也真的解码出来了（不是又一个破图）。
  await expect.poll(async () => enlarged.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)
  // 放大后确实比缩略图大（证明「放大」不是把原样小图挪个位置）。
  const thumbBox = await thumb.boundingBox()
  const largeBox = await enlarged.boundingBox()
  expect(largeBox!.width).toBeGreaterThan(thumbBox!.width)

  interactions.push({
    name: 'image-lightbox',
    result: { thumb: thumbBox, enlarged: largeBox },
  })

  await page.keyboard.press('Escape')
  await expect(lightbox).toHaveCount(0)
  await expect(thumb).toBeVisible()
  expect(errors, 'image lightbox: console errors').toEqual([])
})

test('smoke: 点麦克风真的会去申请麦克风（I15，回归：只连 ASR 不采集）', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  // 真实握手（engine.io open + socket.io namespace connect）：`connecting` 变成
  // false 之前输入框整块是禁用的，麦克风按钮点不动。
  await page.routeWebSocket(/socket\.io/u, (socket) => {
    socket.send(`0${JSON.stringify({ sid: 'smoke', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1_000_000 })}`)
    socket.onMessage((message) => {
      const text = String(message)
      if (text.startsWith('40')) socket.send(`40${JSON.stringify({ sid: 'smoke' })}`)
      else if (text.startsWith('2')) socket.send('3')
    })
  })
  // ASR 通道握手成功（否则拒绝发生在麦克风之前，就测不到采集链）。
  await page.routeWebSocket(/asr\/stream/u, (ws) => { ws.onMessage(() => { /* swallow audio frames */ }) })
  // 记录 getUserMedia 调用：headless 没有麦克风设备，用一次「权限被拒」代替真实采集，
  // 这样断言的是「采集链真的被拉起」，而不是环境是否恰好有麦克风。
  await page.addInitScript(() => {
    const scope = window as unknown as { __gumCalls?: number }
    scope.__gumCalls = 0
    const mediaDevices = navigator.mediaDevices
    if (!mediaDevices) return
    mediaDevices.getUserMedia = async () => {
      scope.__gumCalls = (scope.__gumCalls ?? 0) + 1
      const denied = new Error('Permission denied')
      denied.name = 'NotAllowedError'
      throw denied
    }
  })
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  const mic = page.locator('[data-testid="voice-button"]')
  await expect(mic).toBeEnabled()
  await mic.click()

  const status = page.locator('[data-testid="voice-status"]')
  await expect(status).toContainText('麦克风权限被拒绝')
  expect(await page.evaluate(() => (window as unknown as { __gumCalls?: number }).__gumCalls))
    .toBeGreaterThan(0)

  interactions.push({ name: 'voice-input', result: { status: await status.innerText() } })
  expect(errors.filter((line) => !line.includes('getUserMedia') && !line.includes('NotAllowedError')),
    'voice flow: console errors').toEqual([])
})

test('smoke: Task/Job pages render rows and requesting detail hits the API (I11)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  const log = await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })

  await page.goto(`${ORIGIN}/tasks`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="task-list-screen"]').waitFor()
  await expect(page.locator('[data-testid="task-open"]')).toHaveCount(1)
  await page.locator('[data-testid="task-open"]').first().click()
  // Exactly one detail request: the view's route-query watcher is the only opener.
  await expect.poll(() => log.calls.filter((call) => /GET \/api\/task\/[^?]+$/u.test(call)).length).toBe(1)
  // D6 (fixed in R3.5): the shared detail screen must actually mount for the query.
  const taskDetailScreen = page.locator('[data-testid="task-detail-screen"]')
  await expect(taskDetailScreen, 'task detail panel for ?task_id=').toHaveCount(1)
  await expect(taskDetailScreen.locator('[data-testid="task-detail-status"]')).toBeVisible()
  await expect(page).toHaveURL(/\/tasks\?task_id=t-1$/u)
  const taskDetailPanels = await taskDetailScreen.count()

  // Deep link path: reloading the query URL must render the same panel (no list flash required).
  await page.goto(`${ORIGIN}/tasks?task_id=t-1`, { waitUntil: 'networkidle' })
  await expect(page.locator('[data-testid="task-detail-screen"]')).toHaveCount(1)
  const taskDeepLinkPanels = await page.locator('[data-testid="task-detail-screen"]').count()

  await page.goto(`${ORIGIN}/jobs`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="job-list-screen"]').waitFor()
  await expect(page.locator('[data-testid="job-open"]')).toHaveCount(1)
  await page.locator('[data-testid="job-open"]').first().click()
  await expect(page.locator('[data-testid="job-detail-screen"]'), 'job detail panel for ?job_id=').toHaveCount(1)
  const jobDetailPanels = await page.locator('[data-testid="job-detail-screen"]').count()

  interactions.push({
    name: 'task-job-pages',
    result: {
      taskRows: 1,
      jobRows: 1,
      taskDetailRequested: true,
      taskDetailPanelsRendered: taskDetailPanels,
      taskDeepLinkPanels,
      jobDetailPanelsRendered: jobDetailPanels,
    },
  })
  expect(errors, 'task/job pages: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

test('smoke: theme switch from settings updates the document attribute (I14)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/settings`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="settings-workspace"]').waitFor()

  // 客户端（主题/显示模式）是第 5 个 tab（前 4 个与 main 对齐：基础/LLM/工具权限/MCP），
  // 需要先切过去才能拿到它挂载的 ThemeSelector。
  await page.getByRole('tab', { name: '客户端' }).click()
  // The shared ThemeSelector is mounted once by ClientConfigPanel (duplicate removed in R3.2).
  const selector = page.locator('.broca-theme-selector')
  const count = await selector.count()
  expect(count, 'exactly one ThemeSelector in the settings panel').toBe(1)
  const before = await page.locator('html').getAttribute('data-broca-theme')
  await selector.locator('.ui-select__input').click()
  // Web 的选项按平台命名：跟随系统 / 浅色 / 深色（VS Code 是「跟随 IDE」），且不再有恢复按钮。
  const options = await selector.locator('.ui-select__option-label').allInnerTexts()
  expect(options.map((text) => text.trim())).toEqual(['跟随系统', '浅色', '深色'])
  await expect(selector.getByRole('button', { name: /Restore/u })).toHaveCount(0)
  await selector.getByRole('option', { name: '深色', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-broca-theme', 'dark')
  const tokens = await page.evaluate(() => {
    const computed = getComputedStyle(document.documentElement)
    return {
      bg: computed.getPropertyValue('--broca-color-bg').trim(),
      stored: window.localStorage.getItem('broca_theme'),
    }
  })
  interactions.push({ name: 'theme-switch', result: { before, after: 'dark', tokens, selectors: count } })
  expect(tokens.stored, 'theme choice persisted for the next first frame').toBe('dark')
  expect(tokens.bg).toBe('#0f172a')
  expect(errors, 'theme switch: console errors').toEqual([])
})

/**
 * Task 3.6（Phase 3）— 三个功能搬进 `extensions/*` 之后，「像素不回退」的机器断言。
 *
 * 迁移把三处 DOM 换了爹：📂 从 `ChatWorkspace` 的花括号块变成
 * `@broca/ext-file-preview` 通过 `header-actions` 槽贡献的组件；`/files` 整页从
 * `views/Files.vue` 变成 `ExtensionScreenRoute.vue` → 扩展的 `FilesPage`；搜索弹窗从
 * 共享 `components/dialog/` 变成 `@broca/ext-message-search` 的 `dialogs` 槽贡献。
 * 三者都**可以**功能全对而样式悄悄变（父级选择器没了、scoped 样式没生效、槽位包了一层
 * 容器），jsdom 不算级联也看不见 —— 只有真实浏览器 + 计算样式能拦。
 *
 * 基线 `docs/visual-baseline/smoke/web-computed-styles.json` 是**迁移前**主干的实测值
 * （迁移期间不得重采，否则「与基线一致」会变成自我证明）。7 + 5 + 4 个属性逐字段 `toBe`。
 */
const COMPUTED_STYLE_BASELINE = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../docs/visual-baseline/smoke/web-computed-styles.json', import.meta.url)),
    'utf8',
  ),
) as Record<string, Record<string, string>>

/** Baseline keys are camelCase (`backgroundColor`); `getComputedStyle` reads CSS names. */
const cssName = (key: string): string => key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)

/** Read the pinned properties of `selector` off the real page. */
async function computedStylesOf(page: Page, selector: string, keys: readonly string[]) {
  return page.evaluate(
    ({ selector, keys }) => {
      const node = document.querySelector(selector)
      if (!node) throw new Error(`missing element: ${selector}`)
      const computed = getComputedStyle(node) as unknown as Record<string, string>
      return Object.fromEntries(keys.map((key) => [key, computed[key]]))
    },
    { selector, keys },
  )
}

test('smoke: files & search dialog computed styles', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })

  const measured: Record<string, Record<string, string>> = {}

  // ① 📂：现在由扩展贡献到 `header-actions` 槽，宿主同名 class 的 `:deep` 规则仍须命中。
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  const filesEntry = page.locator('[data-testid="open-files"]')
  await expect(filesEntry).toHaveCount(1)
  await expect(filesEntry).toBeVisible()
  measured['open-files'] = await computedStylesOf(
    page,
    '[data-testid="open-files"]',
    Object.keys(COMPUTED_STYLE_BASELINE['open-files'] ?? {}),
  )

  // ② 搜索弹窗：宿主不再内建，必须由 `@broca/ext-message-search` 的 `dialogs` 槽渲染。
  await page.locator('[data-testid="open-search"]').click()
  const dialog = page.locator('[data-testid="chat-search-dialog"]')
  await expect(dialog).toBeVisible()
  measured['chat-search-dialog'] = await computedStylesOf(
    page,
    '[data-testid="chat-search-dialog"]',
    Object.keys(COMPUTED_STYLE_BASELINE['chat-search-dialog'] ?? {}),
  )
  await page.locator('[data-testid="search-close"]').click()
  await expect(dialog).toHaveCount(0)

  // ③ 文件页整屏：`ExtensionScreenRoute` → `<ExtensionScreen>` → 扩展的 `FilesPage`。
  await page.goto(`${ORIGIN}/files`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="files-screen"]').waitFor()
  await expect(page.locator('[data-testid="extension-screen-missing"]')).toHaveCount(0)
  measured['files-screen'] = await computedStylesOf(
    page,
    '[data-testid="files-screen"]',
    Object.keys(COMPUTED_STYLE_BASELINE['files-screen'] ?? {}),
  )

  for (const [element, keys] of Object.entries(COMPUTED_STYLE_BASELINE)) {
    const actual = measured[element] ?? {}
    for (const [key, expected] of Object.entries(keys)) {
      expect(actual[key], `${element} ${cssName(key)}`).toBe(expected)
    }
  }

  interactions.push({ name: 'computed-styles-vs-baseline', result: measured })
  expect(errors, 'computed styles: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

/**
 * Task 3.6（Phase 3）— **唯一**能证明「root 贡献真的挂到了页面上」的证据。
 *
 * 单测只能证明 `registry.roots()` 里有一条记录；`<ExtensionOutlet />` 挂没挂、挂在了
 * 遮挡层之下的正确位置、热键有没有绑上、overlay 会不会真的出现 —— 只有真实页面知道。
 * 截屏在 headless 里靠 `canvas.captureStream()` 伪造一路 `MediaStream`：
 * `captureDisplayFrame()` 走的是完全真实的 `video.srcObject` → canvas → `toBlob` 链路，
 * 只是把「用户选窗口」这一步换成了合成画面。
 */
test('smoke: screenshot overlay', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    /**
     * 400×300 的合成「屏幕」：Chromium 能从 canvas 直接产出一路可解码的 MediaStream。
     *
     * 两个坑（都已实测）：
     *  1. canvas 必须在 `captureStream()` **之后**继续绘制才会产帧 —— 只画一次再
     *     captureStream，video 的 `readyState` 永远是 0（`视频宽度为 0` → 截图逻辑报错）；
     *  2. 所以用 rAF 循环画十几帧，然后停下（不画无限循环，省得空转）。
     */
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: async () => {
          const canvas = document.createElement('canvas')
          canvas.width = 400
          canvas.height = 300
          const context = canvas.getContext('2d')
          const stream = canvas.captureStream(30)
          let painted = 0
          const paint = (): void => {
            context.fillStyle = '#1d4ed8'
            context.fillRect(0, 0, 400, 300)
            context.fillStyle = '#f8fafc'
            context.fillRect(40, 40, 120, 60)
            painted += 1
            if (painted < 20) requestAnimationFrame(paint)
          }
          requestAnimationFrame(paint)
          return stream
        },
      },
    })
  })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat/s-1`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  const overlay = page.locator('[data-testid="screenshot-overlay"]')
  // 静默前提：没按热键时页面里根本没有 overlay（root 贡献不是常驻遮罩）。
  await expect(overlay).toHaveCount(0)

  await page.keyboard.press('Control+Shift+X')
  await expect(overlay).toBeVisible()
  // 冻结帧真的解码出来了（overlay 的骨架是截图画面本身）。
  await expect(page.locator('[data-testid="screenshot-frame"]')).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)

  interactions.push({ name: 'screenshot-overlay', result: { hotkey: 'Control+Shift+X', dismissedBy: 'Escape' } })
  expect(errors, 'screenshot overlay: console errors').toEqual([])
  await expect(page.locator('.ui-toast--error')).toHaveCount(0)
})

/**
 * Phase 5 Minor#2 — element-level computed styles on the **real** page.
 * `visual.spec.ts` reads the token variables and two harness primitives; the two
 * elements that only exist in the real app (`.broca-chat-workspace`,
 * `.ui-button--primary`) are pinned here, in both themes, so a hard-coded colour or
 * a broken token import fails the gate instead of silently keeping the tokens green.
 */
test('smoke: real elements consume the theme tokens (I14, Minor#2)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  await page.goto(`${ORIGIN}/chat`, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()

  const read = () =>
    page.evaluate(() => {
      const computedOf = (selector: string) => {
        const node = document.querySelector(selector)
        if (!node) throw new Error(`missing element: ${selector}`)
        const computed = getComputedStyle(node) as unknown as Record<string, string>
        return {
          display: computed.display,
          flexDirection: computed.flexDirection,
          gap: computed.gap,
          minWidth: computed.minWidth,
          maxWidth: computed.maxWidth,
          padding: computed.padding,
          gridTemplateColumns: computed.gridTemplateColumns,
          backgroundColor: computed.backgroundColor,
          color: computed.color,
          borderTopColor: computed.borderTopColor,
          borderRadius: computed.borderRadius,
        }
      }
      const shell = getComputedStyle(document.body)
      return {
        theme: document.documentElement.getAttribute('data-broca-theme'),
        // D10 (fixed in R3.5): the shell must paint `--broca-color-bg` / `--broca-color-fg`,
        // so these two values are asserted below for both themes instead of only recorded.
        shell: { bodyBackground: shell.backgroundColor, bodyColor: shell.color },
        workspace: computedOf('.broca-chat-workspace'),
        body: computedOf('.broca-chat-workspace__body'),
        side: computedOf('.broca-chat-workspace__side'),
        // The old shell-level `create-session` nav button is gone: session creation now
        // lives in the shared drawer, so the chat input's action button is the element
        // that must consume a theme token. 进入会话后首屏会自动连接 runner：连接中输入区
        // 展示「停止」(danger)，连接完成后展示「发送」(primary)，因此按实际渲染的那个断言，
        // 不和 socket 连接时序耦合。
        inputAction: document.querySelector('[data-testid="send-button"], [data-testid="stop-button"]')
          ? computedOf('[data-testid="send-button"], [data-testid="stop-button"]')
          : null,
        inputActionKind: document.querySelector('[data-testid="send-button"]')
          ? 'send'
          : document.querySelector('[data-testid="stop-button"]') ? 'stop' : 'missing',
        inputActionIsShared: (document.querySelector('[data-testid="send-button"], [data-testid="stop-button"]')
          ?.className ?? '').includes('ui-button'),
      }
    })

  const light = await read()
  expect(light.theme).toBe('light')
  // D10: shell follows the theme (light = tokens.css, not the legacy gray palette).
  // Palette source of truth: `packages/ui/src/themes/light.css` (Element-Plus-aligned).
  expect(light.shell.bodyBackground, 'light shell background').toBe('rgb(245, 247, 250)')
  expect(light.shell.bodyColor, 'light shell foreground').toBe('rgb(48, 49, 51)')
  // Layout contract of the shared screen: column flex, main column is non-shrinkable.
  expect(light.workspace.display).toBe('flex')
  expect(light.workspace.flexDirection).toBe('column')
  expect(light.body.display).toBe('grid')
  expect(light.body.gap).toBe('12px') // --broca-space-3
  // R3 layout regression: the unified ChatWorkspace dropped the old Web-only
  // `max-w-7xl mx-auto px-2` container and 2/6/2 columns, leaving a full-bleed
  // edge-to-edge page. Pin the restored shell in both themes.
  // 96rem = 1536px：与设置页（80rem）同一轮放宽，`main` 的宽屏留白对齐。
  expect(light.body.maxWidth).toBe('1536px')
  expect(light.body.padding).toBe('8px')
  const tracks = light.body.gridTemplateColumns.split(/\s+/).map(parseFloat) // "248px 744px 248px"
  expect(tracks, 'three-column 2/6/2 grid').toHaveLength(3)
  expect(tracks[1]).toBeGreaterThan(tracks[0] * 2)
  expect(light.side.backgroundColor).toBe('rgb(255, 255, 255)') // --broca-color-surface
  // 输入区动作按钮必须来自共享 UiButton，并按类型消费 token：
  // 发送 → --broca-color-primary（+ contrast 前景色）；连接中 → --broca-color-danger。
  expect(light.inputActionIsShared, '输入区动作按钮来自共享 UiButton').toBe(true)
  if (light.inputActionKind === 'send') {
    expect(light.inputAction?.backgroundColor).toBe('rgb(64, 158, 255)') // themes/light.css primary
    expect(light.inputAction?.color).toBe('rgb(255, 255, 255)')
  } else {
    expect(light.inputActionKind, '输入区动作按钮只能是发送或停止').toBe('stop')
    expect(light.inputAction?.backgroundColor).toBe('rgb(245, 108, 108)') // --broca-color-danger
  }
  expect(light.inputAction?.borderRadius).toBe('4px') // --broca-radius-md

  await page.evaluate(() => { window.localStorage.setItem('broca_theme', 'dark'); window.localStorage.setItem('broca_theme_mode', 'manual') })
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('[data-testid="chat-workspace"]').waitFor()
  const dark = await read()
  expect(dark.theme).toBe('dark')
  // D10: dark theme darkens the page instead of leaving a light shell behind.
  expect(dark.shell.bodyBackground, 'dark shell background').toBe('rgb(15, 23, 42)')
  expect(dark.shell.bodyColor, 'dark shell foreground').toBe('rgb(226, 232, 240)')
  expect(dark.body.maxWidth, 'dark keeps the same shell').toBe('1536px')
  expect(dark.side.backgroundColor).toBe('rgb(30, 41, 59)') // dark --broca-color-surface
  if (dark.inputActionKind === 'send') {
    expect(dark.inputAction?.backgroundColor).toBe('rgb(56, 189, 248)') // themes/dark.css primary
    expect(dark.inputAction?.color).toBe('rgb(15, 23, 42)') // contrast on dark primary
  } else {
    expect(dark.inputAction?.backgroundColor).toBe('rgb(248, 113, 113)') // themes/dark.css danger
  }

  interactions.push({ name: 'element-computed-styles', result: { light, dark } })
  expect(errors, 'real-page element styles: console errors').toEqual([])
})

/**
 * Perf re-scoping (Phase 5 review Critical#3 / Phase 4 review Critical#8).
 *
 * There is no upgrade-before Lighthouse snapshot to compare against, and no
 * lighthouse/lhci binary in this environment, so the acceptance criterion was
 * re-scoped to "a *reproducible* post-upgrade sample exists and does not
 * degrade run-to-run". This samples the real production bundle (not the
 * synthetic harness) so future runs have a meaningful reference point. It is
 * explicitly NOT a Lighthouse audit: no audit scores, no throttling model.
 */
test('smoke: real-page vitals sample (post-upgrade reference, not Lighthouse)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors = watchConsole(page)
  await installSmokeRoutes(page)
  await page.routeWebSocket(/socket\.io/u, () => { /* mock: never dial a socket server */ })
  const runs: Array<Record<string, number | null>> = []
  for (let index = 0; index < 3; index += 1) {
    await page.goto(`${ORIGIN}/chat`, { waitUntil: 'networkidle' })
    await page.locator('[data-testid="chat-workspace"]').waitFor()
    const sample = await page.evaluate(async () => {
      const lcp: number[] = []
      let cls = 0
      const lcpObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) lcp.push(entry.startTime)
      })
      const clsObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!(entry as PerformanceEntry & { hadRecentInput?: boolean }).hadRecentInput) {
            cls += (entry as PerformanceEntry & { value: number }).value
          }
        }
      })
      lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true })
      clsObserver.observe({ type: 'layout-shift', buffered: true })
      await new Promise((resolve) => setTimeout(resolve, 300))
      lcpObserver.disconnect()
      clsObserver.disconnect()
      const paint = performance.getEntriesByType('paint')
      const fcp = paint.find((entry) => entry.name === 'first-contentful-paint')
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
      return {
        fcpMs: fcp?.startTime ?? null,
        lcpMs: lcp.length > 0 ? lcp[lcp.length - 1] : null,
        cls,
        domContentLoadedMs: navigation ? navigation.domContentLoadedEventEnd - navigation.startTime : null,
        transferSizeKb: navigation?.transferSize ? Math.round(navigation.transferSize / 1024) : null,
        resourceCount: performance.getEntriesByType('resource').length,
      }
    })
    expect(sample.fcpMs, 'FCP observable on the real bundle').not.toBeNull()
    runs.push(sample)
  }
  const perfDir = perfArtifactDir
  mkdirSync(perfDir, { recursive: true })
  writeFileSync(
    `${perfDir}web-real-page-post-upgrade.json`,
    JSON.stringify(
      {
        generatedBy: 'Playwright + browser Performance API on the real production bundle (NOT Lighthouse)',
        target: `${ORIGIN}/chat (vite build → vite preview, mocked /api + socket)`,
        viewport: { width: 1440, height: 900 },
        runs,
        caveat: 'No upgrade-before snapshot exists; these numbers are post-upgrade evidence only, not a comparison baseline against pre-upgrade code. Not a Lighthouse audit.',
      },
      null,
      2,
    ),
  )
  interactions.push({ name: 'real-page-vitals', result: { runs } })
  expect(errors, 'real-page vitals: console errors').toEqual([])
})
