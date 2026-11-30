<script setup lang="ts">
/**
 * Root contribution for the screenshot extension.
 *
 * This is the whole "screenshot" feature as a page sees it: a hotkey handler that
 * freezes the screen and a crop overlay that copies the PNG to the clipboard. It is
 * deliberately a *root* contribution (mounted by the host's `<ExtensionOutlet />`) and
 * renders nothing until a capture succeeds — same as the pre-migration
 * `ChatWorkspace` block it replaces, so no layout can shift when the extension is
 * disabled.
 *
 * `notify` is injected rather than imported: notifications belong to the host's
 * feedback port (`ctx.notify`), so the extension never reaches into `@broca/ui`.
 */
import { useScreenshot } from './useScreenshot.ts'
import ScreenshotOverlay from './ScreenshotOverlay.vue'
import type { CapturedFrame } from './capture.ts'
import type { ScreenshotNotifyType } from './useScreenshot.ts'

const props = defineProps<{
  /** Host feedback sink (`ctx.notify`). */
  notify: (type: ScreenshotNotifyType, message: string) => void
  /** Capture override (tests, or a host with a native capture bridge). */
  capture?: () => Promise<CapturedFrame>
  /** Clipboard override (tests, or a host with a native clipboard bridge). */
  copy?: (blob: Blob) => Promise<void>
}>()

/**
 * `Ctrl/Cmd + Shift + X` freezes the screen, the user crops a region and the PNG
 * lands on the clipboard (never in the input box). The hotkey is only bound when the
 * host can capture, so VS Code keeps its own `Ctrl+Shift+X`.
 */
const { frame, busy, confirm, cancel } = useScreenshot({
  notify: props.notify,
  capture: props.capture,
  copy: props.copy,
})
</script>

<template>
  <!-- Crop overlay: mounted only after a capture succeeded. -->
  <ScreenshotOverlay v-if="frame" :frame="frame" :busy="busy" @confirm="confirm" @cancel="cancel" />
</template>
