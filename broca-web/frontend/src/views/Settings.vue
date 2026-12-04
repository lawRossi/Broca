<script setup lang="ts">
/**
 * Web 设置页宿主（薄壳）。
 *
 * 面板、字段映射与服务端调用全在共享 `SettingsWorkspace` + `useSettingsWorkspace`；
 * 这里只做三件事：登录守卫（未登录跳 `/auth`）、把 `chat` 的显示模式/sessionId 交给
 * 绑定层、把 `navigate` 意图翻译成路由。
 *
 * Task 5.2 追加第四件事：扩展启停。乐观更新与失败回弹都在 `useWebExtensions()` 里
 * （共享实现，VS Code 用的是同一份），本层只负责「成功无需提示（`restartRequired` 恒 false，
 * 保留防御分支）/ 失败后 toast」。
 */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { SettingsWorkspace, useChatStore, useSettingsWorkspace, useUserStore } from '@broca/features'
import type { DisplayMode } from '@broca/features'
import { usePlatform } from '@broca/protocol'
import { useWebExtensions } from '@/extensions/state'

const router = useRouter()
const userStore = useUserStore()
const chatStore = useChatStore()
const platform = usePlatform()
const webExtensions = useWebExtensions()
/** 一次只允许一个开关在飞：连点会产生并发写，回滚顺序也就不可预期了。 */
const toggling = ref(false)

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

async function onToggleExtension(id: string, enabled: boolean): Promise<void> {
  toggling.value = true
  try {
    const result = await webExtensions.setEnabled(id, enabled)
    // 防御分支：单进程新后端的 `restartRequired` 恒为 false（运行期装卸已生效），
    // 只有老后端或多 worker 部署才会走到这里 —— 那时才提醒需要在重启后生效。
    if (result?.restartRequired && webExtensions.summaries.value.find((row) => row.id === id)?.has_backend) {
      platform.feedback.info('后端扩展路由变更需重启服务生效')
    }
  } catch (error) {
    platform.feedback.error(`切换扩展失败：${errorMessage(error)}`)
  } finally {
    toggling.value = false
  }
}

function onReloadExtensions(): void {
  void webExtensions.reload()
}

onMounted(() => {
  // 每次进设置页对齐一次后端真源（降级语义：拉不到就保持当前状态）。
  void webExtensions.syncFromBackend()
})

const settingsWorkspace = useSettingsWorkspace({
  // 显示模式是聊天视图的状态（决定拉「明细消息」还是「精简 turn」），设置页只做代理。
  displayMode: () => chatStore.displayMode as DisplayMode,
  sessionId: () => chatStore.sessionId || '',
  // 未登录时先跳登录页，不去拉需要鉴权的配置。
  canEnter: () => {
    if (userStore.isLoggedIn) return true
    void router.push('/auth')
    return false
  },
  // 有 chat store 的宿主由它持久化并按新模式重载数据（明细/精简是两套数据源）。
  onDisplayModeChange: (mode) => chatStore.setDisplayMode(mode),
  onNavigate: (ref) => {
    void router.push(ref.screen === 'chat' ? '/chat' : '/settings')
  },
  extensions: () => webExtensions.rows.value,
  extensionsBusy: () => toggling.value,
  onToggleExtension: (id, enabled) => {
    void onToggleExtension(id, enabled)
  },
  onReloadExtensions,
})
</script>

<template>
  <div class="broca-view">
    <SettingsWorkspace v-bind="settingsWorkspace.workspaceProps" v-on="settingsWorkspace.workspaceHandlers" />
  </div>
</template>

<style scoped>
.broca-view {
  padding: var(--broca-space-3);
}
</style>
