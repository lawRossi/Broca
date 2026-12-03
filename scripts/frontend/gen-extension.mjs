#!/usr/bin/env node
/**
 * Task 5.3 — 扩展脚手架（`pnpm gen:extension <id> --name=<展示名>`）。
 *
 * 为什么需要它：新建一个扩展要同时写对 6 个配置文件 + 2 个入口 + 1 个样式合规的入口组件 +
 * 1 个后端占位，其中几处最容易错且错得很静默：
 *
 * 1. **后端代码必须放 `backend/`，不能放 `src/backend/`** —— 生产部署的 rsync 会
 *    `--exclude 'src'`，放错位置在 dev/pytest 里全绿、装到生产后后端路由全 404。
 * 2. **`extension.json` 的 `id` 必须等于目录名**，否则宿主按目录名找不到扩展。
 * 3. **`loading: "external"` 必须有 `entry`**，且入口不许 import `vue` / `@broca/*`
 *    运行时（那会打进第二份 Vue，或引用宿主没有的全局）。
 *
 * CLI 契约（guard 测试依赖它，改动要同步 `__tests__/gen-extension.test.mjs`）：
 *
 * | 参数 | 默认 | 语义 |
 * |---|---|---|
 * | `<id>`（位置参数，必填） | — | `^[a-z][a-z0-9-]{1,31}$`，同时用作目录名 |
 * | `--name=<展示名>` | 同 `id` | 写进 `extension.json` 的 `name` |
 * | `--root=<dir>` | `<repo>/extensions` | 生成到 `<dir>/<id>` |
 * | `--external` | 关 | `loading: "external"` + `entry: "./index.js"` |
 *
 * 目标目录已存在即 `exit 1`，**绝不覆盖**：脚手架跑第二次的代价是丢代码。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const PREFIX = '[gen-extension]'
const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
/**
 * 生成的文件清单（guard 测试按这份清单断言，顺序即打印顺序）。
 *
 * `src/frontend/EntryButton.vue` 只出现在 **builtin** 模式：外部扩展的产物是自包含
 * iife，`<script>` 注入时没有 import 图可用，而 `.vue` 编译后必然 import `vue`
 * 的渲染辅助函数 —— 那会打进第二份 Vue 运行时（`build-web-extensions.mjs` 的
 * `BUNDLED_VUE_RUNTIME` 断言会直接让构建失败）。所以外部扩展用 `ctx.vue.h(...)`。
 */
export const ENTRY_BUTTON_FILE = 'src/frontend/EntryButton.vue'

export const GENERATED_FILES = [
  'extension.json',
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'vitest.config.ts',
  'README.md',
  'src/frontend/env.d.ts',
  'src/frontend/index.ts',
  'src/frontend/activate.ts',
  'src/frontend/activate.test.ts',
  ENTRY_BUTTON_FILE,
  'backend/extension.py',
]

/** 外部扩展少了 `EntryButton.vue`（见上），其余一致。 */
export const generatedFiles = (external) => GENERATED_FILES.filter((file) => external !== true || file !== ENTRY_BUTTON_FILE)


function fail(message, hints = []) {
  console.error(`${PREFIX} FAILED: ${message}`)
  for (const hint of hints) console.error(`  → ${hint}`)
  process.exit(1)
}

function parseArgs(argv) {
  const options = { id: undefined, name: undefined, root: path.join(REPO_ROOT, 'extensions'), external: false }
  /** `--flag=value` 与 `--flag value` 两种写法都接受（文档里写的是后者）。 */
  const valueOf = (index, arg, inline) => {
    if (inline !== undefined) return { value: inline, next: index }
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) fail(`${arg} 需要一个值`)
    return { value: next, next: index + 1 }
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const [flag, inline] = arg.includes('=')
      ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
      : [arg, undefined]
    if (flag === '--name' || flag === '--root') {
      const { value, next } = valueOf(index, flag, inline)
      index = next
      if (flag === '--name') options.name = value
      else options.root = path.resolve(value)
    } else if (flag === '--external') {
      options.external = true
    } else if (flag === '--help' || flag === '-h') {
      console.info('用法: pnpm gen:extension <id> --name <展示名> [--root <dir>] [--external]')
      process.exit(0)
    } else if (arg.startsWith('--')) {
      fail(`未知参数 ${arg}`, ['可用: --name --root --external'])
    } else if (options.id === undefined) {
      options.id = arg
    } else {
      fail(`多余的参数 ${arg}`, ['只接受一个扩展 id'])
    }
  }
  return options
}

