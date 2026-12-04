/**
 * Task 3.5b — webview storage backed by VS Code `getState`/`setState`.
 * C14: double-write new + legacy keys; legacy keys remain readable for rollback.
 *
 * 注意：`getState()` 快照是 **per-panel** 的（随面板销毁，见 `extension/config.ts:17`），
 * 所以「顶栏 🔄 刷新页面」（= 宿主销毁旧面板 + 同一列新开一个）会让这里读到空快照。
 * 显示模式因此多了一层**读取兜底**（`displayModeSeed`），Web 的 `localStorage` 不需要。
 */
import type { StoragePort } from '@broca/protocol'
import { displayModeLegacyKey, type DisplayMode } from '@broca/features'
import { getInitialData, getVSCodeAPI, type InitialData } from './vscodeApi'

/**
 * 面板重建后 `getState()` 为空时的显示模式兜底种子。
 *
 * 链路：`turnsSlice` 切换时 `writeDisplayMode()` 把模式写进 getState 快照 →
 * 用户点 🔄 → 宿主销毁面板并把当前模式随 `init-data.displayMode` 带回来 →
 * 这里把它种到 **per-session 旧键** `broca_display_mode_<sid>` 上，
 * `readDisplayMode()` 的读取顺序是「规范键 → per-session 旧键」，于是模式被还原。
 *
 * 为什么只种旧键、不种规范键 `broca_display_mode`：那个键同时在**主题**的 legacy
 * 回退链里（`useTheme.readStored` 把它当旧主题值解释），种 `'detail'` 会让设置页的
 * 主题选择器误判成「手动 + 不存在的主题 id」。per-session 键不在那条链上。
 */
export function displayModeSeed(
  initial: Partial<Pick<InitialData, 'sessionId' | 'displayMode'>> | null = getInitialData(),
): Record<string, unknown> {
  const mode: DisplayMode | undefined = initial?.displayMode
  if (mode !== 'detail' && mode !== 'concise') return {}
  const sessionId = initial?.sessionId
  // 没有 sessionId 就没有 per-session 键可种（配置页/创建页的 init-data 不带 displayMode）。
  if (!sessionId) return {}
  return { [displayModeLegacyKey(sessionId)]: mode }
}

/**
 * @param seed 读取兜底（默认 = 宿主带回的显示模式）。参数化的唯一目的是让测试
 * 能直接断言「getState 优先、种子只兜底」，不必伪造 init-data 脚本块。
 */
export function createStorage(seed: Record<string, unknown> = displayModeSeed()): StoragePort {
  const api = getVSCodeAPI()
  return {
    get<T>(key: string): T | null {
      const state = api.getState() as Record<string, unknown> | null
      const value = state?.[key]
      if (value !== undefined && value !== null) return value as T
      // 快照里没有（典型：面板刚被 🔄 重建）→ 用宿主带回的值兜底。
      return (seed[key] as T) ?? null
    },
    set<T>(key: string, value: T, options?: { readonly legacyKeys?: readonly string[] }): void {
      const state = (api.getState() as Record<string, unknown>) || {}
      state[key] = value
      for (const legacy of options?.legacyKeys ?? []) state[legacy] = value
      api.setState(state)
    },
    remove(key: string): void {
      const state = (api.getState() as Record<string, unknown>) || {}
      delete state[key]
      api.setState(state)
    },
  }
}
