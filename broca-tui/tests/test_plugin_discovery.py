"""插件发现规则（G3 / F7 / F10）：目录扫描 + 动态加载 + 四段根目录解析。

对应计划 Task 3.1 的 AC5：
* 新增一个只注册「一行文字」的最小扩展，**只**放到 ``extensions/<id>/tui/`` 即可生效；
* 不改 ``broca_tui/`` 任何核心文件（本文件用源码扫描把这条断言钉住）；
* 从仓库外的任意工作目录启动同样能发现。
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

from broca_tui.plugins import TuiExtensionHost
from broca_tui.plugins.paths import (
    ENTRY_FILENAME,
    ENV_BACKEND_EXTENSIONS_DIR,
    ENV_TUI_EXTENSIONS_DIR,
    PACKAGE_ROOT,
    resolve_extensions_root,
    tui_entry_file,
)
from tests._plugin_harness import PluginHarnessApp
from tests.conftest import write_tui_extension

#: 最小扩展：只往 right 槽注册一行文字（plan Task 3.1 AC5 的原话）。
MINIMAL_BODY = '''
from textual.widgets import Static


def activate(context):
    context.contributions.slot("right", lambda: Static("hello from mini"))
'''


def _text(widget) -> str:
    """取一个 widget 的可见文本（Textual 8 的 ``Static`` 用 ``.content``）。"""
    content = getattr(widget, "content", None)
    if isinstance(content, str):
        return content
    try:
        return str(widget.render())
    except Exception:  # pragma: no cover - 非文本 widget
        return ""


def _code_literals(path: Path) -> list[str]:
    """文件里**代码中的**字符串字面量（排除模块/类/函数 docstring 与注释）。"""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    docstring_nodes = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant):
                if isinstance(body[0].value.value, str):
                    docstring_nodes.add(id(body[0].value))
    return [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and id(node) not in docstring_nodes
    ]


@pytest.mark.asyncio
async def test_minimal_extension_found_from_foreign_cwd(tmp_path, monkeypatch):
    """AC5：最小扩展放进 ``extensions/<id>/tui/`` 即被启停，且从仓库外 cwd 也能发现。"""
    root = tmp_path / "extensions"
    write_tui_extension(root, "mini", body=MINIMAL_BODY)

    # 故意把 cwd 换到仓库外：发现逻辑不得依赖 cwd
    monkeypatch.chdir(tmp_path)

    app = PluginHarnessApp(extensions_root=root)
    async with app.run_test() as pilot:
        host = app.extensions
        assert [manifest.id for manifest in host.manifests()] == ["mini"]

        activated = host.activate("mini")
        await pilot.pause()
        assert activated is not None and activated.status == "active"
        rendered = [_text(widget) for widget in app.right_widgets()]
        assert any("hello from mini" in text for text in rendered), rendered

        host.deactivate("mini")
        await pilot.pause()
        assert app.right_widgets() == []


def test_core_has_no_per_extension_branch():
    """AC5 的另一半：``broca_tui/plugins/`` 的**代码**里不得出现任何扩展 id。

    只扫字符串字面量（排除 docstring 与注释）：文档里提到扩展名是正常的，
    真正致命的是「按扩展 id 分支」的硬编码。
    """
    plugins_dir = Path(__file__).resolve().parent.parent / "broca_tui" / "plugins"
    literals = [
        literal for path in sorted(plugins_dir.glob("*.py")) for literal in _code_literals(path)
    ]
    for ext_id in ("message-stats", "voice-input", "mini", "feishu-bridge"):
        offenders = [literal for literal in literals if ext_id in literal]
        assert not offenders, f"核心插件层出现硬编码扩展 id {ext_id}：{offenders}"


def test_entry_filename_matches_backend_convention(tmp_path):
    """入口名与后端 ``backend/extension.py`` 对称：``tui/extension.py``。"""
    ext_dir = write_tui_extension(tmp_path / "extensions", "mini", body=MINIMAL_BODY)
    assert ENTRY_FILENAME == "extension.py"
    assert tui_entry_file(tmp_path / "extensions", "mini").is_file()
    assert tui_entry_file(tmp_path / "extensions", "mini").parent == ext_dir / "tui"


def test_env_override_wins_over_repo_marker(tmp_path, monkeypatch):
    """解析顺序：``BROCA_TUI_EXTENSIONS_DIR`` > ``BROCA_EXTENSIONS_DIR`` > 仓库标记。"""
    explicit = tmp_path / "explicit-tui"
    shared = tmp_path / "shared-backend"
    monkeypatch.setenv(ENV_BACKEND_EXTENSIONS_DIR, str(shared))
    monkeypatch.setenv(ENV_TUI_EXTENSIONS_DIR, str(explicit))

    resolution = resolve_extensions_root()
    assert resolution.path == explicit.resolve()
    assert resolution.source == ENV_TUI_EXTENSIONS_DIR

    monkeypatch.delenv(ENV_TUI_EXTENSIONS_DIR)
    resolution = resolve_extensions_root()
    assert resolution.path == shared.resolve()
    assert resolution.source == ENV_BACKEND_EXTENSIONS_DIR


def test_repo_marker_resolution_ignores_cwd(tmp_path, monkeypatch):
    """无环境变量时靠仓库标记解析，且**与 cwd 无关**（这正是 F10 的断法）。"""
    monkeypatch.delenv(ENV_TUI_EXTENSIONS_DIR, raising=False)
    monkeypatch.delenv(ENV_BACKEND_EXTENSIONS_DIR, raising=False)
    monkeypatch.chdir(tmp_path)

    resolution = resolve_extensions_root()
    assert resolution.source == "repo-marker"
    assert resolution.path.name == "extensions"
    # 仓库里真实存在的扩展应当被发现
    assert (resolution.path / "message-stats" / "extension.json").is_file()


def test_missing_root_is_warning_not_crash(tmp_path):
    """扩展目录不存在：只记警告，宿主照样可用（启动不被拖住）。"""
    host = TuiExtensionHost(extensions_root=tmp_path / "nope")
    assert host.manifests() == ()
    assert any("扩展目录不存在" in warning for warning in host.warnings)


def test_package_root_is_the_broca_tui_package():
    """``PACKAGE_ROOT`` 指向 ``broca_tui`` 包目录（解析逻辑的基准点，别被搬歪）。"""
    assert PACKAGE_ROOT.name == "broca_tui"
    assert (PACKAGE_ROOT / "app.py").is_file()
