# 孤儿 Turn 终态收敛 — Test Baseline

- Baseline 时机：Phase 1 开始前，仅一次。
- Scope rationale：Phase 1 改动 `broca/session/`（新增 turn_recovery.py / 可能改 service.py）、`broca/session_runner/manager.py`（restore_active_sessions）、`broca-web/backend/app/main.py` + 新增 notifier；对应 baseline 选取 session 服务/turn 顺序、runner restore/monitor/stop 语义、web 后端 broadcast 测试。Phase 1 新增的 `test_turn_recovery.py` / `test_orphan_turn_broadcast.py` 此时尚不存在，将在 phase-end L2 中纳入。
- Full suite: ❌ 未运行（不在基线范围；execute-tasks 规则要求 scoped baseline）。

| 项目 | Command | Result |
|---|---|---|
| core | `LITELLM_LOCAL_MODEL_COST_MAP=True venv/bin/python -m pytest broca/tests/session/test_turn_service.py broca/tests/test_turn_end_ordering.py broca/tests/test_runner_restore.py broca/tests/test_runner_monitor.py broca/tests/test_runner_stop_semantics.py -q` | 48 passed in 1.19s |
| web backend | `LITELLM_LOCAL_MODEL_COST_MAP=True PYTHONPATH=/Users/luoweiang/code/Broca:/Users/luoweiang/code/Broca/broca-web/backend venv/bin/python -m pytest broca-web/backend/tests/test_crew_delete_broadcast.py -q` | 3 passed in 1.14s |

- Total (Phase 1 scope): 8 files / 51 tests passed.
- Pre-existing failures (Phase 1 scope): 无（仅有 DeprecationWarning / Pydantic 与 pytest-asyncio 告警噪音）。

## Phase 2 追加基线（前端 features + TUI）

Phase 1 基线未覆盖 Phase 2 的改动区域，于 Phase 2 实施前补充一次（仍是整个计划的唯一基线检查点，只补范围不重复跑旧范围）。

| 项目 | Command | Result |
|---|---|---|
| @broca/features | `pnpm --filter @broca/features test -- turns.test.ts chat.test.ts` | 58 files / 743 passed（注：pnpm 的 `--` 过滤未生效，实际跑完整个 features 包；后续定向测试改用 `pnpm --filter @broca/features exec vitest run --config vitest.config.ts src/stores/turns.test.ts src/stores/chat.test.ts`） |
| TUI | `LITELLM_LOCAL_MODEL_COST_MAP=True venv/bin/python -m pytest broca-tui/tests/test_stores.py -q` | 43 passed / 2 failed |

- Pre-existing failures（Phase 2 范围，与本计划无关，不得当作本计划回归去修）:
  - `broca-tui/tests/test_stores.py::TestChatStore::test_clear_messages` — `RuntimeError: There is no current event loop in thread 'MainThread'`（`chat_store.py::_notify_change` 调用 `asyncio.get_event_loop().call_later`，Python 3.14 同步上下文已无默认 loop）
  - `broca-tui/tests/test_stores.py::TestChatStore::test_increment_turn_steps` — 同因
- 新增 TUI 测试需在 async 测试（pytest-asyncio）或已设置 event loop 的上下文中触发 `_notify_change`，避免重演上述环境告警。
- Full suite: ❌ 未运行。
