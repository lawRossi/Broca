import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { providePlatform, resetPlatformForTests } from '@broca/protocol'
import { createTestPlatform } from '../../stores/testPlatform.ts'
import DiffDialog from './DiffDialog.vue'
import { parseUnifiedDiff } from './diffModel.ts'

afterEach(() => resetPlatformForTests())

describe('parseUnifiedDiff', () => {
  it('skips git metadata and hunk headers while tracking new-side line numbers', () => {
    const raw = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' const a = 1',
      '-const b = 2',
      '+const b = 3',
      '+const c = 4',
      ' return a',
    ].join('\n')

    expect(parseUnifiedDiff(raw)).toEqual([
      { text: ' const a = 1', type: 'ctx', lineNum: 1 },
      { text: 'const b = 2', type: 'del', lineNum: null },
      { text: 'const b = 3', type: 'add', lineNum: 2 },
      { text: 'const c = 4', type: 'add', lineNum: 3 },
      { text: ' return a', type: 'ctx', lineNum: 4 },
    ])
  })

  it('returns an empty list for empty input', () => {
    expect(parseUnifiedDiff('')).toEqual([])
  })
})

describe('DiffDialog', () => {
  function provideDiff(call: (op: string, params: unknown) => Promise<unknown>): void {
    const base = createTestPlatform()
    providePlatform({ ...base, apiClient: { call } as never })
  }

  it('fetches the diff via getFileDiff and renders coloured lines when opened', async () => {
    const calls: Array<{ op: string; params: unknown }> = []
    provideDiff(async (op, params) => {
      calls.push({ op, params })
      return { diff: '@@ -1 +1 @@\n-old\n+new\n', file_path: 'src/a.ts' }
    })

    const wrapper = mount(DiffDialog, {
      props: { modelValue: true, sessionId: 's-1', turnId: 't-1', filePath: 'src/a.ts' },
    })
    await flushPromises()

    // Regression: the changed-file click must request the diff with the file path.
    expect(calls).toEqual([{ op: 'getFileDiff', params: { session_id: 's-1', turn_id: 't-1', path: 'src/a.ts' } }])
    expect(wrapper.find('[data-testid="diff-loading"]').exists()).toBe(false)
    const lines = wrapper.findAll('[data-testid="diff-line"]')
    expect(lines).toHaveLength(2)
    expect(lines[0]!.classes()).toContain('broca-diff-dialog__line--del')
    expect(lines[1]!.classes()).toContain('broca-diff-dialog__line--add')
    expect(wrapper.find('[data-testid="diff-error"]').exists()).toBe(false)
  })

  it('shows the empty placeholder when there is no diff', async () => {
    provideDiff(async () => ({ diff: '', file_path: 'x' }))
    const wrapper = mount(DiffDialog, {
      props: { modelValue: true, sessionId: 's', turnId: 't', filePath: 'x.ts' },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="diff-empty"]').exists()).toBe(true)
  })

  it('surfaces fetch failures instead of failing silently', async () => {
    provideDiff(async () => {
      throw new Error('boom')
    })
    const wrapper = mount(DiffDialog, {
      props: { modelValue: true, sessionId: 's', turnId: 't', filePath: 'x.ts' },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="diff-error"]').text()).toContain('boom')
  })

  it('keeps long paths out of the title and narrows the gutter on mobile', async () => {
    provideDiff(async () => ({ diff: '@@ -1 +1 @@\n-a\n+b', file_path: 'x' }))
    const wrapper = mount(DiffDialog, {
      props: { modelValue: true, sessionId: 's', turnId: 't', filePath: 'src/deep/nested/LongFileName.ts' },
    })
    await flushPromises()
    expect(wrapper.find('.ui-dialog__title').text()).toBe('Diff: LongFileName.ts')
    expect(wrapper.find('.broca-diff-dialog__path').text()).toBe('src/deep/nested/LongFileName.ts')

    const source = readFileSync(resolve(process.cwd(), 'src/components/message/DiffDialog.vue'), 'utf8')
    const mobile = /@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    expect(mobile).toMatch(/\.broca-diff-dialog__num\s*\{[^}]*width:\s*36px/)
  })
})
