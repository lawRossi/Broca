/**
 * `@broca/ext-file-preview` — 文件预览页扩展入口。
 *
 * Task 3.4 把 `/files` 整页（列表 + 面包屑 + 搜索 + 预览/编辑弹窗 + `?path=` 深链）与
 * 聊天页右上角 📂 一起搬进本包；`packages/features` 与 `broca-web/frontend/src` 里的原件
 * 保留到 Task 3.5 才删（先复制、后删除，避免全阶段不可编译）。
 *
 * 两条约定在本文件里生效：
 * 1. `extension.json` 是唯一清单，导入后立刻用 `parseExtensionManifest` 校验。
 * 2. 扩展**不读宿主全局**，也不用 `ctx.ui` / `ctx.features`（那两个是运行时加载器补全的
 *    共享运行时，内置扩展阶段读取会抛 `host runtime globals missing`）；UI 组件从
 *    `@broca/ui`、导航/端口类型从 `@broca/features`、平台上下文从 `@broca/protocol`
 *    **具名 import**。
 */
import { parseExtensionManifest, type ExtensionModule } from '@broca/features'
import declaration from '../../extension.json'
import { activate } from './activate'

/** 校验后的清单（`extension.json` 的唯一读取点）。 */
export const manifest = parseExtensionManifest(declaration)

export { activate }

export const extension: ExtensionModule = { activate }
