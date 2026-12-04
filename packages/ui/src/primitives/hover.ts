/**
 * Hover capability helpers — the single gate for "should a hover state exist here?".
 *
 * 触摸设备**没有**真正的 hover，但浏览器为了兼容旧的鼠标脚本，会在 tap 时补发一整套
 * 合成鼠标事件（`mouseover` → `mouseenter` → `mousedown` → …），却**不会**补发
 * `mouseleave`。于是 `@mouseenter="hovered = true"` 的组件按过一次就永久停在 hover
 * 态：按钮一直是高亮蓝底、卡片一直浮起（回归：移动端 chat 页按钮/图标点一下就"粘住"）。
 *
 * CSS 那一半由 `@media (hover: hover)` 收口（`verify-style-contract` 强制），这里负责
 * 同一道门在 **JS 状态**上的一致性：两个文件一个原则，别只修一半。
 */

/** `matchMedia` 在 SSR / 老 webview / 单测里可能缺失；缺省按"有 hover"处理。 */
function mediaMatches(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  try {
    return window.matchMedia(query).matches
  } catch {
    return true
  }
}

/**
 * 主输入设备是否有 hover 能力。
 *
 * 用 `(hover: hover)`（主指针）而不是 `(any-hover: hover)`：带触屏的笔记本主指针仍是
 * 鼠标，鼠标悬停要照常工作；只有纯触摸设备（手机 / 平板）才返回 false。
 */
export function isHoverCapable(): boolean {
  return mediaMatches('(hover: hover)')
}

/**
 * 这个 `mouseenter` 事件是否代表**真实的**鼠标悬停。
 *
 * 除能力判定外还要看事件来源：Chrome 会为触摸补发的合成鼠标事件打上
 * `sourceCapabilities.firesTouchEvents`，在混合设备（触屏 + 鼠标，`(hover: hover)`
 * 仍为真）上用手指点一下也不会把 hover 粘住。
 */
export function isRealHover(event?: Event): boolean {
  if (!isHoverCapable()) return false
  const capabilities = (event as (Event & { sourceCapabilities?: { firesTouchEvents?: boolean } }) | undefined)
    ?.sourceCapabilities
  return capabilities?.firesTouchEvents !== true
}
