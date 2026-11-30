<script setup lang="ts">
/**
 * 聊天页右上角的 🔍（Task 5.2 从 `ChatWorkspace.vue` 迁入扩展）。
 *
 * 迁移理由：计划 5.2-AC2 要求「关掉消息搜索 → 入口从聊天页消失」。🔍 原本内建在核心
 * `ChatWorkspace` 里，关掉扩展只能让它变成静默 no-op（Phase 3 的过渡契约）——用户看不出
 * 区别，G2「停用即可观测」也就不成立。现在入口本身是扩展的贡献点，撤掉即消失。
 *
 * 与 `FilesEntryButton.vue`（📂）保持同一套约定：
 * - 类名 `broca-chat-workspace__icon-button` **与宿主同名**，宿主的
 *   `.broca-chat-workspace__header :deep(.ui-button.broca-chat-workspace__icon-button)`
 *   仍然命中本按钮；下面的 scoped 声明是同值副本，**改动需双向同步**。
 * - `data-testid="open-search"` 保持不变：e2e / 视觉基线 / `screens.test.ts` 都靠它定位。
 *
 * 点击不直接操作扩展内部状态，而是走自己注册的 `chatAction('search')`：与宿主原先的
 * `$emit('action', {}, 'search')` 同一条派发路径，扩展被移除时按钮与行为一起消失。
 */
import { inject } from 'vue'
import { BrocaChatActionsKey, type ExtensionRegistry } from '@broca/features'
import type { Message } from '@broca/protocol'
import { UiButton } from '@broca/ui'

const registry = inject<ExtensionRegistry | null>(BrocaChatActionsKey, null)

function openSearch(): void {
  registry?.chatActionFor('search')?.({} as Message)
}
</script>

<template>
  <UiButton
    class="broca-chat-workspace__icon-button"
    size="small"
    text
    aria-label="搜索"
    title="搜索消息"
    data-testid="open-search"
    @click="openSearch"
    >🔍</UiButton
  >
</template>

<style scoped>
/* 与 `packages/features/src/screens/ChatWorkspace.vue` 的
 * `.broca-chat-workspace__header :deep(.ui-button.broca-chat-workspace__icon-button)` **同值**。
 * 改一处必须改另一处，否则「🔍 的尺寸/颜色」会随挂载位置变化。 */
.broca-chat-workspace__icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 var(--broca-space-1);
  font-size: var(--broca-text-lg, 1.125rem);
  line-height: 1;
  color: var(--broca-color-fg-muted);
}
</style>
