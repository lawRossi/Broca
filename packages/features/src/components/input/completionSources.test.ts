// Shared completion sources — the single @/#// definition used by BOTH Web and
// VS Code. Pins the contract that ChatInput.choose() relies on: directories are
// labelled with a trailing `/` (so selecting one drills down) and the `#` source
// queries the API with the current workspace as `base`.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createTestPlatform, type TestPlatform } from '../../stores/testPlatform.ts'
import { useAgentStore } from '../../stores/agent.ts'
import { useChatCompletionSources } from './completionSources.ts'
import type { CompletionSource } from './completion.ts'

function buildSources(workspace = '/ws'): { sources: CompletionSource[]; stop: () => void } {
  const scope = effectScope()
  let sources: CompletionSource[] = []
  scope.run(() => {
    sources = useChatCompletionSources({ workspace: () => workspace })
  })
  return { sources, stop: () => scope.stop() }
}

function byTrigger(sources: CompletionSource[], trigger: string): CompletionSource {
  const found = sources.find((s) => s.trigger === trigger)
  if (!found) throw new Error(`missing ${trigger} source`)
  return found
}

describe('useChatCompletionSources', () => {
  let ctx: TestPlatform

  beforeEach(() => {
    resetPlatformForTests()
    setActivePinia(createPinia())
    ctx = createTestPlatform()
    providePlatform(ctx)
  })

  it('exposes the @, # and / sources', () => {
    const { sources, stop } = buildSources()
    expect(sources.map((s) => s.trigger)).toEqual(['@', '#', '/'])
    stop()
  })

  it('@ filters agents by name/agent_id (static store list)', async () => {
    const agents = useAgentStore()
    agents.agents = [
      {
        type: 'assistant',
        agent_id: 'a-explorer',
        config_id: 'c1',
        session_id: 's',
        name: 'explorer',
        role: 'subagent',
        status: 'idle',
        created_at: '',
      },
      {
        type: 'assistant',
        agent_id: 'a-writer',
        config_id: 'c2',
        session_id: 's',
        name: 'Writer',
        role: 'subagent',
        status: 'running',
        created_at: '',
      },
    ] as never
    const { sources, stop } = buildSources()

    const all = await byTrigger(sources, '@').resolve!('')
    expect(all.map((o) => o.id)).toEqual(['a-explorer', 'a-writer'])

    const filtered = await byTrigger(sources, '@').resolve!('WRI')
    expect(filtered.map((o) => o.id)).toEqual(['a-writer'])
    expect(filtered[0]).toMatchObject({ label: 'Writer', description: 'running' })
    stop()
  })

  it('# lists files for the workspace and marks directories with a trailing slash', async () => {
    const spy = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
      completions: [
        { name: 'src', path: 'src', is_dir: true },
        { name: 'README.md', path: 'README.md', is_dir: false },
      ],
    } as never)
    const { sources, stop } = buildSources('/ws')

    const options = await byTrigger(sources, '#').resolve!('')

    // base is the current workspace → `#` completion is scoped to the session.
    expect(spy).toHaveBeenCalledWith('completeFiles', { base: '/ws', prefix: '' })
    // Directory keeps a trailing `/` (drill-down contract); file does not.
    expect(options).toEqual([
      { id: 'src', label: 'src/', description: 'src' },
      { id: 'README.md', label: 'README.md', description: 'README.md' },
    ])
    stop()
  })

  it('# returns an empty list when the completion API fails', async () => {
    vi.spyOn(ctx.apiClient, 'call').mockRejectedValue(new Error('boom'))
    const { sources, stop } = buildSources()
    expect(await byTrigger(sources, '#').resolve!('x')).toEqual([])
    stop()
  })

  it('/ maps commands to bare labels with the abbreviated description and caches', async () => {
    const spy = vi.spyOn(ctx.apiClient, 'call').mockResolvedValue({
      commands: [
        { name: 'clear_all_context', description: 'a very long full description', short_description: 'clear context' },
        { name: 'help', description: 'show help' },
      ],
    } as never)
    const { sources, stop } = buildSources()
    const resolve = byTrigger(sources, '/').resolve!

    const options = await resolve('')
    expect(options).toEqual([
      { id: 'clear_all_context', label: 'clear_all_context', description: 'clear context' },
      { id: 'help', label: 'help', description: 'show help' },
    ])
    // Label is the bare name (no leading `/`) so the input never renders `//name`.
    expect(options[0].label.startsWith('/')).toBe(false)

    // Cached: a second resolve must not hit the API again.
    await resolve('cle')
    expect(spy).toHaveBeenCalledTimes(1)
    stop()
  })
})
