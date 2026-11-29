// Auth slice. Credentials live in StoragePort with double-written legacy keys
// (`token`, `user_id`, `username`) so the pre-upgrade Web app can still log in
// after a rollback (C14 pattern).
import { ref } from 'vue'
import type { Ref } from 'vue'
import { authStorageKeys, legacyAuthStorageKeys, ProtocolError } from '@broca/protocol'
import type { AuthResult, LoginForm, UserInfo } from '@broca/protocol'
import { errorText, navigateTo, useCtx } from './context.ts'

// One definition for the whole stack (`@broca/protocol`): the Web transport must
// erase exactly the keys this slice restores, otherwise a 401 cannot log the user out.
const TOKEN_KEY = authStorageKeys.token
const USER_ID_KEY = authStorageKeys.userId
const USERNAME_KEY = authStorageKeys.username
const LEGACY_TOKEN_KEY = legacyAuthStorageKeys.token
const LEGACY_USER_ID_KEY = legacyAuthStorageKeys.userId
const LEGACY_USERNAME_KEY = legacyAuthStorageKeys.username

export interface UserSlice {
  token: Ref<string | null>
  userId: Ref<string | null>
  username: Ref<string | null>
  isLoggedIn: Ref<boolean>
  userInfo: Ref<UserInfo | null>
  login(form: LoginForm): Promise<boolean>
  logout(): Promise<void>
  init(): Promise<void>
  fetchUserInfo(): Promise<UserInfo | null | undefined>
}

export function createUserSlice(): UserSlice {
  const ctx = useCtx()
  const token = ref<string | null>(ctx.storage.get<string>(TOKEN_KEY) ?? ctx.storage.get<string>(LEGACY_TOKEN_KEY))
  const userId = ref<string | null>(ctx.storage.get<string>(USER_ID_KEY) ?? ctx.storage.get<string>(LEGACY_USER_ID_KEY))
  const username = ref<string | null>(
    ctx.storage.get<string>(USERNAME_KEY) ?? ctx.storage.get<string>(LEGACY_USERNAME_KEY),
  )
  const isLoggedIn = ref(Boolean(token.value))
  const userInfo = ref<UserInfo | null>(null)

  function persist(auth: AuthResult): void {
    token.value = auth.token
    userId.value = auth.user_id
    username.value = auth.username
    isLoggedIn.value = true
    ctx.storage.set(TOKEN_KEY, auth.token, { legacyKeys: [LEGACY_TOKEN_KEY] })
    ctx.storage.set(USER_ID_KEY, auth.user_id, { legacyKeys: [LEGACY_USER_ID_KEY] })
    ctx.storage.set(USERNAME_KEY, auth.username, { legacyKeys: [LEGACY_USERNAME_KEY] })
  }

  function clear(): void {
    token.value = null
    userId.value = null
    username.value = null
    userInfo.value = null
    isLoggedIn.value = false
    // Deliberately no `storage.remove` on legacy keys: rollback compatibility (C14).
    ctx.storage.remove(TOKEN_KEY)
    ctx.storage.remove(USER_ID_KEY)
    ctx.storage.remove(USERNAME_KEY)
  }

  async function login(form: LoginForm): Promise<boolean> {
    if (!form.username || !form.password) {
      ctx.feedback.warn('请填写用户名和密码')
      return false
    }
    try {
      persist(await ctx.apiClient.call('login', form))
      userInfo.value = await ctx.apiClient.call('getUserInfo', undefined).catch(() => null)
      ctx.feedback.info('登录成功')
      return true
    } catch (error) {
      ctx.feedback.error(errorText(error, '登录失败'))
      return false
    }
  }

  async function logout(): Promise<void> {
    clear()
    navigateTo('/auth')
    ctx.feedback.info('已登出')
  }

  async function fetchUserInfo(): Promise<UserInfo | null | undefined> {
    if (!userId.value) return undefined
    if (userInfo.value) return userInfo.value
    try {
      userInfo.value = await ctx.apiClient.call('getUserInfo', undefined)
      return userInfo.value
    } catch (error) {
      ctx.feedback.warn(errorText(error, '获取用户信息失败'))
      return undefined
    }
  }

  /**
   * One `init()` step for a stored token.
   *
   * A rejected profile fetch used to be swallowed ("token may be expired") while
   * `isLoggedIn` stayed `true`: the guard then let every navigation through, each
   * view fired its own requests, and every one of them 401'd — a toast storm with
   * no way out. `UNAUTHORIZED` therefore has to drop the credential (and stay
   * quiet: the transport already redirects to `/auth`).
   */
  async function restore(): Promise<void> {
    const saved = ctx.storage.get<string>(TOKEN_KEY) ?? ctx.storage.get<string>(LEGACY_TOKEN_KEY)
    if (!saved) return
    token.value = saved
    userId.value = ctx.storage.get<string>(USER_ID_KEY) ?? ctx.storage.get<string>(LEGACY_USER_ID_KEY)
    username.value = ctx.storage.get<string>(USERNAME_KEY) ?? ctx.storage.get<string>(LEGACY_USERNAME_KEY)
    isLoggedIn.value = true
    try {
      userInfo.value = await ctx.apiClient.call('getUserInfo', undefined)
    } catch (error) {
      if (error instanceof ProtocolError && error.code === 'UNAUTHORIZED') {
        clear()
        return
      }
      ctx.feedback.warn('Failed to fetch user info, token may be expired')
    }
  }

  async function init(): Promise<void> {
    const saved = ctx.storage.get<string>(TOKEN_KEY) ?? ctx.storage.get<string>(LEGACY_TOKEN_KEY)
    if (saved) {
      await restore()
      return
    }
    // No credential in storage: whatever the refs still hold is stale (the Web
    // transport erases storage on 401), so never let it claim a session.
    if (isLoggedIn.value) clear()
    try {
      persist(await ctx.apiClient.call('localLogin', undefined))
      await fetchUserInfo()
    } catch {
      clear()
    }
  }

  return {
    token,
    userId,
    username,
    isLoggedIn,
    userInfo,
    login,
    logout,
    init,
    fetchUserInfo,
  }
}
