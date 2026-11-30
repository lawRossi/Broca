"""扩展启用/停用状态的持久化。

状态文件路径的唯一写法：与 ``configs.json`` 同目录的 ``extensions.json``
（``settings.broca_config_path.parent / "extensions.json"``）；``broca_config_path``
为 ``None`` 时回退 ``~/.broca/configs/extensions.json``。

格式::

    {"extensions": {"<id>": {"enabled": false}}}

文件缺失 / 损坏时退化为「全默认（启用）」并记一条 warning —— 状态文件坏了不能让
扩展全部消失。写入走 tmp + ``os.replace``，避免读到半个 JSON。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from loguru import logger

#: 状态文件名
STATE_FILENAME = "extensions.json"

_STATE_KEY = "extensions"

_logged_path = False


def extensions_state_path() -> Path:
    """返回扩展状态文件的绝对路径（不存在也可以，本函数不创建目录）。"""
    from app.core.config import settings

    try:
        config_path = settings.broca_config_path
    except Exception:  # pragma: no cover - 配置异常时退化为 home 布局
        config_path = None
    if config_path is None:
        return Path.home() / ".broca" / "configs" / STATE_FILENAME
    return Path(config_path).parent / STATE_FILENAME


def log_state_path_once() -> None:
    """启动时打印一次实际使用的状态文件路径（便于排查「为什么开关不生效」）。"""
    global _logged_path
    if _logged_path:
        return
    _logged_path = True
    logger.info("扩展状态文件: {}", extensions_state_path())


def _read_state() -> dict[str, Any]:
    path = extensions_state_path()
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as exc:
        logger.warning("读取扩展状态文件失败 ({}): {} — 退化为全部默认", path, exc)
        return {}

    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        logger.warning("扩展状态文件损坏 ({}): {} — 退化为全部默认", path, exc)
        return {}

    if not isinstance(data, dict):
        logger.warning("扩展状态文件格式非法 ({}): 顶层不是对象 — 退化为全部默认", path)
        return {}
    overrides = data.get(_STATE_KEY)
    if not isinstance(overrides, dict):
        return {}
    return {str(key): value for key, value in overrides.items()}


def _write_state(overrides: dict[str, Any]) -> Path:
    path = extensions_state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {_STATE_KEY: overrides}
    tmp_path = path.with_name(path.name + ".tmp")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)
    return path


def is_enabled(extension_id: str, default: bool = True) -> bool:
    """该扩展是否启用；没有显式记录时返回 ``default``。"""
    entry = _read_state().get(extension_id)
    if isinstance(entry, dict):
        enabled = entry.get("enabled")
        if isinstance(enabled, bool):
            return enabled
    return default


def set_enabled(extension_id: str, enabled: bool) -> Path:
    """写入启用/停用状态，返回状态文件路径。"""
    overrides = _read_state()
    current = overrides.get(extension_id)
    entry = dict(current) if isinstance(current, dict) else {}
    entry["enabled"] = bool(enabled)
    overrides[extension_id] = entry
    return _write_state(overrides)


def list_overrides() -> dict[str, bool]:
    """返回所有显式记录的 ``{id: enabled}``（未记录的不出现）。"""
    overrides: dict[str, bool] = {}
    for extension_id, entry in _read_state().items():
        if isinstance(entry, dict) and isinstance(entry.get("enabled"), bool):
            overrides[extension_id] = entry["enabled"]
    return overrides
