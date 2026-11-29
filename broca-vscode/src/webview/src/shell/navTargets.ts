/**
 * R3.2 — screen reachability helpers for the shell.
 *
 * History: the shell used to render a top nav bar (`Tasks / Jobs / Settings`)
 * that occupied a whole row above the chat header. It was removed because the
 * same screens are already reachable from inside the panel:
 *   - `tasks`  ← 右侧 Session Info 的「Agent Task」行（`ChatInfoSidebar` emit `navigate`）
 *   - `jobs`   ← 右侧 Session Info 的「后台Job」行
 *   - `settings` ← 聊天头部 Broca Logo 右侧的 ⚙ 按钮
 * so `goToShellScreen()` stays as the single navigation helper used by those
 * entries, and `SHELL_DETAIL_SCREENS` documents the list/detail pairs (the last
 * regression here was the detail screens having no reachable list page).
 *
 * `params` 是给「按当前会话筛选」用的：Web 端 `views/Chat.vue` 点同一行时是
 * `router.push({ path: '/tasks', query: { session_id } })`，这里必须等价地带上
 * `session_id`，否则同一个共享屏幕在 VS Code 打开的是「全部会话」的任务列表
 * （回归：侧栏进来不按当前会话筛选）。
 *
 * Pure data + functions (no `.vue`), so it stays testable in the `vscode`
 * project, which has no Vue plugin.
 */
import type { NavigationPort, NavigationRef } from '@broca/features'
import type { WebviewScreen } from '../platform/navigation'

/** Screens that render a detail panel instead of a list (`ScreenName` pairs). */
export const SHELL_DETAIL_SCREENS = {
  taskDetail: 'tasks',
  jobDetail: 'jobs',
} as const

/** Navigate through a port if one is present; returns whether it was used. */
export function goToShellScreen(
  port: NavigationPort | null | undefined,
  screen: WebviewScreen,
  params?: NavigationRef['params'],
): boolean {
  if (!port) return false
  const hasParams = params && Object.values(params).some((value) => value !== undefined && value !== '')
  port.navigate(hasParams ? { screen, params } : { screen })
  return true
}
