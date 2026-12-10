/**
 * Task 1.3 — the VS Code webview's shared extension runtime.
 *
 * Same symbol and same shape as the Web host, even though the webview has no runtime
 * loader today: built-in extensions are assembled statically, but
 * `createExtensionHost.activate()` still asserts that the shared Vue instance is the one
 * the host uses. Without the binding that assertion would always fail here (or, worse,
 * be silently skipped).
 *
 * All semantics live in `@broca/features`'s `extensions/globals.ts`; this file only
 * binds them to `window`. Do not re-implement anything here — a second copy is exactly
 * how the two hosts drifted apart before.
 *
 * 死代码清理（本次）：本文件曾导出 `ensureSharedGlobals` / `hasSharedGlobals` /
 * `completeSharedRuntime` / `sharedRuntimeIsComplete` 四个函数，全部零引用 —— 它们服务的是
 * 「运行时加载扩展 bundle」这条路径，而 webview 侧**没有**这个 loader（见下方说明）。
 * 连带删掉了 `completeSharedRuntime()` 里的三个动态 `import('@broca/ui' / '@broca/features'
 * / '@broca/protocol')`：它们永远不会执行，却会让打包产出三个永不 fetch 的 chunk。
 * 等真的加了 runtime loader，再从 `@broca/features` 重新接线（语义都在那边，不要复制）。
 */
import { bindSharedGlobals as bindToTarget, type SharedRuntime } from '@broca/features'

declare global {
  interface Window {
    __brocaExtensionGlobals?: SharedRuntime
  }
}

/** Publish the shared runtime; the first binding wins (idempotent). */
export function bindSharedGlobals(globals: SharedRuntime): SharedRuntime {
  return bindToTarget(window, globals)
}
