/**
 * payload 归一化：把任意值（含 Vue reactive Proxy）变成「纯 plain object」。
 *
 * 存在的理由（一条真实的线上故障）：设置页的 LLM 面板把 `buildLLMWireConfig()`
 * 的浅拷贝结果直接 emit/上送，payload 的下挂对象仍是 Vue 的 reactive **Proxy**。
 * 两端对 payload 的序列化方式不同，于是同一个保存动作在两端命运不同：
 *
 *   - Web：`apiClient` 走 axios → `JSON.stringify` 对 Proxy **透明**（get 陷阱正常
 *     触发）→ 保存成功；
 *   - VS Code：webview → 宿主只能 `postMessage`（**structured clone** 算法），而
 *     Proxy exotic object 不在可克隆类型里 → `DataCloneError: #<Object> could not
 *     be cloned.` → 请求根本没发出，用户看到「保存配置失败」。
 *
 * 所以凡是要越过 IPC / 网络边界的 payload，都必须先经本函数转成 plain 值。
 * 口径与 `JSON.stringify` 完全一致（因此与 Web 端实际发出的字节相同）：
 * `undefined` / 函数 / Symbol 键会被丢弃 —— 后端把「缺键」视为「未设置」，
 * 与三个历史面板手写的 `JSON.parse(JSON.stringify(x))` 行为一致。
 */
export function toWirePayload<T>(value: T): T {
  if (value === undefined) return value
  return JSON.parse(JSON.stringify(value)) as T
}
