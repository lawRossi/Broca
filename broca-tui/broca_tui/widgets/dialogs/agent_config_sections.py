"""Agent 配置弹窗的 7 个分区（compose 装配）。

结构对齐 Web `AgentConfigDialog.vue`（`packages/features/src/components/session/`）：

::

    ⚙️ LLM 配置           Provider | Model（两列栅格：标签在上、控件在下）
    👤 基本信息            Name | Role（只读）
    🛠️ 工具与技能          Tools/Skills（标签行右端「全选/全不选」+ 多选）· MCP JSON
    🎛️ 行为开关            8 行「标签左、控件右」
    🔌 运行环境            System Prompt Template（6 行）/ Environment（3 行，只读）
    🧠 持久化记忆配置       auto_extract + 4 个阈值（2×2 栅格）
    🗜️ 上下文压缩配置      strategy + 3 个阈值（两列，条件字段按策略显隐）

每个分区 = 一张卡片（`round` 边框 + 卡片底色 + 内边距），标题 = chip 色块 + 标题文本。
分区标题/emoji/配色的唯一真源是 :data:`AGENT_CONFIG_SECTIONS`，样式在
`widgets/dialogs/agent_config_css.py`。

从 `agent_config.py` 拆出，只为守住「每个源文件 ≤500 行」的门禁。
"""

from __future__ import annotations

from dataclasses import dataclass

from textual.app import ComposeResult
from textual.containers import Container, Horizontal, Vertical, VerticalScroll
from textual.widget import Widget
from textual.widgets import (
    Button,
    Input,
    Label,
    Select,
    SelectionList,
    Static,
    Switch,
    TextArea,
)

from broca_tui.widgets.dialogs.agent_config_form import (
    SKILL_LOADING_OPTIONS,
    STRATEGY_OPTIONS,
    TOOL_EXEC_OPTIONS,
)


@dataclass(frozen=True)
class ConfigSectionSpec:
    """一个分区的标题元数据（emoji / 标题文本 / chip 配色类）。"""

    section_id: str
    emoji: str
    title: str
    chip_class: str = ""


#: 7 个分区的顺序与标题（与 Web `<h4>` 的 chip emoji + 文本逐项对应）。
AGENT_CONFIG_SECTIONS: tuple[ConfigSectionSpec, ...] = (
    ConfigSectionSpec("section-llm", "⚙️", "LLM 配置"),
    ConfigSectionSpec("section-basic", "👤", "基本信息", "chip-info"),
    ConfigSectionSpec("section-tools", "🛠️", "工具与技能", "chip-accent"),
    ConfigSectionSpec("section-behavior", "🎛️", "行为开关"),
    ConfigSectionSpec("section-environment", "🔌", "运行环境", "chip-success"),
    ConfigSectionSpec("section-memory", "🧠", "持久化记忆配置", "chip-error"),
    ConfigSectionSpec("section-compact", "🗜️", "上下文压缩配置", "chip-secondary"),
)

#: 纯标题文本（emoji 在 chip 里）——测试与调用方只依赖这份顺序。
AGENT_CONFIG_SECTION_TITLES: tuple[str, ...] = tuple(
    spec.title for spec in AGENT_CONFIG_SECTIONS
)

#: 行为开关：(控件 id, 字段名, 展示文案)
BEHAVIOR_SWITCHES: tuple[tuple[str, str, str], ...] = (
    ("sw-interactive", "interactive", "Interactive"),
    ("sw-save-history", "save_history", "Save History"),
    ("sw-context-compression", "enable_context_compression", "启用上下文压缩"),
    ("sw-snapshot-tracking", "enable_snapshot_tracking", "快照跟踪（undo 恢复文件）"),
    ("sw-bash-security", "bash_security_check", "Bash 安全代码检查"),
)

#: 持久化记忆的 4 个阈值：(控件 id, 字段名, 展示文案)
MEMORY_FIELDS: tuple[tuple[str, str, str], ...] = (
    ("config-min-messages-init", "minimum_messages_to_init", "最小消息数(初始化)"),
    ("config-min-messages-update", "minimum_messages_between_update", "更新间隔消息数"),
    ("config-steps-between-updates", "steps_between_updates", "更新Step数"),
    ("config-freshness-days", "freshness_warning_days", "新鲜度告警天数"),
)


# --------------------------------------------------------------- 结构原语


def _field(
    label: str,
    control: Widget,
    *,
    field_id: str | None = None,
) -> Vertical:
    """一个字段：标签在上、控件在下（Web `__field`）。"""
    return Vertical(
        Label(label, classes="config-field-label"),
        control,
        classes="config-field",
        id=field_id,
    )


