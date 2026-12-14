"""``extension.json`` 的解析（TUI 侧，规则是后端规则的子集）。

为什么复用后端的校验语义而不是另立一套：三端（Web / VS Code / TUI）读的是**同一个**
清单文件，任何一边解释得更宽松或更严格，都会出现「Web 认为合法、TUI 认为非法」这种
无法排查的分歧（G3 / F3）。

与后端的差异只有两处，都是**故意**的：

* 校验失败**只警告不阻断启动**（后端在发现阶段同理：一个坏清单不该让整个 TUI 起不来）；
* 后端 Python 侧 ``hosts`` **没有白名单**（原样透传），这里同样不校验取值 —— 加宿主的
  白名单在 TS 契约侧（``contract.ts`` / ``manifest.ts``），TUI 只按 ``hosts`` 判定
  「这扩展支不支持我」。
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from broca_tui.plugins.tokens import DEFAULT_HOSTS

__all__ = [
    "API_VERSION",
    "MANIFEST_FILENAME",
    "TuiExtensionManifest",
    "discover_manifests",
    "parse_manifest",
]

#: 清单文件名（与 Web / 后端一致）。
MANIFEST_FILENAME = "extension.json"

#: 支持的契约版本（``apiVersion``）。
API_VERSION = 1

#: ``id`` 必须等于目录名，因此只允许小写 ascii + 连字符（与 ``manifest.ts:20`` 一致）。
ID_PATTERN = re.compile(r"^[a-z][a-z0-9-]{1,31}$")
VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+$")

#: ``loading`` 的合法取值（``builtin`` = 仓库内置，``external`` = 外部安装）。
LOADING_KINDS = ("builtin", "external")


@dataclass(frozen=True)
class TuiExtensionManifest:
    """一个 TUI 可见的扩展清单。"""

    id: str
    name: str
    version: str
    api_version: int
    loading: str
    hosts: tuple[str, ...]
    description: str
    backend_prefix: str | None
    directory: Path
    warnings: tuple[str, ...] = field(default_factory=tuple)

    @property
    def source(self) -> str:
        """「来源」列（设置屏展示）：``builtin`` / ``external``。"""
        return self.loading


def _as_str(value: object, default: str = "") -> str:
    return value.strip() if isinstance(value, str) else default


def _parse_hosts(raw: object, warnings: list[str], ext_id: str) -> tuple[str, ...]:
    if raw is None:
        return DEFAULT_HOSTS
    if not isinstance(raw, list):
        warnings.append(f"{ext_id}: manifest.hosts 不是数组，按默认 {list(DEFAULT_HOSTS)} 处理")
        return DEFAULT_HOSTS
    hosts = tuple(item.strip() for item in raw if isinstance(item, str) and item.strip())
    if len(hosts) != len(raw):
        warnings.append(f"{ext_id}: manifest.hosts 含非字符串项，已忽略")
    return hosts or DEFAULT_HOSTS


def parse_manifest(directory: Path) -> tuple[TuiExtensionManifest | None, list[str]]:
    """解析 ``<directory>/extension.json``。

    Returns:
        ``(manifest, warnings)``。``manifest is None`` 表示该目录**不可用**（缺清单、
        JSON 坏了、``id`` 与目录名不一致、``apiVersion`` 不匹配）—— 调用方记一条警告
        后跳过，不中断启动。
    """
    directory = Path(directory)
    warnings: list[str] = []
    manifest_path = directory / MANIFEST_FILENAME

    if not manifest_path.is_file():
        return None, [f"{directory.name}: 缺少 {MANIFEST_FILENAME}"]
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return None, [f"{directory.name}: {MANIFEST_FILENAME} 无法解析（{exc}）"]
    if not isinstance(payload, dict):
        return None, [f"{directory.name}: {MANIFEST_FILENAME} 顶层不是对象"]

    ext_id = _as_str(payload.get("id"))
    if not ID_PATTERN.match(ext_id):
        return None, [f"{directory.name}: manifest.id 非法（{ext_id or '空'}）"]
    if ext_id != directory.name:
        # 与后端/前端同一规则：id 必须等于目录名，否则发现与启停会对不上
        return None, [f"{directory.name}: manifest.id（{ext_id}）与目录名不一致"]

    api_version = payload.get("apiVersion")
    if api_version != API_VERSION:
        return None, [f"{ext_id}: manifest.apiVersion = {api_version!r}，本宿主支持 {API_VERSION}"]

    version = _as_str(payload.get("version"))
    if not VERSION_PATTERN.match(version):
        warnings.append(f"{ext_id}: manifest.version 非法（{version or '空'}），按 0.0.0 处理")
        version = "0.0.0"

    loading = _as_str(payload.get("loading"), "builtin") or "builtin"
    if loading not in LOADING_KINDS:
        warnings.append(f"{ext_id}: manifest.loading 非法（{loading}），按 builtin 处理")
        loading = "builtin"

    name = _as_str(payload.get("name")) or ext_id
    description = _as_str(payload.get("description"))
    hosts = _parse_hosts(payload.get("hosts"), warnings, ext_id)

    backend_prefix: str | None = None
    backend = payload.get("backend")
    if isinstance(backend, dict):
        prefix = _as_str(backend.get("prefix"))
        backend_prefix = prefix or None

    return (
        TuiExtensionManifest(
            id=ext_id,
            name=name,
            version=version,
            api_version=API_VERSION,
            loading=loading,
            hosts=hosts,
            description=description,
            backend_prefix=backend_prefix,
            directory=directory,
            warnings=tuple(warnings),
        ),
        warnings,
    )


def discover_manifests(root: Path) -> tuple[list[TuiExtensionManifest], list[str]]:
    """扫描 ``root`` 下的扩展目录（目录扫描，不做静态 import 表）。

    只认出「目录 + 合法清单」的组合；目录不存在或为空时返回空列表 + 警告，不抛。
    """
    root = Path(root)
    manifests: list[TuiExtensionManifest] = []
    warnings: list[str] = []

    if not root.is_dir():
        return [], [f"扩展目录不存在: {root}"]

    for child in sorted(root.iterdir(), key=lambda p: p.name):
        if not child.is_dir() or child.name.startswith((".", "_")):
            continue
        manifest, issues = parse_manifest(child)
        warnings.extend(issues)
        if manifest is not None:
            manifests.append(manifest)
    return manifests, warnings
