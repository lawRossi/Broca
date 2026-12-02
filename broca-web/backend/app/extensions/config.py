"""扩展级配置：代码默认值 + 用户文件覆盖。

与 ``extensions.json``（扩展**启停状态**，见 :mod:`app.extensions.state`）刻意分开：
状态是用户点开关产生的，配置是用户手填的凭据 / 参数。两者混在一个文件里会导致
「切换开关把用户填的 app_secret 冲掉」。

路径规则（唯一的写法，**所有扩展统一位置 + 统一文件名**）：
``<configs.json 同目录>/extensions/<id>/configs.json``，即
``settings.broca_config_path.parent / "extensions" / "<id>" / "configs.json"``；
``broca_config_path`` 为 ``None`` 时回退 ``~/.broca/configs/extensions/<id>/configs.json``。
**不新增环境变量** —— 想换位置就换 ``configs.json`` 的位置。

旧布局兼容（迁移）：历史版本把配置平铺成 ``extensions/<id>.json``。
:func:`load_extension_config_checked` / :func:`read_extension_config_text` /
:func:`write_extension_config_text` 的入口都会调用 :func:`_migrate_legacy_config`
把旧文件**原文**（不做 ``json.loads``，坏 JSON 也照样搬）搬到新路径并删除旧文件。
迁移顺序固定为「新路径先落盘 → 再删旧文件」，因此不存在两边都缺的窗口；
新路径已存在时绝不覆盖（旧文件保持原样，留给人工处理）。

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
import re
import shutil
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from loguru import logger

#: 扩展配置文件所在的子目录名（与 ``extensions.json`` 同级）
CONFIG_DIRNAME = "extensions"

#: 每个扩展的配置文件名（所有扩展统一 —— 这是「统一位置」的另一半）
CONFIG_FILENAME = "configs.json"

#: 扩展 id 的合法形状（与 manifest 的 id 规则同源：小写字母开头，小写字母/数字/连字符，2-32 字符）。
#: 校验它是为了堵住「id 直接拼路径」的路径穿越缺口（``../escape`` 之类）。
_EXTENSION_ID_PATTERN = re.compile(r"^[a-z][a-z0-9-]{1,31}$")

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


def _validate_extension_id(extension_id: str) -> None:
    """校验扩展 id 形状；非法时抛 :class:`ValueError`（绝不返回一个可用的路径）。"""
    if not isinstance(extension_id, str) or not _EXTENSION_ID_PATTERN.match(extension_id):
        raise ValueError(f"扩展 id 非法：{extension_id!r}")


def extension_config_path(extension_id: str) -> Path:
    """返回 ``<配置目录>/extensions/<id>/configs.json`` 的绝对路径。"""
    _validate_extension_id(extension_id)
    return extension_config_dir() / extension_id / CONFIG_FILENAME


def legacy_extension_config_path(extension_id: str) -> Path:
    """返回旧布局 ``<配置目录>/extensions/<id>.json`` 的绝对路径（只读兼容用）。"""
    _validate_extension_id(extension_id)
    return extension_config_dir() / f"{extension_id}.json"


def _atomic_write_text(path: Path, text: str) -> None:
    """把 ``text`` 原子写入 ``path``（``mkdir`` + ``.tmp`` + ``os.replace``）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(path.name + ".tmp")
    tmp_path.write_text(text, encoding="utf-8")
    os.replace(tmp_path, path)


def _atomic_write(path: Path, values: Mapping[str, Any]) -> None:
    _atomic_write_text(path, json.dumps(dict(values), ensure_ascii=False, indent=2))


def _migrate_legacy_config(extension_id: str, new_path: Path) -> None:
    """把旧布局 ``<id>.json`` 搬到 ``new_path``（搬原文，不解析）。

    迁移是**尽力而为**的：任何 ``OSError`` 只记 warning 并保留旧文件 ——
    迁移失败不能让扩展读不到配置（读取端会用旧路径兜底）。
    """
    try:
        legacy_path = legacy_extension_config_path(extension_id)
    except ValueError:
        return
    if new_path.is_file() or not legacy_path.is_file():
        return
    try:
        text = legacy_path.read_text(encoding="utf-8")
        _atomic_write_text(new_path, text)
    except OSError as exc:
        logger.warning("扩展配置迁移失败 ({} -> {}): {} — 保留旧文件", legacy_path, new_path, exc)
        return
    try:
        legacy_path.unlink(missing_ok=True)
    except OSError as exc:
        # 新文件已写成功，旧文件删不掉只是留个残骸（不影响读取）
        logger.warning("扩展配置迁移后无法删除旧文件 ({}): {}", legacy_path, exc)
    logger.info("扩展配置已迁移到新布局: {} -> {}", legacy_path, new_path)