def _grid(*fields: Widget) -> Container:
    """两列栅格（Web `__grid`：`repeat(2, minmax(0, 1fr))`，字段超过 2 个自动换行）。

    用 Textual 的 `layout: grid`（`grid-size: 2`）而不是横排容器：横排不换行，
    弹窗里「记忆 4 个阈值」「压缩 5 个字段」就得拆成多个容器，而条件字段
    （`v-if` 显隐）一藏就会让同行字段被拉宽 —— Web 是「隐藏项不占格、后续项补位」，
    只有真正的栅格布局才是同一个语义。
    """
    return Container(*fields, classes="config-grid")


def _stack(*children: Widget) -> Vertical:
    """纵向堆叠（Web `__stack`）。"""
    return Vertical(*children, classes="config-stack")


def _row(label: str, control: Widget) -> Horizontal:
    """一行：标签居左、控件居右（Web `__row` 的 `space-between`）。"""
    return Horizontal(Label(label), control, classes="config-row")


def _batch_row(label: str, *buttons: Button) -> Horizontal:
    """标签行 + 右对齐的批量按钮（Web `__label-row`）。"""
    return Horizontal(
        Label(label),
        Horizontal(*buttons, classes="config-inline-buttons"),
        classes="config-label-row",
    )


def _section(spec: ConfigSectionSpec, *children: Widget) -> Vertical:
    """一张分区卡片：标题行（chip + 标题）+ 内容。"""
    chip_classes = "config-chip"
    if spec.chip_class:
        chip_classes = f"{chip_classes} {spec.chip_class}"
    return Vertical(
        Horizontal(
            Static(spec.emoji, classes=chip_classes),
            Label(spec.title, classes="config-section-title"),
            classes="config-section-header",
        ),
        *children,
        classes="config-section",
        id=spec.section_id,
    )


