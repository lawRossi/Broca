import { describe, expect, it } from 'vitest'
import {
  applyCompletion,
  detectCompletionToken,
  resolveOptions,
  type CompletionSource,
} from './completion'

describe('completion（输入框补全 token 解析）', () => {
  it('detectCompletionToken recognizes / # @ at trailing token', () => {
    expect(detectCompletionToken('/com')).toEqual({ trigger: '/', query: 'com', start: 0 })
    expect(detectCompletionToken('#src/ma')).toEqual({ trigger: '#', query: 'src/ma', start: 0 })
    expect(detectCompletionToken('@Ali')).toEqual({ trigger: '@', query: 'Ali', start: 0 })
  })

  it('# can be glued to preceding text; @ and / require a word boundary', () => {
    expect(detectCompletionToken('open docs#src/ma')).toEqual({ trigger: '#', query: 'src/ma', start: 9 })
    // mail@example.com must not open the mention list
    expect(detectCompletionToken('mail@example.com')).toBeNull()
    expect(detectCompletionToken('text/com')).toBeNull()
  })

  it('returns null when there is no trailing token', () => {
    expect(detectCompletionToken('hello world')).toBeNull()
    expect(detectCompletionToken('/cmd done')).toBeNull()
  })

  it('applyCompletion keeps trigger for / and @ but drops it for #', () => {
    const slashToken = detectCompletionToken('/he')!
    expect(applyCompletion('/he', slashToken, { id: 'help', label: 'help' })).toBe('/help ')
    const fileToken = detectCompletionToken('#src/ind')!
    expect(applyCompletion('#src/ind', fileToken, { id: 'src/index.ts', label: 'src/index.ts' })).toBe(
      'src/index.ts ',
    )
  })

  it('applyCompletion wraps labels containing spaces as {id}', () => {
    // 文件路径含空格时用 {id} 形式（id 是裸路径，label 被替换为 {id}）
    const token = { trigger: '/' as const, query: 'x', start: 0 }
    expect(applyCompletion('/x', token, { id: 'cmd-id', label: 'my command' })).toBe('/{cmd-id} ')
  })

  it('resolveOptions dispatches to the matching source (filters static options)', async () => {
    const sources: CompletionSource[] = [
      { trigger: '/', options: [{ id: 'help', label: 'help' }, { id: 'clear', label: 'clear' }] },
      { trigger: '#', resolve: async (q) => [{ id: `${q}.ts`, label: `${q}.ts` }] },
    ]
    expect(await resolveOptions(sources, { trigger: '/', query: 'he', start: 0 })).toEqual([
      { id: 'help', label: 'help' },
    ])
    expect(await resolveOptions(sources, { trigger: '#', query: 'src/a', start: 0 })).toEqual([
      { id: 'src/a.ts', label: 'src/a.ts' },
    ])
    // no matching source → empty
    expect(await resolveOptions(sources, { trigger: '@', query: 'x', start: 0 })).toEqual([])
  })
})
