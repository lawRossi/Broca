import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'

// No HTTPS/proxy/backend: the harness is a deterministic, offline UI fixture.
export default defineConfig({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 4178, strictPort: true, https: false },
  clearScreen: false,
})
