<script setup lang="ts">
/**
 * 共享图片放大预览（lightbox）。
 *
 * 只有一份实现，Web / VS Code 由共享消息组件直接复用，宿主不需要写任何代码：
 * TurnCard 的历史附件缩略图、MessageItem 的图片附件都通过它放大。
 *
 * 交互：点击缩略图打开 → 图片按视口等比放大；点击图片在「适应屏幕 / 原始尺寸」
 * 间切换；多图可用 ←/→ 或左右按钮切换；Esc / 点击背景 / 关闭按钮退出。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { focusFirst, trapTab } from '@broca/ui'
import type { LightboxImage } from './imageGallery.ts'

const props = withDefaults(
  defineProps<{
    /** `null` 表示关闭；否则为 `images` 的下标。 */
    index: number | null
    images: readonly LightboxImage[]
    /** 允许点击图片在「适应屏幕 / 原始尺寸」之间切换。 */
    zoomable?: boolean
  }>(),
  { zoomable: true },
)

const emit = defineEmits<{
  'update:index': [value: number | null]
}>()

/** 只有「有下标且落在画廊范围内」才算打开（否则什么也不渲染、也不锁滚动）。 */
function isOpen(value: number | null | undefined): boolean {
  return typeof value === 'number' && value >= 0 && value < props.images.length
}

const current = computed(() => (props.index === null ? null : (props.images[props.index] ?? null)))
const hasMany = computed(() => props.images.length > 1)
const counter = computed(() => (props.index === null ? '' : `${props.index + 1} / ${props.images.length}`))
const zoomed = ref(false)

const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null
let previousOverflow: string | null = null

function close(): void {
  emit('update:index', null)
}

function step(delta: number): void {
  if (props.index === null) return
  const count = props.images.length
  if (count === 0) return
  // 切换图片保留缩放状态（左右翻页时手感不跳）。
  emit('update:index', (((props.index + delta) % count) + count) % count)
}

function toggleZoom(): void {
  if (!props.zoomable) return
  zoomed.value = !zoomed.value
}

function onKeydown(event: KeyboardEvent): void {
  if (props.index === null) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
    return
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    step(-1)
    return
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    step(1)
    return
  }
  if (panel.value) trapTab(panel.value, event)
}

