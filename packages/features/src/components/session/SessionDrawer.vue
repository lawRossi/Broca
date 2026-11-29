<script setup lang="ts">
import { computed } from 'vue'
import { UiDrawer } from '@broca/ui'
import { mobileClass } from './sessionModel.ts'

const props = withDefaults(
  defineProps<{
    visible: boolean
    title?: string
    mobile?: boolean
    keyword?: string
  }>(),
  { title: 'Sessions', mobile: false, keyword: '' },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  'update:keyword': [value: string]
  close: []
}>()

const size = computed(() => (props.mobile ? '100%' : '480px'))
</script>

<template>
  <div :class="['broca-session-drawer', mobileClass(mobile)]" data-testid="session-drawer" data-font-size="16px">
    <UiDrawer
      :model-value="visible"
      :title="title"
      :size="size"
      placement="left"
      data-testid="session-drawer-panel"
      @update:model-value="emit('update:visible', $event)"
      @close="emit('close')"
    >
      <div class="broca-session-drawer__body"><slot /></div>
    </UiDrawer>
  </div>
</template>

<style scoped>
/* C01: 16px prevents mobile Safari zoom when focusing inputs inside the drawer. */
.broca-session-drawer :deep(input.ui-input__native) {
  font-size: 16px;
}
.broca-session--mobile :deep(.ui-drawer) {
  max-width: 100vw;
  border-radius: 0;
}
.broca-session-drawer__body {
  margin-top: var(--broca-space-2);
}
</style>
