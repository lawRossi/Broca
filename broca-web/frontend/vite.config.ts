import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 自签证书（iPhone 等移动设备要求 HTTPS 才能使用 getUserMedia 麦克风权限）
const certDir = resolve(__dirname, 'certs')
const sslConfig = {
  key: readFileSync(resolve(certDir, 'dev-key.pem')),
  cert: readFileSync(resolve(certDir, 'dev-cert.pem')),
}

export default defineConfig({
  plugins: [
    vue(),
    // viteMockServe({ mockPath: 'src/mock', enable: true })
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      output: {
        /**
         * 首屏 chunk 只放「应用自己的代码 + 必须在首屏求值的运行时」。
         * 大体积 vendor 单独分块：既不挤占首屏，也能让它们跨版本长期命中浏览器缓存
         * （应用代码每次发版都变，vendor 不变就该继续用缓存）。
         *
         * 注意 `@aws-sdk/client-s3` 不在这里：它由 `platform/upload.ts` 动态 import，
         * 只在「配置了云存储 + 用户真的上传」时才加载。
         */
        manualChunks: {
          'vendor-vue': ['vue', 'vue-router', 'pinia'],
          'vendor-realtime': ['socket.io-client'],
          'vendor-markdown': ['marked'],
        },
      },
    },
  },
  server: {
    port: Number(process.env.VITE_DEV_PORT) || 5177,
    https: sslConfig,
    allowedHosts: ["app.mynotebook.dpdns.org"],
    headers: {
      'Service-Worker-Allowed': '/',
    },
    proxy: {
      '/api': {
        target: process.env.VITE_BACKEND_URL || 'http://127.0.0.1:9001',
        changeOrigin: true,
        // WebSocket 代理
        ws: true,
      },
      '/socket.io': {
        // 优先级: VITE_BROCA_SOCKET_SERVER_URL > VITE_BACKEND_URL 同 host + 6666 > 默认
        // SocketIO 嵌入 Web 后端进程（BROCA_SOCKETIO_ENABLED=true），
        // 当未显式设置时从 VITE_BACKEND_URL 推导同 host 的 6666 端口
        target:
          process.env.VITE_BROCA_SOCKET_SERVER_URL ||
          (process.env.VITE_BACKEND_URL
            ? process.env.VITE_BACKEND_URL.replace(/:\d+$/, ':6666')
            : 'http://127.0.0.1:6666'),
        changeOrigin: true,
        ws: true,
      },
    },
  },
})
