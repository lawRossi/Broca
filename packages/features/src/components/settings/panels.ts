/**
 * 设置面板身份（`SettingsPanels` 的 tab 顺序即此类型顺序）。
 *
 * 单独成文件而不是写在 `.vue` 里：绑定层（`useSettingsWorkspace`）需要用它做
 * 「保存分支穷尽性检查」——宿主 handler 一旦签名成 `(panel: string, value)`，
 * 新增面板时少接一个分支编译器不会报错（这正是 Tasks/Jobs 那批 bug 的成因）。
 */
export type SettingsPanel = 'general' | 'llm' | 'toolPermission' | 'mcp' | 'client' | 'extensions'

/**
 * 除「客户端」「扩展」外的面板都对应一份服务端配置（`configs.json`）。
 *
 * 「扩展」的开关写到 `extensions.json`（扩展状态文件），不走 `savePanel` 的 savers。
 */
export const SERVER_SETTINGS_PANELS = ['general', 'llm', 'toolPermission', 'mcp'] as const

export type ServerSettingsPanel = (typeof SERVER_SETTINGS_PANELS)[number]
