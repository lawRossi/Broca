#!/usr/bin/env node
// 把 VAD 运行时资产从 node_modules 拷到 src/renderer/public/vad/。
//
// 这些文件体积大（onnxruntime wasm ~14MB + Silero 模型 ~2MB），**不入 git**，
// 由 package.json 的 dev/build/start 脚本在 electron-vite 之前调用本脚本生成：
//   - silero_vad_v5.onnx / vad.worklet.bundle.min.js ← @ricky0123/vad-web/dist
//   - ort-wasm-simd-threaded.{wasm,mjs}              ← onnxruntime-web/dist
//     （onnxruntime-web 是 @ricky0123/vad-web 的依赖，pnpm 里不在本项目顶层）
//
// Vite 会把 src/renderer/public/ 原样拷进 out/renderer/；渲染层用
// app://bundle/vad/... 绝对 URL 加载（见 src/renderer/vad.ts）。
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(here, '..')
const require = createRequire(import.meta.url)

const vadEntry = require.resolve('@ricky0123/vad-web')
const vadDist = dirname(vadEntry)
const ortDist = dirname(createRequire(vadEntry).resolve('onnxruntime-web'))

const ASSETS = [
  [join(vadDist, 'silero_vad_v5.onnx'), 'silero_vad_v5.onnx'],
  [join(vadDist, 'vad.worklet.bundle.min.js'), 'vad.worklet.bundle.min.js'],
  [join(ortDist, 'ort-wasm-simd-threaded.mjs'), 'ort-wasm-simd-threaded.mjs'],
  [join(ortDist, 'ort-wasm-simd-threaded.wasm'), 'ort-wasm-simd-threaded.wasm'],
]

const destDir = join(projectRoot, 'src', 'renderer', 'public', 'vad')
mkdirSync(destDir, { recursive: true })

let copied = 0
for (const [src, name] of ASSETS) {
  if (!existsSync(src)) {
    console.error(`[copy-vad-assets] 找不到源文件: ${src}`)
    process.exit(1)
  }
  const dest = join(destDir, name)
  // 已存在且不旧于源（14MB wasm 不必每次重拷）→ 跳过
  if (existsSync(dest)) {
    const s = statSync(src)
    const d = statSync(dest)
    if (s.size === d.size && d.mtimeMs >= s.mtimeMs) continue
  }
  copyFileSync(src, dest)
  copied++
  console.log(`[copy-vad-assets] ${name} ← ${src}`)
}
if (copied === 0) {
  console.log('[copy-vad-assets] 已是最新（4 个 VAD 资产）')
}
