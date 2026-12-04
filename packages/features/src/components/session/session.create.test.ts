// 创建会话弹窗（对齐 main 分支 web 的 CreateSessionDialog）+ 工作目录选择器。
// 两端共用同一份实现，所以这里锁住字段、文案、provider/model 联动与提交载荷。
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ApiClient } from '@broca/protocol'
import CreateSessionDialog from './CreateSessionDialog.vue'
import WorkspacePickerDialog from './WorkspacePickerDialog.vue'
import SessionSearchFilter from './SessionSearchFilter.vue'

function api(table: Record<string, (payload?: unknown) => unknown> = {}): ApiClient {
  return {
    call: vi.fn(async (op: string, payload?: unknown) => (table[op] ? table[op](payload) : null)),
  } as unknown as ApiClient
}

const sessions = [
  { session_id: 's-1', description: 'a', workspace: '/tmp/a', created_at: '2025-01-01' },
  { session_id: 's-2', description: 'b', workspace: '/tmp/b', created_at: '2025-01-02' },
]

describe('session 搜索栏的创建入口', () => {
  it('按钮文案为「创建」并 emit create', async () => {
    const wrapper = mount(SessionSearchFilter, { props: { keyword: '' } })
    const button = wrapper.get('[data-testid="session-create"]')
    expect(button.text()).toBe('创建')
    await button.trigger('click')
    expect(wrapper.emitted('create')).toHaveLength(1)
  })
})

