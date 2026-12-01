/**
 * `@broca/ext-voice-input` — 语音输入扩展入口。
 *
 * 迁移自 `broca-web/frontend/src/platform/{asrClient,audioRecorder,hostBridge.asr}` 与
 * `packages/features/src/components/input/ChatInput.vue` 里的语音部分（Phase 3）。
 * 从本包起，麦克风按钮 / 音频采集 / ASR 客户端都是**扩展**的实现：
 *
 * - Web：本包的 `AsrClient` + `AudioRecorder`（平台层不再有 ASR 代码）；
 * - VS Code webview：优先用宿主注入的 `platform.hostBridge.asr`（G5，不装第二份实现）。
 *
 * 两条与截图扩展一致的约定：
 * 1. `extension.json` 是唯一清单，导入后立刻校验（写错在 `import` 那一刻就报错）；
 * 2. 不读宿主全局：`activate(ctx)` 的 `ctx` 是唯一入口，`@broca/*` 用具名 import。
 */
import { parseExtensionManifest, type ExtensionModule } from '@broca/features'
import declaration from '../../extension.json'
import { activate } from './activate.ts'

/** 校验后的清单（`extension.json` 的唯一读取点）。 */
export const manifest = parseExtensionManifest(declaration)

export { activate }

export const extension: ExtensionModule = { activate }
