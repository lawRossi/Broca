"""``MessageCard``（明细模式）的 TCSS。

单独一份的原因与 ``turn_card_css.py`` 相同：样式表本身就有 100+ 行，
留在组件文件里会撞上 ``tests/test_architecture.py`` 的 500 行门禁。
"""

from __future__ import annotations

__all__ = ["MESSAGE_CARD_CSS"]

MESSAGE_CARD_CSS = """
    MessageCard {
        width: 1fr;
        height: auto;
        margin: 0 0 1 0;
        padding: 1 1;
        border-left: solid $secondary;
        /* 卡片底色 = 中性 surface（Web ``MessageItem.vue`` 的
           ``background: var(--broca-color-surface)``），**只靠左侧 4px 强调边**
           区分消息家族。以前每个家族整卡铺一层淡彩底（``broca-msg-*-bg``：
           浅蓝 / 浅绿 / 浅紫 / 浅红），一屏几十条消息就是一块彩色马赛克，
           与 Web 的观感差得很远 —— 明细模式要的是「同一张纸上的分段」，不是
           一张张彩色便签。 */
        background: $surface;
    }
    /* 边框用**原生语义色**（$primary/$success/...）而不是 broca-msg-*-border：
       后者的 light/dark 取值相同，会让「切主题必须换色」的门禁失守
       （tests/test_settings_theme.py::test_theme_switch_repaints_all_regions）。
       用户消息额外抬高一档底色（``$panel``），对齐 Web 的 ``surface-raised``：
       底色仍是中性灰阶，只是比 agent / tool 的卡片「厚」一层，用来标出说话方向。 */
    MessageCard.message-user {
        border-left: solid $primary;
        background: $panel;
    }
    MessageCard.message-agent {
        border-left: solid $success;
    }
    MessageCard.message-tool {
        border-left: solid $warning;
    }
    MessageCard.message-error {
        border-left: solid $error;
    }
    MessageCard.message-system {
        border-left: solid $broca-gray-400;
    }
    /* 简洁模式时间线里的「独立消息卡」（错误 / 系统通告）和 TurnCard 混排在同一列
       （`#turn-area`），两者必须共用同一套外边距与内边距。以前这里沿用明细模式的
       `margin: 0 0 1 0` + `padding: 1 1`，结果单独一条系统消息的卡片左右边缘比 turn
       卡片各宽出 2 列、正文起点偏出 3 列（`x=0 / 正文 2` vs `x=2 / 正文 5`）—— 一屏上
       就是几条没对齐的长条。明细模式单独成列，保持更窄的横向留白以容纳更多消息。 */
    MessageCard.timeline-card {
        margin: 0 2 2 2;
        padding: 1 2;
    }

    MessageCard .message-card-header {
        height: auto;
        width: 1fr;
    }
    MessageCard .message-card-icon {
        width: auto;
        padding: 0 1 0 0;
    }
    MessageCard .message-card-title {
        width: auto;
        color: $broca-gray-900;
        text-style: bold;
    }
    MessageCard .message-card-meta {
        width: auto;
        color: $broca-gray-600;
        padding: 0 0 0 1;
    }
    MessageCard .message-card-spacer {
        width: 1fr;
    }
    /* 分区块：折叠开关是行内小按钮，展开后的内容是缩进正文。 */
    MessageCard .message-card-section {
        width: 1fr;
        height: auto;
        margin: 0 0 0 1;
    }
    /* 参数 / 结果 / diff 是「工具区」的二级分区：父级 #message-tool-section 已经缩进
       1 列，再叠一次 .message-card-section 的 margin-left 1，就会比「思考」正文多出
       一列（参数/结果 4+2 vs 思考 3+2）。这里把二级分区的横向缩进清零，
       让三者的折叠按钮与正文都和「思考」严格同列。 */
    MessageCard #message-params-section,
    MessageCard #message-result-section,
    MessageCard #message-diff-section,
    MessageCard #tool-custom {
        margin: 0;
    }
    MessageCard .message-card-section-static {
        width: 1fr;
        height: auto;
        color: $broca-gray-700;
        padding: 0 0 0 2;
    }
    MessageCard .message-card-tool-head {
        width: 1fr;
        height: auto;
        color: $broca-gray-900;
    }
    MessageCard .message-card-error-text {
        width: 1fr;
        height: auto;
        color: $error;
    }
    MessageCard .message-card-recovery-hint {
        width: 1fr;
        height: auto;
        color: $broca-gray-700;
    }
    MessageCard .message-card-files {
        width: 1fr;
        height: auto;
        color: $broca-gray-700;
    }
    MessageCard .message-card-body {
        width: 1fr;
        height: auto;
    }
    /* 折叠开关（▶ 思考 / ▶ 参数 / ▶ 结果 / 查看 diff）是行内小按钮。
       选择器**必须**带 `Button` 类型：Textual 内置的 `Button.-style-default` /
       `Button.-style-default:hover` 的特异性是 (0,1,1) / (0,2,1)，与
       `MessageCard .section-toggle` / `...:hover` **完全相同**，只是源序靠后 →
       base 的 `background` / `border` 被内置样式吞掉（灰底不生效、还多出上下
       tall 边框），而 `:hover` 的 `color` 因为是 (0,2,1) 又反过来压过内置的
       **非** hover color。两者叠加出来的 hover 组合是
       「内置的 `$surface-darken-1` 深底 + 我们的 `$broca-primary-700` 深蓝字」，
       深色主题下对比度不足 1.5:1 —— 也就是用户报的「hover 之后文字看不见」。
       加 `Button` 把特异性抬到 (0,1,2) / (0,2,2)，两层都稳赢内置样式，
       不再依赖源序（靠源序的写法换个 Textual 版本就会再次翻转）。 */
    MessageCard Button.section-toggle {
        width: auto;
        min-width: 6;
        height: 1;
        border: none;
        background: $broca-gray-100;
        color: $broca-gray-700;
        margin: 0 1 0 0;
    }
    /* hover 底色用**半透明主色**：它按当前卡片底色混合，light 得到浅蓝、
       dark 得到深蓝，两种主题都不会出现「浅底浅字」；文字用 `$text-primary`
       （Textual 按背景明度派生：light #096C99 / dark #7BD3FA），两边对比度都 > 4.5。
       不要写回 `$broca-primary-100` + `$broca-primary-700`：sky 色板**不随主题反向**
       （`tests/test_settings_theme.py` 把 `broca-primary-N` 钉为跨主题不变），
       那对颜色只在浅色主题下成立。 */
    MessageCard Button.section-toggle:hover {
        background: $primary 12%;
        color: $text-primary;
        /* 必须显式写 border：`Button.-style-default:hover` 是 (0,2,1)，
           会比本文件的 base (0,1,2) 赢（classes 多一层），hover 时又长出一条
           tall 上边框；height 固定 1 行，那条边框会把文字挤掉。 */
        border: none;
    }
    MessageCard Button#btn-message-undo {
        width: auto;
        min-width: 8;
        height: 1;
        border: none;
        background: $broca-gray-100;
        color: $text-primary;
        margin: 0 1 0 1;
    }
    MessageCard Button#btn-message-undo:hover {
        background: $primary 12%;
    }
    """
