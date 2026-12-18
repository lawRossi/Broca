<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    content: string
    placement?: 'top' | 'bottom' | 'left' | 'right'
    /** 气泡相对触发元素的对齐方式（top/bottom 有效）：居中 / 左对齐 / 右对齐 */
    align?: 'center' | 'start' | 'end'
    disabled?: boolean
    showAfter?: number
  }>(),
  { placement: 'top', align: 'center', disabled: false, showAfter: 0 },
)

const rootEl = ref<HTMLElement | null>(null)
const bubbleEl = ref<HTMLElement | null>(null)
const visible = ref(false)
/** 气泡坐标：`position: fixed` + 实测坐标，避免被 overflow 容器或视口裁掉。 */
const bubbleStyle = ref<Record<string, string>>({})
let timer: ReturnType<typeof setTimeout> | undefined

function show(): void {
  if (props.disabled) return
  clearTimeout(timer)
  timer = setTimeout(() => {
    visible.value = true
    void place()
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
  }, props.showAfter)
}

function hide(): void {
  clearTimeout(timer)
  visible.value = false
  window.removeEventListener('scroll', hide, true)
  window.removeEventListener('resize', hide)
}

/** 按 placement/align 计算气泡位置，并夹在视口内（长文本也不裁断）。 */
async function place(): Promise<void> {
  await nextTick()
  const trigger = rootEl.value?.getBoundingClientRect()
  const bubble = bubbleEl.value
  if (!trigger || !bubble) return
  const rect = bubble.getBoundingClientRect()
  const gap = 6
  let left = trigger.left
  let top = trigger.top
  switch (props.placement) {
    case 'bottom':
      top = trigger.bottom + gap
      break
    case 'top':
      top = trigger.top - rect.height - gap
      break
    case 'left':
      left = trigger.left - rect.width - gap
      top = trigger.top + trigger.height / 2 - rect.height / 2
      break
    case 'right':
      left = trigger.right + gap
      top = trigger.top + trigger.height / 2 - rect.height / 2
      break
  }
  if (props.placement === 'top' || props.placement === 'bottom') {
    if (props.align === 'center') left = trigger.left + trigger.width / 2 - rect.width / 2
    else if (props.align === 'end') left = trigger.right - rect.width
  }
  const margin = 8
  left = Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin))
  top = Math.max(margin, Math.min(top, window.innerHeight - rect.height - margin))
  bubbleStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') hide()
}

onBeforeUnmount(() => {
  clearTimeout(timer)
  window.removeEventListener('scroll', hide, true)
  window.removeEventListener('resize', hide)
})
</script>

<template>
  <span
    ref="rootEl"
    class="ui-tooltip"
    @mouseenter="show"
    @mouseleave="hide"
    @focusin="show"
    @focusout="hide"
    @keydown="onKeydown"
  >
    <slot />
    <span
      v-if="visible && !disabled"
      ref="bubbleEl"
      class="ui-tooltip__bubble"
      :class="[`ui-tooltip__bubble--${placement}`, `ui-tooltip__bubble--align-${align}`]"
      :style="bubbleStyle"
      role="tooltip"
    >
      {{ content }}
    </span>
  </span>
</template>

<style scoped>
.ui-tooltip {
  position: relative;
  display: inline-flex;
}
/* fixed 定位：不受祖先 overflow/scroll 容器裁剪（如抽屉），长文本也能完整显示 */
.ui-tooltip__bubble {
  /* Web 端由 web-base.css 的全局 reset 兜底，webview 没有 —— 自己声明，
     否则 webview 里气泡比 Web 端宽 2×space-2。 */
  box-sizing: border-box;
  position: fixed;
  z-index: 1100;
  padding: var(--broca-space-1) var(--broca-space-2);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface-raised);
  color: var(--broca-color-fg);
  border: 1px solid var(--broca-color-border);
  box-shadow: var(--broca-shadow-sm);
  /* 单行展示（长路径也不换行），宽度随内容 */
  width: max-content;
  max-width: none;
  white-space: nowrap;
  font-size: var(--broca-text-sm);
}
</style>
