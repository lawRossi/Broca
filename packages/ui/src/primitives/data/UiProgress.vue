<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    percentage: number
    status?: 'exception' | 'success' | undefined
    strokeWidth?: number
    showText?: boolean
    label?: string
  }>(),
  { strokeWidth: 6, showText: true, label: 'Progress' },
)

const clamped = computed(() => Math.min(100, Math.max(0, props.percentage)))
</script>

<template>
  <div
    class="ui-progress"
    role="progressbar"
    :aria-label="label"
    :aria-valuenow="clamped"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuetext="`${clamped}%`"
  >
    <div class="ui-progress__track" :style="{ height: `${strokeWidth}px` }">
      <div
        class="ui-progress__bar"
        :class="`ui-progress__bar--${status ?? 'active'}`"
        :style="{ width: `${clamped}%` }"
      />
    </div>
    <span v-if="showText" class="ui-progress__text">{{ clamped }}%</span>
  </div>
</template>

<style scoped>
.ui-progress {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  color: var(--broca-color-fg);
}
.ui-progress__track {
  flex: 1;
  overflow: hidden;
  border-radius: var(--broca-radius-full);
  background: var(--broca-color-surface-raised);
}
.ui-progress__bar {
  height: 100%;
  background: var(--broca-color-primary);
}
.ui-progress__bar--success {
  background: var(--broca-color-success);
}
.ui-progress__bar--exception {
  background: var(--broca-color-danger);
}
.ui-progress__text {
  min-width: 3ch;
  font-size: var(--broca-text-sm);
}
</style>
