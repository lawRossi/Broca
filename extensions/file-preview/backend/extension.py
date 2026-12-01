"""file-preview 扩展的后端部分（Phase 4）。

三个「功能专属」端点从核心 `app/api/files.py` 整段搬到这里，路径与实现逐字不变：

- ``GET  /files/info``    —— 文件/目录详情
- ``GET  /files/preview`` —— 文本预览 / 二进制 base64 预览（``encoding``）
- ``PUT  /files/edit``    —— 写文件（含 .bak 备份与失败回滚）

共享端点（``/files``、``/files/complete``、``/files/raw``、``/files/home``、
``/files/upload``）**留在核心** —— 附件缩略图与输入框的 ``#``/``@`` 补全不依赖任何扩展。

约定（见 docs/extensions-development.md）：
- router **不带** ``/api`` 前缀，由 ``app/api/__init__.py`` 统一挂到 ``/api`` 下；
- 本扩展 manifest 没有 ``backend.prefix``，所以路径直接以 ``/files`` 开头；
- 停用本扩展 → 这三个路由消失（404），核心与其余扩展不受影响。
"""

from __future__ import annotations

import mimetypes
import os
import stat
from pathlib import Path

from fastapi import APIRouter, HTTPException
from loguru import logger
from pydantic import BaseModel

from app.schemas.schemas import ApiResponse
from app.utils.workspace_scope import is_inside_workspace, session_workspace_dir

router = APIRouter()


async def _guard_session_workspace(session_id: str | None, target: Path) -> None:
    """会话工作区边界（与核心 `/files` 同一口径，实现在 `app/utils/workspace_scope.py`）。

    **只在调用方给了 `session_id` 时生效**：文件浏览页从聊天页进来会一直带着会话，于是
    「爬出项目目录」被收敛在 workspace 内；而消息附件缩略图 / VS Code 宿主侧的预览不带
    `session_id`，行为与改造前逐字一致（附件本来就可能落在 `~/.broca/uploads`）。

    给了会话却解析不出 workspace（会话被删、目录被删、DB 抖动）一律 403：宁可报错，也不要
    退回「什么都允许」——那正是文件浏览页跑到服务器目录里的老 bug。
    """
    if not session_id:
        return
    workspace = await session_workspace_dir(session_id)
    if workspace is None:
        raise HTTPException(status_code=403, detail="会话工作区不可用（会话不存在或目录已删除）")
    if not is_inside_workspace(target, workspace):
        raise HTTPException(status_code=403, detail=f"路径超出会话工作区：{target}")


@router.get("/files/info", response_model=ApiResponse)
async def get_file_info(path: str, session_id: str | None = None) -> ApiResponse:
    """获取文件/目录的详细信息"""
    try:
        target_path = Path(path).expanduser().resolve()
        await _guard_session_workspace(session_id, target_path)

        if not target_path.exists():
            raise HTTPException(status_code=404, detail=f"Path not found: {path}")

        stat_info = target_path.stat()
        mode = stat_info.st_mode

        file_info = {
            "name": target_path.name,
            "path": str(target_path),
            "is_dir": target_path.is_dir(),
            "size": stat_info.st_size if not target_path.is_dir() else None,
            "modified_time": stat_info.st_mtime,
            "created_time": stat_info.st_ctime,
            "accessed_time": stat_info.st_atime,
            "permissions": stat.filemode(mode),
            "readable": os.access(target_path, os.R_OK),
            "writable": os.access(target_path, os.W_OK),
            "executable": os.access(target_path, os.X_OK),
            "inode": stat_info.st_ino,
            "device": stat_info.st_dev,
            "hard_links": stat_info.st_nlink,
            "uid": stat_info.st_uid,
            "gid": stat_info.st_gid,
        }

        return ApiResponse.success(file_info)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Error getting file info for {path}")
        raise HTTPException(status_code=500, detail="Internal server error") from e


# 预览内容上限（文本与 base64 共用），模块级便于测试 monkeypatch。
_PREVIEW_MAX_SIZE = 10 * 1024 * 1024  # 10MB


