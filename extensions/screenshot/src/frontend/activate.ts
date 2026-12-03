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
 *
 * **No boot-time notification.** `extension.json` declares
 * `requires: ["clipboard", "screenCapture"]`, so on a host without screen capture the
 * `ExtensionHost` never calls this function at all — it records the extension as
 * `unsupported` and 设置 → 扩展 renders 「不适用」 + the reason. The previous version
 * probed here and fired `ctx.notify('warn', …)`, which meant a warning toast on *every*
 * reload of an insecure origin — including when the user had already disabled the
 * extension, because built-ins are activated before the backend's enable flags are
 * synced. Anything the user actually triggers still reports through `useScreenshot()`
 * (it notifies on `start()` when the host cannot capture).
 *
 * The `isScreenshotSupported()` guard stays as defence in depth: the capability flag is
 * declared by the host, while this checks the API the overlay is about to use.
 */
import type { ExtensionContext } from '@broca/features'
import { isScreenshotSupported } from './capture.ts'
import ScreenshotRoot from './ScreenshotRoot.vue'

export function activate(ctx: ExtensionContext): void {
  if (!isScreenshotSupported()) return
  // A *function component* wrapper, not a VNode: `<component :is>` (what
  // `<ExtensionOutlet />` renders) only accepts component definitions.
  ctx.contributions.root(() => ctx.vue.h(ScreenshotRoot, { notify: ctx.notify }), { id: 'overlay' })
}
