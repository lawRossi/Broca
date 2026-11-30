"""扩展管理 API —— 列出扩展、切换启用/停用。

这是**核心管理面**，不是扩展：它自己的路由永远注册（不受任何扩展启停影响），
否则一旦把某个扩展停用就再也无法从客户端打开它。

- ``GET /extensions``：合并 ``ExtensionHost.discover()``（合法后端扩展）与
  ``extensions.json`` 里的启停 override；单个扩展加载失败只体现为该条目的
  ``error`` 字段，绝不变 500。
- ``PUT /extensions/{extension_id}``：写状态文件。改动需要重启后端才生效
  （路由表在启动时装配），所以响应固定带 ``restartRequired: true``。

注意路由自带 ``/extensions`` 路径：``app/api/__init__.py`` 注册本 router 时
**不加 prefix**（计划里的写法是 ``include_router(extensions_router, tags=[...])``）。
"""

from fastapi import APIRouter, HTTPException
from loguru import logger

from app.extensions import host as extension_host
from app.extensions.manifest import ExtensionBackendManifest
from app.extensions.state import list_overrides, set_enabled
from app.schemas.schemas import ApiResponse, ExtensionToggleRequest

router = APIRouter()


def _summary(
    manifest: ExtensionBackendManifest,
    overrides: dict[str, bool],
    errors: dict[str, str],
) -> dict:
    """一条扩展摘要（字段与 packages/protocol 的 ExtensionSummary 对齐）。"""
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
    """启用/停用某个扩展（写入 extensions.json，重启后生效）。"""
    known = {manifest.id for manifest in extension_host.get_extension_host().discover()}
    if extension_id not in known:
        # 未知 id：绝不能写状态文件（否则会留下永远匹配不上的垃圾条目）
        raise HTTPException(404, f"扩展不存在: {extension_id}")

    set_enabled(extension_id, payload.enabled)
    logger.info("扩展 {} 已{}（重启后生效）", extension_id, "启用" if payload.enabled else "停用")
    return ApiResponse.success(
        {"id": extension_id, "enabled": payload.enabled, "restartRequired": True}
    )
