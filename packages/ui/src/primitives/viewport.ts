/**
 * 可视视口（visual viewport）相关的小工具。
 *
 * 移动端键盘弹起时变的是 **visual viewport**（高度变小、`offsetTop` 偏移），
 * 而布局视口（`window.innerHeight` / CSS `vh` / `dvh`）未必跟着变：`dvh` 只跟随
 * 地址栏收放，**不跟随键盘**。于是 `position: fixed; inset: 0` 的弹窗在 iOS 上
 * 仍然铺满「大视口」，footer 里的主按钮（「创建」）被键盘盖住，正文也没溢出到
 * 能滚动（回归：移动端创建会话弹窗看不到创建按钮）。
 *
 * 这里只提供两个能力：读当前可视区域、把元素滚进最近的滚动容器。弹窗用它把自己的
 * 高度钉在键盘上方；下拉层用它算「下方还剩多少空间」，避免被滚动容器裁掉。
 */

/** 双指缩放时的 `scale` 容差：缩放中 visual viewport 代表「放大后的区域」，不要接管布局。 */
const ZOOM_EPSILON = 0.01

/** 浮动下拉层的默认最大高度（与 `UiSelect` / `UiAutocomplete` 的 CSS 保持一致）。 */
export const DROPDOWN_MAX_HEIGHT = 240

/**
 * 低于这个高度的下拉层基本没法用（滚动条 + 一行都露不全）。
 * 触底时调用方会把控件滚到容器上沿腾空间，而不是留给用户一条缝。
 */
export const MIN_USABLE_DROPDOWN = 120

/**
 * 当前可用的 `visualViewport`；以下情况返回 `null`：
 *   - 环境没有该 API（jsdom / 老宿主）→ 调用方回退到布局视口；
 *   - 用户正在双指缩放（`scale` 明显 ≠ 1）→ 此时把弹窗钉到 visual viewport 上
 *     会让弹窗随手指缩放一起缩，观感像坏掉，不如不接管。
 */
export function visualViewportOf(): VisualViewport | null {
  if (typeof window === 'undefined') return null
  const viewport = window.visualViewport
  if (!viewport) return null
  if (Math.abs(viewport.scale - 1) > ZOOM_EPSILON) return null
  return viewport
}

/** 当前可视区域（CSS px）：优先 visual viewport，退回布局视口。 */
export function visualViewportBox(): { top: number; height: number } {
  const viewport = visualViewportOf()
  if (viewport) return { top: viewport.offsetTop, height: viewport.height }
  if (typeof window === 'undefined') return { top: 0, height: 0 }
  return { top: 0, height: window.innerHeight }
}

/** 祖先里第一个**纵向裁切/滚动**的元素（`.ui-dialog__body` 之类）。 */
function clippingAncestor(target: HTMLElement): HTMLElement | null {
  let node = target.parentElement
  while (node) {
    const style = getComputedStyle(node)
    if (style.overflowY !== 'visible') return node
    node = node.parentElement
  }
  return null
}

/** 元素矩形的可见下沿：所有裁切祖先的下边界里最小的那个，再夹到可视视口。 */
function visibleBottomOf(target: HTMLElement): number {
  const { top, height } = visualViewportBox()
  let limit = height > 0 ? top + height : Number.POSITIVE_INFINITY
  let node: HTMLElement | null = target.parentElement
  while (node) {
    const style = getComputedStyle(node)
    if (style.overflowY !== 'visible') {
      const box = node.getBoundingClientRect()
      const border = Number.parseFloat(style.borderBottomWidth) || 0
      limit = Math.min(limit, box.bottom - border)
    }
    node = node.parentElement
  }
  return limit
}

/**
 * 把 `target` 滚进**最近的滚动容器**，返回是否发生了滚动。
 *
 * 刻意不用 `scrollIntoView()`：弹窗是 `position: fixed` 浮在页面上的，`scrollIntoView`
 * 会连带滚动背后的 html（`block: 'nearest'` 也拦不住「元素不在 html 滚动口内」的情形），
 * 表现为「打开发下弹窗，背后的页面莫名滚动」。这里只调整最近滚动容器的 `scrollTop`。
 *
 * `align: 'start'` 把元素顶到容器上沿 —— 给「从控件下方展开」的下拉层腾出最大空间。
 */
export function revealInScrollContainer(
  target: HTMLElement | null | undefined,
  options: { margin?: number; align?: 'nearest' | 'start' } = {},
): boolean {
  const { margin = 8, align = 'nearest' } = options
  if (!target || typeof window === 'undefined') return false
  const scroller = clippingAncestor(target)
  if (!scroller) return false
  const style = getComputedStyle(scroller)
  const borderTop = Number.parseFloat(style.borderTopWidth) || 0
  const borderBottom = Number.parseFloat(style.borderBottomWidth) || 0
  const box = scroller.getBoundingClientRect()
  const item = target.getBoundingClientRect()
  const visibleTop = box.top + borderTop + margin
  const visibleBottom = Math.min(box.bottom - borderBottom - margin, visibleBottomOf(target) - margin)
  const overflowBottom = item.bottom - visibleBottom
  const overflowTop = visibleTop - item.top
  if (align === 'start') {
    if (overflowTop === 0) return false
    scroller.scrollTop -= overflowTop
    return true
  }
  if (overflowBottom > 0 && overflowBottom >= overflowTop) {
    scroller.scrollTop += overflowBottom
    return true
  }
  if (overflowTop > 0) {
    scroller.scrollTop -= overflowTop
    return true
  }
  return false
}

/**
 * `target` 下方到「最近裁剪边界 / 可视视口下沿」还剩多少高度（px）。
 *
 * 用于浮动下拉层：绝对定位的下拉层被滚动祖先裁掉时，用户既点不到也滚不到那些选项
 * （回归：移动端创建会话弹窗键盘弹起后，正文只剩 ~220px，12 个 LLM 提供商里有 9 个
 * 落在 `.ui-dialog__body` 的裁剪区外，列表自己虽然 `overflow-y: auto`，可视高度却
 * 还是 240px）。打开时把 `max-height` 压到实际剩余空间，列表就完整可见。
 */
export function availableSpaceBelow(
  target: HTMLElement | null | undefined,
  options: { max?: number; gap?: number } = {},
): number {
  const { max = DROPDOWN_MAX_HEIGHT, gap = 4 } = options
  if (!target || typeof window === 'undefined') return max
  const space = visibleBottomOf(target) - target.getBoundingClientRect().bottom - gap
  if (!Number.isFinite(space)) return max
  return Math.max(0, Math.min(max, Math.round(space)))
}
