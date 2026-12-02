import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { BrocaCapabilitiesKey } from '@broca/ui'
import ChatInput from './ChatInput.vue'
import { applyCompletion, detectCompletionToken, type CompletionSource } from './completion.ts'

const agents = [
  {
    trigger: '@' as const,
    options: [
      { id: 'a1', label: 'Alice', description: 'researcher' },
      { id: 'a2', label: 'Bob' },
    ],
  },
]

function mountInput(props: Record<string, unknown> = {}, hasAudio = true) {
  return mount(ChatInput, {
    props,
    global: {
      provide: { [BrocaCapabilitiesKey as symbol]: { has: (name: string) => name === 'nativeAudio' && hasAudio } },
    },
  })
}

describe('shared ChatInput (C01)', () => {
  it('keeps the 16px font size in the stylesheet (C01)', () => {
    const wrapper = mountInput()
    // Assert the real CSS rule instead of the component's self-reported attribute.
    const base = process.cwd().endsWith('packages/features')
      ? process.cwd()
      : resolve(process.cwd(), 'packages/features')
    const source = readFileSync(resolve(base, 'src/components/input/ChatInput.vue'), 'utf8')
    expect(source).toMatch(/\.broca-chat-input[^{]*\{[^}]*font-size:\s*16px/)
    expect(source).toMatch(/textarea\.ui-input__native[^}]*font-size:\s*16px/)
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('mobile: compact input height while keeping the 16px textarea (C01)', () => {
    const base = process.cwd().endsWith('packages/features')
      ? process.cwd()
      : resolve(process.cwd(), 'packages/features')
    const source = readFileSync(resolve(base, 'src/components/input/ChatInput.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    expect(mobile).toMatch(/\.broca-chat-input\s*\{[^}]*padding:\s*6px 10px/)
    expect(mobile).toMatch(/\.ui-input__control\s*\)?\s*\{[^}]*min-height:\s*36px/)
    expect(mobile).toMatch(/textarea\.ui-input__native\s*\)?\s*\{[^}]*padding-top:\s*18px/)
    // Reducing padding/line-height is fine; the font-size itself must stay 16px.
    expect(mobile).not.toMatch(/textarea\.ui-input__native[^}]*font-size:/)
  })

  it('mobile: floating send/stop button is compact and lifted off the textarea text', () => {
    const base = process.cwd().endsWith('packages/features')
      ? process.cwd()
      : resolve(process.cwd(), 'packages/features')
    const source = readFileSync(resolve(base, 'src/components/input/ChatInput.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    // UiButton otherwise inherits the 44px coarse-pointer touch height and covers
    // the first line of the textarea (the floating toolbar sits on top of it).
    expect(mobile).toMatch(/\.broca-chat-input__actions\s*\{[^}]*top:\s*-20px/)
    expect(mobile).toMatch(
      /\.broca-chat-input__actions \.broca-chat-input__submit\s*\{[^}]*min-height:\s*28px[^}]*padding:\s*0 8px/,
    )

    const idle = mountInput()
    expect(idle.find('[data-testid="send-button"]').classes()).toContain('broca-chat-input__submit')
    const busy = mountInput({ busy: true })
    expect(busy.find('[data-testid="stop-button"]').classes()).toContain('broca-chat-input__submit')
  })

  it('sends on Enter and via button, stops when busy', async () => {
    const wrapper = mountInput()
    const textarea = wrapper.find('textarea')
    await textarea.setValue('hello')
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')?.[0]).toEqual(['hello'])

    await wrapper.find('[data-testid="stop-button"]').exists()
    await wrapper.setProps({ busy: true })
    expect(wrapper.find('[data-testid="stop-button"]').exists()).toBe(true)
    await wrapper.find('[data-testid="stop-button"]').trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
    expect(wrapper.emitted('send')).toHaveLength(1)
  })

  it('does not send while IME composition is active', async () => {
    const wrapper = mountInput()
    const textarea = wrapper.find('textarea')
    await textarea.setValue('你好')
    await textarea.trigger('compositionstart')
    await textarea.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('triggers @ completion and selects it with keyboard', async () => {
    const wrapper = mountInput({ sources: agents })
    const textarea = wrapper.find('textarea')
    await textarea.setValue('ask @')
    expect(wrapper.find('[data-testid="completion-list"]').exists()).toBe(true)
    expect(wrapper.findAll('[role="option"]')).toHaveLength(2)
    // The first option is highlighted by default (activeIndex=0, like main).
    expect(wrapper.findAll('[role="option"]')[0].attributes('aria-selected')).toBe('true')
    // One ArrowDown moves to the second item (Bob), then Enter selects it.
    await textarea.trigger('keydown', { key: 'ArrowDown' })
    await textarea.trigger('keydown', { key: 'Enter' })
    expect((textarea.element as HTMLTextAreaElement).value).toBe('ask @Bob ')
    expect(wrapper.emitted('completion')?.[0]?.[0]).toMatchObject({ id: 'a2' })
    expect(wrapper.find('[data-testid="completion-list"]').exists()).toBe(false)
  })

  it('hides the voice entry when no AudioInput implementation is registered', () => {
    // Phase 3: the mic is a component token, not a capability. `mountInput` provides
    // no registry, so the fallback `defaultRegistry` is empty → no mic.
    // (The positive direction — register → mic appears → unregister → disappears —
    // lives in `chatInput.voiceToken.test.ts`.)
    const hidden = mountInput({}, false)
    expect(hidden.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(hidden.find('[data-testid="voice-hidden"]').exists()).toBe(true)
    const alsoHidden = mountInput()
    expect(alsoHidden.find('[data-testid="voice-button"]').exists()).toBe(false)
    expect(alsoHidden.find('[data-testid="voice-hidden"]').exists()).toBe(true)
  })

  it('replaces only the trailing completion token and drops the file (#) trigger', () => {
    const token = detectCompletionToken('please open #src/ma')
    expect(token).toEqual({ trigger: '#', query: 'src/ma', start: 12 })
    if (!token) throw new Error('token required')
    expect(applyCompletion('please open #src/ma', token, { id: 'f', label: 'main.ts' })).toBe('please open main.ts ')
  })

  it('detects # file completion without a preceding space, while @ and / keep their boundary', () => {
    expect(detectCompletionToken('open docs#src/ma')).toEqual({ trigger: '#', query: 'src/ma', start: 9 })
    expect(detectCompletionToken('#src')).toEqual({ trigger: '#', query: 'src', start: 0 })
    expect(detectCompletionToken('mail me@example.com')).toBeNull()
    expect(detectCompletionToken('run ls/home')).toBeNull()
  })

  it('inserts the bare path when completing a # token glued to preceding text', async () => {
    const wrapper = mountInput({ sources: [{ trigger: '#', options: [{ id: 'README.md', label: 'README.md' }] }] })
    const textarea = wrapper.find('textarea')
    await textarea.setValue('read docs#RE')
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1)
    await wrapper.find('[role="option"]').trigger('click')
    expect((textarea.element as HTMLTextAreaElement).value).toBe('read docsREADME.md ')
    expect(wrapper.emitted('completion')?.[0]?.[0]).toMatchObject({ id: 'README.md' })
  })

  it('drills down into the next level when a directory is selected (#)', async () => {
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
    // Root lists a directory (`packages/`) and a file; selecting the directory
    // should re-resolve and surface `packages/features/` (the next level).
    const sources: CompletionSource[] = [
      {
        trigger: '#',
        resolve: (query) =>
          query === ''
            ? [
                { id: 'packages', label: 'packages/' },
                { id: 'README.md', label: 'README.md' },
              ]
            : query === 'packages/'
              ? [{ id: 'packages/features', label: 'packages/features/' }]
              : [],
      },
    ]
    const wrapper = mountInput({ sources })
    const textarea = wrapper.find('textarea')
    await textarea.setValue('#')
    await flush()
    expect(wrapper.findAll('[role="option"]')).toHaveLength(2)
    // Select the first option — a directory (label ends with `/`).
    await wrapper.findAll('[role="option"]')[0].trigger('click')
    await flush()
    expect((textarea.element as HTMLTextAreaElement).value).toBe('#packages/')
    const drilled = wrapper.findAll('[role="option"]')
    expect(drilled).toHaveLength(1)
    expect(drilled[0].text()).toContain('features')
  })

  it('renders one per-trigger prefix and never doubles it (regression: `//name`)', async () => {
    // Sources provide the bare label (e.g. "plan", "Alice"); the component renders
    // the trigger char itself. A source that re-includes the trigger would show a
    // doubled prefix, so we assert the trigger appears exactly once per option.
    const wrapper = mountInput({ sources: [{ trigger: '@', options: [{ id: 'a1', label: 'Alice' }] }] })
    await wrapper.find('textarea').setValue('@')
    const list = wrapper.find('[data-testid="completion-list"]')
    expect(list.attributes('data-trigger')).toBe('@')
    const option = wrapper.find('[role="option"]')
    expect(option.text()).toContain('Alice')
    // Exactly one "@" (the prefix) — the label must not add a second trigger char.
    expect(option.text().split('@').length - 1).toBe(1)
  })

  it('wraps file (#) labels in a <bdi> so long paths can abbreviate from the front', async () => {
    const longPath = 'packages/features/src/components/input/some-very-long-file-name.vue'
    const wrapper = mountInput({ sources: [{ trigger: '#', options: [{ id: longPath, label: longPath }] }] })
    await wrapper.find('textarea').setValue('#')
    const name = wrapper.find('[role="option"] .broca-chat-input__suggestion-name')
    // The full label lives inside an isolated <bdi> (kept LTR by CSS); the front
    // clipping (`direction: rtl`) is applied on the wrapper for # items.
    const bdi = name.find('bdi')
    expect(bdi.exists()).toBe(true)
    expect(bdi.text()).toBe(longPath)
  })
})
