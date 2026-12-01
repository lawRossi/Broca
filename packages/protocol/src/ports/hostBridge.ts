export interface DiffRequest {
  readonly filePath: string
  readonly before?: string
  readonly after?: string
}

export interface UploadRequest {
  readonly name: string
  readonly content: unknown
  readonly path?: string
}

export interface UploadResult {
  readonly path: string
  readonly sha256?: string
  readonly url?: string
  /** Original file size / MIME — media refs carry both. */
  readonly size?: number
  readonly type?: string
  /** Cloud storage key (S3 channel) — build a `cloud` media ref from it. */
  readonly storageKey?: string
  /** Backend local absolute path (no-cloud channel) — build a `local` media ref. */
  readonly localPath?: string
}

/**
 * Host → UI ASR event.
 *
 * `type` carries the `AsrEventPayload` discriminant (`status` / `partial` / `final` /
 * `error`) plus two host lifecycle signals: `voiceInputStopped`（宿主已停止采集）and
 * `voiceInputSupported`（宿主采集能力，见 `supported`）。两侧宿主必须发同一套，
 * 共享 `ChatInput` 只有一份状态机。
 */
export interface AsrBridgeEvent {
  readonly type: string
  readonly text?: string
  readonly error?: string
  readonly supported?: boolean
  readonly state?: 'loading' | 'ready'
}

export interface AsrBridge {
  start(options?: { readonly locale?: string }): Promise<void>
  stop(): Promise<void>
  onEvent(handler: (event: AsrBridgeEvent) => void): () => void
  readonly supported: boolean
}

export interface ThemeBridge {
  get(): Promise<string | null>
  subscribe(handler: (theme: string) => void): () => void
  /**
   * Persist the theme **preference** in the host (VS Code: `broca.theme`).
   *
   * Optional because only hosts whose per-webview storage is volatile need it:
   * the VS Code `getState` snapshot is per-panel and dies on Reload Window, while
   * the browser `localStorage` used by Web already persists on its own.
   */
  set?(theme: string): Promise<void>
}

/** Native capabilities live behind the host, never in shared stores. */
export interface HostBridge {
  openFile(path: string): Promise<void>
  viewDiff(request: DiffRequest): Promise<void>
  selectWorkspace(): Promise<string | null>
  uploadFile(request: UploadRequest): Promise<UploadResult>
  /**
   * Speech input bridge — **optional** since Phase 3.
   *
   * Voice input belongs to the `voice-input` extension (`AudioInput` component token),
   * so a host may have no ASR bridge at all. VS Code still provides one (native audio
   * capture in the extension host); Web's ASR lives in the extension's own client.
   */
  readonly asr?: AsrBridge
  readonly theme: ThemeBridge
}
