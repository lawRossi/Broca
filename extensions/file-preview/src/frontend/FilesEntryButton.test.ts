/**
 * 回归：📂（`header-actions` 槽贡献的入口）点下去必须**带上会话**。
 *
 * 背景（用户可见的真 bug）：文件浏览页的默认目录应该是「当前会话的 workspace」，
 * 但 workspace 是服务端字段 —— 前端唯一能做的是把 `session_id` 塞进导航 ref，
 * 让 `screenRoute` 落成 `/files?session_id=…`，后端再换算成目录。
 *
 * 这里锁死三件事：
 * 1. 有会话 → ref 里带 `session_id`（缺了它 → 后端回落 uvicorn 进程 cwd）；
 * 2. 会话切换的瞬间以 `urlSessionId`（URL 派生）为准，不用可能还是旧值的 `sessionId`；
 * 3. 没有会话时 ref 与改造前逐字一致（`{ screen: 'files' }`，不多一个 undefined 键）。
 *
 * pinia 与 message-search 的 `activate.test.ts` 同一套：测试里给一个**独立**实例，
 * 生产里用的是宿主那一个；`providePlatform` 提供内存平台上下文（无网络/端口）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createMockPlatform } from '@broca/protocol/testing'
import {
  BrocaNavigationKey,
  createNavigation,
  setNavigationHooks,
  useChatStore,
  type NavigationPort,
  type NavigationRef,
} from '@broca/features'
import FilesEntryButton from './FilesEntryButton.vue'

/** 真实 `createNavigation()` + 调用记录（与 `FilesPage.test.ts` 同一套 fake）。 */
async function clickEntry(options: { sessionId?: string; urlSessionId?: string } = {}): Promise<NavigationRef[]> {
  providePlatform(createMockPlatform())
  setNavigationHooks({ sessionId: () => options.urlSessionId ?? '' })

  const pinia = createPinia()
  const chat = useChatStore(pinia)
  chat.sessionId = options.sessionId ?? ''

  const calls: NavigationRef[] = []
  const inner = createNavigation()
  const port: NavigationPort = {
    get current() {
      return inner.current
    },
    navigate(ref) {
      calls.push(ref)
      inner.navigate(ref)
    },
    back() {
      inner.back()
    },
  }
  const wrapper = mount(FilesEntryButton, {
    global: { plugins: [pinia], provide: { [BrocaNavigationKey as symbol]: port } },
  })
  await wrapper.get('[data-testid="open-files"]').trigger('click')
  return calls
}

afterEach(() => {
  resetPlatformForTests()
})

describe('FilesEntryButton (chat → files entry)', () => {
  it('carries the current session so the files page can default to its workspace', async () => {
    const calls = await clickEntry({ sessionId: 's-1' })

    expect(calls).toEqual([{ screen: 'files', params: { session_id: 's-1' } }])
  })

  it('prefers the URL-derived session id (the store lags behind on session switches)', async () => {
    const calls = await clickEntry({ sessionId: 'old', urlSessionId: 's-2' })

    expect(calls).toEqual([{ screen: 'files', params: { session_id: 's-2' } }])
  })

  it('falls back to the plain files ref without a session', async () => {
    const calls = await clickEntry()

    // 老行为：`screenRoute({ screen: 'files' })` → `/files`（不带空参数）
    expect(calls).toEqual([{ screen: 'files' }])
  })
})
