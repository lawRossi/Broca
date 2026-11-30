# extensions-plugin-platform-refactor — Phase 5 Test Baseline

Taken once, before Phase 5 implementation (execution resumed at Phase 5, so this is the
one-time checkpoint for the remaining scope; Phases 1–4 already ran their own gates).

## Scope

Phase 5 touches `packages/features/**` (settings panel), `broca-web/frontend/**`
(loader/state/main/settings host), `broca-vscode/src/webview/**` (settings host),
`scripts/frontend/**` (guards + new scripts) — so the baseline is the frontend test
projects covering exactly those roots. `extensions/**` is untouched by Phase 5 and its
projects are excluded.

## Results

| Project | Command | Result |
|---|---|---|
| `features` | `pnpm --filter @broca/features test` | **722 passed** (56 files) |
| `web` | `pnpm --filter frontend test` | **444 passed** (26 files) |
| `vscode` | `pnpm --filter broca-chat test` | **867 passed** (33 files) |
| `guards` | `pnpm exec vitest run --config vitest.config.ts --project guards` | **81 passed** (9 files) |

Total: **2114 passed / 124 files, 0 failed**.

## Pre-existing failures

None. (Phase 1 recorded one known-flaky smoke case, `smoke: default session landing +
session drawer`, which is an e2e (`verify:visual:web`) case, not part of this baseline; it
was re-checked green during Phase 3/4.)

## Full suite

❌ not run — `pnpm test:all` also covers `protocol` / `ui` / `ext-*` projects that Phase 5
does not touch; the four commands above are the mapped scope.
