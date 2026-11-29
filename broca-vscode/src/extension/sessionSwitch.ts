/**
 * 「抽屉里切会话」在宿主侧要做什么：换面板，不是改 id。
 *
 * 背景：`ChatWebViewManager` 里**面板 ↔ 会话是 1:1** 的 —— `openChat()` 用
 * 创建时的 `sessionId` 建立 socket、拉历史、解析 workspace/tools/skills，并把这个
 * id 闭包进 panel 的 message router（`chatPanelOverrides(sessionId, panel)`）。
 * 因此 webview 内部切会话时，原地改 id 需要重建 socket + 重挂 handlers，
 * 残留的旧订阅会继续往同一个面板推消息（串会话）；而**同一列新开目标会话的面板
 * 再关掉旧面板**完全复用既有的按会话生命周期：
 *   - 新面板 `initializeSession(to)` → 新会话的 socket / 历史 / workspace 全对；
 *   - 旧面板 dispose → `disposeSession(from)` 清掉旧会话的订阅与轮询。
 *
 * 这里只放纯决策（不 import vscode），宿主据此执行；`vscode` project 可单测。
 */
/** `panels` 是 `sessionId → panel`，反查「这个面板现在是哪个会话」。 */
export function findSessionIdForPanel<K>(panels: Iterable<readonly [string, K]>, panel: K): string | undefined {
  for (const [sessionId, candidate] of panels) {
    if (candidate === panel) return sessionId
  }
  return undefined
}

export type SessionSwitchPlan =
  /** 不动面板：只更新「上次打开的会话」记录（载荷为空 / 面板归属未知 / 同一会话）。 */
  | { type: 'noop'; sessionId: string }
  /** 换面板：在同一列新开 `to`，成功后关掉 `from`。 */
  | { type: 'swap'; from: string; to: string }

/**
 * 依据「面板当前会话」与 webview 上报的目标会话决定动作。
 *
 * - 载荷为空 / 全空白 → `noop`（不换面板，也不记录空 id）；
 * - 面板归属未知（不在 `panels` 里）→ `noop`：无法安全关掉旧面板，只更新记录；
 * - 与当前会话相同 → `noop`（避免白开一个面板）；
 * - 其余 → `swap`。
 */
export function planSessionSwitch(currentSessionId: string | undefined, rawNext: unknown): SessionSwitchPlan {
  const raw = (rawNext as { sessionId?: unknown } | undefined)?.sessionId
  const next = String(raw ?? '').trim()
  if (!next) return { type: 'noop', sessionId: '' }
  if (!currentSessionId) return { type: 'noop', sessionId: next }
  if (next === currentSessionId) return { type: 'noop', sessionId: next }
  return { type: 'swap', from: currentSessionId, to: next }
}

/**
 * 「双击会话卡片」是否要**另开一个面板**（而不是复用/替换当前面板）。
 *
 * webview 复用既有的 `openChat` 上行消息，只多带一个 `newPanel: true`；宿主据此把
 * 面板开在**当前面板所在的列**（VS Code 会把同列的新 webview 面板放成一个新 tab，
 * 不替换、也不分屏），当前面板与其会话完全不动，两个会话于是各占一个 tab。
 *
 * 不传 / 非 `true` → 沿用宿主默认列（`ViewColumn.One`），也就是原来的行为
 * （crew 的「查看聊天日志」等老调用方不传这个字段，行为不变）。
 */
export function planOpenInNewPanel(raw: unknown): boolean {
  const payload = raw as { newPanel?: unknown } | undefined
  return payload?.newPanel === true
}
