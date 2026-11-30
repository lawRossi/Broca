import { defineConfig, devices } from 'playwright/test'

/**
 * Task 5.3 —— 外部扩展端到端用例的 Playwright 配置（**独立于**视觉基线配置）。
 *
 * 为什么不复用 `playwright.config.ts`：
 * - 那份配置的 `testDir` 固定 `e2e/visual`、`testMatch: '*.spec.ts'`，并且挂了
 *   `webServer` 跑 4178 的离线 harness。外部扩展用例既不在那个目录，也不需要 harness。
 * - 更重要的：这条用例**会往被服务的目录里丢文件**（见 `external.fixtures.ts`）。
 *   让它跟视觉基线跑在同一次 invocation 里，等于让「基线截图」和「临时装了个扩展」共享
 *   同一个服务器状态 —— 视觉门禁就再也不是确定性的了。
 *
 * 没有 `webServer` 段：spec 自己 `buildSmokeBundle()` + `spawn vite preview`（4179，
 * 与 smoke 同一端口，所以两者**不能同时**跑；`pnpm verify:all` 里是串行执行的）。
 */
export default defineConfig({
  testDir: '../../broca-web/frontend/e2e/extensions',
  testMatch: '*.spec.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // 用例之间共享磁盘状态（同一个 `.smoke-dist`），串行是契约的一部分。
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4179',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
    deviceScaleFactor: 1,
    colorScheme: 'light',
  },
  // 不要指向 `scripts/visual/snapshots`：这里没有像素基线。
  outputDir: '../../test-results/extensions-e2e',
})