describe('CreateSessionDialog（对齐 main 分支 web）', () => {
  const base = { visible: true, sessions }

  it('渲染会话类型/描述/Provider/Model/工作目录与提示文案', async () => {
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: api() } })
    await flushPromises()

    expect(wrapper.get('[data-testid="create-session-dialog"]').text()).toContain('创建新会话')
    const radios = wrapper.findAll('[data-testid="create-session-category"] input[role="radio"]')
    expect(radios).toHaveLength(2)
    expect(radios[0]!.element.getAttribute('value')).toBe('normal')
    expect(wrapper.text()).toContain('普通会话')
    expect(radios[1]!.element.getAttribute('value')).toBe('agent-orchestration')
    expect(wrapper.text()).toContain('Agent 编排会话')

    expect(wrapper.find('[data-testid="create-session-description"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="create-session-provider"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="create-session-workspace"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="create-session-browse"]').exists()).toBe(true)

    const text = wrapper.text()
    expect(text).toContain('留空则使用默认配置')
    expect(text).toContain('留空则使用提供商默认模型')
    expect(text).toContain('系统将自动创建临时目录作为工作空间')
  })

  it('Model 在未选 Provider 时禁用；选中后加载该提供商的模型', async () => {
    const client = api({
      getLLMProviders: () => [{ id: 'p1', name: 'Provider 1' }],
      getLLMModels: () => [{ id: 'm1', name: 'Model 1' }],
    })
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: client } })
    await flushPromises()

    expect(client.call).toHaveBeenCalledWith('getLLMProviders', undefined)
    expect(wrapper.get('[data-testid="create-session-model"]').classes()).toContain('ui-select--disabled')

    const provider = wrapper.get('[data-testid="create-session-provider"]')
    await provider.get('.ui-select__values').trigger('click')
    await provider.get('.ui-select__option').trigger('click')
    await flushPromises()

    expect(client.call).toHaveBeenCalledWith('getLLMModels', { provider: 'p1' })
    expect(wrapper.get('[data-testid="create-session-model"]').classes()).not.toContain('ui-select--disabled')
  })

  it('提交时 emit create（裁剪空白 + 默认 normal）并关闭弹窗', async () => {
    const client = api({ getLLMProviders: () => [] })
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: client } })
    await flushPromises()

    await wrapper.get('[data-testid="create-session-description"] input').setValue('  新会话  ')
    await wrapper.get('[data-testid="create-session-submit"]').trigger('click')

    expect(wrapper.emitted('create')?.[0]?.[0]).toEqual({
      category: 'normal',
      description: '新会话',
      workspace: undefined,
      provider: undefined,
      model: undefined,
    })
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])
  })

  it('会话类型可切换为 agent-orchestration', async () => {
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: api() } })
    await flushPromises()
    await wrapper.findAll('[data-testid="create-session-category"] [role="radio"]')[1]!.setValue(true)
    await wrapper.get('[data-testid="create-session-submit"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({ category: 'agent-orchestration' })
  })

  it('creating 时按钮显示「正在启动进程...」且重复提交被忽略', async () => {
    const wrapper = mount(CreateSessionDialog, {
      props: { ...base, apiClient: api(), creating: true },
    })
    await flushPromises()
    const submit = wrapper.get('[data-testid="create-session-submit"]')
    expect(submit.text()).toContain('正在启动进程...')
    await submit.trigger('click')
    expect(wrapper.emitted('create')).toBeUndefined()
  })

  it('「浏览」打开工作目录选择器，选中后回填工作目录', async () => {
    const client = api({
      getLLMProviders: () => [],
      getHomeDirectory: () => ({ home_dir: '/tmp/a' }),
      listFiles: () => ({
        current_path: '/tmp/a',
        parent_path: '/tmp',
        files: [{ name: 'work', path: '/tmp/a/work', is_dir: true }],
      }),
    })
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: client } })
    await flushPromises()

    await wrapper.get('[data-testid="create-session-browse"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="workspace-picker"]').exists()).toBe(true)
    expect(client.call).toHaveBeenCalledWith('listFiles', { path: '/tmp/a' })

    await wrapper.get('[data-testid="workspace-picker-confirm"]').trigger('click')
    await flushPromises()

    expect((wrapper.get('[data-testid="create-session-workspace"] input').element as HTMLInputElement).value).toBe(
      '/tmp/a',
    )
    // 选择器已关闭
    expect(wrapper.get('[data-testid="workspace-picker"]').attributes('style') ?? '').toContain('display: none')
  })

  it('工作目录建议来自会话历史', async () => {
    const wrapper = mount(CreateSessionDialog, { props: { visible: true, sessions, apiClient: api() } })
    await flushPromises()
    // 与 main 一致：trigger-on-focus=false，输入后才展开建议
    await wrapper.get('[data-testid="create-session-workspace"] input').setValue('/tmp')
    await flushPromises()
    const labels = wrapper.findAll('.ui-autocomplete__option').map((option) => option.text())
    expect(labels).toContain('/tmp/a')
    expect(labels).toContain('/tmp/b')
  })

  it('提供商只有一个模型时自动回填（不必再点一次模型下拉）', async () => {
    const client = api({
      getLLMProviders: () => [{ id: 'p1', name: 'Provider 1' }],
      getLLMModels: () => [{ id: 'only-model', name: 'Only Model' }],
    })
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: client } })
    await flushPromises()

    const provider = wrapper.get('[data-testid="create-session-provider"]')
    await provider.get('.ui-select__values').trigger('click')
    await provider.get('.ui-select__option').trigger('click')
    await flushPromises()

    // 输入框里已经显示唯一模型，且提交载荷带上它
    expect((wrapper.get('[data-testid="create-session-model"] input').element as HTMLInputElement).value).toBe(
      'Only Model',
    )
    await wrapper.get('[data-testid="create-session-submit"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({ provider: 'p1', model: 'only-model' })
  })

  it('提供商有多个模型时不自动选（仍然是「用提供商默认模型」）', async () => {
    const client = api({
      getLLMProviders: () => [{ id: 'p1', name: 'Provider 1' }],
      getLLMModels: () => [
        { id: 'm1', name: 'Model 1' },
        { id: 'm2', name: 'Model 2' },
      ],
    })
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: client } })
    await flushPromises()

    const provider = wrapper.get('[data-testid="create-session-provider"]')
    await provider.get('.ui-select__values').trigger('click')
    await provider.get('.ui-select__option').trigger('click')
    await flushPromises()

    expect((wrapper.get('[data-testid="create-session-model"] input').element as HTMLInputElement).value).toBe('')
    await wrapper.get('[data-testid="create-session-submit"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({ provider: 'p1', model: undefined })
  })

  it('defaultWorkspace 预填工作目录（VS Code 端注入当前项目路径）', async () => {
    const wrapper = mount(CreateSessionDialog, {
      props: { ...base, apiClient: api(), defaultWorkspace: '/work/project' },
    })
    await flushPromises()

    expect((wrapper.get('[data-testid="create-session-workspace"] input').element as HTMLInputElement).value).toBe(
      '/work/project',
    )
    await wrapper.get('[data-testid="create-session-submit"]').trigger('click')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({ workspace: '/work/project' })
  })

  it('重新打开弹窗会重新预填 defaultWorkspace（不残留上次输入）', async () => {
    const wrapper = mount(CreateSessionDialog, {
      props: { ...base, apiClient: api(), defaultWorkspace: '/work/project' },
    })
    await flushPromises()
    await wrapper.get('[data-testid="create-session-workspace"] input').setValue('/tmp/other')

    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()

    expect((wrapper.get('[data-testid="create-session-workspace"] input').element as HTMLInputElement).value).toBe(
      '/work/project',
    )
  })

  it('mobile 时自身与「浏览」打开的选择器都是全屏弹窗', async () => {
    const client = api({
      getLLMProviders: () => [],
      getHomeDirectory: () => ({ home_dir: '/tmp/a' }),
      listFiles: () => ({ current_path: '/tmp/a', parent_path: '/tmp', files: [] }),
    })
    const wrapper = mount(CreateSessionDialog, { props: { ...base, apiClient: client, mobile: true } })
    await flushPromises()
    // 全屏 = 贴合视口的整窗弹窗（footer 的「创建」按钮才留在屏幕内）。
    expect(wrapper.get('[data-testid="create-session-dialog"] > .ui-dialog').classes()).toContain(
      'ui-dialog--fullscreen',
    )

    await wrapper.get('[data-testid="create-session-browse"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="workspace-picker"] > .ui-dialog').classes()).toContain('ui-dialog--fullscreen')
  })

  it('窄屏把「浏览」按钮与工作目录输入框抬到触摸目标尺寸（回归：按钮/图标过小）', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/session/CreateSessionDialog.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    // small 尺寸是 28px 高 / 12px 字，手机上点不中；统一抬到 var(--broca-touch-min)。
    expect(mobile).toMatch(/\.ui-autocomplete__control\)[\s\S]*?min-height:\s*var\(--broca-touch-min\)/)
    expect(mobile).toMatch(/\.ui-button\)\s*\{[^}]*min-height:\s*var\(--broca-touch-min\)/)
    // 图标也放大，否则 44px 的按钮里只有一颗 16px 的 emoji。
    expect(css).toMatch(/\.broca-create-session__browse-icon\s*\{[^}]*font-size:/)
    expect(mobile).toMatch(/\.broca-create-session__browse-icon\s*\{[^}]*font-size:\s*var\(--broca-text-lg\)/)
  })
})

