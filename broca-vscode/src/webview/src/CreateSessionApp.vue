<script setup lang="ts">
/**
 * 独立「创建会话」面板的页面壳。
 *
 * 除下面三件事外没有平台逻辑，其余全部由共享 `CreateSessionDialog` 承担：
 *   1. 工作目录默认值 = 宿主注入的「VS Code 打开的项目路径」（`init-data.workspacePath`）；
 *   2. `createSession` 信封调用由宿主执行创建（宿主负责提示 / 关面板 / 跳转新会话）；
 *   3. 宿主回 `error` downlink 或失败信封时把弹窗重新打开并显示错误文案。
 *
 * 提交中要挡住「弹窗自己收起」：`CreateSessionDialog` 提交时会 emit
 * `update:visible(false)`，这里若照做就会闪一下白屏；只有用户主动取消时才通知宿主关面板。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { CreateSessionDialog } from '@broca/features'
import type { CreateSessionParams } from '@broca/protocol'
import { extensionToWebViewChannels } from '@broca/protocol'
import { getMessenger } from './platform/messenger'
import { getInitialData } from './platform/vscodeApi'

const workspacePath = (getInitialData()?.workspacePath ?? '').trim()
const messenger = getMessenger()

const visible = ref(true)
const creating = ref(false)
const errorMessage = ref('')
let submitting = false
let unsubscribe: (() => void) | null = null

function fail(message: string): void {
  creating.value = false
  submitting = false
  visible.value = true
  errorMessage.value = message || '创建会话失败'
}

async function submit(params: CreateSessionParams): Promise<void> {
  errorMessage.value = ''
  creating.value = true
  submitting = true
  const response = await messenger.call('createSession', params)
  if (!response.ok) fail(response.error.message)
}

function onVisible(value: boolean): void {
  if (value) {
    visible.value = true
    return
  }
  // 提交中：保持打开（按钮显示「正在启动进程...」），等宿主回结果。
  if (submitting) return
  void messenger.call('cancel', {})
}

onMounted(() => {
  unsubscribe = messenger.onDownlink(extensionToWebViewChannels.error.name, (data) => {
    const payload = data as { message?: string } | undefined
    fail(payload?.message ?? '')
  })
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<template>
  <CreateSessionDialog
    :visible="visible"
    :creating="creating"
    :error-message="errorMessage"
    :default-workspace="workspacePath"
    @update:visible="onVisible"
    @create="submit"
  />
</template>
