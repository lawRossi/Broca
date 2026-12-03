/**
 * R3.2 — the single capability declaration of the VS Code webview.
 *
 * Kept in its own module (no `@broca/features` import, hence no `.vue` graph) so
 * the `vscode` vitest project — which has no Vue plugin — can assert what the
 * webview actually declares. `createBrocaPlugin` derives its `CapabilityProvider`
 * from these flags, so this file is the source of truth for "which native
 * entries are visible" (Phase 4 review Critical#3).
 */
import type { CapabilityFlags } from '@broca/protocol'

/** The webview host implements all five native capabilities (TreeView/diff/audio/picker/clipboard). */
export const VSCODE_CAPABILITIES: CapabilityFlags = {
  nativeAudio: true,
  nativeFilePicker: true,
  treeView: true,
  diffEditor: true,
  clipboard: true,
  // 唯一为 false 的能力：webview 里没有 `navigator.mediaDevices.getDisplayMedia`。截图扩展
  // 在 `extension.json` 里声明了 `requires: ["screenCapture"]`，于是它在这里是
  // `unsupported`（设置页可见、不弹启动期 warn），而不是「激活了但什么都不贡献」。
  screenCapture: false,
}

/** Fresh object per platform context (no shared mutation between panels). */
export function createWebviewCapabilities(): CapabilityFlags {
  return { ...VSCODE_CAPABILITIES }
}
