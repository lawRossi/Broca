/**
 * 激活逻辑：把消息统计卡片挂到聊天页右侧栏的 `right` 槽。
 *
 * 迁移背景（本次抽取）：卡片原本内建在 `packages/features` 的 `ChatInfoSidebar.vue` 里
 * （「Message Statistics」面板）。产品功能进 `extensions/` 的唯一理由见
 * `docs/frontend-extension-development.md` §1 的判断口诀 —— 进了 `packages/features`
 * 就再也不能被关掉，而「关掉即消失」正是扩展平台存在的意义（G2）。因此：
 *
 * - 卡片本体（模板 + 样式 + 取数/轮询）只在本扩展里，核心侧只剩一个渲染位；
 * - 扩展被停用 → 卡片从侧栏消失，核心其它面板（Session Info / Runner Status）不受影响。
 *
 * 宿主与扩展的唯一输入通道是**槽的 scope**（`ExtensionSlot` 用 `v-bind` 摊成 props），
 * 所以 `sessionId` / `runnerAlive` / `refreshTick` 三个值都由 `ChatInfoSidebar` 传入，
 * 卡片自己**不读**任何 store —— 停用扩展时不会留下「半个 store 依赖」。
 */
import type { ExtensionContext } from '@broca/features'
import MessageStatsCard from './MessageStatsCard.vue'

export function activate(ctx: ExtensionContext): void {
  ctx.contributions.slot('right', MessageStatsCard, { id: 'message-stats-card' })
}
