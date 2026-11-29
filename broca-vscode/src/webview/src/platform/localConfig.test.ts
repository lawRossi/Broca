/**
 * 客户端设置「连接」区（VS Code）：serverUrl / wsUrl 必须经扩展宿主写入
 * `broca.*` 配置，而不是服务端 configs.json。这里锁住通道名与错误上报。
 */
import { describe, expect, it } from 'vitest'
import type { ResponseEnvelope } from '@broca/protocol'
import type { Messenger } from './messenger'
import { saveConnectionConfig } from './localConfig'

function fakeMessenger(response: ResponseEnvelope) {
  const calls: Array<{ name: string; params: unknown }> = []
  const messenger = {
    async call(name: string, params: unknown) {
      calls.push({ name, params })
      return response
    },
  } as unknown as Messenger
  return { messenger, calls }
}

const CONFIG = { serverUrl: 'http://broca.test:8001', wsUrl: 'http://broca.test:8002' }

describe('vscode local config bridge', () => {
  it('writes the IDE connection settings through the saveConfig channel', async () => {
    const { messenger, calls } = fakeMessenger({ id: 'r', kind: 'call', ok: true, data: null } as ResponseEnvelope)
    await saveConnectionConfig(CONFIG, messenger)
    expect(calls).toEqual([{ name: 'saveConfig', params: CONFIG }])
  })

  it('surfaces host errors so the panel can show them', async () => {
    const { messenger } = fakeMessenger({
      id: 'r',
      kind: 'call',
      ok: false,
      error: { code: 'HOST_ERROR', message: '写入 VS Code 设置失败' },
    } as ResponseEnvelope)
    await expect(saveConnectionConfig(CONFIG, messenger)).rejects.toThrow('写入 VS Code 设置失败')
  })
})
