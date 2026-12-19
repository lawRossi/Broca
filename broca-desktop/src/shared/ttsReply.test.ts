import { describe, expect, it } from 'vitest'
import {
  assembleReplyByIndex,
  hasSpeakable,
  pickLastReplyText,
  pickVoice,
  shouldSpeak,
  splitSentences,
  toSpeakable,
  type ReplyFragment,
} from './ttsReply'

function frag(
  content: string,
  index: number,
  message_id = 'msg-1',
  reasoning_content = '',
): ReplyFragment {
  return { message_id, content, reasoning_content, index }
}

describe('ttsReply（TTS 播报纯逻辑）', () => {
  it('assembleReplyByIndex flattens fragments by index and picks last content', () => {
    // 乱序 + 夹带 reasoning 分片：只按 index 拼 content，忽略 reasoning
    const fragments: ReplyFragment[] = [
      frag('世界', 2),
      frag('', 0, 'msg-1', '思考中…'),
      frag('你好', 1),
    ]
    expect(assembleReplyByIndex(fragments)).toBe('你好世界')
  })

  it('pickLastReplyText returns the last reply content', () => {
    // 一次 turn 有两次 LLM 生成（两个 message_id）：取最后一条回复
    const fragments: ReplyFragment[] = [
      frag('中间说明', 0, 'msg-A'),
      frag('最终', 0, 'msg-B'),
      frag('回复', 1, 'msg-B'),
    ]
    expect(pickLastReplyText(fragments)).toBe('最终回复')
  })

  it('pickLastReplyText skips a trailing thinking-only group', () => {
    const fragments: ReplyFragment[] = [
      frag('这条回复', 0, 'msg-A'),
      frag('', 0, 'msg-B', '只有思考没有正文'),
    ]
    expect(pickLastReplyText(fragments)).toBe('这条回复')
  })

  it('pickLastReplyText returns empty when there is no reply content', () => {
    const fragments: ReplyFragment[] = [frag('', 0, 'msg-A', '只有思考')]
    expect(pickLastReplyText(fragments)).toBe('')
  })

  it('shouldSpeak follows tts.enabled', () => {
    expect(shouldSpeak(true)).toBe(true)
    expect(shouldSpeak(false)).toBe(false)
  })

  it('pickVoice returns undefined when none available without throwing', () => {
    expect(pickVoice([], 'X')).toBeUndefined()
    expect(pickVoice(undefined, 'X')).toBeUndefined()
    expect(pickVoice(null)).toBeUndefined()
  })

  it('pickVoice selects the configured voice name', () => {
    const voices = [{ name: 'Samantha' }, { name: 'Tingting' }]
    expect(pickVoice(voices, 'Tingting')).toEqual({ name: 'Tingting' })
    // 未指定或用不存在的名字 → undefined（回退系统默认，不崩溃）
    expect(pickVoice(voices)).toBeUndefined()
    expect(pickVoice(voices, '不存在')).toBeUndefined()
  })
})

describe('splitSentences（流式按句切分）', () => {
  it('按句末标点切句，未成句残留留在 rest', () => {
    const r = splitSentences('你好。世界！还有')
    expect(r.sentences).toEqual(['你好。', '世界！'])
    expect(r.rest).toBe('还有')
  })

  it('连续标点与收尾引号并入同一句', () => {
    const r = splitSentences('真的吗？！「好的。」继续')
    expect(r.sentences).toEqual(['真的吗？！', '「好的。」'])
    expect(r.rest).toBe('继续')
  })

  it('换行视为句末', () => {
    const r = splitSentences('第一行\n第二行')
    expect(r.sentences).toEqual(['第一行'])
    expect(r.rest).toBe('第二行')
  })

  it('超长无句末标点 → 规范在逗号/定长处切', () => {
    const long = '一'.repeat(50) + '，' + '二'.repeat(50)
    const r = splitSentences(long, 80)
    // 前段在逗号处切开（<=80 且含逗号），残留为剩余部分
    expect(r.sentences.length).toBeGreaterThanOrEqual(1)
    expect(r.sentences[0].length).toBeLessThanOrEqual(81)
    expect(r.sentences[0].endsWith('，')).toBe(true)
  })

  it('纯无标点长串 → 定长硬切', () => {
    const r = splitSentences('字'.repeat(200), 80)
    expect(r.sentences.length).toBe(2)
    expect(r.sentences[0].length).toBe(80)
    expect(r.rest.length).toBe(40)
  })
})

describe('toSpeakable / hasSpeakable（清洗不可朗读内容）', () => {
  it('去掉围栏代码块与裸 URL，保留自然语言', () => {
    const src = '先看代码：\n```ts\nconst x = 1\n```\n详情见 https://example.com 谢谢。'
    const out = toSpeakable(src)
    expect(out).not.toContain('const x')
    expect(out).not.toContain('https://')
    expect(out).toContain('先看代码')
    expect(out).toContain('谢谢')
  })

  it('去掉 markdown 标记、链接保留文本、行内代码保留文本', () => {
    const out = toSpeakable('## 标题\n- **重点** 看 [`code`](http://x) 内容')
    expect(out).not.toContain('##')
    expect(out).not.toContain('**')
    expect(out).toContain('标题')
    expect(out).toContain('重点')
    expect(out).toContain('code')
    expect(out).toContain('内容')
  })

  it('hasSpeakable 仅在有字母/数字/CJK 时为真', () => {
    expect(hasSpeakable('你好')).toBe(true)
    expect(hasSpeakable('abc 123')).toBe(true)
    expect(hasSpeakable('。！？——……')).toBe(false)
    expect(hasSpeakable('   ')).toBe(false)
    expect(hasSpeakable('```')).toBe(false)
  })

  it('纯代码块回复 → 清洗后为空（调用方跳过、不触发合成）', () => {
    const out = toSpeakable('```bash\nls -la\n```')
    expect(hasSpeakable(out)).toBe(false)
  })

  it('去掉 markdown 表格（含竖线的行）', () => {
    const src = '下面是结果：\n| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n共两行。'
    const out = toSpeakable(src)
    expect(out).not.toContain('|')
    expect(out).not.toContain('列A')
    expect(out).toContain('下面是结果')
    expect(out).toContain('共两行')
  })

  it('去掉未闭合的围栏代码块（流式截断）', () => {
    const out = toSpeakable('先说明\n```ts\nconst a = 1')
    expect(out).not.toContain('const a')
    expect(out).toContain('先说明')
  })

  it('去掉 HTML 标签与分隔线/残留特殊符号', () => {
    const out = toSpeakable('正文<br/>继续\n---\n结尾 #标签')
    expect(out).not.toContain('<br')
    expect(out).not.toContain('---')
    expect(out).not.toContain('#')
    expect(out).toContain('正文')
    expect(out).toContain('结尾')
  })
})
