"""主题运行时：把「探测 / 注册 / 跟随 / 偏好」接成一条链。

三层职责分工（本模块是唯一把它们缝起来的地方）：

===============  ==========================================================
:mod:`detect`    启动时问一次终端，硬超时 + 永不抛异常
:mod:`follow`    运行期从按键字节流里剥离终端报告，绝不吞键
:mod:`manager`   把 ``Theme`` 注册进 App、在主题之间切换
本模块           读/写偏好、按三态语义决定「该听谁的」、把结果应用到 App
===============  ==========================================================

**为什么要有这一层**：三态（``follow`` / ``light`` / ``dark``）的语义只允许有一处
实现，否则「手动选 dark 后终端切浅色把选择改掉」这类 bug 会分散在 app / 设置屏 /
输入层三个地方各犯一次。判据统一是 :attr:`Preferences.is_following`。

时序约束（对应 G7 / F4 / F11）：

* 主题注册与应用发生在 ``App.__init__``——必须在 ``.tcss`` 解析之前完成。
* 终端探测与 ``XTermParser.feed`` 包装发生在 ``App.run()`` 之前
  （见 :meth:`ThemeRuntime.start_terminal_session`）：Textual 的
  ``run_input_thread`` 会提前绑定 ``parser.feed``，晚了就包不上。
* ``run_test()`` 不经过 ``App.run()``，所以 headless 测试天然不会去写终端。

所有失败路径都安静降级：探测失败照上次主题渲染、包装失败降级为「仅启动时探测」、
偏好写盘失败只影响下次启动。
"""

from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Sequence

from broca_tui.core.preferences import (
    Preferences,
    apply_detected_theme,
    normalize_theme_mode,
    select_theme_mode,
)
from broca_tui.theme import tokens as tokens_module
from broca_tui.theme.detect import DEFAULT_TIMEOUT_MS, detect_theme
from broca_tui.theme.follow import (
    ThemeReportFilter,
    install_feed_wrapper,
    last_install_error,
    mode_from_report,
    uninstall_feed_wrapper,
)
from broca_tui.theme.manager import ThemeManager
from broca_tui.theme.protocol import ThemeProbe, ThemeReport

__all__ = [
    "LIVE_FOLLOW_DISABLED",
    "LIVE_FOLLOW_FAILED",
    "LIVE_FOLLOW_OK",
    "NO_PROBE_ENV",
    "REPROBE_COOLDOWN_SECONDS",
    "ThemeRuntime",
    "ThemeState",
]

#: ``BROCA_TUI_NO_PROBE=1`` 时完全跳过终端探测（非 TTY / 自动化环境的安全阀）。
NO_PROBE_ENV = "BROCA_TUI_NO_PROBE"

#: 一次「切走再切回」通常会在几秒内连发两次 ``AppFocus``：重探要有冷却，
#: 否则每次切窗口都打一次终端查询 + 写一次盘。
REPROBE_COOLDOWN_SECONDS = 2.0

LIVE_FOLLOW_OK = "ok"
LIVE_FOLLOW_DISABLED = "disabled"
LIVE_FOLLOW_FAILED = "failed"


@dataclass(frozen=True)
class ThemeState:
    """设置屏要展示的全部主题状态（一次性取值，避免屏幕里散落判断）。"""

    #: 三态：``follow`` / ``light`` / ``dark``
    theme_mode: str
    #: 真正渲染中的明暗：``light`` / ``dark``
    effective_theme: str
    #: ``follow`` 模式使用的「终端明暗」缓存
    detected_theme: str
    #: 实际生效的 Textual 主题名（``broca-light`` / ``broca-dark`` / 插件主题名）
    theme_name: str
    #: 实时跟随是否可用（``XTermParser.feed`` 是否包装成功）
    live_follow: bool
    #: ``ok`` / ``disabled`` / ``failed``
    live_follow_status: str
    #: 实时跟随不可用的原因（可空）
    live_follow_reason: str
    #: 启动探测的来源：``terminal`` 系 / ``env:COLORFGBG`` / ``fallback`` / ``skipped``
    probe_source: str
    #: 启动探测的结论说明（``terminal replied`` / ``not_a_tty`` / ``disabled_by_env`` …）
    probe_reason: str
    #: True 表示「没拿到终端回复」，用环境变量或上次主题兜底了
    degraded: bool

    @property
    def is_following(self) -> bool:
        return self.theme_mode == "follow"

    @property
    def can_live_follow(self) -> bool:
        """只有「跟随模式 + 包装成功」才会随终端配色实时变化。"""
        return self.is_following and self.live_follow


