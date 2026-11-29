<script setup lang="ts">
/**
 * 客户端设置面板（Web / VS Code 共用）。
 *
 * 这些偏好属于客户端本地，不在服务端 `configs.json` 里：
 * - 主题：更换即时生效并持久化（`useTheme` 走 StoragePort，双写新键 + legacy 键；VS Code
 *   额外通过 `ThemeBridge.set` 写入 IDE 设置 `broca.theme`——webview 的 `setState` 快照
 *   随面板销毁，不写宿主配置的话 Reload Window 后会回到旧主题）。
 *   选项按平台命名——Web「跟随系统 / 浅色 / 深色」，VS Code「跟随 IDE / 浅色 / 深色」。
 * - 显示模式：草稿，保存后写入偏好并即时切换聊天视图。
 * - 连接地址（仅 VS Code）：保存后由宿主写入 IDE 配置（`broca.serverUrl` / `broca.wsUrl`）。
 *   Web 的地址由同源部署决定，因此不展示（见 C10 字段表 `client.serverUrl: web=false`）。
 */
import { computed, ref, watch } from 'vue'
import { usePlatform } from '@broca/protocol'
import { UiButton, UiInput, UiSelect } from '@broca/ui'
import type { DisplayMode } from '../../stores/preferences.ts'
import ThemeSelector from '../../themes/ThemeSelector.vue'
import type { ClientPreferences } from './clientPreferences.ts'

const props = withDefaults(
  defineProps<{
    displayMode?: DisplayMode
    serverUrl?: string
    wsUrl?: string
    saving?: boolean
  }>(),
  { displayMode: 'detail', serverUrl: '', wsUrl: '', saving: false },
)

const emit = defineEmits<{ save: [prefs: ClientPreferences] }>()

const ctx = usePlatform()
const isVSCode = computed(() => ctx.platform === 'vscode')

const displayMode = ref<DisplayMode>(props.displayMode)
const serverUrl = ref(props.serverUrl)
const wsUrl = ref(props.wsUrl)

watch(
  () => props.displayMode,
  (value) => {
    displayMode.value = value
  },
)
watch(
  () => props.serverUrl,
  (value) => {
    serverUrl.value = value
  },
)
watch(
  () => props.wsUrl,
  (value) => {
    wsUrl.value = value
  },
)

const displayModeOptions = [
  { label: '明细 (Detail)', value: 'detail', disabled: false },
  { label: '简洁 (Concise)', value: 'concise', disabled: false },
]

const dirty = computed(
  () =>
    displayMode.value !== props.displayMode ||
    (isVSCode.value && (serverUrl.value !== props.serverUrl || wsUrl.value !== props.wsUrl)),
)

function reset(): void {
  displayMode.value = props.displayMode
  serverUrl.value = props.serverUrl
  wsUrl.value = props.wsUrl
}

function save(): void {
  emit('save', {
    displayMode: displayMode.value,
    ...(isVSCode.value ? { serverUrl: serverUrl.value, wsUrl: wsUrl.value } : {}),
  })
}
</script>

<template>
  <section class="broca-settings-panel" data-testid="client-panel">
    <div class="broca-settings-panel__section">
      <h3>外观</h3>
      <div class="broca-form">
        <div class="broca-form__row">
          <label class="broca-form__label">主题</label>
          <div class="broca-form__control">
            <ThemeSelector />
            <p class="broca-form__hint" data-testid="client-theme-hint">
              切换即时生效，无需保存{{
                isVSCode ? '；已写入 IDE 设置 broca.theme，重载窗口后依然保留' : '（保存在本机浏览器）'
              }}
            </p>
          </div>
        </div>
        <div class="broca-form__row">
          <label class="broca-form__label">显示模式</label>
          <div class="broca-form__control">
            <UiSelect
              :model-value="displayMode"
              data-testid="client-display-mode"
              :options="displayModeOptions"
              @update:model-value="displayMode = String($event) as DisplayMode"
            />
            <p class="broca-form__hint">明细显示每一步，简洁只显示轮次摘要</p>
          </div>
        </div>
      </div>
    </div>

    <div v-if="isVSCode" class="broca-settings-panel__section">
      <h3>连接</h3>
      <div class="broca-form">
        <div class="broca-form__row">
          <label class="broca-form__label">Server URL</label>
          <div class="broca-form__control">
            <UiInput
              :model-value="serverUrl"
              data-testid="field-serverUrl"
              placeholder="http://localhost:9001"
              @update:model-value="serverUrl = String($event)"
            />
          </div>
        </div>
        <div class="broca-form__row">
          <label class="broca-form__label">WS URL</label>
          <div class="broca-form__control">
            <UiInput
              :model-value="wsUrl"
              data-testid="field-wsUrl"
              placeholder="http://localhost:6666"
              @update:model-value="wsUrl = String($event)"
            />
            <p class="broca-form__hint">写入 VS Code 设置后需重新加载窗口生效</p>
          </div>
        </div>
      </div>
    </div>

    <div class="broca-settings-panel__actions">
      <span v-if="dirty" class="broca-settings-panel__dirty" data-testid="client-dirty">有未保存的修改</span>
      <UiButton data-testid="client-reset" :disabled="!dirty || saving" @click="reset">重置</UiButton>
      <UiButton type="primary" data-testid="client-save" :loading="saving" :disabled="!dirty" @click="save"
        >保存客户端设置</UiButton
      >
    </div>
  </section>
</template>

<style scoped>
.broca-settings-panel {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-4);
}
.broca-settings-panel__section {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
  padding: var(--broca-space-4);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-lg, 8px);
  background: var(--broca-color-surface);
}
.broca-settings-panel__section h3 {
  margin: 0;
  font-size: var(--broca-text-base, 1rem);
  font-weight: 600;
  color: var(--broca-color-fg);
}
.broca-form {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.broca-form__row {
  display: grid;
  grid-template-columns: 8rem 1fr;
  gap: var(--broca-space-3);
  align-items: center;
}
.broca-form__label {
  text-align: right;
  color: var(--broca-color-fg);
  font-size: var(--broca-text-sm, 0.875rem);
}
.broca-form__control {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.broca-form__hint {
  margin: 0;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
.broca-settings-panel__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--broca-space-2);
}
.broca-settings-panel__dirty {
  margin-right: auto;
  font-size: var(--broca-text-xs, 0.75rem);
  color: var(--broca-color-fg-muted);
}
/* The row label already names the field; drop ThemeSelector's own label text. */
.broca-form__control :deep(.broca-theme-selector > span) {
  display: none;
}
@media (max-width: 640px) {
  .broca-form__row {
    grid-template-columns: 1fr;
    gap: var(--broca-space-1);
    align-items: start;
  }
  .broca-form__label {
    text-align: left;
  }
}
</style>
