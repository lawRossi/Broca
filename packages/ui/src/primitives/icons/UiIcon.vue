<script setup lang="ts">
import { computed } from 'vue'
import type { IconName } from './names.ts'
import { ICON_PATHS, ICON_VIEW_BOX } from './paths.ts'

const props = withDefaults(
  defineProps<{
    name: IconName
    size?: number | string
    spin?: boolean
  }>(),
  { size: '1em', spin: false },
)

const pixelSize = computed(() => (typeof props.size === 'number' ? `${props.size}px` : props.size))
const paths = computed(() => ICON_PATHS[props.name] ?? [])
</script>

<template>
  <svg
    class="ui-icon"
    :class="{ 'ui-icon--spin': props.spin }"
    :width="pixelSize"
    :height="pixelSize"
    :viewBox="ICON_VIEW_BOX"
    role="img"
    :aria-label="props.name"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    focusable="false"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      v-for="(path, index) in paths"
      :key="index"
      :d="path.d"
      :fill="path.filled ? 'currentColor' : 'none'"
      :stroke="path.filled ? 'none' : 'currentColor'"
      :fill-rule="path.evenodd ? 'evenodd' : undefined"
    />
  </svg>
</template>

<style scoped>
.ui-icon {
  display: inline-block;
  flex: none;
  vertical-align: middle;
}

.ui-icon--spin {
  transform-origin: center;
  animation: ui-icon-spin 1s linear infinite;
}

@keyframes ui-icon-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-icon--spin {
    animation-duration: 3s;
  }
}
</style>