const pascal = (id) => id.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')

function extensionJson({ id, name, external }) {
  const manifest = {
    id,
    name,
    version: '0.1.0',
    apiVersion: 1,
    loading: external ? 'external' : 'builtin',
    ...(external ? { entry: './index.js' } : {}),
    hosts: ['web', 'vscode'],
    description: `${name}：示例扩展`,
    author: 'broca',
    backend: { entry: 'backend/extension.py' },
  }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

function packageJson({ id }) {
  const pkg = {
    name: `@broca/ext-${id}`,
    version: '0.1.0',
    private: true,
    type: 'module',
    main: './src/frontend/index.ts',
    types: './src/frontend/index.ts',
    exports: { '.': './src/frontend/index.ts' },
    scripts: {
      build: 'vite build --config vite.config.ts',
      typecheck: 'vue-tsc --noEmit -p tsconfig.json',
      test: 'vitest run --config vitest.config.ts --passWithNoTests',
      format: 'prettier --write src',
      'format:check': 'prettier --check src',
    },
    dependencies: { '@broca/protocol': 'workspace:*', '@broca/ui': 'workspace:*' },
    devDependencies: {
      '@broca/features': 'workspace:*',
      '@types/node': '^24.19.4',
      '@vitejs/plugin-vue': '^6.0.4',
      '@vue/test-utils': '^2.6.0',
      jsdom: '^30.1.3',
      vite: '^7.3.1',
      vitest: '^4.0.18',
      vue: '^3.5.28',
      'vue-tsc': '^3.2.5',
    },
    peerDependencies: { vue: '^3.5.0' },
  }
  return `${JSON.stringify(pkg, null, 2)}\n`
}

const TSCONFIG = `${JSON.stringify(
  {
    extends: '../../tsconfig.base.json',
    compilerOptions: { allowImportingTsExtensions: true, types: ['vite/client', 'node'] },
    include: ['src/**/*.ts', 'src/**/*.vue'],
  },
  null,
  2,
)}\n`

function viteConfig({ id, external }) {
  const pascalName = pascal(id)
  // 两种模式的产物契约不一样，不能共用一份 config：
  //
  // * builtin：宿主直接引用 `src/frontend/index.ts`，`dist/` 只是「能不能独立编译」
  //   的门禁证据，es + iife 都留着无害。
  // * external：`dist/` 里的**那个文件**会被 `pnpm build:extensions` 拷进
  //   `public/extensions/<id>/`，再由加载器当普通 `<script>` 注入 —— 所以
  //   (a) 必须产出清单里 `entry` 写的那个文件名（`index.js`，不是 `index.iife.js`），
  //   (b) 只能是自包含的 iife（`<script>` 没有 import 图），
  //   (c) **不能**把宿主包列进 `external`：iife 的 external 会被改写成对全局变量的
  //       引用，而 `Vue` / `BrocaUI` 这类全局根本不存在 —— 产物能过所有断言，却在
  //       注入时炸掉。运行时一律用 `ctx.vue` / `ctx.ui`；万一真把 Vue 打进来了，
  //       `build-web-extensions.mjs` 的 `BUNDLED_VUE_RUNTIME` 断言会直接让构建失败。
  const build = external
    ? `  build: {
    lib: {
      entry: 'src/frontend/index.ts',
      // iife 必须给 name（产物不导出模块）；文件名固定为清单里的 entry。
      formats: ['iife'],
      name: 'BrocaExt${pascalName}',
      fileName: () => 'index.js',
    },
  },`
    : `  build: {
    lib: {
      entry: 'src/frontend/index.ts',
      formats: ['es', 'iife'],
      name: 'BrocaExt${pascalName}',
      fileName: (format) => \`index.\${format}.js\`,
    },
    rollupOptions: {
      // 内置扩展随宿主编译，宿主包沿用宿主的实例即可。
      external: ['vue', '@broca/ui', '@broca/features', '@broca/protocol'],
      // iife 形态必须声明外部依赖在运行时从哪个全局取（与仓库里其余 extensions 一致）；
      // 缺了它，一旦入口（例如经 EntryButton.vue）真的 import 了 vue，rollup 会因
      // "no output.globals for external module" 直接构建失败。
      output: {
        globals: {
          vue: 'Vue',
          '@broca/ui': 'BrocaUI',
          '@broca/features': 'BrocaFeatures',
          '@broca/protocol': 'BrocaProtocol',
        },
      },
    },
  },`

  return `import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * 扩展产物的构建（\`loading: "${external ? 'external' : 'builtin'}"\`）。
${external
  ? ` *
 * 产物 \`dist/index.js\`（自包含 iife）由 \`pnpm build:extensions\` 拷进
 * \`broca-web/frontend/public/extensions/${id}/\`，由运行时加载器注入。`
  : ` *
 * 宿主直接引用 \`src/frontend/index.ts\`；这里的 \`dist/\` 只是「能不能独立编译」的门禁证据。`}
 *
 * 运行时**不要** import \`vue\` / \`@broca/*\`：用 \`ctx.vue\` / \`ctx.ui\` / \`ctx.features\`。
 */
export default defineConfig({
  plugins: [vue()],
${build}
})
`
}