@router.get("/files/preview", response_model=ApiResponse)
async def preview_file(path: str, encoding: str = "text", session_id: str | None = None) -> ApiResponse:
    """预览文件内容（文本文件；二进制媒体按 base64 返回）

    Args:
        path: 文件路径
        encoding: `text`（默认，UTF-8 文本）或 `base64`（图片/音视频/PDF 等二进制，
            由前端拼成 data URL 显示）。默认值保证老的调用方行为不变。

    """
    try:
        target_path = Path(path).expanduser().resolve()
        await _guard_session_workspace(session_id, target_path)

        if not target_path.exists():
            raise HTTPException(status_code=404, detail=f"File not found: {path}")

        if target_path.is_dir():
            raise HTTPException(status_code=400, detail=f"Cannot preview directory: {path}")

        mime, _ = mimetypes.guess_type(str(target_path))
        if not mime:
            mime = "application/octet-stream"

        # 检查文件大小（限制预览大小）
        max_size = _PREVIEW_MAX_SIZE
        file_size = target_path.stat().st_size
        if file_size > max_size:
            return ApiResponse.success(
                {
                    "path": str(target_path),
                    "size": file_size,
                    "mime_type": mime,
                    "preview": None,
                    "message": f"File too large for preview ({file_size} bytes > {max_size} bytes)",
                    "truncated": False,
                }
            )

        # 二进制预览：直接给 base64，前端 `data:<mime>;base64,...` 即可渲染。
        # `/files/raw` 只放行白名单根目录里的 image/video/audio，文件浏览器
        # 浏览的是任意工作区路径，所以媒体预览走这里（与文本预览同一信任域）。
        if encoding == "base64":
            import base64

            return ApiResponse.success(
                {
                    "path": str(target_path),
                    "size": file_size,
                    "mime_type": mime,
                    "content_base64": base64.b64encode(target_path.read_bytes()).decode("ascii"),
                    "truncated": False,
                }
            )

        # 尝试读取文件内容
        try:
            with open(target_path, encoding="utf-8") as f:
                content = f.read()

                return ApiResponse.success(
                    {
                        "path": str(target_path),
                        "size": file_size,
                        "mime_type": mime,
                        "preview": content,
                        "truncated": False,
                    }
                )

        except UnicodeDecodeError:
            # 二进制文件，无法按文本预览
            return ApiResponse.success(
                {
                    "path": str(target_path),
                    "size": file_size,
                    "mime_type": mime,
                    "preview": None,
                    "message": "Binary file, cannot preview as text",
                    "truncated": False,
                }
            )

    except HTTPException:
        raise
    except PermissionError as e:
        logger.exception(f"Permission denied for {path}")
        raise HTTPException(status_code=403, detail=f"Permission denied: {path}") from e
    except Exception as e:
        logger.exception(f"Error previewing file {path}")
        raise HTTPException(status_code=500, detail="Internal server error") from e


class FileEditRequest(BaseModel):
    """文件编辑请求"""

    content: str


@router.put("/files/edit", response_model=ApiResponse)
async def edit_file(path: str, request: FileEditRequest, session_id: str | None = None) -> ApiResponse:
    """编辑文件内容

    Args:
        path: 文件路径
        request: 文件编辑请求（包含新的文件内容）

    """
    try:
        target_path = Path(path).expanduser().resolve()
        await _guard_session_workspace(session_id, target_path)

        if not target_path.exists():
            raise HTTPException(status_code=404, detail=f"File not found: {path}")

        if target_path.is_dir():
            raise HTTPException(status_code=400, detail=f"Cannot edit directory: {path}")

        # 检查文件是否可写
        if not os.access(target_path, os.W_OK):
            raise HTTPException(status_code=403, detail=f"File is not writable: {path}")

        # 检查文件大小限制（防止上传过大文件）
        max_size = 10 * 1024 * 1024  # 10MB
        if len(request.content.encode("utf-8")) > max_size:
            raise HTTPException(
                status_code=400,
                detail=f"File content too large ({len(request.content.encode('utf-8'))} bytes > {max_size} bytes)",
            )

        # 备份原文件（可选）
        backup_path = None
        try:
            # 创建备份
            backup_path = target_path.with_suffix(target_path.suffix + ".bak")
            import shutil

            shutil.copy2(target_path, backup_path)
        except Exception as e:
            logger.warning(f"Failed to create backup for {path}: {e}")

        # 写入新内容
        try:
            with open(target_path, "w", encoding="utf-8") as f:
                f.write(request.content)

            # 获取文件信息
            stat_info = target_path.stat()

            return ApiResponse.success(
                {
                    "path": str(target_path),
                    "size": len(request.content.encode("utf-8")),
                    "modified_time": stat_info.st_mtime,
                    "backup_created": backup_path is not None and backup_path.exists(),
                    "backup_path": str(backup_path) if backup_path else None,
                }
            )

        except Exception as e:
            # 如果写入失败，尝试恢复备份
            if backup_path and backup_path.exists():
                try:
                    shutil.copy2(backup_path, target_path)
                    logger.info(f"Restored file from backup: {path}")
                except Exception:
                    logger.exception("Failed to restore from backup")

            raise HTTPException(status_code=500, detail="Failed to write file") from e

    except HTTPException:
        raise
    except PermissionError as e:
        logger.exception(f"Permission denied for {path}")
        raise HTTPException(status_code=403, detail=f"Permission denied: {path}") from e
    except Exception as e:
        logger.exception(f"Error editing file {path}")
        raise HTTPException(status_code=500, detail="Internal server error") from e
