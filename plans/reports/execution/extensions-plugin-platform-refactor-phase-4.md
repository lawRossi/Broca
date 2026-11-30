# extensions-plugin-platform-refactor — Phase 4: 后端路由迁移 — Execution Report

## Overview

| Item | Content |
|------|---------|
| Plan File | `plans/extensions-plugin-platform-refactor-plan.md`（Phase 4 = 行 764–870） |
| Phase | Phase 4: 后端路由迁移（两个扩展的后端部分） |
| Status | ✅ Pass |

## Plan Anchor Confirmation

- [x] 执行前重读计划 Phase 4 全段（目标、3 条阶段 AC、并行执行图、Task 4.1/4.2 的 steps/产出/AC）
- [x] 逐条确认 Task 4.1 / 4.2 的 AC（4.1 五条、4.2 四条）
- [x] 确认依赖已满足：Task 2.1（`ExtensionHost` + `manifest.backend.{entry,prefix}` + `app/api/__init__.py` 装配）、Task 3.1（`extensions/<id>/` 骨架）均已完成
- [x] 并行执行图 = `4.1 ─┐├→`：两任务文件集不重叠 → 4.1 由编排者本地执行，4.2 委派给 `assistant`（结果已回收并逐项复核）

## Task Completion

| Task | Status | Plan ACs | Actual Result | Deviation |
|:----:|:------:|----------|---------------|-----------|
| Task 4.1: file-preview 后端路由迁移 | ✅ | ① 装配后 `/api/files/preview` 200 且 `data.preview` 为文件内容；② 不装配时 404 且核心 `/api/files` 仍 200；③ base64 / 超大文件行为不变；④ `grep "def preview_file\|def get_file_info\|def edit_file" app/api/files.py` 无输出；⑤ 扩展侧测试真的被收集 | ① `test_text_preview_returns_content_and_mime` ✅；② `test_route_absent_when_extension_disabled` ✅；③ 原 12 条用例（preview 6 + edit 6）逐字保留全绿，仅把 `_PREVIEW_MAX_SIZE` 的 patch 目标改成扩展模块；④ grep 无输出（exit 1），且核心文件里连注释都没留函数名；⑤ `pnpm test:backend` 汇总同时打印 `core: broca-web/backend/tests` 与 `extension: file-preview/backend/tests`，把 `tests/` 临时改名后该套件从汇总里消失（2 个套件） | 见 §Deviations 1–4 |
| Task 4.2: message-search 后端路由迁移 | ✅ | ① 装配后 search 200（`messages/total/skip/limit`）、filters 返回 `tool_names`；② 不装配时两个 search 404 而 `/messages`、`/turns` 仍 200；③ `limit=500` 截到 200；④ `grep "def search_session_messages\|def get_search_filters" app/api/session.py` 无输出 | ① `test_search_returns_matching_messages` / `test_filters_returns_tool_names` ✅；② `test_search_route_lives_in_extension` ✅ + `test_core_messages_route_not_shadowed_by_extension_route` ✅；③ `test_limit_is_capped_at_200` ✅；④ grep 无输出（exit 1） | 见 §Deviations 5 |

## 阶段验收标准逐条对照

| # | 阶段 AC | 结果 | 证据 |
|:-:|---------|------|------|
| 1 | `app/api/files.py` 不再含 `preview_file`/`get_file_info`/`edit_file`；`app/api/session.py` 不再含 `search_session_messages`/`get_search_filters` | ✅ | 两条 `grep -n …` 均 exit 1（无输出）。另用 `git show HEAD:…` 对比 ruff：两文件的告警数与种类与 HEAD 完全一致（files.py 3 条 D413/D401/I001、session.py 1 条 I001，全部为既有问题） |
| 2 | 启用态：4 个 GET + 1 个 PUT 端点全部非 404；停用并重启后全部 404，而共享端点仍 200 | ✅ | 真机 9001 演练（见 §Live drill）：启用态 `files/preview` 200、`files/info` 200、`PUT files/edit` 200、两个 `messages/search` 命中扩展端点（端点级 404「Session not found」＝ 路由存在）；`PUT /api/extensions/{file-preview,message-search}` 关掉 + 重启后这 5 条全部变成**路由级** `404 {"detail":"Not Found"}`，而 `files?path=/`、`files/home`、`files/complete` 仍 200、`files/raw` 仍是自己的 403 |
| 3 | 扩展停用后 `/files/raw`、`/files/upload`、`/files/complete`、`/files`、`/files/home` 仍在核心 | ✅ | 新增 `broca-web/backend/tests/test_files_core_endpoints.py`（2 例）在 `ExtensionHost(root=空tmp)` 加载 0 个扩展时断言 5 条共享路由都在 `app.routes` 里、3 条迁移路由不在，并功能验证列表 / home / 补全仍可用；既有 `test_files_raw.py` / `test_files_upload.py` 全绿 |

## Test Evidence

