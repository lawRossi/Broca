"""列表分页条（``‹ 上一页 · 第 x/y 页 · 下一页 ›``）。

Web 端这个位置是 ``ListPagination``（``components/common/ListPagination.vue``）。
终端里没法做「跳到第 n 页」的数字按钮，保留最常用的两件事：上一页 / 下一页，
外加一行「第 x/y 页 · 共 N 条」的定位信息。任务列表与定时任务列表共用同一个
widget，分页语义（页码从 1 开始、服务端 ``skip = (page-1) * page_size``）只在这里
定义一次。

交互只发消息（``PageChanged``），由屏幕决定「换页 = 重新请求」。
"""

from __future__ import annotations

from textual.app import ComposeResult
from textual.containers import Horizontal
from textual.message import Message
from textual.widgets import Button, Label


class PaginationBar(Horizontal):
    """页码条：上一页 / 定位信息 / 下一页。"""

    DEFAULT_CSS = """
    PaginationBar {
        height: auto;
        width: 1fr;
        align: center middle;
        padding: 0 1;
    }

    PaginationBar Label {
        width: auto;
        color: $broca-gray-500;
        padding: 0 1;
    }

    PaginationBar Button {
        min-width: 10;
        height: 1;
        padding: 0 1;
        background: $broca-gray-100;
        color: $broca-gray-700;
        border: none;
    }

    PaginationBar Button:hover {
        background: $broca-gray-200;
        color: $broca-gray-800;
    }

    PaginationBar Button:disabled {
        color: $broca-gray-400;
        background: $broca-gray-50;
    }
    """

    class PageChanged(Message, bubble=True, namespace="pagination"):
        """用户请求切到某一页（1-based）。"""

        def __init__(self, page: int) -> None:
            super().__init__()
            self.page = page

    def __init__(
        self,
        page: int = 1,
        total: int = 0,
        page_size: int = 20,
        **kwargs,
    ):
        """Initialize pagination bar.

        Args:
            page: 当前页码（1-based）。
            total: 记录总数。
            page_size: 每页条数。
        """
        super().__init__(**kwargs)
        self._page = max(1, page)
        self._total = max(0, total)
        self._page_size = max(1, page_size)

    @property
    def page_count(self) -> int:
        """总页数（至少 1，避免空列表时出现「第 1/0 页」）。"""
        return max(1, (self._total + self._page_size - 1) // self._page_size)

    def compose(self) -> ComposeResult:
        yield Button("‹ 上一页", id="page-prev", classes="page-btn")
        yield Label("", id="page-info", classes="page-info")
        yield Button("下一页 ›", id="page-next", classes="page-btn")

    def on_mount(self) -> None:
        self.refresh_state(self._page, self._total, self._page_size)

    def refresh_state(self, page: int, total: int, page_size: int) -> None:
        """按 store 的最新分页状态刷新文案与按钮可用性。"""
        self._page = max(1, page)
        self._total = max(0, total)
        self._page_size = max(1, page_size)
        page_count = self.page_count
        info = f"第 {self._page}/{page_count} 页 · 共 {self._total} 条"
        try:
            self.query_one("#page-info", Label).update(info)
            self.query_one("#page-prev", Button).disabled = self._page <= 1
            self.query_one("#page-next", Button).disabled = self._page >= page_count
        except Exception:
            # 尚未挂载（compose 之前调用）时什么都不用做：on_mount 会再同步一次
            pass

    def on_button_pressed(self, event: Button.Pressed) -> None:
        button_id = event.button.id or ""
        if button_id == "page-prev":
            if self._page > 1:
                self.post_message(self.PageChanged(self._page - 1))
        elif button_id == "page-next":
            if self._page < self.page_count:
                self.post_message(self.PageChanged(self._page + 1))