function vitestConfig({ id }) {
  return `import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, mergeConfig } from 'vitest/config'
import rootConfig from '../../vitest.config'

/**
 * **只用于** \`pnpm --filter @broca/ext-${id} test\` 单跑；CI 走根 \`vitest.config.ts\`
 * 自动生成的 \`ext-${id}\` project（同一批测试被两套配置驱动时，覆盖率分子会被算两次）。
 */
const { projects: _projects, coverage: _coverage, ...sharedTest } = rootConfig.test ?? {}

export default mergeConfig(
  defineConfig({ plugins: [vue()] }),
  defineConfig({
    test: {
      ...sharedTest,
      name: 'ext-${id}',
      root: fileURLToPath(new URL('.', import.meta.url)),
      include: ['src/**/*.test.ts'],
      environment: 'jsdom',
      css: true,
    },
  }),
)
`
}

function readme({ id, name, external }) {
  return `# @broca/ext-${id} — ${name}

> ${external ? '外部扩展（`loading: "external"`）：构建产物由运行时加载器注入，不需要重编宿主。' : '内置扩展（`loading: "builtin"`）：随宿主一起编译。'}
> 契约与两条接入路径见 [\`docs/extensions-development.md\`](../../../docs/extensions-development.md)。

## 它做什么

在聊天页右上角（\`header-actions\` 槽）挂一个按钮，点击后 toast 一条消息。

## 开发

\`\`\`bash
pnpm --filter @broca/ext-${id} test        # 扩展自己的单测
pnpm --filter @broca/ext-${id} build       # 库构建（host 引用源码，只是编译门禁）
${
  external
    ? 'pnpm build:extensions                    # 产物进 broca-web/frontend/public/extensions/'
    : 'pnpm --filter frontend dev               # 宿主热更新（扩展随宿主编译）'
}
\`\`\`

## 后端

\`backend/extension.py\`（**不要放 \`src/backend/\`**：生产部署的 rsync 会排除 \`src/\`）。
导出 \`router\`，宿主会把它 include 到 \`/api\` 下；可在 \`extension.json\` 的
\`backend.prefix\` 里加前缀。停用扩展需要重启后端。
${
  external
    ? `
## 样式

外部扩展的产物是自包含 iife，**不能** import \`.vue\`（\`.vue\` 编译后会 import \`vue\` 的
渲染辅助函数，等于打进第二份 Vue 运行时）。需要 UI 就用 \`ctx.ui\`，样式写
\`var(--broca-*)\` token，约束见 [\`docs/frontend-extension-development.md\`](../../../docs/frontend-extension-development.md) §4。
`
    : `
## 样式

\`src/frontend/EntryButton.vue\` 是样式合规的参考实现：只用 \`var(--broca-*)\` token，
不写裸 hex / px（含 \`font:\` 简写与内联 \`style\`），面板用 \`@broca/ui\` 的 \`<UiPanel>\`，
差异化覆写 \`--broca-panel-*\` 而不是复制一份 CSS。改完跑：

\`\`\`bash
node scripts/frontend/verify-style-contract.mjs   # 硬编码门禁（也在 pnpm verify:static 里）
\`\`\`

完整契约见 [\`docs/frontend-extension-development.md\`](../../../docs/frontend-extension-development.md) §4。
`
}`
}

const ENV_DTS = `/// <reference types="vite/client" />

