"""明细卡片（``MessageCard``）的视觉一致性回归：边框粗细 / 上下留白 / 分区缩进。

背景一：``MessageCard``（明细模式，逐条消息，对齐 Web ``MessageItem.vue``）以前用
``border-left: thick $xxx``（``┃`` 粗线），而 ``TurnCard`` 用
``border-left: solid $xxx``（``│`` 细线）。两张卡在同一个聊天区里只有模式不同，
粗细却不一致 —— 切到明细模式整列突然变粗。

背景二：``MessageCard`` 以前是 ``padding: 0 1``（上下不留白），逐条消息紧贴堆叠，
而 ``TurnCard`` 是 ``padding: 1 2``。现在改成 ``padding: 1 1`` —— 上下各多一行，
横向缩进仍比卡片窄（明细模式一屏消息更多，左右不必再放大）。

背景三：工具区的「参数 / 结果 / diff」是**二级分区**，父级 ``#message-tool-section``
已经缩进 1 列，再叠一次 ``.message-card-section`` 的 ``margin-left: 1`` 就比「思考」
正文多出一列（折叠按钮 4 / 正文 6 vs 思考 3 / 5）。同一张卡里两种缩进并排出现很难看，
所以把二级分区的横向缩进清零，与「思考」严格同列。

覆盖：
1. ``MessageCard`` 五个家族变体（user / agent / tool / error / system）+ 默认态，
   左边框样式全部是 ``solid``；
2. ``TurnCard`` 三种状态（active / completed / error）同样是 ``solid``
   —— 守卫「跟 turn card 一样的细线」这条口径，而不是只把 thick 改个写法；
3. 边框仍保留各自的语义色（细≠无色，切主题仍有色差）；
4. 上下内边距各 1 行（横向 1），且与 ``TurnCard`` 的纵向留白一致；
5. 工具「参数 / 结果 / diff」的折叠按钮与正文，横向起点与「思考」逐列对齐；
6. **卡片底色是中性 surface**：明细模式不再按消息家族整卡铺淡彩底
   （对齐 Web ``MessageItem.vue`` 的 ``background: var(--broca-color-surface)``），
   家族差异只由左侧强调边承担，用户消息额外抬高一档（``surface-raised`` → ``$panel``）。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from textual.containers import Vertical
from textual.widgets import Button

from broca_tui.core.models import TurnSummary
from broca_tui.theme import tokens as theme_tokens
from broca_tui.widgets.message.message_card import MessageCard
from broca_tui.widgets.message.message_list import MessageList
from broca_tui.widgets.message.turn_card import TurnCard
from tests._themed_app import ThemedApp

pytestmark = pytest.mark.asyncio
CSS_PATH = str(Path(__file__).parent.parent / "broca_tui" / "theme" / "app.tcss")

#: MessageCard 的家族 → 消息样例（``message_kind`` 据此判定变体）。
MESSAGE_SAMPLES = {
    "user": {"message_id": "m-u", "message_type": "user_message", "content": "hi"},
    "agent": {
        "message_id": "m-a",
        "message_type": "agent_response",
        "content": "hello",
    },
    "tool": {
        "message_id": "m-t",
        "message_type": "tool_call",
        "tool_name": "read_file",
        "tool_args": {"file_path": "README.md"},
    },
    "error": {
        "message_id": "m-e",
        "message_type": "error",
        "content": "boom",
        "severity": "error",
    },
    "system": {"message_id": "m-s", "message_type": "system_message", "content": "x"},
}


def make_turn(**kwargs) -> TurnSummary:
    defaults = {
        "turn_id": "turn-1",
        "sequence_number": 1,
        "agent_id": "agent-main",
        "agent_name": "Broca",
        "user_message": "hi",
        "status": "completed",
        "total_steps": 1,
        "final_response": "done",
        "is_active": False,
        "started_at": 0.0,
        "last_message_id": "msg-1",
    }
    defaults.update(kwargs)
    return TurnSummary(**defaults)


class _BorderHost(ThemedApp):
    """把一张 MessageCard 和一张 TurnCard 挂在同一屏，方便并排比对样式。"""

    CSS_PATH = CSS_PATH

    def __init__(self, message: dict, turn: TurnSummary, **kwargs) -> None:
        super().__init__(**kwargs)
        self._message = message
        self._turn = turn

    def compose(self):
        yield Vertical(
            MessageCard(self._message, id="card-message"),
            TurnCard(self._turn, id="card-turn"),
            id="wrap",
        )


def _border_left_style(widget) -> str:
    """左边框的``edge_type``（``solid`` / ``thick`` / ``none`` …）。"""
    return str(widget.styles.border_left[0])


def _border_left_color(widget) -> str:
    return str(widget.styles.border_left[1].hex)


@pytest.mark.parametrize("variant", sorted(MESSAGE_SAMPLES))
async def test_message_card_left_border_is_thin_solid(variant: str):
    """MessageCard 每个家族变体的左边框都是细线（solid），不是 thick。"""
    app = _BorderHost(MESSAGE_SAMPLES[variant], make_turn())
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one("#card-message", MessageCard)
        assert f"message-{variant}" in card.classes, "变体类没挂上，断言会落空"
        assert _border_left_style(card) == "solid", (
            f"{variant} 卡片左边框应为细线 solid，实际 {_border_left_style(card)}"
        )


@pytest.mark.parametrize("status", ["active", "completed", "error"])
async def test_message_card_matches_turn_card_border_style(status: str):
    """同一屏里 MessageCard 与 TurnCard 的左边框样式必须完全一致。"""
    turn = make_turn(status=status, is_active=status == "active")
    app = _BorderHost(MESSAGE_SAMPLES["agent"], turn)
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        message_card = app.query_one("#card-message", MessageCard)
        turn_card = app.query_one("#card-turn", TurnCard)
        assert _border_left_style(turn_card) == "solid", "TurnCard 是细线的基准"
        assert _border_left_style(message_card) == _border_left_style(turn_card)


async def test_message_card_border_keeps_semantic_color():
    """细线不等于无色：不同家族仍保留各自的语义色（切主题仍有色差）。"""
    colors = {}
    for variant in ("user", "agent", "tool", "error"):
        app = _BorderHost(MESSAGE_SAMPLES[variant], make_turn())
        async with app.run_test(size=(100, 40)) as pilot:
            await pilot.pause()
            card = app.query_one("#card-message", MessageCard)
            colors[variant] = _border_left_color(card)
    assert len(set(colors.values())) == len(colors), f"语义色塌了：{colors}"


def _cells(value) -> int:
    """``Scalar`` / ``int`` → 单元格数。"""
    return int(getattr(value, "value", value))


def _padding(widget) -> tuple[int, int, int, int]:
    """(top, right, bottom, left) 内边距的单元格数。"""
    pad = widget.styles.padding
    return (
        _cells(pad.top),
        _cells(pad.right),
        _cells(pad.bottom),
        _cells(pad.left),
    )


@pytest.mark.parametrize("variant", ["agent", "user", "tool", "error"])
async def test_message_card_has_one_line_vertical_padding(variant: str):
    """上下各留 1 行、横向留 1 列 —— 逐条消息不再紧贴堆叠。"""
    app = _BorderHost(MESSAGE_SAMPLES[variant], make_turn())
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one("#card-message", MessageCard)
        assert _padding(card) == (1, 1, 1, 1), f"{variant} 卡片内边距异常：{_padding(card)}"


async def test_message_card_vertical_padding_matches_turn_card():
    """明细卡片与简洁卡片的纵向留白一致（横向可以更窄）。"""
    app = _BorderHost(MESSAGE_SAMPLES["agent"], make_turn())
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        top, _, bottom, _ = _padding(app.query_one("#card-message", MessageCard))
        turn_top, _, turn_bottom, _ = _padding(app.query_one("#card-turn", TurnCard))
        assert (top, bottom) == (turn_top, turn_bottom) == (1, 1)


# ===========================================================================
# 分区缩进：工具「参数 / 结果 / diff」必须和「思考」同列
# ===========================================================================

#: 带思考的 agent 消息（「思考」正文 = 缩进基准）。
REASONING_MESSAGE = {
    "message_id": "m-reasoning",
    "message_type": "agent_response",
    "data": {"content": "答案", "reasoning_content": "用户想读 README"},
}

#: 工具消息：``bash`` 参数/结果都展示（``read_file`` 默认不展示参数）。
TOOL_MESSAGE = {
    "message_id": "m-tool",
    "message_type": "tool_call",
    "data": {
        "tool_name": "bash",
        "arguments": {"command": "ls"},
        "result": "README.md",
    },
}

#: 编辑类工具消息：``edit_file`` 的专用正文（Web ``tool-edit_file`` 槽）是直接铺开的
#: 行级 diff，不再有「▶ 查看 diff」折叠段 —— 缩进口径同样要对齐「思考」。
DIFF_MESSAGE = {
    "message_id": "m-diff",
    "message_type": "tool_call",
    "data": {
        "tool_name": "edit_file",
        "arguments": {"path": "a.py", "old_text": "a", "new_text": "b"},
        "result": "ok",
    },
}


class _SectionHost(ThemedApp):
    """一张「思考」卡 + 一张工具卡（结果走同一条缩进口径）。"""

    CSS_PATH = CSS_PATH

    def __init__(self, tool_message: dict, **kwargs) -> None:
        super().__init__(**kwargs)
        self._tool_message = tool_message

    def compose(self):
        yield Vertical(
            MessageCard(REASONING_MESSAGE, id="card-reasoning"),
            MessageCard(self._tool_message, id="card-tool"),
            id="wrap",
        )


class _OneCardHost(ThemedApp):
    """只挂一张 ``MessageCard`` 的 App（展开分区时「一张卡只点一次」，见下）。"""

    CSS_PATH = CSS_PATH

    def __init__(self, message: dict, **kwargs) -> None:
        super().__init__(**kwargs)
        self._message = message

    def compose(self):
        yield Vertical(MessageCard(self._message, id="card"), id="wrap")


async def _opened_content_x(message: dict, section: str, text_selector: str) -> int:
    """在**独立** App 里展开一个分区，返回正文的渲染起点（列）。

    为什么每张卡单独起一个 App：同一屏里连着点两张卡时，第一张展开会把第二张
    整体下移，而 ``pilot.click(widget)`` 读的 ``widget.region`` 与命中测试在重新
    布局的那一帧里可能不同步 —— 实测「点参数」会命中「结果」（相邻分区的
    ``display`` 被一起点掉）。一张卡只点一次，这个竞态就不存在。

    断言 ``open_sections`` 真的翻转：点空了要立刻失败，不能靠 0 尺寸的正文
    让后面的「同列」断言恒真通过。
    """
    app = _OneCardHost(message)
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one("#card", MessageCard)
        button = card.query_one(f"#btn-message-{section}", Button)
        assert button.display, f"#btn-message-{section} 不可见，用例前提不成立"
        await pilot.click(button)
        await pilot.pause()
        assert card.open_sections[section], f"点击没有展开 {section}（坐标打空）"
        text = card.query_one(text_selector)
        assert text.size.height > 0, f"{text_selector} 没展开，断言会落空"
        return int(text.content_region.x)


def _content_x(card: MessageCard, selector: str) -> int:
    """正文实际渲染起点（列）：``region.x`` + 左侧内边距。"""
    return int(card.query_one(selector).content_region.x)


async def test_tool_params_and_result_indent_matches_reasoning():
    """参数 / 结果 的正文起点必须等于「思考」正文起点（同列）。"""
    baseline = await _opened_content_x(REASONING_MESSAGE, "reasoning", "#reasoning-text")
    assert (
        await _opened_content_x(TOOL_MESSAGE, "params", "#tool-args") == baseline
    ), "参数比思考多缩进"
    assert (
        await _opened_content_x(TOOL_MESSAGE, "result", "#tool-result") == baseline
    ), "结果比思考多缩进"


async def test_tool_params_and_result_toggle_indent_matches_reasoning():
    """参数 / 结果 的折叠按钮也要和「思考」按钮同列（否则标题行会错位）。"""
    app = _SectionHost(TOOL_MESSAGE)
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        reasoning_card = app.query_one("#card-reasoning", MessageCard)
        tool_card = app.query_one("#card-tool", MessageCard)
        baseline = _content_x(reasoning_card, "#btn-message-reasoning")
        for selector in ("#btn-message-params", "#btn-message-result"):
            assert _content_x(tool_card, selector) == baseline, f"{selector} 缩进错位"


async def test_tool_diff_indent_matches_reasoning():
    """``edit_file`` 的专用 diff 正文（默认就可见）缩进同样对齐「思考」。"""
    app = _OneCardHost(DIFF_MESSAGE)
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one("#card", MessageCard)
        block = card.query_one("#tool-custom")
        assert block.display is True and block.size.height > 0, "edit_file 的 diff 应当直接铺开"
        baseline = await _opened_content_x(REASONING_MESSAGE, "reasoning", "#reasoning-text")
        assert int(block.content_region.x) == baseline, "diff 比思考多缩进"

# ===========================================================================
# 底色：中性 surface（不再整卡着色）
# ===========================================================================


def _theme_token(app, name: str) -> str:
    """当前主题里某个 token 的实际色值（原生色在 ``to_color_system()`` 的色表里）。"""
    return str(app.current_theme.to_color_system().generate()[name]).lower()


def _bg(widget) -> str:
    """卡片底色的 ``#rrggbb``（与 ``_theme_token`` 同一写法，带 ``#``）。"""
    return f"#{widget.styles.background.hex.lstrip('#').lower()}"


