"""feishu-bridge 的配置：默认值 / 校验 / 掩码 / Socket.IO 地址解析。

配置**不进** ``configs.json``：走扩展级配置文件
``<configs.json 同目录>/extensions/feishu-bridge/configs.json``（见
:func:`app.extensions.config.load_extension_config`）。因此换凭据不需要改代码，也不会
和扩展的**启停状态**（``extensions.json``）互相踩。

Socket.IO 地址的优先级（自上而下）：

1. 扩展配置里的 ``socketio_url``（显式填写即覆盖）
2. 系统配置 ``configs.json`` 的 ``socket_server_url``
3. ``http://127.0.0.1:{settings.socketio_port}``

status 端点回报的是**实际使用**的地址，便于验收时一眼确认连的是哪里。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from app.extensions.config import extension_config_path, load_extension_config_checked

#: 扩展 id（同时是配置文件名，也是 `manifest.id`）
EXTENSION_ID = "feishu-bridge"

#: 唯一真相：键集合 + 类型 + 默认值。
#: 文件里多出来的键被丢弃，类型不符的键退回默认值（见 load_extension_config）。
DEFAULTS: dict[str, Any] = {
    "app_id": "",
    "app_secret": "",
    "agent_id": "",
    "text_prefix": "[飞书消息] ",
    "dedup_max": 512,
    #: 0 = 按 `dedup_max * 4` 推导（下面 resolve_queue_maxsize）
    "queue_maxsize": 0,
    "client_id": "feishu_bridge",
    #: 空 = 取系统配置
    "socketio_url": "",
}

#: 缺一不可的字段（status 的 ``reason`` 会逐个点名）
REQUIRED_FIELDS: tuple[str, ...] = ("app_id", "app_secret", "agent_id")

#: `settings.socketio_port` 缺席时的兜底（与 `SocketIOServerConfig.port` 默认值一致）
_FALLBACK_SOCKETIO_PORT = 6666


def load_config_detailed() -> tuple[dict[str, Any], str | None]:
    """读取扩展配置，并返回**文件级错误**（``None`` = 文件正常）。

    文件损坏时 ``load_extension_config`` 会静默退回纯默认值 —— 那样 status 只能报
    「缺少必填字段」，把人引到凭据上去找原因。这里把根因（例如
    ``JSON 解析失败：Expecting ',' delimiter: line 2 column 35``）交出去。
    """
    return load_extension_config_checked(EXTENSION_ID, DEFAULTS)


def load_config() -> dict[str, Any]:
    """读取扩展配置（默认值 + 用户文件覆盖，永不抛异常）。"""
    return load_config_detailed()[0]


def fingerprint(cfg: Mapping[str, Any]) -> str:
    """配置指纹：用来判断「正在跑的是不是当前这份配置」（热加载的判定依据）。"""
    return json.dumps(dict(cfg), sort_keys=True, ensure_ascii=False)


def file_signature() -> tuple[int, int] | None:
    """配置文件的 ``(mtime_ns, size)``；文件不存在/读不到返回 ``None``。

    热加载每 2s 调用一次，所以**只 stat 不解析** —— 每轮都解析一遍的话，一个坏文件
    就能把 warning 刷满后端日志。
    """
    try:
        stat = Path(config_path()).stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


def config_path() -> str:
    """返回配置文件的绝对路径（可能尚不存在 —— 首次读取会自动生成）。"""
    return str(extension_config_path(EXTENSION_ID))


def missing_fields(cfg: dict[str, Any]) -> list[str]:
    """返回缺失的必填字段名（空白字符串等同缺失）。"""
    return [name for name in REQUIRED_FIELDS if not str(cfg.get(name) or "").strip()]


def validate(cfg: dict[str, Any]) -> list[str]:
    """校验配置，返回问题描述列表（空列表 = 合法）。

    只做「启动前能看出来」的检查：必填字段是否齐、显式写的地址是不是 http(s)。
    凭据真伪只能连飞书才知道，不在这里判断。
    """
    problems = [f"缺少必填字段 {name}" for name in missing_fields(cfg)]

    explicit_url = str(cfg.get("socketio_url") or "").strip()
    if explicit_url and not explicit_url.startswith(("http://", "https://")):
        problems.append("socketio_url 必须是 http:// 或 https:// 开头")

    return problems


def mask(secret: str | None, *, keep: int = 6) -> str:
    """把凭据/ID 掩码成可安全写进日志与 status 的形式。"""
    text = str(secret or "")
    if not text:
        return ""
    if len(text) <= keep:
        return "*" * len(text)
    return f"{text[:keep]}…"


def resolve_queue_maxsize(cfg: dict[str, Any]) -> int:
    """队列容量：显式 ``queue_maxsize`` > ``dedup_max * 4``（且至少 1）。"""
    explicit = int(cfg.get("queue_maxsize") or 0)
    if explicit > 0:
        return explicit
    return max(1, int(cfg.get("dedup_max") or 512) * 4)


def system_socketio_url() -> str | None:
    """系统配置里的 Socket.IO 地址；读不到就返回 ``None``（不抛）。"""
    try:
        from broca.configs import get_configs

        url = get_configs().socket_server_url
    except Exception:  # noqa: BLE001 - 配置坏了不能拖累扩展
        return None
    return str(url) if url else None


def resolve_socketio_url(cfg: dict[str, Any]) -> str:
    """按「扩展配置 > 系统配置 > settings.socketio_port」解析 Socket.IO 地址。"""
    explicit = str(cfg.get("socketio_url") or "").strip()
    if explicit:
        return explicit

    from_system = system_socketio_url()
    if from_system:
        return from_system

    try:
        from app.core.config import settings

        port = int(settings.socketio_port)
    except Exception:  # noqa: BLE001
        port = _FALLBACK_SOCKETIO_PORT
    return f"http://127.0.0.1:{port}"
