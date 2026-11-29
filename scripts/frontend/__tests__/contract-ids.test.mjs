/**
 * Task 5.1: one explicit, addressable regression case per contract ID C01–C14.
 *
 * The behaviour itself lives in the closest owning project (protocol logic,
 * shared features, or the platform adapter); this index makes the mapping
 * machine-checkable so the CI count can never silently lose a contract.
 *
 * 收尾清理：删掉了原先「与 plans/*.md 表格逐行比对」的用例——它把测试绑在迁移
 * 计划文档上（文档一归档就红），而契约索引本身不需要文档才能成立。
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = (relative) => readFileSync(join(ROOT, relative), 'utf8')

/** Contract ID -> owning regression test and the symbol/behavior it must contain. */
const EVIDENCE = [
  ['C01', 'iOS 输入框 16px 防缩放', 'packages/features/src/components/input/chatInput.test.ts', '16px'],
  ['C02', 'turn 卡片非阻塞/终态交互', 'packages/protocol/src/logic/c02-turn-interaction.test.ts', 'canUpdateTurnRunningStatus'],
  ['C03', 'Agent 状态合并', 'packages/protocol/src/logic/agentStatus.test.ts', 'mergeAgentStatuses'],
  ['C04', 'request_resolved 关闭权限弹窗', 'packages/features/src/stores/c04-request-resolved.test.ts', 'request_resolved'],
  ['C05', '媒体引用物化', 'packages/features/src/components/message/mediaUrl.test.ts', 'resolveMediaUrl'],
  ['C06', '页面刷新恢复', 'broca-web/frontend/src/platform/__tests__/pageRefresh.test.ts', 'createLeaveTracker'],
  ['C07', '上传 sha256/S3', 'broca-web/frontend/src/platform/__tests__/upload.test.ts', 'uploadFile'],
  ['C08', 'workspace 路径处理', 'broca-vscode/src/extension/workspace.test.ts', 'resolveWorkspacePath'],
  ['C09', '撤销后历史合并', 'packages/protocol/src/logic/historyMerge.test.ts', 'applyHistoryReload'],
  ['C10', 'LLM 配置序列化', 'packages/protocol/src/logic/llmWireConfig.test.ts', 'buildLLMWireConfig'],
  ['C11', '多选交互', 'packages/protocol/src/logic/multiSelect.test.ts', 'toggleValue'],
  ['C12', 'turn 终态守卫', 'packages/protocol/src/logic/turnStatus.test.ts', 'canUpdateTurnRunningStatus'],
  ['C13', '用户消息去重', 'packages/protocol/src/logic/turnUserMessages.test.ts', 'extractUserMessageText'],
  ['C14', '持久化偏好保留', 'packages/features/src/stores/c14-preferences.test.ts', 'double-writes'],
]

describe('C01–C14 contract index (Task 5.1)', () => {
  it.each(EVIDENCE)('%s %s', (id, _title, file, marker) => {
    expect(existsSync(join(ROOT, file)), `${id}: ${file} missing`).toBe(true)
    const source = read(file)
    expect(source, `${id}: behavioural marker ${marker}`).toContain(marker)
    const cases = (source.match(/(?:\b(?:it|test)\s*\()/g) ?? []).length
    expect(cases, `${id}: at least one runnable regression case`).toBeGreaterThan(0)
  })
})