@pytest.mark.parametrize("variant", ["agent", "tool", "error", "system"])
async def test_message_card_background_is_neutral_surface(variant: str):
    """agent / tool / error / system 四种卡片的底色都是中性 ``surface``。

    回归过的真实问题：明细模式每个家族整卡铺一层淡彩底（浅绿 / 浅紫 / 浅红），
    一屏几十条消息就是一块彩色马赛克 —— 而 Web 端卡片底色是 ``--broca-color-surface``，
    家族差异只靠左侧强调边。这里把「整卡着色」钉死。
    """
    app = _BorderHost(MESSAGE_SAMPLES[variant], make_turn())
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one("#card-message", MessageCard)
        assert f"message-{variant}" in card.classes, "变体类没挂上，断言会落空"
        assert _bg(card) == _theme_token(app, "surface"), (
            f"{variant} 卡片底色应为中性 surface，实际 {_bg(card)}"
        )


async def test_message_card_user_background_is_raised_surface():
    """用户消息只抬高一档中性底色（``$panel`` ≈ Web 的 ``surface-raised``），不是淡蓝。"""
    app = _BorderHost(MESSAGE_SAMPLES["user"], make_turn())
    async with app.run_test(size=(100, 40)) as pilot:
        await pilot.pause()
        card = app.query_one("#card-message", MessageCard)
        assert _bg(card) == _theme_token(app, "panel")
        assert _bg(card) != _theme_token(app, "surface")


