<script setup lang="ts">
/**
 * 新建任务弹窗（Web / VS Code 共用）。
 *
 * `main` 分支用两次 `ElMessageBox.prompt` 依次收集名称与描述；共享层改用同一套
 * `@broca/ui` 弹窗一次收集，文案与校验提示保持一致（名称为空 → 「任务名称不能为空」）。
 */
import { computed, reactive, watch } from 'vue'
import { UiButton, UiDialog, UiInput } from '@broca/ui'

const props = withDefaults(
  defineProps<{
    visible: boolean
    creating?: boolean
    mobile?: boolean
  }>(),
  { creating: false, mobile: false },
)

const emit = defineEmits<{
  'update:visible': [value: boolean]
  create: [payload: { name: string; description: string }]
}>()

const form = reactive({ name: '', description: '' })
const error = reactive({ name: '', description: '' })

watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      form.name = ''
      form.description = ''
      error.name = ''
      error.description = ''
    }
  },
)

const open = computed({
  get: () => props.visible,
  set: (value: boolean) => emit('update:visible', value),
})

function submit(): void {
  const name = form.name.trim()
  const description = form.description.trim()
  error.name = name ? '' : '任务名称不能为空'
  error.description = description ? '' : '任务描述不能为空'
  if (error.name || error.description) return
  emit('create', { name, description })
}
</script>

<template>
  <UiDialog v-model="open" title="创建新任务" width="480px" :fullscreen="mobile" data-testid="create-task-dialog">
    <div class="broca-create-task">
      <label class="broca-create-task__field">
        <span>任务名称</span>
        <UiInput v-model="form.name" size="small" placeholder="任务名称" data-testid="create-task-name" />
        <small v-if="error.name" class="broca-create-task__error">{{ error.name }}</small>
      </label>
      <label class="broca-create-task__field">
        <span>任务描述</span>
        <UiInput
          v-model="form.description"
          size="small"
          type="textarea"
          :rows="3"
          placeholder="任务描述"
          data-testid="create-task-description"
        />
        <small v-if="error.description" class="broca-create-task__error">{{ error.description }}</small>
      </label>
    </div>
    <template #footer>
      <UiButton size="small" data-testid="create-task-cancel" @click="open = false">取消</UiButton>
      <UiButton type="primary" size="small" :loading="creating" data-testid="create-task-submit" @click="submit">
        {{ creating ? '创建中...' : '创建' }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-create-task {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-create-task__field {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-fg);
}
.broca-create-task__error {
  color: var(--broca-color-danger);
  font-size: var(--broca-text-xs, 0.75rem);
}
</style>
