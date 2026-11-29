import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * R3.3 — build/serve config for the **real Web app** smoke suite.
 *
 * The product `vite.config.ts` cannot be used for automation: it reads a
 * self-signed certificate pair from `certs/` (HTTPS for getUserMedia in manual
 * testing) and proxies `/api` → 9001 and `/socket.io` → 6666. The smoke suite
 * needs plain HTTP on a dedicated port with no backend, so the same app is
 * bundled here without those two settings; every request is intercepted in the
 * browser by Playwright routes (see `smoke.spec.ts`).
 *
 * Port 4179 (4178 is the offline visual harness) — never 9001/6666, so the
 * suite cannot touch a real backend or the developer's `~/.broca/`.
 */
const appRoot = fileURLToPath(new URL('../../', import.meta.url))
// Build output stays inside this task's write face (git-ignored, see .gitignore).
const outDir = fileURLToPath(new URL('./.smoke-dist/', import.meta.url))

export default defineConfig({
  root: appRoot,
  base: '/',
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('../../src/', import.meta.url)) },
  },
  build: {
    outDir,
    emptyOutDir: true,
    // Keep the bundle readable for console assertions (no eval, no minified paths).
    sourcemap: false,
    minify: 'esbuild',
  },
  preview: { host: '127.0.0.1', port: 4179, strictPort: true },
  server: { host: '127.0.0.1', port: 4179, strictPort: true, https: false },
})
