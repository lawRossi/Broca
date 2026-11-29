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
}

/** Fresh object per platform context (no shared mutation between panels). */
export function createWebviewCapabilities(): CapabilityFlags {
  return { ...VSCODE_CAPABILITIES }
}
