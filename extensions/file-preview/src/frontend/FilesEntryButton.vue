<script setup lang="ts">
/**
 * 聊天页右上角的 📂（Task 3.4 从 `ChatWorkspace.vue` 的花括号块迁入扩展）。
 *
 * 为什么保留宿主的类名与 `data-testid`：像素/元素级门禁与 e2e 都靠它们定位
 * （`smoke: capability-gated entries…` 与 `open-files` 断言）。改名会让「样式零回退」
 * 变成一次静默的视觉回归，所以：
 *
 * - 类名 `broca-chat-workspace__icon-button` **与宿主同名**：宿主
 *   `ChatWorkspace.vue` 里的 `.broca-chat-workspace__header :deep(.ui-button.broca-chat-workspace__icon-button)`
 *   仍然命中本按钮（同一 DOM 祖先）；下面的 scoped 声明是它的**同值副本**，
 *   万一挂载位置变了也不丢样式。**改动需双向同步**（见 README）。
 * - 渲染完全一致：`UiButton size="small" text`、`aria-label="文件预览"`、
 *   `title="文件预览"`、`data-testid="open-files"`、内容 `📂`。
 */
import { inject } from 'vue'
import { UiButton } from '@broca/ui'
import { BrocaNavigationKey, useChatStore } from '@broca/features'

const navigation = inject(BrocaNavigationKey, null)
/**
 * 当前会话 id：文件浏览页的**默认目录**是会话 workspace，而 workspace 只有后端知道
 * （`/api/files?path=.&session_id=…` → `Session.workspace`）。不带这个参数时 📂 只能
 * 落到后端进程 cwd —— 「从聊天页进来不是我正在改的项目」就是这个缺口。
 *
 * `urlSessionId` 优先：切换会话的瞬间 `sessionId` 可能还是上一个会话的值。
 */
const chat = useChatStore()

function openFiles(): void {
  const sessionId = chat.urlSessionId || chat.sessionId
  // 没有会话时发出的 ref 与改造前逐字一致（不多一个 `params: undefined`，可断言可对比）。
  navigation?.navigate(sessionId ? { screen: 'files', params: { session_id: sessionId } } : { screen: 'files' })
}
</script>

<template>
  <UiButton
    class="broca-chat-workspace__icon-button"
    size="small"
    text
    aria-label="文件预览"
    title="文件预览"
    data-testid="open-files"
    @click="openFiles"
    >📂</UiButton
  >
</template>

<style scoped>
/* 与 `packages/features/src/screens/ChatWorkspace.vue` 的
 * `.broca-chat-workspace__header :deep(.ui-button.broca-chat-workspace__icon-button)` **同值**。
 * 改一处必须改另一处，否则「📂 的尺寸/颜色」会随挂载位置变化。 */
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
