import type { DisplayMode } from '../../stores/preferences.ts'

/** 客户端本地偏好（不写入服务端 configs.json）。 */
export interface ClientPreferences {
  readonly displayMode: DisplayMode
  /** 仅 VS Code 有：扩展 host 的 serverUrl / wsUrl。 */
  readonly serverUrl?: string
  readonly wsUrl?: string
}
