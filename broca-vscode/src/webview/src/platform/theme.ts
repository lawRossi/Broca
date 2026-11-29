/**
 * Task 3.5b — webview theme registration.
 * The first-frame `[data-broca-theme]` attribute is injected by 3.5a in the host;
 * `vscode-follow` is a built-in @broca/ui theme and needs no re-registration.
 * We only subscribe to host theme changes to update the attribute at runtime.
 * No inline style variables / eval; CSS comes from @broca/ui theme files.
 */
import { createHostBridge } from './hostBridge'
import { getMessenger } from './messenger'

export const VSCODE_FOLLOW_THEME = 'vscode-follow'

let subscribed = false

/** Listen for host theme changes and keep `[data-broca-theme]` in sync. */
export function applyVSCodeTheme(): void {
  if (subscribed) return
  subscribed = true
  const bridge = createHostBridge(getMessenger())
  void bridge.theme.subscribe((theme) => {
    document.documentElement.setAttribute('data-broca-theme', theme)
  })
}

/** The theme selected for the first frame (attribute name shared with 3.5a/3.6). */
export function getFirstFrameTheme(): string {
  return document.documentElement.getAttribute('data-broca-theme') || VSCODE_FOLLOW_THEME
}
