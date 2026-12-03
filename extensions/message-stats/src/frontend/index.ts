/**
 * `@broca/ext-message-stats` — 消息统计扩展入口。
 *
 * 内置扩展，宿主静态 import（Web / VS Code webview 两端各一行）。
 * `extension.json` 是唯一清单，导入后立刻用 `parseExtensionManifest` 校验：
 * 清单写错应该在编译/启动期就失败，而不是运行时静默少一个贡献点。
 *
 * 本扩展是 `builtin`，所以需要 UI 组件时从 `@broca/ui` 具名 import、需要平台端口时用
 * `@broca/protocol` 的 `usePlatform()`；**不要**读 `ctx.ui` / `ctx.features` —— 那是运行时
 * 加载器给外部 bundle 补的共享运行时，内置扩展阶段读取会抛 `host runtime globals missing`。
 */
import { parseExtensionManifest, type ExtensionModule } from '@broca/features'
import declaration from '../../extension.json'
import { activate } from './activate'

/** 校验后的清单（`extension.json` 的唯一读取点）。 */
export const manifest = parseExtensionManifest(declaration)

export { activate }

export const extension: ExtensionModule = { activate }
