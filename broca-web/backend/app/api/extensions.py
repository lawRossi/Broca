"""扩展管理 API —— 列出扩展、切换启用/停用。

这是**核心管理面**，不是扩展：它自己的路由永远注册（不受任何扩展启停影响），
否则一旦把某个扩展停用就再也无法从客户端打开它。

- ``GET /extensions``：合并 ``ExtensionHost.discover()``（合法后端扩展）与
  ``extensions.json`` 里的启停 override；单个扩展加载失败只体现为该条目的
  ``error`` 字段，绝不变 500。每条摘要带 ``has_config``（磁盘上是否已有
  ``extensions/<id>/configs.json``，是设置页「配置」按钮显隐的唯一判定源）——
  它**只看磁盘**，列表接口绝不创建配置文件。
- ``PUT /extensions/{extension_id}``：写状态文件**并立即装卸后端路由**（启用即挂、
  停用即摘），不需要重启后端进程 —— 前提是单进程部署（多 worker 时只命中一个 worker，
  那时才需要重启）。响应里 ``restartRequired`` 恒为 ``false``（保留字段仅为向前兼容），
  ``applied`` / ``error`` 如实反映本次运行期装卸的结果。
- ``GET /extensions/{extension_id}/config``：读某个扩展配置文件的**原文**
  （``<id>/configs.json``，旧布局 ``<id>.json`` 会先自动迁移）。没有配置文件 → 404。
- ``PUT /extensions/{extension_id}/config``：改写原文（先解析校验，坏输入不落盘：
  非法 JSON / 顶层不是对象 → 400，超 256 KiB → 413）。没有配置文件 → 404 而
  **不是**凭空创建（「这个扩展有没有配置文件」由 ``has_config`` 决定，
  扩展自己第一次加载时才会生成默认文件）。写入走 ``.bak`` 备份 + 原子替换。

三条路径的白名单判定统一走 :func:`_require_known_extension`（基于 ``discover()``）：
**不能用只看已启用扩展的 ``host.load()``**，否则扩展停用后就再也改不了它的配置。

注意路由自带 ``/extensions`` 路径：``app/api/__init__.py`` 注册本 router 时
**不加 prefix**（计划里的写法是 ``include_router(extensions_router, tags=[...])``）。
"""

import json

from fastapi import APIRouter, HTTPException
from loguru import logger

from app.extensions import host as extension_host
from app.extensions.config import (
    has_extension_config,
    read_extension_config_text,
    write_extension_config_text,
)
from app.extensions.manifest import ExtensionBackendManifest
from app.extensions.state import list_overrides, set_enabled
from app.schemas.schemas import ApiResponse, ExtensionConfigUpdateRequest, ExtensionToggleRequest

router = APIRouter()

#: 配置文件原文的长度上限（256 KiB）。它不是 JSON 解析器的硬限制，而是防止一次
#: 误粘贴把几个 MB 的日志塞进配置文件、之后每次都拖慢扩展加载。
MAX_CONFIG_BYTES = 262144


def _require_known_extension(extension_id: str) -> None:
    """未知扩展 id → 404。

    唯一真相是 ``discover()``（**含已停用的扩展**，且不看后端是否加载成功）：
    停用的扩展也必须能读写配置，否则「先停用 → 再改配置 → 重新启用」这条路走不通。
    """
    known = {manifest.id for manifest in extension_host.get_extension_host().discover()}
    if extension_id not in known:
        raise HTTPException(404, f"扩展不存在: {extension_id}")


def _summary(
    manifest: ExtensionBackendManifest,
    overrides: dict[str, bool],
    errors: dict[str, str],
) -> dict:
    """一条扩展摘要（字段与 packages/protocol 的 ExtensionSummary 对齐）。

    ``has_config`` 只 ``stat`` 磁盘（新布局 ``<id>/configs.json`` 或旧布局
    ``<id>.json``），**不写任何文件** —— 列表接口是只读的。
    """
    return {
        "id": manifest.id,
        "name": manifest.name,
        "version": manifest.version,
        "loading": manifest.loading,
        "hosts": list(manifest.hosts),
        "description": manifest.description,
        "enabled": overrides.get(manifest.id, True),
        "error": errors.get(manifest.id),
        "has_backend": manifest.has_backend,
        "has_config": has_extension_config(manifest.id),
    }


