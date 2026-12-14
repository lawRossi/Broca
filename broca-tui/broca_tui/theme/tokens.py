"""主题 token：TUI 里**唯一**的颜色与尺寸来源。

为什么必须存在这个文件（计划 G7 / F1）：

* TCSS 只允许**引用**变量，不允许**声明**变量（``$name: value;``）。曾经的 66 个顶层
  声明里有 13 个与 Textual 主题生成变量同名（``$error`` ``$success`` ``$warning``
  ``$error-darken-{1,2,3}`` ``$scrollbar*``），声明会**压过**``register_theme`` 注入的
  运行期值 → 切主题时这 13 个颜色不动，界面「半黑半白」。
* 因此颜色/尺寸集中到本文件，由 :func:`build_theme` 装配成
  ``Theme(variables=...)``；`.tcss` 与各 widget 的 ``DEFAULT_CSS`` 只写引用。
* 变量命名有硬约束：TUI 私有变量一律 ``broca-`` 前缀，与 Textual 生成的变量名集合
  （``Theme.to_color_system().generate()`` 的 ~170 个名字）**零交集**。
  ``tests/test_theme_gates.py`` 直接对两个集合求交集来守这条。

语义映射（与 Web ``packages/ui/src/themes/{light,dark}.css`` 对齐）：

=======================  ==========================================  ==================
本文件 token             CSS 引用                                    Textual 原生语义
=======================  ==========================================  ==================
``background`` 等        ``$background`` ``$surface`` ``$panel``      同名原生变量
``primary`` 等           ``$primary`` ``$success`` ``$warning`` …    同名原生变量
``broca-gray-N``         ``$broca-gray-N``                           灰阶（light/dark 反向）
``broca-primary-N``      ``$broca-primary-N``                        主色阶
``broca-msg-*``          ``$broca-msg-user-bg`` 等                    消息类型色
``broca-space-N``        ``$broca-space-N``                          间距（两种主题相同）
``broca-fs-*``           ``$broca-fs-sm``                            字号
``broca-radius*``        ``$broca-radius-md``                        圆角
``broca-*-height/width`` ``$broca-header-height`` 等                  布局尺寸
=======================  ==========================================  ==================
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Mapping

from textual.theme import Theme

__all__ = [
    "DARK_THEME_NAME",
    "DEFAULT_THEME_NAME",
    "LAYOUT_BREAKPOINTS",
    "LAYOUT_TIER_MEDIUM",
    "LAYOUT_TIER_NARROW",
    "LAYOUT_TIER_WIDE",
    "LIGHT_THEME_NAME",
    "PRIVATE_VARIABLE_PREFIX",
    "LayoutBreakpoints",
    "TokenSet",
    "build_theme",
    "builtin_themes",
    "default_variable_defaults",
    "private_variable_names",
    "theme_for_mode",
]

LIGHT_THEME_NAME = "broca-light"
DARK_THEME_NAME = "broca-dark"
#: 探测失败且没有任何记录时的落点（计划 G7 / F4：无记录则 dark）。
DEFAULT_THEME_NAME = DARK_THEME_NAME
#: 私有变量前缀。用前缀而不是「逐个比对黑名单」——这样与 Textual 命名空间
#: 的交集在**语法上**就不可能非空。
PRIVATE_VARIABLE_PREFIX = "broca-"


# ---------------------------------------------------------------------------
# 调色板（唯一出现颜色字面量的地方）
# ---------------------------------------------------------------------------

#: Tailwind slate 灰阶；light 主题用它，dark 主题整体反向（见 ``_reverse_scale``）。
_GRAY = {
    "50": "#f8fafc",
    "100": "#f1f5f9",
    "200": "#e2e8f0",
    "300": "#cbd5e1",
    "400": "#94a3b8",
    "500": "#64748b",
    "600": "#475569",
    "700": "#334155",
    "800": "#1e293b",
    "900": "#0f172a",
}

#: Tailwind sky 主色阶；两种主题共用（sky 在深底上依然可读，反向后反而失真）。
_PRIMARY = {
    "50": "#f0f9ff",
    "100": "#e0f2fe",
    "200": "#bae6fd",
    "300": "#7dd3fc",
    "400": "#38bdf8",
    "500": "#0ea5e9",
    "600": "#0284c7",
    "700": "#0369a1",
    "800": "#075985",
    "900": "#0c4a6e",
}


def _reverse_scale(scale: Mapping[str, str]) -> dict[str, str]:
    """把色阶整体反向：``50 ↔ 900``、``100 ↔ 800`` …

    这样 `.tcss` 里「浅底深字」的写法（``background: $broca-gray-50`` +
    ``color: $broca-gray-800``）在 dark 主题下自动变成「深底浅字」，
    不需要给每条规则写第二份样式（TCSS 没有 `@media`，也没有条件声明）。
    """
    keys = list(scale.keys())
    values = list(scale.values())
    return {key: values[-1 - index] for index, key in enumerate(keys)}


def _scaled(prefix: str, scale: Mapping[str, str]) -> dict[str, str]:
    return {f"{prefix}{key}": value for key, value in scale.items()}


#: 与主题无关的尺寸/字号/圆角/布局常量（两种主题完全一致）。
_METRICS: dict[str, str] = {
    "broca-space-1": "1",
    "broca-space-2": "2",
    "broca-space-3": "3",
    "broca-space-4": "4",
    "broca-fs-xs": "10",
    "broca-fs-sm": "12",
    "broca-fs-base": "14",
    "broca-fs-lg": "16",
    "broca-fs-xl": "18",
    "broca-fs-2xl": "22",
    "broca-radius": "2",
    "broca-radius-sm": "1",
    "broca-radius-md": "2",
    "broca-radius-lg": "4",
    "broca-header-height": "3",
    "broca-input-height": "6",
    # 侧栏（聊天页左右两栏 + 设置页导航）宽度：占父容器列数的 20%。
    # 为什么不写死列数：终端宽度差异极大（80~300 列），固定 26 列在宽终端上只占
    # 13%、窄终端上占 30%，比例失去意义。百分比让宽屏侧栏更宽（200 列 → 40 列）。
    "broca-sidebar-width": "20%",
    # 百分比在窄终端会退化（90 列 → 18 列，Agent 卡片会被挤成一列文字），
    # 因此给一个列数下限兜底；`.sidebar` / `#settings-nav` 用 `min-width` 引用它。
    "broca-sidebar-min-width": "22",
}


@dataclass(frozen=True)
class TokenSet:
    """一套主题的语义色 + 私有变量。

    Attributes:
        name: 注册进 Textual 的主题名（``broca-light`` / ``broca-dark``）。
        dark: 是否深色主题（影响 Textual 生成变量的明暗方向与滚动条）。
        native: 交给 ``Theme(...)`` 构造参数的语义色（Textual 据此生成 ~170 个变量）。
        extras: 注入 ``Theme(variables=...)`` 的 TUI 私有变量（``broca-*``）。
    """

    name: str
    dark: bool
    native: Mapping[str, str]
    extras: Mapping[str, str] = field(default_factory=dict)

    def variables(self) -> dict[str, str]:
        """返回可直接喂给 ``Theme(variables=...)`` 的字典（不含 ``$`` 前缀）。"""
        return dict(self.extras)


def _metrics() -> dict[str, str]:
    return dict(_METRICS)


# ---------------------------------------------------------------------------
# 布局断点（按终端「列」而不是照搬 Web 的 17rem 比例）
# ---------------------------------------------------------------------------

LAYOUT_TIER_WIDE = "wide"
LAYOUT_TIER_MEDIUM = "medium"
LAYOUT_TIER_NARROW = "narrow"


@dataclass(frozen=True)
class LayoutBreakpoints:
    """三档布局的列数断点——**唯一来源**。

    为什么按「列」而不是 Web 的 ``17rem / 1fr / 17rem``：终端 1 列 = 1 字符宽，
    rem 比例换算到 80 列会把中栏压到 48 列，「执行摘要」折成竖排不可读（G1 / F1）。
    因此改成三档硬断点，并且**只有这里**允许出现 120 / 100 这两个数字：
    ``app.tcss`` 没有 ``@media``（TCSS 不支持），``screens/chat.py`` 也不得硬编码。

    Attributes:
        wide: ``>= wide`` 列 → 三栏同显（左右固定栏宽，中栏吃剩余）。
        medium: ``>= medium`` 且 ``< wide`` 列 → 中栏 + 左栏（右栏靠快捷键呼出）。
    """

    wide: int = 120
    medium: int = 100

    def tier(self, columns: int) -> str:
        """返回列数所属档位（``wide`` / ``medium`` / ``narrow``）。"""
        if columns >= self.wide:
            return LAYOUT_TIER_WIDE
        if columns >= self.medium:
            return LAYOUT_TIER_MEDIUM
        return LAYOUT_TIER_NARROW

    def left_visible(self, columns: int) -> bool:
        """该档位下左栏（Agent 侧栏）默认是否可见。

        ``narrow`` 档默认单栏，但快捷键仍可把左栏叫出来——所以这里只回答「默认值」，
        「当前是否可见」由 ``ChatScreen`` 自己持有（用户手动开合优先）。
        """
        return self.tier(columns) != LAYOUT_TIER_NARROW

    def right_visible(self, columns: int) -> bool:
        """该档位下右栏（信息侧栏）默认是否可见（只有 ``wide`` 档默认显示）。"""
        return self.tier(columns) == LAYOUT_TIER_WIDE


#: 全局唯一实例：`screens/chat.py` 与测试都引用它，不各自写数字。
LAYOUT_BREAKPOINTS = LayoutBreakpoints()


LIGHT_TOKENS = TokenSet(
    name=LIGHT_THEME_NAME,
    dark=False,
    native=MappingProxyType(
        {
            "primary": _PRIMARY["500"],
            "secondary": _GRAY["500"],
            "accent": "#6366f1",
            "warning": "#f59e0b",
            "error": "#ef4444",
            "success": "#10b981",
            "foreground": _GRAY["800"],
            "background": _GRAY["50"],
            "surface": "#ffffff",
            "panel": _GRAY["100"],
        }
    ),
    extras=MappingProxyType(
        {
            **_scaled("broca-gray-", _GRAY),
            **_scaled("broca-primary-", _PRIMARY),
            **_metrics(),
            "broca-info": _PRIMARY["500"],
            # 消息类型色：浅底 + 饱和边框 + 深字
            "broca-msg-user-bg": "#eff6ff",
            "broca-msg-user-border": "#3b82f6",
            "broca-msg-user-text": "#1e40af",
            "broca-msg-agent-bg": "#f0fdf4",
            "broca-msg-agent-border": "#22c55e",
            "broca-msg-agent-text": "#166534",
            "broca-msg-tool-bg": "#faf5ff",
            "broca-msg-tool-border": "#a855f7",
            "broca-msg-tool-text": "#6b21a8",
            "broca-msg-system-bg": _GRAY["100"],
            "broca-msg-system-border": _GRAY["300"],
            "broca-msg-system-text": _GRAY["500"],
            "broca-msg-error-bg": "#fef2f2",
            "broca-msg-error-border": "#ef4444",
            "broca-msg-error-text": "#991b1b",
            # 状态软色（连接态文字 / 分类标签 / DAG 卡片底色）
            "broca-success-soft": "#bbf7d0",
            "broca-warning-soft": "#fde68a",
            "broca-success-soft-bg": "#f0fdf4",
            "broca-warning-soft-bg": "#fef3c7",
            "broca-warning-soft-text": "#92400e",
            "broca-error-soft-bg": "#fef2f2",
            # 主色/警告/危险底上的文字
            "broca-on-accent": "#ffffff",
        }
    ),
)

DARK_TOKENS = TokenSet(
    name=DARK_THEME_NAME,
    dark=True,
    native=MappingProxyType(
        {
            "primary": _PRIMARY["400"],
            "secondary": _GRAY["400"],
            "accent": "#818cf8",
            "warning": "#fbbf24",
            "error": "#f87171",
            "success": "#34d399",
            "foreground": _GRAY["100"],
            "background": _GRAY["900"],
            "surface": _GRAY["800"],
            "panel": _GRAY["700"],
        }
    ),
    extras=MappingProxyType(
        {
            # 灰阶反向：沿用 `.tcss` 里「浅底深字」的写法即可得到深色主题
            **_scaled("broca-gray-", _reverse_scale(_GRAY)),
            **_scaled("broca-primary-", _PRIMARY),
            **_metrics(),
            "broca-info": _PRIMARY["400"],
            # 消息类型色：深底 + 饱和边框 + 浅字
            "broca-msg-user-bg": "#172554",
            "broca-msg-user-border": "#3b82f6",
            "broca-msg-user-text": "#bfdbfe",
            "broca-msg-agent-bg": "#052e16",
            "broca-msg-agent-border": "#22c55e",
            "broca-msg-agent-text": "#bbf7d0",
            "broca-msg-tool-bg": "#2e1065",
            "broca-msg-tool-border": "#a855f7",
            "broca-msg-tool-text": "#e9d5ff",
            "broca-msg-system-bg": _GRAY["800"],
            "broca-msg-system-border": _GRAY["700"],
            "broca-msg-system-text": _GRAY["400"],
            "broca-msg-error-bg": "#450a0a",
            "broca-msg-error-border": "#f87171",
            "broca-msg-error-text": "#fecaca",
            "broca-success-soft": "#86efac",
            "broca-warning-soft": "#fcd34d",
            "broca-success-soft-bg": "#052e16",
            "broca-warning-soft-bg": "#78350f",
            "broca-warning-soft-text": "#fde68a",
            "broca-error-soft-bg": "#450a0a",
            "broca-on-accent": "#0f172a",
        }
    ),
)

#: 内置主题集合（顺序即设置屏里的展示顺序）。
_TOKEN_SETS: tuple[TokenSet, ...] = (LIGHT_TOKENS, DARK_TOKENS)


def build_theme(tokens: TokenSet) -> Theme:
    """把一套 token 装配成 Textual ``Theme``（原生语义走构造参数，私有走 ``variables``）。"""
    return Theme(
        name=tokens.name,
        dark=tokens.dark,
        variables=tokens.variables(),
        **dict(tokens.native),
    )


def builtin_themes() -> dict[str, Theme]:
    """返回 ``{主题名: Theme}``，供 ``App.register_theme`` 批量注册。"""
    return {tokens.name: build_theme(tokens) for tokens in _TOKEN_SETS}


def token_sets() -> tuple[TokenSet, ...]:
    """内置 token 集合（设置屏/测试用）。"""
    return _TOKEN_SETS


def theme_for_mode(mode: str | None) -> str:
    """把 ``light`` / ``dark`` 映射成主题名；无法识别回落默认主题。"""
    if mode == "light":
        return LIGHT_THEME_NAME
    if mode == "dark":
        return DARK_THEME_NAME
    return DEFAULT_THEME_NAME


def private_variable_names() -> frozenset[str]:
    """全部 TUI 私有变量名（无 ``$`` 前缀）。

    取值来自**两套主题的并集**：只在一套里定义的变量会在另一套下变成未定义，
    而 ``test_two_themes_registered_with_identical_key_sets`` 会把这种漂移钉死。
    """
    return frozenset(key for tokens in _TOKEN_SETS for key in tokens.extras)


def default_variable_defaults() -> dict[str, str]:
    """``App.get_theme_variable_defaults()`` 的兜底值。

    作用：即使当前主题不是 ``broca-*``（例如主题还没切过来、或插件注册了第三方主题），
    ``$broca-*`` 也不会变成「未定义变量」导致整份样式表解析失败。
    兜底值取 light 主题——最坏情况是「深色窗口里有一块浅色块」，
    而不是启动崩溃（G7 / F4 的同一个降级原则）。
    """
    return dict(LIGHT_TOKENS.extras)
