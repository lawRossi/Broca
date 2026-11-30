/**
 * 当前会话的元数据（标题 / workspace）。
 *
 * 为什么不能只从 store 的会话列表里找：
 *   - 会话抽屉开着「只看当前项目」时，列表是**服务端按当前项目筛过的**，别的项目的
 *     会话根本不在里面 —— 而当前会话完全可能是从「上次打开的会话」或列表里切过来的；
 *   - 列表只拉第 1 页，当前会话本来就可能不在这一页（这个是改造前就存在的坑）。
 *
 * 两种情况都会让 `session` 变 null，聊天页随即丢掉 workspace（`#` 路径补全、右栏
 * 信息都用它）。所以列表里找不到时单独 `getSession` 取一次 —— 与 Web
 * `views/Chat.vue` 的做法一致。
 */
import { computed, ref, watch } from 'vue'
import type { ComputedRef } from 'vue'
import type { Session } from '@broca/protocol'

export interface CurrentSessionOptions {
  /** 会话列表（筛选过 / 只有一页，只保证「可能含」目标会话）。 */
  sessions: () => readonly Session[]
  /** 当前会话 id（空串 = 还没进会话）。 */
  sessionId: () => string
  /** 列表是否正在加载：加载中先别急着判定「列表里没有」。 */
  loading?: () => boolean
  /** 拉单个会话详情；失败请抛错（这里统一吞掉，元数据缺失不影响主流程）。 */
  fetchSession: (sessionId: string) => Promise<Session | null>
}

export function useCurrentSession(options: CurrentSessionOptions): ComputedRef<Session | null> {
  const detail = ref<Session | null>(null)
  /**
   * 已经为哪个 id 发过请求。
   *
   * 抽屉轮询每几秒把列表换成新数组（引用变化会触发下面的 watch），没有这个哨兵就会
   * 每拍都补发一个 `getSession`。
   */
  let attemptedFor = ''

  const current = computed<Session | null>(() => {
    const id = options.sessionId().trim()
    if (!id) return null
    const fromList = options.sessions().find((item) => item.session_id === id)
    if (fromList) return fromList
    return detail.value?.session_id === id ? detail.value : null
  })

  watch(
    () => [options.sessionId(), options.sessions(), options.loading?.() ?? false] as const,
    () => {
      const id = options.sessionId().trim()
      if (!id) {
        detail.value = null
        attemptedFor = ''
        return
      }
      if (options.sessions().some((item) => item.session_id === id)) {
        // 列表里就有：不需要详情，也允许它下次从列表里消失时重新取（例如切到筛选视图）
        detail.value = null
        attemptedFor = ''
        return
      }
      if (options.loading?.()) return
      if (attemptedFor === id) return
      attemptedFor = id
      void options
        .fetchSession(id)
        .then((session) => {
          // 慢响应丢弃：用户可能已经切到别的会话了
          if (session?.session_id === id && options.sessionId().trim() === id) detail.value = session
        })
        .catch(() => {
          /* 元数据缺失不影响聊天主流程（消息 / socket 都按 sessionId 走） */
        })
    },
    { immediate: true },
  )

  return current
}
