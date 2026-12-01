"""扩展级配置：代码默认值 + 用户文件覆盖。

与 ``extensions.json``（扩展**启停状态**，见 :mod:`app.extensions.state`）刻意分开：
状态是用户点开关产生的，配置是用户手填的凭据 / 参数。两者混在一个文件里会导致
「切换开关把用户填的 app_secret 冲掉」。

路径规则（唯一的写法）：与 ``configs.json`` 同目录的 ``extensions/`` 子目录，
即 ``settings.broca_config_path.parent / "extensions" / "<id>.json"``；
``broca_config_path`` 为 ``None`` 时回退 ``~/.broca/configs/extensions/<id>.json``。
**不新增环境变量** —— 想换位置就换 ``configs.json`` 的位置。

行为（"配置坏了也不能让扩展或宿主炸"）：

- 文件不存在 → 用 ``defaults`` 原子落盘（用户第一次运行就能看到一份可编辑的文件）并记一条 info
- JSON 损坏 / 顶层不是对象 → warning + 纯 ``defaults``
- 未知键 → warning + 丢弃（拼错的键名不会静默变成"没生效"）
- 类型与默认值不符 → warning + 用默认值（默认值为 ``None`` 表示"任意类型都接受"）
- 写入走 ``.tmp`` + ``os.replace``（与 :mod:`app.extensions.state` 同款），避免读到半个 JSON

需要知道**为什么**退回默认值的调用方（扩展 status / 配置热加载）用
:func:`load_extension_config_checked` —— 它把文件级错误（读取失败 / JSON 损坏 /
顶层不是对象）一并返回，避免现场只看到「缺少必填字段」而真错因是语法。

``defaults`` 是**唯一**的键集合真相：文件里多出来的键一律丢弃，缺的键用默认值补齐。
所以扩展只需维护一个 ``DEFAULTS`` 常量，不用写校验代码。
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from loguru import logger

#: 扩展配置文件所在的子目录名（与 ``extensions.json`` 同级）
CONFIG_DIRNAME = "extensions"

#: 已经打印过"已生成默认配置"的路径（每进程每条路径只打一次，避免 reload 刷屏）
_logged_paths: set[str] = set()


def extension_config_dir() -> Path:
    """返回扩展配置目录（不存在也可以，本函数不创建目录）。"""
    from app.core.config import settings

    try:
        config_path = settings.broca_config_path
    except Exception:  # pragma: no cover - 配置异常时退化为 home 布局
        config_path = None
    if config_path is None:
        return Path.home() / ".broca" / "configs" / CONFIG_DIRNAME
    return Path(config_path).parent / CONFIG_DIRNAME


def extension_config_path(extension_id: str) -> Path:
    """返回 ``<配置目录>/extensions/<extension_id>.json`` 的绝对路径。"""
    return extension_config_dir() / f"{extension_id}.json"


def _atomic_write(path: Path, values: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(path.name + ".tmp")
    tmp_path.write_text(
        json.dumps(dict(values), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(tmp_path, path)


def save_extension_config(extension_id: str, values: Mapping[str, Any]) -> Path:
    """把 ``values`` 原子写入该扩展的配置文件，返回文件路径。"""
    path = extension_config_path(extension_id)
    _atomic_write(path, values)
    return path


def _type_matches(value: Any, default: Any) -> bool:
    """``value`` 的类型是否与 ``default`` 相容（``default is None`` 表示任意）。"""
    if default is None:
        return True
    # bool 是 int 的子类，必须单独判，否则 True 会通过 int 默认值的检查
    if isinstance(default, bool):
        return isinstance(value, bool)
    if isinstance(default, int):
        return isinstance(value, int) and not isinstance(value, bool)
    if isinstance(default, float):
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if isinstance(default, str):
        return isinstance(value, str)
    if isinstance(default, (list, dict)):
        return isinstance(value, type(default))
    return isinstance(value, type(default))


def load_extension_config(extension_id: str, defaults: Mapping[str, Any]) -> dict[str, Any]:
    """返回「代码默认值 + 用户文件覆盖」的配置字典（永不抛异常）。

    Args:
        extension_id: 扩展 id（也用作文件名，不含 ``.json``）。
        defaults: 该扩展的全部配置键与默认值 —— 同时也是键白名单。

    Returns:
        一个新的 dict（调用方可以随意修改，不会污染 ``defaults``）。

    """
    return load_extension_config_checked(extension_id, defaults)[0]


def load_extension_config_checked(
    extension_id: str, defaults: Mapping[str, Any]
) -> tuple[dict[str, Any], str | None]:
    """同 :func:`load_extension_config`，但额外返回**文件级错误**（``None`` = 正常）。

    为什么要把错误交出去：只记一条 warning 是不够的。文件里多一个引号时，
    ``load_extension_config`` 会安静地退回纯 ``defaults``，于是扩展的 status 只会报
    「缺少必填字段 app_id/app_secret/agent_id」—— 用户据此去翻凭据，而真正的错因在
    JSON 语法。调用方（扩展 status / 热加载）需要拿到根因才能说人话。

    文件级错误 = 会让用户填的值**整体失效**的三类：读取失败 / JSON 损坏 / 顶层不是对象。
    未知键与类型不符只影响单个键，仍走 warning + 默认值，不在此返回。

    Returns:
        ``(merged, error)``；``error`` 是给用户看的中文短句（不含路径）。

    """
    merged: dict[str, Any] = dict(defaults)
    path = extension_config_path(extension_id)

    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        try:
            _atomic_write(path, defaults)
        except OSError as exc:
            logger.warning("扩展配置默认文件生成失败 ({}): {}", path, exc)
            return merged, f"默认配置落盘失败：{exc}"
        key = str(path)
        if key not in _logged_paths:
            _logged_paths.add(key)
            logger.info("扩展配置文件不存在，已按默认值生成: {}", path)
        return merged, None
    except OSError as exc:
        logger.warning("读取扩展配置文件失败 ({}): {} — 使用默认值", path, exc)
        return merged, f"读取失败：{exc}"

    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        logger.warning("扩展配置文件损坏 ({}): {} — 使用默认值", path, exc)
        return merged, f"JSON 解析失败：{exc}"

    if not isinstance(data, dict):
        logger.warning("扩展配置文件格式非法 ({}): 顶层不是对象 — 使用默认值", path)
        return merged, "格式非法：顶层不是 JSON 对象"

    for key, value in data.items():
        if key not in defaults:
            logger.warning("扩展配置文件 {} 含未知键 {}，已忽略（可用键: {}）", path, key, ", ".join(defaults))
            continue
        expected = defaults[key]
        if not _type_matches(value, expected):
            logger.warning(
                "扩展配置文件 {} 的 {} 类型不符（期望 {}，实际 {}），使用默认值 {}",
                path,
                key,
                type(expected).__name__ if expected is not None else "any",
                type(value).__name__,
                expected,
            )
            continue
        merged[key] = value

    return merged, None
