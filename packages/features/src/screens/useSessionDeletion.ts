/**
 * 「在会话抽屉里删除会话」的宿主无关流程。
 *
 * Web 与 VS Code 以前各写一份：Web 删掉当前会话后 URL 还停在旧 id（消息/Session Info
 * 都不变），VS Code 则是面板仍挂在已删会话上。两者的后续动作其实完全相同：
 *
 *   1. 删的是否是当前会话（不是就直接结束）；
 *   2. 离开旧位置（Web 是 URL；VS Code 面板由后续「换会话」动作替换，无需单独离开）；
 *   3. 清筛选 + 重拉列表（抽屉的搜索/项目筛选会让剩余会话被误判成「一个都没有」）；
 *   4. 按「上次会话（探测有效性）→ 列表第一个 → 提示创建」选落点；
 *   5. 落到目标会话由宿主实现（Web 路由 / VS Code 通知宿主换面板），没有落点则清掉
 *      已删会话的消息与订阅，并按需弹创建框。
 *
 * 宿主只提供平台差异端口，流程不再复制两份。
 */
import { unref } from 'vue'
import type { Ref } from 'vue'
import type { Session } from '@broca/protocol'
import { resolveSessionLanding } from '../stores/sessionLanding.ts'

/**
 * 只需要 session slice 的四个能力。
 * `sessions` 兼容两种形态：Pinia store 会把 ref 解包成数组，裸 slice 则是 `Ref<Session[]>`。
 */
export interface SessionDeletionStore {
  sessions: Session[] | Ref<Session[]>
  deleteSession(id: string): Promise<boolean>
  fetchSessions(params?: { skip?: number; limit?: number; keyword?: string }, silent?: boolean): Promise<void>
  setSearchKeyword(value: string): void
}

export interface SessionDeletionOptions {
  /** 共享 session slice（删除 / 列表 / 搜索词都是同一份实现）。 */
  sessions: SessionDeletionStore
  /** 当前会话 id：Web 取 URL（store 可能还是旧值），VS Code 取面板绑定的 id。 */
  currentSessionId(): string
  /** 「上次会话」记录（Web 为本标签页 + 浏览器级两层；VS Code 为宿主 globalState 的镜像）。 */
  lastSessionId(): string
  /** 清掉与给定 id 匹配的记录（宿主决定清哪几层）。 */
  clearLastSessionId(sessionId: string): void
  /** 探测会话是否仍存在（失效的「上次会话」不能当落点）。 */
  probeSession(sessionId: string): Promise<boolean>
  /** 离开已删会话在宿主中的位置。Web 必须回到 /chat；VS Code 无需单独处理。 */
  leaveCurrent?(): Promise<void> | void
  /** 重拉列表前重置筛选：默认清搜索词，VS Code 还要关掉「只看当前项目」。 */
  resetFilters?(): void
  /** 落到可用会话：Web 路由跳转；VS Code 通知宿主换面板。 */
  landOnSession(sessionId: string): Promise<void> | void
  /** 没有可用落点：清掉旧会话状态；只有确认列表为空时才提示创建会话。 */
  onNoLanding(input: { sessionsLoaded: boolean }): Promise<void> | void
}

export function useSessionDeletion(options: SessionDeletionOptions) {
  async function removeSession(sessionId: string): Promise<void> {
    const wasCurrent = sessionId === options.currentSessionId()
    const deleted = await options.sessions.deleteSession(sessionId)
    // 共享 slice 在确认框取消时返回 false；这时不能清记录/跳会话。
    if (!deleted) return
    options.clearLastSessionId(sessionId)
    if (!wasCurrent) return

    await options.leaveCurrent?.()
    if (options.resetFilters) options.resetFilters()
    else options.sessions.setSearchKeyword('')
    // 删除后 slice 会延迟重拉；这里同步等一次，用真实列表决定落点。
    const sessionsLoaded = await options.sessions.fetchSessions().then(
      () => true,
      () => false,
    )
    const landing = await resolveSessionLanding({
      lastSessionId: options.lastSessionId(),
      // Pinia store 会把 ref 解包，直接传裸 slice 时这里仍是 ref：两种都要支持。
      firstSessionId: unref(options.sessions.sessions)[0]?.session_id ?? '',
      probeSession: options.probeSession,
      clearLastSessionId: options.clearLastSessionId,
    })
    if (landing.type === 'session') {
      await options.landOnSession(landing.sessionId)
      return
    }
    await options.onNoLanding({ sessionsLoaded })
  }

  return { removeSession }
}
