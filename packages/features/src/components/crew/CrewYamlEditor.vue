<script setup lang="ts">
/**
 * 编排配置编辑器（对齐 main 分支 `components/CrewYamlEditor.vue`）。
 *
 * 纯展示容器：本组件只发出意图（validate / save / submit / loadConfig），
 * 校验、保存与提交由宿主经 `useCrewWorkspace()` 落到 `useCrewStore()`。
 * 「另存为新文件」的文件名输入在组件内用 `UiDialog` 完成——平台层
 * `FeedbackPort` 没有 prompt 能力，共享层不能依赖 Element Plus 的 MessageBox。
 */
import { computed, ref, watch } from 'vue'
import type { CrewConfigFile } from '@broca/protocol'
import { UiButton, UiDialog, UiInput, UiSelect, UiTag } from '@broca/ui'
import { shortId } from './crewModel.ts'
import type { CrewSessionOption, CrewYamlSavePayload, CrewYamlSubmitPayload } from './crewModel.ts'
import { CREW_TEMPLATES, DEFAULT_CREW_FILENAME, isValidCrewFilename, type CrewTemplate } from './crewTemplates.ts'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    yaml: string
    errors?: readonly string[]
    validating?: boolean
    saving?: boolean
    submitting?: boolean
    templates?: readonly CrewTemplate[]
    configFiles?: readonly CrewConfigFile[]
    sessionId?: string
    sessionOptions?: readonly CrewSessionOption[]
    filename?: string
    mobile?: boolean
    testId?: string
  }>(),
  {
    errors: () => [],
    validating: false,
    saving: false,
    submitting: false,
    templates: () => CREW_TEMPLATES,
    configFiles: () => [],
    sessionId: '',
    sessionOptions: () => [],
    filename: '',
    mobile: false,
    testId: 'crew-yaml-editor',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'update:yaml': [value: string]
  'update:sessionId': [value: string]
  validate: []
  save: [payload: CrewYamlSavePayload]
  submit: [payload: CrewYamlSubmitPayload]
  loadConfig: [filename: string]
  close: []
}>()

const section = ref<'templates' | 'configs'>('templates')
const selectedTemplate = ref('')
const validated = ref(false)
const localNotice = ref('')
const filenameDialogVisible = ref(false)
const filenameDraft = ref(DEFAULT_CREW_FILENAME)
const filenameError = ref('')

const lineCount = computed(() => (props.yaml ? props.yaml.split('\n').length : 0))
const editingExisting = computed(() => Boolean(props.filename))
const isValid = computed(() => validated.value && props.errors.length === 0)

watch(
  () => props.yaml,
  () => {
    validated.value = false
  },
)
watch(
  () => props.errors,
  () => {
    validated.value = true
  },
)
watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      localNotice.value = ''
      filenameDialogVisible.value = false
      filenameError.value = ''
    }
  },
)

function pickTemplate(template: CrewTemplate): void {
  selectedTemplate.value = template.id
  localNotice.value = ''
  emit('update:yaml', template.yaml)
}

function onInput(event: Event): void {
  emit('update:yaml', (event.target as HTMLTextAreaElement).value)
}

function onValidate(): void {
  if (!props.yaml.trim()) {
    localNotice.value = '请输入 YAML 配置'
    return
  }
  localNotice.value = ''
  emit('validate')
}

function requireContent(): boolean {
  if (props.yaml.trim()) return true
  localNotice.value = '请输入 YAML 配置'
  return false
}

function onSave(): void {
  if (!requireContent()) return
  if (editingExisting.value) {
    emit('save', { content: props.yaml })
    return
  }
  filenameDraft.value = DEFAULT_CREW_FILENAME
  filenameError.value = ''
  filenameDialogVisible.value = true
}

function confirmFilename(): void {
  const name = filenameDraft.value.trim()
  if (!isValidCrewFilename(name)) {
    filenameError.value = '文件名必须以 .yaml 或 .yml 结尾'
    return
  }
  filenameDialogVisible.value = false
  emit('save', { content: props.yaml, filename: name })
}

function onSubmit(): void {
  if (!requireContent()) return
  if (!props.sessionId) {
    localNotice.value = '请先选择一个会话'
    return
  }
  localNotice.value = ''
  emit('submit', { content: props.yaml, sessionId: props.sessionId })
}

function close(): void {
  emit('update:modelValue', false)
  emit('close')
}
</script>

