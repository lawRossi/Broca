"""Agent 可见性下拉菜单（对齐 Web 侧栏的 🎛️ 过滤 dropdown）。

Web 版（``packages/features/src/components/session/AgentSidebar.vue``）：侧栏标题右侧
一个 🎛️ 按钮，点开是一层浮层勾选菜单 —— 首行「全部」，下面每个 Agent 一行；勾选
即时生效（没有「确定 / 取消」），点菜单外或按 ``Esc`` 收起。

TUI 旧版是居中模态弹窗（☰ → ``VisibilityFilterDialog``），既盖住整屏又要二次确认，
交互与视觉都和 Web 差一截。本模块把它换成真正的下拉：

* ``overlay: screen`` 漂浮在界面之上（与 Textual 自带 ``Select`` 同一套机制），
  位置由侧栏触发按钮的 region 算出，视觉上「从按钮下方掉下来」；
* 每行 ``●`` / ``○`` 表示可见 / 隐藏（Web 里 checkbox 的等价物）；
* 选中一行即切换勾选并立刻 ``post_message(Toggled)``，菜单**不关闭**（同 Web）；
* ``Esc`` 或失焦收起 → ``Closed``。

「空集合即全部可见」的语义与 Web 的 ``isVisible`` 完全一致：``visible_ids`` 为空
表示不过滤，因此菜单里所有行（含「全部」）都显示为勾选状态，不会出现「全部没勾
但消息全在」的自相矛盾画面。
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence

from rich.cells import cell_len
from textual import events
from textual.binding import Binding
from textual.geometry import Region
from textual.message import Message
from textual.widget import Widget
from textual.widgets import OptionList
from textual.widgets.option_list import Option

#: 「全部」那一行的 option id（Agent id 不会与它撞：下面统一加 ``agent:`` 前缀）。
ALL_OPTION_ID = "__all_agents__"

_AGENT_OPTION_PREFIX = "agent:"

#: 菜单尺寸约束：太窄读不出名字，太宽会盖住半个屏幕。
#: ``MAX_HEIGHT`` 与 ``DEFAULT_CSS`` 里的 ``max-height`` 必须一致（前者只用于
#: 「下方放不下就往上翻」的高度估算）。
MIN_WIDTH = 20
MAX_WIDTH = 40
MAX_HEIGHT = 14

#: 一行文本之外的水平开销兜底值（``_chrome_width()`` 读不到 CSS 时用）：
#: 边框 2 + 菜单自身 ``padding: 0 1`` 的 2 + 每行 ``option-list--option`` 的 ``padding: 0 1`` 的 2。
_FALLBACK_CHROME_WIDTH = 6


class AgentFilterMenu(OptionList):
    """从侧栏 🎛️ 按钮下拉展开的勾选菜单（Web dropdown 的 TUI 等价物）。"""

    DEFAULT_CSS = """
    AgentFilterMenu {
        display: none;
        overlay: screen;
        width: 30;
        height: auto;
        max-height: 14;
        padding: 0 1;
        border: tall $broca-gray-400;
        background: $surface;
        /* 一行一个 Agent：名字再长也只截断（…），绝不折行。菜单高度按「一行一个」
           估算并写进 ``max-height``，一旦某行折成两行，勾选圈就会和名字分家、多出的
           行还会被裁掉。宽度由 ``_menu_width()`` 按最长名字算，够放就不该有省略号。 */
        text-wrap: nowrap;
        text-overflow: ellipsis;

        & > .option-list--option {
            padding: 0 1;
        }

        & > .option-list--separator {
            color: $broca-gray-400;
        }
    }
    """

    BINDINGS = [Binding("escape", "close_menu", "收起过滤菜单", show=False)]

    class Toggled(Message):
        """某一行的勾选被切换（菜单仍然打开，方便连续勾选）。"""

        def __init__(self, menu: "AgentFilterMenu", visible_ids: List[str]) -> None:
            """Initialize the message.

            Args:
                menu: 发出消息的菜单
                visible_ids: 切换后新的可见 Agent id 列表（空列表 = 全部可见）
            """
            super().__init__()
            self.menu = menu
            self.visible_ids = visible_ids

    class Closed(Message):
        """菜单已收起。"""

        def __init__(self, menu: "AgentFilterMenu", restore_focus: bool) -> None:
            """Initialize the message.

            Args:
                menu: 发出消息的菜单
                restore_focus: 是否把焦点交还给触发按钮（Esc 收起时要，点别处收起时不要）
            """
            super().__init__()
            self.menu = menu
            self.restore_focus = restore_focus

    def __init__(self, **kwargs: Any) -> None:
        """Initialize the menu（初始为空、不可见，等 ``open()`` 才展开）。"""
        super().__init__(**kwargs)
        self._agents: List[Dict[str, Any]] = []
        self._visible_ids: List[str] = []
        self._option_to_agent: Dict[str, str] = {}
        self._trigger: Optional[Widget] = None

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------

    def open(
        self,
        agents: Sequence[Dict[str, Any]],
        visible_ids: Sequence[str],
        *,
        trigger: Optional[Widget] = None,
        anchor_right: int,
        anchor_top: int,
    ) -> None:
        """在锚点下方展开菜单并接管键盘焦点。

        Args:
            agents: Agent 列表（调用方已按「主 Agent 置顶」排好序）
            visible_ids: 当前可见 Agent id 列表；空列表表示全部可见
            trigger: 触发按钮；点它收起时由按钮自己的 toggle 逻辑处理，不走失焦
            anchor_right: 触发按钮右边缘的屏幕 x（菜单右对齐到它，同 Web 的 ``right: 0``）
            anchor_top: 菜单顶边的屏幕 y（侧栏标题栏底边，保证不压住标题栏）
        """
        self._trigger = trigger
        self._agents = [dict(agent) for agent in agents]
        self._visible_ids = list(visible_ids)
        self._rebuild_options()
        self._place_at(anchor_right, anchor_top)
        self.display = True
        self.focus()
        if self.highlighted is None and self.option_count:
            self.highlighted = 0

    def close(self, restore_focus: bool = False) -> None:
        """收起菜单（幂等）。

        Args:
            restore_focus: True 时让调用方把焦点交还给触发按钮
        """
        if not self.display:
            return
        self.display = False
        self.post_message(self.Closed(self, restore_focus))

    def action_close_menu(self) -> None:
        """``Esc``：收起菜单并把焦点还回触发按钮。"""
        self.close(restore_focus=True)

    def _on_blur(self, _event: events.Blur) -> None:
        """失焦（点了别的地方 / 切了焦点）即收起，与 Web 的「点外部关闭」等价。

        例外：失焦对象正是触发按钮时**不收** —— 那次点击马上会走到按钮的
        ``Pressed`` → ``_toggle_filter_menu``，在这里收会让它「关了又立刻开」，
        表现为「再点一次按钮收不起来」。
        """
        if self._trigger is not None and self.app.focused is self._trigger:
            return
        self.close(restore_focus=False)

    def sync_state(
        self,
        agents: Sequence[Dict[str, Any]],
        visible_ids: Sequence[str],
    ) -> None:
        """外部状态变化时同步菜单内容（轮询刷新 Agent 列表 / 别处改了可见性）。

        菜单没打开时是空操作 —— 下次 ``open()`` 会自己重建。

        Args:
            agents: 最新 Agent 列表
            visible_ids: 最新可见 Agent id 列表
        """
        if not self.display:
            return
        self._agents = [dict(agent) for agent in agents]
        self._visible_ids = list(visible_ids)
        self._sync_options()

    # ------------------------------------------------------------------
    # 渲染
    # ------------------------------------------------------------------

    def _rebuild_options(self) -> None:
        """整份重建 option（Agent 增减时用），保留当前高亮行。"""
        highlighted = self.highlighted
        self._option_to_agent = {
            self._option_id(agent): str(agent["agent_id"])
            for agent in self._live_agents()
        }
        options = [Option(self._all_label(), id=ALL_OPTION_ID)]
        options.extend(
            Option(self._agent_label(agent), id=self._option_id(agent))
            for agent in self._live_agents()
        )
        self.clear_options()
        self.add_options(options)
        if highlighted is not None and 0 <= highlighted < len(options):
            self.highlighted = highlighted

    def _sync_options(self) -> None:
        """只刷新勾选标记（Agent 组成未变时不必重建，避免高亮跳动）。"""
        expected_ids = [ALL_OPTION_ID] + list(self._option_to_agent)
        current_ids = [option.id for option in self.options]
        if current_ids != expected_ids:
            self._rebuild_options()
            return

        all_label = self._all_label()
        if str(self.get_option_at_index(0).prompt) != all_label:
            self.replace_option_prompt_at_index(0, all_label)
        for index, agent in enumerate(self._live_agents(), start=1):
            label = self._agent_label(agent)
            if str(self.get_option_at_index(index).prompt) != label:
                self.replace_option_prompt_at_index(index, label)

    def _place_at(self, anchor_right: int, anchor_top: int) -> None:
        """把菜单右边缘对齐到 ``anchor_right``、顶边贴到 ``anchor_top``。

        ``overlay: screen`` 的浮层仍以流式位置为原点再叠加 ``offset``；菜单在 Vertical
        里排首位，流式原点就是父容器内容区左上角，于是「想要的绝对位置 - 流式原点」
        就是 offset（见 ``AgentSidebar.compose`` 的注释）。

        Args:
            anchor_right: 触发按钮右边缘的屏幕 x
            anchor_top: 菜单顶边的屏幕 y
        """
        width = self._menu_width()
        height = min(len(self._agents) + 1 + 2, MAX_HEIGHT)
        screen_width, screen_height = self.screen.size

        x = max(0, anchor_right - width)
        if screen_width > width:
            x = min(x, screen_width - width)
        y = anchor_top
        if y + height > screen_height:
            # 下方放不下就翻到锚点上方，避免菜单被屏幕底边裁掉
            y = max(0, anchor_top - height - 3)

        base = self.parent.content_region if self.parent is not None else Region(0, 0, 0, 0)
        self.styles.width = width
        self.styles.offset = (x - base.x, y - base.y)

    def _menu_width(self) -> int:
        """按最长一行算宽度（CJK / emoji 用 cell_len 计宽），并夹在上下限之间。

        文本之外的水平开销（边框 + padding）必须一起算进来，否则名字最长的那个 Agent
        会被挤到第二行，「○ session-memory-agent」的勾选圈和名字分家（旧实现按
        ``widest + 4`` 只算了边框和菜单 padding，漏了每行 option 的 padding）。
        """
        labels = [self._all_label()] + [
            self._agent_label(agent) for agent in self._live_agents()
        ]
        widest = max((cell_len(label) for label in labels), default=0)
        width = max(MIN_WIDTH, min(MAX_WIDTH, widest + self._chrome_width()))
        return max(1, min(width, max(self.screen.size.width, 1)))

    def _chrome_width(self) -> int:
        """一行文本之外的水平开销：边框 + 菜单 padding + 每行 option padding。"""
        try:
            return (
                self.styles.border.spacing.width
                + self.styles.padding.width
                + self.get_component_styles("option-list--option").padding.width
            )
        except Exception:  # pragma: no cover - 未挂载时读不到 CSS，退回常量
            return _FALLBACK_CHROME_WIDTH

    # ------------------------------------------------------------------
    # 勾选状态
    # ------------------------------------------------------------------

    def _live_agents(self) -> List[Dict[str, Any]]:
        """带 agent_id 的 Agent（没有 id 的既不能勾选也不能过滤，直接跳过）。"""
        return [agent for agent in self._agents if agent.get("agent_id")]

    def _all_ids(self) -> List[str]:
        """全部 Agent id（保持传入顺序）。"""
        return [str(agent["agent_id"]) for agent in self._live_agents()]

    def _is_visible(self, agent_id: str) -> bool:
        """Web 语义：``visible_ids`` 为空 = 不过滤 = 全部可见。"""
        return not self._visible_ids or agent_id in self._visible_ids

    @property
    def _all_visible(self) -> bool:
        """是否处于「全部可见」（含空集合这一「不过滤」态）。"""
        all_ids = self._all_ids()
        if not all_ids:
            return False
        return not self._visible_ids or set(all_ids).issubset(set(self._visible_ids))

    def _all_label(self) -> str:
        """「全部」那一行的文本。"""
        return f"{'●' if self._all_visible else '○'} 全部"

    def _agent_label(self, agent: Dict[str, Any]) -> str:
        """单个 Agent 那一行的文本（``●`` / ``○`` + 名字）。"""
        agent_id = str(agent.get("agent_id", ""))
        name = agent.get("name") or agent_id
        return f"{'●' if self._is_visible(agent_id) else '○'} {name}"

    @staticmethod
    def _option_id(agent: Dict[str, Any]) -> str:
        """Agent 行的 option id（加前缀，避免与「全部」撞 id）。"""
        return f"{_AGENT_OPTION_PREFIX}{agent.get('agent_id', '')}"

    # ------------------------------------------------------------------
    # 交互
    # ------------------------------------------------------------------

    def on_option_list_option_selected(self, event: OptionList.OptionSelected) -> None:
        """选中一行 = 切换该行勾选（同 Web 点 checkbox），菜单保持打开。

        Args:
            event: OptionList 选中事件
        """
        event.stop()
        option_id = event.option.id or ""

        if option_id == ALL_OPTION_ID:
            new_ids = [] if self._all_visible else self._all_ids()
        else:
            agent_id = self._option_to_agent.get(option_id)
            if not agent_id:
                return
            effective = set(self._visible_ids) or set(self._all_ids())
            if agent_id in effective:
                effective.discard(agent_id)
            else:
                effective.add(agent_id)
            new_ids = [aid for aid in self._all_ids() if aid in effective]

        self._visible_ids = new_ids
        self._sync_options()
        self.post_message(self.Toggled(self, new_ids))


__all__ = ["ALL_OPTION_ID", "AgentFilterMenu"]
