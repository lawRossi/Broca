<script setup lang="ts">
/**
 * 扩展设置面板（Web / VS Code 共用，Task 5.2）。
 *
 * 纯展示 + emit：不发请求、不碰 `ExtensionHost`。列表由宿主通过
 * `useSettingsWorkspace({ extensions })` 注入（`ExtensionSettingsRow` 已经把
 * 「后端持久化的 enabled」和「本页实时的 status」合到一行），开关操作回落到宿主的
 * `onToggleExtension` —— 那里才有乐观更新 + 失败回弹 + toast。
 *
 * 为什么不用 `UiTable`：它的单元格渲染是 `String(row[prop])`，交互控件（开关/徽标）
 * 无法进入单元格；这里用语义化列表，视觉仍走 `--broca-*` token。
 */
import { UiButton, UiSwitch, UiTag } from '@broca/ui'
import type { ExtensionStateStatus } from '../../extensions/host'
import type { ExtensionSettingsRow } from '../../extensions/state'

const props = withDefaults(
  defineProps<{
    extensions: readonly ExtensionSettingsRow[]
    busy?: boolean
  }>(),
  { busy: false },
)

const emit = defineEmits<{
  toggle: [id: string, enabled: boolean]
  reload: []
}>()

const STATUS_LABEL: Record<ExtensionStateStatus, string> = {
  active: '已启用',
  disabled: '已停用',
  unsupported: '不适用',
  failed: '加载失败',
}

const STATUS_TYPE: Record<ExtensionStateStatus, 'success' | 'info' | 'warning' | 'danger'> = {
  active: 'success',
  disabled: 'info',
  unsupported: 'warning',
  failed: 'danger',
}

function sourceLabel(row: ExtensionSettingsRow): string {
  return row.loading === 'builtin' ? '内置' : '外部'
}
</script>

<template>
  <section class="extensions-panel" data-testid="extensions-panel">
    <header class="extensions-panel__header">
      <div>
        <h2 class="extensions-panel__title">扩展</h2>
        <p class="extensions-panel__hint">
          关闭某个扩展后，它贡献的入口与页面会立即消失；刷新后仍保持关闭。后端路由需重启服务生效。
        </p>
      </div>
      <UiButton size="small" :disabled="props.busy" data-testid="extensions-reload" @click="emit('reload')">
        重新扫描
      </UiButton>
    </header>

    <p v-if="props.extensions.length === 0" class="extensions-panel__empty" data-testid="extensions-empty">
      未发现扩展
    </p>

    <ul v-else class="extensions-panel__list">
      <li
        v-for="row in props.extensions"
        :key="row.id"
        class="extensions-panel__row"
        data-testid="extension-row"
        :data-extension-id="row.id"
      >
        <div class="extensions-panel__identity">
          <span class="extensions-panel__name" data-testid="extension-name">{{ row.name }}</span>
          <span class="extensions-panel__meta">
            v{{ row.version }}
            <span class="extensions-panel__dot">·</span>
            <span data-testid="extension-source">{{ sourceLabel(row) }}</span>
            <span class="extensions-panel__dot">·</span>
            <span data-testid="extension-hosts">{{ row.hosts.join(' / ') }}</span>
            <template v-if="row.has_backend">
              <span class="extensions-panel__dot">·</span>
              <span data-testid="extension-backend">含后端</span>
            </template>
          </span>
          <p v-if="row.description" class="extensions-panel__description">{{ row.description }}</p>
          <p v-if="row.status === 'failed' && row.error" class="extensions-panel__error" data-testid="extension-error">
            {{ row.error }}
          </p>
          <p v-else-if="row.status === 'unsupported'" class="extensions-panel__error" data-testid="extension-error">
            当前宿主不具备该扩展所需的能力
          </p>
        </div>

        <div class="extensions-panel__actions">
          <UiTag :type="STATUS_TYPE[row.status]" size="small" data-testid="extension-status">
            {{ STATUS_LABEL[row.status] }}
          </UiTag>
          <UiSwitch
            :model-value="row.enabled"
            :disabled="props.busy"
            :aria-label="`启用 ${row.name}`"
            data-testid="extension-toggle"
            @update:model-value="(value: boolean) => emit('toggle', row.id, value)"
          />
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.extensions-panel {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-3);
}
.extensions-panel__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--broca-space-3);
}
.extensions-panel__title {
  margin: 0;
  font-size: var(--broca-text-base, 1rem);
  font-weight: 700;
  color: var(--broca-color-fg);
}
.extensions-panel__hint {
  margin: var(--broca-space-1) 0 0;
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-muted, var(--broca-color-fg));
}
.extensions-panel__empty {
  margin: 0;
  padding: var(--broca-space-4);
  text-align: center;
  color: var(--broca-color-muted, var(--broca-color-fg));
  border: 1px dashed var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
}
.extensions-panel__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-2);
}
.extensions-panel__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--broca-space-3);
  padding: var(--broca-space-3);
  background: var(--broca-color-surface);
  border: 1px solid var(--broca-color-border);
  border-radius: var(--broca-radius-md, 8px);
}
.extensions-panel__identity {
  display: flex;
  flex-direction: column;
  gap: var(--broca-space-1);
  min-width: 0;
}
.extensions-panel__name {
  font-weight: 600;
  color: var(--broca-color-fg);
}
.extensions-panel__meta {
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-muted, var(--broca-color-fg));
}
.extensions-panel__dot {
  margin-inline: var(--broca-space-1);
}
.extensions-panel__description {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-muted, var(--broca-color-fg));
}
.extensions-panel__error {
  margin: 0;
  font-size: var(--broca-text-sm, 0.875rem);
  color: var(--broca-color-danger);
}
.extensions-panel__actions {
  display: flex;
  align-items: center;
  gap: var(--broca-space-2);
  flex-shrink: 0;
}
</style>