<template>
  <UiDialog
    :model-value="modelValue"
    title="编排配置编辑器"
    width="880px"
    :fullscreen="mobile"
    :close-on-click-modal="false"
    :data-testid="testId"
    @update:model-value="emit('update:modelValue', $event)"
    @close="emit('close')"
  >
    <div class="broca-crew-yaml">
      <aside class="broca-crew-yaml__side">
        <div class="broca-crew-yaml__switch" role="group" aria-label="配置来源">
          <UiButton
            size="small"
            :type="section === 'templates' ? 'primary' : 'default'"
            data-testid="crew-yaml-templates"
            @click="section = 'templates'"
            >模板</UiButton
          >
          <UiButton
            size="small"
            :type="section === 'configs' ? 'primary' : 'default'"
            data-testid="crew-yaml-configs"
            @click="section = 'configs'"
            >已有配置</UiButton
          >
        </div>

        <div v-if="section === 'templates'" class="broca-crew-yaml__group">
          <span class="broca-crew-yaml__label">预置模板</span>
          <UiButton
            v-for="template in templates"
            :key="template.id"
            size="small"
            :type="selectedTemplate === template.id ? 'primary' : 'default'"
            :data-testid="`crew-yaml-template-${template.id}`"
            @click="pickTemplate(template)"
            >{{ template.label }}</UiButton
          >
        </div>

        <div v-else class="broca-crew-yaml__group">
          <span class="broca-crew-yaml__label">
            已有编排配置
            <template v-if="configFiles.length">({{ configFiles.length }})</template>
          </span>
          <p v-if="!configFiles.length" class="broca-crew-yaml__hint" data-testid="crew-yaml-configs-empty">
            暂无已有配置，请先在「已有编排」Tab 中选择工作空间
          </p>
          <template v-else>
            <button
              v-for="config in configFiles"
              :key="config.filename"
              type="button"
              class="broca-crew-yaml__config"
              data-testid="crew-yaml-load-config"
              @click="emit('loadConfig', config.filename)"
            >
              <span class="broca-crew-yaml__config-name">{{ config.name || config.filename }}</span>
              <span class="broca-crew-yaml__config-meta">
                <UiTag v-if="config.orchestrator_type" size="small" type="info" effect="plain">
                  {{ config.orchestrator_type }}
                </UiTag>
                <UiTag v-if="config.parse_error" size="small" type="danger">错误</UiTag>
              </span>
              <span class="broca-crew-yaml__config-file">{{ config.filename }}</span>
            </button>
          </template>
        </div>

        <div class="broca-crew-yaml__target">
          <span class="broca-crew-yaml__label">目标 Session</span>
          <UiTag v-if="sessionId" type="primary" size="small" effect="plain" data-testid="crew-yaml-fixed-session">
            {{ shortId(sessionId) }}
          </UiTag>
          <UiSelect
            v-else
            :model-value="sessionId"
            :options="sessionOptions.map((item) => ({ label: item.label, value: item.value, disabled: false }))"
            placeholder="选择 Session"
            data-testid="crew-yaml-session-select"
            @update:model-value="emit('update:sessionId', String($event ?? ''))"
          />
        </div>

        <UiButton size="small" :loading="validating" data-testid="crew-yaml-validate" @click="onValidate"
          >校验配置</UiButton
        >
      </aside>

      <div class="broca-crew-yaml__main">
        <div class="broca-crew-yaml__editor">
          <div class="broca-crew-yaml__editor-head">
            <span>YAML 配置 ({{ lineCount }} 行)</span>
            <span class="broca-crew-yaml__editor-tip">支持 YAML 1.2 格式</span>
          </div>
          <textarea
            class="broca-crew-yaml__input"
            data-testid="crew-yaml-input"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            placeholder="在此输入或粘贴 Crew YAML 配置…"
            :value="yaml"
            @input="onInput"
          />
        </div>

        <aside v-if="errors.length" class="broca-crew-yaml__errors" role="alert" data-testid="crew-yaml-errors">
          <span class="broca-crew-yaml__errors-title">校验错误</span>
          <pre class="broca-crew-yaml__errors-body">{{ errors.join('\n') }}</pre>
        </aside>
      </div>

      <p v-if="localNotice" class="broca-crew-yaml__notice" role="status" data-testid="crew-yaml-notice">
        {{ localNotice }}
      </p>
    </div>

    <template #footer>
      <div class="broca-crew-yaml__footer">
        <UiTag v-if="isValid" type="success" size="small" data-testid="crew-yaml-valid">校验通过</UiTag>
        <UiTag v-else-if="errors.length" type="danger" size="small" data-testid="crew-yaml-invalid">配置有误</UiTag>
        <UiTag v-if="editingExisting" type="info" size="small" effect="plain" data-testid="crew-yaml-filename">
          {{ filename }}
        </UiTag>
        <span class="broca-crew-yaml__spacer" />
        <UiButton size="small" data-testid="crew-yaml-cancel" @click="close">取消</UiButton>
        <UiButton size="small" :loading="saving" data-testid="crew-yaml-save" @click="onSave">保存</UiButton>
        <UiButton size="small" type="primary" :loading="submitting" data-testid="crew-yaml-submit" @click="onSubmit"
          >提交编排</UiButton
        >
      </div>
    </template>
  </UiDialog>

  <UiDialog
    :model-value="filenameDialogVisible"
    title="保存为新文件"
    width="360px"
    @update:model-value="filenameDialogVisible = $event"
  >
    <UiInput
      v-model="filenameDraft"
      placeholder="crew.yaml"
      :error="filenameError || undefined"
      data-testid="crew-yaml-filename-input"
    />
    <p v-if="filenameError" class="broca-crew-yaml__filename-error" role="alert">{{ filenameError }}</p>
    <template #footer>
      <UiButton size="small" @click="filenameDialogVisible = false">取消</UiButton>
      <UiButton size="small" type="primary" data-testid="crew-yaml-filename-confirm" @click="confirmFilename">
        保存
      </UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.broca-crew-yaml {
  display: flex;
  flex-wrap: wrap;
  gap: var(--broca-space-3);
  min-height: 24rem;
}
.broca-crew-yaml__side {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
  width: 12rem;
  flex-shrink: 0;
}
.broca-crew-yaml__switch {
  display: flex;
  gap: var(--broca-space-1);
}
.broca-crew-yaml__switch :deep(.ui-button) {
  flex: 1 1 0;
}
.broca-crew-yaml__group {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.broca-crew-yaml__label {
  font-size: var(--broca-text-sm);
  font-weight: 600;
  color: var(--broca-color-fg);
}
.broca-crew-yaml__hint {
  margin: 0;
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-yaml__config {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  padding: var(--broca-space-2);
  text-align: left;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  cursor: pointer;
}
@media (hover: hover) {
  .broca-crew-yaml__config:hover {
    border-color: var(--broca-color-primary);
  }
}
.broca-crew-yaml__config-name {
  font-size: var(--broca-text-sm);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-crew-yaml__config-meta {
  display: flex;
  gap: var(--broca-space-1);
}
.broca-crew-yaml__config-file {
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.broca-crew-yaml__target {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  margin-top: auto;
  padding-top: var(--broca-space-2);
  border-top: 1px solid var(--broca-color-border);
}
.broca-crew-yaml__main {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
  flex: 1 1 20rem;
  min-width: 0;
}
.broca-crew-yaml__editor {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md);
  overflow: hidden;
  flex: 1 1 auto;
}
.broca-crew-yaml__editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-2);
  padding: var(--broca-space-1) var(--broca-space-2);
  background: var(--broca-color-surface-raised);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-fg-muted);
}
.broca-crew-yaml__editor-tip {
  color: var(--broca-color-fg-muted);
}
.broca-crew-yaml__input {
  flex: 1 1 auto;
  min-height: 18rem;
  width: 100%;
  padding: var(--broca-space-2);
  border: 0;
  resize: vertical;
  background: var(--broca-color-surface);
  color: var(--broca-color-fg);
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-sm);
  line-height: 1.6;
  tab-size: 2;
}
.broca-crew-yaml__input:focus-visible {
  outline: 2px solid var(--broca-color-focus);
  outline-offset: -2px;
}
.broca-crew-yaml__errors {
  border: 1px solid var(--broca-color-danger);
  border-radius: var(--broca-radius-md);
  background: var(--broca-color-surface);
  padding: var(--broca-space-2);
}
.broca-crew-yaml__errors-title {
  font-size: var(--broca-text-sm);
  font-weight: 600;
  color: var(--broca-color-danger);
}
.broca-crew-yaml__errors-body {
  margin: var(--broca-space-1) 0 0;
  max-height: 10rem;
  overflow: auto;
  font-family: var(--broca-font-mono);
  font-size: var(--broca-text-xs);
  color: var(--broca-color-danger);
  white-space: pre-wrap;
}
.broca-crew-yaml__notice {
  flex: 1 1 100%;
  margin: 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-warning);
}
.broca-crew-yaml__footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--broca-space-2);
}
.broca-crew-yaml__spacer {
  flex: 1 1 auto;
}
.broca-crew-yaml__filename-error {
  margin: var(--broca-space-2) 0 0;
  font-size: var(--broca-text-sm);
  color: var(--broca-color-danger);
}
@media (max-width: 640px) {
  .broca-crew-yaml__side {
    width: 100%;
  }
  .broca-crew-yaml__input {
    font-size: var(--broca-text-base);
  }
}
</style>