// 扩展入口会 import 自己的 \`extension.json\`（唯一清单）；\`resolveJsonModule\` 已在
// \`tsconfig.base.json\` 打开。这个文件同时让 \`.vue\` 单文件组件在类型层可用。
declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
`

function indexTs({ id, external }) {
  if (external) {
    return `/**
 * 外部扩展入口 —— 由运行时加载器以 <script> 注入。
 *
 * 没有 import 图可用，唯一把模块交回宿主的方式是握手：
 * \`window.__brocaExtensionHost.register(<id>, module)\`（id 必须与 \`extension.json\` 一致，
 * 否则加载器把这次注入判成 \`failed: id mismatch\`）。
 *
 * 另外：这里**不 import** \`vue\` / \`@broca/*\` 的运行时（只用 \`import type\`），
 * 否则产物里会出现第二份 Vue，或者引用宿主根本没定义的全局。
 */
import type { ExtensionModule } from '@broca/features'
import { activate } from './activate'

export const extension: ExtensionModule = { activate }

window.__brocaExtensionHost?.register('${id}', extension)
`
  }
  return `/**
 * 内置扩展入口 —— 宿主静态 import（\`main.ts\` 里三行），随宿主一起编译。
 *
 * \`extension.json\` 是唯一清单，导入后立刻用 \`parseExtensionManifest\` 校验：
 * 清单写错时应该在这里编译/启动期就失败，而不是运行时静默少一个贡献点。
 */
import { parseExtensionManifest, type ExtensionModule } from '@broca/features'
import declaration from '../../extension.json'
import { activate } from './activate'

export const manifest = parseExtensionManifest(declaration)

export { activate }

export const extension: ExtensionModule = { activate }
`
}

/**
 * 脚手架里唯一的 `.vue`：既是「点一下按钮」的示例，也是**样式合约的模板**。
 *
 * 三条硬约束（`scripts/frontend/verify-style-contract.mjs` 会在 `pnpm verify:static` 里查）：
 *
 * 1. **只用 token**：颜色 / 字号 / 间距 / 圆角 / 阴影一律 `var(--broca-*)`，
 *    取值只声明在 `packages/ui/src/tokens/tokens.css` 与 `themes/*`。
 * 2. **消费处禁裸 hex / px**：包括 `font:` 简写里的字号分量和模板里的内联
 *    `style="padding: 8px"` —— 两种写法都在门禁扫描面内。
 * 3. **面板用 `<UiPanel>`**（`@broca/ui`）：带标题栏的面板别自己复刻，
 *    要做差异化就覆写 `--broca-panel-*` 组件级 token，而不是抄一份 CSS。
 *
 * 另外永远不写 `var(--broca-x, 兜底值)`：`tokens.css` 必然随 `@broca/ui` 一起加载，
 * fallback 只会把「token 名拼错」藏起来。
 */
