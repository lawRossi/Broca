"""待发送附件：纯数据与纯函数（粘贴识别 / 文案 / 白名单）。

Web 端的附件链路是 ``ChatInput.onPaste|onDrop`` → ``attachmentAdapter.upload`` →
``POST /api/files/upload`` → 把结果作为 ``files`` 挂在 user_message 的 ``data`` 上。
TUI 复刻同一条链路，只是**输入源不同**：终端只会把文本交给应用（bracketed paste），
截图/复制的图片根本不会经过终端，必须自己去问系统剪贴板
（见 :mod:`broca_tui.core.clipboard_files`）。

本模块只放不依赖 Textual / aiohttp 的部分（白名单、mime 推断、粘贴文本 → 路径解析、
附件记录与展示文案），这样 widget 与测试可以共用同一份判定，而
``tests/test_architecture.py`` 的分层守卫也管得住（``core/`` 零 UI 框架）。
"""

from __future__ import annotations

import mimetypes
import os
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import unquote, urlparse
from urllib.request import url2pathname

from broca_tui.core.message_view import file_icon, format_file_size

__all__ = [
    "MAX_UPLOAD_BYTES",
    "SUPPORTED_EXTENSIONS",
    "Attachment",
    "AttachmentTooLargeError",
    "describe_attachment",
    "files_chips_text",
    "guess_mime",
    "is_supported_attachment",
    "parse_pasted_paths",
    "pasted_image_name",
]

#: 后端 ``/files/upload`` 的扩展名白名单，**镜像**
#: ``broca-web/backend/app/api/files.py::_UPLOAD_ALLOWED_EXTENSIONS``。
#: TUI 先本地拦一道：不支持的类型不必白跑一次 HTTP 再吃 400，而是直接退回
#: 「把路径插进正文、让 Agent 用 read_file 读」的老办法（见 ``_insert_path_text``）。
SUPPORTED_EXTENSIONS = frozenset(
    {
        # images
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg",
        ".tiff", ".tif", ".heic", ".heif", ".ico", ".avif",
        # video
        ".mp4", ".webm", ".mov", ".avi", ".mkv", ".m4v", ".flv",
        # audio
        ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".wma", ".opus",
        # text
        ".txt", ".md", ".markdown", ".csv", ".json", ".xml",
        ".yaml", ".yml", ".log", ".ini", ".toml",
        # documents
        ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
        ".odt", ".ods", ".odp", ".rtf", ".epub",
    }
)

#: 后端上限（50 MB），本地先拦一次，省掉一次必然失败的上传。
MAX_UPLOAD_BYTES = 50 * 1024 * 1024

#: 附件状态（与 Web ``PendingFile.status`` 对齐）。
PENDING = "pending"
UPLOADING = "uploading"
SUCCESS = "success"
ERROR = "error"

#: shell 转义还原：Finder / 终端拖拽出来的路径会把空格等写成 ``\ ``。
_ESCAPE_RE = re.compile(r"\\(.)")


class AttachmentTooLargeError(ValueError):
    """附件超过后端上限（本地拦截，不上传）。"""


def guess_mime(path: str | Path) -> str:
    """按文件名猜 MIME（后端没有可信 content_type 时用它）。"""
    mime, _ = mimetypes.guess_type(str(path))
    return mime or "application/octet-stream"


def is_supported_attachment(path: str | Path) -> bool:
    """该文件能否作为附件上传（扩展名在后端白名单内）。"""
    return Path(str(path)).suffix.lower() in SUPPORTED_EXTENSIONS


def pasted_image_name(now: Optional[float] = None, suffix: str = ".png") -> str:
    """剪贴板截图的文件名。

    对齐 Web：截图粘出来的名字常常是空的或固定的 ``image.png``，多次粘贴会互相覆盖，
    因此统一重命名为 ``pasted-<毫秒时间戳>.<ext>``。
    """
    stamp = int((now if now is not None else time.time()) * 1000)
    return f"pasted-{stamp}{suffix or '.png'}"


def _unescape(text: str) -> str:
    """还原 shell 转义（Windows 上反斜杠是路径分隔符，不还原）。"""
    if sys.platform.startswith("win"):
        return text
    return _ESCAPE_RE.sub(r"\1", text)


