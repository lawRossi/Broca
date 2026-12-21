"""架构守卫测试（G6 的可机械判定项）。

这些用例把「模块化」从口号变成会变红的判据：

1. 依赖方向：``widgets/screens → stores → api → core``，``core``/``api`` 内不得出现
   UI 框架（``textual``）引用，也不得反向引用上层；
2. 同一职责只有一处实现：错误消息清洗只允许定义一次。

新增文件若违反上述边界，这里的用例会先红，而不是等到 Phase 2/3 才发现分层已经烂掉。
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

PACKAGE_ROOT = Path(__file__).resolve().parent.parent / "broca_tui"

UI_FRAMEWORK_MODULES = ("textual",)
UPWARD_MODULES = (
    "broca_tui.stores",
    "broca_tui.widgets",
    "broca_tui.screens",
    "broca_tui.plugins",
    "broca_tui.app",
)


def _python_files(*relative_dirs: str) -> list[Path]:
    files: list[Path] = []
    for rel in relative_dirs:
        files.extend((PACKAGE_ROOT / rel).rglob("*.py"))
    return sorted(files)


def _imported_modules(path: Path) -> set[str]:
    """返回文件内所有 import 的模块名（含函数体内的延迟 import）。"""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    modules: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:  # 相对 import（包内）
                continue
            if node.module:
                modules.add(node.module)
    return modules


def _matches(module: str, prefixes: tuple[str, ...]) -> bool:
    return any(module == p or module.startswith(p + ".") for p in prefixes)


def test_core_and_api_import_no_ui_framework() -> None:
    """core/ 与 api/ 不得依赖 UI 框架（textual）。"""
    offenders: list[str] = []
    for path in _python_files("core", "api"):
        for module in _imported_modules(path):
            if _matches(module, UI_FRAMEWORK_MODULES):
                offenders.append(f"{path.relative_to(PACKAGE_ROOT)}: {module}")
    assert not offenders, "UI 框架引用出现在无 UI 层：" + ", ".join(offenders)


def test_core_and_api_import_no_upward_modules() -> None:
    """core/ 与 api/ 不得反向引用 stores/widgets/screens/plugins/app。"""
    offenders: list[str] = []
    for path in _python_files("core", "api"):
        for module in _imported_modules(path):
            if _matches(module, UPWARD_MODULES):
                offenders.append(f"{path.relative_to(PACKAGE_ROOT)}: {module}")
    assert not offenders, "上层引用出现在 core/api：" + ", ".join(offenders)


def test_plugins_depend_only_on_core_and_common_widgets() -> None:
    """``plugins/`` 只依赖 ``core`` 与 ``widgets/common``（计划 §模块化判据 1）。

    为什么单列一条：插件宿主是「可替换能力」的注入点，一旦它开始 import ``api`` /
    ``stores`` / ``screens``，插件就会绑死在这套实现上，Phase 4 的两个插件也就无法
    通过贡献点而非核心代码接入（G3 / F7）。
    """
    allowed = ("broca_tui.core", "broca_tui.widgets.common")
    forbidden = (
        "broca_tui.api",
        "broca_tui.stores",
        "broca_tui.screens",
        "broca_tui.widgets.layout",
        "broca_tui.widgets.message",
        "broca_tui.widgets.input",
        "broca_tui.widgets.dialogs",
        "broca_tui.theme",
        "broca_tui.config",
        "broca_tui.app",
    )
    offenders: list[str] = []
    for path in _python_files("plugins"):
        for module in _imported_modules(path):
            if not module.startswith("broca_tui."):
                continue
            if _matches(module, allowed):
                continue
            if _matches(module, forbidden):
                offenders.append(f"{path.relative_to(PACKAGE_ROOT)}: {module}")
    assert not offenders, "plugins/ 依赖了 core + widgets/common 之外的上层模块：" + ", ".join(
        offenders
    )


def test_error_cleaning_single_definition() -> None:
    """错误消息清洗在 broca_tui/ 内只允许一处定义，且位于 core/errors.py。"""
    pattern = re.compile(r"^def (_clean_error_message|clean_error_message)\b", re.M)
    definitions: list[Path] = []
    for path in sorted(PACKAGE_ROOT.rglob("*.py")):
        if pattern.search(path.read_text(encoding="utf-8")):
            definitions.append(path.relative_to(PACKAGE_ROOT))

    assert len(definitions) == 1, f"错误清洗应只有一处定义，实际：{definitions}"
    assert str(definitions[0]) == "core/errors.py"


# ---------------------------------------------------------------------------
# stores/ 的职责切片（Task 1.1.2）
# ---------------------------------------------------------------------------

RUNTIME_FAMILIES: dict[str, set[str]] = {
    # socket 事件：连接生命周期与事件注册
    "socket": {"connect", "_register_socket_handlers", "disconnect", "close"},
    # 消息摄入：上行消息 → turn 分发
    "ingest": {"_process_incoming_message"},
    # turn 合并：摘要创建/更新/终态收敛
    "turns": {
        "create_turn_summary",
        "update_turn_on_tool_call",
        "update_turn_on_agent_response",
        "finalize_turn_summary",
        "increment_turn_steps",
        "get_filtered_turns",
    },
    # runner 控制：发送 / 中止 / 撤销重做 / 启停
    "runner": {"send_user_message", "send_abort", "send_undo", "send_redo", "stop_runner", "restart_runner"},
}


def _defined_functions(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    return {
        node.name
        for node in ast.walk(tree)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    }


def test_store_slices_have_single_responsibility() -> None:
    """每类职责（socket/ingest/turns/runner）只在一个切片文件里实现。"""
    slices = _python_files("stores/chat")
    assert slices, "stores/chat/ 切片不存在"

    owners: dict[str, set[str]] = {family: set() for family in RUNTIME_FAMILIES}
    for path in slices:
        defined = _defined_functions(path)
        for family, functions in RUNTIME_FAMILIES.items():
            if defined & functions:
                owners[family].add(path.name)

    problems = [f"{family} 出现在 {sorted(files)}" for family, files in owners.items() if len(files) != 1]
    assert not problems, "职责切片不唯一：" + "; ".join(problems)

    # 一个切片文件不得同时拥有两类以上职责
    by_file: dict[str, set[str]] = {}
    for family, files in owners.items():
        for name in files:
            by_file.setdefault(name, set()).add(family)
    mixed = {name: families for name, families in by_file.items() if len(families) > 1}
    assert not mixed, f"同一切片承担多类职责：{mixed}"


def test_stores_do_not_import_upward() -> None:
    """stores/ 不得 import textual，也不得 import widgets/screens/plugins/app。"""
    forbidden_modules = ("textual",) + tuple(
        m for m in UPWARD_MODULES if m != "broca_tui.stores"
    )
    offenders: list[str] = []
    for path in _python_files("stores"):
        for module in _imported_modules(path):
            if _matches(module, forbidden_modules):
                offenders.append(f"{path.relative_to(PACKAGE_ROOT)}: {module}")
    assert not offenders, "stores 出现 UI/上层引用：" + ", ".join(offenders)


# ---------------------------------------------------------------------------
# 规模与复用（Task 1.1.5）
# ---------------------------------------------------------------------------

MAX_SOURCE_LINES = 550

# 「承担取数」的模块：会直接发 HTTP / socket 请求的层
FETCH_MODULES = ("broca_tui.api", "broca_tui.stores")
# 「渲染」的模块：会 import textual.widget / Screen 的层
RENDER_MODULES = ("textual.widget", "textual.widgets", "textual.screen", "textual.containers")


def test_no_source_file_exceeds_max_lines() -> None:
    """broca_tui/ 下任一源文件 ≤550 行（重构前最大 1387 行）。"""
    oversized = {
        str(p.relative_to(PACKAGE_ROOT)): len(p.read_text(encoding="utf-8").splitlines())
        for p in sorted(PACKAGE_ROOT.rglob("*.py"))
        if len(p.read_text(encoding="utf-8").splitlines()) > MAX_SOURCE_LINES
    }
    assert not oversized, f"超过 {MAX_SOURCE_LINES} 行的源文件：{oversized}"


def test_no_module_mixes_fetch_state_and_render() -> None:
    """同一个文件不得同时承担「取数 + 渲染」（api/stores 不准 import widget 类型）。"""
    offenders: list[str] = []
    for path in _python_files("api", "stores"):
        modules = _imported_modules(path)
        if any(_matches(m, RENDER_MODULES) for m in modules):
            offenders.append(str(path.relative_to(PACKAGE_ROOT)))
    assert not offenders, "取数层出现渲染依赖：" + ", ".join(offenders)


def test_common_primitives_are_reused() -> None:
    """`widgets/common/` 里至少 3 个原语被 ≥2 个上层模块复用。

    「有 common 目录」不算组件化，被复用才算；每个原语统计的是 import 它的上层模块数。
    """
    consumers: dict[str, set[str]] = {}
    upper_files = _python_files("widgets/layout", "widgets/message", "widgets/input", "widgets/dialogs", "screens")
    for path in upper_files:
        for module in _imported_modules(path):
            if module.startswith("broca_tui.widgets.common."):
                primitive = module.rsplit(".", 1)[-1]
                consumers.setdefault(primitive, set()).add(path.stem)

    reused = {name: sorted(files) for name, files in consumers.items() if len(files) >= 2}
    assert len(reused) >= 3, f"被复用的原语不足 3 个：{ {k: sorted(v) for k, v in consumers.items()} }"