@router.get("/extensions", response_model=ApiResponse)
async def list_extensions() -> ApiResponse:
    """列出所有扩展及其启停状态（含纯前端扩展，``has_backend`` 区分）。"""
    host = extension_host.get_extension_host()
    overrides = list_overrides()

    errors: dict[str, str] = {}
    try:
        for loaded in host.load():
            if loaded.error:
                errors[loaded.manifest.id] = loaded.error
    except Exception as exc:
        # 加载失败只降级为「没有 error 信息」，列表本身必须能返回。
        logger.warning("加载扩展信息失败，/extensions 仅返回发现结果: {}", exc)

    summaries = [_summary(manifest, overrides, errors) for manifest in host.discover()]
    return ApiResponse.success({"extensions": summaries})


@router.put("/extensions/{extension_id}", response_model=ApiResponse)
async def set_extension_enabled(extension_id: str, payload: ExtensionToggleRequest) -> ApiResponse:
    """启用/停用某个扩展 —— **运行期立即生效**（挂上/摘下它的 `/api` 路由）。

    顺序是硬要求：**先落盘、再装卸**。状态真源先更新，于是「启用成功但装载失败」也
    只是「已启用 + 有 error」，与启动期「已启用但 import 失败只记 error」同一套语义；
    装载失败不回滚状态文件。

    响应字段：

    - ``restartRequired``：恒为 ``false``（保留字段仅为向前兼容：多 worker 部署或老
      后端才可能为 ``true``）。
    - ``applied``：本次请求是否真的让运行期状态到位。带后端的扩展要求它被成功装载
      （``entry`` 非空且 ``error`` 为空）；纯前端扩展没有后端可装，写状态即完成 →
      ``true``。
    - ``error``：装载失败的原因（前端据此弹错并回滚开关，避免「开了但没反应」）。
    """
    # 未知 id：绝不能写状态文件（否则会留下永远匹配不上的垃圾条目）
    _require_known_extension(extension_id)

    host = extension_host.get_extension_host()
    manifest = next((item for item in host.discover() if item.id == extension_id), None)
    has_backend = bool(manifest is not None and manifest.has_backend)

    set_enabled(extension_id, payload.enabled)

    entry = await host.apply_state(extension_id)
    applied = True if not has_backend else (entry is not None and entry.error is None)
    error = None if not has_backend else (entry.error if entry is not None else None)

    if has_backend and not applied:
        logger.warning(
            "扩展 {} 已{}并落盘，但运行期装载失败（重启后可能恢复）：{}",
            extension_id,
            "启用" if payload.enabled else "停用",
            error,
        )
    else:
        logger.info(
            "扩展 {} 已{}（运行期即时生效，无需重启）",
            extension_id,
            "启用" if payload.enabled else "停用",
        )

    return ApiResponse.success(
        {
            "id": extension_id,
            "enabled": payload.enabled,
            "restartRequired": False,
            "applied": applied,
            "error": error,
        }
    )


@router.get("/extensions/{extension_id}/config", response_model=ApiResponse)
async def get_extension_config(extension_id: str) -> ApiResponse:
    """读取某个扩展配置文件的原文（供设置页的配置编辑器展示）。

    返回原文而不是解析后的对象：编辑器要保留用户的键序 / 缩进 / 注释性空行，
    服务端只做「读出来 → 原样给」。
    """
    _require_known_extension(extension_id)

    document = read_extension_config_text(extension_id)
    if document is None:
        raise HTTPException(404, f"该扩展没有配置文件: {extension_id}")

    text, path = document
    return ApiResponse.success({"id": extension_id, "path": str(path), "content": text})


@router.put("/extensions/{extension_id}/config", response_model=ApiResponse)
async def update_extension_config(
    extension_id: str, payload: ExtensionConfigUpdateRequest
) -> ApiResponse:
    """改写某个扩展配置文件的原文。

    「先校验后落盘」的顺序是硬要求：坏 JSON 一个字节都不许写，否则扩展下次加载会
    退回默认值（凭据全丢），而用户手里那份正确的原文已经被覆盖掉了。
    """
    _require_known_extension(extension_id)

    if not has_extension_config(extension_id):
        # 故意不创建：没有配置文件的扩展（如 file-preview）不该因为一次误调用多出一个文件
        raise HTTPException(404, "该扩展没有配置文件")

    content = payload.content
    if len(content) > MAX_CONFIG_BYTES:
        raise HTTPException(413, "配置文件过大（上限 256 KiB）")

    try:
        parsed = json.loads(content)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            400, f"JSON 解析失败：{exc.msg}（第 {exc.lineno} 行第 {exc.colno} 列）"
        ) from exc
    if not isinstance(parsed, dict):
        raise HTTPException(400, "格式非法：顶层必须是 JSON 对象")

    path = write_extension_config_text(extension_id, content)
    logger.info("扩展 {} 的配置已更新: {}", extension_id, path)
    return ApiResponse.success({"id": extension_id, "path": str(path)})
