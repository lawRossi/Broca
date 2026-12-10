# Textual 8 升级验收报告

**日期**：2026-03（执行记录）
**范围**：`broca-tui/`（TUI 客户端）+ 根 `pyproject.toml` 的 `textual` 依赖约束
**结论**：✅ 升级到 `textual 8.2.8`（当前最新），TUI 功能与渲染均无回退；并顺手修掉了升级前就存在的 10 个失败测试。

---

## 1. 升级内容

| 项目 | 变更前 | 变更后 |
|------|--------|--------|
| `pyproject.toml`（root） | `textual (>=7.5.0,<8.0.0)` | `textual (>=8.2.8,<9.0.0)` |
| `broca-tui/pyproject.toml` | `textual>=7.5.0` | `textual>=8.2.8,<9.0.0` |
| `poetry.lock` | textual 7.5.0 | textual 8.2.8（`poetry update textual`，`poetry check --lock` 通过） |
| venv 安装 | 7.5.0 | 8.2.8，并 `pip install --force-reinstall ./broca-tui` 同步 `broca` CLI 使用的安装副本 |

`textual 8.2.8` 的依赖集合与 7.5.0 一致（markdown-it-py / mdit-py-plugins / platformdirs / pygments / rich / typing-extensions），无连带升级。

## 2. 8.x 破坏性变更排查

依据 textual `CHANGELOG` 的 8.0.0 → 8.2.8 条目与本仓库实际用到的 API（`App` / `Screen` / `ModalScreen` / `Button` / `Input` / `TextArea` / `Select` / `ListView` / `Static` / `Label` / 容器 / `reactive` / `Message`）：

| 变更 | 影响 | 处理 |
|------|------|------|
| `Select.BLANK` → `Select.NULL`（PR #6374） | **静默失效**：8.x 下 `Select.BLANK` 不再抛 AttributeError，而是解析到新增的 `Widget.BLANK = False`，"未选择"判断永远为 False；且 `NoSelection` 是真值，无法用真值判断。后果：新建会话不选 provider 时会把哨兵对象塞进请求体（JSON 序列化失败） | 新增 `broca_tui/select_utils.py`（`is_null` / `select_value_or_none`），替换 `session_list.py`、`agent_sidebar.py` 的判断，`crew_executions.py` 加注释说明 `isinstance(str)` 守卫；加 AST 级源码守卫测试 |
| `styles.color = ""` 语义变化（渲染层） | **静默视觉回归**：7.x 里空串 = 清除内联覆盖回退 CSS；8.x 解析成白色 `#ffffff`，导致 InfoSidebar 的 "Tool Call Errors = 0" 从深灰变白色 | `info_sidebar.py` 改用 CSS 类 `stat-value-error` + `app.tcss` 规则；加渲染色断言测试 |
| `push_screen` 新增 `mode`；切屏 50ms 延迟；`dismiss` 非活动 screen 不再 NOOP | 模态流程（新建会话 / 权限 / 问答 / diff）时序变化 | 已用 Pilot 全流程回归覆盖（新建会话、权限允许/会话允许、diff Esc 关闭）；测试一律"等待 widget 出现"而非假设同步挂载 |
| DOM 弱引用（8.1.0） | 未被 DOM 持有的 widget 可能被 GC | 复查 TUI 代码：无"卸载后仍持有 widget 引用"的用法，未受影响 |
| 8.2.x：文本选择扩展、resize 时序、DataTable/Markdown 变更、Input/TextArea 键位调整（ctrl+u / alt+backspace） | 与 TUI 无明显交叉（未用 DataTable/Markdown，未绑定这些键） | 无代码改动，行为由渲染快照 + Pilot 键盘交互验证 |
| 顺带修复：`asyncio.get_event_loop()` | Python 3.14 下无运行循环时抛 `RuntimeError`（升级前 3 个测试因此失败） | `chat_store._notify_change` 改用 `get_running_loop()`，无循环时同步刷新 |

## 3. 测试基线 → 结果

| 阶段 | 结果 |
|------|------|
| 升级前（textual 7.5.0 + 旧代码） | `241 collected`：**10 failed / 231 passed** |
| 升级后 + 适配（textual 8.2.8） | `241 collected`：`7 failed / 234 passed`（无新增失败，3 个由 `get_running_loop` 修复） |
| 修复 10 个基线失败 + 新增回归测试 | **258 passed / 0 failed**（20s） |
| 根仓 `broca/tests`（确认无连带影响） | **2025 passed, 2 skipped, 1 deselected**（105s） |

### 3.1 修复的 10 个基线失败测试（均为测试自身过时，非产品 bug）

