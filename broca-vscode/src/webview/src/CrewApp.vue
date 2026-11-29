<script setup lang="ts">
/**
 * VS Code 编排面板（`crew.html`）。
 *
 * 页面本体是共享的 `CrewWorkspace` + `useCrewWorkspace()`，与 Web 端完全同源；
 * 宿主差异只有两处：编排配置文件的「打开文件」走 `HostBridge.openFile`，
 * 「查看聊天日志」通过既有 `openChat` 上行打开对应会话的聊天面板。
 */
import { ref } from 'vue'
import { CrewWorkspace, useCrewWorkspace, usePlatform } from '@broca/features'
import { UiConfirmHost, UiToastHost } from '@broca/ui'
import type { CrewExecution } from '@broca/protocol'
import { getMessenger } from './platform/messenger'
import { getInitialData } from './platform/vscodeApi'

const initial = getInitialData()
const platform = usePlatform()
const sessionId = ref(initial?.sessionId ?? '')

const crew = useCrewWorkspace({
  sessionId,
  openFile: (path: string) => {
    void platform.hostBridge.openFile(path)
  },
  onOpenChat: (execution: CrewExecution) => {
    getMessenger().postLegacy('openChat', {
      sessionId: execution.session_id,
      executionId: execution.execution_id,
    })
  },
})
</script>

<template>
  <!-- 页面留白与 Web 的 `.broca-view` 对齐（`padding: var(--broca-space-3)`）：
       `shell/documentShell.css` 把 body padding 清零以修「两侧黑边」，留白改由宿主页面负责。 -->
  <div class="broca-vscode-page">
    <CrewWorkspace v-bind="crew.props" v-on="crew.handlers" />
  </div>
  <UiToastHost />
  <UiConfirmHost />
</template>

<style>
.broca-vscode-page {
  padding: var(--broca-space-3);
}
</style>
