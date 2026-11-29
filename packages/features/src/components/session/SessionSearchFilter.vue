<script setup lang="ts">
import { UiButton, UiInput } from '@broca/ui'

withDefaults(
  defineProps<{
    keyword?: string
    category?: string
    showCreate?: boolean
  }>(),
  { keyword: '', category: '', showCreate: true },
)

const emit = defineEmits<{
  'update:keyword': [value: string]
  'update:category': [value: string]
  create: []
}>()
</script>

<template>
  <div class="broca-session-filter" data-font-size="16px">
    <UiInput
      :model-value="keyword"
      placeholder="Search sessions"
      aria-label="Session keyword"
      data-testid="session-filter-input"
      @update:model-value="emit('update:keyword', String($event))"
    />
    <UiButton v-if="showCreate" type="primary" data-testid="session-create" @click="emit('create')">创建</UiButton>
  </div>
</template>

<style scoped>
/* C01: retain 16px on mobile inputs. */
.broca-session-filter {
  font-size: 16px;
}
.broca-session-filter :deep(input.ui-input__native) {
  font-size: 16px;
}
.broca-session-filter {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
  align-items: center;
}
/* 搜索框占满剩余宽度，新建按钮保持自身宽度 */
.broca-session-filter :deep(.ui-input) {
  flex: 1 1 12rem;
  min-width: 0;
}
.broca-session-filter :deep(.ui-button) {
  flex: 0 0 auto;
}
</style>
