"""
Configuration module for Broca TUI.

Reads configuration from configs.json (via broca.configs.get_configs()).
No environment variables are read.

两类配置，职责不重叠：

* **服务连接配置**（``configs.json``）：后端地址、client id 等，部署环境决定；
* **用户偏好**（`tui.json`）：主题模式、显示模式、上次会话，用户在设置屏改。
  唯一真源是 ``~/.broca/configs/tui.json``，读写实现全在
  :mod:`broca_tui.core.preferences`，本模块只负责「路径 + 便捷入口」，
  且**不与** ``extensions.json`` 双写（删一个文件只影响对应设置）。
"""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from broca_tui.core.preferences import (
    PREFERENCES_FILENAME,
    Preferences,
    read_preferences,
    write_preferences,
)


def _get_broca_home() -> Path:
    """Get the Broca home directory."""
    return Path.home() / ".broca"


def _load_configs_json() -> dict:
    """Load configs.json: project config > user config."""
    # 优先使用 broca.configs.get_configs()（统一配置发现逻辑）
    try:
        from broca.configs import get_configs
        cfg = get_configs()
        # 构造 dict 供 TUIConfig 使用
        result = {}
        if cfg.socket_server_url:
            result["socket_server_url"] = cfg.socket_server_url
        if cfg.api_server_url:
            result["api_server_url"] = cfg.api_server_url
        if result:
            return result
    except ImportError:
        pass

    # 回退：手动发现（broca 包未安装时）
    project_config = Path(__file__).resolve().parent.parent.parent / "configs" / "configs.json"
    user_config = _get_broca_home() / "configs" / "configs.json"

    for path in (project_config, user_config):
        if path.exists():
            try:
                with open(path) as f:
                    return json.load(f)
            except (json.JSONDecodeError, OSError):
                pass
    return {}


@dataclass
class TUIConfig:
    """TUI configuration loaded from config files."""

    # Socket.IO server URL
    socket_server_url: str = "http://localhost:6666"

    # REST API server URL
    api_server_url: str = "http://localhost:9001"

    # Client type identifier
    client_type: str = "tui"

    # Client ID (auto-generated if not provided)
    client_id: Optional[str] = None

    # User ID
    user_id: Optional[str] = None

    # Socket reconnection settings
    auto_reconnect: bool = True
    reconnect_delay: float = 1.0
    max_reconnect_attempts: int = 5

    # UI settings
    theme: str = "dark"

    # Runner polling interval (seconds)
    runner_poll_interval: int = 10

    # Message history page size
    history_page_size: int = 50


def load_config() -> TUIConfig:
    """Load TUI configuration from config files.

    Priority: configs.json > defaults
    """
    configs = _load_configs_json()
    config = TUIConfig()

    # Socket server URL
    config.socket_server_url = configs.get("socket_server_url", config.socket_server_url)

    # API server URL
    config.api_server_url = configs.get("api_server_url", config.api_server_url)

    # Client ID
    config.client_id = configs.get("client_id", config.client_id)

    # User ID
    config.user_id = configs.get("user_id", config.user_id)

    # Theme
    config.theme = configs.get("tui_theme", config.theme)

    return config


# Global config instance
_config_instance: Optional[TUIConfig] = None


def get_config() -> TUIConfig:
    """Get the global TUI configuration instance."""
    global _config_instance
    if _config_instance is None:
        _config_instance = load_config()
    return _config_instance


# ---------------------------------------------------------------------------
# 用户偏好（tui.json）入口
#
# 为什么路径放在这里、逻辑放在 core/preferences.py：
#   * core/ 是最底层，不允许反向依赖配置发现逻辑，因此 core/preferences.py 只做
#     「给定路径 → 读/写」，不知道 ~/.broca 在哪；
#   * config.py 是组装根，负责把「~/.broca/configs/tui.json」这个约定拼出来。
# 这样单测可以只给一个 tmp_path，完全不碰 HOME。
# ---------------------------------------------------------------------------


def get_preferences_path() -> Path:
    """用户偏好文件的路径（唯一真源：``~/.broca/configs/tui.json``）。"""
    return _get_broca_home() / "configs" / PREFERENCES_FILENAME


#: 扩展状态缓存文件名（**只读缓存**，真源是后端 ``extensions.json``）。
EXTENSION_CACHE_FILENAME = "tui-extensions.json"


def get_extension_cache_path() -> Path:
    """扩展状态缓存路径：``~/.broca/configs/tui-extensions.json``。

    与 ``tui.json`` / ``extensions.json`` 三者互不双写：删掉本文件只会让下次启动
    退化为「扩展状态未同步」，不影响偏好与后端启停状态（回滚策略要求）。
    """
    return _get_broca_home() / "configs" / EXTENSION_CACHE_FILENAME


def get_preferences() -> Preferences:
    """读取当前偏好。文件缺失/损坏时返回默认值（不会抛异常）。"""
    return read_preferences(get_preferences_path())


def save_preferences(prefs: Preferences) -> bool:
    """把偏好写回磁盘；失败返回 ``False``（不抛异常，调用方可提示但不阻断）。"""
    return write_preferences(get_preferences_path(), prefs)


def update_preferences(**changes: object) -> Preferences:
    """读-改-写：非法字段被忽略，返回写入后的偏好（写失败时返回内存中的新值）。"""
    prefs = get_preferences().merged(**changes)
    save_preferences(prefs)
    return prefs
