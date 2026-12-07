import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

export default defineConfig({
  plugins: [vue()],
  root: resolve(__dirname, 'src/webview'),
  base: '',
  build: {
    outDir: resolve(__dirname, 'dist/webview'),
    emptyOutDir: true,
    minify: 'terser',
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'src/webview/index.html'),
        config: resolve(__dirname, 'src/webview/config.html'),
        crew: resolve(__dirname, 'src/webview/crew.html'),
        create: resolve(__dirname, 'src/webview/create.html'),
      },
      output: {
        // 文件名必须带内容 hash：VS Code 的 webview 资源缓存按 URI 记，而扩展的安装
        // 路径不带版本目录（`~/.vscode/extensions/broca.broca-chat-0.1.0/…`）。用固定名
        // （`assets/index.js`）时，重新安装 vsix 后 webview 仍可能命中上一代的缓存，
        // 结果就是「装了新扩展却还在跑旧 JS」。hash 让每次构建都是新 URI。
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/webview/src'),
    },
  },
})
