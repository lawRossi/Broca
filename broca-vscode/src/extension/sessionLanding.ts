/**
 * 「点 activity bar 图标后默认进哪个会话」的落点规则（VS Code 宿主侧）。
 *
 * 产品规则（与 Web 端 `packages/features/src/stores/sessionLanding.ts` 对齐，但**按
 * workspace 收敛**）：
 *   1. 本 workspace 有「上次打开的会话」记录，且该会话仍然存在（且属于本 workspace）→ 进它；
 *   2. 没有记录（或记录已失效）→ 当前 workspace 下的第一个会话；
 *   3. 当前 workspace 下**一个会话都没有** → 提示创建会话（绝不退回其他 workspace 的会话）；
 *   4. 没有打开任何文件夹（窗口里没有 workspace）→ 退回全局最新会话 / 提示创建。
 *
 * 为什么放在宿主侧：「上次打开的会话」必须跨面板、跨 Reload Window 存活。webview 的
 * `getState()` 随面板销毁，所以记录写在 `context.globalState`。
 *
 * 为什么记录要按 workspace 分键：`context.globalState` 是**整机共享**的（同一台机器上
 * 多个 VS Code 窗口读写同一份存储）。单键记录会让「A 项目里点过的会话」被 B 项目的窗口
 * 读到 —— 点图标就打开别的项目的会话（这正是本文件分键要修的回归）。键名格式见
 * `lastSessionKey()`：`broca_last_session_id` + `<归一化的 workspace 路径>`。
 *
 * 本文件只做纯逻辑 + 一层 Memento 包装，不碰网络，方便单测。
 */
import type * as vscode from 'vscode'
import type { Session } from './types'

/** 与 web 端同一个键名（无 workspace 时的兜底键，也是老版本用过的单键）。 */
export const LAST_SESSION_KEY = 'broca_last_session_id'

/** Agent 编排会话：它们进的是「编排管理」面板，不是 chat 页面。 */
export const ORCHESTRATION_CATEGORY = 'agent-orchestration'

export type SessionLanding = { type: 'session'; sessionId: string } | { type: 'create' }

export interface SessionLandingInput {
  /** 上次访问的会话 id（可能为空串）。 */
  lastSessionId?: string
  /** 上次会话是否仍然可用（宿主 `getSession` 探测结果）；未探测时按可用处理。 */
  lastSessionValid?: boolean
  /** 当前 workspace 下的第一个会话 id；没有时为空串。 */
  workspaceSessionId?: string
  /** 会话列表第一个 id；列表为空时为空串。**只在没有 workspace 时才用作兜底**。 */
  firstSessionId?: string
  /**
   * 是否「只在当前 workspace 内落点」。为 `true` 时当前 workspace 没有会话就提示创建，
   * 绝不退回其他 workspace 的会话（回归：点图标打开了别的项目的会话）。
   */
  scopeToWorkspace?: boolean
}

/**
 * 纯函数：按「上次 → 当前 workspace 第一个 →（无 workspace 时）第一个 → 提示创建」决定默认落点。
 *
 * `scopeToWorkspace` 为 `true` 时**跳过** `firstSessionId` 兜底：跨 workspace 兜底正是
 * 「点图标乱开别的项目会话」的元凶之一。
 */
export function decideSessionLanding(input: SessionLandingInput = {}): SessionLanding {
  const last = (input.lastSessionId ?? '').trim()
  if (last && (input.lastSessionValid ?? true)) return { type: 'session', sessionId: last }

  const workspaceFirst = (input.workspaceSessionId ?? '').trim()
  if (workspaceFirst) return { type: 'session', sessionId: workspaceFirst }

  if (input.scopeToWorkspace) return { type: 'create' }

  const first = (input.firstSessionId ?? '').trim()
  if (first) return { type: 'session', sessionId: first }

  return { type: 'create' }
}

/**
 * 统一路径分隔符并去掉尾部斜杠（Windows 的 `\` 与 POSIX 的 `/` 都能比较）。
 * 返回空串表示"没有可用路径"。
 */
