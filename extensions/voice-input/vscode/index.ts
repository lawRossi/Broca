/**
 * `@broca/ext-voice-input/vscode` —— voice-input 扩展的 **VS Code 宿主侧**入口。
 *
 * 与 `tui/extension.py`（TUI 宿主实现）、`src/frontend/`（Web / webview 共享前端）并列：
 * VS Code webview 因 CSP 不能 `getUserMedia`，录音与 ASR 客户端都在扩展宿主（Node）里，
 * 也就是本目录。`broca-vscode/src/extension/chatWebView.ts` 从这里导入，不再自带一份实现。
 *
 * 只导出 Node 侧符号（child_process / ws），**不引入 Vue 前端**——扩展宿主的 esbuild 会
 * 沿着这里的 import 打包，碰到 `src/frontend` 会把 Vue 拖进扩展宿主产物。
 */
export { AudioCapture, audioCapture } from './audioCapture.ts'
export type { AudioCaptureOptions } from './audioCapture.ts'
export { asrClient } from './asrClient.ts'
export type { AsrEvent } from './asrClient.ts'