const entryButtonVue = ({ name }) => `<script setup lang="ts">
/**
 * ${name} 的入口按钮 —— 也是**样式合规的参考实现**。
 *
 * 三条硬约束（\`pnpm verify:static\` 里的 \`verify-style-contract.mjs\` 会查）：
 *
 * 1. **只用 token**：颜色 / 字号 / 间距 / 圆角 / 阴影一律 \`var(--broca-*)\`；
 *    取值只声明在 \`packages/ui/src/tokens/tokens.css\` 与 \`themes/*\`（声明处）。
 * 2. **消费处禁裸 hex / px**：\`color: #ff0000\`、\`padding: 8px\`、\`font: 600 12px/1.4 …\`
 *    以及模板里的 \`style="padding: 8px"\` 都会让门禁变红。
 * 3. **面板用 \`<UiPanel>\`**（\`@broca/ui\`）：带标题栏的面板不要自己复刻；
 *    差异化用 \`--broca-panel-*\` 组件级 token 覆写，而不是复制一份 CSS。
 *
 * 也不要写 \`var(--broca-x, 兜底值)\`：\`tokens.css\` 必然随 \`@broca/ui\` 加载，
 * fallback 只会把拼错的 token 名藏起来。
 */
defineProps<{ label: string }>()
const emit = defineEmits<{ greet: [] }>()
</script>

<template>
  <button class="broca-ext-entry-button" type="button" @click="emit('greet')">
    {{ label }}
  </button>
</template>

<style scoped>
/* 全部经 token 表达形状。注意连边框宽度也不写字面量：用阴影做分层。 */
.broca-ext-entry-button {
  display: inline-flex;
  align-items: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-1) var(--broca-space-3);
  border: 0;
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-primary);
  box-shadow: var(--broca-shadow-sm);
  color: var(--broca-color-primary-contrast);
  font: var(--broca-font-medium) var(--broca-text-sm) / 1.4 var(--broca-font-sans);
  cursor: pointer;
  transition: background var(--broca-transition-fast);
}

.broca-ext-entry-button:hover {
  background: var(--broca-color-primary-strong);
}

.broca-ext-entry-button:focus-visible {
  outline: none;
  box-shadow: var(--broca-focus-ring);
}
</style>
`

function activateTs({ name, external }) {
  const header = `/**
 * 激活逻辑：往聊天页右上角的 \`header-actions\` 槽挂一个按钮。
 *
 * 一律用 \`ctx.vue\`，不要 \`import { h } from 'vue'\`：扩展必须复用宿主那一份 Vue 实例
 * ${
   external
     ? '（外部扩展的产物是自包含 iife —— 静态 import 会把整个运行时打进产物，组件渲染一次就不再更新）。'
     : '（静态 import 在 iife 产物里要额外解析全局，两处实例不一致时组件静默不更新）。'
 }
 */
import type { ExtensionContext } from '@broca/features'
`
  if (external) {
    return `${header}
export function activate(ctx: ExtensionContext): void {
  ctx.contributions.slot(
    'header-actions',
    () =>
      ctx.vue.h(
        'button',
        {
          type: 'button',
          'data-testid': \`\${ctx.manifest.id}-entry\`,
          onClick: () => ctx.notify('info', '${name}：来自扩展的问候'),
        },
        '${name}',
      ),
    { id: 'header-entry' },
  )
}
`
  }
  return `${header}${`import EntryButton from './EntryButton.vue'
`}
export function activate(ctx: ExtensionContext): void {
  ctx.contributions.slot(
    'header-actions',
    () =>
      ctx.vue.h(EntryButton, {
        label: '${name}',
        'data-testid': \`\${ctx.manifest.id}-entry\`,
        onGreet: () => ctx.notify('info', '${name}：来自扩展的问候'),
      }),
    { id: 'header-entry' },
  )
}
`
}

