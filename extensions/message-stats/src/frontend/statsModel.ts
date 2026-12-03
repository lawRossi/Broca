/**
 * 统计数值的口径（纯函数，供卡片与单测共用）。
 *
 * 抽成独立模块的两个理由：`<script setup>` 不能 export；口径本身（两套 key、缺省 0）
 * 是需要被单独钉住的业务规则 —— 它决定「后端换了枚举序列化方式后卡片是不是静默归零」。
 */

/**
 * `/api/session/{id}/stats` 里 `messages_by_type` 的 key 既可能是枚举名
 * （`MessageType.USER_MESSAGE`），也可能是裸值（`USER_MESSAGE`）。
 *
 * 迁移前 `ChatInfoSidebar.num()` 就是这么兜的：两种写法都认，都缺才回 0。这条兜底必须
 * 保住 —— 后端序列化方式一变，卡片就会全 0（视觉上「没崩」但数据全错，最难发现）。
 */
export function statCount(map: Readonly<Record<string, number>> | undefined, ...keys: readonly string[]): number {
  if (!map) return 0
  for (const key of keys) {
    if (map[key] != null) return map[key]
  }
  return 0
}

/** 卡片自带轮询的原因：卡片不再随侧栏刷新按钮一起被调用，必须自己跟上会话进度。 */
export const POLL_INTERVAL_MS = 10_000
