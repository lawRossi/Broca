/**
 * `@broca/ext-voice-input` — activation.
 *
 * 两件事，顺序固定：
 * 1. 把宿主能力注入模块级运行时（组件是「被 registry 直接渲染」的，宿主没机会给它传
 *    `platform`，所以只能在激活时注入一次）；
 * 2. 注册 `AudioInput` 组件 token —— 这就是全部：`ChatInput` 拿到实现就渲染麦克风，
 *    没有实现就渲染 `voice-hidden`（停用扩展 = 麦克风消失，不需要核心留开关）。
 */
import type { ExtensionContext } from '@broca/features'
import AudioInput from './AudioInput.vue'
import { configureAudioInput } from './runtime.ts'

export function activate(ctx: ExtensionContext): void {
  configureAudioInput({ platform: ctx.platform, notify: ctx.notify })
  ctx.contributions.component('AudioInput', AudioInput)
}
