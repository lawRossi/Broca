/**
 * Task 3.4 — Web HTTP transport.
 *
 * Axios instance with the interceptors that used to live in `utils/request.ts`:
 * Bearer token, response unwrap, silent mode, 401 → /auth redirect.
 * No REST endpoint literals live here; callers go through `apiClient.call(op)`.
 */
import axios, { type AxiosInstance, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { toast } from '@broca/ui'
import router from '@/router'
import { ProtocolError, restOperations } from '@broca/protocol'
import { AUTH_ROUTE } from './constants'
import { clearAuthStorage, clearSessionExpired, markSessionExpired, readAuthToken } from './authSession'

/** Login paths derived from the single protocol table — no literal in this module. */
const LOCAL_LOGIN_OP = restOperations.localLogin.path
const LOGIN_OP = restOperations.login.path

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Silent mode: no error toast (background polling / local login). */
    silent?: boolean
    /**
     * 原样信封：成功拦截器把**整个** `{code,msg,data}` body（连同 `response.status`）
     * 交回调用方，不解包、不因 `code !== 200` 拒绝。
     *
     * 为什么必须有这个开关：后端信封允许 **HTTP 200 + `code != 200`**，而本实例的默认
     * 行为是 `data.data` 解包 —— 于是"业务失败"在扩展看来会变成"成功但没有数据"。
     * 只有 `HttpPort`（`platform/httpPort.ts`）用它：拿到整信封后交给
     * `readHttpWireResult` 统一判定，toast 也由端口按 `silent` 决定。
     */
    envelope?: boolean
  }
}

function extractErrorMsg(data: unknown): string {
  if (!data) return ''
  if (typeof data === 'string') return data
  const record = data as { detail?: string; msg?: string; message?: string }
  return record.detail || record.msg || record.message || ''
}

function isSilent(config: InternalAxiosRequestConfig | undefined): boolean {
  return Boolean((config as { silent?: boolean } | undefined)?.silent)
}

/** `HttpPort` 请求：交回整个信封，由端口统一判定（见 `envelope` 的模块声明）。 */
function isEnvelope(config: InternalAxiosRequestConfig | undefined): boolean {
  return Boolean((config as { envelope?: boolean } | undefined)?.envelope)
}

function isLocalLogin(config: InternalAxiosRequestConfig | undefined): boolean {
  return Boolean(config?.url?.includes(LOCAL_LOGIN_OP))
}

/** Credential submission: a 401 here means "wrong password", not "session gone". */
function isCredentialSubmit(config: InternalAxiosRequestConfig | undefined): boolean {
  return isLocalLogin(config) || Boolean(config?.url?.includes(LOGIN_OP))
}

/**
 * Send the user to `/auth` at most once per burst. In-flight 401s arrive in
 * parallel — several pushes would cancel each other's navigation, so latch until
 * the redirect settles.
 */
let redirecting = false

function redirectToAuth(): void {
  if (redirecting) return
  const current = (router as { currentRoute?: { value?: { path?: string } } }).currentRoute?.value?.path
  if (current === AUTH_ROUTE) return
  redirecting = true
  void router.push(AUTH_ROUTE).finally(() => {
    redirecting = false
  })
}

export const http: AxiosInstance = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
})

http.interceptors.request.use(
  (config) => {
    if (config.url?.includes(LOCAL_LOGIN_OP)) (config as { silent?: boolean }).silent = true
    const token = readAuthToken()
    if (token) {
      config.headers = config.headers || {}
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error),
)

http.interceptors.response.use(
  (response: AxiosResponse) => {
    const { data, config } = response
    const silent = isSilent(config)
    if (isEnvelope(config)) {
      // A real HTTP answer proves the session again (same side effect as the unwrap
      // path below). No toast and no rejection here: the whole envelope goes back to
      // `HttpPort`, which owns both decisions (`readHttpWireResult` + `silent`).
      clearSessionExpired()
      return response
    }
    if (data?.code === 200) {
      // A real answer means whatever session we carry is valid again.
      clearSessionExpired()
      return data.data
    }
    const errMsg = data?.msg || '请求失败'
    if (!silent && !isLocalLogin(config)) toast.error(errMsg)
    return Promise.reject(new Error(errMsg))
  },
  (error) => {
    const config = error.config as InternalAxiosRequestConfig | undefined
    const silent = isSilent(config)
    if (error.response) {
      const { status, data } = error.response
      const detail = extractErrorMsg(data)
      switch (status) {
        case 401:
          if (isCredentialSubmit(config)) {
            // Wrong username/password: the rest of the shell stays logged in as-is.
            return Promise.reject(new ProtocolError('UNAUTHORIZED', detail || '用户名或密码错误'))
          }
          // Erase exactly what `userSlice` restores (canonical + legacy keys),
          // quiet the failure burst, then leave the current screen. The burst is
          // ~6 parallel requests: exactly one of them may speak to the user.
          clearAuthStorage()
          if (markSessionExpired() && !silent) toast.warning('登录已过期，请重新登录')
          redirectToAuth()
          return Promise.reject(new ProtocolError('UNAUTHORIZED', detail || '登录已过期'))
        case 403:
          if (!silent && !isLocalLogin(config)) toast.error(detail || '拒绝访问')
          break
        case 404:
          if (!silent) toast.error(detail || '请求地址不存在')
          break
        case 500:
          if (!silent) toast.error(detail || '服务器内部错误，请稍后重试')
          break
        default:
          if (!silent && !isLocalLogin(config)) toast.error(detail || data?.msg || '网络连接失败')
      }
    } else if (error.request) {
      if (!silent && !isLocalLogin(config)) toast.error('网络连接失败，请检查网络设置')
    }
    return Promise.reject(error)
  },
)

export default http
