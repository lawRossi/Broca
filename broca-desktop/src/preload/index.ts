import { contextBridge, ipcRenderer } from 'electron'
import type { VoiceApi, SaveAck, WindowInit, RestGetResult } from '../shared/ipcTypes'
import type { VoiceConfig } from '../shared/config'

const api: VoiceApi = {
  readConfig: () => ipcRenderer.invoke('config:read') as Promise<VoiceConfig>,
  saveConfig: (config: unknown) => ipcRenderer.invoke('config:save', config) as Promise<SaveAck>,
  getWindowInit: () => ipcRenderer.invoke('window:init') as Promise<WindowInit>,
  restGet: (url: string) => ipcRenderer.invoke('rest:get', url) as Promise<RestGetResult>,
  restRequest: (method: string, url: string, body?: unknown) =>
    ipcRenderer.invoke('rest:request', { method, url, body }) as Promise<RestGetResult>,
  restUpload: (url: string, name: string, contentType: string, bytes: Uint8Array) =>
    ipcRenderer.invoke('rest:upload', { url, name, contentType, bytes }) as Promise<RestGetResult>,
  setIgnoreMouse: (ignore: boolean) => ipcRenderer.send('window:set-ignore-mouse', ignore),
  moveWindowBy: (dx: number, dy: number) => ipcRenderer.send('window:move-by', { dx, dy }),
  onConfigChanged: (cb) => {
    const listener = (_e: unknown, config: VoiceConfig): void => cb(config)
    ipcRenderer.on('config:changed', listener)
    return () => ipcRenderer.removeListener('config:changed', listener)
  },
  onVisibilityChanged: (cb) => {
    const listener = (_e: unknown, visible: boolean): void => cb(Boolean(visible))
    ipcRenderer.on('window:visibility', listener)
    return () => ipcRenderer.removeListener('window:visibility', listener)
  },
  ttsSynthesize: (reqId: string, text: string, voice?: string) =>
    ipcRenderer.invoke('tts:synthesize', { reqId, text, voice }) as Promise<
      import('../shared/ipcTypes').TtsSynthesizeResult
    >,
  ttsAbort: (reqId: string) => ipcRenderer.send('tts:abort', reqId),
  ttsAbortAll: () => ipcRenderer.send('tts:abort-all'),
}

contextBridge.exposeInMainWorld('voiceApi', api)
