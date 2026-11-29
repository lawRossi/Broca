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

// Several legacy assertions resolve fixtures with `process.cwd()`. The root
// config sets one project root per vitest project so those assertions keep
// working in the single-CI-run layout; restore the caller's cwd afterwards.
beforeAll(() => {
  previousCwd = process.cwd()
  if (projectRoot) process.chdir(projectRoot)
})
afterAll(() => {
  if (previousCwd) process.chdir(previousCwd)
})

beforeEach(() => {
  fakeHome = mkdtempSync(join(tmpdir(), 'broca-test-home-'))
  process.env.BROCA_TEST_HOME = fakeHome
  if (typeof window !== 'undefined') {
    if (!window.matchMedia) {
      window.matchMedia = (query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      })
    }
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