| 测试 | 原因 | 处理 |
|------|------|------|
| `test_blank_turns_debug.py::test_turn_card_compose` | `App(CSS_PATH=...)` 误用（CSS_PATH 是 Classvar） | 改为子类声明 + compose |
| `test_blank_turns_debug2.py::test_chat_screen_with_turn_data` / `test_chat_screen_lifecycle` | 用同步 lambda 替换 async `_connect` → `run_worker(None)` 抛 `WorkerError`；且真实联网 | 改用 `offline_backend` 桩 + 走真实 REST→store→DOM 数据链路 |
| `test_blank_turns_debug3.py::test_chat_screen_with_turn_data` | 真实联网请求覆盖掉注入数据 | 改为 store 增量更新回归（增/删 turn 都反映到 DOM） |
| `test_chatinput_debug.py::test_chatinput_height` | 按 `Input` 查询，实际是 `_ChatTextArea(TextArea)` | 改为 `TextArea`，并断言高度不撑满（原 bug 场景） |
| `test_chatinput_path_complete.py::test_select_file_inserts_path_with_space` | 断言 `"#README.md "`，产品已改为去掉 `#` 前缀（commit 059b817） | 断言改为 `"README.md "` + 说明 |
| `test_widgets.py::TestTurnCardUndo::test_cannot_undo_error` | 断言 error 轮次不可撤销，但 Web 端 `canUndo` 明确允许 | 对齐 Web，改为 `is True` |
| `test_stores.py::TestChatStore::test_clear_messages` / `test_increment_turn_steps`、`test_edge_cases.py::...::test_increment_turn_steps` | Python 3.14 `get_event_loop()` 无循环报错 | 产品侧改用 `get_running_loop()` 兜底 |

### 3.2 新增回归测试（20 个）

- `broca-tui/tests/conftest.py`：离线后端桩（`FakeBackend` 拦截 `APIClient._request` + 短路 `ChatStore.connect` 并模拟"已连接 + Runner alive"），**autouse 隔离 HOME**，杜绝测试访问真实 `~/.broca/` 与生产端口。
- `broca-tui/tests/test_tui_smoke.py`（16 个，Pilot 驱动真实 App）：
  - App 启动 → 会话列表卡片/计数/搜索过滤
  - 新建会话对话框：`Select.NULL` 未被选中时请求体不含 provider/model；选中 provider → 自动加载 models → 请求体带值
  - 权限弹窗（4 按钮网格）dismiss 回传结果；DiffViewer 渲染 + Esc 关闭
  - 点卡片进 ChatScreen → TurnCard 渲染且布局不塌陷；编排会话用 OrchestrationBanner
  - 输入框回车 → 乐观 turn + socket 收到消息；权限请求自动弹窗 → 允许回传 store
  - 编排页挂载、标签切换、状态筛选触发带 `status` 的重新拉取
  - Select 哨兵契约 + `Select.BLANK` AST 守卫
- `broca-tui/tests/test_info_sidebar_stats_style.py`（2 个）：`styles.color=""` 静默变白回归。

## 4. 跨版本渲染对比（"功能不回退"的核心证据）

一次性脚本：`broca-tui/tests/_snapshot_compare.py`（pytest 不会收集）。

方法：同一套离线数据 + 真实 App，导出 6 个界面的 `export_screenshot()` SVG 与"纯文本投影"，分别在
`textual 7.5.0 + 旧代码` 与 `textual 8.2.8 + 新代码` 下渲染后比对：

| 场景 | 文本投影 | SVG（归一化随机类名后） |
|------|----------|--------------------------|
| session_list | 完全一致（70 行） | 字节一致 |
| chat（含左侧 Agent 栏 / 2 张 TurnCard / 右侧统计栏） | 完全一致（342 行） | 字节一致 |
| create_session_dialog | 完全一致（217 行） | 字节一致 |
| crew_screen | 完全一致（30 行） | 字节一致 |
| permission_dialog | 完全一致（163 行） | 字节一致 |
| diff_viewer | 完全一致（147 行） | 字节一致 |

> 首次对比时 `chat` 场景发现 1 处像素级差异（InfoSidebar "Tool Call Errors: 0" 由 `$gray-800` 变白），定位为 `styles.color=""` 语义变化并修复后，6/6 场景渲染完全一致。

复现方式：

```bash
# 8.x 快照
venv/bin/python broca-tui/tests/_snapshot_compare.py /tmp/snap_v8
# 7.5.0 快照（需要临时降级 textual 并把 broca_tui 源码回到升级前）
git stash push -- broca-tui/broca_tui && mv broca-tui/broca_tui/select_utils.py /tmp/
venv/bin/pip install --no-deps textual==7.5.0
venv/bin/python broca-tui/tests/_snapshot_compare.py /tmp/snap_v7
venv/bin/pip install --no-deps textual==8.2.8 && mv /tmp/select_utils.py broca-tui/broca_tui/ && git stash pop
# 比对
venv/bin/python broca-tui/tests/_snapshot_compare.py --diff /tmp/snap_v7 /tmp/snap_v8
```

## 5. 剩余风险 / 未覆盖

- 真实终端交互（键盘协议差异、鼠标、粘贴、resize）无法在 headless 下完全覆盖；
  8.2.7/8.2.8 的 Kitty 键盘协议改进对 Shift+Enter、Alt+Backspace 等更精确，属改进而非回退。
- 编排详情视图（DAG 时间线、结果 JSON）、文件选择器、会话内联重命名等分支未纳入快照对比，
  由既有单元测试 + smoke 测试覆盖其挂载；如需更严格门禁，可把 `_snapshot_compare.py` 的
  `SCENARIOS` 扩充后固化为 CI 快照对比。
- `broca-tui/broca_tui/theme/theme.tcss` 为 app.tcss 的历史遗留重复文件（未被任何 `CSS_PATH` 引用），
  本次未删除，建议后续单独清理。
