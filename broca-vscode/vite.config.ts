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
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name].[ext]',
      },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/webview/src'),
    },
  },
})
