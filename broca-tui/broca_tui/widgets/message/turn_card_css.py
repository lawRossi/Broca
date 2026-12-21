"""TurnCard 的 DEFAULT_CSS（从 turn_card.py 抽出，400 行样式）。

样式与渲染逻辑分开，改配色/间距时不必在千行文件里滚动。
"""

TURN_CARD_CSS = """
    TurnCard {
        height: auto;
        margin: 0 2 2 2;
        padding: 1 2;
        border-left: solid $broca-primary-500;
        background: $broca-gray-100;
    }

    TurnCard.consecutive-agent {
        margin: 0 2 2 2;
    }

    TurnCard.status-completed {
        border-left: solid $broca-gray-500;
    }

    TurnCard.status-error {
        border-left: solid $error;
    }

    TurnCard.status-active {
        border-left: solid $broca-primary-500;
    }

    .turn-card-header {
        height: auto;
        margin-bottom: 0;
        padding: 0;
    }

    .turn-header-spacer {
        width: 1fr;
        height: auto;
    }

    .turn-completion-time {
        color: $broca-gray-500;
        margin: 0 1;
    }

    .turn-duration {
        margin: 0 0 0 1;
    }

    .turn-status-dot {
        text-style: bold;
        margin-right: 1;
    }

    .turn-status-dot.active {
        color: $broca-primary-500;
    }

    .turn-status-dot.completed {
        color: $broca-gray-500;
    }

    .turn-status-dot.error {
        color: $error;
    }

    .turn-agent-name {
        text-style: bold;
        color: $text;
        width: auto;
    }

    .turn-sequence {
        color: $broca-gray-500;
        margin-left: 1;
    }

    .turn-sep {
        color: $broca-gray-700;
    }

    .turn-status-text {
        text-style: bold;
        margin: 0 1 0 0;
    }

    .turn-status-text.active {
        color: $broca-primary-500;
    }

    .turn-status-text.completed {
        color: $broca-gray-500;
    }

    .turn-status-text.error {
        color: $error;
    }

    .turn-duration {
        color: $broca-gray-500;
    }

    /* 区域左侧竖线 + 底部隔线 */
    .section-accent {
        height: auto;
        border-left: solid $broca-gray-700;
        border-bottom: solid $broca-gray-700;
        padding: 0 0 0 1;
        margin: 1 0 0 0;
    }

    .accent-user {
        border-left: solid $broca-gray-500;
    }

    .accent-tool {
        border-left: solid $warning;
    }

    .accent-agent {
        border-left: solid $broca-primary-500;
    }

    .accent-error {
        border-left: solid $error;
    }

    .turn-error-text {
        color: $error;
        height: auto;
        width: 1fr;
    }

    .turn-error-text.error-default {
        color: $error;
    }

    .turn-error-text.error-warning {
        color: $warning;
    }

    .turn-error-text.error-critical {
        color: $error-darken-2;
        text-style: bold;
    }

    .turn-recovery-hint {
        height: auto;
        width: 1fr;
        color: $error;
        margin-top: 1;
    }

    .turn-user-message {
        height: auto;
        padding: 0;
        margin: 2 0 0 0;
    }

    .turn-user-icon {
        color: $broca-gray-500;
    }

    .turn-user-text {
        color: $text;
        width: 1fr;
    }

    .turn-user-msg-content {
        height: auto;
        width: 1fr;
    }

    /* 附件 chips（与明细模式 .message-card-files 同色阶，两处观感一致） */
    .turn-user-files {
        width: 1fr;
        height: auto;
        color: $broca-gray-700;
    }

    .turn-user-msg-content.collapsed {
        max-height: 6;
        overflow: hidden;
    }

    .turn-summary-section {
        height: auto;
        padding: 0;
        margin: 0;
    }

    .turn-summary-title {
        color: $broca-gray-500;
        text-style: bold;
        margin-bottom: 0;
        margin-top: 0;
    }

    .turn-summary-row {
        height: auto;
        padding: 0 0 0 1;
    }

    .turn-summary-label {
        color: $broca-gray-500;
        width: 20;
    }

    .turn-summary-value {
        color: $text;
        width: 1fr;
    }

    .turn-current-call {
        height: auto;
        width: 1fr;
        margin: 1 0 0 0;
        align: left middle;
        padding: 1 1;
        /* 半透明警告底：Textual 支持 `$var N%` 语法，不必写死 rgba 字面量 */
        background: $warning 10%;
        border: none;
    }

    .turn-current-call-label {
        height: auto;
        width: auto;
        color: $broca-gray-500;
        margin: 0 0 0 0;
    }

    .turn-current-call-tool {
        height: auto;
        width: auto;
        color: $text;
        margin: 0 1 0 0;
        text-style: bold;
    }

    /* 当前调用的目标路径（文件类工具才有；属于这一次调用的上下文，不是累计统计） */
    .turn-current-call-path {
        height: auto;
        width: 1fr;
        color: $broca-gray-500;
    }

    .turn-reasoning-toggle {
        color: $warning;
        text-style: bold;
    }

    .turn-reasoning-toggle:hover {
        text-style: bold underline;
    }

    .turn-reasoning-content {
        height: auto;
        background: transparent;
        border-left: solid $warning;
        padding: 1;
        margin: 1 0;
    }

    .turn-reasoning-text {
        color: $warning;
        text-style: italic;
    }

    .turn-undo-container {
        dock: bottom;
        height: auto;
        align-horizontal: right;
        margin: 0;
        padding: 0 1;
    }

    Button.turn-undo-button {
        width: auto;
        height: auto;
        min-width: 0;
        min-height: 0;
        padding: 0 1;
        margin: 0;
        background: transparent;
        color: $broca-gray-500;
        border: none;
        text-style: none;
    }

    App.-kbd-nav Button.turn-undo-button:focus {
        text-style: none;
        background: transparent;
        border: none;
    }

    Button.turn-undo-button:hover {
        color: $error;
        text-style: bold;
        background: transparent;
    }

    .turn-todo-list {
        height: auto;
        padding: 0 0 0 0;
        border-left: solid $warning;
    }

    #changed-files-summary {
        color: $text;
    }

    #changed-files-summary:hover {
        text-style: bold underline;
    }

    .changed-files-detail {
        height: auto;
        margin: 0 0 0 2;
        padding: 1 1;
        border-left: solid $warning;
        background: $warning 6%;
    }

    #changed-files-detail-text {
        color: $text;
    }

    #changed-files-detail Label {
        height: auto;
    }

    #changed-files-detail Label:hover {
        text-style: bold underline;
    }

    .cf-file-btn {
        width: 1fr;
        height: auto;
        min-width: 0;
        min-height: 0;
        padding: 0 1;
        margin: 0;
        background: transparent;
        border: none;
        text-style: none;
        color: $text;
    }

    .cf-file-btn:hover {
        text-style: bold underline;
        background: transparent;
        border: none;
    }

    App.-kbd-nav .cf-file-btn:focus {
        text-style: none;
        background: transparent;
        border: none;
    }

    .cf-group-label {
        text-style: bold;
        margin-top: 1;
    }

    .cf-added-label {
        color: $success-darken-1;
    }

    .cf-deleted-label {
        color: $error-darken-1;
    }

    .cf-modified-label {
        color: $warning-darken-1;
    }

    .turn-tool-stats {
        color: $text;
        /* width 必须显式吃满剩余列：Label 默认 ``width: auto`` 会按**单行**内禀宽度
           撑开，工具名一多就横向溢出卡片（``overflow-x: hidden`` 把尾巴裁掉），
           既看不见也不换行。``1fr`` + 默认 ``text-wrap: wrap`` → 超宽自动折行。 */
        width: 1fr;
    }

    .turn-todo-item {
        height: auto;
        margin: 0 0 0 2;
        /* 同 ``.turn-tool-stats``：任务名常常是一整句，``width: auto`` 会按单行内禀
           宽度撑出卡片外被裁掉。``1fr`` 让它按容器宽度折行（Label 默认 wrap）。 */
        width: 1fr;
    }

    .turn-response-section {
        height: auto;
        padding: 0;
        margin: 0;
    }

    .turn-response-icon {
        color: $broca-primary-500;
        /* 图标独占一行、不拉伸，正文在其下方满宽（见 turn_card.py 回复区域注释：
           并排会在正文左侧留下可被拖拽命中的空洞，导致选区跳到回复顶端）。 */
        width: auto;
        height: auto;
    }

    .turn-response-content {
        height: auto;
        width: 1fr;
    }

    .turn-response-content.collapsed {
        max-height: 25;
        overflow: hidden;
    }

    /* 折叠时把**正文自身**也截到 25 行：只裁父容器的话 SelectableStatic 仍按满高渲染
       （79 行），拖到「展开全部」会得到 `Selection(start, None)` → 复制出被折叠掉的
       隐藏内容。把子控件自身高度也压到 25 行，选区的「到末尾」就落在可见范围里。 */
    .turn-response-content.collapsed #response-text {
        max-height: 25;
        overflow: hidden;
    }

    .turn-fold-label {
        height: auto;
        color: $broca-gray-500;
        text-style: none;
        padding: 0 1;
        margin: 0 0 0 3;
        opacity: 0.6;
    }

    .turn-fold-label:hover {
        text-style: none;
        opacity: 1;
    }
    """
