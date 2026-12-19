import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 回归：「悬浮球隐藏时自动停止录音」的跨进程接线契约。
 *
 * 链路：主进程 window show/hide → IPC `window:visibility` → preload 暴露 onVisibilityChanged →
 * 渲染进程 handleVisibilityChange（隐藏停 VAD、显示按需恢复）。读真实源码断言各环节都在，
 * 避免后续重构无声丢掉某一段（参考 askDialogStyle.test.ts）。
 */
const renderer = readFileSync(fileURLToPath(new URL('./main.ts', import.meta.url)), 'utf8')
const mainProc = readFileSync(fileURLToPath(new URL('../main/index.ts', import.meta.url)), 'utf8')
const preload = readFileSync(fileURLToPath(new URL('../preload/index.ts', import.meta.url)), 'utf8')

/** 取一个顶层函数的源码片段（自 `function name(` 起，到该函数列 0 的收尾 `}`）。 */
function fnBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`)
  if (start === -1) return ''
  const end = src.indexOf('\n}', start)
  if (end === -1) return ''
  return src.slice(start, end)
}

describe('悬浮球隐藏自动停录音（跨进程接线回归）', () => {
  it('主进程：窗口 show → 通知 visible=true；hide → 通知 visible=false', () => {
    expect(mainProc).toMatch(/on\('show'[\s\S]*window:visibility',\s*true/)
    expect(mainProc).toMatch(/on\('hide'[\s\S]*window:visibility',\s*false/)
  })

  it('preload：监听 window:visibility 并暴露 onVisibilityChanged', () => {
    expect(preload).toMatch(/onVisibilityChanged/)
    expect(preload).toMatch(/ipcRenderer\.on\('window:visibility'/)
  })

  it('渲染进程：注册 onVisibilityChanged → handleVisibilityChange', () => {
    expect(renderer).toMatch(/voiceApi\.onVisibilityChanged\(/)
    expect(renderer).toMatch(/handleVisibilityChange/)
  })

  it('handleVisibilityChange：隐藏停录音（localVad.stop）、显示按需恢复（startVad）', () => {
    const body = fnBody(renderer, 'handleVisibilityChange')
    expect(body).not.toBe('')
    expect(body).toContain('decideVadOnVisibility')
    expect(body).toMatch(/decision\.stopVad[\s\S]*localVad\.stop\(\)/)
    expect(body).toMatch(/decision\.resumeVad[\s\S]*startVad\(\)/)
  })
})
