/**
 * `@broca/ext-message-search` — 消息搜索扩展入口。
 *
 * Task 3.3 把 1230 行的搜索弹窗（`ChatSearchDialog.vue`）与它的 `search` 触发整体搬进
 * 本包；`packages/features` 里的原件保留到 Task 3.5 才删（先复制、后删除，避免全阶段不可编译）。
 *
 * 两条约定在本文件里生效：
 * 1. `extension.json` 是唯一清单，导入后立刻用 `parseExtensionManifest` 校验。
 * 2. 扩展**不读宿主全局**，也不用 `ctx.ui` / `ctx.features`（那两个是运行时加载器补全的
 *    共享运行时，内置扩展阶段读取会抛 `host runtime globals missing`）；需要 UI 组件时从
 *    `@broca/ui` 具名 import，需要会话/Agent 时直接用 `@broca/features` 的具名 store
 *    （唯一允许的耦合点，见 README）。
 */
import { parseExtensionManifest, type ExtensionModule } from '@broca/features'
import declaration from '../../extension.json'
import { activate } from './activate'

/** 校验后的清单（`extension.json` 的唯一读取点）。 */
export const manifest = parseExtensionManifest(declaration)

export { activate }

export const extension: ExtensionModule = { activate }