def _resolve_read_path(extension_id: str, new_path: Path) -> Path:
    """读取目标：新路径优先，旧路径兜底（迁移失败时仍能读到用户的值）。"""
    if new_path.is_file():
        return new_path
    try:
        legacy_path = legacy_extension_config_path(extension_id)
    except ValueError:
        return new_path
    return legacy_path if legacy_path.is_file() else new_path


def has_extension_config(extension_id: str) -> bool:
    """该扩展在磁盘上是否**已有**配置文件（新路径或旧布局都算）。

    这是「设置页是否渲染『配置』按钮」的唯一判定源，所以**绝不产生任何写入**。
    """
    try:
        return extension_config_path(extension_id).is_file() or legacy_extension_config_path(extension_id).is_file()
    except ValueError:
        return False


def read_extension_config_text(extension_id: str) -> tuple[str, Path] | None:
    """返回配置文件的原文与路径；文件不存在返回 ``None``（先尝试迁移旧布局）。"""
    new_path = extension_config_path(extension_id)
    _migrate_legacy_config(extension_id, new_path)
    path = _resolve_read_path(extension_id, new_path)
    if not path.is_file():
        return None
    return path.read_text(encoding="utf-8"), path


def write_extension_config_text(extension_id: str, text: str) -> Path:
    """把原文写入该扩展的 ``configs.json``（覆盖前把上一版留成 ``.bak``）。

    目标文件的父目录不存在时会创建（迁移场景下旧布局可能没建过目录）；
    但**不会**为一个从未有过配置文件的扩展凭空造文件 —— 那由调用方（API 层）先拒绝。
    """
    new_path = extension_config_path(extension_id)
    _migrate_legacy_config(extension_id, new_path)
    path = _resolve_read_path(extension_id, new_path)
    if path.is_file():
        backups = path.with_name(path.name + ".bak")
        try:
            shutil.copy2(path, backups)
        except OSError as exc:  # 备份失败不应阻止保存（用户的内容优先）
            logger.warning("扩展配置备份失败 ({}): {}", backups, exc)
    _atomic_write_text(new_path, text)
    return new_path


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
    try:
        path = extension_config_path(extension_id)
    except ValueError:
        logger.warning("扩展 id 非法，配置退回默认值: {!r}", extension_id)
        return merged, f"扩展 id 非法：{extension_id}"

    _migrate_legacy_config(extension_id, path)
    # 迁移是尽力而为的：万一失败，旧布局文件仍然可读，所以读取目标以磁盘实际为准。
    read_path = _resolve_read_path(extension_id, path)

    try:
        text = read_path.read_text(encoding="utf-8")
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
        logger.warning("读取扩展配置文件失败 ({}): {} — 使用默认值", read_path, exc)
        return merged, f"读取失败：{exc}"

    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        logger.warning("扩展配置文件损坏 ({}): {} — 使用默认值", read_path, exc)
        return merged, f"JSON 解析失败：{exc}"

    if not isinstance(data, dict):
        logger.warning("扩展配置文件格式非法 ({}): 顶层不是对象 — 使用默认值", read_path)
        return merged, "格式非法：顶层不是 JSON 对象"

    for key, value in data.items():
        if key not in defaults:
            logger.warning("扩展配置文件 {} 含未知键 {}，已忽略（可用键: {}）", read_path, key, ", ".join(defaults))
            continue
        expected = defaults[key]
        if not _type_matches(value, expected):
            logger.warning(
                "扩展配置文件 {} 的 {} 类型不符（期望 {}，实际 {}），使用默认值 {}",
                read_path,
                key,
                type(expected).__name__ if expected is not None else "any",
                type(value).__name__,
                expected,
            )
            continue
        merged[key] = value

    return merged, None
