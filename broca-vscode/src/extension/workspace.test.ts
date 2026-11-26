/**
 * 回归测试：VSCode 版可用工具/技能列表必须使用当前 session 的 workspace，
 * 否则 workspace 下 `.agents/skills` 等会话级 skill 会搜不到（Web 版可以搜到）。
 *
 * 运行：
 *   node --test src/extension/workspace.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { resolveWorkspacePath } from './workspace.ts'

test('优先使用 session 的 workspace（与 Web 版一致）', () => {
  assert.equal(
    resolveWorkspacePath('/repo/session-workspace', '/repo/opened-in-vscode'),
    '/repo/session-workspace'
  )
})

test('session workspace 缺失时回退到 VSCode 打开的文件夹', () => {
  assert.equal(resolveWorkspacePath(undefined, '/repo/opened-in-vscode'), '/repo/opened-in-vscode')
  assert.equal(resolveWorkspacePath('', '/repo/opened-in-vscode'), '/repo/opened-in-vscode')
  assert.equal(resolveWorkspacePath('   ', '/repo/opened-in-vscode'), '/repo/opened-in-vscode')
})

test('两者都缺失时返回 undefined（API 只扫全局 skills/tools）', () => {
  assert.equal(resolveWorkspacePath(undefined, undefined), undefined)
  assert.equal(resolveWorkspacePath('  ', '  '), undefined)
})
