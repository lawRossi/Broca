/**
 * 路由契约回归（Review R3.1）。
 *
 * 覆盖 Phase 4 复审里「`/sessions` 与前进/后退不空白」这一条当时无任何测试的 AC：
 * `/` 与 `/sessions`（含旧书签/历史记录）都落到 `/chat`，落点由 Chat 视图决定
 * （上次会话 → 第一个会话 → 提示创建），抽屉式会话入口依赖 `/chat/:session_id` 与
 * 四个列表页路由真实存在。
 */
import { describe, expect, it } from 'vitest'
import router from '@/router'

describe('Web 路由契约（R3.1）', () => {
  it('/sessions 与根路径都重定向到 /chat（落点由 Chat 视图决定）', () => {
    const redirects = router
      .getRoutes()
      .filter((record) => record.redirect !== undefined)
      .map((record) => [record.path, record.redirect] as const)
    expect(redirects).toContainEqual(['/', '/chat'])
    expect(redirects).toContainEqual(['/sessions', '/chat'])
  })

  it('不存在独立的 Sessions 页面组件（I02/I03：抽屉化）', () => {
    const names = router.getRoutes().map((record) => record.name)
    expect(names).not.toContain('Sessions')
  })

  it('chat / 带 session_id / 四个列表页 / 设置 / 登录路由齐备', () => {
    for (const path of ['/chat', '/chat/s-1', '/tasks', '/jobs', '/files', '/crews', '/settings', '/auth']) {
      expect(router.resolve(path).matched.length, `${path} 未匹配到路由`).toBeGreaterThan(0)
    }
  })

  it('Chat 页面接受 session_id 参数（前进/后退可复原会话）', () => {
    expect(router.resolve('/chat/s-9').params.session_id).toBe('s-9')
  })

  it('会话抽屉仍可通过 drawer 查询参数打开（/chat/<id>?drawer=sessions）', () => {
    const resolved = router.resolve('/chat/s-9?drawer=sessions')
    expect(resolved.params.session_id).toBe('s-9')
    expect(resolved.query.drawer).toBe('sessions')
  })
})
