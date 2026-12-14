"""Agent 配置弹窗的样式（从 `agent_config.py` 抽出，守 ≤500 行门禁）。

对齐 Web `AgentConfigDialog.vue` 的布局细节：

- **分区 = 卡片**：`round` 边框 + 卡片底色（`$panel`，等价 Web 的 `--broca-color-surface-raised`：
  light `#f1f5f9` / dark `#334155`）+ 内边距；
- **标题 = chip 色块 + 标题文本**（Web 是 22×22 圆角色块 + `<h4>` 文本，终端用 3 列色块近似）；
- **字段 = 标签在上 + 控件在下**，LLM / 基本信息 / 持久化记忆 / 压缩 用两列栅格；
- **行为开关 = 标签左、控件右**（Web `__row` 的 `space-between`）；
- **Tools/Skills 的「全选 / 全不选」是标签行右端的无边框文本按钮**（Web 是 `text` 按钮）。

颜色/尺寸一律引用 `theme/tokens.py` 的变量，不写 hex（`test_color_literals_only_in_tokens`）。
"""

from __future__ import annotations

AGENT_CONFIG_CSS = """
AgentConfigDialog .dialog {
    /* 弹窗占满可用高度：7 张卡片整体滚动，不砍分区 */
    width: 1fr;
    height: 1fr;
    max-width: 110;
    max-height: 100%;
    margin: 1 2;
}

AgentConfigDialog #config-scroll {
    /* Web 的滚动容器本身没有边框：卡片自带边界 */
    height: 1fr;
    padding: 0 1;
}

AgentConfigDialog #config-error {
    /* 与 Web 同位置：标题下方、第一张卡片上方。默认隐藏 —— Web 无错误时整段不渲染，
       这里同样不占位（`_set_error` 在有文案时才把 display 打开）。 */
    color: $error;
    height: 1;
    margin: 0 1;
    display: none;
}

/* ===== 分区卡片 ===== */

AgentConfigDialog .config-section {
    height: auto;
    margin: 0 0 1 0;
    padding: 0 1;
    border: round $broca-gray-400;
    background: $panel;
}

AgentConfigDialog .config-section-header {
    height: auto;
    align: left middle;
    margin: 0 0 1 0;
}

AgentConfigDialog .config-chip {
    /* emoji 是双宽，chip 至少 3 列才留得住右边距 */
    width: 3;
    height: 1;
    text-align: center;
    margin: 0 1 0 0;
    background: $broca-primary-600 14%;
}

AgentConfigDialog .config-chip.chip-info {
    background: $broca-info 14%;
}

AgentConfigDialog .config-chip.chip-accent {
    background: $accent 14%;
}

AgentConfigDialog .config-chip.chip-success {
    background: $success 14%;
}

AgentConfigDialog .config-chip.chip-error {
    background: $error 14%;
}

AgentConfigDialog .config-chip.chip-secondary {
    background: $broca-primary-400 14%;
}

AgentConfigDialog .config-section-title {
    width: 1fr;
    height: 1;
    padding: 0;
    text-style: bold;
    color: $broca-gray-900;
    text-wrap: nowrap;
    text-overflow: ellipsis;
}

/* ===== 字段：标签在上、控件在下 ===== */

AgentConfigDialog .config-stack {
    height: auto;
}

AgentConfigDialog .config-grid {
    /* 与 Web `__grid` 同构：两列、按行自动换行。用真栅格而不是横排，
       `display: none` 的条件字段不占格，后面的字段自动补位（否则同行字段会被拉宽）。 */
    layout: grid;
    grid-size: 2;
    grid-columns: 1fr 1fr;
    grid-rows: auto;
    grid-gutter: 0 1;
    height: auto;
}

AgentConfigDialog .config-field {
    width: 1fr;
    height: auto;
    margin: 0 0 1 0;
}

AgentConfigDialog .config-field-label {
    width: 1fr;
    height: 1;
    padding: 0;
    color: $broca-gray-700;
    text-wrap: nowrap;
    text-overflow: ellipsis;
}

AgentConfigDialog .config-field > .dialog-select {
    width: 1fr;
    margin: 0;
}

AgentConfigDialog .config-field > Input,
AgentConfigDialog .config-field > TextArea {
    width: 1fr;
}

/* ===== 行：标签左、控件右（Web `__row`） ===== */

AgentConfigDialog .config-row {
    height: auto;
    align: left middle;
    margin: 0 0 1 0;
}

AgentConfigDialog .config-row > Label {
    width: 1fr;
    height: 1;
    padding: 0;
    color: $broca-gray-700;
    text-wrap: nowrap;
    text-overflow: ellipsis;
}

AgentConfigDialog .config-row > Input {
    width: 16;
}

AgentConfigDialog .config-row > .dialog-select {
    width: 30;
    margin: 0;
}

/* ===== 标签行 + 右对齐的批量按钮（Web `__label-row`） ===== */

AgentConfigDialog .config-label-row {
    height: auto;
    align: left middle;
    margin: 0 0 1 0;
}

AgentConfigDialog .config-label-row > Label {
    width: 1fr;
    height: 1;
    padding: 0;
    color: $broca-gray-700;
    text-wrap: nowrap;
}

AgentConfigDialog .config-inline-buttons {
    width: auto;
    height: auto;
    align: right middle;
}

AgentConfigDialog .config-link-btn {
    /* Web 是 `text` 按钮：无边框、无最小宽度。不写回这三项，
       全局 `Button { min-width: 8; padding: 0 2 }` + 默认 `border: tall`
       会把它裁成只剩上下两条边的 `▔▔▁▁` 残边。 */
    border: none;
    height: 1;
    min-width: 0;
    width: auto;
    padding: 0 1;
    margin: 0 0 0 1;
    background: transparent;
    color: $broca-primary-600;
}

/* ===== 页脚：与 Web 同为「描边关闭 + 实心保存」 ===== */

AgentConfigDialog .dialog-actions-config > Button.config-save-btn {
    background: $broca-primary-600;
    color: $broca-on-accent;
    border: solid $broca-primary-700;
}

AgentConfigDialog .dialog-actions-config > Button.config-save-btn:hover {
    background: $broca-primary-700;
    border: solid $broca-primary-800;
}

/* ===== 多选框 / 文本域 ===== */

AgentConfigDialog .config-list {
    height: 8;
    margin: 0 0 1 0;
    border: solid $broca-gray-200;
}

AgentConfigDialog #config-mcp {
    /* Web rows=3：TextArea 的 tall 边框吃掉 2 行 */
    height: 5;
}

AgentConfigDialog #config-system-prompt {
    /* Web rows=6 */
    height: 8;
}

AgentConfigDialog #config-environment {
    /* Web rows=3 */
    height: 5;
}
"""
