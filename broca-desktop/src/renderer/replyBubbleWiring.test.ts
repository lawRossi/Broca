import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 回归：「最终回复文本气泡（markdown 渲染 + 自动结束逻辑同 TTS）」的接线契约。
 *
 * main.ts 依赖 DOM/Electron，不能在 node 环境直接 import 驱动；沿用 ttsStopWiring.test.ts
 * 的做法，读真实源码/HTML 断言关键接线，避免后续重构无声丢掉这些行为：
 * 1. 引入 markdown 渲染（@broca/protocol）与自动结束纯逻辑（shared/replyBubble）；
 * 2. index.html 提供容器 + 内容 + 手机关闭按钮；
 * 3. triggerReply 先起播（TTS）再展示文本气泡；showReplyBubble 用 renderMarkdown + 兜底定时器；
 * 4. TTS 播完/被打断（isSpeaking→false）与各中断触发点都收起气泡（自动结束逻辑同 TTS）；
 * 5. × 关闭按钮手动收起。
 */
const mainSrc = readFileSync(fileURLToPath(new URL('./main.ts', import.meta.url)), 'utf8')
const htmlSrc = readFileSync(fileURLToPath(new URL('./index.html', import.meta.url)), 'utf8')

/** 取一个顶层函数的源码片段（自 `function name(` 起，到该函数列 0 的收尾 `}`；兼容 async）。 */
function fnBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`)
  if (start === -1) return ''
  const end = src.indexOf('\n}', start)
  if (end === -1) return ''
  return src.slice(start, end)
}

describe('最终回复文本气泡（markdown + 自动结束逻辑同 TTS）接线回归', () => {
  it('引入 markdown 渲染与自动结束纯逻辑', () => {
    expect(mainSrc).toMatch(/import\s*\{[^}]*renderMarkdown[^}]*\}\s*from\s*'@broca\/protocol'/)
    expect(mainSrc).toContain("from '../shared/replyBubble'")
  })

  it('index.html 提供回复气泡 DOM（容器 + 内容 + 关闭按钮）', () => {
    expect(htmlSrc).toContain('id="reply-bubble"')
    expect(htmlSrc).toContain('id="reply-content"')
    expect(htmlSrc).toContain('id="reply-close"')
  })

  it('triggerReply：先起播（TTS 可选）再展示文本气泡；turn_end 调用 triggerReply', () => {
    expect(mainSrc).toContain('triggerReply()')
    const body = fnBody(mainSrc, 'triggerReply')
    expect(body).not.toBe('')
    expect(body).toContain('shouldSpeak(config.tts.enabled)')
    expect(body).toContain('tts.speak(')
    expect(body).toContain('showReplyBubble(text)')
    // 顺序：先 tts.speak（同步把 isSpeaking 置真）再 showReplyBubble（据此选兜底定时器）
    expect(body.indexOf('tts.speak(')).toBeLessThan(body.indexOf('showReplyBubble(text)'))
  })

  it('showReplyBubble：markdown 渲染 innerHTML + 兜底定时器按 isSpeaking 决定', () => {
    const body = fnBody(mainSrc, 'showReplyBubble')
    expect(body).toContain('renderMarkdown(text)')
    expect(body).toContain('replyAutoDismissMs(text, tts.isSpeaking)')
    expect(body).toContain("classList.remove('hidden')")
  })

  it('dismissReplyBubble：清定时器 + 隐藏气泡 + 清空内容', () => {
    const body = fnBody(mainSrc, 'dismissReplyBubble')
    expect(body).toContain('clearTimeout(replyBubbleTimer)')
    expect(body).toContain("classList.add('hidden')")
    expect(body).toContain("content.innerHTML = ''")
  })

  it('TTS 播报完成 / 打断 / 手动停止都不在 onSpeakingChange 里自动收气泡', () => {
    // 取 onSpeakingChange 回调源码片段（到其收尾 `},` 为止），断言不含 dismissReplyBubble
    const start = mainSrc.indexOf('onSpeakingChange:')
    expect(start).toBeGreaterThan(-1)
    const end = mainSrc.indexOf('\n  },', start)
    expect(end).toBeGreaterThan(start)
    const block = mainSrc.slice(start, end)
    expect(block).toContain('render()')
    expect(block).not.toContain('dismissReplyBubble')
  })

  it('手动停止播报（点击悬浮球）：tts.stop() 后不连带收起回复气泡', () => {
    // wireEvents 里「点击悬浮球且正在播报 → 停止播报」分支不得调用 dismissReplyBubble
    const body = fnBody(mainSrc, 'wireEvents')
    expect(body).not.toBe('')
    // 该分支形如：if (tts.isSpeaking) { tts.stop(); return } —— 命中后立即 return，不落到收气泡逻辑
    expect(body).toMatch(/if \(tts\.isSpeaking\) \{\s*tts\.stop\(\)\s*return\s*\}/)
    // 停止播报分支内不得直接调用 dismissReplyBubble
    const stopBranch = body.slice(body.indexOf('if (tts.isSpeaking)'))
    const branchEnd = stopBranch.indexOf('return')
    expect(stopBranch.slice(0, branchEnd)).not.toContain('dismissReplyBubble()')
  })

  it('barge-in 打断播报：保留气泡（置 replyBubbleAwaitingAsr）后再 tts.stop()', () => {
    // onSpeechRealStart 在 startVad 内（非独立顶层函数），取该回调片段断言
    const body = fnBody(mainSrc, 'startVad')
    expect(body).not.toBe('')
    // 打断前先给气泡打「等 ASR 文本再收」标记，再停播报
    const markIdx = body.indexOf('replyBubbleAwaitingAsr = true')
    const stopIdx = body.indexOf('tts.stop()')
    expect(markIdx).toBeGreaterThan(-1)
    expect(stopIdx).toBeGreaterThan(markIdx)
    expect(body).toContain('replyBubbleVisible')
  })

  it('recognizeSegment：真正识别到 ASR 文本后才收起被打断保留的气泡', () => {
    const body = fnBody(mainSrc, 'recognizeSegment')
    expect(body).not.toBe('')
    // 在 `if (!text) return` 之后（有文本才）收气泡
    const noTextIdx = body.indexOf('if (!text) return')
    const dismissIdx = body.indexOf('if (replyBubbleAwaitingAsr) dismissReplyBubble()')
    expect(noTextIdx).toBeGreaterThan(-1)
    expect(dismissIdx).toBeGreaterThan(noTextIdx)
  })

  it('showReplyBubble / dismissReplyBubble 都会清除「等 ASR 文本再收」标记', () => {
    expect(fnBody(mainSrc, 'showReplyBubble')).toContain('replyBubbleAwaitingAsr = false')
    expect(fnBody(mainSrc, 'dismissReplyBubble')).toContain('replyBubbleAwaitingAsr = false')
  })

  it('各自动结束触发点都调用 dismissReplyBubble（切换选中 / 报错 / 新请求 / 开关 / 新 turn）', () => {
    for (const name of ['selectSession', 'selectAgent', 'handleErrorMessage', 'announceRequest', 'onConfigChanged']) {
      expect(fnBody(mainSrc, name)).toContain('dismissReplyBubble()')
    }
    // 新 turn 开始（onTurnStart 在 realtime 配置对象内，非独立函数）→ 停播报 + 收气泡
    expect(mainSrc).toMatch(/tts\.stop\(\)[^\n]*\n\s*dismissReplyBubble\(\)/)
  })

  it('关闭按钮：点击 × 手动收起气泡', () => {
    expect(mainSrc).toMatch(
      /\$\('#reply-close'\)\.addEventListener\('click',\s*\(\)\s*=>\s*dismissReplyBubble\(\)\)/,
    )
  })
})
