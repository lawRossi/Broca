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
 *
 * 行尾的开关就是状态本身：开 = 已启用、关 = 已停用，不再额外挂一枚「已启用/已停用」
 * 徽标（同一个事实说两遍，还会在乐观更新/回弹的那一瞬间互相打架）。只有开关表达不了
 * 的异常状态才补一枚徽标：`failed`（没跑起来）、`unsupported`（当前宿主不支持）。
 *
 * 配置按钮的出现条件是 `row.has_config`（后端按磁盘是否存在 `<id>/configs.json` 判定）。
 */
import { computed } from 'vue'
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
  config: [id: string]
}>()

/** 开关已经表达得了的状态不配徽标；只剩这两种「开关说不清」的异常要解释。 */
type ExceptionalStatus = Extract<ExtensionStateStatus, 'failed' | 'unsupported'>

const BADGE: Record<ExceptionalStatus, { label: string; type: 'warning' | 'danger' }> = {
  failed: { label: '加载失败', type: 'danger' },
  unsupported: { label: '不适用', type: 'warning' },
}

interface DisplayRow extends ExtensionSettingsRow {
  /** `null` → 开关本身已是全部状态信息，不渲染徽标。 */
  readonly badge: { label: string; type: 'warning' | 'danger' } | null
}

const displayRows = computed<readonly DisplayRow[]>(() =>
  props.extensions.map((row) => ({
    ...row,
    badge: row.status === 'failed' || row.status === 'unsupported' ? BADGE[row.status] : null,
  })),
)

function sourceLabel(row: ExtensionSettingsRow): string {
  return row.loading === 'builtin' ? '内置' : '外部'
}

/**
 * `ExtensionHost` writes `missing <name>[, <name>]` for an `unsupported` extension, using the
 * `CAPABILITIES` identifiers from `@broca/ui`. Naming the capability is the difference between
 * 「不适用」 and an actionable hint: `缺少：screenCapture` is what tells a user who opened the page
 * over `http://<LAN-IP>` that screen capture needs https / localhost.
 */
function missingCapabilityNames(row: ExtensionSettingsRow): string {
  return (row.error ?? '').replace(/^missing\s+/u, '')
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
        v-for="row in displayRows"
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
            当前宿主不具备该扩展所需的能力<template v-if="missingCapabilityNames(row)">
              （缺少：{{ missingCapabilityNames(row) }}）</template
            >
          </p>
        </div>

        <div class="extensions-panel__actions">
          <UiTag v-if="row.badge" :type="row.badge.type" size="small" data-testid="extension-status">
            {{ row.badge.label }}
          </UiTag>
          <UiButton
            v-if="row.has_config"
            size="small"
            :disabled="props.busy"
            data-testid="extension-config"
            @click="emit('config', row.id)"
          >
            配置
          </UiButton>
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
