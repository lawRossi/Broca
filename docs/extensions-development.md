# 扩展开发指南（Extension Platform v1）

> 面向「要加一个扩展」的人。所有命令都在**仓库根**执行。
> 这份文档描述的是 `extensions/` 这一套**前端 + 后端扩展平台**；Broca 核心的
> Python 组件插件是另一套机制（见 [插件开发指南](plugin-development-guide.md) 与 §1 的区分表）。
> 契约的唯一事实源是代码：`packages/features/src/extensions/contract.ts`（前端）、
> `broca-web/backend/app/extensions/`（后端）。文档与代码不一致时，**以代码为准并提 issue**。

目录

- [0. 三十秒速览](#0-三十秒速览)
- [1. 目录布局，以及与 `examples/plugins/` 的区别](#1-目录布局以及与-examplesplugins-的区别)
- [2. `extension.json` 字段表](#2-extensionjson-字段表)
- [3. 六个前端贡献点与撤销语义](#3-六个前端贡献点与撤销语义)
- [4. `ExtensionContext` API](#4-extensioncontext-api)
- [5. 两条接入路径：内置 vs 外部](#5-两条接入路径内置-vs-外部)
- [6. 后端扩展契约](#6-后端扩展契约)
- [7. 启停：真源、生效时机与状态文件](#7-启停真源生效时机与状态文件)
- [8. 安全边界](#8-安全边界)
- [9. 失败隔离与状态三态](#9-失败隔离与状态三态)
- [10. 共享运行时与单实例约定](#10-共享运行时与单实例约定)
- [11. 新增扩展 5 步流程与 CI 分档](#11-新增扩展-5-步流程与-ci-分档)
- [12. 新增一个宿主（adding a host）](#12-新增一个宿主adding-a-host)

## 0. 三十秒速览

```bash
pnpm gen:extension my-thing --name "我的扩展"     # 生成 12 个文件（内置）
pnpm gen:extension my-thing --name "我的扩展" --external   # 或者：运行期加载，不重编宿主
pnpm install
pnpm --filter @broca/ext-my-thing test           # 扩展自己的单测
```

一条扩展由**一个清单 + 一个前端入口 +（可选）一个后端入口**组成；它能做的一切都要通过
`ExtensionContext`，不能自己去摸宿主内部。

## 1. 目录布局，以及与 `examples/plugins/` 的区别

```text
extensions/<id>/                 # 目录名必须 == extension.json 的 id
├── extension.json               # 唯一清单（两端共用）
├── package.json                 # workspace 包 @broca/ext-<id>
├── tsconfig.json
├── vite.config.ts               # 产物契约见注释（内置 es+iife / 外部 自包含 iife）
├── vitest.config.ts             # 只用于 --filter 单跑；CI 走根 vitest.config.ts
├── README.md
├── src/frontend/
│   ├── env.d.ts
│   ├── index.ts                 # 入口：导出 extension（内置）/ register（外部）
│   ├── activate.ts              # 激活逻辑：注册贡献点
│   └── activate.test.ts
└── backend/                     # 可选：后端部分（可以多文件，见 §6）
    ├── extension.py             # 入口：router / 可选 ws_router / startup / shutdown
    ├── <helper>.py              # 实现细节：用 load_sibling_module 加载，不污染 sys.path
    └── tests/
```

**两个必须记住的位置约定**

1. **后端代码放 `backend/`，不要放 `src/backend/`。** 生产部署的 rsync 会排除 `src/`，
   放错位置时 dev / pytest 全绿、安装到生产后后端路由全 404。
2. **`extensions/<id>/` 的目录名必须等于 `extension.json` 的 `id`**（正则
   `^[a-z][a-z0-9-]{1,31}$`）。两处不一致时前后端都会拒绝加载 —— 这是刻意的，因为
   宿主靠目录名找清单、靠清单找入口。

> **扩展的配置不在这个目录里**，也不在 `configs.json` 里：运行期配置由平台统一放在
> `<configs.json 同目录>/extensions/<id>/configs.json`（见 §6「扩展配置」）。仓库里的
> `extensions/<id>/` 是**代码**，用户机器上的 `extensions/<id>/configs.json` 是**配置**。

**与 `examples/plugins/` 不是同一套机制**

| | `extensions/<id>/`（本文） | `examples/plugins/`（核心组件插件） |
|---|---|---|
| 扩展什么 | **产品功能**：聊天页入口、弹窗、整页、后端路由 | **Broca 核心组件**：LLM 客户端、工具执行器、通信器、上下文压缩器等 22 个 ABC |
| 装配方式 | `@broca/features` 的 `ExtensionHost`（前端）+ `app/extensions/host.py`（后端） | `broca.components.ComponentRegistry`（entry point + `.broca/components.json` override） |
| 语言/运行时 | TypeScript（Vue）+ Python FastAPI router | 纯 Python（ABC 子类） |
| 生效方式 | 前端刷新即生效；后端**运行期装卸**（`PUT` 启用即挂、停用即摘，无需重启） | 需重启进程 |
| 文档 | 本文件 | [插件开发指南](plugin-development-guide.md) |

## 2. `extension.json` 字段表

```json
{
  "id": "message-search",
  "name": "消息搜索",
  "version": "1.0.0",
  "apiVersion": 1,
  "loading": "builtin",
  "hosts": ["web", "vscode"],
  "description": "聊天页 🔍 打开消息搜索弹窗",
  "author": "broca",
  "requires": ["clipboard"],
  "backend": { "entry": "backend/extension.py", "prefix": "/session" }
}
```

| 字段 | 必填 | 语义与约束 |
|---|---|---|
| `id` | ✅ | `^[a-z][a-z0-9-]{1,31}$`，**必须等于目录名**。前后端共用这一个 id。 |
| `name` | ✅ | 展示名（设置页「扩展」列表里显示的就是它）。 |
| `version` | ✅ | `^\d+\.\d+\.\d+$`。 |
| `apiVersion` | ✅ | 正整数，**必须等于** `EXTENSION_API_VERSION`（当前 `1`）。不匹配时该扩展被判 `failed: host api mismatch (plugin X, host Y)`，**不注入、不激活**，其余扩展不受影响。这是唯一的版本协商点：加不兼容能力时必须递增它。 |
| `loading` | ✅ | `"builtin"` = 随宿主编译（宿主静态 `import`）；`"external"` = Web 运行期注入（`public/extensions/` + `index.json`）。 |
| `entry` | 仅 external | 相对路径、以 `.js` 结尾、不得含 `..` 或协议头。iife 产物，注入方式是普通 `<script>`。 |
| `style` | ❌ | 相对路径、以 `.css` 结尾；加载器在注入脚本**之前**插入 `<link rel=stylesheet>`。CSS 加载失败不算失败（只 `console.warn`）。**CSS 里只允许 `var(--broca-*)`**：裸 hex / 裸 px 会被 `node scripts/frontend/verify-style-contract.mjs`（也在 `pnpm verify:static` 里）判红 —— 约束与写法见 [`docs/frontend-extension-development.md` §4](./frontend-extension-development.md#4-新增组件--修改-token)。 |
| `requires` | ❌ | 能力位数组，取值只能来自 `@broca/ui` 的 `CAPABILITIES`：`nativeAudio` / `nativeFilePicker` / `treeView` / `diffEditor` / `clipboard` / `screenCapture`。缺失的能力会让扩展进 `unsupported`（**不报错**，因为「这个宿主没有这个能力」是正常状态）：宿主**根本不会调用** `activate()`，所以不要用「激活时 `ctx.notify('warn', …)`」来报告能力不足 —— 那会在每次刷新时弹一条 toast（截图扩展踩过这个坑）。 |
| `hosts` | ❌ | `["web"]` / `["vscode"]` / `["tui"]` 及其组合，默认 `["web","vscode"]`（**缺省不代表支持 `tui`**）。当前宿主不在列表里 → `unsupported`。加宿主见 §12。 |
| `description` / `author` | ❌ | 纯展示。 |
| `backend.entry` | ❌ | 相对路径、以 `.py` 结尾。**没有这个字段 = 纯前端扩展**，后端发现流程直接跳过它。 |
| `backend.prefix` | ❌ | 以 `/` 开头、不含 `..`。**只作用于 `router`（REST）**：扩展 router 的额外挂载前缀（如 `/session`）。**`ws_router` 不吃它**（WS 永远挂 `/api`，见 §6）。 |

清单由 `parseExtensionManifest()` 校验（纯函数，无 IO/DOM），报错形如
`[broca/extensions] invalid manifest.entry: must end with ".js", got "./index.iife.js"`。

## 3. 六个前端贡献点与撤销语义

```ts
import type { ExtensionContext } from '@broca/features'

export function activate(ctx: ExtensionContext): void {
  // 1) root —— 没有布局位置的整体挂载（遮罩、浮层）
  ctx.contributions.root(MyOverlay, { id: 'overlay' })

  // 2) slot —— 命名插槽；名字只能来自 @broca/ui 的 SLOT_NAMES 或 `tool-${string}`
  ctx.contributions.slot('header-actions', MyButton, { id: 'header-entry', order: -1 })

  // 3) screen —— 整页（仅 Web；无屏幕的宿主接受但忽略，绝不抛错）
  ctx.contributions.screen('files', FilesScreen, { id: 'files-screen' })

  // 4) chatAction —— 接管一个聊天消息动作，例如头部 🔍 派发的 'search'
  ctx.contributions.chatAction('search', () => { opened.value = true })

  // 5) component —— 覆盖一个 @broca/ui 组件 token（DiffViewer / AudioInput / …）
  ctx.contributions.component('DiffViewer', MyDiffViewer)

  // 6) theme —— 注册一个主题
  ctx.contributions.theme({ id: 'solarized', name: 'Solarized', tokens: { /* … */ } })
}
```

| 贡献点 | 签名 | 说明 |
|---|---|---|
| `root` | `root(component, { id?, order? })` | 全局挂载点，适合遮罩/浮层。 |
| `slot` | `slot(name, component, { id?, order? })` | 宿主自己的插槽渲染位。可用名字：`header` / `banner` / `left` / `right` / `dialogs` / `message-actions` / `turn-footer` / `diff-viewer` / `header-actions`，另加动态 `tool-${name}`。`order` 升序渲染、同值保持注册顺序（稳定）。 |
| `screen` | `screen(name, component, { id? })` | 整页。宿主用 `<ExtensionScreen :scope="…" />` 绑上去，**组件自己声明那些 key 为 props**。VS Code 没有屏幕概念：调用是 no-op（不抛错），所以同一份代码两端都能跑。 |
| `chatAction` | `chatAction(name, handler)` | 接管一个消息动作名。没有注册者的动作是静默 no-op（主机不会因为「扩展没装」而报错）。 |
| `component` | `component(token, implementation)` | 覆盖组件 token。撤销时恢复**上一个实现**（没有则回到默认实现）。 |
| `theme` | `theme(definition)` | 注册主题；撤销时注销（正在使用时回退 `light`）。 |

**每一个贡献点都返回 `ExtensionDisposable`**，并且登记顺序被记录在宿主里：

- `deactivate(extensionId)` / 停用扩展 / `removeExtension(id)` 时，宿主按
  **LIFO（后注册先撤销）** 依次执行 disposer，再兜底清掉该扩展**残留**的所有贡献
  （某个 disposer 抛错也不会留下半块 UI）。
- `dispose()` 必须幂等：同一份代码可能被调用两次（先按 LIFO，再兜底）。
- 组件贡献的最终清理是组件卸载 —— 不要自己 `app.unmount()`。

**组件 token 挂载点（`AudioInput` 是唯一在用的例子）**：核心组件不通过 props 接收平台实现，
而是问注册表「现在有没有人注册这个 token」——

```ts
// packages/features/src/components/input/ChatInput.vue
const registry = inject(BrocaRegistryKey, defaultRegistry) // defaultRegistry 只服务单测
const AudioInputImpl = useComponentToken(registry, 'AudioInput') // ComputedRef<Component | null>
```

```vue
<component :is="AudioInputImpl" v-if="AudioInputImpl" @text="appendVoiceText" @recording="…" />
<span v-else data-testid="voice-hidden" />
```

三条由 `useComponentToken` + `ComponentRegistry.revision` 保证的性质（都有回归用例）：

1. **运行期撤销立即生效**：`register`/`unregister` 会 bump 内部 revision，已挂载的组件在下一次
   求值就看到 `null`，**不需要刷新或重新 mount**（`chatInput.voiceToken.test.ts`）；
2. **`get()` 语义不变**：`resolve()` 仍回退 `DEFAULT_COMPONENTS`（总得渲染点什么），
   `useComponentToken` 则返回 `null` —— 「没有实现」与「渲染占位」是两件事；
3. **宿主必须注入自己的 registry**（`createBrocaPlugin({ extensions })` 或 `extensions.*.registry`），
   否则注入到的是单测兜底的 `defaultRegistry`，表现为「扩展激活了但 UI 不出现」。

被挂载的组件必须自己释放资源：`unregister` 会卸载它，组件在 `onUnmounted` 里 `stop()`（`AudioInput`
即如此）；**父组件**若还要主动清理，用 `onBeforeUnmount` —— Vue 在卸载子树时就把模板 ref 置空，
等到父组件的 `onUnmounted` 再调 ref 上的方法是静默无效的。

## 4. `ExtensionContext`

`activate(context)` 拿到的就是全部世界，扩展**不应**读任何全局。

| 成员 | 类型 | 用途 |
|---|---|---|
| `manifest` | `ExtensionManifest` | 规范化后的清单（`id`/`name`/`version`/…）。 |
| `extensionId` | `string` | 等于 `manifest.id`，日志与 `data-testid` 用它。 |
| `host` | `'web' \| 'vscode'` | 当前宿主。**尽量别用它分支**：能力差异请用 `requires` 或 `platform.capabilities`。 |
| `vue` | `typeof import('vue')` | 宿主那一份 Vue（`h`/`ref`/`computed`…）。外部扩展**必须**用它，不能 `import 'vue'`。 |
| `ui` | `typeof import('@broca/ui')` | 宿主那一份 `@broca/ui`（`UiButton`、`toast`、`ComponentRegistry`…）。 |
| `features` | `typeof import('@broca/features')` | 宿主那一份 `@broca/features`。 |
| `platform` | `PlatformContext` | 端口层，**8 个成员**（与 `packages/protocol/src/ports/platform.ts` 逐字对应）：`platform`（平台标识）、`apiClient`（协议表 op）、`realtime`（socket 事件）、`hostBridge`（宿主原生能力）、`http`（**扩展取自己数据的唯一出网端口**，见 `docs/frontend-extension-development.md` §6）、`storage`、`feedback`、`capabilities`。 |
| `navigation` | `NavigationPort` | 宿主无关的路由跳转。 |
| `contributions` | `ExtensionContributions` | 见 §3。 |
| `notify` | `(type, message) => void` | `'info' \| 'warn' \| 'error' \| 'success'`；Web 落成 toast，VS Code 落成原生提示。 |
| `onDispose(fn)` | `void` | 注册清理回调（LIFO 执行）。异步资源的收尾放这里。 |

> **内置 vs 外部，`ui`/`features` 的取法不同**：内置扩展可以（也建议）直接
> `import { UiButton } from '@broca/ui'`——那能被打包器 tree-shake；`ctx.ui` / `ctx.features`
> 是给运行期注入的 bundle 用的（它们在第一个外部 bundle 注入前才被挂上共享运行时，
> 提前读取会抛 `host runtime globals missing`）。

## 5. 两条接入路径：内置 vs 外部

### 5.1 内置（`loading: "builtin"`）

宿主**静态** `import` 源码，随宿主一起编译，首屏就有，无网络依赖。

Web 端只有三步（`broca-web/frontend/src/main.ts` 已固定成型）：

```ts
// 1) 静态 import 入口与清单
import { extension as myThing, manifest as myThingManifest } from '@broca/ext-my-thing'

// 2) 在 activateBuiltins() 里加一行（顺序即渲染顺序）
await extensions.activate(myThing, myThingManifest)
```

3. 根组件里的插槽/屏幕渲染位已经存在（`<ExtensionSlot>` / `<ExtensionOutlet />` /
   `<ExtensionScreen>`），**不需要**改模板。

`package.json` 的 `main` / `types` / `exports` 必须指向 `src/frontend/index.ts`
（宿主引用源码，而不是 `dist/`）。VS Code webview 同理：在
`broca-vscode/src/webview/src/main.ts` 里加同样的两行。

加进 `activateBuiltins()` 就自动获得启停能力（无需额外代码）：宿主的 `enabled` 策略来自
启动门控（见 §7「启动时生效」），用户停用后这一行 `activate()` 直接返回 `false`，
既不注册贡献也不会先渲染再消失。

### 5.2 外部（`loading: "external"`）——不重编宿主

```bash
pnpm gen:extension my-thing --name "我的扩展" --external   # 清单里 entry: "./index.js"
pnpm install
pnpm --filter @broca/ext-my-thing build                    # 产物 dist/index.js（自包含 iife）
pnpm build:extensions                                      # → public/extensions/my-thing/ + index.json
# 刷新页面：扩展出现，宿主一个字节都没重编
```

`build:extensions`（`scripts/frontend/build-web-extensions.mjs`）做的事，按顺序：

1. 枚举 `extensions/*/extension.json`，**每个都构建**（新增目录自动进入门禁，不用改 CI）；
2. 只把 `loading: "external"` 的 `dist/` **连同 `extension.json`** 复制到
   `broca-web/frontend/public/extensions/<id>/`；
3. 断言入口里没有 Vue 运行时（`__v_isRef` 等）、没有残留 `import`、体积不超过
   `--max-size`（默认 300 KB）；
4. 重写 `public/extensions/index.json` = `{"extensions":["<id>", …]}`（按 id 升序，
   空清单就是 `{"extensions":[]}` 这一行）。

外部扩展的入口长这样（`gen-extension --external` 生成的就是它）：

```ts
import type { ExtensionModule } from '@broca/features'
import { activate } from './activate'

export const extension: ExtensionModule = { activate }
window.__brocaExtensionHost?.register('my-thing', extension)   // id 必须与清单一致
```

加载器（`broca-web/frontend/src/extensions/loader.ts`）的发现顺序：
`GET extensions/index.json` → 逐个 `GET extensions/<dir>/extension.json` → 校验 →
插入 `<link>`(style) → 插入 `<script>`(entry) → 取回 `register()` 的模块 →
交给 `ExtensionHost.activate()`（与内置**同一条**激活路径）。

**`index.json` 不要手写**：它由 `build:extensions` 生成。手工调试时可以临时改它
（这也是「移除即消失」的最快验证方式）。

## 6. 后端扩展契约

```python
# extensions/my-thing/backend/extension.py   ← 不要放 src/backend/
from fastapi import APIRouter

router = APIRouter()        # 必须叫 router，类型必须是 APIRouter


@router.get("/ping")        # 最终路径 = /api + (backend.prefix) + /ping
async def ping() -> dict[str, bool]:
    return {"pong": True}


async def startup() -> None:   # 可选；随应用 lifespan 调用，异常被隔离
    ...


async def shutdown() -> None:  # 可选
    ...


# 可选：WebSocket 端点（见本节的「ws_router」小节）
# ws_router = APIRouter()
```

| 约定 | 说明 |
|---|---|
| 模块名/加载方式 | 按**文件路径**加载（`spec_from_file_location`，模块名 `broca_ext_<id 下划线化>`），因此目录名带连字符也没问题；每次 `load()` 都丢弃 `sys.modules` 里的旧模块重新执行。 |
| `router` | 必须是 `APIRouter` 实例。**不要**自带 `/api` 前缀（宿主统一挂到 `/api`）；`backend.prefix` 用于 `/session` 这类公共前缀。 |
| `ws_router` | 可选，`APIRouter` 实例。**固定挂 `/api`、不吃 `backend.prefix`、不带 `verify_token`** —— 见下面「ws_router」。 |
| `startup()` / `shutdown()` | 可选、可同步可异步；异常只影响该扩展（记 warning，其余照常）。`startup()` **不要阻塞、不要抛**。 |
| 发现根目录 | 显式 `BROCA_EXTENSIONS_DIR` 优先；否则 dev 仓库 `<repo>/extensions`（以 `pnpm-workspace.yaml` 为标记）、生产 `<broca_home>/web/extensions`。启动日志会打印实际用的目录与状态文件路径。 |
| 停用生效 | **运行期装卸**：启用即挂、停用即摘，同一个 `FastAPI` 实例上下一次请求就 404 / 200，无需重启后端。`PUT /api/extensions/{id}` 的响应恒带 `restartRequired: false`；装载失败时 `applied: false` + `error` 说明原因（状态文件不回滚，与启动期「已启用但 import 失败」同语义）。**前提：单进程后端** —— 多 worker 时 `PUT` 只命中一个 worker，那时才需要重启（见下方「单进程前提」）。 |
| 纯前端扩展 | 清单里不写 `backend.entry` 即可，后端发现流程会跳过它。 |

### 6.1 多文件后端扩展：`load_sibling_module`

实现不要全塞进 `extension.py`。用平台提供的加载器按**入口同目录**取兄弟模块：

```python
# extensions/my-thing/backend/extension.py
from fastapi import APIRouter

from app.extensions.host import load_sibling_module

config = load_sibling_module(__file__, "config")      # → backend/config.py
worker = load_sibling_module(__file__, "worker")      # → backend/worker.py

router = APIRouter()

@router.get("/ping")
async def ping() -> dict[str, object]:
    return config.load()
```

```python
# extensions/my-thing/backend/config.py
DEFAULTS = {"greeting": "hello"}

def load() -> dict[str, object]:
    ...
```

| 约束 | 为什么 |
|---|---|
| 兄弟模块名进 `sys.modules` 时带固定前缀 `broca_ext_sibling_<name>` | 不污染顶层命名空间，也不会和 `app.*` / 第三方模块撞名。 |
| `name` 要在一个进程内**唯一**（两个扩展各有一个 `config.py` 会用同一个模块名） | 需要真正隔离时把扩展特征写进 `name`（`feishu_bridge_config`），或者把逻辑留在脚本级变量里。 |
| **每次调用都重新执行模块代码**（绕开 `__pycache__`） | 「改文件 → 重新加载 → 真的换实现」必须成立（测试与 dev 重载依赖它）。所以把结果缓存成模块级变量，**不要**放进热路径反复调用。 |
| 加载失败抛 `ImportError` | 由扩展自己隔离（或干脆不捕获，`ExtensionHost` 会记 error 并跳过这个扩展，其余扩展照常）。 |

> ⚠️ **入口模块顶层不要 import 可选依赖。** 例如 `import lark_oapi` 写在
> `extension.py` / `feishu_ws.py` 的顶层时，没装这个包的机器上整个模块 import 失败 →
> `router` 根本不装配 → 你的 `/status` 端点变成 404（而不是"报告缺依赖"）。
> 把可选依赖的 import **放进运行时的函数里**（`def start(): import xxx`），
> 并在 `startup()` 里把它当作「配置/依赖不满足」的一种优雅降级。

### 6.2 扩展配置：`load_extension_config`

扩展的**运行期配置**（凭据、模型参数…）不进 `configs.json`，用平台统一入口读写：

```python
from app.extensions.config import load_extension_config, save_extension_config

DEFAULTS: dict[str, object] = {          # 唯一真相：键集合 + 类型 + 默认值
    "app_id": "",
    "app_secret": "",
    "dedup_max": 512,
    "socketio_url": "",                  # 空 = 取系统配置
}

cfg = load_extension_config("my-thing", DEFAULTS)   # 默认值 + 用户文件覆盖
```

| 项 | 规则 |
|---|---|
| 路径 | `<configs.json 同目录>/extensions/<id>/configs.json`（**位置与文件名都统一**，由 `extension_config_path(id)` 给出）；`configs.json` 未配置时回退 `~/.broca/configs/extensions/<id>/configs.json`。**没有新增环境变量** —— 换位置就换 `configs.json` 的位置。 |
| 优先级 | **用户文件 > `DEFAULTS`**。`DEFAULTS` 同时是键白名单与类型声明，文件里多出来的键一律丢弃并 warning（拼错的键不会静默"没生效"）。 |
| 首次运行 | **旧布局迁移**：文件不存在但旧布局 `<id>.json` 存在 → 把原文搬到新路径并删除旧文件（搬原文不解析，坏 JSON 也能迁移）；两者都不存在 → 按 `DEFAULTS` 原子落盘并记一条 info，用户马上能看到一份可编辑的模板。 |
| 坏文件 | JSON 损坏 / 顶层不是对象 → warning + 纯默认值；类型不符 → warning + 该键用默认值。**永不抛异常**。 |
| 写入 | `save_extension_config(id, values)`，走 `.tmp` + `os.replace`（原子），不会读到半个 JSON。 |
| 与启停的关系 | **配置 ≠ 启停状态**（见 §7）：启停是 `extensions.json`，配置是 `extensions/<id>/configs.json`。两件事分开，切换开关不会冲掉用户填的凭据。 |

> 仓库里 `broca-web/backend/extensions/<id>/configs.json` 是 **dev 占位配置**（git-tracked，
> 方便本地起服务就有可编辑的模板）；生产环境的真身是
> `~/.broca/configs/extensions/<id>/configs.json`。两者布局相同，只是根目录不同 ——
> 所以 `configs.json` 换位置这套机制在 dev 与生产是同一段代码。

### 6.3 `ws_router`：扩展提供 WebSocket 端点

```python
# extensions/my-thing/backend/extension.py
from fastapi import APIRouter, WebSocket

ws_router = APIRouter()

@ws_router.websocket("/asr/stream")     # 最终路径 = /api/asr/stream（没有 /my-thing！）
async def stream(websocket: WebSocket) -> None:
    await websocket.accept()
    # 鉴权自己做：query-param token + loopback 校验（HTTPBearer 不适用于 WS 握手）
    ...
```

| 规则 | 为什么 |
|---|---|
| **谁装配** | `app/main.py`（`mount_extension_ws_routers`），在 `api_router` 之后。`app/api/__init__.py` 只装配 `router`。 |
| **固定挂 `/api`，不吃 `manifest.prefix`** | WS URL 是被客户端**硬编码**的（VS Code 扩展宿主写死 `/api/asr/stream`，`@broca/protocol` 的 `ASR_STREAM_PATH` 也带 `/asr/stream`）。让 `prefix` 参与拼装，就没法让同一个扩展同时拥有 `/api/my-thing/status`（REST）与 `/api/asr/stream`（WS）。 |
| **不带 `verify_token`** | `HTTPBearer` 与 WebSocket 握手不兼容（握手没有 `Authorization` 头）。所以 **WS 路由必须自己鉴权**，否则就是一条对公网开放的通道。 |
| 导出成非 `APIRouter` | 只记一条 warning 并忽略该字段，扩展的 REST 路由照常装配。 |
| 缺省 | 没有 `ws_router` 的扩展不会产生任何 warning / 路由。 |

## 7. 启停：真源、生效时机与状态文件

| 面 | 内容 |
|---|---|
| 后端 API | `GET /api/extensions` → `{extensions: [{id, name, version, loading, hosts, description, enabled, error, has_backend, has_config}]}`（`has_config` = 磁盘上是否已有 `extensions/<id>/configs.json`，是设置页「配置」按钮显隐的唯一判定源，列表接口**只 stat 不创建**）；`PUT /api/extensions/{id}` body `{enabled: bool}` → `{id, enabled, restartRequired: false, applied, error}`（`restartRequired` 恒为 `false`，保留字段仅为向前兼容；`applied` 表示目标状态是否真的装到位，`error` 是装载失败原因 —— 纯前端扩展恒为 `applied: true` / `error: null`）；`GET /api/extensions/{id}/config` → `{id, path, content}`（原文，不解析）；`PUT /api/extensions/{id}/config` body `{content: string}` → `{id, path}`（非法 JSON / 顶层非对象 → 400，超 256 KiB → 413，**目标文件不存在 → 404 且不创建**，写入走 `.bak` 备份 + 原子替换）。**这些路由永远存在**（核心管理面，不受任何扩展启停影响），否则停用后就再也打不开了。 |
| 状态文件 | 与 `configs.json` 同目录的 `extensions.json`：`{"extensions":{"<id>":{"enabled":false}}}`。文件缺失/损坏 → 一律按「启用」处理并记 warning。写入走 tmp + `os.replace`。 |
| **扩展配置 ≠ 启停状态** | 启停是 `extensions.json`（用户点开关产生的），配置是 `extensions/<id>/configs.json`（用户手填的凭据/参数，见 §6.2）。**分开存**：切换开关不会冲掉用户填的内容，反过来也不会。 |
| 前端生效 | **立即**：`setEnabled(id,false)` 走 `registry.removeExtension()`，UI 在下一个 tick 消失（乐观更新，失败回滚并 toast）。 |
| **启动时生效** | 两个入口都在**建 `ExtensionHost` 之前**先取一次 `GET /api/extensions`（`resolveBootEnablement()`，`packages/features/src/extensions/enablement.ts`），把结果当作宿主的 `enabled` 策略 —— 被停用的内置扩展**从一开始就不激活**（不渲染，也不会先出现再消失）。**回归背景**：VS Code webview 曾经没有这一步，唯一的对账入口是「切进设置屏」，于是「停用消息统计」在 chat 里根本不生效，右侧栏的统计卡片一直在（一会话一 webview + `retainContextWhenHidden`，每次新面板重跑激活，所以看起来是永久的）。 |
| 后端生效 | **立即**：`PUT` 在运行期把该扩展的 REST / WS 路由挂上或摘掉，同一个进程下一次请求即 200 / 404，**无需重启后端**。失败时响应带 `applied: false` + `error`，设置页当场弹错并回滚开关。**前提是单进程后端**（见下）。 |
| 设置页 | 设置 → 扩展：每行显示名称/版本/来源（builtin/external）/宿主/后端徽标；**行尾开关就是启停状态本身**（开=已启用、关=已停用），不再额外渲染「已启用/已停用」徽标；只有 `failed` / `unsupported` 这类开关说不清的状态才补一枚徽标，`failed` 行同时显示失败原因；开关即 `PUT`。**有配置文件时**（`has_config` 为真）额外一个「配置」按钮：打开 JSON 编辑器直接编辑该插件的 `configs.json`（保存走原子写 + `.bak` 备份，前端先本地校验 JSON，坏 JSON 不发请求）；没有配置文件的扩展不显示该按钮。 |

启动门控（上表最后第二行）的失败方向是**「全开」**，三条一起才成立：

- 只有后端**明确**给出 `enabled: false` 的 id 会被拦下；
- 后端**没列出**的 id 一律视为启用 —— 后端是从目录发现扩展的（`BROCA_EXTENSIONS_DIR` 优先，
  否则 `<broca_home>/web/extensions`），目录配错时列表可能是空的，此时把「不在列表里」
  当停用会把**所有**内置扩展一起关掉；
- 请求失败 / 响应畸形 / 超过 `BOOT_ENABLEMENT_TIMEOUT_MS`（1200 ms）→ 返回「没有策略」，
  行为退回门控之前。首屏最多为此等**一次**往返，绝不等一个挂住的请求（VS Code 宿主侧的
  HTTP 超时是 30 s，首帧等不起）。

**单进程前提（运行期装卸的边界）**

「启用即挂、停用即摘」依赖一个前提：**后端是单进程**（当前的 supervisor 起的就是单进程
`uvicorn`）。机制上 `PUT` 改的是**本进程**的 `app.router.routes`，所以：

- 单进程 → 一次 `PUT` 覆盖全部流量，立即生效，无需重启；
- 多 worker（`uvicorn --workers N` / gunicorn）→ `PUT` 只命中其中一个 worker，其余 worker 的
  路由表不变，表现为「时好时坏」。这种部署下**多 worker 时需重启**（或把装配改成请求期懒挂载，
  本平台暂不做），`restartRequired` 字段为此保留。

门控**不是锁**：设置页的开关走 `host.setEnabled(id, true)` → `runActivate(entry, false)`，
绕过 `enabled` 策略，被门控掉的扩展随时可以手动打开。Web 端还把门控拿到的列表顺手交给
`syncFromBackend(list)`，整页只发**一次** `GET /api/extensions`；外置扩展的降级仍在那一趟里
完成（列表为 `undefined` 时它自己重发一次请求，顺带充当启动超时的重试）。

## 8. 安全边界

外部扩展是**同源、同权限、无沙箱**的代码，等价于「把一份 js 放进你自己的站点」：

- 它可以读你的 DOM、拿你的 token、发任何同源请求、改任何全局。**只安装可信来源的扩展。**
- **不支持远程 URL**：`entry` / `style` 必须是扩展目录内的相对路径（manifest 校验会拒绝
  带协议头或 `..` 的写法），宿主只从自己的 `public/extensions/` 目录取文件。
- 没有 iframe / Worker 隔离，没有 CSP 专属通道：如果需要沙箱，那属于另一个设计（本平台
  明确不做），不要把「扩展」当成本地不可信代码的执行容器。
- 加载器**不会**因为某个扩展坏掉而停止加载下一个，也不会把异常抛给宿主入口。

### 出网策略（Task 2.2）

上面这条「同源同权限」的具体后果是：**端口不是安全边界，只是约定**。

- **目的地钉死为宿主后端 `/api`**：`platform.http.get('/session/s1/stats')` 在 Web 上是
  `GET /api/...`，在 VS Code 上由扩展宿主代为执行（Bearer 只在宿主侧）。端口的常态是相对路径，
  绝对 URL / `//evil` / 含 `..` 段一律拒绝。
- **要调第三方 API → 走扩展自己的后端**（`backend/extension.py` 的 `router`，宿主统一挂在 `/api` 下），
  前端只打自己的宿主。服务端到服务端**没有 CORS** 问题，凭据留在扩展自己的
  `configs.json`（`ctx` 读不到、前端 bundle 也读不到）。先例：`extensions/feishu-bridge`
  （后端 `lark-oapi` 出向 WebSocket → `GET /api/feishu-bridge/status` 给前端）。
- **明确写清：这是约定，不是沙箱。** 端口不提供安全隔离 —— 扩展仍是同源同权限代码，能读 DOM、
  拿你自己的 token、发任何同源请求。`platform.http` 对宿主 `/api` **全量开放**（连
  `DELETE /session/{id}` 这类破坏性端点也能打）是**已知且接受的边界**：本端口买到的是
  「两端一份语义 + 可审计（出网都在宿主侧）」，越权面靠「只装可信扩展」约束。
- **绕过端口直接 `fetch` 会被拦下**：`extensions/**` 里的 `fetch(` / `axios` / `XMLHttpRequest` /
  `EventSource` 让 `pnpm verify:arch` 以该**文件路径**为违规项退出非零；`new WebSocket` 只白名单
  `extensions/voice-input/`（ASR 是流式协议，端口不支持）。

## 9. 失败隔离与状态三态

宿主为每个扩展维护一条状态（`ExtensionStateEntry`）：

| `status` | 含义 | 典型原因 |
|---|---|---|
| `active` | 已激活，贡献点已注册 | — |
| `disabled` | 被设置页/状态文件停用 | `enabled:false` |
| `unsupported` | 本宿主跑不了它 | `hosts` 不含当前宿主；`requires` 里的能力位缺失（内置与外部扩展同一条判定，`ExtensionHost.activate()` 里做）。**不报错**，设置页显示「不适用」+ 缺失的能力名。 |
| `failed` | 加载/激活失败 | `extension.json` 404 或非法、`apiVersion` 不匹配、bundle 没 `register()`、注册的 id 与清单不符、`activate()` 抛错、双 Vue 实例… |

- 失败**只影响该扩展**：核心页面与其余扩展照常工作，宿主入口永远不会因为扩展而无法挂载
  （`bootstrapWebExtensions()` 永不 reject）。
- 控制台日志统一前缀 `[broca-extension]`：
  - `console.info`：正常情况（「没有外部扩展」「已被设置停用」「激活成功」）；
  - `console.warn`：单扩展失败（`<id> failed: <原因>`，同一句原因也写进状态条目的
    `error` 字段），以及 `deactivate` 收尾失败；
  - **不用 `console.error`**：装错一个扩展不该在控制台里看起来像宿主崩了 ——
    这也是 smoke / e2e 敢断言「`console.error` 为空」的前提。
- 常见 `error` 原文（可直接 grep）：
  `host api mismatch (plugin 2, host 1)`、`id mismatch (bundle registered as other)`、
  `extension.json not found at …`、`bundle did not register an extension module`、
  `vue instance mismatch`、`host runtime globals missing`。

## 10. 共享运行时与单实例约定

扩展与宿主必须共用**同一份** Vue / `@broca/ui` / `@broca/features` / `@broca/protocol`。
平台的做法是发布**一个**共享符号（唯一写法，别处不要新增第二种拼法）：

```ts
// 由宿主在挂载前绑定；外部扩展通过它拿模块
window.__brocaExtensionGlobals = { vue, ui, features, protocol }
```

| 规则 | 原因 |
|---|---|
| 打包时 `vue` / `@broca/*` **不要**打进扩展产物 | 第二份 Vue 会让组件渲染一次就再也不更新（响应式失效），而且体积翻倍。`build:extensions` 会扫描 `__v_isRef` / `createBaseVNode` 直接让构建失败。 |
| 外部扩展的产物必须是**自包含 iife** | 加载器用普通 `<script>` 注入，没有 import 图，bare import 无法解析。`index.js` 里残留 `import` 会被构建脚本拦下。 |
| 不支持 code splitting / 动态 `import()` | 同上：注入的是一段脚本，不是一个模块图。所有代码打进一个文件（因此有 300 KB 上限）。 |
| 运行时用 `ctx.vue` / `ctx.ui` / `ctx.features` | 内置扩展可以直接 `import`（可 tree-shake）；外部扩展只能走 ctx。 |

> 首屏成本：这三个 barrel 的命名空间只在**第一个外部 bundle 即将注入前**才被挂上
> （`completeSharedRuntime()`）。没有任何外部扩展时，页面不为此付出代价
> （`scripts/frontend/__tests__/bundle-budget.test.mjs` 守着这条）。

## 11. 新增扩展 5 步流程与 CI 分档

### 5 步（优先用脚手架，别手抄配置）

```bash
# 1. 生成骨架（builtin 12 个文件 / --external 11 个；--external 换成运行期加载）
pnpm gen:extension my-thing --name "我的扩展"
# 2. 让 workspace 认识新包
pnpm install
# 3. 写 src/frontend/activate.ts（贡献点，见 §3）与 backend/extension.py（可选）
# 4. 构建 + 发布产物
pnpm --filter @broca/ext-my-thing build && pnpm build:extensions
# 5. 内置：宿主 main.ts 加两行后 pnpm --filter frontend dev；外部：直接刷新页面
```

`gen:extension` 的确定行为（`scripts/frontend/gen-extension.mjs`，被
`broca-web/frontend/src/extensions/__tests__/gen-extension.test.ts` 守着）：

| 参数 | 默认 | 语义 |
|---|---|---|
| `<id>`（必填） | — | `^[a-z][a-z0-9-]{1,31}$`，同时用作目录名；非法则 `exit 1` |
| `--name <展示名>` / `--name=<展示名>` | 同 `id` | 写进清单 |
| `--root <dir>` | `<repo>/extensions` | 生成到 `<dir>/<id>`（测试用临时目录） |
| `--external` | 关 | `loading:"external"` + `entry:"./index.js"` + 只产出 `dist/index.js` |

生成的文件固定 12 个（`--external` 少一个 `src/frontend/EntryButton.vue`，见下）：`extension.json`、
`package.json`、`tsconfig.json`、`vite.config.ts`、`vitest.config.ts`、`README.md`、
`src/frontend/{env.d.ts,index.ts,activate.ts,activate.test.ts,EntryButton.vue}`、`backend/extension.py`。
目标目录已存在时 `exit 1` 且**一个字节都不改**。

`src/frontend/EntryButton.vue` 是**样式合规的参考实现**（只用 `var(--broca-*)`，不写裸 hex / px，
含 `font:` 简写与内联 `style` 两个口子），并且内置扩展的 `activate.ts` 真的用它渲染入口按钮。
外部扩展不生成它：`.vue` 编译后必然 import Vue 渲染辅助函数，而外部产物是自包含 iife ——
那会打进第二份 Vue 运行时（`build-web-extensions.mjs` 的 `BUNDLED_VUE_RUNTIME` 断言会让构建失败），
所以外部扩展用 `ctx.vue.h(...)`。

### CI 分档

| 场景 | 命令 | 说明 |
|---|---|---|
| 本地改代码 | `pnpm verify:static` + `pnpm verify:test` | 类型检查 / lint / 架构与清单校验 / 格式 + 全部单测（含后端 pytest）。秒级以上但不出构建产物。 |
| PR / 发布前 | `pnpm verify:all` | 上面两项 + `verify:build`（Web + VS Code + vsix + webview CSS）+ `verify:visual:web`（真实页面 smoke，无像素基线）+ `test:extensions:e2e`（外部扩展端到端 4 例）。 |
| 只验扩展 | `pnpm test:extensions:e2e` | 构建 smoke 包 → 往构建产物里装一个手写外部扩展 → 断言「出现 / 移除即消失 / 版本错配与 `activate` 抛错都被隔离」。不污染 `public/extensions/`。 |
| 只验某个扩展 | `pnpm --filter @broca/ext-<id> test` | 与根 `vitest.config.ts` 的 `ext-<id>` project 同一批测试（覆盖率只统计根那次）。 |

新增扩展**不需要改 CI**：`build:extensions` 枚举 `extensions/*`，根 `vitest.config.ts`
为每个**带 `src/` 的**扩展自动生成 `ext-<id>` project。

### 纯后端扩展（没有前端产物）

只要后端、不要前端入口的扩展（例如飞书桥接）按下面几条改骨架：

| 项 | 做法 |
|---|---|
| `package.json` | `"build": "node -e \"\""`（no-op）。`build:extensions` 会为**每个**扩展目录跑 `pnpm --filter @broca/ext-<id> build`，没有 no-op 就会构建失败。 |
| `src/` | **不建**。根 `vitest.config.ts` 只给「有 `extension.json` **且**有 `src/` 子目录」的扩展生成 `ext-<id>` project —— 否则会凭空多出一个零用例 project，让 `pnpm test:all` 因 "no test files found" 变红。 |
| `hosts` | 写 `["web"]` 之类，按实际支持的宿主来；纯后端扩展通常只关心 `web`。 |
| 可选依赖 | 用 `[project.optional-dependencies]` 声明（如 `feishu = ["lark-oapi>=1.4,<2"]`），开发环境 `poetry install --extras feishu`、生产环境 `BROCA_INSTALL_FEISHU=true broca service install`（`scripts/install.sh` 默认不装 extra，保持安装轻量）；**不要写进主依赖** —— 装不上时后端必须照常启动（见 §6.1 的顶层 import 告警）。改了 extra 后记得 `poetry lock`，否则 `poetry install --extras` 会因 lock 过期直接失败。 |
| 测试 | `pytest.importorskip("<可选依赖>")` 放在测试文件顶部：没装时 skip 而不是 error。 |
| 配置 | 用 `load_extension_config`（§6.2），不要往 `configs.json` 里加字段。 |


## 12. 新增一个宿主（adding a host）

「宿主」= 谁来激活扩展（当前：`web` / `vscode` / `tui`）。加一个宿主**只动这一根轴**，
清单格式、贡献点、后端契约都不变。按下面清单逐条走，漏一条就会出现「清单写了但永远不生效」
或者「测试永远绿着但语义已经错」。

| # | 文件 | 改什么 | 不改会怎样 |
|---|---|---|---|
| 1 | `packages/features/src/extensions/contract.ts` | `export type ExtensionHostKind = 'web' \| 'vscode' \| '<new>'`（连同该行注释）。这是唯一的类型真源，`ExtensionManifest.hosts` 与 `ExtensionActivation.host` 都从它推。 | TS 拒绝任何声明了新宿主的清单（类型层就挡在编译期）。 |
| 2 | `packages/features/src/extensions/manifest.ts` | `const HOST_KINDS: readonly ExtensionHostKind[] = [...]` 加新宿主。`HOST_KIND_SET` 由它派生，`parseExtensionManifest()` 的 `hosts` 白名单只认这里。 | 清单校验直接抛 `[broca/extensions] invalid manifest.hosts[i]: unknown host kind "<new>"`，扩展加载不进来。 |
| 3 | `packages/features/src/extensions/manifest.test.ts` | 更新「拒绝用例」（当前断言 `hosts: ['web','ios']` 被拒且报错含 `manifest.hosts`），并补一条「新宿主被接受」的用例（如 `['web','tui']` 与 `['tui']`）。 | 白名单悄悄变宽/变窄都没人发现。 |
| 4 | `packages/features/src/extensions/state.ts:88` | 兜底默认值 `hosts: summary?.hosts ?? ['web', 'vscode']`。**默认值语义保持不变**：`hosts` 缺省仍表示「Web + VS Code」，新宿主必须显式声明。 | 设置页会把「没写 hosts 的扩展」显示成支持新宿主，而它其实只想支持 Web。 |
| 5 | `extensions/<id>/extension.json` | 真正支持该宿主的扩展在 `hosts` 里**显式**加新宿主（如 `["web","vscode","tui"]`）。**能力没实现的扩展不要加** —— 支持与否必须诚实地反映在清单里。 | 新宿主看到的是「适用但点了没反应」的扩展，比看不到更糟。 |
| 6 | `broca-web/backend/app/extensions/manifest.py` | **不用改**。后端的 `ExtensionBackendManifest.hosts` 只做「是不是字符串数组」的校验（`_parse_hosts`），**没有任何 hosts 白名单**：新宿主原样穿过，`GET /extensions` 照实回吐。 | 多写一个白名单 = 前后端两份真源，必然漂移。 |
| 7 | `broca-tui/broca_tui/plugins/host.py` | TUI 侧的 hosts 过滤**是新增实现，不是复用** Web 的 `loader.ts`：TUI 不跑 browser loader（没有 `public/extensions/` 注入、没有 iife 脚本），它自己读 `extension.json` 再按宿主过滤。 | 以为「loader 已经过滤了」→ TUI 下所有扩展都被当成适用。 |

两个容易误判的事实（写在这里就是为了不再被误判）：

1. **后端 `ExtensionHost` 不做 hosts 过滤。** `app/extensions/manifest.py` 的 `_parse_hosts()` 只校验类型，
   `DEFAULT_HOSTS = ("web", "vscode")` 只是缺省值；后端不会因为 `hosts` 里没有自己在跑的宿主就跳过扩展。
   过滤发生在各宿主的前端/客户端侧。
2. **`broca-web/frontend/src/extensions/loader.ts:286-292` 的 hosts 过滤只在 `loading === 'external'` 分支生效。**
   该分支前面先 `loading !== 'external'` 就 `failed(...)` + `continue`，紧接着才是
   `if (manifest.hosts && !manifest.hosts.includes('web'))` → `unsupported`。因此这条检查对 6 个
   `loading: "builtin"` 的扩展（feishu-bridge / file-preview / message-search / message-stats / screenshot / voice-input）
   **从不执行**：内置扩展由宿主 `main.ts` 静态 `import`，宿主加载与否只取决于那段 import。

> 反例（本仓已踩过）：为了给 TUI 加宿主而顺手扩 `packages/protocol` 的 `Platform` / `BINDING_ORDER`。
> `BINDING_ORDER` 是穷举 Record，扩它得同时补一堆 TUI 根本不消费的传输层 binding，
> 收益为零还会让前端门禁变红。宿主轴 ≠ 平台/传输轴。
