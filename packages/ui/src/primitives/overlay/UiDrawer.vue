<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { focusFirst, trapTab } from './focus.ts'

type Done = () => void

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title?: string
    size?: string
    /** 抽屉停靠方向：right（默认，右侧）/ left（左侧） */
    placement?: 'right' | 'left'
    beforeClose?: (done: Done) => void
    closeOnClickModal?: boolean
  }>(),
  { title: '', size: '480px', placement: 'right', closeOnClickModal: true },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  close: []
}>()

const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null

/**
 * 抽屉打开时锁住页面滚动。
 *
 * 回归（移动端详情页 "整页"效果）：抽屉在窄屏是 `width: 100%` 的整页浮层，若不锁
 * `body` 滚动，底层的任务/Job 列表仍能在整页**之下**滚动 —— iOS 上还会带动地址栏
 * 收放、滚到尽头后 overscroll 穿透到底层页面，观感就是「浮层压在一个可滚动页面上」，
 * 整页效果直接破功。桌面端同样修掉了「遮罩后面列表还能滚」。
 *
 * 用模块级引用计数：抽屉里再开抽屉（详情抽屉 → 会话抽屉）时，只有最后一个关闭才恢复，
 * 避免先关的那个把锁提前释放。`ownsLock` 保证同一个实例重复 acquire 不会多计数。
 */
let lockedCount = 0
let savedBodyOverflow = ''
let ownsLock = false

function lockPageScroll(): void {
  if (typeof document === 'undefined' || ownsLock) return
  if (lockedCount === 0) {
    savedBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  lockedCount += 1
  ownsLock = true
}

function unlockPageScroll(): void {
  if (typeof document === 'undefined' || !ownsLock) return
  lockedCount = Math.max(0, lockedCount - 1)
  if (lockedCount === 0) document.body.style.overflow = savedBodyOverflow
  ownsLock = false
}

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      lockPageScroll()
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      await nextTick()
      if (panel.value) focusFirst(panel.value)
    } else {
      unlockPageScroll()
      if (previousFocus) {
        previousFocus.focus()
        previousFocus = null
      }
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  unlockPageScroll()
  previousFocus?.focus()
  previousFocus = null
})

function finalize(): void {
  emit('update:modelValue', false)
  emit('close')
}

function requestClose(): void {
  if (props.beforeClose) props.beforeClose(finalize)
  else finalize()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation()
    requestClose()
    return
  }
  if (panel.value) trapTab(panel.value, event)
}
</script>

<template>
  <div
    v-show="modelValue"
    class="ui-overlay ui-drawer-overlay"
    :class="`ui-drawer-overlay--${placement}`"
    :data-placement="placement"
    @mousedown.self="closeOnClickModal && requestClose()"
    @keydown="onKeydown"
  >
    <aside
      ref="panel"
      class="ui-drawer"
      :class="`ui-drawer--${placement}`"
      role="dialog"
      aria-modal="true"
      :aria-label="title || 'Drawer'"
      :style="{ '--ui-drawer-size': size }"
    >
      <header class="ui-drawer__header">
        <h2>{{ title }}</h2>
        <button type="button" aria-label="Close drawer" @click="requestClose">×</button>
      </header>
      <div class="ui-drawer__body"><slot /></div>
    </aside>
  </div>
</template>

<style scoped>
.ui-drawer-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  justify-content: flex-end;
  /* dvh 可能比初始包含块更高（移动端地址栏收起），裁掉溢出避免多出一条滚动缝。 */
  overflow: hidden;
  background: var(--broca-color-overlay);
  z-index: 1000;
}
.ui-drawer-overlay--left {
  justify-content: flex-start;
}
.ui-drawer {
  /* 宽度走自定义属性：`size` 一律允许百分比/`min()`（如 `min(50%, 720px)`）。
     不用内联 `width` 是为了让下面的窄屏媒体查询能直接覆盖它（无需提权）。 */
  /* `width` 是外尺寸：边框不能额外加出去（VS Code webview 没有全局 border-box reset）。 */
  box-sizing: border-box;
  width: var(--ui-drawer-size, 480px);
  max-width: 100%;
  /* 整页风格：贴合**可视**视口。`100%`（= 初始包含块）在 iOS Safari 工具栏收放时
     会让底部按钮/输入框被压掉一截，`100dvh` 跟随地址栏变化；不支持的宿主回退 `100%`。 */
  height: 100%;
  height: 100dvh;
  overflow: auto;
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  border-left: 1px solid var(--broca-color-border);
  box-shadow: var(--broca-shadow-lg);
}
.ui-drawer--left {
  border-left: 0;
  border-right: 1px solid var(--broca-color-border);
}

/* 回归（VS Code webview / 手机）：`size="50%"` / `"600px"` 是按整窗设计的固定宽度，
 * 面板窄到 400px 时 50% 只剩 200px（内容全折行），600px 又会溢出。
 * 窄屏统一整宽铺满 —— 与 main 分支 web 版 `isMobile ? '100%' : '50%'` 一致。 */
@media (max-width: 640px) {
  .ui-drawer {
    width: 100%;
  }
}
.ui-drawer__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--broca-space-4);
  border-bottom: 1px solid var(--broca-color-border);
}
.ui-drawer__header button {
  min-width: var(--broca-touch-min);
  min-height: var(--broca-touch-min);
  border: 0;
  background: transparent;
  color: var(--broca-color-fg-muted);
  font-size: var(--broca-text-xl);
}
.ui-drawer__body {
  padding: var(--broca-space-4);
}
</style>
