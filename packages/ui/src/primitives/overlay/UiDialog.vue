<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { focusFirst, trapTab } from './focus.ts'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title?: string
    width?: string
    top?: string
    fullscreen?: boolean
    closeOnClickModal?: boolean
    closeOnPressEscape?: boolean
    destroyOnClose?: boolean
    /** 头部是否渲染关闭按钮（`main` 分支的权限/问答弹窗均为 `:show-close="false"`）。 */
    showClose?: boolean
    /** 垂直居中（等价 el-dialog 的 `align-center`）。 */
    alignCenter?: boolean
    /** 非模态：遮罩不拦截页面交互（等价 el-dialog 的 `:modal="false"`）。 */
    modal?: boolean
    /** 头部可拖拽移动（等价 el-dialog 的 `draggable`）。 */
    draggable?: boolean
  }>(),
  {
    title: '',
    width: '50%',
    top: '15vh',
    fullscreen: false,
    closeOnClickModal: true,
    closeOnPressEscape: true,
    destroyOnClose: false,
    showClose: true,
    alignCenter: false,
    modal: true,
    draggable: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  close: []
}>()

const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null

/** Drag offset (px) from the centred/anchored position; reset whenever the dialog closes. */
const offset = ref({ x: 0, y: 0 })
let dragging = false
let dragStart = { x: 0, y: 0 }
let dragOrigin = { x: 0, y: 0 }

const panelStyle = computed(() => {
  const style: Record<string, string> = {
    width: props.fullscreen ? '100%' : props.width,
  }
  if (offset.value.x || offset.value.y) {
    style.transform = `translate(${offset.value.x}px, ${offset.value.y}px)`
  }
  if (props.fullscreen) {
    style.top = '0'
    style.maxHeight = '100vh'
  } else if (props.alignCenter) {
    style.top = 'auto'
    style.maxHeight = 'calc(100vh - 2 * var(--broca-space-8))'
  } else {
    style.top = props.top
    style.maxHeight = `calc(100vh - ${props.top} - 16px)`
  }
  return style
})

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      await nextTick()
      if (panel.value) focusFirst(panel.value)
    } else {
      offset.value = { x: 0, y: 0 }
      stopDrag()
      if (previousFocus) {
        previousFocus.focus()
        previousFocus = null
      }
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopDrag()
  previousFocus?.focus()
  previousFocus = null
})

function requestClose(): void {
  emit('update:modelValue', false)
  emit('close')
}

function onHeaderMouseDown(event: MouseEvent): void {
  if (!props.draggable || event.button !== 0) return
  if ((event.target as HTMLElement | null)?.closest('button')) return
  dragging = true
  dragStart = { x: event.clientX, y: event.clientY }
  dragOrigin = { ...offset.value }
  window.addEventListener('mousemove', onWindowMouseMove)
  window.addEventListener('mouseup', stopDrag)
}

function onWindowMouseMove(event: MouseEvent): void {
  if (!dragging) return
  offset.value = {
    x: dragOrigin.x + (event.clientX - dragStart.x),
    y: dragOrigin.y + (event.clientY - dragStart.y),
  }
}

function stopDrag(): void {
  dragging = false
  window.removeEventListener('mousemove', onWindowMouseMove)
  window.removeEventListener('mouseup', stopDrag)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (!props.closeOnPressEscape) {
      event.stopPropagation()
      return
    }
    event.stopPropagation()
    requestClose()
    return
  }
  // Tab 焦点陷阱只对模态弹窗生效：非模态弹窗允许把焦点移回页面。
  if (props.modal && panel.value) trapTab(panel.value, event)
}

function onBackdrop(): void {
  if (props.closeOnClickModal) requestClose()
}
</script>

