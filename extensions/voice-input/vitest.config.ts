import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, mergeConfig } from 'vitest/config'
import rootConfig from '../../vitest.config'

/**
 * **只用于** `pnpm --filter @broca/ext-voice-input test` 单跑。
 *
 * CI 一律走根 `vitest.config.ts` 按目录自动生成的 `ext-voice-input` project —— 同一批测试
 * 被两套配置驱动时，覆盖率分子会被算两次，而且「CI 跑的是哪套」会说不清。
 * 因此这里不复制根配置，而是 `mergeConfig` 继承它，再**去掉**两件只属于 CI 的东西：
 * per-project 扇出（`projects`）与覆盖率阈值（`coverage`）。
 */
const { projects: _projects, coverage: _coverage, ...sharedTest } = rootConfig.test ?? {}

export default mergeConfig(
  defineConfig({ plugins: [vue()] }),
  defineConfig({
    test: {
      ...sharedTest,
      name: 'ext-voice-input',
      root: fileURLToPath(new URL('.', import.meta.url)),
      include: ['src/**/*.test.ts', 'vscode/**/*.test.ts'],
      environment: 'jsdom',
      css: true,
    },
  }),
)