class AgentConfigSectionsMixin:
    """7 个分区的 compose 装配（由 :class:`AgentConfigDialog` 装配）。"""

    def compose(self) -> ComposeResult:
        agent_name = self._agent.get("name") or self._agent.get("agent_id") or "Agent"
        with Vertical(classes="dialog"):
            yield Label(f"Agent 配置详情 - {agent_name}", classes="dialog-title")
            # 与 Web 同位置：错误文案在标题下方、第一张卡片上方
            yield Static("", id="config-error")
            with VerticalScroll(id="config-scroll"):
                yield self._compose_llm_section()
                yield self._compose_basic_section()
                yield self._compose_tools_section()
                yield self._compose_behavior_section()
                yield self._compose_environment_section()
                yield self._compose_memory_section()
                yield self._compose_compact_section()
            with Horizontal(classes="dialog-actions dialog-actions-config"):
                # 与 Web 页脚同序：左「关闭」、右「保存」（primary）
                yield Button("关闭", id="btn-cancel", classes="cancel-btn")
                yield Button(
                    "保存",
                    id="btn-save",
                    variant="primary",
                    classes="config-save-btn",
                )

    # ------------------------------------------------------------ 7 个分区

    def _compose_llm_section(self) -> Vertical:
        return _section(
            AGENT_CONFIG_SECTIONS[0],
            _grid(
                _field(
                    "Provider",
                    Select(
                        [("加载中...", "")],
                        prompt="加载提供商...",
                        id="provider-select",
                        classes="dialog-select",
                        allow_blank=True,
                    ),
                ),
                _field(
                    "Model",
                    Select(
                        [("加载中...", "")],
                        prompt="加载模型...",
                        id="model-select",
                        classes="dialog-select",
                        allow_blank=True,
                        disabled=True,
                    ),
                ),
            ),
        )

    def _compose_basic_section(self) -> Vertical:
        form = self._form
        return _section(
            AGENT_CONFIG_SECTIONS[1],
            _grid(
                # Name / Role 只读（与 Web `readonly` 等价）：Textual 的 Input 没有
                # read_only，用 disabled 表达；标签不再写「（只读）」后缀。
                _field(
                    "Name",
                    Input(str(form.get("name") or ""), id="config-name", disabled=True),
                ),
                _field(
                    "Role",
                    Input(str(form.get("role") or ""), id="config-role", disabled=True),
                ),
            ),
        )

    def _compose_tools_section(self) -> Vertical:
        return _section(
            AGENT_CONFIG_SECTIONS[2],
            _stack(
                _batch_row(
                    "Tools",
                    Button("全选", id="btn-tools-all", classes="config-link-btn"),
                    Button("全不选", id="btn-tools-none", classes="config-link-btn"),
                ),
                SelectionList[str](id="config-tools", classes="config-list"),
                _batch_row(
                    "Skills",
                    Button("全选", id="btn-skills-all", classes="config-link-btn"),
                    Button("全不选", id="btn-skills-none", classes="config-link-btn"),
                ),
                SelectionList[str](id="config-skills", classes="config-list"),
                _field(
                    "MCP Servers（JSON）",
                    TextArea(str(self._form.get("mcp_servers") or ""), id="config-mcp", placeholder="[]"),
                ),
            ),
        )

    def _compose_behavior_section(self) -> Vertical:
        form = self._form
        rows: list[Widget] = [
            _row(
                label,
                Switch(value=bool(form.get(field)), id=widget_id),
            )
            for widget_id, field, label in BEHAVIOR_SWITCHES
        ]
        # 「留空 = 跟随全局」用占位文案表达（Web 是 placeholder="全局"），标签不再带后缀
        rows.append(
            _row(
                "工具执行方式",
                Select(
                    list(TOOL_EXEC_OPTIONS),
                    prompt="全局",
                    id="sel-tool-exec-mode",
                    classes="dialog-select",
                    allow_blank=True,
                ),
            )
        )
        rows.append(
            _row(
                "最大并行工具数",
                Input(
                    ""
                    if form.get("max_parallel_tools") is None
                    else str(form.get("max_parallel_tools")),
                    id="config-max-parallel",
                    placeholder="全局",
                ),
            )
        )
        rows.append(
            _row(
                "Skill 加载模式",
                Select(
                    list(SKILL_LOADING_OPTIONS),
                    id="sel-skill-loading-mode",
                    classes="dialog-select",
                    allow_blank=False,
                ),
            )
        )
        return _section(AGENT_CONFIG_SECTIONS[3], _stack(*rows))

    def _compose_environment_section(self) -> Vertical:
        form = self._form
        return _section(
            AGENT_CONFIG_SECTIONS[4],
            _stack(
                _field(
                    "System Prompt Template",
                    TextArea(str(form.get("system_prompt_template") or ""), id="config-system-prompt"),
                ),
                _field(
                    "Environment",
                    TextArea(
                        str(form.get("environment") or ""),
                        id="config-environment",
                        read_only=True,
                    ),
                ),
            ),
        )

    def _compose_memory_section(self) -> Vertical:
        memory = self._form.get("persistent_memory_config") or {}
        fields = [
            _field(label, Input(
                "" if memory.get(field) is None else str(memory.get(field)),
                id=widget_id,
            ))
            for widget_id, field, label in MEMORY_FIELDS
        ]
        # 2×2 栅格：4 个阈值在同一个栅格里自动换行（与 Web 的单个 `__grid` 等价）
        return _section(
            AGENT_CONFIG_SECTIONS[5],
            _row(
                "自动提取 (Auto Extract)",
                Switch(value=bool(memory.get("auto_extract")), id="sw-auto-extract"),
            ),
            _grid(*fields),
        )

    def _compose_compact_section(self) -> Vertical:
        compact = self._form.get("compact_config") or {}
        sliding = Input(
            ""
            if compact.get("sliding_window_turns") is None
            else str(compact.get("sliding_window_turns")),
            id="compact-sliding-turns",
        )
        keep = Input(
            ""
            if compact.get("keep_steps") is None
            else str(compact.get("keep_steps")),
            id="compact-keep-steps",
        )
        # 与 Web 同构：5 个字段在同一栅格里按 2 列流动，
        # `row-sliding-turns` / `row-keep-steps` 互斥（`display: none` 的项不占格，
        # 后面的字段自动补位），因此两种策略下都恰好是 2 行 × 2 列。
        return _section(
            AGENT_CONFIG_SECTIONS[6],
            _grid(
                _field(
                    "压缩策略",
                    Select(
                        list(STRATEGY_OPTIONS),
                        id="compact-strategy",
                        classes="dialog-select",
                        allow_blank=False,
                    ),
                ),
                _field(
                    "滑动窗口保留 Turn 数",
                    sliding,
                    field_id="row-sliding-turns",
                ),
                _field(
                    "触发截断 Token 阈值",
                    Input(
                        ""
                        if compact.get("session_trunc_threshold") is None
                        else str(compact.get("session_trunc_threshold")),
                        id="compact-trunc-threshold",
                    ),
                ),
                _field(
                    "截断百分比",
                    Input(
                        ""
                        if compact.get("session_trunc_percentage") is None
                        else str(compact.get("session_trunc_percentage")),
                        id="compact-trunc-percentage",
                    ),
                ),
                _field(
                    "保留最近 Step 数",
                    keep,
                    field_id="row-keep-steps",
                ),
            ),
        )