def _line_candidates(line: str) -> List[str]:
    """一行文本对应的候选路径（原文优先，其次去引号 / 还原转义 / file:// 解码）。"""
    raw = line.strip().strip("\u200b")
    if not raw:
        return []
    variants: List[str] = [raw]

    stripped = raw.strip("'\"")
    if stripped != raw:
        variants.extend([stripped, _unescape(stripped)])
    else:
        variants.append(_unescape(raw))

    if raw.startswith("file://"):
        parsed = urlparse(raw)
        variants.append(url2pathname(unquote(parsed.path)))

    expanded = []
    for variant in variants:
        expanded.append(variant)
        if variant.startswith("~"):
            expanded.append(os.path.expanduser(variant))
    # 去重但保持优先级顺序（原文永远第一）
    seen: set[str] = set()
    ordered: List[str] = []
    for variant in expanded:
        if variant and variant not in seen:
            seen.add(variant)
            ordered.append(variant)
    return ordered


def parse_pasted_paths(text: str) -> List[str]:
    """把一段粘贴进来的文本解析成「全部都是磁盘上真实文件」的路径列表。

    返回空列表 = 这段文本不是文件路径，调用方按普通文本处理。

    为什么要求**每一行**都命中：Web 靠 ``dataTransfer.files`` 天然没有歧义，而终端只
    给文本 —— 一段正文里恰好有一行长得像路径（比如日志、代码注释）时，只要放过判断
    就会把用户辛苦贴进来的文字换成附件。宁可漏判（用户手输 ``!`` 选文件），不可误判。

    目录不算：粘贴一个目录没有可上传的东西，交给调用方按普通文本处理更诚实。
    """
    if not text or not text.strip():
        return []
    lines = [line for line in text.replace("\r\n", "\n").split("\n") if line.strip()]
    if not lines:
        return []
    paths: List[str] = []
    for line in lines:
        hit = next((c for c in _line_candidates(line) if os.path.isfile(c)), None)
        if hit is None:
            return []
        paths.append(hit)
    return paths


@dataclass
class Attachment:
    """一条待发送附件（对齐 Web 的 ``PendingFile`` 记录）。"""

    id: int
    name: str
    local_path: str
    size: int = 0
    mime: str = ""
    status: str = PENDING
    error: str = ""
    #: 剪贴板截图这类**没有落盘**的附件：直接带上字节，上传走 ``upload_bytes``。
    payload: Optional[bytes] = None
    #: 上传成功后后端返回的元数据（直接就是消息 ``files`` 里的一项）
    uploaded: Optional[Dict[str, Any]] = field(default=None)

    @classmethod
    def from_path(cls, attachment_id: int, path: str | Path) -> "Attachment":
        """按磁盘文件建记录（大小取不到时按 0 处理，不抛）。"""
        file_path = Path(path)
        try:
            size = file_path.stat().st_size
        except OSError:
            size = 0
        return cls(
            id=attachment_id,
            name=file_path.name,
            local_path=str(file_path),
            size=size,
            mime=guess_mime(file_path),
        )

    @property
    def is_uploading(self) -> bool:
        return self.status in (PENDING, UPLOADING)

    @property
    def is_error(self) -> bool:
        return self.status == ERROR

    @property
    def is_success(self) -> bool:
        return self.status == SUCCESS and bool(self.uploaded)

    def message_file(self) -> Optional[Dict[str, Any]]:
        """消息 ``data.files`` 里的一项；未成功上传时 ``None``。"""
        if not self.is_success:
            return None
        return dict(self.uploaded or {})


def describe_attachment(attachment: Attachment) -> str:
    """输入框上方的一条附件文案（含状态）。

    形态与 Web 的 chip 一致：``🖼️ mock.png  1.2 MB · image/png  ✓``，
    上传中/失败各自换前缀与后缀，让用户一眼看出「为什么发不出去」。
    """
    meta = " · ".join(
        part
        for part in (
            format_file_size(attachment.size),
            attachment.mime,
        )
        if part
    )
    suffix = f"  {meta}" if meta else ""
    if attachment.is_error:
        return f"✗ {attachment.name}{suffix}  {attachment.error or '上传失败'}"
    if attachment.status in (PENDING, UPLOADING):
        return f"⏳ {attachment.name}{suffix}  上传中…"
    icon = file_icon(attachment.mime, attachment.name)
    return f"{icon} {attachment.name}{suffix}  ✓"


def files_chips_text(files: List[Dict[str, Any]]) -> str:
    """已发送附件的纯文本 chips（简洁/明细两种卡片共用，逐字对齐 Web）。"""
    lines: List[str] = []
    for file in files:
        name = str(file.get("name") or "")
        meta = " · ".join(
            part
            for part in (
                format_file_size(file.get("size")),
                str(file.get("type") or ""),
            )
            if part
        )
        icon = file_icon(file.get("type"), name)
        suffix = f"  {meta}" if meta else ""
        lines.append(f"{icon} {name}{suffix}".rstrip())
    return "\n".join(lines)
