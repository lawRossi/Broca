import { describe, expect, it } from 'vitest'
import {
  appendItem,
  belongsToSelection,
  classifyAgentMessage,
  compactText,
  dedupeByMessageId,
  feedDisplayText,
  mergeToolCall,
  shouldShowFeed,
  type FeedItem,
  type RawAgentMessage,
} from './messageFeed'

function agentResponse(content: string, reasoning = '', index = 0, id = 'm'): RawAgentMessage {
  return {
    message_id: id,
    message_type: 'agent_response',
    sender_id: 'agent-1',
    subscription: 'sess-1',
    data: { content: JSON.stringify({ content, reasoning_content: reasoning, index }) },
  }
}

describe('messageFeed（实时消息简略展示纯逻辑）', () => {
  it('classifyAgentMessage distinguishes thinking from reply', () => {
    const thinking = classifyAgentMessage(agentResponse('', '深度思考中', 0, 'm1'))
    expect(thinking?.kind).toBe('thinking')
    expect(thinking?.text).toBe('深度思考中')

    const reply = classifyAgentMessage(agentResponse('这是最终回复', '', 1, 'm2'))
    expect(reply?.kind).toBe('reply')
    expect(reply?.text).toBe('这是最终回复')

    const empty = classifyAgentMessage(agentResponse('', '', 2, 'm3'))
    expect(empty).toBeNull()
  })

  it('classifyAgentMessage classifies tool_call with tool name and merge key', () => {
    const c = classifyAgentMessage({
      message_id: 't1',
      message_type: 'tool_call',
      sender_id: 'agent-1',
      subscription: 'sess-1',
      data: { tool_call_id: 'tc-1', tool_name: 'read_file', arguments: {} },
    })
    expect(c?.kind).toBe('tool_call')
    expect(c?.text).toContain('read_file')
    expect(c?.mergeKey).toBe('tool:tc-1')
  })

  it('compactText truncates long text', () => {
    const short = compactText('短文本')
    expect(short).toBe('短文本')
    const long = compactText('a'.repeat(200), 60)
    expect(long.length).toBeLessThanOrEqual(60)
    expect(long.endsWith('…')).toBe(true)
    // 折叠空白
    expect(compactText('  a   b  ')).toBe('a b')
  })

  it('mergeToolCall merges increments of the same call into one item', () => {
    const items: FeedItem[] = [
      { id: 'm-start', kind: 'tool_call', text: '🔧 read_file', mergeKey: 'tool:tc-1' },
    ]
    // 同一 tool_call_id 的第二条增量（result）→ 合并，不新增条目
    const merged = mergeToolCall(items, {
      id: 'm-result',
      kind: 'tool_call',
      text: '🔧 read_file (done)',
      mergeKey: 'tool:tc-1',
    })
    expect(merged).toHaveLength(1)
    expect(merged[0].text).toContain('read_file')
  })

  it('appendItem caps feed at maxItems', () => {
    let items: FeedItem[] = []
    for (let i = 0; i < 10; i++) {
      items = appendItem(items, { id: `m${i}`, kind: 'reply', text: `msg ${i}` }, 5)
    }
    expect(items).toHaveLength(5)
    // 保留最新的 5 条
    expect(items[0].id).toBe('m5')
    expect(items[items.length - 1].id).toBe('m9')
  })

  it('appendItem merges same tool_call_id increments into one item', () => {
    let items: FeedItem[] = []
    items = appendItem(items, {
      id: 'start',
      kind: 'tool_call',
      text: '🔧 read_file',
      mergeKey: 'tool:tc-1',
    })
    items = appendItem(items, {
      id: 'result',
      kind: 'tool_call',
      text: '🔧 read_file (ok)',
      mergeKey: 'tool:tc-1',
    })
    expect(items).toHaveLength(1)
  })

  it('dedupeByMessageId keeps a single entry per message', () => {
    const items: FeedItem[] = [
      { id: 'dup', kind: 'reply', text: 'once' },
      { id: 'dup', kind: 'reply', text: 'once' },
      { id: 'other', kind: 'reply', text: 'other' },
    ]
    const deduped = dedupeByMessageId(items)
    expect(deduped).toHaveLength(2)
    expect(deduped.map((i) => i.id)).toEqual(['dup', 'other'])
  })

  it('appendItem drops duplicate message_id (single delivery path)', () => {
    let items: FeedItem[] = []
    items = appendItem(items, { id: 'm1', kind: 'reply', text: 'hi' })
    items = appendItem(items, { id: 'm1', kind: 'reply', text: 'hi' })
    expect(items).toHaveLength(1)
  })

  it('belongsToSelection drops messages from other session or agent', () => {
    const sel = { sessionId: 'sess-1', agentId: 'agent-1' }
    expect(
      belongsToSelection(
        { sender_id: 'agent-1', subscription: 'sess-1' },
        sel,
      ),
    ).toBe(true)
    // 其它会话
    expect(
      belongsToSelection(
        { sender_id: 'agent-1', subscription: 'sess-2' },
        sel,
      ),
    ).toBe(false)
    // 其它 agent
    expect(
      belongsToSelection(
        { sender_id: 'agent-2', subscription: 'sess-1' },
        sel,
      ),
    ).toBe(false)
    // 未选中任何会话/agent
    expect(belongsToSelection({ sender_id: 'agent-1', subscription: 'sess-1' }, {})).toBe(false)
  })

  it('shouldShowFeed follows showMessages flag', () => {
    expect(shouldShowFeed(true)).toBe(true)
    expect(shouldShowFeed(false)).toBe(false)
  })

  it('feedDisplayText: 思考→固定「思考中」，工具→工具名，回复→不展示', () => {
    // 思考：不管推理原文，一律显示「思考中」
    expect(feedDisplayText({ kind: 'thinking', text: '一段很长的推理…' })).toBe('思考中')
    // 工具调用：显示具体工具名
    expect(feedDisplayText({ kind: 'tool_call', text: '🔧 bash' })).toBe('🔧 bash')
    // 回复：不展示
    expect(feedDisplayText({ kind: 'reply', text: '这是回复正文' })).toBeNull()
  })
})
