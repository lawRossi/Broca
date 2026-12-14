"""扩展状态缓存（``~/.broca/configs/tui-extensions.json`` 形状的纯读写）。

为什么单独一个文件、且与 ``tui.json`` / ``extensions.json`` 互不双写：回滚策略要求
「删一个文件只影响对应设置」（计划「约束条件」）。这里是**只读缓存**，不是真源 ——
真源永远是后端 ``PUT/GET /api/extensions`` 写下的 ``extensions.json``。

读写都不抛异常：缓存坏了等同于「没有缓存」，宿主按「未同步」降级，用户看到的是
提示而不是 traceback。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable

__all__ = ["CACHE_VERSION", "read_cache", "write_cache"]

#: 缓存结构版本；不匹配的旧缓存按「没有缓存」处理（不猜字段语义）。
CACHE_VERSION = 1


def read_cache(path: Path | None) -> list[dict[str, Any]]:
    """读缓存里的扩展行；文件缺失/损坏/版本不符 → 空列表。"""
    if path is None:
        return []
    target = Path(path)
    if not target.is_file():
        return []
    try:
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    if not isinstance(payload, dict) or payload.get("version") != CACHE_VERSION:
        return []
    rows = payload.get("extensions")
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict) and row.get("id")]


def write_cache(path: Path | None, rows: Iterable[dict[str, Any]]) -> None:
    """原子写缓存；任何失败都静默（只影响下次启动的降级质量）。"""
    if path is None:
        return
    target = Path(path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": CACHE_VERSION, "extensions": list(rows)}
        tmp = target.with_suffix(target.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        tmp.replace(target)
    except OSError:
        pass