async def test_message_card_has_no_per_kind_tinted_background():
    """五种家族的底色只允许出现「中性两档」，旧的 ``broca-msg-*-bg`` 淡彩底一律不许回来。"""
    tinted = {
        str(theme_tokens.LIGHT_TOKENS.extras[name]).lower()
        for name in (
            "broca-msg-user-bg",
            "broca-msg-agent-bg",
            "broca-msg-tool-bg",
            "broca-msg-error-bg",
        )
    }
    backgrounds = {}
    for variant in sorted(MESSAGE_SAMPLES):
        app = _BorderHost(MESSAGE_SAMPLES[variant], make_turn())
        async with app.run_test(size=(100, 40)) as pilot:
            await pilot.pause()
            backgrounds[variant] = _bg(app.query_one("#card-message", MessageCard))

    assert not tinted & set(backgrounds.values()), (
        f"明细卡片又变成整卡彩色便签了：{backgrounds}"
    )
    assert len(set(backgrounds.values())) == 2, (
        f"底色只应有「surface / surface-raised」两档，实际 {backgrounds}"
    )

# ===========================================================================
# 简洁模式：独立系统 / 错误消息卡必须与 TurnCard 同宽同列
# ===========================================================================


class _ConciseTimelineHost(ThemedApp):
    """简洁模式时间线（turn 卡片 + 一条独立的系统通告混排在同一列）。"""

    CSS_PATH = CSS_PATH

    def compose(self):
        yield MessageList(id="message-list")


