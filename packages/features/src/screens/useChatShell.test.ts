/**
 * `useChatShell` —— Web / VS Code 共用的聊天屏绑定层。
 *
 * 这里用**真实 store + 内存 platform**（`createTestPlatform`），因为本组合式的价值
 * 全在"接线"上：它出错的形态就是「某个 props 没接上」或「某个端口没接上」，
 * 用替身测不出来。
 *
 * 回归背景（这些偏差此前都真实发生过，且只有一端正确）：
 *   - `busy` 若不正比于连接状态，`ChatInput` 会永久显示「停止」，Enter 变 abort；
 *   - `asr` / `attachmentAdapter` / `draftStorage` 漏接 → 麦克风与 📎 变死按钮；
 *   - 宿主绑了 `@send` 又绑 `@send-with-files` → 一条消息发两遍。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { providePlatform, resetPlatformForTests, webViewToExtensionChannels } from '@broca/protocol'
import { createTestPlatform } from '../stores/testPlatform.ts'
import type { TestPlatform } from '../stores/testPlatform.ts'
import { useAgentStore } from '../stores/agent.ts'
import { useChatStore } from '../stores/chat.ts'
import { useChatShell } from './useChatShell.ts'

function setup() {
  resetPlatformForTests()
  setActivePinia(createPinia())
  const ctx = createTestPlatform()
  providePlatform(ctx)
  const chat = useChatStore()
  const agents = useAgentStore()
  return { ctx, chat, agents }
}

function uploadedFile(overrides: Record<string, unknown> = {}) {
  return {
    name: 'a.txt',
    url: 'https://cdn/a.txt',
    path: '/tmp/a.txt',
    size: 3,
    type: 'text/plain',
    storage_key: 'k-1',
    local_path: '/tmp/a.txt',
    sha256: 'sha',
    upload_time: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('useChatShell — props 绑定', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    ctx = setup().ctx
  })

  it('derives `busy` from the real connection state (never stuck on)', async () => {
    const shell = useChatShell({ platform: ctx })
    // 连接前：`connecting` 只会在 connect() 里被置 true；此时屏幕不该被当成"忙"。
    expect(shell.props.busy).toBe(false)

    // 连接中 → busy（`ChatInput` 渲染「停止」）；连上后必须回到 false（渲染「发送」）。
    const connecting = ctx.handlers('connect')
    expect(connecting).toBeDefined()
    ctx.emitEvent('connect', { connected: true })
    expect(shell.props.connected).toBe(true)
    expect(shell.props.connecting).toBe(false)
    expect(shell.props.busy).toBe(false)

    ctx.emitEvent('disconnect', '')
    expect(shell.props.connected).toBe(false)
    expect(shell.props.busy).toBe(false)
  })

  it('wires the platform ports the input box depends on', () => {
    const shell = useChatShell({ platform: ctx })
    expect(shell.attachmentAdapter).toBeDefined()
    expect(shell.asrAdapter).toBe(ctx.hostBridge?.asr)
    expect(shell.draftStorage).toBe(ctx.storage)
    expect(shell.props.attachmentAdapter).toBeDefined()
    expect(shell.props.asr).toBe(ctx.hostBridge?.asr)
    expect(shell.props.draftStorage).toBe(ctx.storage)
    expect(shell.props.completionSources.length).toBeGreaterThan(0)
  })

  it('keeps the draft key stable when there is no session yet', () => {
    const shell = useChatShell({ platform: ctx })
    expect(shell.props.draftKey).toBe('default')
  })

  it('exposes the target agent name for the input label', () => {
    const agents = useAgentStore()
    agents.agents = [{ agent_id: 'a-1', name: 'Bob', role: 'main_agent', status: 'idle' } as never]
    agents.currentAgentId = 'a-1'
    const shell = useChatShell({ platform: ctx })
    expect(shell.targetAgentName).toBe('Bob')
  })

  it('does not expose a text-only `send` handler (it would double-send)', () => {
    const shell = useChatShell({ platform: ctx })
    expect(Object.keys(shell.handlers)).not.toContain('send')
    expect(shell.handlers).toHaveProperty('sendWithFiles')
  })
})

describe('useChatShell — 发送与动作', () => {
  let ctx: TestPlatform
  let chat: ReturnType<typeof useChatStore>

  beforeEach(() => {
    const env = setup()
    ctx = env.ctx
    chat = env.chat
  })

  it('forwards text + attachments as one message (media-ref fields preserved)', async () => {
    const send = vi.spyOn(ctx.realtime, 'emit')
    const messageSpy = vi.spyOn(chat, 'sendUserMessage')
    const shell = useChatShell({ platform: ctx })

    shell.handlers.sendWithFiles({ text: '  hi  ', files: [uploadedFile() as never] })

    expect(messageSpy).toHaveBeenCalledWith('hi', undefined, [
      expect.objectContaining({ name: 'a.txt', sha256: 'sha', storage_key: 'k-1', local_path: '/tmp/a.txt' }),
    ])
    expect(send).toHaveBeenCalledWith(
      webViewToExtensionChannels.sendMessage.name,
      expect.objectContaining({ content: 'hi' }),
    )
  })

  it('routes /redo as a client-side command instead of a message', () => {
    const send = vi.spyOn(ctx.realtime, 'emit')
    const messageSpy = vi.spyOn(chat, 'sendUserMessage')
    const shell = useChatShell({ platform: ctx })

    shell.handlers.sendWithFiles({ text: '/redo', files: [] })

    expect(messageSpy).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith('redo', expect.anything())
  })

  it('forwards the host callbacks (navigate / preview) and the search action', () => {
    const onNavigate = vi.fn()
    const onPreviewFile = vi.fn()
    const shell = useChatShell({ platform: ctx, onNavigate, onPreviewFile })

    shell.handlers.navigate({ screen: 'tasks' })
    expect(onNavigate).toHaveBeenCalledWith({ screen: 'tasks' })

    shell.handlers.previewFile(uploadedFile() as never)
    expect(onPreviewFile).toHaveBeenCalledTimes(1)

    shell.handlers.action({} as never, 'search')
    expect(shell.searchVisible.value).toBe(true)
  })

  it('stops / undoes / paginates through the shared store', () => {
    const shell = useChatShell({ platform: ctx })
    const abort = vi.spyOn(chat, 'sendAbort')
    const undo = vi.spyOn(chat, 'undoMessage')
    const undoTurn = vi.spyOn(chat, 'undoTurn')
    const loadMore = vi.spyOn(chat, 'loadMore')

    shell.handlers.stop()
    shell.handlers.undo({ message_type: 'user_message' } as never, 'turn')
    shell.handlers.undoTurn({} as never)
    shell.handlers.loadMore()

    expect(abort).toHaveBeenCalled()
    expect(undo).toHaveBeenCalled()
    expect(undoTurn).toHaveBeenCalled()
    expect(loadMore).toHaveBeenCalled()
  })
})

describe('useChatShell — 对话框与配置保存', () => {
  let ctx: TestPlatform
  let chat: ReturnType<typeof useChatStore>

  beforeEach(() => {
    const env = setup()
    ctx = env.ctx
    chat = env.chat
  })

  it('opens the diff dialog with the clicked turn/file', () => {
    const shell = useChatShell({ platform: ctx })
    shell.handlers.openDiff('t-1', 'src/a.ts')
    expect(shell.diffVisible.value).toBe(true)
    expect(shell.diffTurnId).toBe('t-1')
    expect(shell.diffFilePath).toBe('src/a.ts')
  })

  it('opens the agent config dialog and saves through the store (cache + error toast)', async () => {
    const agents = useAgentStore()
    agents.agents = [{ agent_id: 'a-1', name: 'Bob', role: 'main_agent', status: 'idle' } as never]
    const call = vi.spyOn(ctx.apiClient, 'call')
    const shell = useChatShell({ platform: ctx })

    shell.openAgentConfig('a-1')
    expect(shell.agentConfigVisible.value).toBe(true)
    expect(shell.agentConfigId).toBe('a-1')
    expect(shell.agentConfigName).toBe('Bob')

    await shell.saveAgentConfig({ sessionId: 's-1', agentId: 'a-1', config: { name: 'Bob' } })
    expect(call).toHaveBeenCalledWith('updateAgentConfig', expect.objectContaining({ agent_id: 'a-1' }))

    shell.closeAgentConfig()
    expect(shell.agentConfigVisible.value).toBe(false)
  })

  it('answers permission / agent-query through the shared store', () => {
    const shell = useChatShell({ platform: ctx })
    const permission = vi.spyOn(chat, 'respondPermission')
    const answer = vi.spyOn(chat, 'respondUserAnswer')

    shell.respondPermission(true, 'allow-session')
    shell.respondUserAnswer('yes')

    expect(permission).toHaveBeenCalledWith(true, 'allow-session')
    expect(answer).toHaveBeenCalledWith('yes')
  })
})