| Item | Content |
|------|---------|
| Baseline file | `plans/reports/execution/extensions-plugin-platform-refactor-test-baseline.md`（阶段前记录）；本阶段直接引用 Phase 4 开始时的实测：`cd broca-web/backend && poetry run pytest -q` → **52 passed** |
| Baseline command | `cd broca-web/backend && poetry run pytest -q` |
| Baseline result | 52 passed（7.71s） |
| Phase-end command | `pnpm test:backend`（= `node scripts/backend/run-pytest.mjs`，即新的 `verify:test` 后半段） |
| Phase-end result | **3 个套件 / 0 失败**：`core: broca-web/backend/tests → 42 passed`、`extension: file-preview/backend/tests → 14 passed`、`extension: message-search/backend/tests → 5 passed`（合计 **61 passed**） |
| Scope level | L2（改动 = 2 个 `app/api` 文件 + 2 个扩展后端目录 + 1 个 guards 用例）→ guards 那条单独 L1 跑 |
| Scope rationale | 后端改动 → 后端套件（core + 两个扩展）；改到 `scripts/frontend/__tests__/verify-arch.test.mjs`（断言 `verify:test` 组成）→ 只跑该 guards 文件。前端 `src/**` 未改动，故未跑 vitest 全量 |
| Guards L1 | `pnpm exec vitest run --config vitest.config.ts --project guards scripts/frontend/__tests__/verify-arch.test.mjs` → **20 passed** |
| Delta vs baseline | 用例数 52 → 61（迁出 12 条原样搬到 `extensions/file-preview/backend/tests/`，新增 9 条：file-preview +2、core +2、message-search +5）；**无新增失败** |
| Pre-existing failures carried over | 无（本阶段基线全绿） |
| Full suite run | ❌ 未跑（未获授权；本阶段无前端改动，按 change→test 映射不需要） |

### Live drill（阶段 AC2 的可复制命令，真机 9001）

环境：`cd broca-web/backend && poetry run uvicorn app.main:app --port 9001 --host 127.0.0.1`（`.env` 里 `BROCA_CONFIG=./configs.dev.json`，数据库/日志隔离在 `backend/.local-data`、`backend/logs`）。
`/api/*` 挂了 `verify_token`，所以先用本机自动登录拿 token：
`TOKEN=$(curl -s -X POST localhost:9001/api/auth/local-login | python -c "import sys,json;print(json.load(sys.stdin)['data']['token'])")`。

**启用态（两个扩展都加载）**

```
files/preview?path=/etc/hosts                       → 200 {"code":200,…,"preview":"##\n# Host Database…"}
files/info?path=/etc/hosts                          → 200 {"code":200,…,"permissions":"-rw-r--r--"…}
files?path=/                                        → 200
files/home                                          → 200
files/complete?base=/tmp&prefix=a                   → 200
session/s-probe/messages/search?keyword=a           → 404 {"code":404,"msg":"Session not found"}   ← 端点级 404（路由存在）
session/s-probe/messages/search/filters             → 404 {"code":404,"msg":"Session not found"}   ← 同上
PUT files/edit?path=/tmp/zz-probe.txt {"content":"ok\n"} → 200 {"code":200,…,"backup_created":true}
```

**停用后重启**（`PUT /api/extensions/file-preview {"enabled":false}` + 同上 message-search；日志确认「扩展 file-preview 已停用，跳过加载」）

```
files/preview?path=/etc/hosts  → 404 {"detail":"Not Found"}   ← 路由级 404（与上面的"Session not found"可区分）
files/info?path=/etc/hosts     → 404 {"detail":"Not Found"}
session/…/messages/search      → 404 {"detail":"Not Found"}
session/…/messages/search/filters → 404 {"detail":"Not Found"}
PUT files/edit                 → 404 {"detail":"Not Found"}
files?path=/                   → 200
files/home                     → 200
files/complete?base=/tmp&prefix=a → 200
files/raw?path=/tmp/none.png   → 403（自身白名单行为，路由仍在）
```

**再启用 + 重启**：`files/preview`、`files/info` 回到 200，`GET /api/extensions` → `[('file-preview', True, True), ('message-search', True, True)]`。

演练收尾：杀掉 9001 进程、删除演练生成的 `broca-web/backend/extensions.json`（状态文件回到不存在＝全默认启用），`/tmp` 探针文件已清理，`git status` 无额外痕迹。

### 「扩展测试真的被收集」的灵敏度演练

```
$ mv extensions/file-preview/backend/tests extensions/file-preview/backend/_tests_off
$ pnpm test:backend
  ✓ core: broca-web/backend/tests: 42 passed
  ✓ extension: message-search/backend/tests: 5 passed
[test:backend] 2 个套件，0 个失败        ← file-preview 套件整个消失（不是"跑绿了但其实没跑"）
$ mv …/_tests_off …/tests
```

## Files Changed

**新增**
- `extensions/file-preview/backend/__init__.py`、`extensions/file-preview/backend/extension.py`（`/files/info`、`/files/preview`、`/files/edit` + `_PREVIEW_MAX_SIZE`、`FileEditRequest`，实现逐字搬自核心）
- `extensions/file-preview/backend/tests/{conftest.py,test_files_preview.py,test_files_edit.py}`
- `extensions/message-search/backend/__init__.py`、`extensions/message-search/backend/extension.py`（两个 search 端点）
- `extensions/message-search/backend/tests/{conftest.py,test_search.py}`（5 用例，该端点首次有后端回归测试）
- `broca-web/backend/tests/test_files_core_endpoints.py`（2 用例）
- `scripts/backend/run-pytest.mjs`

