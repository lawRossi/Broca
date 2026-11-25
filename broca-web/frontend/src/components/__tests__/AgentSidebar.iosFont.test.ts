/**
 * Agent 配置弹窗在 iPhone 上的自动缩放回归测试。
 *
 * iOS Safari 会对获得焦点的 <16px 表单控件（input/textarea/select）自动放大页面，
 * 因此移动端断点下弹窗内所有表单控件都必须覆盖为 16px。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const sfc = readFileSync(resolve(process.cwd(), 'src/components/AgentSidebar.vue'), 'utf-8')

/** 按花括号配对提取 CSS at-rule / 规则块内容 */
function extractBlock(source: string, marker: string): string {
  const start = source.indexOf(marker)
  if (start === -1) return ''
  const open = source.indexOf('{', start)
  if (open === -1) return ''
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  return ''
}

const mobileCss = extractBlock(sfc, '@media (max-width: 1024px)')
const mobileRules = Array.from(mobileCss.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
  selector: match[1].trim(),
  body: match[2],
}))

describe('AgentSidebar — 配置弹窗 iOS 表单字号', () => {
  it('移动端断点与 isMobile 的 <1024px 保持一致', () => {
    expect(mobileCss).not.toBe('')
  })

  it('表单控件容器位于组件模板中（scoped 样式才能命中 teleport 弹窗内部）', () => {
    expect(sfc).toMatch(/class="[^"]*\bagent-config-content\b[^"]*"/)
    // :deep(.agent-config-dialog ...) 会被编译成 [data-v-x] .agent-config-dialog ...，
    // dialog 被 teleport 到 body 后没有带 scopeId 的祖先，这条选择器不会生效。
    expect(mobileCss).not.toMatch(/:deep\(\.agent-config-dialog/)
  })

  it.each([
    '.el-input__inner', // el-input / el-input-number
    '.el-textarea__inner', // 基本信息 / 环境 / config-editor(JSON)
    '.el-select__wrapper', // Provider / Model / Tools / Skills / 行为开关 / 压缩策略
    '.el-select__input',
    '.el-select__placeholder',
    '.el-select__selected-item',
  ])('移动端表单控件 %s 字号为 16px', (control) => {
    const matched = mobileRules.filter(
      (rule) =>
        rule.selector.startsWith('.agent-config-content :deep(') &&
        rule.selector.includes(control) &&
        /font-size:\s*16px\s*;/.test(rule.body)
    )
    expect(matched, `缺少 .agent-config-content :deep(${control}) { font-size: 16px }`).not.toHaveLength(0)
  })
})