export function normalizeFsPath(path: string | undefined | null): string {
  const value = (path ?? '').trim()
  if (!value) return ''
  const unified = value.replace(/\\/g, '/').replace(/\/+$/, '')
  if (unified) return unified
  // 输入本身就是根路径（`/` 或 `\`）
  return '/'
}

/**
 * 会话的 workspace 是否就是/位于当前 workspace 之下。
 *
 * 用「相等或前缀 + 分隔符」判断，而不是裸 `startsWith`：否则 `/ws/project2`
 * 会被 `/ws/project` 误判为同一个 workspace。
 */
export function isSameOrInsideWorkspace(
  sessionWorkspace: string | undefined | null,
  workspacePath: string | undefined | null,
): boolean {
  const session = normalizeFsPath(sessionWorkspace)
  const workspace = normalizeFsPath(workspacePath)
  if (!session || !workspace) return false
  if (session === workspace) return true
  return session.startsWith(`${workspace}/`)
}

/**
 * 会话列表里「当前 workspace 下的第一个」。
 *
 * chat 落点不应该落在编排会话上（编排会话进的是编排管理面板），所以有普通会话时
 * 优先普通会话；整个 workspace 只有编排会话时再退回任何一个。
 */
export function pickWorkspaceSessionId(
  sessions: readonly Session[] | undefined,
  workspacePath: string | undefined | null,
): string {
  if (!sessions?.length) return ''
  const inWorkspace = sessions.filter((s) => isSameOrInsideWorkspace(s.workspace, workspacePath))
  return pickChatSessionId(inWorkspace)
}

/** 会话列表第一个（最新）的 id，规则同 `pickWorkspaceSessionId` 的编排规避。 */
export function pickFirstSessionId(sessions: readonly Session[] | undefined): string {
  if (!sessions?.length) return ''
  return pickChatSessionId(sessions)
}

/** 优先第一个非编排会话；没有普通会话时退回第一个（避免"什么都不开"）。 */
function pickChatSessionId(sessions: readonly Session[]): string {
  const chatSession = sessions.find((s) => s.category !== ORCHESTRATION_CATEGORY)
  return (chatSession ?? sessions[0])?.session_id ?? ''
}

/**
 * 「上次打开的会话」在 `globalState` 里的键：`broca_last_session_id:<归一化 workspace>`。
 *
 * `globalState` 是整机共享的，所以必须按 workspace 分键，否则 A 项目的记录会漏到 B 项目
 * 的窗口（点图标打开了别的项目的会话）。没有 workspace（窗口没打开文件夹）时退回基础键。
 */
export function lastSessionKey(workspacePath?: string | null): string {
  const workspace = normalizeFsPath(workspacePath)
  return workspace ? `${LAST_SESSION_KEY}:${workspace}` : LAST_SESSION_KEY
}

/** `context.globalState` 上的「上次打开会话」记录（按 workspace 分键）。 */
export class LastSessionStore {
  constructor(private readonly state: vscode.Memento) {}

  read(workspacePath?: string | null): string {
    const value = this.state.get<unknown>(lastSessionKey(workspacePath))
    return typeof value === 'string' ? value.trim() : ''
  }

  /** 只在值变化时写盘，避免每次点图标都多一次 memento 写入。 */
  async write(sessionId: string, workspacePath?: string | null): Promise<void> {
    const id = (sessionId ?? '').trim()
    if (!id) return
    if (this.read(workspacePath) === id) return
    await this.state.update(lastSessionKey(workspacePath), id)
  }

  /** 记录指向已删除 / 不属于本 workspace 的会话时清掉，避免下次落点又探测一次。 */
  async clearIfMatches(sessionId: string, workspacePath?: string | null): Promise<void> {
    const id = (sessionId ?? '').trim()
    if (!id || this.read(workspacePath) !== id) return
    await this.state.update(lastSessionKey(workspacePath), undefined)
  }
}