**修改**
- `broca-web/backend/app/api/files.py`（−200 行：3 个端点及相关 model/常量）
- `broca-web/backend/app/api/session.py`（−79 行：2 个端点）
- `extensions/{file-preview,message-search}/extension.json`（补 `backend.entry` / `backend.prefix`；顺手被 prettier 归一化成短数组内联）
- `package.json`（`test:backend` + `verify:test = pnpm test:all && pnpm test:backend`）
- `scripts/frontend/__tests__/verify-arch.test.mjs`（`verify:test` 组成断言）

**删除**
- `broca-web/backend/tests/test_files_preview.py`（→ 扩展侧）
- `broca-web/backend/tests/test_files_edit.py`（→ 扩展侧）

## Deviations

1. **`test_files_edit.py` 一起迁移**：计划步骤 4 只点名 `test_files_preview.py`，但步骤 5 要求「grep 检查其他测试是否依赖被迁移端点，一并迁移/更新」。`test_files_edit.py` 全部用例都打 `/files/edit`（且有一条 `/files/edit`→`/files/preview` 往返），留在核心必然全红 → 整文件迁到 `extensions/file-preview/backend/tests/`，用例名与断言一字未改，只把 fixture 改成「核心 router + 扩展 router」。
2. **`test_files_core_endpoints.py` 多写了 1 条功能用例**（`test_shared_endpoints_served_without_any_extension`）。计划只要求 1 条路由存在性断言（`test_shared_endpoints_registered_without_any_extension`）；但阶段 AC3 的主张是「停用后补全/缩略图仍**工作**」，只看路由表不足以证明（补全还有参数语义），故补一条真调 `/files`、`/files/home`、`/files/complete` 的用例。范围仍局限在该 AC 内。
3. **`scripts/frontend/__tests__/verify-arch.test.mjs` 必须改**：它断言 `pkg.scripts['verify:test'] === 'pnpm test:all'`，而计划步骤 6 要求把 `verify:test` 改成 `pnpm test:all && pnpm test:backend` —— 不改则 guards 必红。改动方式是把断言升级为「`test:backend` 脚本值 + `verify:test` 新组成」两条，并加注释说明因果。
4. **`run-pytest.mjs` 的实现细节**：计划伪代码用 `spawnSync('poetry', ['run','pytest','-q','tests'], {cwd:'extensions/<id>/backend'})`；实现照做，另外（a）显式把 `broca-web/backend` 前置进 `PYTHONPATH`（conftest 之前的收集阶段也要能 `import app.*`），（b）每个套件打印一行 pytest 汇总 + 最后打印总汇总，专门满足 AC5「两个套件的计数同时可见」，（c）失败套件完整回放 stdout/stderr，成功套件只打汇总行，（d）win32 走 `poetry.cmd`。
5. **Task 4.2 的 `_load_extension_module` 没有插 `sys.modules`**：只 `exec_module` 不注册模块名。对本用例无影响（路由对象已被 TestClient 持有），与 `app/extensions/host.py` 的做法不完全一致 —— 记录备查，不作为缺陷。
6. **live drill 的两个环境坑**（只影响验证手法，不影响实现）：`/etc/hostname` 在 macOS 上不存在（首轮 5 个端点全 404 是端点级 file-not-found，不是路由缺失）→ 改用 `/etc/hosts` 并用响应体区分「路由级 404 `{"detail":"Not Found"}`」与「端点级 404 `{"msg":"Session not found"}`」；`/api/*` 全挂 `verify_token` → 用 `/api/auth/local-login`（仅本机）取 token。
7. **`GET /api/extensions` 目前只列后端扩展（2 个）**，`screenshot` 是纯前端扩展（无 `backend.entry`）所以不在列表里 —— 这是 Phase 5「设置页扩展面板要列全部（内置 + 外部）」的输入，本阶段不动。

## Quality Checklist

- [x] 所有阶段 AC 满足（3/3）
- [x] 所有任务 AC 满足（4.1 五条、4.2 四条）
- [x] 无遗漏任务（对齐计划 Phase 4 的 2 个 Task）
- [x] 无超范围功能（唯一多出的是 AC3 的功能性断言与 `run-pytest.mjs` 的输出可读性，均已在 §Deviations 说明）
- [x] 关键行为人工验证（真机 9001 启停 + 重启往返；grep 双 AC；测试收集灵敏度演练）
- [x] 阶段末定向测试只跑一次（`pnpm test:backend` 一次 + guards L1 一次），失败逐个归因（无失败）
- [x] 未跑全量套件（前端无改动）
- [x] 代码符合项目约定（ruff 对新增/修改文件无新增告警；prettier 对 package.json / .mjs / extension.json 通过）
- [x] 与既有工作兼容（共享端点、附件缩略图、输入框补全、raw/upload 全部不受影响）
