/**
 * 扩展的模块级运行时：`activate(ctx)` 注入宿主能力，组件从这读取。
 *
 * 为什么需要它：`AudioInput` 是被 `ChatInput` 通过 registry **直接渲染**的，宿主没有机会
 * 给它传 `platform`（契约只允许 token + 组件）。所以宿主能力只能在激活时注入一次，
 * 测试则用 `configureAudioInput()` 换成假平台 —— 不引入任何全局变量。
 */
import type { PlatformLike } from './adapter.ts'

/** `ctx.notify` 的同形签名（`info` / `warn` / `error` / `success`）。 */
export type AudioInputNotify = (type: 'info' | 'warn' | 'error' | 'success', message: string) => void

export interface AudioInputRuntime {
  readonly platform: PlatformLike | null
  readonly notify: AudioInputNotify
}

const noopNotify: AudioInputNotify = () => {}

const EMPTY: AudioInputRuntime = { platform: null, notify: noopNotify }

let current: AudioInputRuntime = EMPTY

/** 激活时注入宿主能力（幂等：重复激活只是覆盖成同一份）。 */
export function configureAudioInput(runtime: { platform?: PlatformLike | null; notify?: AudioInputNotify }): void {
  current = {
    platform: runtime.platform ?? null,
    notify: runtime.notify ?? noopNotify,
  }
}

/** 组件读取当前宿主能力。 */
export function getAudioInputRuntime(): AudioInputRuntime {
  return current
}

/** 测试用：恢复成「没有宿主」的初始态。 */
export function resetAudioInputRuntime(): void {
  current = EMPTY
}
