import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 回归：「新消息到来时自动关闭错误横幅」的接线契约。
 *
 * main.ts 依赖 DOM/Electron，不能在 node 环境直接 import 驱动；参考 `ttsStopWiring.test.ts`
 * 的做法，读真实源码断言行为接线没有在重构中丢失：
 * 1. `hideErrorBannerIfShown` 只关闭「错误」横幅（带 error 且未 hidden），不误关告警横幅；
 * 2. `handleAgentMessage` 在属于当前选中会话/Agent 的新消息到来时调用它。
 */
const src = readFileSync(fileURLToPath(new URL('./main.ts', import.meta.url)), 'utf8')

/** 取一个顶层函数的源码片段（自 `function name(` 起，到该函数列 0 的收尾 `}`）。 */
function fnBody(name: string): string {
  const start = src.indexOf(`\nfunction ${name}(`)
  if (start === -1) return ''
  const end = src.indexOf('\n}', start)
  if (end === -1) return ''
  return src.slice(start, end)
}

describe('新消息到来自动关闭错误横幅（接线回归）', () => {
  it('hideErrorBannerIfShown：仅关闭当前可见的错误横幅', () => {
    const body = fnBody('hideErrorBannerIfShown')
    expect(body).not.toBe('')
    // 只认「错误」横幅，且必须是当前可见（非 hidden）才关
    expect(body).toMatch(/classList\.contains\('error'\)/)
    expect(body).toMatch(/classList\.contains\('hidden'\)/)
    expect(body).toContain('hideBanner()')
  })

  it('handleAgentMessage：属于当前选中会话/Agent 的新消息 → 自动关闭错误横幅', () => {
    const body = fnBody('handleAgentMessage')
    expect(body).not.toBe('')
    expect(body).toContain('belongsToSelection')
    expect(body).toContain('hideErrorBannerIfShown()')
  })
})
