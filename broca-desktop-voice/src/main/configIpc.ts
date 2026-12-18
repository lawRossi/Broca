/**
 * 配置 IPC 逻辑（主进程）——可脱离 electron 单测。
 *
 * 职责：读取全量配置；保存配置（严格校验，非法拒绝）；保存成功后向所有
 * 渲染窗口广播 `config:changed`（消费者订阅变更而非缓存快照，G6/F1）。
 * 真正的 ipcMain / BrowserWindow 绑定在 `src/main/index.ts` 里做薄封装。
 */
import type { VoiceConfig } from '../shared/config'

export interface ConfigBackend {
  read(): VoiceConfig
  save(raw: unknown): { ok: boolean; config: VoiceConfig; errors: string[] }
}

export interface SaveAck {
  ok: boolean
  config: VoiceConfig
  errors: string[]
}

export interface ConfigIpc {
  handleRead(): VoiceConfig
  handleSave(raw: unknown): SaveAck
}

export function createConfigIpc(backend: ConfigBackend, broadcast: (config: VoiceConfig) => void): ConfigIpc {
  return {
    handleRead(): VoiceConfig {
      return backend.read()
    },
    handleSave(raw: unknown): SaveAck {
      const res = backend.save(raw)
      if (res.ok) {
        broadcast(res.config)
      }
      return res
    },
  }
}