// ===== 开关生命周期：锁滚动 + 焦点归还（与 UiDialog 保持一致的手感） =====
watch(
  () => props.index,
  async (next, previous) => {
    if (!isOpen(next)) {
      document.removeEventListener('keydown', onKeydown, true)
      if (previousOverflow !== null) {
        document.body.style.overflow = previousOverflow
        previousOverflow = null
      }
      if (previousFocus) {
        previousFocus.focus()
        previousFocus = null
      }
      return
    }
    // 只在「由关到开」时初始化；`immediate` 首帧 previous 为 undefined，同样算开。
    if (!isOpen(previous)) {
      zoomed.value = false
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      document.addEventListener('keydown', onKeydown, true)
      await nextTick()
      if (panel.value) focusFirst(panel.value)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  if (previousOverflow !== null) document.body.style.overflow = previousOverflow
  if (previousFocus) {
    previousFocus.focus()
    previousFocus = null
  }
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="current"
      ref="panel"
      class="broca-lightbox"
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="`图片预览：${current.name}`"
      @click.self="close"
    >
      <div class="broca-lightbox__bar" data-testid="image-lightbox-bar">
        <span class="broca-lightbox__name" data-testid="image-lightbox-name">{{ current.name }}</span>
        <span v-if="hasMany" class="broca-lightbox__counter" data-testid="image-lightbox-counter">{{ counter }}</span>
        <button
          type="button"
          class="broca-lightbox__button"
          data-testid="image-lightbox-close"
          aria-label="关闭预览"
          @click="close"
        >
          ×
        </button>
      </div>

      <button
        v-if="hasMany"
        type="button"
        class="broca-lightbox__nav broca-lightbox__nav--prev"
        data-testid="image-lightbox-prev"
        aria-label="上一张"
        @click="step(-1)"
      >
        ‹
      </button>

      <div
        class="broca-lightbox__stage"
        :class="{ 'is-zoomed': zoomed }"
        data-testid="image-lightbox-stage"
        @click.self="close"
      >
        <img
          :src="current.url"
          :alt="current.name"
          class="broca-lightbox__image"
          data-testid="image-lightbox-image"
          :class="{ 'is-zoomed': zoomed }"
          :title="zoomable ? (zoomed ? '点击恢复适应屏幕' : '点击查看原始尺寸') : current.name"
          @click="toggleZoom"
        />
      </div>

      <button
        v-if="hasMany"
        type="button"
        class="broca-lightbox__nav broca-lightbox__nav--next"
        data-testid="image-lightbox-next"
        aria-label="下一张"
        @click="step(1)"
      >
        ›
      </button>

      <div class="broca-lightbox__hint" aria-hidden="true">
        <span v-if="zoomable">点击图片{{ zoomed ? '恢复适应屏幕' : '查看原始尺寸' }}</span>
        <span v-if="hasMany">← / → 切换</span>
        <span>Esc 关闭</span>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.broca-lightbox {
  position: fixed;
  inset: 0;
  z-index: 1150;
  display: block;
  background: rgba(12, 14, 18, 0.86);
  overflow: hidden;
}
.broca-lightbox__bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  padding: 10px 12px;
  color: #f5f6f8;
  background: linear-gradient(rgba(0, 0, 0, 0.55), transparent);
}
.broca-lightbox__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--broca-text-sm);
}
.broca-lightbox__counter {
  flex-shrink: 0;
  font-size: var(--broca-text-xs);
  opacity: 0.8;
}
.broca-lightbox__button {
  flex-shrink: 0;
  min-width: var(--broca-touch-min);
  min-height: var(--broca-touch-min);
  border: 0;
  border-radius: var(--broca-radius-md);
  background: rgba(255, 255, 255, 0.12);
  color: inherit;
  font-size: var(--broca-text-xl);
  line-height: 1;
  cursor: pointer;
}
.broca-lightbox__button:focus-visible {
  background: rgba(255, 255, 255, 0.24);
  outline: var(--broca-focus-ring);
}

@media (hover: hover) {
  .broca-lightbox__button:hover {
    background: rgba(255, 255, 255, 0.24);
    outline: var(--broca-focus-ring);
  }
}
.broca-lightbox__stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 52px 56px;
  overflow: auto;
}
.broca-lightbox__image {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--broca-radius-md);
  background: rgba(255, 255, 255, 0.04);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
  cursor: zoom-in;
}
/* 原始尺寸模式：撤掉约束，交给 stage 滚动，便于查看大图细节。 */
.broca-lightbox__stage.is-zoomed {
  align-items: flex-start;
  justify-content: flex-start;
}
.broca-lightbox__image.is-zoomed {
  max-width: none;
  max-height: none;
  cursor: zoom-out;
}
.broca-lightbox__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
  width: 40px;
  height: 64px;
  border: 0;
  border-radius: var(--broca-radius-md);
  background: rgba(255, 255, 255, 0.12);
  color: #f5f6f8;
  font-size: 1.8rem;
  line-height: 1;
  cursor: pointer;
}
.broca-lightbox__nav:focus-visible {
  background: rgba(255, 255, 255, 0.24);
  outline: var(--broca-focus-ring);
}

@media (hover: hover) {
  .broca-lightbox__nav:hover {
    background: rgba(255, 255, 255, 0.24);
    outline: var(--broca-focus-ring);
  }
}
.broca-lightbox__nav--prev {
  left: 10px;
}
.broca-lightbox__nav--next {
  right: 10px;
}
.broca-lightbox__hint {
  position: absolute;
  bottom: 10px;
  left: 0;
  right: 0;
  z-index: 2;
  display: flex;
  justify-content: center;
  gap: var(--broca-space-3);
  color: rgba(245, 246, 248, 0.7);
  font-size: var(--broca-text-xs);
  pointer-events: none;
}
</style>
