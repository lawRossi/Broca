<script setup lang="ts">
/**
 * Web 设置页宿主（薄壳）。
 *
 * 面板、字段映射与服务端调用全在共享 `SettingsWorkspace` + `useSettingsWorkspace`；
 * 这里只做三件事：登录守卫（未登录跳 `/auth`）、把 `chat` 的显示模式/sessionId 交给
 * 绑定层、把 `navigate` 意图翻译成路由。
 */
import { useRouter } from 'vue-router'
import { SettingsWorkspace, useChatStore, useSettingsWorkspace, useUserStore } from '@broca/features'
import type { DisplayMode } from '@broca/features'

const router = useRouter()
const userStore = useUserStore()
const chatStore = useChatStore()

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
