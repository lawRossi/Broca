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
    // Playwright visual specs are run by `pnpm verify:visual:web`, not by vitest.
    exclude: [...configDefaults.exclude, 'e2e/visual/**'],
    // 将 MSW 相关文件加入不做转换列表
    deps: {
      inline: ['msw'],
    },
  },
})
