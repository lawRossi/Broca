<script setup lang="ts">
import { computed } from 'vue'
import { UiButton, UiInput, UiSwitch } from '@broca/ui'

const props = withDefaults(
  defineProps<{
    keyword?: string
    category?: string
    showCreate?: boolean
    /**
     * 当前打开的项目路径（VS Code 宿主注入）。
     *
     * 空串表示「没有这个概念」：Web 端不带这个值，于是「只看当前项目」开关整个不出现，
     * 两端差异只剩这一个 prop（不在组件里判断平台）。
     */
    workspaceScope?: string
    /** 「只看当前项目」开关状态（默认由抽屉在拿到 workspaceScope 时打开）。 */
    filterByWorkspace?: boolean
  }>(),
  { keyword: '', category: '', showCreate: true, workspaceScope: '', filterByWorkspace: false },
)

const emit = defineEmits<{
  'update:keyword': [value: string]
  'update:category': [value: string]
  'update:filterByWorkspace': [value: boolean]
  create: []
}>()

const showWorkspaceFilter = computed(() => props.workspaceScope.trim().length > 0)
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
    <!-- 开关本体自己 emit；文字单独绑定点击，避免冒泡造成「点一次翻两次」 -->
    <span
      v-if="showWorkspaceFilter"
      class="broca-session-filter__scope"
      :title="`只看 ${workspaceScope} 下的会话`"
      data-testid="session-workspace-filter-wrap"
    >
      <UiSwitch
        :model-value="filterByWorkspace"
        size="small"
        aria-label="只看当前项目"
        data-testid="session-workspace-filter"
        @update:model-value="emit('update:filterByWorkspace', $event)"
      />
      <span
        class="broca-session-filter__scope-label"
        data-testid="session-workspace-filter-label"
        @click="emit('update:filterByWorkspace', !filterByWorkspace)"
        >只看当前项目</span
      >
    </span>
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
/* 「只看当前项目」：开关 + 文案整体不换行、不参与伸缩 */
.broca-session-filter__scope {
  display: inline-flex;
  flex: 0 0 auto;
  gap: var(--broca-space-1);
  align-items: center;
}
.broca-session-filter__scope-label {
  color: var(--broca-color-fg-muted, #6b7280);
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
}
</style>
