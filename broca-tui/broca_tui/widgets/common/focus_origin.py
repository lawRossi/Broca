"""焦点来源（用标记类模拟 CSS 的 ``:focus-visible``）。

## 为什么需要它

Textual 只有 ``:focus`` 一个焦点伪类，而**鼠标点击也会给控件焦点**：
``Screen`` 收到 ``MouseDown`` 时会 ``set_focus(focusable_widget)``
（只要 ``focus_on_click()`` 为真，``Button`` 就是）。于是只要某条 ``:focus``
规则画得跟 ``:hover`` 一样（例如 ``.nav-button`` 的
``background: $broca-primary-700``），点击之后那块高亮就**永久留在按钮上**，
鼠标移开也不消失——用户看到的就是「hover 沾粘」。

浏览器里这个问题的标准解法是 ``:focus-visible``（只有键盘导航才画焦点环）。
Textual 没有这个伪类，所以这里补一层等价物：

* 键盘输入（``Key``）→ 认为是键盘导航，给 App 打上标记类 ``-kbd-nav``；
* 指针按下（``MouseDown``）→ 认为是鼠标操作，摘掉标记类；
* 其余输入（``MouseMove`` / ``MouseUp`` / ``Resize`` / …）不改变来源。

样式侧把「像 hover 的焦点高亮」挂到 ``App.-kbd-nav …:focus`` 下即可：
键盘可达性不变，鼠标点击不留残影。

## 依赖方向

本模块在 ``widgets/common/``（UI 层），可以 import ``textual``；
``core/`` 与 ``api/`` 依架构门禁不得依赖 UI 框架，因此不能放那边。
"""

from __future__ import annotations

from textual import events

#: App 上的标记类名。键盘操作时为真，指针按下时摘掉。
#: 以 ``-`` 开头是沿用 Textual 对「系统类」的命名习惯（如 ``-style-default``）。
KEYBOARD_FOCUS_CLASS = "-kbd-nav"


class FocusOrigin:
    """记录「最近一次取得焦点的输入来自哪里」。

    只负责状态判定，不碰 DOM：``feed()`` 报告状态是否变化，由调用方
    （``BrocaTUIApp.on_event``）决定挂/摘标记类。这样单测不需要起 App。
    """

    def __init__(self) -> None:
        #: 初始为 False：首帧没有任何焦点是鼠标点出来的。
        self._keyboard = False

    @property
    def keyboard(self) -> bool:
        """最近一次改变焦点来源的输入是否来自键盘。"""
        return self._keyboard

    def feed(self, event: events.Event) -> bool | None:
        """喂一个事件，返回需要写入标记类的新状态；无需变化时返回 ``None``。

        Args:
            event: 任意 Textual 事件（非输入事件会被忽略）。

        Returns:
            ``True`` / ``False`` 表示标记类应挂上 / 摘掉，``None`` 表示不变。
        """
        # 只认「第一次」到达 App 的输入事件：控件再冒泡回来的同一事件已带
        # forwarded 标记，重复记账没有意义（也不该改变来源）。
        if not isinstance(event, events.InputEvent) or event.is_forwarded:
            return None
        if isinstance(event, events.MouseDown):
            return self._set(False)
        if isinstance(event, events.Key):
            return self._set(True)
        return None

    def _set(self, keyboard: bool) -> bool | None:
        if keyboard == self._keyboard:
            return None
        self._keyboard = keyboard
        return keyboard
