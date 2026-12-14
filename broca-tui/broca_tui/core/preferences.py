"""TUI 偏好持久化：主题模式、显示模式与上次会话的**唯一真源**。

设计要点（对应计划 Task 1.4 的关键决策）：

* **唯一真源** = ``~/.broca/configs/tui.json``。不写 legacy 别名、不与
  ``extensions.json`` 双写——回滚策略要求「删一个文件只影响对应设置」。
* **取值域与 Web 对齐**：

  ======================  =================================  =============================
  字段                    TUI 取值                            Web 对应
  ======================  =================================  =============================
  ``theme_mode``          ``follow`` / ``light`` / ``dark``   ``broca_theme`` + ``broca_theme_mode``
  ``display_mode``        ``concise`` / ``detail``            ``broca_display_mode``
  ``detected_theme``      ``light`` / ``dark``                （Web 用 matchMedia，无落盘）
  ``last_session_id``     str / null                          （Task 1.3 使用）
  ``last_session_ids``    {项目路径: str}                      VS Code 的 globalState 分键
  ======================  =================================  =============================

  ``last_session_ids`` 是「上次打开的会话」的**按项目分键**记录，语义对齐 VS Code 宿主的
  ``lastSessionKey()``（``broca_last_session_id:<归一化 workspace>``）。为什么必须分键：
  记录是整机共享的，单键会让「A 项目里点过的会话」被 B 项目的窗口读到 —— 落点就打开了别的
  项目的会话（TUI 的启动目录同理：在项目 B 里敲 ``broca`` 不该进项目 A 的会话）。
  旧文件里的单键 ``last_session_id`` 保留为「没有项目概念」时的兜底键（兼容 + 回滚安全）。

  ``theme_mode`` 把「模式」与「值」压成一个三态：TUI 只有 light/dark 两个主题，
  所以 ``light`` / ``dark`` 本身就等于 Web 的「manual + 该主题 id」，而 ``follow``
  等于 Web 的 ``system``。这样既不需要两把键互相同步，也不会出现
  「mode=manual 但 theme 为空」的半状态。
* **``follow`` 不写死主题 id**：只落盘「上次探测结果」（``detected_theme``），
  渲染时按它取主题，探测失败就用它兜底（避免每次启动重复探测、也避免离线时闪回默认色）。
* **容错方向与后端 ``extensions/state.py`` 一致**：文件缺失 / 非法 JSON / 字段类型错
  / 未知取值 → 一律回落默认，**绝不抛异常、绝不阻断启动**。单个字段坏掉不影响其它字段。
* **本模块零 UI 依赖**（``core/`` 层），因此可以在任何进程里单测，包括无终端环境。
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from broca_tui.core.workspace import normalize_workspace_path

__all__ = [
    "DEFAULT_DETECTED_THEME",
    "DEFAULT_DISPLAY_MODE",
    "DEFAULT_THEME_MODE",
    "DISPLAY_MODES",
    "DISPLAY_MODE_CONCISE",
    "DISPLAY_MODE_DETAIL",
    "PREFERENCES_FILENAME",
    "Preferences",
    "THEME_MODES",
    "THEME_MODE_DARK",
    "THEME_MODE_FOLLOW",
    "THEME_MODE_LIGHT",
    "apply_detected_theme",
    "normalize_display_mode",
    "normalize_last_session_map",
    "normalize_theme_mode",
    "read_preferences",
    "select_theme_mode",
    "set_display_mode",
    "write_preferences",
]

#: 偏好文件名（唯一真源 = ``~/.broca/configs/tui.json``）。
PREFERENCES_FILENAME = "tui.json"

THEME_MODE_FOLLOW = "follow"
THEME_MODE_LIGHT = "light"
THEME_MODE_DARK = "dark"
THEME_MODES: tuple[str, str, str] = (THEME_MODE_FOLLOW, THEME_MODE_LIGHT, THEME_MODE_DARK)

DISPLAY_MODE_CONCISE = "concise"
DISPLAY_MODE_DETAIL = "detail"
#: 取值域与 Web ``preferences.ts`` 的 ``DisplayMode`` 完全一致（``detail`` 不是 ``detailed``）。
DISPLAY_MODES: tuple[str, str] = (DISPLAY_MODE_CONCISE, DISPLAY_MODE_DETAIL)

DEFAULT_THEME_MODE = THEME_MODE_FOLLOW
#: 默认「简洁」（对齐 ``preferences.ts:28`` 的 ``return 'concise'``）。
DEFAULT_DISPLAY_MODE = DISPLAY_MODE_CONCISE
#: 探测从未成功过时的渲染兜底（G7 / F4：无记录则 dark）。
DEFAULT_DETECTED_THEME = THEME_MODE_DARK


def normalize_theme_mode(value: Any) -> str | None:
    """把外部输入规范成 ``follow`` / ``light`` / ``dark``；无法识别返回 ``None``。"""
    if isinstance(value, str):
        candidate = value.strip().lower()
        if candidate in THEME_MODES:
            return candidate
    return None


def normalize_display_mode(value: Any) -> str | None:
    """把外部输入规范成 ``concise`` / ``detail``；无法识别返回 ``None``。"""
    if isinstance(value, str):
        candidate = value.strip().lower()
        if candidate in DISPLAY_MODES:
            return candidate
    return None


def normalize_last_session_map(raw: Any) -> dict[str, str]:
    """把 ``last_session_ids`` 的原始输入收敛成 ``{归一化项目路径: 会话 id}``。

    容错方向与本模块其它字段一致：非 dict / 非字符串键值 / 空值一律丢弃，
    **绝不因为一个坏条目就把整份记录扔了**。
    """
    if not isinstance(raw, dict):
        return {}
    normalized: dict[str, str] = {}
    for key, value in raw.items():
        workspace = normalize_workspace_path(key)
        session_id = value.strip() if isinstance(value, str) else ""
        if workspace and session_id:
            normalized[workspace] = session_id
    return normalized


@dataclass(frozen=True)
class Preferences:
    """tui.json 的内存表示（不可变，改动一律用 :meth:`merged` 生成新实例）。"""

    theme_mode: str = DEFAULT_THEME_MODE
    display_mode: str = DEFAULT_DISPLAY_MODE
    #: ``follow`` 模式下的「上次探测结果」缓存；``light`` / ``dark`` 模式下仅作记录。
    detected_theme: str = DEFAULT_DETECTED_THEME
    #: 上次停留的会话（Task 1.3 落地决策使用；会话已删除时由调用方清空）。
    #: **没有项目概念时**（``workspace`` 为空）的兜底键，也是老版本用过的单键。
    last_session_id: str | None = None
    #: 按项目分键的「上次停留的会话」（``归一化 workspace → session_id``）。
    #: 语义对齐 VS Code 宿主 ``LastSessionStore``：整机共享的存储必须按项目分键，
    #: 否则 A 项目的记录会漏到 B 项目（点一下就在新项目里打开了别的项目的会话）。
    last_session_ids: dict[str, str] = field(default_factory=dict)

    # -- 派生状态 ---------------------------------------------------------

    @property
    def is_following(self) -> bool:
        """当前是否处于「跟随终端」模式。

        这是「是否订阅终端配色变化」的**唯一判据**：手动模式下必须 detach，
        否则终端切一次配色就把用户的选择改掉（G7 / F7）。
        """
        return self.theme_mode == THEME_MODE_FOLLOW

    @property
    def effective_theme(self) -> str:
        """真正要渲染的主题：``follow`` 取探测缓存，手动模式就是用户选的那个。"""
        if self.theme_mode == THEME_MODE_FOLLOW:
            return self.detected_theme
        return self.theme_mode

    # -- 序列化 -----------------------------------------------------------

    def to_dict(self) -> dict[str, Any]:
        """只写规范字段。不写 legacy 别名（避免制造第二真源）。"""
        return {
            "theme_mode": self.theme_mode,
            "display_mode": self.display_mode,
            "detected_theme": self.detected_theme,
            "last_session_id": self.last_session_id,
            # 排序后写盘：同一个状态永远序列化成同一份字节，便于 diff 与断言
            "last_session_ids": dict(sorted(self.last_session_ids.items())),
        }

    @classmethod
    def from_dict(cls, raw: Any) -> Preferences:
        """容错解析：任何非法/缺失字段回落默认，未知字段忽略。"""
        if not isinstance(raw, dict):
            return cls()

        theme_mode = normalize_theme_mode(raw.get("theme_mode")) or DEFAULT_THEME_MODE
        display_mode = normalize_display_mode(raw.get("display_mode")) or DEFAULT_DISPLAY_MODE
        # detected_theme 只允许 light/dark（"follow" 在这里没有意义）
        detected = normalize_theme_mode(raw.get("detected_theme"))
        if detected not in (THEME_MODE_LIGHT, THEME_MODE_DARK):
            detected = DEFAULT_DETECTED_THEME

        last_session = raw.get("last_session_id")
        if not isinstance(last_session, str) or not last_session.strip():
            last_session = None

        return cls(
            theme_mode=theme_mode,
            display_mode=display_mode,
            detected_theme=detected,
            last_session_id=last_session,
            last_session_ids=normalize_last_session_map(raw.get("last_session_ids")),
        )

    def merged(self, **changes: Any) -> Preferences:
        """返回应用了指定字段变更的新实例（非法值被忽略，不会写坏状态）。"""
        accepted: dict[str, Any] = {}
        if "theme_mode" in changes:
            mode = normalize_theme_mode(changes["theme_mode"])
            if mode is not None:
                accepted["theme_mode"] = mode
        if "display_mode" in changes:
            mode = normalize_display_mode(changes["display_mode"])
            if mode is not None:
                accepted["display_mode"] = mode
        if "detected_theme" in changes:
            theme = normalize_theme_mode(changes["detected_theme"])
            if theme in (THEME_MODE_LIGHT, THEME_MODE_DARK):
                accepted["detected_theme"] = theme
        if "last_session_id" in changes:
            value = changes["last_session_id"]
            if value is None or (isinstance(value, str) and value.strip()):
                accepted["last_session_id"] = value
        if "last_session_ids" in changes:
            accepted["last_session_ids"] = normalize_last_session_map(
                changes["last_session_ids"]
            )
        return replace(self, **accepted) if accepted else self

    # -- 「上次打开的会话」（按项目分键）---------------------------------

    def last_session_for(self, workspace: Any = None) -> str | None:
        """本项目「上次打开的会话」id；没有记录时返回 ``None``。

        ``workspace`` 为空（没有项目概念）时读旧的单键 ``last_session_id``：
        老版本文件与「在任意目录启动」两条路径都还能正常工作。
        """
        key = normalize_workspace_path(workspace)
        if key:
            found = self.last_session_ids.get(key)
            return found or None
        return self.last_session_id

    def with_last_session(
        self, session_id: Any, workspace: Any = None
    ) -> Preferences:
        """记录（``session_id`` 为空则**清除**）本项目的「上次打开的会话」。"""
        clean = session_id.strip() if isinstance(session_id, str) else ""
        key = normalize_workspace_path(workspace)
        if not key:
            return replace(self, last_session_id=clean or None)
        mapping = dict(self.last_session_ids)
        if clean:
            mapping[key] = clean
        else:
            mapping.pop(key, None)
        return replace(self, last_session_ids=mapping)


# ---------------------------------------------------------------------------
# 三态状态机（纯函数：可脱离文件与终端单测）
# ---------------------------------------------------------------------------


def apply_detected_theme(prefs: Preferences, detected: Any) -> Preferences:
    """终端探测出新明暗时如何更新偏好。

    **手动模式不接受任何自动事件**（G7 / F7）。这是「手动选 dark 后终端切浅色
    不能把选择改掉」的落点：只记录 ``detected_theme`` 而不改 ``theme_mode``，
    并把返回值原样交回调用方——手动模式下两者完全不变。
    """
    if not prefs.is_following:
        return prefs
    theme = normalize_theme_mode(detected)
    if theme not in (THEME_MODE_LIGHT, THEME_MODE_DARK):
        return prefs
    if theme == prefs.detected_theme:
        return prefs
    return replace(prefs, detected_theme=theme)


def select_theme_mode(prefs: Preferences, mode: Any) -> Preferences:
    """用户在设置屏选择主题模式。

    * 选 ``light`` / ``dark`` → 进入手动模式（调用方据此 detach 终端订阅）；
      同时把 ``detected_theme`` 记为当前所见，避免之后切回 ``follow`` 时闪一下。
    * 选 ``follow`` → 恢复订阅（调用方据此重新 attach，并立刻按
      ``detected_theme`` 渲染一次）。
    """
    target = normalize_theme_mode(mode)
    if target is None or target == prefs.theme_mode:
        return prefs
    if target == THEME_MODE_FOLLOW:
        return replace(prefs, theme_mode=target)
    return replace(prefs, theme_mode=target, detected_theme=target)


def set_display_mode(prefs: Preferences, mode: Any) -> Preferences:
    """切换「简洁 ⇄ 明细」；非法值原样返回（不写坏文件）。"""
    return prefs.merged(display_mode=mode)


# ---------------------------------------------------------------------------
# 文件读写（容错 + 原子写）
# ---------------------------------------------------------------------------


def read_preferences(path: str | os.PathLike[str]) -> Preferences:
    """读取偏好文件。**任何异常都回落默认**（缺失 / 非法 JSON / 非对象）。"""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except (FileNotFoundError, NotADirectoryError, PermissionError, OSError, UnicodeDecodeError):
        return Preferences()
    try:
        raw = json.loads(text)
    except (json.JSONDecodeError, ValueError):
        return Preferences()
    return Preferences.from_dict(raw)


def write_preferences(path: str | os.PathLike[str], prefs: Preferences) -> bool:
    """原子写入偏好文件；成功返回 ``True``，失败返回 ``False``（不抛异常）。

    先写同目录临时文件再 ``os.replace``：进程在写一半被杀时不会留下半个 JSON，
    最坏情况是「旧值仍有效」而不是「文件损坏 → 回落默认 → 用户设置丢失」。
    """
    target = Path(path)
    tmp_name: str | None = None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(target.parent), prefix=f".{target.name}.", suffix=".tmp"
        )
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(prefs.to_dict(), handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, target)
        return True
    except (OSError, ValueError, TypeError):
        if tmp_name is not None:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        return False
