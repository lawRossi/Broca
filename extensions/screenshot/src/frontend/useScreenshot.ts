/**
 * Screenshot orchestration for the chat page.
 *
 * `useScreenshot()` owns the whole flow so a host only has to render the overlay:
 *
 *   hotkey (Ctrl/Cmd+Shift+X) → getDisplayMedia → freeze frame → user crops →
 *   copy PNG to the clipboard → notification.
 *
 * The shot is deliberately *not* attached to the chat input: the clipboard is the
 * deliverable (paste it wherever the user wants), matching the product decision.
 * Nothing renders until a capture actually succeeds, so hosts that cannot capture
 * (VS Code webview, insecure context) simply report `supported === false`.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  captureDisplayFrame,
  copyImageToClipboard,
  cropFrame,
  downloadBlob,
  isScreenshotSupported,
  releaseFrame,
  unsupportedReason,
  type CapturedFrame,
} from './capture.ts'
import { DEFAULT_SCREENSHOT_HOTKEY, isScreenshotHotkey, type HotkeySpec, type Rect } from './geometry.ts'

export type ScreenshotPhase = 'idle' | 'preparing' | 'selecting' | 'copying'
export type ScreenshotNotifyType = 'success' | 'warn' | 'error' | 'info'

export interface UseScreenshotOptions {
  /**
   * User feedback sink — **required**. The extension host owns notifications
   * (`ctx.notify`), so this module never imports `@broca/ui` at all: an extension that
   * raised notifications itself would bypass the host's feedback port (and its
   * capability gating), and would drag the whole UI barrel into the bundle. Task 3.2 —
   * the original `defaultNotify` lived here, and it was the only reason
   * `useScreenshot` imported `@broca/ui`.
   */
  readonly notify: (type: ScreenshotNotifyType, message: string) => void
  /** Hotkey binding; defaults to `Ctrl/Cmd + Shift + X`. */
  readonly hotkey?: HotkeySpec
  /** Capture override (tests, or a host with a native capture bridge). */
  readonly capture?: () => Promise<CapturedFrame>
  /** Clipboard override (tests, or a host with a native clipboard bridge). */
  readonly copy?: (blob: Blob) => Promise<void>
  /** Set false to leave the keydown binding to the host (default true). */
  readonly bindHotkey?: boolean
}

/** Closing the browser's picker must not surface as an error notification. */
export function isUserCancellation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: unknown }).name
  return name === 'NotAllowedError' || name === 'AbortError'
}

export function useScreenshot(options: UseScreenshotOptions) {
  const capture = options.capture ?? captureDisplayFrame
  const copy = options.copy ?? copyImageToClipboard
  const notify = options.notify
  const hotkey = options.hotkey ?? DEFAULT_SCREENSHOT_HOTKEY
  const bindHotkey = options.bindHotkey !== false

  const phase = ref<ScreenshotPhase>('idle')
  const frame = shallowRef<CapturedFrame | null>(null)
  const supported = isScreenshotSupported()

  /** Overlay is mounted only while a frame exists. */
  const active = computed(() => phase.value !== 'idle')
  const busy = computed(() => phase.value === 'copying')

  function reset(): void {
    releaseFrame(frame.value)
    frame.value = null
    phase.value = 'idle'
  }

  async function start(): Promise<void> {
    if (phase.value !== 'idle') return
    if (!supported) {
      notify('warn', unsupportedReason())
      return
    }
    phase.value = 'preparing'
    try {
      const captured = await capture()
      frame.value = captured
      phase.value = 'selecting'
    } catch (error) {
      reset()
      if (isUserCancellation(error)) return
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  function cancel(): void {
    // A crop in flight cannot be interrupted; closing would revoke the frame
    // under the encoder.
    if (phase.value === 'copying') return
    reset()
  }

  async function confirm(rect: Rect): Promise<void> {
    const current = frame.value
    if (!current || phase.value !== 'selecting') return
    phase.value = 'copying'
    try {
      const blob = await cropFrame(current, rect)
      try {
        await copy(blob)
        notify('success', `截图已复制到剪贴板（${Math.round(rect.width)} × ${Math.round(rect.height)}）`)
      } catch (error) {
        // Clipboard write blocked (permissions policy / unsupported engine):
        // keep the shot by routing it to the download flow, never drop it.
        downloadBlob(blob)
        notify('warn', `无法写入剪贴板，已改为下载（${error instanceof Error ? error.message : String(error)}）`)
      }
      reset()
    } catch (error) {
      phase.value = 'selecting'
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    // Never swallow a combo we cannot honour: in hosts without capture (VS Code
    // webview) `Ctrl+Shift+X` still belongs to the host (Extensions view).
    if (!supported) return
    if (!isScreenshotHotkey(event, hotkey)) return
    // Swallow the combo so the browser does not run its own action for it.
    event.preventDefault()
    void start()
  }

  if (bindHotkey && supported) {
    onMounted(() => window.addEventListener('keydown', onKeydown))
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKeydown)
      reset()
    })
  }

  return { phase, frame, active, busy, supported, start, cancel, confirm }
}
