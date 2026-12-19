import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConfigIpc, type ConfigBackend } from './configIpc'
import { getDefaultConfig, type VoiceConfig } from '../shared/config'
import { loadOrInitConfig, saveConfigTo } from './configFile'

function fsBackend(file: string): ConfigBackend {
  return {
    read: () => loadOrInitConfig(file).config,
    save: (raw) => saveConfigTo(file, raw),
  }
}

describe('configIpc（主进程配置 IPC）', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dv-ipc-'))
    file = join(dir, 'config.json')
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('writeFullConfig 落盘并 readConfig 回读一致（config.json 已更新）', () => {
    const ipc = createConfigIpc(fsBackend(file), () => {})
    const next = getDefaultConfig()
    next.vad.minSilenceMs = 800
    const ack = ipc.handleSave(next)
    expect(ack.ok).toBe(true)
    expect(ipc.handleRead().vad.minSilenceMs).toBe(800)
    expect(JSON.parse(readFileSync(file, 'utf8')).vad.minSilenceMs).toBe(800)
  })

  it('saveConfig 触发 config:changed 广播并携带新值', () => {
    const broadcast = vi.fn<(config: VoiceConfig) => void>()
    const ipc = createConfigIpc(fsBackend(file), broadcast)
    const next = getDefaultConfig()
    next.sendMode = 'enter'
    ipc.handleSave(next)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast.mock.calls[0][0].sendMode).toBe('enter')
  })

  it('非法值 ok=false 且不触发广播、不写坏盘', () => {
    const broadcast = vi.fn()
    const ipc = createConfigIpc(fsBackend(file), broadcast)
    // 先写一份有效
    ipc.handleSave(getDefaultConfig())
    broadcast.mockClear()
    // 再写非法
    const bad = getDefaultConfig()
    bad.vad.minSilenceMs = -1
    const ack = ipc.handleSave(bad)
    expect(ack.ok).toBe(false)
    expect(broadcast).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(file, 'utf8')).vad.minSilenceMs).toBe(400)
  })
})
