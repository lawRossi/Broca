/**
 * `@broca/ext-screenshot` — activation.
 *
 * One root contribution, no props from the host: everything the feature needs
 * (`vue` for `h`, `notify` for feedback) comes from the `ExtensionContext`, so the
 * host template does not have to know this feature exists.
 *
 * Unsupported hosts (VS Code webview, insecure context) register **nothing**: an
 * overlay that can never appear must not exist in the page tree, and the hotkey stays
 * the host's own (`Ctrl+Shift+X` = Extensions view on VS Code).
 */
import type { ExtensionContext } from '@broca/features'
import { isScreenshotSupported, unsupportedReason } from './capture.ts'
import ScreenshotRoot from './ScreenshotRoot.vue'

export function activate(ctx: ExtensionContext): void {
  if (!isScreenshotSupported()) {
    ctx.notify('warn', unsupportedReason())
    return
  }
  // A *function component* wrapper, not a VNode: `<component :is>` (what
  // `<ExtensionOutlet />` renders) only accepts component definitions.
  ctx.contributions.root(() => ctx.vue.h(ScreenshotRoot, { notify: ctx.notify }), { id: 'overlay' })
}