class ThemeRuntime:
    """主题的唯一决策者（App 与设置屏都只跟它打交道）。

    Args:
        app: 目标 App；``None`` 时只做纯计算（单测不必起 App）。
        prefs: 初始偏好；``None`` 时从 ``~/.broca/configs/tui.json`` 读。
        env: 环境变量映射（探测用），``None`` 表示 ``os.environ``。
        probe: 注入的探测函数（``() -> ProbeReply``），测试用假实现，不碰真实终端。
        read_prefs / write_prefs: 偏好读写钩子，默认走 :mod:`broca_tui.config`。
        live_follow: 是否尝试安装「运行期实时跟随」；测试可关掉。
        clock: 单调时钟（冷却计算用；测试注入）。
        timeout_ms: 单次探测硬超时。
        reprobe_cooldown: 焦点重探冷却秒数。
    """

    def __init__(
        self,
        app: Any = None,
        *,
        prefs: Preferences | None = None,
        env: Mapping[str, str] | None = None,
        probe: Callable[[], Any] | None = None,
        read_prefs: Callable[[], Preferences] | None = None,
        write_prefs: Callable[[Preferences], bool] | None = None,
        live_follow: bool = True,
        clock: Callable[[], float] = time.monotonic,
        timeout_ms: float = DEFAULT_TIMEOUT_MS,
        reprobe_cooldown: float = REPROBE_COOLDOWN_SECONDS,
    ) -> None:
        self._app = app
        self._env = env
        self._probe = probe
        self._read_prefs = read_prefs
        self._write_prefs = write_prefs
        self._live_follow_enabled = live_follow
        self._clock = clock
        self._timeout_ms = timeout_ms
        self._reprobe_cooldown = reprobe_cooldown
        # App 线程 id：运行期报告是从输入线程回调进来的，必须切回 App 线程改主题。
        self._app_thread_id = threading.get_ident()

        self._prefs = prefs if prefs is not None else self._load_prefs()
        self._manager = ThemeManager(app)
        self._manager.register_defaults()

        self._filter = ThemeReportFilter()
        self._feed_installed = False
        self._live_follow_status = LIVE_FOLLOW_DISABLED
        self._live_follow_reason = "尚未安装（start_terminal_session 未调用）"

        self._probe_state: ThemeProbe | None = None
        self._probe_skipped_reason = ""
        self._last_probe_at = float("-inf")

        self.apply_saved()

    # -- 只读状态 ---------------------------------------------------------

    @property
    def preferences(self) -> Preferences:
        """当前生效偏好（不可变快照）。"""
        return self._prefs

    @property
    def manager(self) -> ThemeManager:
        """底层主题管理器（设置屏列主题、Phase 3 插件注册用）。"""
        return self._manager

    @property
    def has_live_follow(self) -> bool:
        return self._feed_installed

    def current_theme_name(self) -> str:
        """当前实际生效的主题名（取 App 的真值，避免与偏好不同步）。"""
        if self._app is not None:
            return str(getattr(self._app, "theme", "")) or tokens_module.DEFAULT_THEME_NAME
        return tokens_module.theme_for_mode(self._prefs.effective_theme)

    def state(self) -> ThemeState:
        """给设置屏用的一次性状态快照。"""
        probe = self._probe_state
        if probe is not None:
            source, reason, degraded = probe.source, probe.reason, probe.degraded
        elif self._probe_skipped_reason:
            source, reason, degraded = "skipped", self._probe_skipped_reason, True
        else:
            source, reason, degraded = "pending", "本次启动尚未探测", True
        return ThemeState(
            theme_mode=self._prefs.theme_mode,
            effective_theme=self._prefs.effective_theme,
            detected_theme=self._prefs.detected_theme,
            theme_name=self.current_theme_name(),
            live_follow=self._feed_installed,
            live_follow_status=self._live_follow_status,
            live_follow_reason=self._live_follow_reason,
            probe_source=source,
            probe_reason=reason,
            degraded=degraded,
        )

    # -- 启动 -------------------------------------------------------------

    def apply_saved(self) -> str:
        """按已加载偏好应用主题（不探测、不写盘）。返回实际生效的主题名。"""
        return self._apply_effective()

    def start_terminal_session(self) -> ThemeState:
        """``App.run()`` 之前调用：启动探测 + 安装实时跟随。

        必须在 Textual 接管 stdin 之前完成（见模块 docstring）。任何异常都不外抛：
        主题只是外观，不能因为探测出问题就看不到 traceback 之外的启动失败。
        """
        self._app_thread_id = threading.get_ident()
        try:
            if self._prefs.is_following and self._probe_allowed():
                self._probe_once(trigger="startup")
            elif not self._probe_allowed():
                self._probe_skipped_reason = f"disabled_by_env:{NO_PROBE_ENV}"
        except Exception as exc:  # pragma: no cover - detect_theme 号称永不抛
            self._probe_skipped_reason = f"probe_error:{type(exc).__name__}"
        try:
            self._install_live_follow()
        except Exception as exc:  # pragma: no cover - 包装层自身已有兜底
            self._live_follow_status = LIVE_FOLLOW_FAILED
            self._live_follow_reason = f"install_error:{type(exc).__name__}"
        return self.state()

    def _probe_allowed(self) -> bool:
        env = os.environ if self._env is None else self._env
        value = str(env.get(NO_PROBE_ENV, "")).strip().lower()
        return value not in {"1", "true", "yes", "on"}

    def _probe_once(self, *, trigger: str) -> ThemeProbe | None:
        """探测一次并按三态语义记录结果（手动模式不改变用户选择）。"""
        try:
            probe = detect_theme(
                self._env,
                timeout_ms=self._timeout_ms,
                probe=self._probe,
                fallback=self._prefs.detected_theme,
            )
        except Exception:  # pragma: no cover - 双保险
            return None
        self._probe_state = probe
        self._last_probe_at = self._clock()
        updated = apply_detected_theme(self._prefs, probe.mode)
        if updated != self._prefs:
            self._prefs = updated
            self._persist()
            self._apply_effective()
        return probe

    # -- 运行期跟随 -------------------------------------------------------

    def on_reports(self, reports: Sequence[ThemeReport]) -> None:
        """输入线程回调：从字节流里剥出的终端报告 → 重新渲染主题。

        手动模式下**什么都不做**（G7 / F7：不能把用户的选择改掉）。
        """
        mode = None
        for report in reports:
            mode = mode_from_report(report) or mode
        if mode is None:
            return
        self._in_app_thread(lambda: self._apply_reported_mode(mode))

    def _apply_reported_mode(self, mode: str) -> None:
        if not self._prefs.is_following:
            return
        updated = apply_detected_theme(self._prefs, mode)
        if updated == self._prefs:
            return
        self._prefs = updated
        self._persist()
        self._apply_effective()

    def reprobe(self, *, trigger: str = "focus", force: bool = False) -> ThemeProbe | None:
        """重探（不支持 ``CSI ? 2031`` 的终端的降级路径：切走再切回）。

        只在跟随模式下、且过了冷却时间才真正打查询；手动模式直接返回 ``None``。
        """
        if not self._prefs.is_following:
            return None
        if not self._probe_allowed():
            self._probe_skipped_reason = f"disabled_by_env:{NO_PROBE_ENV}"
            return None
        if not force and (self._clock() - self._last_probe_at) < self._reprobe_cooldown:
            return None
        return self._in_app_thread(lambda: self._probe_once(trigger=trigger))

    # -- 用户操作（设置屏） -----------------------------------------------

    def select_mode(self, mode: str) -> Preferences:
        """用户在设置屏选三态之一：写盘 + 立刻应用。

        * 选 ``light`` / ``dark`` → 进入手动模式（后续终端报告被忽略）
        * 选 ``follow`` → 恢复订阅，并立刻按探测缓存渲染
        """
        updated = select_theme_mode(self._prefs, mode)
        if updated != self._prefs:
            self._prefs = updated
            self._persist()
            self._apply_effective()
        return self._prefs

    def apply_mode(self, mode: str) -> str:
        """不落盘地临时应用（预览用）；返回实际生效的明暗。"""
        normalized = normalize_theme_mode(mode)
        if normalized is None:
            return self._prefs.effective_theme
        if normalized == "follow":
            self._manager.apply_mode("follow", detected=self._prefs.detected_theme)
        else:
            self._manager.apply_mode(normalized)
        return self._prefs.effective_theme if normalized == "follow" else normalized

    # -- 收尾 -------------------------------------------------------------

    def dispose(self) -> None:
        """撤销字节流包装并注销主题（测试清理 / App 关闭）。"""
        if self._feed_installed:
            try:
                uninstall_feed_wrapper()
            except Exception:  # pragma: no cover
                pass
            self._feed_installed = False
        try:
            self._manager.dispose()
        except Exception:  # pragma: no cover
            pass

    # -- 内部 -------------------------------------------------------------

    def _install_live_follow(self) -> None:
        if not self._live_follow_enabled:
            self._live_follow_status = LIVE_FOLLOW_DISABLED
            self._live_follow_reason = "运行期跟随被显式关闭"
            return
        ok = install_feed_wrapper(self._filter, self._handle_reports_safe)
        self._feed_installed = bool(ok)
        if ok:
            self._live_follow_status = LIVE_FOLLOW_OK
            self._live_follow_reason = ""
        else:
            self._live_follow_status = LIVE_FOLLOW_FAILED
            self._live_follow_reason = last_install_error() or "wrap_feed_failed"

    def _handle_reports_safe(self, reports: Sequence[ThemeReport]) -> None:
        """包装层的回调入口：任何异常都不许冒到输入线程（否则会吞键）。"""
        try:
            self.on_reports(reports)
        except Exception:  # pragma: no cover
            pass

    def _in_app_thread(self, callback: Callable[[], Any]) -> Any:
        """保证 UI 操作回到 App 线程（运行期报告来自输入线程）。"""
        if self._app is None or threading.get_ident() == self._app_thread_id:
            return callback()
        try:
            return self._app.call_from_thread(callback)
        except Exception:  # pragma: no cover - App 正在退出等边界
            return None

    def _apply_effective(self) -> str:
        theme_name = self._manager.apply_mode(
            self._prefs.theme_mode, detected=self._prefs.detected_theme
        )
        return theme_name

    def _load_prefs(self) -> Preferences:
        if self._read_prefs is not None:
            try:
                return self._read_prefs()
            except Exception:  # pragma: no cover
                return Preferences()
        from broca_tui.config import get_preferences

        try:
            return get_preferences()
        except Exception:  # pragma: no cover - 读取失败只影响外观
            return Preferences()

    def _persist(self) -> bool:
        """写回偏好；失败只影响下次启动（绝不阻断当前操作）。"""
        try:
            writer = self._write_prefs
            if writer is None:
                from broca_tui.config import save_preferences

                writer = save_preferences
            return bool(writer(self._prefs))
        except Exception:  # pragma: no cover
            return False
