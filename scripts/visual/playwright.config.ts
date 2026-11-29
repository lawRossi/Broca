import { defineConfig, devices } from 'playwright/test'
import { fileURLToPath } from 'node:url'

const BASE_URL = 'http://127.0.0.1:4178'
const configDir = fileURLToPath(new URL('./', import.meta.url))

export default defineConfig({
  testDir: '../../broca-web/frontend/e2e/visual',
  testMatch: '*.spec.ts',
  timeout: 30_000,
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
  fullyParallel: false,
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    ...devices['Desktop Chrome'],
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
    deviceScaleFactor: 1,
    colorScheme: 'light',
  },
  projects: [
    { name: 'mobile', use: { viewport: { width: 375, height: 812 } } },
    { name: 'tablet', use: { viewport: { width: 768, height: 1024 } } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
  ],
  snapshotPathTemplate: `${configDir}snapshots/{arg}-{projectName}-{platform}.png`,
  webServer: {
    command: 'pnpm --filter frontend exec vite --config e2e/visual/vite.config.ts --host 127.0.0.1 --port 4178 --strictPort',
    url: `${BASE_URL}/e2e/visual/harness.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
