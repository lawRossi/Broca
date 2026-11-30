"""`extension.json` 的后端视图 —— 校验 + 归一化。

TS 侧 `packages/features/src/extensions/manifest.ts` 是 manifest 契约的唯一真相；
本模块只实现后端真正需要的子集：

- ``id`` 必须等于扩展目录名（否则装配时路径与身份就对不上）
- ``apiVersion`` 必须等于 :data:`EXTENSION_API_VERSION`
- ``backend.entry`` 必须是相对路径、不含 ``..``、且以 ``.py`` 结尾
- ``backend.prefix`` 若存在，必须以 ``/`` 开头且不含 ``..``（本阶段就把 ``prefix``
  定下来，Phase 4 只负责使用它，避免后端契约在验收后被改）

只有声明了 ``backend.entry`` 的扩展才算「后端扩展」（``has_backend``）；纯前端扩展
（例如 ``extensions/screenshot``）同样会被解析出来 —— 它没有后端路由，但**仍然是一个
扩展**：设置页要能列出它、要能启停它，而启停真源在后端（``extensions.json``）。把纯前端
扩展从发现结果里丢掉，会让「关闭截图扩展」在前端只能本地生效、跨重启丢失，且
``PUT /api/extensions/screenshot`` 直接 404。

非法条目抛 :class:`ExtensionManifestError`，由 :class:`app.extensions.host.ExtensionHost`
记 warning 并跳过 —— 绝不冒泡到启动流程。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

#: 后端能识别的 manifest 契约版本（与 TS `EXTENSION_API_VERSION` 保持一致）
EXTENSION_API_VERSION = 1

#: 每个扩展目录里唯一的清单文件名
MANIFEST_FILENAME = "extension.json"

#: 默认支持的宿主
DEFAULT_HOSTS: tuple[str, ...] = ("web", "vscode")


class ExtensionManifestError(ValueError):
    """`extension.json` 非法 —— 调用方记 warning 后跳过该扩展。"""


@dataclass(frozen=True)
class ExtensionBackendManifest:
    """一个扩展的后端视图（纯前端扩展的 ``entry`` 为 ``""``）。"""

    id: str
    name: str
    version: str
    api_version: int
    #: 相对扩展目录的入口文件，例如 ``backend/extension.py``；纯前端扩展为 ``""``
    entry: str
    #: 扩展目录（绝对路径）
    dir: Path
    #: 装配到 ``/api`` 之下的公共前缀，例如 ``/session``；默认 ``""``
    prefix: str = ""
    hosts: tuple[str, ...] = DEFAULT_HOSTS
    #: 展示用描述（Task 2.2 的 ``GET /extensions`` 需要）
    description: str = ""
    #: ``builtin`` | ``external``（原样取自 extension.json，Task 2.2 需要）
    loading: str = "builtin"

    @property
    def module_name(self) -> str:
        """加载进 ``sys.modules`` 用的模块名（连字符换成下划线）。"""
        return f"broca_ext_{self.id.replace('-', '_')}"

    @property
    def entry_path(self) -> Path:
        return self.dir / self.entry

    @property
    def has_backend(self) -> bool:
        """该扩展是否真的提供了后端入口（``backend.entry`` 指向存在的文件）。"""
        return bool(self.entry) and self.entry_path.is_file()


def _require_str(raw: dict[str, Any], field: str) -> str:
    value = raw.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ExtensionManifestError(f"manifest.{field} 必须是非空字符串")
    return value


def _optional_str(raw: dict[str, Any], field: str, default: str = "") -> str:
    value = raw.get(field)
    if value is None:
        return default
    if not isinstance(value, str):
        raise ExtensionManifestError(f"manifest.{field} 必须是字符串")
    return value.strip() or default


def _parse_hosts(raw: dict[str, Any]) -> tuple[str, ...]:
    value = raw.get("hosts")
    if value is None:
        return DEFAULT_HOSTS
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ExtensionManifestError("manifest.hosts 必须是字符串数组")
    hosts = tuple(str(item) for item in value)
    return hosts or DEFAULT_HOSTS


def _parse_backend(raw: dict[str, Any]) -> tuple[str, str] | None:
    """返回 ``(entry, prefix)``；没有 ``backend`` / ``backend.entry`` 时返回 ``None``。"""
    backend = raw.get("backend")
    if backend is None:
        return None
    if not isinstance(backend, dict):
        raise ExtensionManifestError("manifest.backend 必须是对象")

    entry = backend.get("entry")
    if entry is None:
        return None
    if not isinstance(entry, str) or not entry.strip():
        raise ExtensionManifestError("manifest.backend.entry 必须是非空字符串")
    entry = entry.strip()
    if entry.startswith(("/", "\\")) or ".." in entry or ":" in entry:
        raise ExtensionManifestError(f"manifest.backend.entry 必须是目录内的相对路径，got {entry!r}")
    if not entry.endswith(".py"):
        raise ExtensionManifestError(f"manifest.backend.entry 必须是 .py 文件，got {entry!r}")

    prefix = backend.get("prefix", "")
    if prefix is None:
        prefix = ""
    if not isinstance(prefix, str):
        raise ExtensionManifestError("manifest.backend.prefix 必须是字符串")
    prefix = prefix.strip()
    if prefix:
        if not prefix.startswith("/"):
            raise ExtensionManifestError(f"manifest.backend.prefix 必须以 / 开头，got {prefix!r}")
        if ".." in prefix:
            raise ExtensionManifestError(f"manifest.backend.prefix 不得包含 ..，got {prefix!r}")

    return entry, prefix


def parse_extension_manifest(extension_dir: str | Path) -> ExtensionBackendManifest:
    """读取并校验 ``<extension_dir>/extension.json``。

    Returns:
        扩展的 manifest。纯前端扩展（没有 ``backend.entry``）同样返回 manifest，
        只是 ``entry == ""`` / ``has_backend is False`` —— 调用方若只想装配后端路由，
        用 :attr:`ExtensionBackendManifest.has_backend` 过滤。

    Raises:
        ExtensionManifestError: 文件缺失 / 坏 JSON / 字段非法 / id 与目录名不一致。

    """
    directory = Path(extension_dir)
    manifest_path = directory / MANIFEST_FILENAME

    try:
        text = manifest_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ExtensionManifestError(f"无法读取 {manifest_path}: {exc}") from exc

    try:
        raw = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ExtensionManifestError(f"{manifest_path} 不是合法 JSON: {exc}") from exc
    if not isinstance(raw, dict):
        raise ExtensionManifestError(f"{manifest_path} 顶层必须是对象")

    extension_id = _require_str(raw, "id")
    if extension_id != directory.name:
        raise ExtensionManifestError(
            f"manifest.id ({extension_id!r}) 必须等于扩展目录名 ({directory.name!r})"
        )

    api_version = raw.get("apiVersion")
    if not isinstance(api_version, int) or isinstance(api_version, bool):
        raise ExtensionManifestError("manifest.apiVersion 必须是整数")
    if api_version != EXTENSION_API_VERSION:
        raise ExtensionManifestError(
            f"manifest.apiVersion ({api_version}) 与后端契约版本 ({EXTENSION_API_VERSION}) 不匹配"
        )

    entry, prefix = _parse_backend(raw) or ("", "")

    return ExtensionBackendManifest(
        id=extension_id,
        name=_optional_str(raw, "name", extension_id),
        version=_optional_str(raw, "version", "0.0.0"),
        api_version=api_version,
        entry=entry,
        dir=directory.resolve(),
        prefix=prefix,
        hosts=_parse_hosts(raw),
        description=_optional_str(raw, "description"),
        loading=_optional_str(raw, "loading", "builtin"),
    )