#: 一条独立进时间线的系统通告（与后端 ``agent_system_message`` 同构）。
STANDALONE_NOTICE = {
    "message_id": "m-notice",
    "message_type": "agent_system_message",
    "data": {"content": "Extracting session memory"},
    "timestamp": 1000,
}


async def test_concise_standalone_message_aligns_with_turn_card():
    """``agent_system_message`` 卡片与 turn 卡片左右对齐（外边距 / 内边距同口径）。

    回归过的真实问题：``MessageCard`` 用的是明细模式的 ``margin: 0 0 1 0`` +
    ``padding: 1 1``，而 ``TurnCard`` 是 ``margin: 0 2 2 2`` + ``padding: 1 2``。
    两者在简洁模式下挂在同一个 ``#turn-area`` 里上下相邻，系统通告就比 turn 卡片
    左右各宽出 2 列、正文起点偏出 3 列 —— 一屏上就是几条没对齐的长条。
    """
    app = _ConciseTimelineHost()
    async with app.run_test(size=(120, 40)) as pilot:
        message_list = app.query_one("#message-list", MessageList)
        message_list.set_turn_summaries([make_turn()])
        message_list.set_messages([STANDALONE_NOTICE])
        for _ in range(20):
            await pilot.pause(0.05)

        area = message_list.query_one("#turn-area")
        cards = {type(child).__name__: child for child in area.children}
        assert set(cards) == {"TurnCard", "MessageCard"}, f"时间线没渲染出来：{cards}"
        turn_card = cards["TurnCard"]
        message_card = cards["MessageCard"]
        assert "timeline-card" in message_card.classes, "独立消息卡没挂上时间线样式类"

        assert int(message_card.region.x) == int(turn_card.region.x), (
            f"左边没对齐：系统消息 x={message_card.region.x}，turn 卡 x={turn_card.region.x}"
        )
        assert int(message_card.region.width) == int(turn_card.region.width), (
            f"宽度不一致：系统消息 {message_card.region.width}，turn 卡 {turn_card.region.width}"
        )
        # 正文起点（左侧边框 + 内边距之后）也要逐列对齐，否则标题行看着还是错位
        assert int(message_card.content_region.x) == int(turn_card.content_region.x), (
            "正文起点没对齐："
            f"系统消息 {message_card.content_region.x}，turn 卡 {turn_card.content_region.x}"
        )


async def test_detail_mode_message_card_keeps_compact_margins():
    """明细模式下卡片仍是「贴边 + 窄内边距」，不被简洁模式的对齐口径带偏。"""
    app = _ConciseTimelineHost()
    async with app.run_test(size=(120, 40)) as pilot:
        message_list = app.query_one("#message-list", MessageList)
        message_list.set_display_mode("detail")
        message_list.set_messages([MESSAGE_SAMPLES["system"]])
        for _ in range(20):
            await pilot.pause(0.05)

        card = next(
            child
            for child in message_list.query_one("#turn-area").children
            if isinstance(child, MessageCard)
        )
        assert "timeline-card" not in card.classes
        assert _padding(card) == (1, 1, 1, 1)
        margin = card.styles.margin
        assert (_cells(margin.left), _cells(margin.right)) == (0, 0)
