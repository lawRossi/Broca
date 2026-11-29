<script setup lang="ts">
/**
 * Full-window crop overlay for the chat screenshot feature.
 *
 * The host freezes one screen frame (`capture.ts`), then this component shows it
 * letterboxed inside the viewport and lets the user drag a region. It only emits
 * the *source-pixel* rect: cropping, clipboard and toasts stay in `useScreenshot`
 * so the overlay stays a pure view and is trivial to test.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { UiButton } from '@broca/ui'
import type { CapturedFrame } from './capture.ts'
import { formatSize } from './capture.ts'
import {
  computeContainFit,
  hasArea,
  selectionRect,
  toSourceRect,
  type Point,
  type Rect,
  type Size,
} from './geometry.ts'

const props = withDefaults(
  defineProps<{
    frame: CapturedFrame
    /** True while the crop is being encoded / copied — blocks a second confirm. */
    busy?: boolean
  }>(),
  { busy: false },
)

const emit = defineEmits<{
  /** Confirmed crop, already converted to source (frame) pixels. */
  confirm: [rect: Rect]
  cancel: []
}>()

function viewportSize(): Size {
  if (typeof window === 'undefined') return { width: 0, height: 0 }
  return { width: window.innerWidth, height: window.innerHeight }
}

const viewport = ref<Size>(viewportSize())
const source = computed<Size>(() => ({ width: props.frame.width, height: props.frame.height }))
const fit = computed(() => computeContainFit(source.value, viewport.value))

/** Committed / in-flight selection in CSS pixels (viewport coordinates). */
const selection = ref<Rect | null>(null)
const dragging = ref(false)
let anchor: Point | null = null

const frameStyle = computed(() => ({
  left: `${fit.value.left}px`,
  top: `${fit.value.top}px`,
  width: `${fit.value.width}px`,
  height: `${fit.value.height}px`,
}))

const selectionStyle = computed(() => {
  const rect = selection.value
  if (!rect) return {}
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  }
})

const toolbarStyle = computed(() => {
  const rect = selection.value
  if (!rect) return {}
  const height = 40
  const width = 168
  return {
    left: `${Math.min(Math.max(rect.left, 8), Math.max(viewport.value.width - width - 8, 8))}px`,
    top: `${Math.min(Math.max(rect.top + rect.height + 8, 8), Math.max(viewport.value.height - height - 8, 8))}px`,
  }
})

/** Selection size in source pixels — matches what the crop will actually be. */
const sizeLabel = computed(() => {
  const rect = selection.value
  if (!rect) return ''
  return formatSize(toSourceRect(rect, fit.value, source.value))
})

function onPointerDown(event: PointerEvent): void {
  if (props.busy || event.button !== 0) return
  anchor = { x: event.clientX, y: event.clientY }
  selection.value = null
  dragging.value = true
  const target = event.currentTarget as HTMLElement | null
  try {
    // Pointer capture keeps the drag alive when the cursor leaves the window;
    // not every engine (or jsdom) implements it.
    target?.setPointerCapture?.(event.pointerId)
  } catch {
    // ignore: the drag still works through the bubbling pointermove events.
  }
  event.preventDefault()
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging.value || !anchor) return
  selection.value = selectionRect(anchor, { x: event.clientX, y: event.clientY }, viewport.value)
}

function onPointerUp(event: PointerEvent): void {
  if (!dragging.value) return
  dragging.value = false
  const start = anchor
  anchor = null
  if (!start) return
  const rect = selectionRect(start, { x: event.clientX, y: event.clientY }, viewport.value)
  // A click (or a sub-threshold drag) means "take the whole frame": that is the
  // common "screenshot the page I'm looking at" case and must not be a dead end.
  selection.value = hasArea(rect) ? rect : { ...fit.value }
}

function confirmSelection(): void {
  const rect = selection.value
  if (!rect || props.busy) return
  emit('confirm', toSourceRect(rect, fit.value, source.value))
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('cancel')
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    if (selection.value) confirmSelection()
    else selection.value = { ...fit.value }
  }
}

function onResize(): void {
  viewport.value = viewportSize()
  // The old CSS rect no longer maps onto the new letterbox; drop it rather than
  // silently cropping a shifted region.
  selection.value = null
  anchor = null
  dragging.value = false
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, true)
  window.addEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <div
    class="broca-screenshot"
    data-testid="screenshot-overlay"
    role="dialog"
    aria-modal="true"
    aria-label="截图框选"
    tabindex="-1"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @contextmenu.prevent
  >
    <img
      class="broca-screenshot__frame"
      data-testid="screenshot-frame"
      :src="frame.objectUrl"
      :style="frameStyle"
      alt=""
      draggable="false"
    />

    <!-- Selection: its huge box-shadow dims everything outside the crop. -->
    <div
      v-if="selection"
      class="broca-screenshot__selection"
      data-testid="screenshot-selection"
      :style="selectionStyle"
    >
      <span class="broca-screenshot__size" data-testid="screenshot-size">{{ sizeLabel }}</span>
    </div>

    <div class="broca-screenshot__hint" role="status">
      <span>拖拽框选区域</span>
      <span class="broca-screenshot__hint-sep" aria-hidden="true">·</span>
      <span>{{ busy ? '正在复制…' : 'Enter 复制 · Esc 取消' }}</span>
    </div>

    <div v-if="selection" class="broca-screenshot__toolbar" :style="toolbarStyle">
      <UiButton size="small" data-testid="screenshot-cancel" @click="emit('cancel')">取消</UiButton>
      <UiButton size="small" type="primary" data-testid="screenshot-confirm" :disabled="busy" @click="confirmSelection"
        >复制</UiButton
      >
    </div>
  </div>
</template>

<style scoped>
.broca-screenshot {
  position: fixed;
  inset: 0;
  z-index: 9000;
  cursor: crosshair;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  overflow: hidden;
  background: transparent;
}

.broca-screenshot__frame {
  position: absolute;
  display: block;
  pointer-events: none;
  -webkit-user-drag: none;
}

.broca-screenshot__selection {
  position: absolute;
  border: 1px solid var(--broca-color-primary);
  box-shadow: 0 0 0 100vmax var(--broca-color-overlay);
  pointer-events: none;
}

.broca-screenshot__size {
  position: absolute;
  top: 0;
  left: 0;
  transform: translateY(-100%);
  padding: 1px var(--broca-space-1);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  line-height: 1.6;
  color: var(--broca-color-primary-contrast);
  background: var(--broca-color-primary);
  border-radius: var(--broca-radius-sm) var(--broca-radius-sm) 0 0;
  white-space: nowrap;
}

.broca-screenshot__hint {
  position: absolute;
  top: var(--broca-space-3);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  padding: var(--broca-space-1) var(--broca-space-3);
  font-size: var(--broca-text-sm);
  color: var(--broca-color-fg);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-full);
  box-shadow: var(--broca-shadow-md);
  pointer-events: none;
}

.broca-screenshot__hint-sep {
  color: var(--broca-color-fg-muted);
}

.broca-screenshot__toolbar {
  position: absolute;
  display: flex;
  align-items: center;
  gap: var(--broca-space-1);
  padding: 3px;
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  box-shadow: var(--broca-shadow-md);
  cursor: default;
}
</style>
