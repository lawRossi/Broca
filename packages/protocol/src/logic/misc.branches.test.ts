/**
 * R3.4 覆盖率补测 —— 保留纯函数分支（`logic/misc.ts` 分支 48.8% → 目标 >90%）。
 *
 * `misc.test.ts` 只覆盖了 `summarizeTurn` 与 `parseUnifiedDiff` 的主路径；其余
 * 六个函数（chunk 拼接、排序、工具参数序列化、命令结果解析、文件引用提取）从未跑过。
 * 这些函数目前未被两端业务接线（见文件头注释），因此这里只锁定纯行为契约。
 */
import { describe, expect, it } from 'vitest'
import {
  concatenateChunks,
  filterMessages,
  formatToolArguments,
  parseCommandResult,
  resolveFileReferences,
  sortMessagesBySequence,
  summarizeTurn,
} from './misc.ts'
import type { Message } from '../types/index.ts'

function message(
  message_type: Message['message_type'],
  data: Record<string, unknown> = {},
  sequence_number?: number,
): Message {
  return {
    message_id: `m-${message_type}-${sequence_number ?? 0}`,
    message_type,
    role: 'system',
    timestamp: '2026-01-01',
    data,
    sequence_number,
  }
}

describe('concatenateChunks', () => {
  it('joins only agent_response string payloads', () => {
    expect(
      concatenateChunks([
        message('agent_response', { content: 'Hello ' }),
        message('user_message', { content: 'ignored' }),
        message('agent_response', { content: 'world' }),
      ]),
    ).toBe('Hello world')
  })

  it('skips agent_response rows whose content is not a string', () => {
    expect(
      concatenateChunks([
        message('agent_response', { content: { nested: true } }),
        message('agent_response', {}),
        message('agent_response', { content: 'kept' }),
      ]),
    ).toBe('kept')
  })

  it('returns an empty string for an empty list', () => {
    expect(concatenateChunks([])).toBe('')
  })
})

describe('filterMessages / sortMessagesBySequence', () => {
  it('filterMessages passes the predicate straight through', () => {
    const list = [message('user_message'), message('agent_response')]
    expect(filterMessages(list, (m) => m.message_type === 'user_message')).toHaveLength(1)
  })

  it('sortMessagesBySequence returns a sorted copy and treats a missing number as 0', () => {
    const list = [message('agent_response', {}, 3), message('user_message', {}), message('agent_response', {}, 1)]
    const sorted = sortMessagesBySequence(list)
    expect(sorted[0]!.message_type).toBe('user_message')
    expect(sorted.map((m) => m.sequence_number ?? 0)).toEqual([0, 1, 3])
    expect(list[0]!.sequence_number).toBe(3) // input untouched
  })
})

describe('formatToolArguments', () => {
  it('returns empty string for undefined and raw text for strings', () => {
    expect(formatToolArguments(undefined)).toBe('')
    expect(formatToolArguments('--flag value')).toBe('--flag value')
  })

  it('pretty-prints objects and arrays', () => {
    expect(formatToolArguments({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(formatToolArguments([1, 2])).toBe('[\n  1,\n  2\n]')
  })

  it('falls back to String() for values JSON cannot serialise', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(formatToolArguments(cyclic)).toBe('[object Object]')
    expect(formatToolArguments(42)).toBe('42')
    expect(formatToolArguments(null)).toBe('null')
  })
})

describe('parseCommandResult', () => {
  it('treats a missing payload as a failed, empty result', () => {
    expect(parseCommandResult(undefined)).toEqual({ ok: false, content: '' })
  })

  it('accepts success:true or status:"success" as ok', () => {
    expect(parseCommandResult({ content: 'done', success: true })).toEqual({ ok: true, content: 'done' })
    expect(parseCommandResult({ content: 'done', status: 'success' })).toEqual({ ok: true, content: 'done' })
    expect(parseCommandResult({ status: 'failed' })).toEqual({ ok: false, content: '' })
  })

  it('stringifies non-string content and keeps undefined as empty', () => {
    expect(parseCommandResult({ content: 42 })).toEqual({ ok: false, content: '42' })
    expect(parseCommandResult({})).toEqual({ ok: false, content: '' })
  })
})

describe('resolveFileReferences', () => {
  it('extracts backticked paths that look like files', () => {
    expect(resolveFileReferences('see `src/a.ts` and `docs/` but not `justtext`')).toEqual(['src/a.ts', 'docs/'])
  })

  it('keeps dotted names without a slash and ignores empty backticks', () => {
    expect(resolveFileReferences('`README.md` `` ` `')).toEqual(['README.md'])
  })

  it('returns nothing when there are no backticks', () => {
    expect(resolveFileReferences('plain text')).toEqual([])
  })
})

describe('summarizeTurn edge cases', () => {
  it('ignores user messages without raw_input and counts repeated tools', () => {
    const summary = summarizeTurn([
      message('user_message', { content: 'no raw input' }),
      message('tool_call', { tool_name: 'bash' }),
      message('tool_call', { tool_name: 'bash' }),
      message('tool_call', {}),
    ])
    expect(summary.userMessages).toEqual([])
    expect(summary.toolCallStats).toEqual([
      { tool_name: 'bash', count: 2 },
      { tool_name: 'unknown', count: 1 },
    ])
    expect(summary.finalResponse).toBe('')
  })

  it('keeps the last agent_response as the final answer', () => {
    const summary = summarizeTurn([
      message('agent_response', { content: 'first' }),
      message('agent_response', { content: 'second' }),
    ])
    expect(summary.finalResponse).toBe('second')
  })
})
