/**
 * 首屏体积守卫。
 *
 * 前端重构合并后出现过一次 **562 kB 首屏 chunk** 和一条「router 既被静态引入又被动态
 * 引入」的 vite reporter 警告。两者都不是逻辑写错，而是**依赖求值时机**写错：
 *
 *  - `@aws-sdk/client-s3`（约 308 kB）被 `platform/upload.ts` 静态 import，于是只在
 *    「配置了云存储 + 用户真的上传」时才需要的东西挤进了首屏；
 *  - `main.ts` 静态 import router（`app.use(router)` 要求），`platform/index.ts` 又
 *    动态 import 同一个模块，Rollup 无法把它单独分块。
 *
 * 这里把「哪些东西允许进首屏」钉成断言，防止它们在后续重构里悄悄复活 —— 这类回归
 * 不会让任何单元测试变红，只会让首屏慢慢变胖。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const source = (relative) => readFileSync(join(ROOT, relative), 'utf8')

const WEB_SRC = 'broca-web/frontend/src'
const DIST = join(ROOT, 'broca-web/frontend/dist')
const INITIAL_BUDGET = 500 * 1024 // vite 的 chunkSizeWarningLimit 默认值

describe('web 首屏体积', () => {
  it('keeps the S3 SDK out of the initial chunk (dynamic import only)', () => {
    const upload = source(`${WEB_SRC}/platform/upload.ts`)

    // 运行时求值的值 import 会把整个 SDK 拖进首屏
    expect(upload).not.toMatch(/^import\s+(?!type\b)[^;]*from '@aws-sdk\/client-s3'/m)
    // 类型 import 会被擦除，不会进 bundle
    expect(upload).toContain("import type { S3Client } from '@aws-sdk/client-s3'")
    // 真正的加载点在第一次上传时
    expect(upload).toContain("import('@aws-sdk/client-s3')")
  })

  it('imports the router exactly one way so Rollup can place it', () => {
    const platform = source(`${WEB_SRC}/platform/index.ts`)

    // `main.ts` 已经静态 import（app.use(router) 需要），再动态 import 只会让
    // Rollup 报 "dynamically imported ... but also statically imported"。
    expect(platform).not.toContain("import('@/router')")
    expect(platform).toMatch(/^import router from '@\/router'$/m)
  })

  it('splits vendor code into chunks that survive app releases', () => {
    const config = source('broca-web/frontend/vite.config.ts')

    for (const chunk of ['vendor-vue', 'vendor-realtime', 'vendor-markdown']) {
      expect(config, `${chunk} must stay declared in manualChunks`).toContain(`'${chunk}'`)
    }
  })

  it('webview 产物文件名必须带内容 hash（否则装新扩展仍会跑旧 JS）', () => {
    // VS Code 的 webview 资源缓存按 URI 记，而扩展安装路径不带版本目录
    // （`~/.vscode/extensions/broca.broca-chat-0.1.0/…`）。用固定名 `assets/index.js`
    // 时，重装 vsix 后 webview 仍可能命中上一代缓存 —— 回归：公式渲染上线后
    // 重装扩展依然不渲染。hash 让每次构建都是新 URI。
    const config = source('broca-vscode/vite.config.ts')
    for (const field of ['entryFileNames', 'chunkFileNames', 'assetFileNames']) {
      const line = config.split('\n').find((l) => l.includes(field)) ?? ''
      expect(line, `${field} 必须带 [hash]`).toContain('[hash]')
    }
  })

  it('web 入口必须 no-cache、hash 资源必须 immutable（nginx 模板）', () => {
    // 同一类陈旧缓存问题的 Web 侧配置（详细断言在 broca/tests/test_static_asset_cache.py）。
    const install = source('scripts/install.sh')
    expect(install).toContain('location = /index.html {')
    expect(install).toContain('immutable')
  })

  it('keeps the extension runtime barrels lazy (no `import * as` in the entries)', () => {
    // `@broca/ui` / `@broca/features` / `@broca/protocol` 是 barrel：名字空间对象一旦挂到
    // `window.__brocaExtensionGlobals` 上就没法被 tree-shake（Rollup 必须留下每个导出）。
    // 实测 Web 首屏因此从 174 kB 涨到 601 kB（2.3×）—— 这类回归不会让任何行为测试变红，
    // 只有这里会。入口只绑 `vue`（`activate()` 的双实例校验需要它同步可用），三个名字空间
    // 由宿主适配器在「真的要加载外部扩展」时才动态抓取。
    for (const entry of [`${WEB_SRC}/main.ts`, 'broca-vscode/src/webview/src/main.ts']) {
      const entrySource = source(entry)
      expect(entrySource, `${entry} 不得 import * as 任一 barrel`).not.toMatch(
        /^import\s+\*\s+as\s+(ui|features|protocol)\s+from/m,
      )
      expect(entrySource, `${entry} 必须同步绑定 vue`).toContain('bindSharedGlobals({ vue })')
    }

    // 只有**真的参与运行时加载**的适配器才需要动态抓取三个 barrel。
    //
    // 为什么不能一律要求：动态 import 的唯一消费者是「运行时注入的扩展 bundle」，
    // loader 在注入前 await 它。没有 loader 的宿主写这三个 import，只会产出三个
    // **永不 fetch 的 chunk** —— VS Code webview 正是这种情况（`extensions/` 下只有
    // `globals.ts`，没有 `loader.ts`，内置扩展全部静态装配）。
    //
    // 判据用「文件里有没有 `completeSharedRuntime` 的**函数声明**」，而不是写死文件名、
    // 也不是裸的字符串包含 —— 后者会被注释骗过去（VS Code 那份的清理说明里就提到了这个
    // 名字）。这样将来给 webview 补上 runtime loader 时，这条断言会**自动**对它生效，
    // 不需要有人记得回来改测试。
    const DECLARES_RUNTIME_LOADER = /export\s+(?:async\s+)?function\s+completeSharedRuntime\b/
    const RUNTIME_ADAPTERS = [
      `${WEB_SRC}/extensions/globals.ts`,
      'broca-vscode/src/webview/src/extensions/globals.ts',
    ]
    const withLoader = RUNTIME_ADAPTERS.filter((adapter) => DECLARES_RUNTIME_LOADER.test(source(adapter)))
    // 反空转：Web 侧必须有 loader，否则下面整段断言会一条都不跑（假绿）。
    expect(withLoader.length, 'Web 适配器必须保留 runtime loader，否则本条守卫空转').toBeGreaterThan(0)

    for (const adapter of withLoader) {
      const adapterSource = source(adapter)
      for (const barrel of ['@broca/ui', '@broca/features', '@broca/protocol']) {
        // 动态 import：`import('…')` 才是可分块的，静态 import 会回到首屏。
        expect(adapterSource, `${adapter} 必须动态加载 ${barrel}`).toContain(`import('${barrel}')`)
      }
    }
  })

  it.skipIf(!existsSync(join(DIST, 'index.html')))(
    'keeps every preloaded chunk (and their total) under the warning limit',
    () => {
      const html = readFileSync(join(DIST, 'index.html'), 'utf8')
      const initial = [
        ...html.matchAll(/(?:src|href)="\/assets\/([^"?]+\.js)"/g),
        ...html.matchAll(/<link rel="modulepreload" href="\/assets\/([^"?]+\.js)"/g),
      ].map((match) => match[1])
      const unique = [...new Set(initial)]
      expect(unique.length).toBeGreaterThan(0)

      let total = 0
      for (const name of unique) {
        const size = statSync(join(DIST, 'assets', name)).size
        total += size
        // 单个 chunk 超限会让 `vite build` 在 verify:build 里重新开始告警
        expect(size, `${name} is ${size} B`).toBeLessThan(INITIAL_BUDGET)
      }
      expect(total, `initial payload is ${total} B`).toBeLessThan(INITIAL_BUDGET)
    },
  )
})
