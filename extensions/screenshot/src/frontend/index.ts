/**
 * `@broca/ext-screenshot` — 截图扩展入口。
 *
 * 迁移自 `packages/features/src/components/screenshot/`（Task 3.2）。宿主侧原件在
 * Task 3.5 删除，本包从此是截图功能的唯一实现。
 *
 * 两条约定（迁移时都保留）：
 * 1. `extension.json` 是唯一清单，导入后立刻用 `parseExtensionManifest` 校验，
 *    清单写错在 `import` 那一刻就报错，而不是等到激活时静默失效。
 * 2. 扩展**不读宿主全局**：`activate(ctx)` 的 `ctx` 是唯一的宿主入口，
 *    `@broca/ui` / `@broca/protocol` 用**具名 import**（barrel 名字空间会把整包拽进首屏）。
 */
import { parseExtensionManifest, type ExtensionModule } from '@broca/features'
import declaration from '../../extension.json'
import { activate } from './activate.ts'

/** 校验后的清单（`extension.json` 的唯一读取点）。 */
export const manifest = parseExtensionManifest(declaration)

export { activate }

export const extension: ExtensionModule = { activate }
