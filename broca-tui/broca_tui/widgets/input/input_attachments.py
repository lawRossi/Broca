"""ChatInput 的附件能力：粘贴识别 / ``!`` 选择上传 / 待发送 chips。

拆成 mixin 而不是塞进 ``chat_input.py``：后者已接近 500 行上限
（``docs/tui-coding-standards.md`` §2），而这块逻辑自成一体 ——

* **三个入口**：终端粘贴（文本路径）、``Ctrl+V``（系统剪贴板图片）、``!`` 文件补全；
* **一个出口**：发送时交出 ``files``（消息 ``data.files``，与 Web 同形状）；
* **一套状态**：待发送附件列表（``pending`` / ``uploading`` / ``success`` / ``error``）。

与 Web 的差异只有一处、且是有意的：**不在白名单里的文件不走上传**，而是把绝对路径
插进正文（Agent 用 ``read_file`` 就能读）。Web 端这种情况直接 400，用户只看到一个
红叉；而 ``!`` 在终端里最常见的用法恰恰是「把这个源码文件给 Agent 看」，退回路径
比报错更有用。
"""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from broca_tui.api.files import FilesAPI
from broca_tui.core.attachments import (
    ERROR,
    MAX_UPLOAD_BYTES,
    SUCCESS,
    UPLOADING,
    Attachment,
    AttachmentTooLargeError,
    is_supported_attachment,
    parse_pasted_paths,
    pasted_image_name,
)
from broca_tui.core.clipboard_files import grab_image, grab_text
from broca_tui.core.errors import clean_error_message

__all__ = ["ChatInputAttachmentsMixin"]


