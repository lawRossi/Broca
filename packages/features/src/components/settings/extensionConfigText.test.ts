/**
 * Task 2.2 — 配置文本的纯校验/格式化。
 *
 * 这两条函数是「坏输入不落盘」的第一道闸（G4）：用户点「保存」之前就必须看到
 * 中文原因，且请求根本不发出。所以这里钉住的是**文案**与**返回值形状**，
 * 而不是实现细节。
 */
import { describe, expect, it } from 'vitest'
import { formatConfigText, validateConfigText } from './extensionConfigText.ts'

describe('validateConfigText', () => {
  it('reports a syntax error with the native message', () => {
    const message = validateConfigText('{"a":')
    expect(message).not.toBeNull()
    expect(message?.startsWith('JSON 解析失败')).toBe(true)
  })

  it('rejects a non-object top level', () => {
    expect(validateConfigText('[1,2]')).toBe('格式非法：顶层必须是 JSON 对象')
    // 同一条规则的另一面：`null` / 标量也不是对象。
    expect(validateConfigText('null')).toBe('格式非法：顶层必须是 JSON 对象')
    expect(validateConfigText('42')).toBe('格式非法：顶层必须是 JSON 对象')
  })

  it('rejects empty content', () => {
    expect(validateConfigText('')).toBe('内容不能为空')
    expect(validateConfigText('   \n\t ')).toBe('内容不能为空')
  })

  it('accepts any json object', () => {
    expect(validateConfigText('{"a":1}')).toBeNull()
    expect(validateConfigText('{}')).toBeNull()
  })
})

describe('formatConfigText', () => {
  it('pretty-prints with two spaces', () => {
    expect(formatConfigText('{"a":1}')).toBe('{\n  "a": 1\n}')
  })

  it('returns null for invalid json', () => {
    expect(formatConfigText('bad')).toBeNull()
  })
})