describe('WorkspacePickerDialog', () => {
  const files = {
    current_path: '/home/u',
    parent_path: '/home',
    files: [
      { name: 'docs', path: '/home/u/docs', is_dir: true },
      { name: 'a.txt', path: '/home/u/a.txt', is_dir: false },
    ],
  }

  it('只展示目录，点击进入下一级，确认回传当前路径', async () => {
    const client = api({
      listFiles: (payload) =>
        payload && (payload as { path?: string }).path === '/home/u/docs'
          ? { current_path: '/home/u/docs', parent_path: '/home/u', files: [] }
          : files,
    })
    const wrapper = mount(WorkspacePickerDialog, {
      props: { visible: true, initialPath: '/home/u', apiClient: client },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="workspace-picker-path"]').text()).toBe('/home/u')
    expect(wrapper.find('[data-testid="workspace-dir-docs"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="workspace-dir-a.txt"]').exists()).toBe(false)

    await wrapper.get('[data-testid="workspace-dir-docs"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="workspace-picker-path"]').text()).toBe('/home/u/docs')

    await wrapper.get('[data-testid="workspace-picker-up"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="workspace-picker-path"]').text()).toBe('/home/u')

    await wrapper.get('[data-testid="workspace-picker-confirm"]').trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['/home/u'])
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false])
  })

  it('没有 initialPath 时从 home 目录开始', async () => {
    const client = api({
      getHomeDirectory: () => ({ home_dir: '/home/u' }),
      listFiles: () => files,
    })
    mount(WorkspacePickerDialog, { props: { visible: true, apiClient: client } })
    await flushPromises()
    expect(client.call).toHaveBeenCalledWith('getHomeDirectory', undefined)
    expect(client.call).toHaveBeenCalledWith('listFiles', { path: '/home/u' })
  })

  it('mobile 时是全屏弹窗（列表多显示几行）', async () => {
    const wrapper = mount(WorkspacePickerDialog, {
      props: { visible: true, initialPath: '/home/u', apiClient: api({ listFiles: () => files }), mobile: true },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="workspace-picker"] > .ui-dialog').classes()).toContain('ui-dialog--fullscreen')
  })

  it('窄屏目录条目抬到 16px 字 / 触摸目标高度（回归：条目过小）', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/session/WorkspacePickerDialog.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    const item = /\.broca-workspace-picker__item\s*\{([^}]*)\}/.exec(mobile)?.[1] ?? ''
    expect(item).toMatch(/min-height:\s*var\(--broca-touch-min\)/)
    expect(item).toMatch(/font-size:\s*var\(--broca-text-base\)/)
    expect(mobile).toMatch(/\.broca-workspace-picker__icon\s*\{[^}]*font-size:\s*var\(--broca-text-lg\)/)
    // 全屏弹窗里列表吃满剩余高度，不再留一大块空白。
    expect(css).toMatch(
      /\.broca-workspace-picker--mobile\s+\.broca-workspace-picker__list\s*\{[^}]*flex:\s*1 1 auto[^}]*max-height:\s*none/,
    )
    // 只有全屏形态才改高度，非全屏弹窗（VS Code 窄面板）保持自适应。
    expect(css).toMatch(/\.broca-workspace-picker--mobile\s*\{[^}]*height:\s*100%/)
  })
})