class ChatInputAttachmentsMixin:
    """ChatInput 的附件状态与三个入口（宿主需提供输入框相关的私有方法）。"""

    # ------------------------------------------------------------------
    # 状态
    # ------------------------------------------------------------------

    def _init_attachments(self) -> None:
        """初始化附件状态（``ChatInput.__init__`` 调用一次）。"""
        self._attachments: List[Attachment] = []
        self._attachment_seq: int = 0

    # ------------------------------------------------------------------
    # 入口 1/2：粘贴（终端文本路径 / Ctrl+V 系统剪贴板）
    # ------------------------------------------------------------------

    def handle_paste_text(self, text: str) -> bool:
        """粘贴进来的文本若是「纯文件路径」就转成附件；返回是否已消费。

        Args:
            text: 终端交给应用的粘贴文本（bracketed paste 的原文）。
        """
        paths = parse_pasted_paths(text)
        if not paths:
            return False
        self.attach_paths(paths, source="paste")
        return True

    def probe_clipboard(self) -> None:
        """``Ctrl+V``：先问系统剪贴板要图片，再退回文本（对齐 Web 的粘贴语义）。

        为什么要专门一个键：终端**只会**把文本交给应用，粘贴截图在 TUI 里根本不会
        触发 paste 事件（用户看到的是「按了没反应」）。所以这里主动去问系统剪贴板。
        """
        if self.disabled:
            return
        self.run_worker(self._consume_clipboard())

    async def _consume_clipboard(self) -> None:
        image = await asyncio.to_thread(grab_image)
        if image is not None:
            await self.attach_image(
                pasted_image_name(suffix=image.suffix or ".png"),
                image.data,
                image.mime,
            )
            return
        text = await asyncio.to_thread(grab_text)
        if not text.strip():
            self.app.notify("剪贴板里没有图片或文件（! 可选文件当附件）", severity="warning")
            return
        if self.handle_paste_text(text):
            return
        # 普通文本：Textual 的 Ctrl+V 只读 ``app.clipboard``（只写不读的空壳），
        # 因此这里补上真正的「从系统剪贴板粘贴文本」。
        self._append_text(text)

    # ------------------------------------------------------------------
    # 入口 3：! 文件补全选中
    # ------------------------------------------------------------------

    def workspace_path(self, relative: str) -> str:
        """把 ``/files/complete`` 返回的相对路径拼成**本机**可读的路径。

        补全接口的 ``path`` 是相对会话 workspace 的（后端做的路径拼装），而上传要读
        本机文件，所以这里补上 workspace 前缀。workspace 为空时按后端语义（cwd）
        就用原样相对路径。
        """
        if not relative or os.path.isabs(relative):
            return relative
        base = getattr(self, "_workspace", "") or ""
        return os.path.join(base, relative) if base else relative

    # ------------------------------------------------------------------
    # 附件进出
    # ------------------------------------------------------------------

    def attach_paths(self, paths: Sequence[str], *, source: str = "paste") -> None:
        """把本机文件挂成待发送附件（并按需开始上传）。

        Args:
            paths: 本地文件路径（绝对或可解析）。
            source: 入口标识（``paste`` / ``picker``），只用于提示文案。
        """
        records: List[Attachment] = []
        unsupported: List[str] = []
        for raw in paths:
            file_path = Path(str(raw)).expanduser()
            try:
                if not file_path.is_file():
                    continue
                resolved = str(file_path.resolve())
                size = file_path.stat().st_size
            except OSError:
                continue
            if not is_supported_attachment(file_path):
                unsupported.append(resolved)
                continue
            self._attachment_seq += 1
            record = Attachment.from_path(self._attachment_seq, resolved)
            if size > MAX_UPLOAD_BYTES:
                # 超限直接落一条失败记录：和 Web 一样「失败项可见、且拦住发送」，
                # 用户才知道该按 ctrl+o 清掉它，而不是消息发出去却少个附件。
                record.status = ERROR
                record.error = (
                    f"超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 上限"
                )
            records.append(record)

        for path in unsupported:
            self._insert_path_text(path)
        if unsupported:
            self.app.notify(
                f"{len(unsupported)} 个文件不支持作为附件，已把路径插入正文"
                "（Agent 可用 read_file 读取）",
                severity="warning",
            )

        if not records:
            return
        self._attachments.extend(records)
        self._render_attachments()
        pending = [record for record in records if record.status != ERROR]
        if pending:
            self.run_worker(self._upload_attachments(pending))

    async def attach_image(self, name: str, data: bytes, mime: str) -> None:
        """把内存里的图片挂成附件并上传（剪贴板截图走这条）。"""
        self._attachment_seq += 1
        record = Attachment(
            id=self._attachment_seq,
            name=name,
            local_path="",
            size=len(data),
            mime=mime,
            payload=data,
            status=UPLOADING,
        )
        if len(data) > MAX_UPLOAD_BYTES:
            record.status = ERROR
            record.error = f"超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 上限"
            record.payload = None
            self._attachments.append(record)
            self._render_attachments()
            return
        self._attachments.append(record)
        self._render_attachments()
        await self._upload_attachments([record])

    def attachment_files(self) -> List[Dict[str, Any]]:
        """可直接放进消息 ``data.files`` 的附件列表（只含上传成功的）。"""
        files: List[Dict[str, Any]] = []
        for record in self._attachments:
            item = record.message_file()
            if item:
                files.append(item)
        return files

    def attachment_block_reason(self) -> Optional[str]:
        """发送前的附件门禁；返回 ``None`` 表示可以发。

        对齐 Web：上传中不许发（否则消息里少附件），有失败项也不许发
        （Web 的注释是 *keep failed attachments visible; block sending until they
        are removed/retried*）。
        """
        if any(record.is_uploading for record in self._attachments):
            return "附件还在上传，请稍候再发送"
        if any(record.is_error for record in self._attachments):
            return "有附件上传失败：ctrl+o 清空后重试"
        return None

    def clear_attachments(self) -> None:
        """清空待发送附件（``ctrl+o``）。"""
        if not self._attachments:
            return
        self._attachments.clear()
        self._render_attachments()

    # ------------------------------------------------------------------
    # 上传
    # ------------------------------------------------------------------

    async def _upload_attachments(self, records: Sequence[Attachment]) -> None:
        """并发上传（Web 的 ``Promise.all`` 等价），每条记录独立更新状态。"""
        if not records:
            return
        api = FilesAPI()
        try:
            await asyncio.gather(
                *(self._upload_one(api, record) for record in records),
                return_exceptions=False,
            )
        finally:
            # 自建的 API 必须自己关：漏关会让 aiohttp 在 GC 时打
            # "Unclosed client session"（docs/tui-coding-standards.md §4.1）。
            await api.close()

    async def _upload_one(self, api: FilesAPI, record: Attachment) -> None:
        record.status = UPLOADING
        self._render_attachments()
        try:
            if record.payload is not None:
                record.uploaded = await api.upload_bytes(
                    record.name, record.payload, record.mime
                )
            else:
                record.uploaded = await api.upload_path(record.local_path)
        except AttachmentTooLargeError as exc:
            record.status = ERROR
            record.error = str(exc)
        except Exception as exc:  # 网络 / 后端拒绝 / 契约变化
            record.status = ERROR
            record.error = clean_error_message(str(exc)) or "上传失败"
        else:
            record.status = SUCCESS
            # 以后端为准：后端会按落盘路径重新猜 mime，也可能改写大小。
            record.mime = str(record.uploaded.get("type") or record.mime)
            if record.uploaded.get("size"):
                record.size = int(record.uploaded["size"])
        finally:
            record.payload = None
            self._render_attachments()

    # ------------------------------------------------------------------
    # 渲染 / 输入框小工具
    # ------------------------------------------------------------------

    def _render_attachments(self) -> None:
        """刷新附件栏（widget 尚未挂载时安静跳过）。"""
        try:
            bar = self.query_one("#attachment-bar")
        except Exception:
            return
        setter = getattr(bar, "set_attachments", None)
        if callable(setter):
            setter(self._attachments)

    def _insert_path_text(self, path: str) -> None:
        """把路径追加进输入框（不支持上传的类型退回老办法）。"""
        current = self._get_input_value()
        separator = "" if not current or current.endswith((" ", "\n")) else " "
        self._append_text(f"{separator}{path} ")
