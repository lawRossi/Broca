<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { focusFirst, trapTab } from './focus.ts'
import { revealInScrollContainer, visualViewportOf } from '../viewport.ts'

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

/**
 * 可视区域（键盘弹起后会变矮、并带 `offsetTop` 偏移）。
 *
 * 回归（移动端创建会话弹窗）：键盘弹起后 `100dvh` 不会跟着缩（`dvh` 只跟随地址栏），
 * 于是整窗弹窗比可见区域更高：footer 的「取消 / 创建」被键盘压住点不到，正文又刚好
 * 没溢出到能滚动；iOS 更糟 —— 布局视口根本不变。这里把 overlay 钉在 visual viewport
 * 上，弹窗高度用 `--ui-dialog-vh` 跟随，任何宿主下都刚好落在键盘上方。
 */
const viewport = ref<{ top: number; height: number } | null>(null)
let viewportFrame = 0
let revealTimers: number[] = []

const overlayStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {}
  const box = viewport.value
  if (!box) return style
  style.top = `${box.top}px`
  style.height = `${box.height}px`
  style.bottom = 'auto'
  // CSS 里 `.ui-dialog--fullscreen` / 窄屏 `max-height` 都用这个变量量高度。
  style['--ui-dialog-vh'] = `${box.height}px`
  return style
})

function isFormControl(element: HTMLElement): boolean {
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)
}

/**
 * 键盘弹起后把聚焦控件滚回可视区。
 *
 * 键盘展开时浏览器**不一定**会替弹窗正文（`overflow-y: auto`）滚动：Chrome 会，
 * iOS Safari 常常不会 —— 用户点的是「描述」，看到的是顶上的会话类型，敲的字全在
 * 折叠区外面（回归：移动端点描述/提供商后弹窗只剩按钮，看不到自己在输入什么）。
 */
function revealFocusedControl(): void {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !isFormControl(active)) return
  if (!panel.value?.contains(active)) return
  revealInScrollContainer(active)
}

function syncViewport(): void {
  const box = visualViewportOf()
  viewport.value = box ? { top: Math.round(box.offsetTop), height: Math.round(box.height) } : null
}

/** 视口变化把 `resize` / `scroll` 打成一帧一次：键盘动画期间这两个事件非常密集。 */
function scheduleViewportSync(): void {
  if (typeof window === 'undefined') return
  cancelAnimationFrame(viewportFrame)
  viewportFrame = requestAnimationFrame(() => {
    syncViewport()
    // 键盘是动画展开的：第一帧量到的还是旧高度，补几拍再滚。
    for (const timer of revealTimers) window.clearTimeout(timer)
    revealTimers = [0, 120, 280, 520].map((delay) => window.setTimeout(revealFocusedControl, delay))
  })
}

function bindViewport(): void {
  if (typeof window === 'undefined') return
  window.visualViewport?.addEventListener('resize', scheduleViewportSync)
  window.visualViewport?.addEventListener('scroll', scheduleViewportSync)
  window.addEventListener('resize', scheduleViewportSync)
  syncViewport()
}

function unbindViewport(): void {
  if (typeof window === 'undefined') return
  window.visualViewport?.removeEventListener('resize', scheduleViewportSync)
  window.visualViewport?.removeEventListener('scroll', scheduleViewportSync)
  window.removeEventListener('resize', scheduleViewportSync)
  cancelAnimationFrame(viewportFrame)
  for (const timer of revealTimers) window.clearTimeout(timer)
  revealTimers = []
}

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
    // 高度/最大高度交给 CSS（`.ui-dialog--fullscreen` 用 `100%` + `100dvh` / 实测的
    // `--ui-dialog-vh`）：内联 `100vh` 会盖掉动态视口高度，移动端地址栏存在时整窗
    // 弹窗比可见区域高一截，footer 的按钮被推到屏幕外（既看不到，也没溢出到能滚动）。
    style.top = '0'
  } else if (props.alignCenter) {
    style.top = 'auto'
    style.maxHeight = 'calc(var(--ui-dialog-vh, 100vh) - 2 * var(--broca-space-8))'
  } else {
    style.top = props.top
    style.maxHeight = `calc(var(--ui-dialog-vh, 100vh) - ${props.top} - 16px)`
  }
  return style
})

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      bindViewport()
      await nextTick()
      if (panel.value) focusFirst(panel.value)
    } else {
      offset.value = { x: 0, y: 0 }
      stopDrag()
      unbindViewport()
      viewport.value = null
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
  unbindViewport()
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
      'ui-dialog-overlay--fullscreen': fullscreen,
    }"
    :style="overlayStyle"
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
  /* `100dvh` 可能比初始包含块更高（移动端地址栏收起），裁掉溢出避免多出一条滚动缝。 */
  overflow: hidden;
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
  /* `width` prop 写的是**外尺寸**：不能靠 Web-only 的全局 reset 兜底
     （VS Code webview 不加载 web-base.css），否则边框会把弹窗撑宽 2px。 */
  box-sizing: border-box;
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
  /* 贴合**可视**视口，而不是「工具栏收起后」的大视口：iOS Safari / Chrome Android
   * 的 `100vh` 比当前可见区域高一截（地址栏 + 工具栏），整窗弹窗会被撑出屏幕，
   * footer 里的「创建」按钮随之落到屏幕外 —— 用户既看不到按钮，正文也没溢出到
   * 可以滚动（回归：移动端创建会话弹窗看不到创建按钮、也滚不动）。
   * `100dvh` 跟随地址栏收放；不支持的宿主回退 `100%`（= overlay 的包含块）。
   * `--ui-dialog-vh` 是组件实测的 visual viewport 高度（见 `UiDialog.vue`）：键盘
   * 弹起时 `dvh` 不会变，只有它能让 footer 留在键盘上方。 */
  height: 100%;
  height: var(--ui-dialog-vh, 100dvh);
  max-height: 100%;
  max-height: var(--ui-dialog-vh, 100dvh);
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
.ui-dialog__close:focus-visible {
  color: var(--broca-color-fg);
  outline: var(--broca-focus-ring);
}

@media (hover: hover) {
  .ui-dialog__close:hover {
    color: var(--broca-color-fg);
    outline: var(--broca-focus-ring);
  }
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
  /* 整窗弹窗自己铺满视口：上面那 8px 的贴边留白会把它顶出屏幕 16px，底部按钮
   * （「创建」「确定」）又被裁掉一截 —— 全屏契约下不要留白。 */
  .ui-dialog-overlay--fullscreen {
    padding: 0;
  }
  .ui-dialog:not(.ui-dialog--fullscreen) {
    width: calc(100vw - 16px) !important;
    max-width: calc(100vw - 16px);
    top: 0 !important;
    /* 高度同样以实测可视视口为准：键盘弹起时 `dvh` 不变，弹窗会被键盘压掉一截。 */
    max-height: calc(100vh - 16px) !important;
    max-height: calc(var(--ui-dialog-vh, 100dvh) - 16px) !important;
  }
  .ui-dialog__header {
    gap: 8px;
    padding: 10px 12px;
  }
  .ui-dialog__title {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--broca-text-base);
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
    /* iPhone 底部 home indicator / 手势条：主按钮不能压在安全区外沿上点不到。 */
    padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px));
  }
}
</style>
