/**
 * Shared test setup / isolation boundary for every vitest project (Task 5.1).
 *
 * Per .broca/AGENTS.md tests must not touch the developer's real home or a
 * real listening port. The individual tests inject fakes; this file makes the
 * jsdom environment deterministic and exposes a single fake-home helper so no
 * test needs a literal `~/.broca/` path.
 *
 * `verify:arch` statically enforces the same rule on all `*.test.*` sources.
 */
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let fakeHome
let previousCwd
const projectRoot = process.env.BROCA_TEST_PROJECT_ROOT

/**
 * Deterministic media queries.
 *
 * jsdom 的 `matchMedia` 对**任何**查询都返回 `matches: false`，于是设备能力类判定
 * （hover / pointer）在测试里永远落到"触摸设备"分支：`isRealHover()` 恒为 false，
 * 所有 hover 状态断言会莫名其妙地变红。这里固定成"桌面 + 鼠标"（主指针有 hover），
 * 需要模拟触摸的用例自己 `vi.stubGlobal('matchMedia', …)` 覆盖即可。
 */
const HOVER_CAPABILITY_QUERIES = {
  '(hover: hover)': true,
  '(any-hover: hover)': true,
  '(hover: none)': false,
  '(any-hover: none)': false,
  '(pointer: fine)': true,
  '(pointer: coarse)': false,
  '(any-pointer: fine)': true,
  '(any-pointer: coarse)': false,
}

function installMatchMedia() {
  if (typeof window === 'undefined') return
  const fallback = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })
  const original = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : fallback
  window.matchMedia = (query) => {
    const normalized = String(query).replace(/\s+/g, ' ').trim().toLowerCase()
    if (normalized in HOVER_CAPABILITY_QUERIES) {
      return { ...fallback(query), matches: HOVER_CAPABILITY_QUERIES[normalized] }
    }
    return original(query)
  }
}

// Several legacy assertions resolve fixtures with `process.cwd()`. The root
// config sets one project root per vitest project so those assertions keep
// working in the single-CI-run layout; restore the caller's cwd afterwards.
beforeAll(() => {
  previousCwd = process.cwd()
  if (projectRoot) process.chdir(projectRoot)
  installMatchMedia()
})
afterAll(() => {
  if (previousCwd) process.chdir(previousCwd)
})

beforeEach(() => {
  fakeHome = mkdtempSync(join(tmpdir(), 'broca-test-home-'))
  process.env.BROCA_TEST_HOME = fakeHome
  if (typeof window !== 'undefined') {
    if (!window.matchMedia) installMatchMedia()
    for (const name of ['ResizeObserver', 'IntersectionObserver']) {
      if (!globalThis[name]) {
        globalThis[name] = class {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
      }
    }
  }
})

afterEach(() => {
  if (fakeHome) rmSync(fakeHome, { recursive: true, force: true })
  delete process.env.BROCA_TEST_HOME
})
