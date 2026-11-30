import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * 内置扩展的库构建（`pnpm --filter @broca/ext-message-search build`）。
 *
 * 产物只作为「这个包能不能独立编译」的门禁证据：`loading: "builtin"` 的扩展由宿主
 * 直接引用源码（`main/exports` → `src/frontend/index.ts`），不会被加载器二次注入。
 * `loading: "external"` 的扩展才会把 `dist/` 拷进 `broca-web/frontend/public/extensions/`。
 *
 * `external` 里的四个包必须与宿主共享同一实例，所以它们既不打进产物，也用 `globals`
 * 声明运行时从哪取（iife 形态供外部扩展以 <script> 注入时使用）。
 */
export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      entry: 'src/frontend/index.ts',
      formats: ['es', 'iife'],
      name: 'BrocaExtMessageSearch',
      fileName: (format) => `index.${format}.js`,
    },
    rollupOptions: {
      external: ['vue', '@broca/ui', '@broca/features', '@broca/protocol'],
      output: {
        globals: {
          vue: 'Vue',
          '@broca/ui': 'BrocaUI',
          '@broca/features': 'BrocaFeatures',
          '@broca/protocol': 'BrocaProtocol',
        },
      },
    },
  },
})