<template>
  <div
    v-if="destroyOnClose ? modelValue : true"
    v-show="modelValue"
    class="ui-overlay ui-dialog-overlay"
    :class="{
      'ui-dialog-overlay--passive': !modal,
      'ui-dialog-overlay--center': alignCenter,
    }"
    @mousedown.self="onBackdrop"
    @keydown="onKeydown"
  >
    <div
      ref="panel"
      class="ui-dialog"
      :class="{ 'ui-dialog--fullscreen': fullscreen, 'ui-dialog--draggable': draggable }"
      role="dialog"
      :aria-modal="modal ? 'true' : 'false'"
      :aria-label="title || 'Dialog'"
      :style="panelStyle"
    >
      <header v-if="title" class="ui-dialog__header" @mousedown="onHeaderMouseDown">
        <h2 class="ui-dialog__title">{{ title }}</h2>
        <button v-if="showClose" type="button" class="ui-dialog__close" aria-label="Close dialog" @click="requestClose">
          ×
        </button>
      </header>
      <div class="ui-dialog__body"><slot /></div>
      <footer v-if="$slots.footer" class="ui-dialog__footer"><slot name="footer" /></footer>
    </div>
  </div>
</template>

<style scoped>
.ui-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  background: var(--broca-color-overlay);
  z-index: 1000;
}
/* 非模态：不挡页面交互，也不压暗背景（el-dialog :modal="false"）。 */
.ui-dialog-overlay--passive {
  background: transparent;
  pointer-events: none;
}
.ui-dialog-overlay--center {
  align-items: center;
}
.ui-dialog-overlay--passive .ui-dialog {
  pointer-events: auto;
}
.ui-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  max-width: 100vw;
  max-height: 90vh;
  overflow: hidden;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  box-shadow: var(--broca-shadow-lg);
}
.ui-dialog--fullscreen {
  height: 100vh;
  border-radius: 0;
}
.ui-dialog__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-4);
  padding: var(--broca-space-4);
  border-bottom: 1px solid var(--broca-color-border);
  flex-shrink: 0;
}
.ui-dialog--draggable .ui-dialog__header {
  cursor: grab;
  user-select: none;
}
.ui-dialog--draggable .ui-dialog__header:active {
  cursor: grabbing;
}
.ui-dialog__title {
  margin: 0;
  font-size: var(--broca-text-lg);
  font-weight: var(--broca-font-semibold);
}
.ui-dialog__close {
  min-width: var(--broca-touch-min);
  min-height: var(--broca-touch-min);
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xl);
  cursor: pointer;
}
.ui-dialog__close:hover,
.ui-dialog__close:focus-visible {
  color: var(--broca-color-fg);
  outline: var(--broca-focus-ring);
}
.ui-dialog__body {
  padding: var(--broca-space-4);
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 0;
}
.ui-dialog__footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--broca-space-2);
  padding: var(--broca-space-3) var(--broca-space-4);
  border-top: 1px solid var(--broca-color-border);
  flex-shrink: 0;
}
/* 窄屏：调用方传入的 width/top（70%、5vh 等）是为桌面设计的，在手机上会把
 * 内容压成窄条。这里统一改成贴边的大弹窗，并收紧头/体/尾留白；
 * fullscreen 弹窗（例如新建任务）保持自己的全屏契约。 */
@media (max-width: 640px) {
  .ui-overlay {
    padding: 8px;
  }
  .ui-dialog:not(.ui-dialog--fullscreen) {
    width: calc(100vw - 16px) !important;
    max-width: calc(100vw - 16px);
    top: 0 !important;
    max-height: calc(100vh - 16px) !important;
    max-height: calc(100dvh - 16px) !important;
  }
  .ui-dialog__header {
    gap: 8px;
    padding: 10px 12px;
  }
  .ui-dialog__title {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--broca-text-base, 1rem);
    line-height: 1.4;
    /* 长路径标题单行省略，完整信息由弹窗正文提供（例如 diff 的完整路径）。 */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ui-dialog__close {
    min-width: 32px;
    min-height: 32px;
  }
  .ui-dialog__body {
    padding: 12px;
  }
  .ui-dialog__footer {
    flex-wrap: wrap;
    padding: 8px 12px;
  }
}
</style>
