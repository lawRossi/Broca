/**
 * 输入框（ChatInput）对外暴露的宿主桥类型。
 *
 * 这些类型原先直接 `export` 在 `ChatInput.vue` 的 `<script setup>` 里，
 * `vue-tsc` 能解析但纯 `tsc`（VS Code webview 的 `tsconfig.webview.json`）解析失败
 * （`has no exported member 'AsrAdapter'`）。抽到独立 `.ts` 模块后两种编译器都能静态解析。
 */

export interface UploadedFileData {
  readonly name: string
  readonly url?: string
  readonly path: string
  readonly size?: number
  readonly type?: string
  /** Cloud storage key (S3 直传通道) — required to build a `cloud` media ref. */
  readonly storage_key?: string
  /** Backend local absolute path — required to build a `local` media ref. */
  readonly local_path?: string
  /** Content SHA-256 (hex) — media-ref cache key on the backend. */
  readonly sha256?: string
  readonly upload_time?: string
}

/** Platform-injected attachment bridge (C05/C07: S3+sha256 or local persistence). */
export interface AttachmentAdapter {
  upload(file: File): Promise<UploadedFileData>
}

/**
 * One ASR event, normalised across hosts.
 *
 * Both hosts forward the **payload** of the protocol `AsrEventPayload`
 * (`partial` / `final` / `error` / `status`) — never the envelope name — plus two
 * host-driven lifecycle signals (`voiceInputStopped` / `voiceInputSupported`).
 * `main` 分支的 Web/VS Code `ChatInput` 用的是同一套 type 判定，这里保持一致。
 */
export interface AsrAdapterEvent {
  readonly type: string
  readonly text?: string
  /** 识别/采集错误文案（`error` 事件），或 `voiceInputSupported` 的失败原因。 */
  readonly error?: string
  /** `voiceInputSupported`：宿主侧音频采集能力。 */
  readonly supported?: boolean
  /** `status`：ASR 模型加载状态。 */
  readonly state?: 'loading' | 'ready'
}

/** Platform-injected ASR bridge (nativeAudio capability); mirrors protocol AsrBridge. */
export interface AsrAdapter {
  readonly supported: boolean
  start(options?: { locale?: string }): Promise<void>
  stop(): Promise<void>
  onEvent(handler: (event: AsrAdapterEvent) => void): () => void
}
