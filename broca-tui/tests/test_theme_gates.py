"""主题门禁（G7 / F1）：让「变量遮蔽」这件事故在结构上不可能再发生。

三条硬判据（都来自计划 Task 1.2 的关键决策）：

1. **零声明**：``theme/app.tcss`` 与任何 widget 的 ``DEFAULT_CSS`` / ``CSS`` 里
   不得出现 ``$name: value;``。TCSS 的声明优先于 ``register_theme`` 注入的运行期值，
   曾导致 13 个与 Textual 撞名的颜色（``$error`` ``$success`` ``$warning``
   ``$error-darken-{1,2,3}`` ``$scrollbar*``）切主题时不动。
2. **零交集**：TUI 私有变量名集合 ∩ ``Theme.to_color_system().generate()`` 的变量名集合 = ∅。
3. **零字面量**：颜色字面量只能出现在 ``theme/tokens.py``——只扫 hex 的门禁会漏掉
   ``$scrollbar: $gray-300`` 这种「间接声明一个 hex 都没有」的遮蔽，所以必须同时判 1。

另外两条防漂移的辅助门禁：两套主题的键集合必须一致；CSS 里引用的每个
``$broca-*`` 都必须在 tokens 里定义（防手写错名，Textual 只会静默忽略未定义变量）。
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

from broca_tui.theme import tokens as theme_tokens

PACKAGE_ROOT = Path(__file__).resolve().parent.parent / "broca_tui"

#: 曾被 ``app.tcss`` 顶层声明遮蔽的 13 个名字（计划 G7 / F1 明确点名）。
FORMER_SHADOWED_NAMES = (
    "error",
    "error-darken-1",
    "error-darken-2",
    "error-darken-3",
    "success",
    "warning",
    "scrollbar",
    "scrollbar-hover",
    "scrollbar-active",
    "scrollbar-background",
    "scrollbar-background-hover",
    "scrollbar-background-active",
    "scrollbar-corner-color",
)

_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
#: ``$name: value;`` 声明（行首或缩进后紧跟变量名与冒号）。
_DECLARATION_RE = re.compile(r"^\s*\$[A-Za-z0-9_-]+\s*:", re.MULTILINE)
#: ``property: value`` 行（用于只在「值」里找颜色字面量，避免误判 ``#chat-input`` 选择器）。
_PROPERTY_RE = re.compile(r"^\s*[A-Za-z-]+\s*:\s*(?P<value>.+?);?\s*$", re.MULTILINE)
_HEX_RE = re.compile(r"(?<![A-Za-z0-9_])#[0-9a-fA-F]{3,8}\b")
_FUNC_COLOR_RE = re.compile(r"(?<![A-Za-z0-9_])rgba?\(")
_PRIVATE_VAR_RE = re.compile(r"\$(broca-[A-Za-z0-9_-]+)")


# ---------------------------------------------------------------------------
# CSS 源码收集（.tcss 文件 + .py 里的 CSS 字符串常量）
# ---------------------------------------------------------------------------


def _docstring_nodes(tree: ast.AST) -> set[int]:
    """收集 docstring 对应的 ``ast.Constant`` 节点 id（文档里的 hex 示例不算代码）。"""
    found: set[int] = set()
    for node in ast.walk(tree):
        if not isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        body = getattr(node, "body", [])
        if not body:
            continue
        first = body[0]
        if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
            if isinstance(first.value.value, str):
                found.add(id(first.value))
    return found


def _css_sources() -> dict[str, str]:
    """``{来源描述: css 文本}``：所有 ``.tcss`` + .py 里像 CSS 的字符串常量。"""
    sources: dict[str, str] = {}

    for path in sorted(PACKAGE_ROOT.rglob("*.tcss")):
        sources[str(path.relative_to(PACKAGE_ROOT))] = path.read_text(encoding="utf-8")

    for path in sorted(PACKAGE_ROOT.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        docstrings = _docstring_nodes(tree)
        rel = path.relative_to(PACKAGE_ROOT)
        for node in ast.walk(tree):
            if not isinstance(node, ast.Constant) or id(node) in docstrings:
                continue
            value = node.value
            if not isinstance(value, str):
                continue
            # 「像 CSS」的判据：同时出现规则块与属性分隔符
            if "{" in value and ":" in value and ";" in value:
                sources[f"{rel}:{getattr(node, 'lineno', '?')}"] = value
    return sources


@pytest.fixture(scope="module")
def css_sources() -> dict[str, str]:
    sources = _css_sources()
    assert sources, "没有收集到任何 CSS 源码，门禁等于假绿"
    return sources


def _strip_comments(text: str) -> str:
    return _COMMENT_RE.sub("", text)


# ---------------------------------------------------------------------------
# 门禁 1：零声明
# ---------------------------------------------------------------------------


def test_no_css_variable_declarations(css_sources):
    """``app.tcss`` 与各 widget 的 CSS 里不存在任何 ``$name: value;`` 声明。"""
    offenders: list[str] = []
    total = 0
    for source, text in css_sources.items():
        for match in _DECLARATION_RE.finditer(_strip_comments(text)):
            total += 1
            line_no = text[: match.start()].count("\n") + 1
            offenders.append(f"{source}:{line_no}: {match.group(0).strip()}")
    assert total == 0, (
        "TCSS 只允许引用变量、不允许声明变量（声明会遮蔽 register_theme 注入的值）：\n"
        + "\n".join(offenders)
    )


def test_app_tcss_has_zero_declarations_counted_by_grep():
    """与 AC 里的 ``grep -cE '^\\s*\\$name:'`` 对齐：``app.tcss`` 计数为 0。"""
    text = (PACKAGE_ROOT / "theme" / "app.tcss").read_text(encoding="utf-8")
    count = len(_DECLARATION_RE.findall(_strip_comments(text)))
    assert count == 0, f"app.tcss 仍有 {count} 处变量声明（重构前 66 处）"


# ---------------------------------------------------------------------------
# 门禁 2：私有变量名与 Textual 命名空间零交集
# ---------------------------------------------------------------------------


def test_private_variable_names_disjoint_from_textual():
    """``broca-*`` 私有变量名与 Textual 生成的变量名集合交集为空。"""
    themes = theme_tokens.builtin_themes()
    assert themes, "没有内置主题"
    for name, theme in themes.items():
        generated = set(theme.to_color_system().generate())
        private = set(theme.variables)
        overlap = private & generated
        assert not overlap, f"{name} 的私有变量与 Textual 命名空间撞名: {sorted(overlap)}"
        assert private, f"{name} 没有注入任何私有变量"
        # 前缀由 tokens 统一定义，防止有人绕过约定写裸名
        for key in private:
            assert key.startswith(theme_tokens.PRIVATE_VARIABLE_PREFIX), (
                f"{name}: 私有变量 {key!r} 缺少 "
                f"{theme_tokens.PRIVATE_VARIABLE_PREFIX!r} 前缀"
            )


def test_every_private_variable_used_in_css_is_defined(css_sources):
    """CSS 里引用的每个 ``$broca-*`` 都必须在 tokens 里定义（防手写错名静默失效）。"""
    defined = theme_tokens.private_variable_names()
    used: dict[str, set[str]] = {}
    for source, text in css_sources.items():
        for match in _PRIVATE_VAR_RE.finditer(_strip_comments(text)):
            used.setdefault(match.group(1), set()).add(source)
    undefined = {name: srcs for name, srcs in used.items() if name not in defined}
    assert not undefined, "CSS 引用了未定义的私有变量（Textual 会静默忽略）: " + repr(
        {name: sorted(srcs) for name, srcs in undefined.items()}
    )


# ---------------------------------------------------------------------------
# 门禁 3：颜色字面量只允许出现在 tokens
# ---------------------------------------------------------------------------


def test_color_literals_only_in_tokens(css_sources):
    """hex / ``rgb(`` 字面量不得出现在 ``app.tcss`` 或任何 widget 的 CSS 里。"""
    offenders: list[str] = []
    for source, text in css_sources.items():
        cleaned = _strip_comments(text)
        for match in _HEX_RE.finditer(cleaned) or ():
            line_no = cleaned[: match.start()].count("\n") + 1
            offenders.append(f"{source}:{line_no}: {match.group(0)}")
        for match in _FUNC_COLOR_RE.finditer(cleaned):
            line_no = cleaned[: match.start()].count("\n") + 1
            offenders.append(f"{source}:{line_no}: rgb()/rgba()")
    # 只扫「属性值」里的字面量（选择器里的 #id 与色值形状可能相同，上面已按行过滤）
    value_offenders: list[str] = []
    for source, text in css_sources.items():
        cleaned = _strip_comments(text)
        for match in _PROPERTY_RE.finditer(cleaned):
            value = match.group("value")
            if _HEX_RE.search(value) or _FUNC_COLOR_RE.search(value):
                value_offenders.append(f"{source}: {match.group(0).strip()}")
    assert not value_offenders, (
        "颜色字面量只能出现在 theme/tokens.py（加新颜色请先加 token）：\n"
        + "\n".join(value_offenders)
    )
    assert not offenders, "颜色字面量只能出现在 theme/tokens.py：\n" + "\n".join(offenders)


def test_tokens_module_is_the_only_place_with_hex_colors():
    """反向确认 tokens.py 自己确实有颜色定义（防止门禁「扫不到东西」而假绿）。"""
    text = (PACKAGE_ROOT / "theme" / "tokens.py").read_text(encoding="utf-8")
    assert _HEX_RE.search(text), "tokens.py 里没有任何颜色字面量，token 体系可能被搬空了"


# ---------------------------------------------------------------------------
# 门禁 4：两套主题结构一致 + 13 个曾撞名变量随主题变化
# ---------------------------------------------------------------------------


def test_two_themes_registered_with_identical_key_sets():
    """``broca-light`` 与 ``broca-dark`` 的变量键集合必须一致（不同主题不能少键）。"""
    themes = theme_tokens.builtin_themes()
    assert set(themes) == {theme_tokens.LIGHT_THEME_NAME, theme_tokens.DARK_THEME_NAME}
    light = set(themes[theme_tokens.LIGHT_THEME_NAME].variables)
    dark = set(themes[theme_tokens.DARK_THEME_NAME].variables)
    assert light == dark, f"两套主题键集合不一致: light-only={sorted(light - dark)} dark-only={sorted(dark - light)}"
    # 尺寸类 token 两套主题必须一致（暗色主题不应该改字号/间距）
    for key in theme_tokens.private_variable_names():
        if any(part in key for part in ("space", "fs-", "radius", "height", "width")):
            assert (
                themes[theme_tokens.LIGHT_THEME_NAME].variables[key]
                == themes[theme_tokens.DARK_THEME_NAME].variables[key]
            ), f"尺寸类 token {key} 在两个主题间不一致"


def test_former_shadowed_names_resolve_differently_across_themes():
    """13 个曾撞名的变量在 light/dark 下必须解析出不同值（重构前全部不变）。"""
    themes = theme_tokens.builtin_themes()
    light_vars = themes[theme_tokens.LIGHT_THEME_NAME].to_color_system().generate()
    dark_vars = themes[theme_tokens.DARK_THEME_NAME].to_color_system().generate()

    unchanged: list[str] = []
    for name in FORMER_SHADOWED_NAMES:
        assert name in light_vars, f"{name} 不是 Textual 生成变量，测试前提已失效"
        assert name in dark_vars, f"{name} 不是 Textual 生成变量，测试前提已失效"
        if str(light_vars[name]) == str(dark_vars[name]):
            unchanged.append(f"{name}: {light_vars[name]}")
    assert not unchanged, "这些变量在 light/dark 下解析值相同（切主题后不会变色）:\n" + "\n".join(
        unchanged
    )


def test_themes_are_dark_and_light_flagged():
    """``dark`` 标记必须与主题名语义一致（滚动条等生成色依赖它）。"""
    themes = theme_tokens.builtin_themes()
    assert themes[theme_tokens.LIGHT_THEME_NAME].dark is False
    assert themes[theme_tokens.DARK_THEME_NAME].dark is True
    assert theme_tokens.DEFAULT_THEME_NAME == theme_tokens.DARK_THEME_NAME
    assert theme_tokens.theme_for_mode("light") == theme_tokens.LIGHT_THEME_NAME
    assert theme_tokens.theme_for_mode(None) == theme_tokens.DARK_THEME_NAME
