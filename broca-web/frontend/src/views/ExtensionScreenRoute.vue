<script setup lang="ts">
/**
 * Route shell for whole-page extension screens (Task 3.5).
 *
 * The route is owned by the host; the page behind it is owned by an extension. This file
 * is the only place that knows both, so it stays tiny and route-agnostic in spirit: today
 * it backs `/files`, and the only host input that screen takes is the `?path=` deep link.
 *
 * `?path=` is the **single source of truth** for which file is open (the pre-migration
 * host view documented the same invariant): the extension receives it as a prop
 * through `<ExtensionScreen :scope>`, so a reload / shared link / back button all land on
 * the same view without any extra state.
 *
 * When `@broca/ext-file-preview` is disabled, `<ExtensionScreen>` renders its
 * "该页面由扩展提供，当前未启用" placeholder instead of a blank page.
 */
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ExtensionScreen } from '@broca/features'

const route = useRoute()

/** `?path=` may repeat; vue-router gives an array — the first value wins. */
const path = computed(() => {
  const value = route.query.path
  return Array.isArray(value) ? value[0] : value
})
</script>

<template>
  <ExtensionScreen name="files" :scope="{ path }" />
</template>