function activateTest({ id }) {
  return `/**
 * \`activate()\` 的最小契约：只贡献一个 \`header-actions\` 槽，且贡献可撤销。
 *
 * 这里用受控 ctx 替身而不是真的宿主：单测只关心「扩展做了什么贡献」，
 * 宿主的生命周期（激活/停用/失败隔离）由 \`@broca/features\` 自己的测试覆盖。
 */
import { describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import type { ExtensionContext } from '@broca/features'
import { activate } from './activate'

function context(): { ctx: ExtensionContext; slot: ReturnType<typeof vi.fn> } {
  const slot = vi.fn(() => ({ dispose() {} }))
  const ctx = {
    extensionId: '${id}',
    manifest: { id: '${id}', name: '${id}', version: '0.1.0', apiVersion: 1, loading: 'builtin' },
    host: 'web',
    vue,
    contributions: { slot },
    notify: vi.fn(),
  } as unknown as ExtensionContext
  return { ctx, slot }
}

describe('${id} extension', () => {
  it('contributes one header-actions entry', () => {
    const { ctx, slot } = context()

    activate(ctx)

    expect(slot).toHaveBeenCalledTimes(1)
    expect(slot.mock.calls[0]?.[0]).toBe('header-actions')
  })

  it('the contribution handle is a disposable (deactivating removes it)', () => {
    const { ctx, slot } = context()

    activate(ctx)

    const handle = slot.mock.results[0]?.value as { dispose?: unknown } | undefined
    expect(typeof handle?.dispose).toBe('function')
  })
})
`
}

const BACKEND_PY = `"""示例扩展的后端占位（**不要放 \`src/backend/\`**：生产部署的 rsync 排除 \`src/\`）。

契约（见 \`docs/extensions-development.md\`）：

- 模块级 \`router: APIRouter\`：扩展宿主把它 include 到 \`/api\` 下；
  \`extension.json\` 的 \`backend.prefix\`（如 \`/session\`）会成为额外前缀。
- 可选 \`startup()\` / \`shutdown()\`：随应用 lifespan 一起调用。
- 停用扩展需要重启后端 —— 路由只在启动时装配。
"""

from fastapi import APIRouter

router = APIRouter()


@router.get("/ping")
async def ping() -> dict[str, bool]:
    """最小可用端点：\`GET /api/ping\`（未声明 backend.prefix 时无额外前缀）。"""
    return {"pong": True}
`

function buildFiles(options) {
  return {
    'extension.json': extensionJson(options),
    'package.json': packageJson(options),
    'tsconfig.json': TSCONFIG,
    'vite.config.ts': viteConfig(options),
    'vitest.config.ts': vitestConfig(options),
    'README.md': readme(options),
    'src/frontend/env.d.ts': ENV_DTS,
    'src/frontend/index.ts': indexTs(options),
    'src/frontend/activate.ts': activateTs(options),
    'src/frontend/activate.test.ts': activateTest(options),
    ...(options.external ? {} : { [ENTRY_BUTTON_FILE]: entryButtonVue(options) }),
    'backend/extension.py': BACKEND_PY,
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.id === undefined) fail('缺少扩展 id', ['用法: pnpm gen:extension <id> --name=<展示名> [--external]'])
  if (!ID_PATTERN.test(options.id)) {
    fail(`非法扩展 id "${options.id}"`, ['规则: ^[a-z][a-z0-9-]{1,31}$（小写字母开头，只含小写字母/数字/连字符）'])
  }
  const name = options.name ?? options.id
  const target = path.join(options.root, options.id)
  if (fs.existsSync(target)) {
    fail(`目录已存在，拒绝覆盖: ${target}`, ['换一个 id，或先手动删除该目录'])
  }

  const files = buildFiles({ ...options, name })
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(target, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }

  const pkg = `@broca/ext-${options.id}`
  const fileCount = Object.keys(files).length
  console.info(`${PREFIX} 已生成 ${fileCount} 个文件 → ${target}`)
  console.info('下一步：')
  console.info('  1. pnpm install')
  console.info(`  2. pnpm --filter ${pkg} build`)
  console.info('  3. pnpm build:extensions')
  if (options.external) {
    console.info(`  4. 刷新页面即出现该扩展（无需重编宿主）；产物在 broca-web/frontend/public/extensions/${options.id}/`)
  } else {
    console.info('  4. 在宿主 main.ts 里静态装配（见 docs/extensions-development.md「内置扩展」）')
  }
  console.info('  5. 样式只写 var(--broca-token)：改完跑 node scripts/frontend/verify-style-contract.mjs')
}

// 既做 CLI，也允许被 guard 测试直接 import（只取 GENERATED_FILES 与模板校验）。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
