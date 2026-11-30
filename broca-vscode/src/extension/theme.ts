/**
 * Extension Host theme helper.
 *
 * The first-frame theme attribute used to live in `bridge.ts` (which is meant to
 * be a platform-agnostic envelope router). It moved here so the bridge stays free
 * of presentation concerns; a single theme helper exists to extend with
 * host→webview theme subscription.
 *
 * No inline `<script>` / `eval`: the theme is expressed as an attribute on `<html>`
 * only (`data-broca-theme`), which CSP-safe and identical on both platforms.
 */

/** First-frame theme attribute name shared with the webview ThemeProvider (3.6). */
export const BROCA_THEME_ATTRIBUTE = 'data-broca-theme'

/** Theme used when the user has no explicit override (VS Code follows the IDE). */
export const DEFAULT_FIRST_FRAME_THEME = 'vscode-follow'

/** Build the first-frame `[data-broca-theme]` attribute (no inline script / eval). */
export function firstFrameThemeAttribute(theme: string | null | undefined): string {
  const value = typeof theme === 'string' && theme.length > 0 ? theme : DEFAULT_FIRST_FRAME_THEME
  const safe = value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `${BROCA_THEME_ATTRIBUTE}="${safe}"`
}

/**
 * Inject the theme attribute into `<html>` of a built webview HTML string.
 * Idempotent; returns the original string if no `<html>` tag exists.
 */
export function injectFirstFrameTheme(html: string, theme: string | null | undefined): string {
  const attribute = firstFrameThemeAttribute(theme)
  if (new RegExp(`<html\\s+[^>]*${BROCA_THEME_ATTRIBUTE}=`).test(html)) return html
  return html.replace(/<html(?=[\s>])/, `<html ${attribute}`)
}

import { extensionToWebViewChannels, pushEnvelope } from '@broca/protocol'

/** Minimal panel shape the theme broadcast needs (keeps this module `vscode`-free). */
export interface ThemeBroadcastTarget {
  readonly webview: { postMessage(message: unknown): unknown }
}

/**
 * Broadcast the theme **preference** to every live webview panel.
 *
 * `broca.theme` is the only durable copy of the theme (the webview `setState`
 * snapshot is per panel and dies on Reload Window), so a change made in one panel
 * must reach all the others — settings window, chat panels, crew panels — with a
 * single message shape. A disposed panel throwing is swallowed, exactly like
 * `ChatWebViewManager.postToPanel`.
 *
 * @returns how many panels accepted the message (useful for tests/diagnostics).
 */
export function postThemeChanged(panels: Iterable<ThemeBroadcastTarget>, theme: string): number {
  const message = pushEnvelope(extensionToWebViewChannels.themeChanged.name, { theme })
  let reached = 0
  for (const panel of panels) {
    try {
      void panel.webview.postMessage(message)
      reached += 1
    } catch {
      // Panel was disposed between the snapshot and the post: skip it.
    }
  }
  return reached
}
