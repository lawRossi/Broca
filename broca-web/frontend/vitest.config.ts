import { fileURLToPath, URL } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/setupTests.ts',
    // Playwright specs are driven by their own runners, never by vitest:
    // `e2e/visual/**` → `pnpm verify:visual:web`，`e2e/extensions/**` →
    // `pnpm test:extensions:e2e`（Task 5.3）。漏掉一条，`pnpm --filter frontend test`
    // 就会在导入 `playwright/test` 夹具时炸掉（`fileURLToPath` 在 jsdom 下不是 file: 协议）。
    exclude: [...configDefaults.exclude, 'e2e/visual/**', 'e2e/extensions/**'],
    // 将 MSW 相关文件加入不做转换列表
    deps: {
      inline: ['msw'],
    },
  },
})
