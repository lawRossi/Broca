import { describe, expect, it } from 'vitest'
import { appendText, clearText, isEmptyText } from './textBuffer'

describe('textBuffer（识别文本累加/清除）', () => {
  it('appendText accumulates segments without overwrite', () => {
    expect(appendText('', '你好')).toBe('你好')
    expect(appendText('你好', '世界')).toBe('你好世界')
    // 空段不改变缓冲
    expect(appendText('你好', '')).toBe('你好')
  })

  it('clearText empties buffer and restarts from empty', () => {
    let buf = appendText(appendText('', '第一段'), '第二段')
    expect(buf).toBe('第一段第二段')
    buf = clearText()
    expect(buf).toBe('')
    // 清除后从空重新累加，不残留旧文本（G3/F3）
    expect(appendText(buf, '新的一句')).toBe('新的一句')
  })

  it('isEmptyText treats empty and whitespace as empty', () => {
    expect(isEmptyText('')).toBe(true)
    expect(isEmptyText('   ')).toBe(true)
    expect(isEmptyText('你好')).toBe(false)
  })
})
