/**
 * 跨语言守卫：后端能发出的 crew 事件名，前端必须认识。
 *
 * `data.crew_event` 是一串裸字符串，跨 Python / TypeScript 两边没有编译器能校验。
 * 后端加一个事件名而前端不认识时，前端只会走「未知事件 → 按 patch 处理」，行为
 * 静默退化（删除事件就是这么丢的：行永远删不掉）。所以这里直接扫 Python 源码。
 *
 * 后端事件名的两个来源：
 *   1. `crew_service.py` 里 `_emit_crew_event("aborted" | "deleted", …)` 的字面量；
 *   2. `broca/session_runner/models.py` 的 `IPCMessageType.EVT_CREW_*`，在
 *      `handle_crew_event()` 里经 `value.replace("evt_crew_", "")` 推导
 *      （start / progress / complete / error）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { crewEventNames } from './events.ts'

const REPO_ROOT = new URL('../../../../', import.meta.url)
const CREW_SERVICE = 'broca-web/backend/app/services/crew_service.py'
const IPC_MODELS = 'broca/session_runner/models.py'

function readRepoFile(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, REPO_ROOT)), 'utf8')
}

function literalEmitNames(source: string): string[] {
  return [...source.matchAll(/_emit_crew_event\(\s*"([a-z_]+)"/g)].map((match) => match[1] as string)
}

function enumDerivedNames(source: string): string[] {
  return [...source.matchAll(/EVT_CREW_[A-Z]+\s*=\s*"evt_crew_([a-z_]+)"/g)].map((match) => match[1] as string)
}

/** `delete_execution` 的函数体（到下一个同级 `async def` / `@staticmethod` 为止）。 */
function deleteExecutionBody(source: string): string {
  const start = source.indexOf('async def delete_execution')
  expect(start, 'delete_execution() not found in crew_service.py').toBeGreaterThanOrEqual(0)
  const rest = source.slice(start + 1)
  const nextDef = rest.search(/\n {0,4}(async def |def |@staticmethod|# =)/)
  return nextDef === -1 ? rest : rest.slice(0, nextDef)
}

describe('crewEventNames — 与 Python 后端对齐', () => {
  const known: readonly string[] = Object.values(crewEventNames)

  it('recognises every literal event name the backend emits', () => {
    const emitted = literalEmitNames(readRepoFile(CREW_SERVICE))
    expect(emitted.length).toBeGreaterThan(0)
    for (const name of emitted) {
      expect(known, `backend emits "${name}" but crewEventNames does not know it`).toContain(name)
    }
  })

  it('recognises every IPCMessageType.EVT_CREW_* value after prefix stripping', () => {
    const derived = enumDerivedNames(readRepoFile(IPC_MODELS))
    // start / progress / complete / error
    expect(derived.length).toBeGreaterThanOrEqual(4)
    for (const name of derived) {
      expect(known, `IPC enum derives "${name}" but crewEventNames does not know it`).toContain(name)
    }
  })

  it('covers every known event name from a real backend source (no front-end-only names)', () => {
    const backend = new Set([
      ...literalEmitNames(readRepoFile(CREW_SERVICE)),
      ...enumDerivedNames(readRepoFile(IPC_MODELS)),
    ])
    for (const name of known) {
      expect(backend, `"${name}" is declared here but never emitted by the backend`).toContain(name)
    }
  })

  it('delete_execution broadcasts `deleted` (regression: multi-client zombie rows)', () => {
    const body = deleteExecutionBody(readRepoFile(CREW_SERVICE))
    // 没有这条广播时，Web 多标签 / VS Code 面板会留下一条点进去就 404 的僵尸行。
    expect(body).toMatch(/_emit_crew_event\(\s*"deleted"/)
  })

  it('delete_execution snapshots the row before deleting (detached ORM safety)', () => {
    const body = deleteExecutionBody(readRepoFile(CREW_SERVICE))
    const snapshotAt = body.indexOf('_execution_to_dict')
    const deleteAt = body.indexOf('session.delete(')
    expect(snapshotAt, 'delete_execution must serialise the record').toBeGreaterThanOrEqual(0)
    expect(deleteAt, 'delete_execution must delete the record').toBeGreaterThanOrEqual(0)
    // 顺序很重要：删完再序列化会碰到 detached 实例。
    expect(snapshotAt).toBeLessThan(deleteAt)
  })
})
