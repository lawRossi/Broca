import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 回归：「有新消息到来时自动停掉 TTS 播报」的接线契约。
 *
 * main.ts 依赖 DOM/Electron，不能在 node 环境直接 import 驱动；参考 `askDialogStyle.test.ts`
 * 的做法，读真实源码断言三个「新消息」入口确实把停播报接了进去，避免后续重构无声丢掉该行为：
 * 1. `handleAgentMessage`（agent 实时消息）→ 经纯逻辑 shouldStopTtsOnAgentMessage + tts.stop()；
 * 2. `announceRequest`（ask_user / 权限 请求）→ 朗读新请求前先 tts.stop()；
 * 3. `handleErrorMessage`（错误横幅）→ 展示前 stopTtsIfSpeaking()；
 * 4. `stopTtsIfSpeaking` 仅在朗读时停。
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

describe('新消息到来自动停掉 TTS 播报（接线回归）', () => {
  it('stopTtsIfSpeaking：仅朗读中才停', () => {
    const body = fnBody('stopTtsIfSpeaking')
    expect(body).not.toBe('')
    expect(body).toMatch(/tts\.isSpeaking/)
    expect(body).toMatch(/tts\.stop\(\)/)
  })

  it('handleAgentMessage：属于当前选中会话/Agent 的新消息 → 停播报', () => {
    const body = fnBody('handleAgentMessage')
    expect(body).toContain('shouldStopTtsOnAgentMessage')
    expect(body).toMatch(/tts\.stop\(\)/)
  })

  it('announceRequest：朗读新交互请求前先停掉当前播报', () => {
    const body = fnBody('announceRequest')
    const stopIdx = body.indexOf('tts.stop()')
    const speakIdx = body.indexOf('tts.speak(')
    expect(stopIdx).toBeGreaterThan(-1)
    expect(speakIdx).toBeGreaterThan(stopIdx)
  })

  it('handleErrorMessage：展示错误横幅前停掉当前播报', () => {
    const body = fnBody('handleErrorMessage')
    expect(body).toContain('stopTtsIfSpeaking()')
  })
})
