# extensions-plugin-platform-refactor — Test Baseline

- **Command**: `pnpm vitest run --config vitest.config.ts --project ui --project features --project web --project vscode --reporter=dot`
- **Result**: **132 test files passed (132) / 2181 tests passed (2181)** — exit 0
- **Date**: captured before Phase 1 implementation
- **Pre-existing failures (NOT caused by this plan)**: none
- **Scope rationale**: the plan touches `packages/ui`（registry/tokens）、`packages/features`（extensions 内核 + ChatWorkspace + useChatShell + plugin）、`broca-web/frontend`（App.vue / main.ts / 后续 views）、`broca-vscode`（webview App.vue / main.ts）。这四个 vitest project 正好覆盖全部受影响源码；`packages/protocol` 与 `guards` 在 Phase 2/3 才会被触碰，届时按 L2/L3 单独补测。
- **Full suite**: ❌ not run（除上述 4 个 project 外的 `protocol` / `guards` 未纳入基线；需要时按 change→test mapping 单独跑）

## 后续阶段复用的对齐基线

| 指标 | 基线值 |
|---|---|
| ui project 测试数 | 见各相报告（phase-end 只跑受影响文件） |
| features project 测试数 | 同上 |
| 全量 4-project 合计 | 132 files / 2181 tests, 0 failed |

## 备注

- 首次尝试使用 `--reporter=summary` 导致 vitest 启动错误（vitest 4 无该 reporter），已改为 `--reporter=dot`，非代码问题。

---

## 附录 A：后端 Python 基线（进入 Phase 2 前补测，一次性）

Phase 1 只触碰前端（`packages/*` + `broca-web/frontend` + `broca-vscode`），后端 `broca-web/backend` 从未纳入基线。进入 Phase 2（后端扩展宿主）前补录一次：

- **命令**: `cd broca-web/backend && poetry run pytest -q`（**不带路径参数** —— `app/tests/` 只有一个空 `__init__.py`，带路径会漏收集）
- **结果**: **39 passed / 0 failed**（5.31s，含 21 个来自 pytest-asyncio / pydantic 的既有 DeprecationWarning）
- **既有测试文件**: `test_auth_whitelist.py`、`test_crew_delete_broadcast.py`、`test_files_edit.py`、`test_files_preview.py`、`test_files_raw.py`、`test_files_upload.py`、`test_session_list_workspace_filter.py`、`test_session_messages_total.py`
- **既有失败**: 无

- **命令**: `cd broca-web/backend && poetry run ruff check app`
- **结果**: **53 errors（全部为既有，本方案开始前就存在）** — 因此 Task 2.1/2.2 的 AC 用的是「**无新增**告警」而非「全绿」
- **主要类别**: `E501` / `D205` / `D209` / `D413` / `I001`（import 排序）/ `S104` / `S105` / `S110` / `UP006` / `UP035` / `F401`（`app/main.py` 未用的 `os`、`app/api/asr.py` 未用的 `asyncio`）/ `B904` / `B018` / `N806` / `RUF019`
- **比对方式**: 基线清单保存在 `/tmp/ruff-baseline.txt`（53 行 `app/<file>:<line>:<col>: <code>`）；阶段末用同一命令重跑并 `diff`，只允许「消失」不允许「新增」
- **Full suite**: 后端无「全量」概念差异 —— 该 39 条即后端全量
