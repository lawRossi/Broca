/**
 * Screenshot selection geometry — pure, DOM-free helpers.
 *
 * The screenshot overlay renders a *frozen* screen frame with `object-fit: contain`
 * semantics inside the viewport, so the user selects a region in CSS pixels while
 * the crop has to happen in *source* pixels (the captured frame's native
 * resolution, e.g. 2× on a HiDPI display). Every conversion lives here so the
 * mapping can be unit-tested without a browser.
 */

export interface Size {
  readonly width: number
  readonly height: number
}

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Rect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Result of fitting the captured frame inside the viewport (centered letterbox). */
export interface FitRect extends Rect {
  /**
   * Displayed size per source pixel (`width / sourceWidth`): `1` means 1:1,
   * `0.5` means the frame is shown at half size, `1.25` means the browser is
   * showing it larger than the bitmap. Divide CSS pixels by it to get source px.
   */
  readonly scale: number
}

/**
 * Below this the pointer gesture is treated as a click, not a drag: a click
 * selects the whole frame (the common "just screenshot the page" case).
 */
export const MIN_SELECTION_SIZE = 4

/** Default hotkey: `Ctrl/Cmd + Shift + X` — unbound in Chrome / Firefox / Safari. */
export const DEFAULT_SCREENSHOT_HOTKEY: HotkeySpec = { key: 'x', shift: true }

export interface HotkeySpec {
  /** `KeyboardEvent.key`, case-insensitive. */
  readonly key: string
  /** Require Shift (default false). */
  readonly shift?: boolean
  /** Require Alt (default false). */
  readonly alt?: boolean
}

/** Minimal `KeyboardEvent` surface — keeps this module free of DOM types. */
export interface HotkeyEvent {
  readonly key: string
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly shiftKey?: boolean
  readonly altKey?: boolean
  /** IME composition (`isComposing` or the legacy keyCode 229). */
  readonly isComposing?: boolean
  /** OS key repeat — a held hotkey must not open the overlay repeatedly. */
  readonly repeat?: boolean
}

/**
 * True when `event` matches the screenshot hotkey.
 *
 * `Ctrl` OR `Meta` both count as the primary modifier so one binding works on
 * Windows/Linux and macOS. Composition and auto-repeat are rejected: firing
 * `getDisplayMedia()` mid-IME or on key repeat is never what the user meant.
 */
export function isScreenshotHotkey(event: HotkeyEvent, spec: HotkeySpec = DEFAULT_SCREENSHOT_HOTKEY): boolean {
  if (event.isComposing || event.repeat) return false
  if (!event.ctrlKey && !event.metaKey) return false
  if (Boolean(event.shiftKey) !== Boolean(spec.shift)) return false
  if (Boolean(event.altKey) !== Boolean(spec.alt)) return false
  return event.key.toLowerCase() === spec.key.toLowerCase()
}

/** Order two drag corners into a positive-area rect (no clamping). */
export function normalizeRect(start: Point, end: Point): Rect {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

/** Clamp a rect into `0,0,bounds.width,bounds.height`. */
export function clampRect(rect: Rect, bounds: Size): Rect {
  const left = Math.min(Math.max(rect.left, 0), bounds.width)
  const top = Math.min(Math.max(rect.top, 0), bounds.height)
  const right = Math.min(Math.max(rect.left + rect.width, 0), bounds.width)
  const bottom = Math.min(Math.max(rect.top + rect.height, 0), bounds.height)
  return { left, top, width: right - left, height: bottom - top }
}

/** `normalizeRect` + `clampRect`: what the overlay stores for a drag gesture. */
export function selectionRect(start: Point, end: Point, bounds: Size): Rect {
  return clampRect(normalizeRect(start, end), bounds)
}

/** True for a rect big enough to be a real selection (otherwise it was a click). */
export function hasArea(rect: Rect, min = MIN_SELECTION_SIZE): boolean {
  return rect.width >= min && rect.height >= min
}

/** Fit `source` inside `viewport` preserving aspect ratio, centered. */
export function computeContainFit(source: Size, viewport: Size): FitRect {
  const sourceWidth = Math.max(source.width, 1)
  const sourceHeight = Math.max(source.height, 1)
  const scale = Math.min(viewport.width / sourceWidth, viewport.height / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  return {
    left: (viewport.width - width) / 2,
    top: (viewport.height - height) / 2,
    width,
    height,
    scale: scale > 0 ? scale : 1,
  }
}

/**
 * Map a CSS-pixel selection (viewport coordinates) onto the captured frame's
 * source pixels. The result is clamped to the frame and rounded to whole pixels
 * so `drawImage` never reads outside the bitmap.
 */
export function toSourceRect(selection: Rect, fit: FitRect, source: Size): Rect {
  const scale = fit.scale > 0 ? fit.scale : 1
  // CSS px → source px is a *division*: `scale` is "how many CSS px per source px".
  const left = Math.round((selection.left - fit.left) / scale)
  const top = Math.round((selection.top - fit.top) / scale)
  const width = Math.round(selection.width / scale)
  const height = Math.round(selection.height / scale)
  return {
    left: Math.min(Math.max(left, 0), Math.max(source.width - 1, 0)),
    top: Math.min(Math.max(top, 0), Math.max(source.height - 1, 0)),
    width: Math.max(Math.min(width, source.width), 1),
    height: Math.max(Math.min(height, source.height), 1),
  }
}

/** The whole frame in source pixels — the "click without dragging" selection. */
export function sourceBounds(size: Size): Rect {
  return { left: 0, top: 0, width: Math.max(size.width, 1), height: Math.max(size.height, 1) }
}
