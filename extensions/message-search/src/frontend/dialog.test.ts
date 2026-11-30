// Task 3.3 — `packages/features/src/components/dialog/dialog.test.ts` 里那 2 条
// `ChatSearchDialog` 用例的**逐条搬入**（其余用例属于同文件里的
// `PermissionDialog` / `AgentQueryDialog`，留在共享包，不在本扩展范围内）。
//
// 与原件相比只有两处机械改动，用例名与断言完全一致：
// 1. `createTestPlatform()`（features 内部相对路径）→ `createMockPlatform()`
//    （协议包的公开测试子路径）—— 扩展包不能反向 import 共享包内部文件；
// 2. `platform.feedback.error = vi.fn()` 保留（原件就是靠它断言「不弹 error toast」）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { providePlatform, resetPlatformForTests, type ApiClient, type PlatformContext } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import ChatSearchDialog from './ChatSearchDialog.vue'

let platform: PlatformContext

beforeEach(() => {
  platform = createMockPlatform()
  platform.feedback.error = vi.fn()
  providePlatform(platform)
})
afterEach(() => resetPlatformForTests())

describe('shared ChatSearchDialog (migrated from dialog.test.ts)', () => {
  it('opens with the main-branch web layout and auto-searches', async () => {
    const call = vi.fn(async () => ({ messages: [], total: 0 }))
    const apiClient = { call } as unknown as ApiClient
    const wrapper = mount(ChatSearchDialog, {
      props: { visible: true, sessionId: 's-1', apiClient },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('消息搜索')
    expect(wrapper.find('[data-testid="search-reset"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="search-close"]').exists()).toBe(true)
    expect(call).toHaveBeenCalledWith('searchSessionMessages', expect.objectContaining({ session_id: 's-1' }))
  })

  it('supports Escape close and focus restoration for dismissible dialogs', async () => {
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    const wrapper = mount(ChatSearchDialog, { props: { visible: true }, attachTo: document.body })
    await nextTick()
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])
    await wrapper.setProps({ visible: false })
    await nextTick()
    expect(document.activeElement).toBe(outside)
    wrapper.unmount()
    outside.remove()
  })
})
